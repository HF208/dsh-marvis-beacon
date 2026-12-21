/**
 * Marvis 扫码登录（QQ / 微信）。
 *
 * 流程与官方客户端一致：
 *   1. 起一个独立的 Chromium（临时 profile、窗口可见），打开授权页；
 *   2. 通过 CDP 的 Fetch 域**在 Request 阶段截停**授权回调，避免 code 被浏览器消费掉；
 *   3. 拿 code 换 token（响应是 302 + Set-Cookie，不是 JSON）；
 *   4. 返回可直接写进凭据库的对象。
 *
 * 为什么必须截停而不是等页面自己跳完：回调地址本身就是 Marvis 的登录端点，
 * 浏览器一旦发出这个请求，code 就被服务端用掉了，我们再拿同一个 code 去换会得到
 * `-107 RC_NO_AUTH_ERR`（授权码已失效）。
 */
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import net from 'node:net';

/** QQ 互联 appid。 */
const QQ_APP_ID = '1903794758';
/** 微信开放平台 appid。 */
const WX_APP_ID = 'wxb650708317d56f88';
/** 授权回调地址（预注册、改不了）。 */
const REDIRECT_URI = 'https://yybadaccess.3g.qq.com/marvis_client_login/marvis_oauth';
/** 回调路径里必须出现的一段。 */
const CALLBACK_PATH = 'marvis_client_login/marvis_oauth';
/** 浏览器 UA（照抄客户端）。 */
const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) '
  + 'Marvis/1.60.3700.78 Chrome/152.0.7977.130 Electron/44.7.0 Safari/537.36';

/** 登录等待上限。 */
export const LOGIN_TIMEOUT_MS = 240_000;

/** 截停回调后给浏览器看的占位页。 */
const CALLBACK_PAGE = '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">'
  + '<title>Marvis 登录完成</title><style>body{font:16px/1.6 system-ui,"Microsoft YaHei",sans-serif;'
  + 'margin:0;display:flex;height:100vh;align-items:center;justify-content:center;background:#f6f7f9;color:#222}'
  + 'main{text-align:center}h1{font-size:20px;margin:0 0 8px}p{color:#666;margin:0}</style></head>'
  + '<body><main><h1>登录已完成</h1><p>可以关闭此窗口，回到 DSH 继续。</p></main></body></html>';

/** 生成 32 位设备 guid（与服务端的设备绑定口径一致）。 */
export function newDeviceGuid() {
  return randomBytes(16).toString('hex');
}

/** 构造授权页 URL。两个平台的形状不同。 */
export function authorizeUrlOf(loginType, guid, state) {
  if (String(loginType) === '1') {
    // QQ 的 state 必须是**小数**（整数会被上游拒）。
    const qqState = state && state !== '' ? state : `0.${String(Math.random()).slice(2)}`;
    const params = new URLSearchParams({
      which: 'Login',
      display: 'pc',
      response_type: 'code',
      client_id: QQ_APP_ID,
      redirect_uri: `${REDIRECT_URI}?login_type=QC`,
      state: qqState,
    });
    return { url: `https://graph.qq.com/oauth2.0/authorize?${params.toString()}`, state: qqState };
  }
  const params = new URLSearchParams({
    appid: WX_APP_ID,
    redirect_uri: `${REDIRECT_URI}?login_type=WX`,
    response_type: 'code',
    scope: 'snsapi_login',
    state: guid,
  });
  return { url: `https://open.weixin.qq.com/connect/qrconnect?${params.toString()}`, state: guid };
}

/** 这个 URL 是不是授权回调（必须带 code 或 error）。 */
export function isCallbackUrl(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (!parsed.pathname.toLowerCase().includes(CALLBACK_PATH)) return false;
  return parsed.searchParams.has('code') || parsed.searchParams.has('error');
}

