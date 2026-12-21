/**
 * 续期 Marvis access_token。
 *
 * 端点：`POST /marvis_client_login/marvis_refresh_token`，body 里的 `loginType`
 * 恒为字面量 `"Marvis"`（**不是** QC/WX 码 —— 那个只用于授权页）。
 *
 * 请求头要带业务签名（`Ual-Access-Signature` = md5(body + timestamp + accessKey + nonce)），
 * 与推理端点相反：推理端点带签名会被判「登录态过期」。
 */
import { createHash } from 'node:crypto';
import { MARVIS_BASE_URL, MARVIS_USER_AGENT } from './beacon.js';

/** 解析过期时刻（毫秒）；秒 / 毫秒 / 字符串都兼容。 */
function parseExpiry(raw) {
  if (raw === undefined || raw === null || raw === '') return null;
  const n = Number(raw);
  if (Number.isFinite(n)) return n > 1e12 ? n : n * 1000;
  const d = Date.parse(String(raw));
  return Number.isNaN(d) ? null : d;
}

/** 业务接口用的 accessKey（客户端身份常量）。 */
const ACCESS_KEY = 'fpzkeTlcGLVP37qiOWd29MyaOqaJYxMi';
/** 业务 id。 */
const BUSINESS_ID = 'marvis_client';
/** 续期端点。 */
const REFRESH_PATH = '/marvis_client_login/marvis_refresh_token';

function ualSignature(query, timestamp, nonce) {
  return createHash('md5').update(`${query}${timestamp}${ACCESS_KEY}${nonce}`).digest('hex');
}

function businessHeaders(credential, body) {
  const timestamp = String(Date.now());
  const nonce = String(1000 + Math.floor(Math.random() * 9000));
  return {
    Accept: '*/*',
    'Content-Type': 'application/json; charset=utf-8',
    'User-Agent': MARVIS_USER_AGENT,
    'Ual-Access-Businessid': BUSINESS_ID,
    'Ual-Access-Timestamp': timestamp,
    'Ual-Access-Nonce': nonce,
    'Ual-Access-Signature': ualSignature(body, timestamp, nonce),
    'Ual-Access-Guid': credential.guid ?? '',
    'Ual-Access-Access-Token': credential.access_token ?? '',
    'Ual-Access-Login-Type': String(credential.login_type) === '2' ? '2' : '1',
    'Ual-Access-Openid': credential.openid ?? '',
  };
}

/** 上游的 `expires_in` 是字符串（"7200"），必须宽容解析。 */
function readExpiresIn(value) {
  const parsed = typeof value === 'number'
    ? value
    : typeof value === 'string' && value.trim() !== '' ? Number(value.trim()) : Number.NaN;
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

/**
 * 续期一条凭据，返回新的凭据对象（不改原对象）。
 *
 * `-107` / `-101` 是终态（refresh_token 已死），抛出的错误 `name` 设为
 * `RefreshTokenExpiredError`，调用方据此提示「需要重新登录」而不是无限重试。
 */
export async function refreshMarvisToken(credential) {
  if (typeof credential.refresh_token !== 'string' || credential.refresh_token === '') {
    throw new Error('该账号没有 refresh_token，无法续期（需要重新登录）');
  }
  const body = JSON.stringify({
    userInfo: {
      openId: credential.openid,
      refreshToken: credential.refresh_token,
      accessToken: credential.access_token,
      // 恒为 Marvis 这个字面量，不是 QC/WX。
      loginType: 'Marvis',
    },
  });
  const response = await fetch(`${MARVIS_BASE_URL}${REFRESH_PATH}`, {
    method: 'POST',
    headers: businessHeaders(credential, body),
    body,
    signal: AbortSignal.timeout(30_000),
  });
  const text = await response.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(`续期响应不是 JSON（HTTP ${response.status}）：${text.slice(0, 200)}`);
  }
  if (json.code !== 0) {
    const message = `续期失败（code ${String(json.code)} ${String(json.msg ?? '')}）`;
    if (json.code === -107 || json.code === -101) {
      const fatal = new Error(message);
      fatal.name = 'RefreshTokenExpiredError';
      throw fatal;
    }
    throw new Error(message);
  }
  const info = json.user_info ?? {};
  const accessToken = typeof info.access_token === 'string' && info.access_token !== ''
    ? info.access_token
    : credential.access_token;
  const refreshToken = typeof info.refresh_token === 'string' && info.refresh_token !== ''
    ? info.refresh_token
    : credential.refresh_token;
  const expiresIn = readExpiresIn(info.expires_in);
  const previousExpiry = parseExpiry(credential.expires_at);
  const expiresAt = expiresIn === undefined
    ? previousExpiry
    : Date.now() + expiresIn * 1000;
  return {
    ...credential,
    access_token: accessToken,
    refresh_token: refreshToken,
    ...(expiresAt === null ? {} : { expires_at: String(expiresAt) }),
  };
}
