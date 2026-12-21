/**
 * 本地 OpenAI 兼容 shim：DSH/pi-ai 打到这里，这里补上真 uskey 再转发腾讯云端。
 *
 * 「不风控」的三条工程约束（依据 dsh-connect-marvis 的 r54 事故记录）：
 *   1. **固定一个账号**。风控按机器判定，换号换不来干净账号，反而把请求密度放大
 *      （同一分钟内 8 个账号轮换 ⇒ 8 个全部 4100404）。所以默认锁定第一个可用账号。
 *   2. **请求之间留间隔**。默认 4 秒最小间隔、每分钟最多 6 次。
 *   3. **命中风控立即停手**。4100404 后进入退避（30s → 60s → 120s → 最长 300s），
 *      期间直接拒绝新请求，不再打上游。
 */
import http from 'node:http';
import { MARVIS_CHAT_URL, MARVIS_MODELS, buildHeaders, mintTicket, loadMarvisAccounts } from './beacon.js';
import { markExhausted, readSettings } from './settings.js';

const HOST = '127.0.0.1';

/** 最小请求间隔与每分钟上限的兜底值（面板可覆盖，见 settings.js）。 */
const DEFAULT_MIN_INTERVAL_MS = 4000;
const DEFAULT_MAX_PER_MINUTE = 6;
/** 风控退避阶梯（毫秒）：30s → 60s → 120s → 300s。 */
const RISK_COOLDOWN_STEPS = [30_000, 60_000, 120_000, 300_000];

let lastSentAt = 0;
let minuteStart = 0;
let minuteCount = 0;
let riskStrikes = 0;
let blockedUntil = 0;
let lockedAccountId = null;

function nowMs() { return Date.now(); }

/** 当前退避还剩多少毫秒（0 = 可以发）。 */
function riskRemaining() {
  return blockedUntil > nowMs() ? blockedUntil - nowMs() : 0;
}

/** 记录一次风控命中，返回本次退避毫秒数。 */
function noteRisk() {
  riskStrikes += 1;
  const ms = RISK_COOLDOWN_STEPS[Math.min(riskStrikes - 1, RISK_COOLDOWN_STEPS.length - 1)];
  blockedUntil = nowMs() + ms;
  return ms;
}

/** 一次成功：清空风控计数与退避。 */
function noteSuccess() {
  riskStrikes = 0;
  blockedUntil = 0;
}

/**
 * 选一个账号 —— **串行用完再换**。
 *
 * 顺序：
 *   1. 面板手动指定且未用尽的账号；
 *   2. 上次锁定的账号（若还没用尽）；
 *   3. 第一个**未用尽**的可用账号。
 *
 * 账号一旦被判定耗尽（额度 402 / 认证失效 401 / 上游明确说没额度），就写进
 * `settings.exhausted` 并永久跳过，直到用户手动重置。
 *
 * ⚠️ 为什么不做「风控就换号」：风控（4100404）是**按机器**判定的，换号换不来干净
 * 账号，只会把请求密度放大（dsh-connect-marvis 的 r54 事故：8 个号一分钟内全被拦）。
 * 所以 4100404 **不会**触发换号，只有真正的「这个号不能再用」才换。
 */
function pickAccount() {
  const accounts = loadMarvisAccounts();
  if (accounts.length === 0) return null;
  const { activeAccountId, exhausted } = readSettings();
  const isDead = (id) => exhausted !== undefined && exhausted[id] !== undefined;

  // ① 面板手动指定
  if (activeAccountId && !isDead(activeAccountId)) {
    const chosen = accounts.find((a) => a.id === activeAccountId);
    if (chosen) {
      lockedAccountId = chosen.id;
      return chosen;
    }
  }

  // ② 上次锁定的
  if (lockedAccountId && !isDead(lockedAccountId)) {
    const still = accounts.find((a) => a.id === lockedAccountId);
    if (still) return still;
  }

  // ③ 第一个未用尽的
  const fresh = accounts.find((a) => !isDead(a.id));
  if (fresh === undefined) return null; // 全部用尽
  lockedAccountId = fresh.id;
  return fresh;
}

