const CONTEXT_IDS = new Set(['context', 'context_window', 'contextwindow']);
const REASONING_IDS = new Set(['reasoning', 'reasoning_effort', 'effort', 'thinking_effort', 'thinking']);
const MAX_TOKEN_IDS = new Set(['max_tokens', 'maxtokens', 'max_output_tokens', 'max_output']);
const INPUT_IDS = new Set(['input', 'input_types', 'modalities', 'modality']);
const OFFICIAL_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
const EFFORT_ALIASES = {
  none: 'off',
  off: 'off',
  false: 'off',
  disabled: 'off',
  minimal: 'minimal',
  min: 'minimal',
  low: 'low',
  medium: 'medium',
  high: 'high',
  true: 'high',
  on: 'high',
  xhigh: 'xhigh',
  'extra-high': 'xhigh',
  extra_high: 'xhigh',
  extrahigh: 'xhigh',
  max: 'max',
};

export function readConfigValue(value) {
  if (value && typeof value === 'object' && typeof value.get === 'function') return value.get();
  return value;
}

export function parseCapacity(value) {
  if (typeof value === 'number' && Number.isInteger(value) && value > 0) return value;
  if (typeof value !== 'string') return undefined;
  const match = value.trim().toLowerCase().match(/^(\d+(?:\.\d+)?)([km])?$/);
  if (!match) return undefined;
  const amount = Number(match[1]);
  if (!Number.isFinite(amount) || amount <= 0) return undefined;
  const scale = match[2] === 'm' ? 1_000_000 : match[2] === 'k' ? 1_000 : 1;
  const tokens = Math.round(amount * scale);
  return tokens > 0 ? tokens : undefined;
}

export function parameterKind(parameterId) {
  const id = String(parameterId ?? '').trim().toLowerCase();
  if (CONTEXT_IDS.has(id)) return 'context';
  if (REASONING_IDS.has(id)) return 'reasoning';
  if (MAX_TOKEN_IDS.has(id)) return 'maxTokens';
  if (INPUT_IDS.has(id)) return 'input';
  return 'other';
}

export function defaultParams(model) {
  const variant = (model?.variants ?? []).find((entry) => entry?.isDefault) ?? model?.variants?.[0];
  const fromVariant = Array.isArray(variant?.params) ? variant.params : [];
  if (fromVariant.length) {
    return fromVariant
      .filter((entry) => typeof entry?.id === 'string' && typeof entry?.value === 'string')
      .map((entry) => ({ id: entry.id, value: entry.value }));
  }
  return (model?.parameters ?? [])
    .filter((parameter) => typeof parameter?.id === 'string' && parameter.values?.[0]?.value)
    .map((parameter) => ({ id: parameter.id, value: String(parameter.values[0].value) }));
}

export function selectedParam(model, parameterId) {
  const params = Array.isArray(model?.params) ? model.params : defaultParams(model);
  return params.find((entry) => entry.id === parameterId)?.value;
}

function contextParameter(model) {
  return (model?.parameters ?? []).find((entry) => parameterKind(entry?.id) === 'context');
}

export function lowestContextWindow(model) {
  const parameter = contextParameter(model);
  if (!parameter) return undefined;
  const sizes = (parameter.values ?? [])
    .map((entry) => parseCapacity(entry?.value))
    .filter((tokens) => Number.isInteger(tokens) && tokens > 0);
  return sizes.length ? Math.min(...sizes) : undefined;
}

export function cursorDefaultContextWindow(model) {
  const parameter = contextParameter(model);
  if (!parameter) return undefined;
  const variant = (model?.variants ?? []).find((entry) => entry?.isDefault) ?? model?.variants?.[0];
  const selected = (variant?.params ?? []).find((entry) => entry.id === parameter.id)?.value;
  return parseCapacity(selected ?? parameter.values?.[0]?.value);
}

export function contextWindowTokens(model) {
  if (Number.isInteger(model?.contextWindow) && model.contextWindow > 0) return model.contextWindow;
  const parameter = contextParameter(model);
  if (!parameter) return undefined;
  return parseCapacity(selectedParam(model, parameter.id) ?? parameter.values?.[0]?.value);
}

export function maxOutputTokens(model) {
  if (Number.isInteger(model?.maxTokens) && model.maxTokens > 0) return model.maxTokens;
  const parameter = (model?.parameters ?? []).find((entry) => parameterKind(entry?.id) === 'maxTokens');
  if (!parameter) return undefined;
  return parseCapacity(selectedParam(model, parameter.id) ?? parameter.values?.[0]?.value);
}

export function officialEffortLevel(value) {
  const raw = String(value ?? '').trim().toLowerCase();
  if (!raw) return undefined;
  if (EFFORT_ALIASES[raw]) return EFFORT_ALIASES[raw];
  return OFFICIAL_LEVELS.includes(raw) ? raw : undefined;
}

