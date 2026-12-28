import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import schema from './vendor/schemastery.cjs';
import { CursorAdapter, PROVIDER } from './adapter.mjs';
import { DEFAULT_BASE_URL, listCursorModels, resolveCursorBaseURL } from './catalog.mjs';
import { DEFAULT_API_KEY_ENV, credentialsFilePath, describeCursorApiKey, ensureCredentialStoreReady, resolveCursorApiKey } from './credentials.mjs';
import {
  discoveryModel,
  enrichSavedModels,
  lowestContextWindow,
  readConfigValue,
  readSavedModels,
  sameSavedModels,
} from './models.mjs';
import { mountUpdateRoutes } from './update.mjs';

export const name = 'dsh-cursor-agent';
export const inject = ['llm', 'settings'];

const SETTINGS_NS = 'llm-cursor';
const THINKING_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];

export const PI_AI_PROFILE_FIELDS = [
  'apiKeyEnv',
  'displayName',
  'api',
  'baseURL',
  'models',
  'modelOverrides',
  'compat',
  'defaultContextWindow',
  'defaultMaxTokens',
  'defaultInput',
  'headers',
  'reasoning',
  'thinkingBudgets',
  'cacheRetention',
  'transport',
  'timeoutMs',
  'websocketConnectTimeoutMs',
  'streamIdleTimeoutMs',
  'maxRequestImageBytes',
  'maxRequestImages',
  'imageOffloadCountQuantum',
  'requestImageBudgetCount',
  'requestImagePixelBudget',
  'requestImageMaxDimension',
  'requestImageMaxBytes',
  'retryPolicy',
];

const reasoningEfforts = schema.union([
  schema.const(false),
  schema.dict(
    schema.union([schema.string(), schema.const(null)]),
    schema.union(THINKING_LEVELS.map((level) => schema.const(level))),
  ),
]);
const modelFields = {
  name: schema.string(),
  contextWindow: schema.number(),
  maxTokens: schema.number(),
  input: schema.array(schema.string()),
  reasoningEfforts,
  compat: schema.object({}),
  description: schema.string(),
  aliases: schema.array(schema.string()),
  parameters: schema.array(schema.object({})),
  variants: schema.array(schema.object({})),
  params: schema.array(schema.object({})),
};
const modelProfile = schema.object({
  id: schema.string().required(),
  ...modelFields,
});

export const Config = schema.object({
  apiKeyEnv: schema.string().role('credential-ref').default(DEFAULT_API_KEY_ENV).volatile(),
  displayName: schema.string().volatile(),
  api: schema.string().volatile(),
  baseURL: schema.string().default(DEFAULT_BASE_URL).volatile(),
  models: schema.array(modelProfile).default([]).volatile(),
  modelOverrides: schema.dict(schema.object(modelFields)).volatile(),
  compat: schema.object({}).volatile(),
  defaultContextWindow: schema.number().volatile(),
  defaultMaxTokens: schema.number().volatile(),
  defaultInput: schema.array(schema.string()).default(['text']).volatile(),
  headers: schema.dict(schema.string()).volatile(),
  reasoning: schema.string().volatile(),
  thinkingBudgets: schema.object({
    minimal: schema.number(),
    low: schema.number(),
    medium: schema.number(),
    high: schema.number(),
  }).volatile(),
  cacheRetention: schema.string().volatile(),
  transport: schema.string().volatile(),
  timeoutMs: schema.number().volatile(),
  websocketConnectTimeoutMs: schema.number().volatile(),
  streamIdleTimeoutMs: schema.number().volatile(),
  maxRequestImageBytes: schema.number().volatile(),
  maxRequestImages: schema.number().volatile(),
  imageOffloadCountQuantum: schema.number().volatile(),
  requestImageBudgetCount: schema.number().volatile(),
  requestImagePixelBudget: schema.number().volatile(),
  requestImageMaxDimension: schema.number().volatile(),
  requestImageMaxBytes: schema.number().volatile(),
  retryPolicy: schema.object({}).volatile(),
});

export { readConfigValue };