/** 找本机的 Chromium 内核浏览器。 */
export function findBrowser() {
  const override = process.env.MARVIS_LOGIN_CHROME;
  if (override && existsSync(override)) return override;
  const programFiles = process.env['ProgramFiles'] || 'C:\\Program Files';
  const programFilesX86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  const localAppData = process.env['LOCALAPPDATA'] || '';
  const candidates = [
    join(programFiles, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    join(programFilesX86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    localAppData ? join(localAppData, 'Google', 'Chrome', 'Application', 'chrome.exe') : '',
    join(programFilesX86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    join(programFiles, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
  ].filter((p) => p !== '');
  for (const p of candidates) if (existsSync(p)) return p;
  return null;
}

/** 找一个空闲端口。 */
function pickFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

/** 极简 CDP 客户端（一条页面级 WebSocket）。 */
class PageCdp {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 0;
    this.pending = new Map();
    this.listeners = new Set();
    ws.addEventListener('message', (event) => {
      let message;
      try {
        message = JSON.parse(typeof event.data === 'string' ? event.data : String(event.data));
      } catch {
        return;
      }
      if (message.id === undefined) {
        for (const listener of [...this.listeners]) {
          try {
            listener(message);
          } catch {
            /* 单个订阅者出错不影响分发 */
          }
        }
        return;
      }
      const slot = this.pending.get(message.id);
      if (slot === undefined) return;
      this.pending.delete(message.id);
      if (message.error !== undefined) slot.reject(new Error(JSON.stringify(message.error)));
      else slot.resolve(message.result);
    });
  }

  send(method, params = {}, timeoutMs = 15_000) {
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      try {
        this.ws.send(JSON.stringify({ id, method, params }));
      } catch (error) {
        this.pending.delete(id);
        reject(error instanceof Error ? error : new Error(String(error)));
        return;
      }
      const timer = setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error(`CDP ${method} 超时（${timeoutMs}ms）`));
        }
      }, timeoutMs);
      if (typeof timer.unref === 'function') timer.unref();
    });
  }

  on(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  close() {
    try {
      this.ws.close();
    } catch {
      /* 已关闭 */
    }
  }
}

/** 等页面级 CDP 端点出现，并连上去。 */
async function connectPage(port, deadline) {
  let lastError;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(2000) });
      if (res.ok) {
        const list = await res.json();
        const page = Array.isArray(list)
          ? list.find((t) => t.type === 'page' && typeof t.webSocketDebuggerUrl === 'string')
          : undefined;
        if (page !== undefined) {
          const ws = new WebSocket(page.webSocketDebuggerUrl);
          await new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error('CDP WebSocket 连接超时')), 15_000);
            ws.addEventListener('open', () => { clearTimeout(timer); resolve(); }, { once: true });
            ws.addEventListener('error', () => { clearTimeout(timer); reject(new Error('CDP WebSocket 连接失败')); }, { once: true });
          });
          return new PageCdp(ws);
        }
      }
    } catch (error) {
      lastError = error;
    }
    await sleep(300);
  }
  throw new Error(`浏览器调试端口未就绪${lastError ? `：${lastError.message}` : ''}`);
}

/** 从 Set-Cookie 头里取键值（小写键名）。 */
export function parseSetCookie(headers) {
  const list = typeof headers.getSetCookie === 'function' ? headers.getSetCookie() : [];
  const out = {};
  for (const line of list) {
    const pair = String(line).split(';')[0];
    const index = pair.indexOf('=');
    if (index <= 0) continue;
    const name = pair.slice(0, index).trim().toLowerCase();
    const value = pair.slice(index + 1).trim();
    try {
      out[name] = decodeURIComponent(value);
    } catch {
      out[name] = value;
    }
  }
  return out;
}

