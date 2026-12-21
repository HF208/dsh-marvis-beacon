/**
 * 账号存取：读凭据库、写入新登录、续期、管理（删除 / 启用）。
 *
 * 凭据全部落在 `~/.dsh/.credentials.yaml` 的 `refs.MARVIS_ACCOUNT_<ID>` 里，
 * 与 Jet Hub 完全同构 —— 所以那个渠道的登录态能被本插件直接复用，本插件登录的
 * 账号也能被 Jet Hub 看到（如果它被重新打开）。
 *
 * 为什么要自己写而不是走 credentials 服务：插件是 workspace 里的 link，
 * `ctx.get('credentials')` 在宿主装配里可用，但**面板需要在没有会话上下文时也能
 * 读账号列表**（比如路由直接处理 HTTP 请求）。这里做成纯文件读写，两条路径都稳。
 */
import { createRequire } from 'node:module';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';

const requireFromHere = createRequire(import.meta.url);

/** 凭据库里 Marvis 账号的前缀。 */
export const ACCOUNT_PREFIX = 'MARVIS_ACCOUNT_';

function dshHome() {
  return process.env.DSH_HOME || join(homedir(), '.dsh');
}

export function credentialsPath() {
  return join(dshHome(), '.credentials.yaml');
}

/** 加载 js-yaml（在 profile 的 node_modules 里）。 */
function loadYaml() {
  const home = dshHome();
  const tries = [
    join(home, 'profiles', 'desktop', 'node_modules', 'js-yaml'),
    join(home, 'profiles', 'desktop', 'node_modules', 'js-yaml', 'dist'),
  ];
  for (const dir of tries) {
    try {
      return requireFromHere(dir);
    } catch {
      /* 下一个 */
    }
  }
  return null;
}

/**
 * 读整份凭据文件。
 *
 * 返回 `{ doc, refs }`；`doc` 是解析后的完整对象（写回时保留其它键）。
 * yaml 不可用时退回轻量扫描，此时 `doc` 为 null，写入会被拒绝。
 */
export function readCredentials() {
  const path = credentialsPath();
  if (!existsSync(path)) return { doc: null, refs: {}, path, writable: false };
  const yaml = loadYaml();
  if (yaml !== null) {
    try {
      const doc = yaml.load(readFileSync(path, 'utf8'));
      if (doc && typeof doc === 'object') {
        return { doc, refs: doc.refs || {}, path, writable: true, yaml };
      }
    } catch {
      /* 落到兜底扫描 */
    }
  }
  // 兜底：只扫 refs: 段（写入被禁用，避免破坏文件）。
  const refs = {};
  let inRefs = false;
  for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
    if (/^refs:\s*$/.test(line)) { inRefs = true; continue; }
    if (inRefs && /^\S/.test(line)) inRefs = false;
    if (!inRefs) continue;
    const m = line.match(/^\s{2}([A-Za-z0-9_]+):\s*(.*)$/);
    if (m === null) continue;
    let v = m[2].trim();
    if ((v.startsWith("'") && v.endsWith("'")) || (v.startsWith('"') && v.endsWith('"'))) v = v.slice(1, -1);
    refs[m[1]] = v.replace(/''/g, "'");
  }
  return { doc: null, refs, path, writable: false };
}

/**
 * 写回凭据文件（原子替换）。
 *
 * ⚠️ 只改 `refs` 段里本插件负责的键，其它内容原样保留 —— 这个文件同时装着
 * 十几个 provider 的凭据，整体重写会把别人格式弄丢。
 */
function writeCredentials(doc, yaml, path) {
  const text = yaml.dump(doc, { lineWidth: 0, noRefs: true, quotingType: "'", forceQuotes: true });
  const tmp = `${path}.tmp-${process.pid}`;
  writeFileSync(tmp, text, 'utf8');
  renameSync(tmp, path);
}

/** 解析过期时刻（毫秒）；秒 / 毫秒 / 字符串都兼容。 */
export function parseExpiry(raw) {
  if (raw === undefined || raw === null || raw === '') return null;
  const n = Number(raw);
  if (Number.isFinite(n)) return n > 1e12 ? n : n * 1000;
  const d = Date.parse(String(raw));
  return Number.isNaN(d) ? null : d;
}

