/**
 * dsh-marvis-beacon — 腾讯 Marvis 云端对话（Beacon uskey 版）。
 *
 * 为什么需要这个插件
 * ----------------
 * Marvis 对话端点（/v1/chat/completions）会拒绝 `Ual-Access-MarvisExt` 里没有**有效
 * uskey** 的请求，返回 HTTP 403 / 4100404「请求被风控拦截」。uskey 不是随便生成的随机
 * 串，而是腾讯 Beacon SDK 用客户端身份 + 设备参数签发的票据。
 *
 * 本插件独立实现 Marvis 接入：自己读 Jet Hub 里已登录的 Marvis 账号、自己用本机的
 * beacon_napi.node 签真 uskey、自己发请求并消费 SSE —— 不引用 dsh-providers-hub 的
 * 任何内部模块，所以 hub 升级不会影响它。
 */
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/** Beacon 应用 key（Marvis 客户端硬编码的客户端身份常量）。 */
const BEACON_APP_KEY = '0WIN06Y06DKV1IUQ';

/** 请求头里声明的客户端版本。 */
export const CLIENT_VERSION = '1.60.3700.78';

/** 用户代理（照抄 Marvis 客户端）。 */
export const MARVIS_USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Marvis/' + CLIENT_VERSION + ' Chrome/152.0.7977.130 Electron/44.7.0 Safari/537.36';

/** 上游模型网关。 */
export const MARVIS_BASE_URL = 'https://yybadaccess.3g.qq.com';
export const MARVIS_CHAT_URL = MARVIS_BASE_URL + '/v1/chat/completions';

/** Marvis 对话模型槽位（上行只有一个）。 */
export const MARVIS_MODELS = [
  {
    id: 'deepseek-v4-pro-external',
    name: 'DeepSeek V4.1 Flash',
    contextWindow: 1_000_000,
    maxTokens: 32_768,
    supportsImage: true,
  },
];

/** beacon 原生插件可能所在的位置。 */
function addonCandidates() {
  const home = process.env.DSH_HOME || join(homedir(), '.dsh');
  const list = [];
  if (process.env.MARVIS_BEACON_ADDON) list.push(process.env.MARVIS_BEACON_ADDON);
  list.push(join(home, 'marvis-native', 'beacon_napi.node'));
  return list;
}

/** 找到并加载 beacon 原生插件；不可用时返回 null。 */
export function findBeaconAddon() {
  for (const file of addonCandidates()) {
    if (existsSync(file)) return { file, version: CLIENT_VERSION };
  }
  return null;
}

const requireFromHere = createRequire(import.meta.url);
let cachedApi = null;
let cachedFile = null;

function loadAddon(addon) {
  if (!addon) return null;
  if (cachedApi && cachedFile === addon.file) return cachedApi;
  const api = requireFromHere(addon.file);
  if (typeof api?.init !== 'function' || typeof api?.setCommonParams !== 'function' || typeof api?.getUskey !== 'function') {
    return null;
  }
  cachedApi = api;
  cachedFile = addon.file;
  return api;
}

/** `Windows-<major>-<release>`，与客户端同形。 */
export function platformOsVersion() {
  const raw = process.release?.name === 'node' ? '' : '';
  try {
    const rel = requireFromHere('node:os').release();
    if (/^\d+\./.test(rel)) return 'Windows-' + rel.split('.')[0] + '-' + rel;
  } catch {
    /* ignore */
  }
  return 'Windows-10-10.0.26200';
}

/** Beacon 期望的登录类型：QQ=1，WX=2。 */
function beaconLoginType(loginType) {
  return String(loginType) === '2' ? '2' : '1';
}

/** busInfo：字段顺序固定，SDK 会对原字符串签名。 */
function buildBusInfo(credentials, ticket) {
  return [
    'marvisAgentTag=main',
    'marvisConversationID=' + ticket.conversationId,
    'marvisResponseID=' + ticket.responseId,
    'marvisScene=agent_chat',
    'model=' + ticket.model,
    'nonce=' + ticket.nonce,
    'originOpenID=' + credentials.openid,
  ].join('&');
}

function newTicketContext(model) {
  const hex = () => randomUUID().replace(/-/g, '');
  return {
    conversationId: 'conv_' + hex(),
    responseId: 'resp_' + hex(),
    nonce: randomUUID(),
    model,
  };
}

function qimeiOf(api) {
  try {
    const q = api?.getQimei?.();
    if (typeof q === 'string' && q.length > 0) return q;
    if (q && typeof q === 'object') {
      const v = q.qimei36 ?? q.qimei ?? q.value;
      if (typeof v === 'string' && v.length > 0) return v;
    }
  } catch {
    /* ignore */
  }
  return '';
}

/**
 * 签一张真 uskey 票据。返回 null 表示本机没有可用的 beacon 组件或签发失败。
 */
/** 上一次 init 的身份指纹：同一身份不重复 init（SDK 的 init 是进程级全局状态）。 */
let initedFingerprint = null;

export function mintTicket(credentials, model) {
  const addon = findBeaconAddon();
  if (!addon) return null;
  let api;
  try {
    api = loadAddon(addon);
  } catch {
    return null;
  }
  if (!api) return null;
  const fingerprint = credentials.guid + '|' + credentials.openid + '|' + credentials.loginType + '|' + addon.version;
  if (initedFingerprint !== fingerprint) {
    try {
      api.init(BEACON_APP_KEY, addon.version);
      api.setCommonParams({
        guid: credentials.guid,
        login_openid: credentials.openid,
        login_type: beaconLoginType(credentials.loginType),
      });
      initedFingerprint = fingerprint;
    } catch {
      return null;
    }
  }
  const ticket = newTicketContext(model);
  let uskey;
  try {
    uskey = api.getUskey('marvis', buildBusInfo(credentials, ticket));
  } catch {
    return null;
  }
  if (typeof uskey !== 'string' || uskey.length < 256 || uskey.length > 4096) return null;
  return { uskey, qimei36: qimeiOf(api), ticket, addonVersion: addon.version };
}

/** 组装完整请求头（含真 uskey）。 */
export function buildHeaders(credentials, ticket) {
  const ext = {
    qimei36: ticket.qimei36,
    osVersion: platformOsVersion(),
    guid: credentials.guid,
    uskey: ticket.uskey,
    nonce: ticket.ticket.nonce,
    reqScene: 1,
    taskType: 'user',
    clientVersion: ticket.addonVersion,
    isIoa: false,
  };
  return {
    'Content-Type': 'application/json',
    Accept: 'application/json',
    'User-Agent': MARVIS_USER_AGENT,
    'Ual-Access-Openid': credentials.openid,
    'Ual-Access-Access-Token': credentials.accessToken,
    'Ual-Access-Login-Type': credentials.loginType,
    'Ual-Access-Guid': credentials.guid,
    'Ual-Access-MarvisExt': JSON.stringify(ext),
    'Ual-Access-Requestid': randomUUID(),
    'Marvis-AgentTag': 'main',
    'Marvis-Conversation-ID': ticket.ticket.conversationId,
    'Marvis-Response-ID': ticket.ticket.responseId,
    'Marvis-Scene': 'agent_chat',
    'Marvis-Protocol-Version': '1000',
    'X-Device-GUID': credentials.guid,
  };
}

/**
 * 读可用的 Marvis 账号。
 *
 * 从凭据库直读（不依赖 Jet Hub 的 enabled / providerClosed 开关），只返回未过期的。
 * 读取逻辑在 `accounts.js` —— 面板、shim、适配器共用同一份，避免两套判据。
 */
export { listUsableAccounts as loadMarvisAccounts } from './accounts.js';
