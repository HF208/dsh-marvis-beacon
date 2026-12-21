/**
 * 独立 Marvis 适配器。
 *
 * 用 pi-ai 的 openai-completions 消费 SSE（协议层交给 pi-ai），本地 shim 负责
 * 补真 uskey 并转发腾讯云端。不依赖 dsh-providers-hub 的任何模块。
 */
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { MARVIS_MODELS, loadMarvisAccounts } from './beacon.js';

const DEFAULT_CONTEXT_WINDOW = 1_000_000;
const DEFAULT_MAX_TOKENS = 32_768;

/**
 * 从 DSH profile 的 node_modules 动态加载 pi-ai。
 *
 * 插件在 workspace 目录里，Node 的裸说明符解析找不到 profile 的依赖，所以用绝对
 * 文件路径 import。pi-ai 是宿主提供的包，版本随 DSH 走。
 */
async function loadPiAi() {
  const home = process.env.DSH_HOME || join(homedir(), '.dsh');
  const dist = join(home, 'profiles', 'desktop', 'node_modules', '@earendil-works', 'pi-ai', 'dist');
  const index = join(dist, 'index.js');
  if (!existsSync(index)) {
    throw new Error('dsh-marvis-beacon: 找不到 @earendil-works/pi-ai（应从 DSH profile 的 node_modules 加载）');
  }
  const root = await import(pathToFileURL(index).href);
  const api = await import(pathToFileURL(join(dist, 'api', 'openai-completions.js')).href);
  return { createProvider: root.createProvider, openaiCompletions: api };
}

/** 解析工具参数（DSH 存的是 JSON 字符串）。 */
function parseArguments(raw) {
  if (typeof raw !== 'string' || raw.length === 0) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : { value: parsed };
  } catch {
    return { raw };
  }
}

