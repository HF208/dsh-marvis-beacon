/**
 * 插件设置（当前使用账号、节流参数）。
 *
 * 为什么要落盘：shim 与面板 API 是两个独立的模块实例，共享「现在用哪个账号」
 * 只能靠一个双方都读得到的地方。放在 `~/.dsh/marvis-beacon/settings.json`。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

function stateDir() {
  const home = process.env.DSH_HOME || join(homedir(), '.dsh');
  return join(home, 'marvis-beacon');
}

export function settingsPath() {
  return join(stateDir(), 'settings.json');
}

/** 默认设置。 */
function defaults() {
  return {
    version: 1,
    /** 当前使用的账号 id；null = 自动取第一个可用账号。 */
    activeAccountId: null,
    /** 最小请求间隔（毫秒）。 */
    minIntervalMs: 4000,
    /** 每分钟最多请求数。 */
    maxPerMinute: 6,
    /**
     * 账号用尽记录：`{ [accountId]: { exhaustedAt, reason, detail } }`。
     *
     * 串行策略的核心：一个账号用到耗尽（额度/次数/失效）才换下一个，
     * 换过的账号不会再被自动选中，直到用户手动「重置」它。
     */
    exhausted: {},
    updatedAt: 0,
  };
}

export function readSettings() {
  const path = settingsPath();
  if (!existsSync(path)) return defaults();
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8'));
    if (parsed && typeof parsed === 'object') return { ...defaults(), ...parsed };
  } catch {
    /* 损坏当作默认 */
  }
  return defaults();
}

export function writeSettings(next) {
  const path = settingsPath();
  mkdirSync(dirname(path), { recursive: true });
  const value = { ...defaults(), ...next, updatedAt: Date.now() };
  writeFileSync(path, JSON.stringify(value, null, 2), 'utf8');
  return value;
}

/** 切换当前使用的账号；`null` 表示回到自动。 */
export function setActiveAccount(accountId) {
  const current = readSettings();
  return writeSettings({ ...current, activeAccountId: accountId ?? null });
}

/** 把一个账号标记为已用尽（串行用尽后换下一个）。 */
export function markExhausted(accountId, reason, detail) {
  const current = readSettings();
  const exhausted = { ...(current.exhausted || {}) };
  exhausted[accountId] = {
    exhaustedAt: Date.now(),
    reason: String(reason ?? 'unknown'),
    detail: String(detail ?? '').slice(0, 300),
  };
  return writeSettings({ ...current, exhausted, activeAccountId: null });
}

/** 清掉一个账号的「用尽」标记（面板上的「重置」）。 */
export function clearExhausted(accountId) {
  const current = readSettings();
  const exhausted = { ...(current.exhausted || {}) };
  if (exhausted[accountId] === undefined) return current;
  delete exhausted[accountId];
  return writeSettings({ ...current, exhausted });
}

/** 清掉全部「用尽」标记。 */
export function clearAllExhausted() {
  const current = readSettings();
  return writeSettings({ ...current, exhausted: {} });
}