/** 把一条凭据记录转成面板用的账号视图。 */
function toAccount(key, credential) {
  const expiresAt = parseExpiry(credential.expires_at);
  return {
    id: key,
    openid: credential.openid,
    guid: credential.guid,
    accessToken: credential.access_token,
    refreshToken: credential.refresh_token || '',
    loginType: String(credential.login_type) === '2' ? '2' : '1',
    nickname: credential.nickname || '',
    expiresAt,
    expired: expiresAt !== null && expiresAt <= Date.now(),
    hasRefresh: typeof credential.refresh_token === 'string' && credential.refresh_token !== '',
  };
}

/** 读全部 Marvis 账号（含已过期）。 */
export function listAccounts() {
  const { refs } = readCredentials();
  const out = [];
  for (const key of Object.keys(refs)) {
    if (!key.startsWith(ACCOUNT_PREFIX)) continue;
    let credential;
    try {
      credential = JSON.parse(refs[key]);
    } catch {
      continue;
    }
    if (!credential || !credential.access_token || !credential.openid || !credential.guid) continue;
    out.push(toAccount(key, credential));
  }
  // 未过期的排前面，其余按过期时间升序
  out.sort((a, b) => {
    if (a.expired !== b.expired) return a.expired ? 1 : -1;
    return (b.expiresAt || 0) - (a.expiresAt || 0);
  });
  return out;
}

/** 只读可用的账号（未过期）。 */
export function listUsableAccounts() {
  return listAccounts().filter((a) => !a.expired);
}

/** 生成一个新的账号 ref（避免与已有键撞车）。 */
function newAccountKey(refs) {
  for (let i = 0; i < 50; i += 1) {
    const suffix = randomBytes(4).toString('hex').toUpperCase();
    const key = ACCOUNT_PREFIX + suffix;
    if (refs[key] === undefined) return key;
  }
  throw new Error('无法生成新的账号 ID');
}

/**
 * 保存一条新登录的凭据。
 *
 * 同一个 openid + guid 再次登录时**覆盖原记录**（用户重新扫码就是刷新那条账号），
 * 否则新增。返回保存后的账号视图。
 */
export function saveCredential(credential) {
  const { doc, refs, path, writable, yaml } = readCredentials();
  if (!writable) throw new Error('凭据库不可写（js-yaml 不可用或文件格式异常）');

  let targetKey = null;
  for (const key of Object.keys(refs)) {
    if (!key.startsWith(ACCOUNT_PREFIX)) continue;
    let existing;
    try {
      existing = JSON.parse(refs[key]);
    } catch {
      continue;
    }
    if (existing?.openid === credential.openid && existing?.guid === credential.guid) {
      targetKey = key;
      break;
    }
  }
  const key = targetKey ?? newAccountKey(refs);
  doc.refs = doc.refs || {};
  doc.refs[key] = JSON.stringify(credential);
  writeCredentials(doc, yaml, path);
  return toAccount(key, credential);
}

/** 删除一个账号。 */
export function removeAccount(id) {
  const { doc, refs, path, writable, yaml } = readCredentials();
  if (!writable) throw new Error('凭据库不可写');
  if (refs[id] === undefined) return false;
  delete doc.refs[id];
  writeCredentials(doc, yaml, path);
  return true;
}

/** 按 id 取一条账号。 */
export function getAccount(id) {
  return listAccounts().find((a) => a.id === id) ?? null;
}

/**
 * 续期一条账号的 access_token。
 *
 * ⚠️ 上游的 access_token **通常不变**、只重置有效期，所以必须把新的 expires_at
 * 写回，否则调度器会以为它一直过期。
 */
export async function refreshAccount(id) {
  const { refs } = readCredentials();
  const raw = refs[id];
  if (raw === undefined) throw new Error(`账号不存在：${id}`);
  const credential = JSON.parse(raw);
  const { refreshMarvisToken } = await import('./refresh.js');
  const next = await refreshMarvisToken(credential);
  const { doc, path, writable, yaml } = readCredentials();
  if (!writable) throw new Error('凭据库不可写');
  doc.refs[id] = JSON.stringify(next);
  writeCredentials(doc, yaml, path);
  return toAccount(id, next);
}
