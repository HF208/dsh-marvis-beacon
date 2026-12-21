/**
 * 面板用的 HTTP 接口：`POST /dsh-marvis-beacon/api`。
 *
 * 请求体是 `{ action, ... }`，响应 `{ ok, ... }`。同源检查与 tokenbank 同口径：
 * 带 Identity 的写操作绝不能跨源。
 */
import { listAccounts, removeAccount, refreshAccount, saveCredential } from './accounts.js';
import { probeView, readProbeState, runProbe, writeProbeState } from './probe.js';
import { findBrowser, loginViaBrowser } from './login.js';
import { findBeaconAddon } from './beacon.js';
import {
  clearAllExhausted,
  clearExhausted,
  markExhausted,
  readSettings,
  setActiveAccount,
  writeSettings,
} from './settings.js';

export const API_ROUTE = '/dsh-marvis-beacon/api';
const MAX_BODY = 64 * 1024;

/** 正在进行的登录（同一时刻只允许一个）。 */
let pendingLogin = null;
let lastLoginResult = null;

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (chunk) => {
      data += chunk;
      if (data.length > MAX_BODY) {
        req.destroy();
        reject(new Error('请求体过大'));
      }
    });
    req.on('end', () => {
      if (!data.trim()) return resolve({});
      try {
        resolve(JSON.parse(data));
      } catch {
        reject(new Error('请求体不是合法 JSON'));
      }
    });
    req.on('error', reject);
  });
}

/** 账号视图（不含 token 全值）。 */
function publicAccount(a) {
  return {
    id: a.id,
    nickname: a.nickname,
    loginType: a.loginType,
    openidMasked: a.openid ? `${a.openid.slice(0, 6)}…${a.openid.slice(-4)}` : '',
    expiresAt: a.expiresAt,
    expired: a.expired,
    hasRefresh: a.hasRefresh,
  };
}

/** 汇总状态。 */
function statusPayload() {
  const accounts = listAccounts();
  const probe = probeView(readProbeState());
  const settings = readSettings();
  const exhausted = settings.exhausted || {};
  const usable = accounts.filter((a) => !a.expired);
  const fresh = usable.filter((a) => exhausted[a.id] === undefined);
  // 当前实际使用的账号：手动指定优先，否则第一个未用尽的
  const activeId = settings.activeAccountId && fresh.some((a) => a.id === settings.activeAccountId)
    ? settings.activeAccountId
    : (fresh[0]?.id ?? null);
  return {
    accounts: accounts.map((a) => ({
      ...publicAccount(a),
      exhausted: exhausted[a.id] !== undefined,
      exhaustedReason: exhausted[a.id]?.reason ?? null,
      exhaustedAt: exhausted[a.id]?.exhaustedAt ?? null,
      active: a.id === activeId,
    })),
    usable: usable.length,
    fresh: fresh.length,
    total: accounts.length,
    activeAccountId: activeId,
    manualActiveAccountId: settings.activeAccountId,
    exhaustedCount: Object.keys(exhausted).length,
    allExhausted: usable.length > 0 && fresh.length === 0,
    probe,
    beaconReady: findBeaconAddon() !== null,
    browserReady: findBrowser() !== null,
    login: pendingLogin === null
      ? { running: false, last: lastLoginResult }
      : { running: true, loginType: pendingLogin.loginType, startedAt: pendingLogin.startedAt },
  };
}

