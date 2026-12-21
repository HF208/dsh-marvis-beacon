/**
 * 定时探针：定期发**一次**真实请求，判断风控是否解除。
 *
 * 设计纪律（来自 dsh-connect-marvis 的 r54 事故）：
 *   1. 每次只发**一个**请求，且固定一个账号 —— 不轮换、不重试；
 *   2. 探针间隔默认 20 分钟，命中风控后自动退避（30m → 60m → 120m）；
 *   3. 单次探测的提示词与 max_tokens 都压到最小，减少被打上「机器流量」的机会。
 *
 * 探针状态持久化到 `~/.dsh/marvis-beacon/probe.json`，重启后不丢。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { MARVIS_CHAT_URL, buildHeaders, mintTicket } from './beacon.js';
import { listUsableAccounts } from './accounts.js';

/** 默认探测间隔：20 分钟。 */
export const DEFAULT_INTERVAL_MS = 20 * 60_000;
/** 命中风控后的退避阶梯。 */
const BACKOFF_STEPS = [30 * 60_000, 60 * 60_000, 120 * 60_000];

function stateDir() {
  const home = process.env.DSH_HOME || join(homedir(), '.dsh');
  return join(home, 'marvis-beacon');
}

export function probeStatePath() {
  return join(stateDir(), 'probe.json');
}

function emptyState() {
  return {
    version: 1,
    enabled: true,
    intervalMs: DEFAULT_INTERVAL_MS,
    strikes: 0,
    nextRunAt: 0,
    lastRunAt: 0,
    lastOkAt: 0,
    lastResult: null,
    lastError: null,
  };
}

export function readProbeState() {
  const path = probeStatePath();
  if (!existsSync(path)) return emptyState();
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8'));
    if (parsed && typeof parsed === 'object') return { ...emptyState(), ...parsed };
  } catch {
    /* 损坏当作空状态 */
  }
  return emptyState();
}

export function writeProbeState(state) {
  const path = probeStatePath();
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(state, null, 2), 'utf8');
}

/**
 * 发一次最小请求。返回 `{ ok, status, detail }`。
 *
 * 不抛错：探针失败是常态（风控没解除），调用方只需要结果。
 */
export async function probeOnce() {
  const accounts = listUsableAccounts();
  const account = accounts[0];
  if (account === undefined) {
    return { ok: false, status: 0, detail: '没有可用的账号（全部过期或缺失）' };
  }
  const model = 'deepseek-v4-pro-external';
  const ticket = mintTicket(account, model);
  if (ticket === null) {
    return { ok: false, status: 0, detail: 'beacon 签发失败（缺少 marvis-native/beacon_napi.node）' };
  }
  const headers = buildHeaders(account, ticket);
  headers.Accept = 'text/event-stream';
  const body = JSON.stringify({
    model,
    stream: true,
    max_tokens: 8,
    messages: [{ role: 'user', content: 'ok' }],
  });
  try {
    const response = await fetch(MARVIS_CHAT_URL, {
      method: 'POST',
      headers,
      body,
      signal: AbortSignal.timeout(45_000),
    });
    if (response.ok) {
      // 读一点点就够：我们要的只是「200 且是事件流」。
      const reader = response.body.getReader();
      try {
        await reader.read();
      } finally {
        try {
          await reader.cancel();
        } catch {
          /* ignore */
        }
      }
      return { ok: true, status: response.status, detail: '正常', account: account.id };
    }
    const text = await response.text().catch(() => '');
    return {
      ok: false,
      status: response.status,
      detail: text.replace(/\s+/g, ' ').slice(0, 200) || `HTTP ${response.status}`,
      account: account.id,
    };
  } catch (error) {
    return { ok: false, status: 0, detail: String((error && error.message) || error).slice(0, 200), account: account.id };
  }
}

/**
 * 跑一轮探测并更新状态。返回更新后的状态。
 */
export async function runProbe(state = readProbeState()) {
  const result = await probeOnce();
  const now = Date.now();
  const next = { ...state, lastRunAt: now, lastResult: result.ok ? 'ok' : 'blocked' };
  if (result.ok) {
    next.strikes = 0;
    next.lastOkAt = now;
    next.lastError = null;
    next.nextRunAt = now + next.intervalMs;
  } else {
    next.strikes = state.strikes + 1;
    next.lastError = result.detail;
    const backoff = BACKOFF_STEPS[Math.min(next.strikes - 1, BACKOFF_STEPS.length - 1)];
    next.nextRunAt = now + backoff;
  }
  writeProbeState(next);
  return next;
}

/** 供面板展示的探针视图。 */
export function probeView(state = readProbeState()) {
  const now = Date.now();
  return {
    enabled: state.enabled !== false,
    intervalMs: state.intervalMs,
    strikes: state.strikes,
    lastResult: state.lastResult,
    lastError: state.lastError,
    lastRunAt: state.lastRunAt || null,
    lastOkAt: state.lastOkAt || null,
    nextRunAt: state.nextRunAt || null,
    dueInMs: state.nextRunAt > now ? state.nextRunAt - now : 0,
  };
}