function reasoningParameters(model) {
  return (model?.parameters ?? []).filter((entry) => parameterKind(entry?.id) === 'reasoning');
}

function thinkingParameter(model) {
  return reasoningParameters(model).find((entry) => entry.id === 'thinking');
}

function reasoningParameter(model) {
  const parameters = reasoningParameters(model);
  return parameters.find((entry) => entry.id !== 'thinking') ?? parameters[0];
}

function mapParameterEfforts(parameter) {
  const efforts = {};
  for (const entry of parameter?.values ?? []) {
    const level = officialEffortLevel(entry?.value);
    if (!level || efforts[level] !== undefined) continue;
    efforts[level] = level === 'off' ? null : String(entry.value);
  }
  return efforts;
}

export function officialReasoningEfforts(model) {
  if (model?.reasoningEfforts === false) return false;
  if (model?.reasoningEfforts && typeof model.reasoningEfforts === 'object' && !Array.isArray(model.reasoningEfforts)) {
    const entries = Object.entries(model.reasoningEfforts).filter(([level]) => OFFICIAL_LEVELS.includes(level));
    if (entries.length) return Object.fromEntries(entries);
  }
  const parameter = reasoningParameter(model);
  if (!parameter || !Array.isArray(parameter.values) || parameter.values.length === 0) return undefined;
  const efforts = mapParameterEfforts(parameter);
  const thinking = thinkingParameter(model);
  if (thinking && thinking !== parameter && (thinking.values ?? []).some((entry) => entry?.value === 'false')) {
    efforts.off = null;
  }
  if (!Object.keys(efforts).some((level) => level !== 'off')) return undefined;
  return efforts;
}

export function inputModalities(model) {
  if (Array.isArray(model?.input) && model.input.length) {
    return model.input.filter((item) => item === 'text' || item === 'image');
  }
  const parameter = (model?.parameters ?? []).find((entry) => parameterKind(entry?.id) === 'input');
  if (parameter) {
    const selected = new Set();
    for (const entry of parameter.values ?? []) {
      const value = String(entry?.value ?? '').trim().toLowerCase();
      if (value === 'text' || value === 'image') selected.add(value);
      if (value === 'vision' || value === 'image_url') selected.add('image');
    }
    if (selected.size) return [...selected];
  }
  return ['text'];
}

export function reasoningMetadata(model) {
  if (model?.reasoningEfforts === false) return undefined;
  if (model?.reasoningEfforts && typeof model.reasoningEfforts === 'object' && !Array.isArray(model.reasoningEfforts)) {
    const efforts = Object.keys(model.reasoningEfforts)
      .filter((id) => id)
      .map((id) => ({ id, name: id }));
    if (efforts.length) return { efforts };
  }
  const parameter = reasoningParameter(model);
  if (!parameter || !Array.isArray(parameter.values) || parameter.values.length === 0) return undefined;
  const efforts = parameter.values
    .filter((entry) => typeof entry?.value === 'string' && entry.value)
    .map((entry) => ({
      id: entry.value,
      name: typeof entry.displayName === 'string' && entry.displayName.trim() ? entry.displayName.trim() : entry.value,
    }));
  const thinking = thinkingParameter(model);
  if (thinking && thinking !== parameter && (thinking.values ?? []).some((entry) => entry?.value === 'false') && !efforts.some((effort) => effort.id === 'false' || effort.id === 'off' || effort.id === 'none')) {
    efforts.unshift({ id: 'false', name: 'None' });
  }
  if (!efforts.length) return undefined;
  const selected = selectedParam(model, parameter.id);
  return {
    efforts,
    ...selected && efforts.some((effort) => effort.id === selected) ? { defaultEffort: selected } : {},
  };
}

function cursorEffortValue(parameter, reasoningEffort) {
  const allowed = (parameter.values ?? []).map((entry) => entry.value).filter((value) => typeof value === 'string' && value);
  if (allowed.includes(reasoningEffort)) return reasoningEffort;
  const level = officialEffortLevel(reasoningEffort);
  if (!level) return undefined;
  if (parameter.id === 'thinking') {
    if (level === 'off') return allowed.includes('false') ? 'false' : undefined;
    return allowed.includes('true') ? 'true' : undefined;
  }
  return allowed.find((value) => officialEffortLevel(value) === level);
}

function setParam(params, id, value) {
  const next = [...params];
  const index = next.findIndex((entry) => entry.id === id);
  if (index === -1) next.push({ id, value });
  else next[index] = { id, value };
  return next;
}

