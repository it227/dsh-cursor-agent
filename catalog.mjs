export const DEFAULT_BASE_URL = 'https://api.cursor.com';
const LEGAL_API_KEY = /^[\x21-\x7E]+$/;

export function resolveCursorBaseURL(baseURL) {
  const raw = typeof baseURL === 'string' ? baseURL.trim() : '';
  return (raw || DEFAULT_BASE_URL).replace(/\/+$/, '');
}

export function cursorModelsUrl(baseURL) {
  return `${resolveCursorBaseURL(baseURL)}/v1/models`;
}

export function normalizeApiKey(raw) {
  if (typeof raw !== 'string') return { ok: false, reason: 'missing' };
  let value = raw.trim();
  if (value.endsWith(',')) value = value.slice(0, -1).trim();
  if (!value) return { ok: false, reason: 'blank' };
  if (!LEGAL_API_KEY.test(value)) return { ok: false, reason: 'invalid' };
  return { ok: true, value };
}

function mapParameter(parameter) {
  const id = typeof parameter?.id === 'string' ? parameter.id.trim() : '';
  if (!id || !Array.isArray(parameter.values)) return undefined;
  const values = [];
  const seen = new Set();
  for (const entry of parameter.values) {
    const value = typeof entry?.value === 'string' ? entry.value : '';
    if (!value || seen.has(value)) continue;
    seen.add(value);
    values.push({
      value,
      ...typeof entry.displayName === 'string' && entry.displayName.trim()
        ? { displayName: entry.displayName.trim() }
        : {},
    });
  }
  if (!values.length) return undefined;
  return {
    id,
    values,
    ...typeof parameter.displayName === 'string' && parameter.displayName.trim()
      ? { displayName: parameter.displayName.trim() }
      : {},
  };
}

function mapVariant(variant) {
  if (!variant || typeof variant !== 'object') return undefined;
  const params = Array.isArray(variant.params)
    ? variant.params
      .filter((entry) => typeof entry?.id === 'string' && typeof entry?.value === 'string')
      .map((entry) => ({ id: entry.id, value: entry.value }))
    : [];
  return {
    params,
    displayName: typeof variant.displayName === 'string' && variant.displayName.trim()
      ? variant.displayName.trim()
      : '',
    ...typeof variant.description === 'string' && variant.description.trim()
      ? { description: variant.description.trim() }
      : {},
    ...variant.isDefault === true ? { isDefault: true } : {},
    ...variant.isMaxMode === true ? { isMaxMode: true } : {},
  };
}

export function mapCursorModels(items, provider = 'cursor') {
  if (!Array.isArray(items)) return [];
  const seen = new Set();
  const models = [];
  for (const item of items) {
    const id = typeof item?.id === 'string' ? item.id.trim() : '';
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const name = typeof item.displayName === 'string' && item.displayName.trim()
      ? item.displayName.trim()
      : id;
    const parameters = Array.isArray(item.parameters)
      ? item.parameters.map(mapParameter).filter(Boolean)
      : [];
    const variants = Array.isArray(item.variants)
      ? item.variants.map(mapVariant).filter(Boolean)
      : [];
    const aliases = Array.isArray(item.aliases)
      ? item.aliases.filter((alias) => typeof alias === 'string' && alias.trim()).map((alias) => alias.trim())
      : [];
    models.push({
      provider,
      id,
      name,
      ...typeof item.description === 'string' && item.description.trim()
        ? { description: item.description.trim() }
        : {},
      ...aliases.length ? { aliases } : {},
      ...parameters.length ? { parameters } : {},
      ...variants.length ? { variants } : {},
    });
  }
  return models;
}

export async function listCursorModels(apiKey, { fetchImpl = fetch, signal, baseURL } = {}) {
  const key = normalizeApiKey(apiKey);
  if (!key.ok) {
    const error = new Error('Cursor API key is missing or invalid.');
    error.code = key.reason === 'invalid' ? 'INVALID_CREDENTIAL' : 'MISSING_CREDENTIAL';
    throw error;
  }

  const response = await fetchImpl(cursorModelsUrl(baseURL), {
    method: 'GET',
    headers: {
      authorization: `Bearer ${key.value}`,
      accept: 'application/json',
    },
    ...signal ? { signal } : {},
  });

  if (response.status === 401 || response.status === 403) {
    const error = new Error('Cursor rejected the API key.');
    error.code = 'AUTH';
    error.status = response.status;
    throw error;
  }
  if (!response.ok) {
    const error = new Error(`Cursor model listing failed with HTTP ${response.status}.`);
    error.code = 'DISCOVERY_FAILED';
    error.status = response.status;
    throw error;
  }

  const body = await response.json();
  return mapCursorModels(body?.items ?? body?.models ?? []);
}
