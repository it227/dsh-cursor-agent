import { createRequire } from 'node:module';
import { isAbsolute } from 'node:path';
import { Agent } from '@cursor/sdk';
import { listCursorModels, resolveCursorBaseURL } from './catalog.mjs';
import { resolveCursorApiKey } from './credentials.mjs';
import {
  applySavedModelOptions,
  mergeSavedWithCatalog,
  readConfigValue,
  readSavedModels,
  resolveModelInfo,
} from './models.mjs';
import { buildTurnPrompt, modelSelection } from './prompt.mjs';
import { createQueue } from './queue.mjs';

const PROVIDER = 'cursor';
const require = createRequire(import.meta.url);

export function cursorRuntimePackage(platform = process.platform, arch = process.arch) {
  return `@cursor/sdk-${platform}-${arch}`;
}

export function assertCursorRuntime(platform = process.platform, arch = process.arch) {
  const pkg = cursorRuntimePackage(platform, arch);
  try {
    require.resolve(`${pkg}/package.json`);
  } catch {
    throw llmError(
      `Cursor local runtime ${pkg} is not installed. Run npm install in the plugin directory on this computer.`,
      'MISSING_RUNTIME',
    );
  }
}

class LlmError extends Error {
  constructor(message, code, extra = {}) {
    super(message);
    this.name = 'LlmError';
    this.code = code;
    this.failure = { message, code, ...extra.status === undefined ? {} : { status: extra.status } };
    if (extra.cause !== undefined) this.cause = extra.cause;
  }
}

function llmError(message, code, extra = {}) {
  return new LlmError(message, code, extra);
}

function mapUsage(usage) {
  if (!usage) return { inputTokens: 0, outputTokens: 0 };
  return {
    inputTokens: usage.inputTokens ?? 0,
    outputTokens: usage.outputTokens ?? 0,
    ...usage.totalTokens === undefined ? {} : { totalTokens: usage.totalTokens },
    ...usage.cacheReadTokens === undefined ? {} : { cacheReadTokens: usage.cacheReadTokens },
    ...usage.cacheWriteTokens === undefined ? {} : { cacheWriteTokens: usage.cacheWriteTokens },
    ...usage.reasoningTokens === undefined ? {} : { reasoningTokens: usage.reasoningTokens },
  };
}

function sessionCwd(ctx, sessionId) {
  const sessions = ctx.get?.('sessions');
  const session = sessionId && sessions?.get ? sessions.get(sessionId) : undefined;
  const candidates = [
    session?.header?.cwd,
    session?.cwd,
    ctx.get?.('workingDirectory')?.get?.(session),
    ctx.get?.('profileContext')?.cwd,
    process.cwd(),
  ];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && isAbsolute(candidate)) return candidate;
  }
  return process.cwd();
}

async function closeAgent(agent) {
  if (!agent) return;
  try {
    if (typeof agent[Symbol.asyncDispose] === 'function') await agent[Symbol.asyncDispose]();
    else agent.close?.();
  } catch {
    // Closing a finished local agent should not fail the chat turn.
  }
}

export class CursorAdapter {
  constructor(ctx, config) {
    this.ctx = ctx;
    this.config = config;
    this.agents = new Map();
    this.models = [];
  }

  providerInfo(provider) {
    return { id: provider, name: 'Cursor' };
  }

  providerRetryPolicy() {}

  imageRequestPricing() {}

  imageRequestTarget(_provider, _model, image) {
    return {
      width: image.width,
      height: image.height,
      maxImageBytes: image.bytes,
      imageTargetBytes: image.bytes,
    };
  }

  async prepareCall(provider, model, signal) {
    return {
      model: await this.resolveModel(provider, model, signal),
      stream: (options) => this.stream(options),
    };
  }

  savedModels() {
    return readSavedModels(this.config);
  }

  async refreshCatalog() {
    const apiKey = await resolveCursorApiKey(this.ctx, this.config.apiKeyEnv);
    if (!apiKey) {
      this.models = [];
      return [];
    }
    this.models = await listCursorModels(apiKey, { baseURL: resolveCursorBaseURL(readConfigValue(this.config.baseURL)) });
    return this.models;
  }

  async listModels() {
    const saved = this.savedModels();
    if (!saved.length) return [];
    const catalog = this.models.length ? this.models : await this.refreshCatalog();
    return mergeSavedWithCatalog(saved, catalog).map((model) => ({
      provider: 'cursor',
      id: model.id,
      name: model.name,
      ...model.description ? { description: model.description } : {},
    }));
  }

  async resolveModel(provider, model) {
    const saved = this.savedModels();
    const catalog = this.models.length ? this.models : await this.refreshCatalog().catch(() => this.models);
    return resolveModelInfo(provider, model, saved, catalog);
  }