export function applyReasoningEffort(model, reasoningEffort) {
  let params = [...(Array.isArray(model?.params) && model.params.length ? model.params : defaultParams(model))];
  if (typeof reasoningEffort !== 'string' || !reasoningEffort) return params;
  const parameter = reasoningParameter(model);
  if (!parameter) return params;
  const value = cursorEffortValue(parameter, reasoningEffort);
  if (!value) return params;
  params = setParam(params, parameter.id, value);
  const thinking = thinkingParameter(model);
  if (thinking && thinking !== parameter) {
    const level = officialEffortLevel(reasoningEffort);
    const thinkingValue = level === 'off' ? 'false' : 'true';
    if ((thinking.values ?? []).some((entry) => entry?.value === thinkingValue)) {
      params = setParam(params, thinking.id, thinkingValue);
    }
  }
  return params;
}

function applyCapacityParam(model, params, kind, tokens) {
  if (!Number.isInteger(tokens) || tokens <= 0) return params;
  const parameter = (model?.parameters ?? []).find((entry) => parameterKind(entry?.id) === kind);
  if (!parameter) return params;
  const match = (parameter.values ?? []).find((entry) => parseCapacity(entry?.value) === tokens);
  if (!match) return params;
  const next = [...params];
  const index = next.findIndex((entry) => entry.id === parameter.id);
  if (index === -1) next.push({ id: parameter.id, value: match.value });
  else next[index] = { id: parameter.id, value: match.value };
  return next;
}

export function applySavedModelOptions(live, saved, reasoningEffort) {
  const merged = {
    ...live,
    ...saved,
    parameters: saved?.parameters?.length ? saved.parameters : live?.parameters,
    variants: saved?.variants?.length ? saved.variants : live?.variants,
  };
  let params = Array.isArray(saved?.params) && saved.params.length
    ? saved.params.filter((entry) => typeof entry?.id === 'string' && typeof entry?.value === 'string')
    : defaultParams(merged);
  params = applyCapacityParam(merged, params, 'context', saved?.contextWindow ?? lowestContextWindow(merged));
  params = applyCapacityParam(merged, params, 'maxTokens', saved?.maxTokens);
  return applyReasoningEffort({ ...merged, params }, reasoningEffort);
}

export function normalizeSavedModel(entry) {
  const id = typeof entry?.id === 'string' ? entry.id.trim() : '';
  if (!id) return undefined;
  const name = typeof entry?.name === 'string' && entry.name.trim() ? entry.name.trim() : id;
  const parameters = Array.isArray(entry?.parameters) ? entry.parameters : [];
  const variants = Array.isArray(entry?.variants) ? entry.variants : [];
  const params = Array.isArray(entry?.params) && entry.params.length
    ? entry.params.filter((item) => typeof item?.id === 'string' && typeof item?.value === 'string')
    : defaultParams({ parameters, variants });
  const contextWindow = Number.isInteger(entry?.contextWindow) && entry.contextWindow > 0 ? entry.contextWindow : undefined;
  const maxTokens = Number.isInteger(entry?.maxTokens) && entry.maxTokens > 0 ? entry.maxTokens : undefined;
  const input = Array.isArray(entry?.input) ? entry.input.filter((item) => typeof item === 'string' && item) : undefined;
  return {
    id,
    name,
    ...typeof entry?.description === 'string' && entry.description.trim() ? { description: entry.description.trim() } : {},
    ...parameters.length ? { parameters } : {},
    ...variants.length ? { variants } : {},
    ...params.length ? { params } : {},
    ...contextWindow ? { contextWindow } : {},
    ...maxTokens ? { maxTokens } : {},
    ...input?.length ? { input } : {},
    ...entry?.reasoningEfforts === false || (entry?.reasoningEfforts && typeof entry.reasoningEfforts === 'object')
      ? { reasoningEfforts: entry.reasoningEfforts }
      : {},
  };
}

export function readSavedModels(config = {}) {
  const raw = readConfigValue(config.models);
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const models = [];
  for (const entry of raw) {
    const model = normalizeSavedModel(entry);
    if (!model || seen.has(model.id)) continue;
    seen.add(model.id);
    models.push(model);
  }
  return models;
}

export function catalogRecord(model) {
  return {
    id: model.id,
    name: model.name,
    ...model.description ? { description: model.description } : {},
    ...Array.isArray(model.aliases) && model.aliases.length ? { aliases: model.aliases } : {},
    ...Array.isArray(model.parameters) && model.parameters.length ? { parameters: model.parameters } : {},
    ...Array.isArray(model.variants) && model.variants.length ? { variants: model.variants } : {},
  };
}

export function adoptCatalogModel(model, previous) {
  const saved = normalizeSavedModel({
    ...catalogRecord(model),
    ...previous?.params ? { params: previous.params } : { params: defaultParams(model) },
    ...previous?.name ? { name: previous.name } : {},
  });
  return saved;
}