function flattenText(message) {
  return (message.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
}

/** DSH 的 tools 定义 → pi-ai 的 tools 定义。 */
function toolsOf(options) {
  const tools = (options.tools || []).map((tool) => ({
    name: tool.name,
    description: tool.description,
    parameters: tool.parameters,
  }));
  return tools.length > 0 ? tools : undefined;
}

/** DSH 消息 → pi-ai context。 */
function toPiContext(options) {
  const messages = [];
  const toolNames = new Map();
  for (const msg of options.messages || []) {
    if (msg.role === 'system') {
      const text = flattenText(msg);
      if (text.length > 0) messages.push({ role: 'user', content: text, timestamp: 0 });
      continue;
    }
    if (msg.role === 'assistant') {
      const content = [];
      for (const block of msg.content || []) {
        if (block.type === 'text') content.push({ type: 'text', text: block.text });
        else if (block.type === 'reasoning' || block.type === 'thinking') content.push({ type: 'thinking', thinking: block.text });
        else if (block.type === 'tool-call') {
          content.push({ type: 'toolCall', id: block.id, name: block.name, arguments: parseArguments(block.arguments) });
          toolNames.set(block.id, block.name);
        }
      }
      messages.push({
        role: 'assistant',
        content,
        api: 'openai-completions',
        provider: 'marvis-beacon',
        model: options.model,
        usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
        stopReason: content.some((b) => b.type === 'toolCall') ? 'toolUse' : 'stop',
        timestamp: 0,
      });
      continue;
    }
    if (msg.role === 'tool') {
      const text = flattenText(msg);
      messages.push({
        role: 'toolResult',
        toolCallId: msg.toolCallId || '',
        toolName: toolNames.get(msg.toolCallId) || 'tool',
        content: [{ type: 'text', text: text || '(no output)' }],
        isError: msg.isError === true,
        timestamp: 0,
      });
      continue;
    }
    if (msg.role === 'developer') continue;
    // user
    const content = [];
    for (const block of msg.content || []) {
      if (block.type === 'text') content.push({ type: 'text', text: block.text });
      else if (block.type === 'image') {
        // 图片：DSH 的 image 块带 attachmentId；pi-ai 需要可读的 data URL，这里先降级为占位文本
        content.push({ type: 'text', text: '[image omitted: marvis-beacon 暂未接入图片附件]' });
      }
    }
    if (content.length === 0) content.push({ type: 'text', text: '' });
    messages.push({ role: 'user', content, timestamp: 0 });
  }
  return { messages };
}

function mapUsage(usage) {
  if (!usage) return undefined;
  return {
    inputTokens: usage.input || 0,
    outputTokens: usage.output || 0,
    ...(usage.cacheRead > 0 ? { cacheReadTokens: usage.cacheRead } : {}),
    ...(usage.cacheWrite > 0 ? { cacheWriteTokens: usage.cacheWrite } : {}),
  };
}

function mapStopReason(message) {
  // DSH 的 FinishReason 是对象（{ kind }），不是字符串。
  switch (message.stopReason) {
    case 'length': return { kind: 'max-tokens' };
    case 'toolUse': return { kind: 'tool-calls' };
    case 'aborted': return { kind: 'aborted', failure: { message: message.errorMessage || 'pi-ai stream aborted', code: 'ABORTED' } };
    case 'error': return { kind: 'error', failure: { message: message.errorMessage || 'pi-ai stream error', code: 'UPSTREAM_ERROR' } };
    default: return { kind: 'stop' };
  }
}

/** 从 pi-ai 事件流转成 DSH 的 StreamChunk。 */
async function* toStreamChunks(events) {
  const toolIds = new Map();
  for await (const event of events) {
    switch (event.type) {
      case 'start':
        break;
      case 'text_start':
        yield { type: 'block-start', index: event.contentIndex, blockType: 'text' };
        break;
      case 'text_delta':
        yield { type: 'text-delta', index: event.contentIndex, text: event.delta };
        break;
      case 'text_end':
        yield { type: 'block-end', index: event.contentIndex, block: { type: 'text', text: event.content } };
        break;
      case 'thinking_start':
        yield { type: 'block-start', index: event.contentIndex, blockType: 'reasoning' };
        break;
      case 'thinking_delta':
        yield { type: 'reasoning-delta', index: event.contentIndex, text: event.delta };
        break;
      case 'thinking_end':
        yield { type: 'block-end', index: event.contentIndex, block: { type: 'reasoning', text: event.content } };
        break;
      case 'toolcall_start': {
        const partial = event.partial?.content?.[event.contentIndex];
        const id = partial?.type === 'toolCall' ? partial.id ?? '' : '';
        const name = partial?.type === 'toolCall' ? partial.name ?? '' : '';
        toolIds.set(event.contentIndex, { id, name });
        yield { type: 'block-start', index: event.contentIndex, blockType: 'tool-call' };
        break;
      }
      case 'toolcall_delta': {
        const known = toolIds.get(event.contentIndex);
        yield {
          type: 'tool-call-delta',
          index: event.contentIndex,
          id: known?.id ?? '',
          ...(known?.name ? { name: known.name } : {}),
          argumentsDelta: event.delta,
        };
        break;
      }
      case 'toolcall_end':
        yield {
          type: 'block-end',
          index: event.contentIndex,
          block: { type: 'tool-call', id: event.toolCall.id, name: event.toolCall.name, arguments: JSON.stringify(event.toolCall.arguments) },
        };
        break;
      case 'done': {
        const usage = mapUsage(event.message?.usage);
        if (usage) yield { type: 'usage', usage };
        yield { type: 'finish', reason: mapStopReason(event.message || {}) };
        return;
      }
      case 'error': {
        const msg = event.error?.errorMessage || event.error?.message || event.reason || 'stream error';
        throw new Error('marvis: ' + String(msg).slice(0, 400));
      }
      default:
        break;
    }
  }
  yield { type: 'finish', reason: { kind: 'stop' } };
}

export class MarvisBeaconAdapter {
  #providerId;
  #displayName;
  #baseUrl;
  #provider = null;

  constructor(options = {}) {
    this.#providerId = options.providerId || 'marvis-beacon';
    this.#displayName = options.displayName || 'Marvis（Beacon）';
    this.#baseUrl = options.baseUrl || '';
  }

  /** 懒加载 pi-ai 并构建 provider。 */
  async #ensureProvider() {
    if (this.#provider) return this.#provider;
    const { createProvider, openaiCompletions } = await loadPiAi();
    this.#provider = createProvider({
      id: this.#providerId,
      name: this.#displayName,
      baseUrl: this.#baseUrl,
      auth: { apiKey: { name: 'marvis-beacon loopback', resolve: async () => ({ auth: { apiKey: 'loopback' } }) } },
      models: this.#wireModels(),
      api: openaiCompletions,
    });
    return this.#provider;
  }

  #wireModels() {
    return MARVIS_MODELS.map((m) => ({
      id: m.id,
      name: m.name,
      api: 'openai-completions',
      provider: this.#providerId,
      baseUrl: this.#baseUrl,
      reasoning: true,
      input: m.supportsImage ? ['text', 'image'] : ['text'],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: m.contextWindow || DEFAULT_CONTEXT_WINDOW,
      maxTokens: m.maxTokens || DEFAULT_MAX_TOKENS,
    }));
  }

  providerInfo(provider) {
    return { id: provider || this.#providerId, name: this.#displayName };
  }

  providerRetryPolicy() {
    return undefined;
  }

  imageRequestPricing() {
    return undefined;
  }

  listModels(provider) {
    const accounts = loadMarvisAccounts();
    if (accounts.length === 0) return [];
    return MARVIS_MODELS.map((m) => ({
      provider,
      id: m.id,
      name: m.name,
      inputModalities: m.supportsImage ? ['text', 'image'] : ['text'],
    }));
  }

  listAllModels() {
    return MARVIS_MODELS.map((m) => ({ id: m.id, name: m.name }));
  }

  resolveModel(provider, model) {
    const m = MARVIS_MODELS.find((x) => x.id === model) || MARVIS_MODELS[0];
    return {
      provider,
      id: m.id,
      name: m.name,
      inputModalities: m.supportsImage ? ['text', 'image'] : ['text'],
      context: { contextWindow: m.contextWindow || DEFAULT_CONTEXT_WINDOW },
      defaultMaxTokens: m.maxTokens || DEFAULT_MAX_TOKENS,
    };
  }

  async prepareCall(provider, model, _signal) {
    return { model: this.resolveModel(provider, model), stream: (options) => this.stream(options) };
  }

  async *stream(options) {
    const provider = await this.#ensureProvider();
    const model = this.#wireModels().find((m) => m.id === options.model) || this.#wireModels()[0];
    const context = toPiContext(options);
    // DSH 把系统提示放在顶层 options.system（不在 messages 里）；pi-ai 要 systemPrompt。
    if (typeof options.system === 'string' && options.system.length > 0) {
      context.systemPrompt = options.system;
    }
    const events = provider.stream(model, context, {
      apiKey: 'loopback',
      signal: options.signal,
      maxRetries: 0,
      timeoutMs: 180000,
      ...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
      ...(options.maxTokens !== undefined ? { maxTokens: options.maxTokens } : {}),
      ...(toolsOf(options) !== undefined ? { tools: toolsOf(options) } : {}),
    });
    yield* toStreamChunks(events);
  }
}