  async *stream(options) {
    const apiKey = await resolveCursorApiKey(this.ctx, this.config.apiKeyEnv);
    if (!apiKey) {
      throw llmError(
        `No Cursor API key. Open Settings → Models → Cursor and save the API key.`,
        'MISSING_CREDENTIAL',
      );
    }
    assertCursorRuntime();

    const auxiliary = Boolean(options.purpose);
    const sessionKey = options.sessionId ? String(options.sessionId) : undefined;
    const cwd = sessionCwd(this.ctx, options.sessionId);
    if (!this.models.length) await this.refreshCatalog().catch(() => {});
    const saved = this.savedModels().find((entry) => entry.id === options.model);
    const live = this.models.find((entry) => entry.id === options.model);
    const selection = modelSelection(
      options.model,
      applySavedModelOptions(live, saved, options.reasoningEffort),
    );
    let agent;
    let owned = false;
    let resumed = false;

    try {
      if (!auxiliary && sessionKey) {
        const cached = this.agents.get(sessionKey);
        if (cached && cached.model === options.model && cached.cwd === cwd && cached.apiKey === apiKey) {
          agent = cached.agent;
          resumed = cached.turns > 0;
        } else {
          if (cached) await closeAgent(cached.agent);
          agent = await Agent.create({
            apiKey,
            model: selection,
            local: { cwd },
          });
          this.agents.set(sessionKey, { agent, model: options.model, cwd, apiKey, turns: 0 });
          owned = false;
        }
      } else {
        agent = await Agent.create({
          apiKey,
          model: selection,
          ...auxiliary ? { tools: [] } : {},
          local: { cwd },
        });
        owned = true;
      }

      const prompt = buildTurnPrompt(options, resumed);
      const queue = createQueue();
      const run = await agent.send(prompt, {
        model: selection,
        onDelta: ({ update }) => {
          if (update?.type === 'text-delta' && update.text) queue.push({ kind: 'text', text: update.text });
          if (update?.type === 'thinking-delta' && update.text) queue.push({ kind: 'reasoning', text: update.text });
          if (update?.type === 'tool-call-started') {
            const name = update.toolCall?.name ?? update.toolCall?.tool ?? 'tool';
            queue.push({ kind: 'text', text: `\n[${name}]\n` });
          }
        },
      });

      const abort = () => {
        run.cancel?.().catch(() => {});
      };
      options.signal?.addEventListener('abort', abort, { once: true });

      const pump = (async () => {
        try {
          for await (const event of run.stream()) {
            if (event?.type === 'status' && event.status === 'ERROR' && event.message) {
              queue.push({ kind: 'error', message: event.message });
            }
          }
          const result = await run.wait();
          queue.push({ kind: 'done', result });
          queue.close();
        } catch (error) {
          queue.fail(error);
        }
      })();

      let text = '';
      let reasoning = '';
      let textOpen = false;
      let reasoningOpen = false;
      let textIndex = 0;
      let reasoningIndex = 0;
      let nextIndex = 0;

      try {
        for await (const item of queue.iterate()) {
          if (options.signal?.aborted) {
            yield { type: 'finish', reason: { kind: 'aborted', failure: { message: 'Cursor agent cancelled.', code: 'ABORTED' } } };
            return;
          }
          if (item.kind === 'reasoning') {
            if (!reasoningOpen) {
              reasoningIndex = nextIndex++;
              yield { type: 'block-start', index: reasoningIndex, blockType: 'reasoning' };
              reasoningOpen = true;
            }
            reasoning += item.text;
            yield { type: 'reasoning-delta', index: reasoningIndex, text: item.text };
          }
          if (item.kind === 'text') {
            if (!textOpen) {
              textIndex = nextIndex++;
              yield { type: 'block-start', index: textIndex, blockType: 'text' };
              textOpen = true;
            }
            text += item.text;
            yield { type: 'text-delta', index: textIndex, text: item.text };
          }
          if (item.kind === 'error') {
            throw llmError(item.message, 'SERVER');
          }
          if (item.kind === 'done') {
            const result = item.result;
            if (result?.status === 'cancelled' || options.signal?.aborted) {
              yield { type: 'finish', reason: { kind: 'aborted', failure: { message: 'Cursor agent cancelled.', code: 'ABORTED' } } };
              return;
            }
            if (result?.status === 'error') {
              throw llmError(result.error?.message || 'Cursor agent run failed.', 'SERVER');
            }
            if (!text && typeof result?.result === 'string' && result.result) {
              if (!textOpen) {
                textIndex = nextIndex++;
                yield { type: 'block-start', index: textIndex, blockType: 'text' };
                textOpen = true;
              }
              text = result.result;
              yield { type: 'text-delta', index: textIndex, text: result.result };
            }
            if (reasoningOpen) {
              yield { type: 'block-end', index: reasoningIndex, block: { type: 'reasoning', text: reasoning } };
            }
            if (textOpen) {
              yield { type: 'block-end', index: textIndex, block: { type: 'text', text } };
            }
            if (!textOpen && !reasoningOpen) {
              throw llmError('Cursor agent returned an empty response.', 'EMPTY_RESPONSE');
            }
            yield { type: 'usage', usage: mapUsage(result?.usage) };
            yield {
              type: 'finish',
              reason: { kind: 'stop' },
              ...result?.requestId ? { requestId: result.requestId } : {},
            };
            if (sessionKey && this.agents.has(sessionKey)) {
              this.agents.get(sessionKey).turns += 1;
            }
            return;
          }
        }
      } finally {
        options.signal?.removeEventListener('abort', abort);
        await pump;
      }
    } catch (error) {
      if (error instanceof LlmError) throw error;
      if (options.signal?.aborted) {
        throw llmError('Cursor agent cancelled.', 'ABORTED', { cause: error });
      }
      const message = error instanceof Error ? error.message : String(error);
      const code = /api key|unauthoriz|401|403/i.test(message) ? 'AUTH' : 'TRANSPORT';
      throw llmError(message || 'Cursor agent request failed.', code, { cause: error });
    } finally {
      if (owned) await closeAgent(agent);
    }
  }

  async dispose() {
    const agents = [...this.agents.values()];
    this.agents.clear();
    await Promise.all(agents.map((entry) => closeAgent(entry.agent)));
  }
}

export { PROVIDER };