/** 所有账号都被判定用尽了吗。 */
export function allAccountsExhausted() {
  const accounts = loadMarvisAccounts();
  if (accounts.length === 0) return false;
  const { exhausted } = readSettings();
  return accounts.every((a) => exhausted !== undefined && exhausted[a.id] !== undefined);
}

/** 当前实际生效的账号 id（诊断用）。 */
export function currentAccountId() {
  return pickAccount()?.id ?? null;
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}

function errorBody(code, message) {
  return { error: { message, type: 'marvis_error', code } };
}

function classifyUpstream(status, text) {
  if (status === 403 || /4100404/.test(text)) return 'risk_blocked';
  if (status === 401 || /4100403/.test(text)) return 'auth_failed';
  if (status === 402 || /4100402/.test(text)) return 'quota_exceeded';
  if (status === 429) return 'rate_limited';
  return 'upstream_error';
}

async function handleChat(req, res) {
  let raw = '';
  for await (const chunk of req) raw += chunk;
  let body;
  try {
    body = JSON.parse(raw || '{}');
  } catch {
    return sendJson(res, 400, errorBody('bad_request', 'invalid JSON body'));
  }

  const modelId = String(body.model || '').replace(/^marvis-beacon\//, '');
  const model = MARVIS_MODELS.find((m) => m.id === modelId) || MARVIS_MODELS[0];

  // ① 风控退避中：直接拒绝，不打上游。
  const wait = riskRemaining();
  if (wait > 0) {
    res.setHeader('Retry-After', String(Math.ceil(wait / 1000)));
    return sendJson(res, 429, errorBody('risk_cooldown', `风控退避中，还需等待 ${Math.ceil(wait / 1000)} 秒（不要重试）`));
  }

  // ② 节流：最小间隔 + 每分钟上限（参数来自面板设置）。
  const settings = readSettings();
  const minIntervalMs = Number.isFinite(settings.minIntervalMs) && settings.minIntervalMs > 0
    ? settings.minIntervalMs
    : DEFAULT_MIN_INTERVAL_MS;
  const maxPerMinute = Number.isFinite(settings.maxPerMinute) && settings.maxPerMinute > 0
    ? settings.maxPerMinute
    : DEFAULT_MAX_PER_MINUTE;
  const t = nowMs();
  if (t - lastSentAt < minIntervalMs) {
    const need = Math.ceil((minIntervalMs - (t - lastSentAt)) / 1000);
    res.setHeader('Retry-After', String(need));
    return sendJson(res, 429, errorBody('rate_limited_locally', `请求过快，请 ${need} 秒后再发`));
  }
  if (t - minuteStart >= 60_000) { minuteStart = t; minuteCount = 0; }
  if (minuteCount >= maxPerMinute) {
    res.setHeader('Retry-After', String(Math.ceil((60_000 - (t - minuteStart)) / 1000)));
    return sendJson(res, 429, errorBody('rate_limited_locally', '本分钟请求已达上限'));
  }

  const acct = pickAccount();
  if (!acct) {
    const exhaustedCount = Object.keys(settings.exhausted || {}).length;
    return sendJson(res, 503, errorBody('no_account',
      exhaustedCount > 0
        ? `所有 Marvis 账号都已用尽（${exhaustedCount} 个）。请在 Marvis 面板里「重置」某个账号，或登录新账号。`
        : '没有可用的 Marvis 账号（请确认凭据库里有未过期的 MARVIS_ACCOUNT_*）'));
  }
  lockedAccountId = acct.id;

  const ticket = mintTicket(acct, model.id);
  if (!ticket) {
    return sendJson(res, 503, errorBody('no_beacon', 'beacon 签发失败：缺少 ~/.dsh/marvis-native/beacon_napi.node'));
  }

  const headers = buildHeaders(acct, ticket);
  headers.Accept = body.stream === false ? 'application/json' : 'text/event-stream';

  // 记账：这一发已经出去了。
  lastSentAt = t;
  minuteCount += 1;

  let upstream;
  try {
    upstream = await fetch(MARVIS_CHAT_URL, { method: 'POST', headers, body: raw, signal: AbortSignal.timeout(180000) });
  } catch (e) {
    return sendJson(res, 502, errorBody('transport', 'upstream unreachable: ' + String((e && e.message) || e).slice(0, 200)));
  }

  if (!upstream.ok) {
    const text = await upstream.text().catch(() => '');
    const code = classifyUpstream(upstream.status, text);
    if (code === 'risk_blocked') {
      // 风控是机器级的：**不换号**（换号只会把请求密度放大），只进入退避。
      const ms = noteRisk();
      res.setHeader('Retry-After', String(Math.ceil(ms / 1000)));
    } else if (code === 'quota_exceeded' || code === 'auth_failed') {
      /**
       * 这个号真的不能用了（额度耗尽 / 凭据失效）⇒ 标记用尽，下次自动换下一个。
       *
       * ⚠️ 与风控的区别：风控是「这台机器现在被拦」，额度/认证是「这个号没了」。
       * 前者换号无用，后者必须换 —— 这正是串行用完再换的判据。
       */
      markExhausted(acct.id, code, text.slice(0, 300));
      lockedAccountId = null;
    }
    return sendJson(res, upstream.status, errorBody(code, text.slice(0, 500)));
  }

  noteSuccess();

  res.writeHead(200, {
    'Content-Type': upstream.headers.get('content-type') || 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  });
  const reader = upstream.body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      res.write(Buffer.from(value));
    }
  } catch {
    /* 客户端断开或上游中断 */
  } finally {
    try { await reader.cancel(); } catch { /* ignore */ }
    res.end();
  }
}

