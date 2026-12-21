/**
 * dsh-marvis-beacon —— 腾讯 Marvis 的独立接入（Beacon uskey 版）。
 *
 * 为什么存在
 * ----------
 * Marvis 对话端点会拒绝 `Ual-Access-MarvisExt` 里没有有效 uskey 的请求（HTTP 403 /
 * 4100404）。Jet Hub 内置的 marvis 适配器用的是随机伪造 uskey，所以一直被拒。
 *
 * 本插件：
 *   1. 读 Jet Hub 里已登录的 Marvis 账号（复用其登录态，不用重新扫码）；
 *   2. 用本机 `~/.dsh/marvis-native/beacon_napi.node` 签真 uskey；
 *   3. 起一个本地 OpenAI 兼容 shim（127.0.0.1），由 pi-ai 的 openai-completions 消费 SSE。
 *
 * 不引用 dsh-providers-hub 的任何内部模块 —— hub 升级不会影响本插件。
 */
import { createShim } from './lib/shim.js';
import { MarvisBeaconAdapter } from './lib/adapter.js';
import { findBeaconAddon } from './lib/beacon.js';
import { registerApi } from './lib/api.js';
import { readProbeState, runProbe, writeProbeState } from './lib/probe.js';

export const name = 'llm-marvis-beacon';
export const inject = ['llm'];

export function apply(ctx, config = {}) {
  const logger = ctx.logger ?? console;
  const providerId = config.providerId || 'marvis-beacon';
  const displayName = config.displayName || 'Marvis（Beacon）';

  const addon = findBeaconAddon();
  if (!addon) {
    logger.warn?.('[dsh-marvis-beacon] 未找到 beacon_napi.node（~/.dsh/marvis-native/），marvis-beacon 不可用');
    return;
  }

  let shim;
  let registration;
  let adapter;

  void (async () => {
    try {
      shim = await createShim();
      logger.info?.(`[dsh-marvis-beacon] 本地 shim 已启动：${shim.baseUrl}`);
      adapter = new MarvisBeaconAdapter({ providerId, displayName, baseUrl: shim.baseUrl });
      registration = ctx.llm.registerAdapter([providerId], adapter);
      try { ctx.emit?.('llm/adapters-updated'); } catch { /* ignore */ }
    } catch (e) {
      logger.error?.(`[dsh-marvis-beacon] 启动失败：${String((e && e.stack) || e).slice(0, 400)}`);
      if (shim) await shim.close().catch(() => {});
    }
  })();

  // ── 面板 HTTP 接口（宿主没有 webServer 时跳过，不影响模型能力）─────────
  if (typeof ctx.inject === 'function') {
    ctx.inject(['webServer'], (child) => {
      child.effect(() => registerApi(child.webServer), 'dsh-marvis-beacon: http api');
    });
  }

  // ── 定时探针：按配置间隔发一次最小请求，判断风控是否解除 ──────────────
  const PROBE_TICK_MS = 60_000;
  const probeTimer = setInterval(() => {
    const state = readProbeState();
    if (state.enabled === false) return;
    const now = Date.now();
    if (state.nextRunAt > now) return;
    // 先占位，避免一次探测跑得久时被下一个 tick 重复触发。
    writeProbeState({ ...state, nextRunAt: now + state.intervalMs });
    void runProbe(state).then(
      (next) => logger.info?.(`[dsh-marvis-beacon] 探针：${next.lastResult === 'ok' ? '正常' : '仍被拦'} — ${next.lastError ?? 'ok'}`),
      (error) => logger.warn?.(`[dsh-marvis-beacon] 探针失败：${String((error && error.message) || error).slice(0, 200)}`),
    );
  }, PROBE_TICK_MS);
  if (typeof probeTimer.unref === 'function') probeTimer.unref();

  // 插件卸载时关闭 shim
  if (typeof ctx.effect === 'function') {
    ctx.effect(() => () => {
      clearInterval(probeTimer);
      try { registration?.dispose?.(); } catch { /* ignore */ }
      if (shim) return shim.close().catch(() => {});
      return undefined;
    });
  }
}