export function mergeSavedWithCatalog(saved, catalog) {
  const byId = new Map((catalog ?? []).map((model) => [model.id, model]));
  return saved.map((entry) => {
    const live = byId.get(entry.id);
    if (!live) return { provider: 'cursor', ...entry };
    return {
      provider: 'cursor',
      ...normalizeSavedModel({
        ...catalogRecord(live),
        name: entry.name || live.name,
        params: entry.params?.length ? entry.params : defaultParams(live),
        ...entry.contextWindow ? { contextWindow: entry.contextWindow } : {},
        ...entry.maxTokens ? { maxTokens: entry.maxTokens } : {},
        ...entry.input ? { input: entry.input } : {},
        ...entry.reasoningEfforts !== undefined ? { reasoningEfforts: entry.reasoningEfforts } : {},
      }),
    };
  });
}

export function catalogModelOptions(model) {
  const live = { ...model, params: defaultParams(model) };
  const contextWindow = lowestContextWindow(live) ?? contextWindowTokens(live);
  const maxTokens = maxOutputTokens(live);
  const reasoningEfforts = officialReasoningEfforts(live);
  return {
    ...contextWindow ? { contextWindow } : {},
    ...maxTokens ? { maxTokens } : {},
    input: inputModalities(live),
    ...reasoningEfforts ? { reasoningEfforts } : {},
  };
}

function matchedReasoningEfforts(saved, catalog) {
  if (saved === false) return false;
  if (!catalog) return saved && Object.keys(saved).length ? saved : undefined;
  if (!saved || !Object.keys(saved).length) return catalog;
  return { ...saved, ...catalog };
}

export function enrichSavedModel(saved, live, migratedLowest = false) {
  const base = normalizeSavedModel(saved);
  if (!base) return undefined;
  const options = live ? catalogModelOptions(live) : { input: inputModalities(base) };
  const reasoningEfforts = matchedReasoningEfforts(base.reasoningEfforts, options.reasoningEfforts);
  const previousDefault = live ? cursorDefaultContextWindow(live) : undefined;
  const contextWindow = !base.contextWindow
    ? options.contextWindow
    : (!migratedLowest && previousDefault && options.contextWindow && base.contextWindow === previousDefault && options.contextWindow < previousDefault
      ? options.contextWindow
      : base.contextWindow);
  return normalizeSavedModel({
    ...base,
    ...contextWindow ? { contextWindow } : {},
    ...base.maxTokens ? {} : options.maxTokens ? { maxTokens: options.maxTokens } : {},
    input: base.input?.length ? base.input : options.input,
    ...reasoningEfforts !== undefined ? { reasoningEfforts } : {},
  });
}

export function enrichSavedModels(saved, catalog, migratedLowestIds = []) {
  const byId = new Map((catalog ?? []).map((model) => [model.id, model]));
  const migrated = new Set(migratedLowestIds);
  return (saved ?? []).map((entry) => enrichSavedModel(entry, byId.get(entry.id), migrated.has(entry?.id))).filter(Boolean);
}

export function sameSavedModels(left, right) {
  return JSON.stringify(left ?? []) === JSON.stringify(right ?? []);
}

export function discoveryModel(model) {
  const options = catalogModelOptions(model);
  return {
    id: model.id,
    name: model.name,
    ...options.contextWindow ? { contextWindow: options.contextWindow } : {},
    ...options.maxTokens ? { maxTokens: options.maxTokens } : {},
    inputModalities: options.input,
  };
}

export function resolveModelInfo(provider, modelId, saved, catalog) {
  const listed = (saved ?? []).find((entry) => entry.id === modelId)
    ?? (catalog ?? []).find((entry) => entry.id === modelId);
  const merged = listed
    ? mergeSavedWithCatalog([normalizeSavedModel(listed)].filter(Boolean), catalog ?? [])[0]
    : undefined;
  const contextWindow = merged
    ? (Number.isInteger(merged.contextWindow) && merged.contextWindow > 0
      ? merged.contextWindow
      : lowestContextWindow(merged) ?? contextWindowTokens(merged))
    : undefined;
  const maxTokens = merged ? maxOutputTokens(merged) : undefined;
  const catalogReasoning = merged ? reasoningMetadata({ ...merged, reasoningEfforts: undefined }) : undefined;
  const savedReasoning = listed?.reasoningEfforts !== undefined ? reasoningMetadata(listed) : undefined;
  const reasoning = listed?.reasoningEfforts === false ? undefined : (catalogReasoning ?? savedReasoning);
  return {
    provider,
    id: modelId,
    name: merged?.name ?? modelId,
    ...merged?.description ? { description: merged.description } : {},
    ...contextWindow ? { context: { contextWindow } } : {},
    ...maxTokens ? { defaultMaxTokens: maxTokens } : {},
    ...reasoning ? { reasoning } : {},
  };
}