function handleModels(req, res) {
  sendJson(res, 200, {
    object: 'list',
    data: MARVIS_MODELS.map((m) => ({
      id: m.id, object: 'model', created: 0, owned_by: 'marvis', name: m.name, context_window: m.contextWindow,
    })),
  });
}

/** 诊断：当前节流/退避状态。 */
function handleStatus(req, res) {
  const accounts = loadMarvisAccounts();
  const settings = readSettings();
  const effective = pickAccount();
  sendJson(res, 200, {
    accounts: accounts.length,
    lockedAccount: effective?.id ?? null,
    activeAccountId: settings.activeAccountId,
    exhausted: settings.exhausted || {},
    allExhausted: accounts.length > 0
      && accounts.every((a) => settings.exhausted !== undefined && settings.exhausted[a.id] !== undefined),
    riskStrikes,
    riskRemainingMs: riskRemaining(),
    minIntervalMs: settings.minIntervalMs,
    maxPerMinute: settings.maxPerMinute,
    minuteCount,
  });
}

export function createShim() {
  const server = http.createServer((req, res) => {
    try {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      if (req.method === 'POST' && url.pathname.endsWith('/chat/completions')) {
        void handleChat(req, res).catch((e) => {
          if (!res.headersSent) sendJson(res, 500, errorBody('shim_error', String((e && e.message) || e).slice(0, 200)));
          else res.end();
        });
        return;
      }
      if (req.method === 'GET' && url.pathname.endsWith('/models')) return handleModels(req, res);
      if (req.method === 'GET' && url.pathname.endsWith('/status')) return handleStatus(req, res);
      sendJson(res, 404, errorBody('not_found', 'unknown endpoint'));
    } catch (e) {
      if (!res.headersSent) sendJson(res, 500, errorBody('shim_error', String((e && e.message) || e)));
    }
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, HOST, () => {
      const addr = server.address();
      resolve({
        server,
        baseUrl: `http://${HOST}:${addr.port}/v1`,
        close: () => new Promise((r) => server.close(() => r())),
      });
    });
  });
}
