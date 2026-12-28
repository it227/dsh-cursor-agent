import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { assertCursorRuntime, cursorRuntimePackage, cursorVisibleDelta } from '../adapter.mjs';
import { DEFAULT_BASE_URL, cursorModelsUrl, listCursorModels, mapCursorModels, normalizeApiKey } from '../catalog.mjs';
import { describeCursorApiKey, ensureRefsMappingText, resolveCursorApiKey } from '../credentials.mjs';
import { Config, PI_AI_PROFILE_FIELDS, resolveApiKeyEnv, routeCursorDiscovery } from '../index.mjs';
import {
  checkForUpdate,
  compareSemver,
  githubInstallKind,
  installedCommitFromLock,
  updateDecision,
  updateInstallSpec,
} from '../update.mjs';
import { restoreBundleSelection } from '../update-runner.mjs';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  adoptCatalogModel,
  contextWindowTokens,
  discoveryModel,
  enrichSavedModels,
  mergeSavedWithCatalog,
  officialReasoningEfforts,
  parameterKind,
  readSavedModels,
  reasoningMetadata,
  resolveModelInfo,
} from '../models.mjs';
import { buildTranscript, buildTurnPrompt, latestUserText, modelSelection } from '../prompt.mjs';
import { createQueue } from '../queue.mjs';

test('normalizeApiKey trims and rejects blank values', () => {
  assert.deepEqual(normalizeApiKey('  crsr_abc  '), { ok: true, value: 'crsr_abc' });
  assert.deepEqual(normalizeApiKey('crsr_abc,'), { ok: true, value: 'crsr_abc' });
  assert.equal(normalizeApiKey('').ok, false);
  assert.equal(normalizeApiKey('bad\nkey').ok, false);
  assert.equal(normalizeApiKey('bad key').ok, false);
});

test('mapCursorModels keeps unique ids, display names, and Cursor parameters', () => {
  const models = mapCursorModels([
    { id: 'composer-2.5', displayName: 'Composer 2.5' },
    { id: 'composer-2.5', displayName: 'Duplicate' },
    {
      id: ' grok-4.7 ',
      displayName: 'Grok 4.7',
      description: 'Latest',
      aliases: ['grok-latest'],
      parameters: [{
        id: 'context',
        displayName: 'Context',
        values: [{ value: '256k' }, { value: '500k', displayName: '500K' }],
      }],
      variants: [{
        params: [{ id: 'context', value: '500k' }],
        displayName: 'Grok 4.7',
        isDefault: true,
      }],
    },
    { id: '' },
  ]);
  assert.deepEqual(models, [
    { provider: 'cursor', id: 'composer-2.5', name: 'Composer 2.5' },
    {
      provider: 'cursor',
      id: 'grok-4.7',
      name: 'Grok 4.7',
      description: 'Latest',
      aliases: ['grok-latest'],
      parameters: [{
        id: 'context',
        displayName: 'Context',
        values: [{ value: '256k' }, { value: '500k', displayName: '500K' }],
      }],
      variants: [{
        params: [{ id: 'context', value: '500k' }],
        displayName: 'Grok 4.7',
        isDefault: true,
      }],
    },
  ]);
});

test('listCursorModels calls the official models endpoint', async () => {
  const calls = [];
  const models = await listCursorModels('crsr_test', {
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return {
        ok: true,
        status: 200,
        json: async () => ({ items: [{ id: 'composer-2.5', displayName: 'Composer 2.5' }] }),
      };
    },
  });
  assert.equal(calls[0].url, 'https://api.cursor.com/v1/models');
  assert.equal(cursorModelsUrl(), `${DEFAULT_BASE_URL}/v1/models`);
  assert.equal(cursorModelsUrl('https://cursor.example/'), 'https://cursor.example/v1/models');
  assert.equal(calls[0].init.headers.authorization, 'Bearer crsr_test');
  assert.equal(models[0].id, 'composer-2.5');
});