/** 用 code 换凭据。响应是 302 + Set-Cookie；错误才是 JSON。 */
export async function exchangeCode({ code, loginType, guid, state }) {
  const language = String(loginType) === '2' ? 'WX' : 'QC';
  const search = new URLSearchParams({ login_type: language, code });
  if (state !== undefined && state !== '') search.set('state', state);
  const url = `${REDIRECT_URI}?${search.toString()}`;
  const response = await fetch(url, {
    method: 'GET',
    redirect: 'manual',
    headers: { Accept: '*/*', 'User-Agent': BROWSER_UA, 'Ual-Access-Guid': guid },
    signal: AbortSignal.timeout(30_000),
  });
  const cookies = parseSetCookie(response.headers);
  const accessToken = cookies['accesstoken'];
  if (accessToken === undefined || accessToken === '') {
    const text = await response.text().catch(() => '');
    const bizCode = /"code"\s*:\s*(-?\d+)/.exec(text)?.[1];
    if (bizCode === '-107') throw new Error('授权码已失效（-107）：请重新发起登录');
    if (bizCode === '-109') throw new Error('登录参数无效（-109）：缺少 guid 或 login_type');
    throw new Error(`登录响应里没有 access_token（HTTP ${response.status}）${text ? `：${text.slice(0, 160)}` : ''}`);
  }
  const openid = cookies['openid'] ?? '';
  if (openid === '') throw new Error('登录响应缺少 openid，无法与设备绑定');
  const refreshToken = cookies['refreshtoken'] ?? '';
  if (refreshToken === '') throw new Error('登录响应缺少 refresh_token，该账号将无法自动续期');
  const rawExpire = Number(cookies['access_token_expire_time'] ?? '');
  // QQ 30 天、微信 2 小时（上游没给绝对值时的兜底）。
  const fallbackTtl = String(loginType) === '2' ? 2 * 3600_000 : 30 * 24 * 3600_000;
  const expiresAt = Number.isFinite(rawExpire) && rawExpire > 0
    ? (rawExpire > 1e12 ? rawExpire : rawExpire * 1000)
    : Date.now() + fallbackTtl;
  const nickname = cookies['nickname'];
  return {
    access_token: accessToken,
    refresh_token: refreshToken,
    openid,
    guid,
    login_type: String(loginType) === '2' ? '2' : '1',
    ...(nickname === undefined || nickname === '' ? {} : { nickname }),
    expires_at: String(expiresAt),
  };
}

/**
 * 起浏览器走一次扫码登录。返回凭据对象；用户取消 / 超时返回 null。
 */
export async function loginViaBrowser({ loginType, timeoutMs = LOGIN_TIMEOUT_MS, log } = {}) {
  const executable = findBrowser();
  if (executable === null) {
    throw new Error('找不到 Chromium 内核浏览器（Chrome / Edge）。可设置 MARVIS_LOGIN_CHROME 指向浏览器 exe。');
  }
  const guid = newDeviceGuid();
  const { url, state } = authorizeUrlOf(loginType, guid);
  const port = await pickFreePort();
  const profileDir = mkdtempSync(join(tmpdir(), 'marvis-login-'));
  const child = spawn(executable, [
    `--remote-debugging-port=${port}`,
    `--remote-allow-origins=*`,
    `--user-data-dir=${profileDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-networking',
    '--disable-sync',
    '--lang=zh-CN',
    '--window-size=1024,800',
    url,
  ], { stdio: 'ignore', windowsHide: false, detached: false });

  const deadline = Date.now() + timeoutMs;
  let cdp;
  let captured;
  try {
    cdp = await connectPage(port, Math.min(deadline, Date.now() + 30_000));
    cdp.on((event) => {
      if (event.method !== 'Fetch.requestPaused') return;
      const params = event.params ?? {};
      const requestId = params.requestId;
      const requestUrl = params.request?.url;
      if (typeof requestId !== 'string' || typeof requestUrl !== 'string') return;
      if (!isCallbackUrl(requestUrl)) {
        void cdp.send('Fetch.continueRequest', { requestId }, 5000).catch(() => {});
        return;
      }
      captured = requestUrl;
      log?.(`[marvis] 已截停授权回调：${requestUrl.slice(0, 120)}`);
      void cdp.send('Fetch.fulfillRequest', {
        requestId,
        responseCode: 200,
        responseHeaders: [{ name: 'Content-Type', value: 'text/html; charset=utf-8' }],
        body: Buffer.from(CALLBACK_PAGE, 'utf8').toString('base64'),
      }, 5000).catch(() => {});
    });
    await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*marvis_oauth*', requestStage: 'Request' }] }, 15_000);

    // 等用户扫码
    while (Date.now() < deadline) {
      if (captured !== undefined) break;
      if (child.exitCode !== null) break;
      await sleep(500);
    }
  } finally {
    if (cdp !== undefined) cdp.close();
    try {
      child.kill();
    } catch {
      /* 已退出 */
    }
    // 稍等进程退出再删临时 profile（Windows 上文件可能仍被占用）。
    await sleep(300);
    try {
      rmSync(profileDir, { recursive: true, force: true });
    } catch {
      /* profile 删除失败不影响登录结果 */
    }
  }

  if (captured === undefined) return null;
  const parsed = new URL(captured);
  if (parsed.searchParams.has('error')) {
    log?.(`[marvis] 用户未完成授权：${parsed.searchParams.get('error')}`);
    return null;
  }
  const code = parsed.searchParams.get('code');
  if (code === null || code === '') return null;
  return await exchangeCode({ code, loginType, guid, state });
}