export function resolveApiKeyEnv(config = {}) {
  const raw = readConfigValue(config.apiKeyEnv);
  return typeof raw === 'string' && raw.trim() ? raw.trim() : DEFAULT_API_KEY_ENV;
}

export function routeCursorDiscovery(llm) {
  const original = llm.discoverModels.bind(llm);
  const wrapped = async (settingsNs, request, signal) => {
    if (request?.provider === PROVIDER) return original(SETTINGS_NS, request, signal);
    return original(settingsNs, request, signal);
  };
  llm.discoverModels = wrapped;
  return () => {
    if (llm.discoverModels === wrapped) llm.discoverModels = original;
  };
}

export async function apply(ctx, config = {}) {
  try {
    await ensureCredentialStoreReady();
  } catch (error) {
    ctx.logger?.warn?.('dsh-cursor-agent: could not prepare the credentials store: %s', error instanceof Error ? error.message : String(error));
  }
  const resolved = {
    get apiKeyEnv() {
      return resolveApiKeyEnv(config);
    },
    get models() {
      return readConfigValue(config.models);
    },
    get baseURL() {
      return resolveCursorBaseURL(readConfigValue(config.baseURL));
    },
  };
  const adapter = new CursorAdapter(ctx, resolved);

  ctx.llm.registerAdapter([PROVIDER], adapter);
  ctx.llm.registerConfigurableProviders?.([{
    provider: PROVIDER,
    displayName: 'Cursor',
    settingsNs: SETTINGS_NS,
    settingsPath: [],
    declared: true,
    defaultBaseURL: DEFAULT_BASE_URL,
    nativeAuth: { env: [resolved.apiKeyEnv], oauth: false },
  }]);
  ctx.llm.registerModelDiscovery?.(SETTINGS_NS, async (request) => {
    const apiKey = request.apiKey || await resolveCursorApiKey(ctx, resolved.apiKeyEnv);
    const models = await listCursorModels(apiKey, { signal: request.signal, baseURL: request.baseURL || resolved.baseURL });
    adapter.models = models;
    adapter.catalogReady?.();
    return models.map(discoveryModel);
  });
  const restoreDiscovery = routeCursorDiscovery(ctx.llm);
  const stopEnrichment = watchCursorModelOptions(ctx, resolved, adapter);
  adapter.catalogReady = () => stopEnrichment.schedule?.();

  const tools = ctx.get?.('tools');
  tools?.register?.({
    name: 'cursor_status',
    description: 'Show whether a Cursor API key is configured and list the Cursor models this key can use.',
    parameters: { type: 'object', additionalProperties: false, properties: {} },
    output: {
      schema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'], additionalProperties: false },
      render: (_args, value) => [{ type: 'text', text: value.text }],
    },
    async execute() {
      const status = await describeCursorApiKey(ctx, resolved.apiKeyEnv);
      if (!status.configured) {
        return {
          text: `Cursor API key is not configured. Create a key in the Cursor dashboard, then open Settings → Models → Cursor and save the API key.`,
        };
      }
      const apiKey = await resolveCursorApiKey(ctx, resolved.apiKeyEnv);
      const models = await listCursorModels(apiKey, { baseURL: resolved.baseURL });
      const lines = models.map((model) => `- ${model.name} (${model.id})`);
      return {
        text: [`Cursor API key is configured${status.source ? ` via ${status.source}` : ''}.`, `${models.length} models:`, ...lines].join('\n'),
      };
    },
  });

  ctx.inject?.(['webServer'], (webCtx) => {
    webCtx.effect(() => mountUpdateRoutes(webCtx), 'dsh-cursor-agent: update routes');
  });

  ctx.effect(() => () => {
    stopEnrichment();
    restoreDiscovery();
    adapter.dispose();
  });
}

function officialSavedModels(models) {
  return models.map((model) => ({
    id: model.id,
    name: model.name,
    ...model.contextWindow ? { contextWindow: model.contextWindow } : {},
    ...model.maxTokens ? { maxTokens: model.maxTokens } : {},
    ...model.input?.length ? { input: model.input } : {},
    ...model.reasoningEfforts !== undefined ? { reasoningEfforts: model.reasoningEfforts } : {},
  }));
}