test('listCursorModels maps auth failures', async () => {
  await assert.rejects(
    () => listCursorModels('crsr_bad', {
      fetchImpl: async () => ({ ok: false, status: 401, json: async () => ({}) }),
    }),
    (error) => error.code === 'AUTH',
  );
});

test('prompt helpers resume with the latest user text', () => {
  const options = {
    system: 'You are helpful.',
    messages: [
      { role: 'user', content: [{ type: 'text', text: 'First task' }] },
      { role: 'assistant', content: [{ type: 'text', text: 'Done' }] },
      { role: 'user', content: [{ type: 'text', text: 'Follow up' }] },
    ],
  };
  assert.equal(latestUserText(options.messages), 'Follow up');
  assert.equal(buildTurnPrompt(options, true), 'Follow up');
  assert.match(buildTranscript(options), /user: First task/);
  assert.deepEqual(modelSelection('auto-smart'), {
    id: 'auto-smart',
    params: [{ id: 'optimize_for', value: 'balanced' }],
  });
  assert.deepEqual(modelSelection('grok-4.7', [{ id: 'fast', value: 'true' }]), {
    id: 'grok-4.7',
    params: [{ id: 'fast', value: 'true' }],
  });
});

test('saved Cursor models keep API parameters for the picker and options', () => {
  const catalog = mapCursorModels([{
    id: 'grok-4.7',
    displayName: 'Grok 4.7',
    parameters: [
      { id: 'context', displayName: 'Context', values: [{ value: '256k' }, { value: '500k' }] },
      { id: 'reasoning_effort', displayName: 'Effort', values: [{ value: 'low' }, { value: 'high' }, { value: 'xhigh', displayName: 'Extra High' }] },
      { id: 'fast', displayName: 'Fast', values: [{ value: 'false' }, { value: 'true' }] },
    ],
    variants: [{
      params: [
        { id: 'context', value: '500k' },
        { id: 'reasoning_effort', value: 'high' },
        { id: 'fast', value: 'true' },
      ],
      displayName: 'Grok 4.7',
      isDefault: true,
    }],
  }]);
  const adopted = adoptCatalogModel(catalog[0]);
  assert.equal(parameterKind('context'), 'context');
  assert.equal(parameterKind('reasoning_effort'), 'reasoning');
  assert.equal(parameterKind('fast'), 'other');
  assert.equal(parameterKind('thinking'), 'reasoning');
  assert.equal(contextWindowTokens(adopted), 500000);
  assert.deepEqual(reasoningMetadata(adopted), {
    efforts: [{ id: 'low', name: 'low' }, { id: 'high', name: 'high' }, { id: 'xhigh', name: 'Extra High' }],
    defaultEffort: 'high',
  });
  assert.deepEqual(officialReasoningEfforts(catalog[0]), { low: 'low', high: 'high', xhigh: 'xhigh' });
  assert.deepEqual(discoveryModel(catalog[0]), {
    id: 'grok-4.7',
    name: 'Grok 4.7',
    contextWindow: 256000,
    inputModalities: ['text'],
  });
  assert.deepEqual(enrichSavedModels([{ id: 'grok-4.7', name: 'Grok 4.7', contextWindow: 500000 }], catalog)[0], {
    id: 'grok-4.7',
    name: 'Grok 4.7',
    contextWindow: 256000,
    input: ['text'],
    reasoningEfforts: { low: 'low', high: 'high', xhigh: 'xhigh' },
  });
  assert.equal(enrichSavedModels([{ id: 'grok-4.7', name: 'Grok 4.7', contextWindow: 500000, input: ['text'], reasoningEfforts: { low: 'low', high: 'high', xhigh: 'xhigh' } }], catalog)[0].contextWindow, 256000);
  assert.deepEqual(enrichSavedModels([{ id: 'grok-4.7', name: 'Grok 4.7', input: ['text'], reasoningEfforts: { low: 'low', medium: 'medium', high: 'high' } }], catalog)[0].reasoningEfforts, {
    low: 'low',
    medium: 'medium',
    high: 'high',
    xhigh: 'xhigh',
  });
  assert.equal(enrichSavedModels([{ id: 'grok-4.7', name: 'Grok 4.7', contextWindow: 500000, input: ['text'], reasoningEfforts: { low: 'low', high: 'high', xhigh: 'xhigh' } }], catalog, ['grok-4.7'])[0].contextWindow, 500000);
  assert.equal(enrichSavedModels([{ id: 'composer-2.5', name: 'Composer 2.5' }], [{
    id: 'composer-2.5',
    name: 'Composer 2.5',
    parameters: [{ id: 'fast', values: [{ value: 'false' }, { value: 'true' }] }],
  }])[0].reasoningEfforts, undefined);
  assert.deepEqual(officialReasoningEfforts({
    parameters: [{ id: 'reasoning_effort', values: [{ value: 'none' }, { value: 'extra-high' }] }],
  }), { off: null, xhigh: 'extra-high' });
  assert.deepEqual(officialReasoningEfforts({
    parameters: [{ id: 'thinking', values: [{ value: 'false' }, { value: 'true' }] }],
  }), { off: null, high: 'true' });
  assert.deepEqual(officialReasoningEfforts({
    parameters: [
      { id: 'thinking', values: [{ value: 'false' }, { value: 'true' }] },
      { id: 'effort', values: [{ value: 'low' }, { value: 'medium' }, { value: 'high' }, { value: 'xhigh', displayName: 'Extra High' }, { value: 'max' }] },
    ],
  }), { low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max', off: null });
  assert.deepEqual(enrichSavedModels([{
    id: 'claude-opus-5',
    name: 'Claude Opus 5',
    input: ['text'],
    reasoningEfforts: { off: null, high: 'true' },
  }], [{
    id: 'claude-opus-5',
    name: 'Claude Opus 5',
    parameters: [
      { id: 'thinking', values: [{ value: 'false' }, { value: 'true' }] },
      { id: 'effort', values: [{ value: 'low' }, { value: 'medium' }, { value: 'high' }, { value: 'xhigh' }, { value: 'max' }] },
    ],
  }])[0].reasoningEfforts, { off: null, low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' });
  const saved = readSavedModels({ models: [adopted] });
  assert.equal(saved[0].params[0].value, '500k');
  assert.equal(mergeSavedWithCatalog(saved, catalog)[0].name, 'Grok 4.7');
  assert.deepEqual(resolveModelInfo('cursor', 'grok-4.7', saved, catalog).reasoning.defaultEffort, 'high');
  const official = readSavedModels({ models: [{ id: 'grok-4.7', name: 'Grok 4.7', contextWindow: 256000 }] });
  assert.equal(resolveModelInfo('cursor', 'grok-4.7', official, catalog).context.contextWindow, 256000);
});

test('Models settings can see the Cursor credential reference and saved models', () => {
  assert.equal(Config.dict.apiKeyEnv.meta.volatile, true);
  assert.equal(Config.dict.apiKeyEnv.meta.role, 'credential-ref');
  assert.equal(Config.dict.models.meta.volatile, true);
  assert.deepEqual(Config.dict.defaultInput.meta.default, ['text']);
  assert.equal(resolveApiKeyEnv({ apiKeyEnv: { get: () => 'CURSOR_API_KEY' } }), 'CURSOR_API_KEY');
  assert.equal(resolveApiKeyEnv({}), 'CURSOR_API_KEY');
  assert.equal(Config.dict.models.type, 'array');
  assert.deepEqual(Object.keys(Config.dict).toSorted(), [...PI_AI_PROFILE_FIELDS].toSorted());
  for (const field of PI_AI_PROFILE_FIELDS) assert.equal(Config.dict[field].meta.volatile, true);
  assert.equal(Config.dict.baseURL.meta.default, DEFAULT_BASE_URL);
  assert.equal(Config.dict.api.type, 'string');
  assert.equal(Config.dict.api.meta.default, undefined);
  assert.equal(Config.dict.retryPolicy.type, 'object');
});

test('official model discovery for Cursor is answered by the Cursor catalog', async () => {
  const calls = [];
  const llm = {
    async discoverModels(settingsNs, request) {
      calls.push({ settingsNs, provider: request.provider });
      return [{ id: settingsNs }];
    },
  };
  const restore = routeCursorDiscovery(llm);
  assert.deepEqual(await llm.discoverModels('llm-pi-ai', { provider: 'cursor' }), [{ id: 'llm-cursor' }]);
  assert.deepEqual(await llm.discoverModels('llm-pi-ai', { provider: 'aa' }), [{ id: 'llm-pi-ai' }]);
  restore();
  assert.deepEqual(calls, [
    { settingsNs: 'llm-cursor', provider: 'cursor' },
    { settingsNs: 'llm-pi-ai', provider: 'aa' },
  ]);
});

test('Cursor tool calls stay out of the chat text', () => {
  assert.deepEqual(cursorVisibleDelta({ type: 'text-delta', text: '先查市场目录。' }), {
    kind: 'text',
    text: '先查市场目录。',
  });
  assert.deepEqual(cursorVisibleDelta({ type: 'thinking-delta', text: '核对插件说明' }), {
    kind: 'reasoning',
    text: '核对插件说明',
  });
  assert.equal(cursorVisibleDelta({
    type: 'tool-call-started',
    callId: 'call-1',
    toolCall: { type: 'grep', args: { pattern: 'router' } },
  }), null);
  assert.equal(cursorVisibleDelta({ type: 'tool-call-completed', toolCall: { type: 'read' } }), null);
});

test('plugin installs Cursor runtime packages for Windows and Mac ARM64', () => {
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(manifest.dependencies['@cursor/sdk-win32-x64'], undefined);
  assert.equal(manifest.optionalDependencies['@cursor/sdk-win32-x64'], '1.7.0');
  assert.equal(manifest.optionalDependencies['@cursor/sdk-darwin-arm64'], '1.7.0');
  assert.equal(cursorRuntimePackage('win32', 'x64'), '@cursor/sdk-win32-x64');
  assert.equal(cursorRuntimePackage('darwin', 'arm64'), '@cursor/sdk-darwin-arm64');
  if (process.platform === 'win32' && process.arch === 'x64') assertCursorRuntime();
});

test('Cursor Models card leaves the official editor in place', () => {
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(manifest.exports['./client'], './client.js');
  assert.equal(manifest.dsh.client.platform, 'web');

  let loaded;
  const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8');
  vm.runInNewContext(source, {
    window: { __ModuleLoader__: { load(entry) { loaded = entry; } } },
  });
  assert.equal(loaded.id, 'dsh-cursor-agent');
  const registered = [];
  const client = loaded.factory((name) => {
    if (name === 'react') {
      return {
        createElement: (type, props, ...children) => ({ type, props, children }),
        useState: (value) => [value, () => {}],
        useEffect: () => {},
        useCallback: (fn) => fn,
      };
    }
    throw new Error(`official editor needs no plugin UI: ${name}`);
  });
  assert.deepEqual([...client.inject], ['slots']);
  assert.equal(typeof client.apply, 'function');
  client.apply({
    slots: {
      inject(_name, register) { register(); },
      register(entry, render) { registered.push({ entry, render }); },
    },
  });
  assert.equal(registered[0].entry.name, 'plugins.detail.section');
  assert.equal(registered[0].render({ subject: { kind: 'bundle', pkg: { name: 'other' } } }), null);
  assert.equal(registered[0].render({ subject: { kind: 'bundle', pkg: { name: 'dsh-cursor-agent' } } }).type.name, 'UpdateSection');
  assert.doesNotMatch(source, /dshCursorEditor/);
  assert.doesNotMatch(source, /获取可用模型/);
  assert.doesNotMatch(source, /settings.models.provider-card/);
  assert.match(source, /检查最新版本/);
  assert.match(source, /在线更新/);
});

test('GitHub installs can compare the repository version with the installed copy', async () => {
  assert.equal(compareSemver('0.1.1', '0.1.0'), 1);
  assert.equal(compareSemver('0.1.0', '0.1.0'), 0);
  assert.equal(githubInstallKind('github:it227/dsh-cursor-agent'), 'github');
  assert.equal(githubInstallKind('D:/path/to/dsh-cursor-agent'), 'local');
  assert.equal(
    installedCommitFromLock('version: https://codeload.github.com/it227/dsh-cursor-agent/tar.gz/fc075c17d2030888f8b8efe05063acbd1e5d3006'),
    'fc075c17d2030888f8b8efe05063acbd1e5d3006',
  );
  assert.equal(updateInstallSpec('e0c406e46e6d41cf5884898ba52149bd74a63973'), 'github:it227/dsh-cursor-agent#e0c406e46e6d41cf5884898ba52149bd74a63973');
  assert.deepEqual(updateDecision(
    { version: '0.1.0', commit: 'fc075c17d2030888f8b8efe05063acbd1e5d3006' },
    { version: '0.1.0', commit: 'e0c406e46e6d41cf5884898ba52149bd74a63973' },
  ).reason, 'unreleased-commit');
  const dir = await mkdtemp(join(tmpdir(), 'dsh-cursor-agent-update-'));
  await writeFile(join(dir, 'package.json'), `${JSON.stringify({
    name: 'dsh-cursor-agent',
    version: '0.1.0',
  }, null, 2)}\n`);
  const check = await checkForUpdate({
    packageDir: dir,
    fetchImpl: async (url) => {
      if (String(url).includes('package.json')) {
        return { ok: true, status: 200, json: async () => ({ name: 'dsh-cursor-agent', version: '0.1.1' }) };
      }
      return { ok: true, status: 200, json: async () => ({ sha: 'e0c406e46e6d41cf5884898ba52149bd74a63973' }) };
    },
  });
  assert.equal(check.available, true);
  assert.equal(check.latest.version, '0.1.1');
  assert.equal(check.installed.version, '0.1.0');
});

test('online update restores the profile bundle selection', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-cursor-agent-bundle-'));
  await writeFile(join(dir, 'package.json'), `${JSON.stringify({
    name: 'dsh-profile-desktop',
    dsh: { profile: { bundles: ['dshmarket'] } },
  }, null, 2)}\n`);
  assert.equal(await restoreBundleSelection(dir), true);
  const manifest = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8'));
  assert.deepEqual(manifest.dsh.profile.bundles, ['dshmarket', 'dsh-cursor-agent']);
  assert.equal(await restoreBundleSelection(dir), false);
});

test('empty refs mapping is repaired so CURSOR_API_KEY can be created', () => {
  assert.equal(
    ensureRefsMappingText('version: 1\nrecords: {}\nrefs:\n'),
    'version: 1\nrecords: {}\nrefs: {}\n',
  );
  assert.equal(
    ensureRefsMappingText('version: 1\nrefs: null\n'),
    'version: 1\nrefs: {}\n',
  );
  const populated = 'version: 1\nrefs:\n  DEEPSEEK_API_KEY: keep\n';
  assert.equal(ensureRefsMappingText(populated), populated);
  assert.equal(
    ensureRefsMappingText('version: 1\nrecords: {}\n'),
    'version: 1\nrecords: {}\nrefs: {}\n',
  );
});

test('credentials resolve from the Harness store first', async () => {
  const ctx = {
    get(name) {
      if (name !== 'credentials') return undefined;
      return {
        resolve: async () => ({ value: '  crsr_store  ' }),
        describe: async () => ({ configured: true, source: 'store', writable: true }),
      };
    },
  };
  assert.equal(await resolveCursorApiKey(ctx), 'crsr_store');
  assert.equal((await describeCursorApiKey(ctx)).configured, true);
});

test('queue yields pushed items and then closes', async () => {
  const queue = createQueue();
  queue.push('a');
  queue.push('b');
  queue.close();
  const seen = [];
  for await (const item of queue.iterate()) seen.push(item);
  assert.deepEqual(seen, ['a', 'b']);
});