/** 处理一次 action。 */
async function dispatch(body) {
  const action = String(body.action ?? '');
  switch (action) {
    case 'status':
      return { ok: true, ...statusPayload() };

    case 'login': {
      if (pendingLogin !== null) {
        return { ok: false, error: '已有登录进行中，请先完成或等待超时' };
      }
      const loginType = String(body.loginType ?? '1') === '2' ? '2' : '1';
      const startedAt = Date.now();
      pendingLogin = { loginType, startedAt };
      lastLoginResult = null;
      // 同步执行（浏览器要弹出来给用户扫码）；不 await 到 dispatch 之外。
      try {
        const credential = await loginViaBrowser({
          loginType,
          log: (m) => console.log(m),
        });
        if (credential === null) {
          lastLoginResult = { ok: false, error: '登录已取消或超时' };
          return { ok: false, error: lastLoginResult.error };
        }
        const saved = saveCredential(credential);
        lastLoginResult = { ok: true, accountId: saved.id, nickname: saved.nickname };
        // 新账号登录成功 ⇒ 重置探针退避，让它尽早验证一次。
        const st = readProbeState();
        writeProbeState({ ...st, strikes: 0, nextRunAt: 0 });
        return { ok: true, account: publicAccount(saved), ...statusPayload() };
      } catch (error) {
        const message = String((error && error.message) || error);
        lastLoginResult = { ok: false, error: message };
        return { ok: false, error: message };
      } finally {
        pendingLogin = null;
      }
    }

    case 'remove': {
      const id = String(body.id ?? '');
      if (id === '') return { ok: false, error: '缺少账号 id' };
      const removed = removeAccount(id);
      return { ok: removed, ...(removed ? {} : { error: '账号不存在' }), ...statusPayload() };
    }

    case 'refresh': {
      const id = String(body.id ?? '');
      if (id === '') return { ok: false, error: '缺少账号 id' };
      try {
        const saved = await refreshAccount(id);
        return { ok: true, account: publicAccount(saved), ...statusPayload() };
      } catch (error) {
        const message = String((error && error.message) || error);
        const fatal = error && error.name === 'RefreshTokenExpiredError';
        return { ok: false, error: message, needRelogin: fatal === true, ...statusPayload() };
      }
    }

    case 'probe': {
      const st = await runProbe(readProbeState());
      return { ok: st.lastResult === 'ok', probe: probeView(st), ...statusPayload() };
    }

    case 'probe-config': {
      const st = readProbeState();
      const next = { ...st };
      if (typeof body.enabled === 'boolean') next.enabled = body.enabled;
      if (typeof body.intervalMs === 'number' && body.intervalMs >= 60_000) {
        next.intervalMs = Math.min(Math.trunc(body.intervalMs), 24 * 3600_000);
      }
      writeProbeState(next);
      return { ok: true, ...statusPayload() };
    }

    case 'switch': {
      // 手动切到某个账号；传 null / '' 回到自动（第一个未用尽的）。
      const id = body.id === undefined || body.id === null || body.id === '' ? null : String(body.id);
      if (id !== null) {
        const exists = listAccounts().some((a) => a.id === id);
        if (!exists) return { ok: false, error: `账号不存在：${id}` };
      }
      setActiveAccount(id);
      return { ok: true, ...statusPayload() };
    }

    case 'exhaust': {
      // 手动把一个账号标记为用尽（不想再自动用它）。
      const id = String(body.id ?? '');
      if (id === '') return { ok: false, error: '缺少账号 id' };
      markExhausted(id, 'manual', '用户手动标记为已用尽');
      return { ok: true, ...statusPayload() };
    }

    case 'reset': {
      // 清掉一个账号的用尽标记。
      const id = String(body.id ?? '');
      if (id === '') return { ok: false, error: '缺少账号 id' };
      clearExhausted(id);
      return { ok: true, ...statusPayload() };
    }

    case 'reset-all': {
      clearAllExhausted();
      return { ok: true, ...statusPayload() };
    }

    case 'throttle': {
      // 调整节流参数
      const settings = readSettings();
      const next = { ...settings };
      if (typeof body.minIntervalMs === 'number' && body.minIntervalMs >= 500) {
        next.minIntervalMs = Math.min(Math.trunc(body.minIntervalMs), 300_000);
      }
      if (typeof body.maxPerMinute === 'number' && body.maxPerMinute >= 1) {
        next.maxPerMinute = Math.min(Math.trunc(body.maxPerMinute), 60);
      }
      writeSettings({ ...next });
      return { ok: true, ...statusPayload() };
    }

    default:
      return { ok: false, error: `未知操作：${action}` };
  }
}

/** 注册 HTTP 路由。返回清理函数。 */
export function registerApi(webServer) {
  return webServer.register({
    kind: 'exact',
    path: API_ROUTE,
    handler: async (req, res) => {
      const send = (statusCode, payload) => {
        res.writeHead(statusCode, {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(JSON.stringify(payload));
      };
      // 同源检查
      const origin = req.headers?.origin;
      if (typeof origin === 'string' && origin !== '') {
        let sameOrigin = false;
        try {
          sameOrigin = new URL(origin).host === req.headers.host;
        } catch {
          sameOrigin = false;
        }
        if (!sameOrigin) {
          send(403, { ok: false, error: '拒绝跨源请求' });
          return;
        }
      }
      if (req.method !== 'POST') {
        send(200, { ok: true, service: 'dsh-marvis-beacon', route: API_ROUTE });
        return;
      }
      let body;
      try {
        body = await readBody(req);
      } catch (error) {
        send(200, { ok: false, error: error.message });
        return;
      }
      try {
        send(200, await dispatch(body));
      } catch (error) {
        send(200, { ok: false, error: String((error && error.message) || error) });
      }
    },
  });
}