function currentProfileName(argv = process.argv) {
  const index = argv.indexOf('--profile');
  const name = index >= 0 ? argv[index + 1] : '';
  return typeof name === 'string' && /^[A-Za-z0-9._-]+$/.test(name) ? name : 'default';
}

function lowestContextMarkerPath() {
  return join(dirname(credentialsFilePath()), 'profiles', currentProfileName(), 'cursor-lowest-context.json');
}

async function readMigratedLowestIds() {
  try {
    const parsed = JSON.parse(await readFile(lowestContextMarkerPath(), 'utf8'));
    return Array.isArray(parsed?.models) ? parsed.models.filter((id) => typeof id === 'string' && id) : [];
  } catch {
    return [];
  }
}

async function writeMigratedLowestIds(ids) {
  const models = [...new Set(ids.filter((id) => typeof id === 'string' && id))].toSorted();
  const file = lowestContextMarkerPath();
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, `${JSON.stringify({ models }, null, 2)}\n`, 'utf8');
}

function outsideHmr(ctx, fn) {
  try {
    const executing = ctx.get?.('hmr')?.executing;
    if (typeof executing?.exit === 'function' && executing.getStore?.()) return executing.exit(fn);
  } catch {
    // The reload lock is optional; discovery writes already run outside it.
  }
  return fn();
}

export async function enrichCursorModelOptions(ctx, config, adapter) {
  const settings = ctx.settings ?? ctx.get?.('settings');
  if (!settings?.describe || !settings?.mutate) return false;
  const saved = readSavedModels(config);
  if (!saved.length) return false;
  const catalog = adapter?.models?.length ? adapter.models : await adapter.refreshCatalog();
  if (!catalog.length) return 'no-catalog';
  const migrated = await readMigratedLowestIds();
  const next = officialSavedModels(enrichSavedModels(saved, catalog, migrated));
  const byId = new Map(catalog.map((model) => [model.id, model]));
  const marked = new Set(migrated);
  for (const model of next) {
    const lowest = lowestContextWindow(byId.get(model.id));
    if (lowest && model.contextWindow === lowest) marked.add(model.id);
  }
  if (!sameSavedModels(officialSavedModels(saved), next)) {
    const descriptor = settings.describe().find((row) => row.ns === SETTINGS_NS);
    if (!descriptor) return false;
    await settings.mutate(SETTINGS_NS, [{ op: 'set', path: ['models'], value: next }], descriptor.revision);
  }
  if (marked.size !== migrated.length || [...marked].some((id) => !migrated.includes(id))) {
    await writeMigratedLowestIds([...marked]);
  }
  return !sameSavedModels(officialSavedModels(saved), next);
}

function watchCursorModelOptions(ctx, config, adapter) {
  let timer;
  let stopped = false;
  let running = false;
  let queued = false;
  let catalogAttempts = 0;
  const run = async () => {
    if (stopped) return;
    if (running) {
      queued = true;
      return;
    }
    running = true;
    try {
      const result = await enrichCursorModelOptions(ctx, config, adapter);
      if (result === 'no-catalog' && catalogAttempts < 20) {
        catalogAttempts += 1;
        queued = true;
      } else if (result !== 'no-catalog') {
        catalogAttempts = 0;
      }
    } catch (error) {
      ctx.logger?.warn?.('dsh-cursor-agent: could not match Cursor model options: %s', error instanceof Error ? error.message : String(error));
      if (catalogAttempts < 20) {
        catalogAttempts += 1;
        queued = true;
      }
    } finally {
      running = false;
      if (queued && !stopped) {
        queued = false;
        schedule(catalogAttempts > 0 ? 1000 : 250);
      }
    }
  };
  const schedule = (delay = 250) => {
    if (stopped) return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      outsideHmr(ctx, () => { void run(); });
    }, delay);
  };
  schedule();
  const off = ctx.on?.('settings/document-updated', (ns) => {
    if (ns === SETTINGS_NS) schedule();
  });
  const stop = () => {
    stopped = true;
    clearTimeout(timer);
    off?.();
  };
  stop.schedule = schedule;
  return stop;
}
