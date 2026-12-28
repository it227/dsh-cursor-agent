import { readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { normalizeApiKey } from './catalog.mjs';

export const DEFAULT_API_KEY_ENV = 'CURSOR_API_KEY';

const EMPTY_REFS_LINE = /^refs:\s*(?:null|~)?\s*(?:#.*)?$/;

export function credentialsFilePath(env = process.env) {
  const home = typeof env.DSH_HOME === 'string' && env.DSH_HOME.trim()
    ? env.DSH_HOME.trim()
    : join(homedir(), '.dsh');
  return join(home, '.credentials.yaml');
}

export function ensureRefsMappingText(text) {
  if (typeof text !== 'string' || text.trim() === '') return 'version: 1\nrefs: {}\n';
  const newline = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  const refsIndex = lines.findIndex((line) => EMPTY_REFS_LINE.test(line));
  if (refsIndex === -1) {
    if (lines.some((line) => /^refs:/.test(line))) return text;
    const suffix = text.endsWith('\n') || text.endsWith('\r\n') ? '' : newline;
    return `${text}${suffix}refs: {}${newline}`;
  }
  for (let index = refsIndex + 1; index < lines.length; index += 1) {
    const line = lines[index];
    if (line.trim() === '' || line.trim().startsWith('#')) continue;
    if (/^\s/.test(line)) return text;
    break;
  }
  const comment = lines[refsIndex].match(/#.*$/)?.[0];
  lines[refsIndex] = comment ? `refs: {} ${comment}` : 'refs: {}';
  return lines.join(newline);
}

export async function ensureCredentialStoreReady(file = credentialsFilePath()) {
  let text;
  try {
    text = await readFile(file, 'utf8');
  } catch (error) {
    if (error && typeof error === 'object' && error.code === 'ENOENT') return false;
    throw error;
  }
  const next = ensureRefsMappingText(text);
  if (next === text) return false;
  await writeFile(file, next, 'utf8');
  return true;
}

export async function resolveCursorApiKey(ctx, apiKeyEnv = DEFAULT_API_KEY_ENV) {
  const credentials = ctx?.get?.('credentials');
  if (credentials?.resolve) {
    const hit = await credentials.resolve(apiKeyEnv);
    const normalized = normalizeApiKey(hit?.value);
    if (normalized.ok) return normalized.value;
  } else {
    const ambient = ctx?.get?.('launchEnvironment')?.get?.(apiKeyEnv)?.value
      ?? process.env[apiKeyEnv];
    const normalized = normalizeApiKey(ambient);
    if (normalized.ok) return normalized.value;
  }

  const fallback = normalizeApiKey(process.env[apiKeyEnv]);
  return fallback.ok ? fallback.value : undefined;
}

export async function describeCursorApiKey(ctx, apiKeyEnv = DEFAULT_API_KEY_ENV) {
  const credentials = ctx?.get?.('credentials');
  if (credentials?.describe) {
    const info = await credentials.describe(apiKeyEnv);
    return {
      configured: Boolean(info?.configured),
      source: info?.source,
      writable: info?.writable !== false,
    };
  }
  const value = await resolveCursorApiKey(ctx, apiKeyEnv);
  return { configured: Boolean(value), source: value ? 'env' : undefined, writable: false };
}
