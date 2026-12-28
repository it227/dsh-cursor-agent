import { spawn } from 'node:child_process';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const PACKAGE_NAME = 'dsh-cursor-agent';
export const REPOSITORY = 'it227/dsh-cursor-agent';
export const UPDATE_PATH = '/dsh-cursor-agent/update';
export const UPDATE_STATUS_PATH = '/dsh-cursor-agent/update-status';

const PACKAGE_DIR = dirname(fileURLToPath(import.meta.url));
const RUNNER_PATH = join(PACKAGE_DIR, 'update-runner.mjs');
const COMMIT = /^[0-9a-f]{40}$/i;
const SEMVER = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;
const GITHUB_SPEC = /^(?:github:|git\+https:\/\/github\.com\/|https:\/\/github\.com\/|https:\/\/codeload\.github\.com\/)/i;

export function parseSemver(value) {
  const match = SEMVER.exec(String(value ?? '').trim());
  if (!match) return null;
  return { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]), pre: match[4] ?? '' };
}

export function compareSemver(left, right) {
  const a = parseSemver(left);
  const b = parseSemver(right);
  if (!a || !b) return null;
  for (const key of ['major', 'minor', 'patch']) {
    if (a[key] !== b[key]) return a[key] > b[key] ? 1 : -1;
  }
  if (a.pre === b.pre) return 0;
  if (!a.pre) return 1;
  if (!b.pre) return -1;
  return a.pre > b.pre ? 1 : -1;
}

export function githubInstallKind(spec) {
  const value = String(spec ?? '').trim();
  if (!value) return 'unknown';
  if (/^(?:file|link):/i.test(value) || /^[A-Za-z]:[\\/]/.test(value) || value.startsWith('/') || value.startsWith('\\')) {
    return 'local';
  }
  if (GITHUB_SPEC.test(value) || value === `github:${REPOSITORY}`) return 'github';
  return 'other';
}

export function installedCommitFromLock(lockText, repository = REPOSITORY) {
  const text = String(lockText ?? '');
  const escaped = repository.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const patterns = [
    new RegExp(`codeload\\.github\\.com/${escaped}/tar\\.gz/([0-9a-f]{40})`, 'i'),
    new RegExp(`github\\.com/${escaped}(?:\\.git)?#([0-9a-f]{40})`, 'i'),
    new RegExp(`github:${escaped}#([0-9a-f]{40})`, 'i'),
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(text);
    if (match) return match[1].toLowerCase();
  }
  return null;
}

export function profileDirFromPackage(packageDir = PACKAGE_DIR) {
  const parent = dirname(packageDir);
  return basename(parent) === 'node_modules' ? dirname(parent) : undefined;
}

export function statusFilePath(profileDir) {
  return join(profileDir, '.dsh-cursor-agent-update.json');
}

export async function readJsonFile(path) {
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch {
    return null;
  }
}

export async function readInstalledPlugin(profileDir, packageDir = PACKAGE_DIR) {
  const manifest = await readJsonFile(join(packageDir, 'package.json'));
  const profile = profileDir ? await readJsonFile(join(profileDir, 'package.json')) : null;
  const spec = typeof profile?.dependencies?.[PACKAGE_NAME] === 'string' ? profile.dependencies[PACKAGE_NAME] : '';
  let commit = null;
  if (profileDir) {
    try {
      commit = installedCommitFromLock(await readFile(join(profileDir, 'pnpm-lock.yaml'), 'utf8'));
    } catch {
      commit = null;
    }
  }
  return {
    name: PACKAGE_NAME,
    version: typeof manifest?.version === 'string' ? manifest.version : '',
    spec,
    kind: githubInstallKind(spec),
    commit,
  };
}

async function fetchJson(url, fetchImpl, headers = {}) {
  const response = await fetchImpl(url, {
    headers: { accept: 'application/json', 'user-agent': PACKAGE_NAME, ...headers },
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new Error(`${url} returned ${response.status}`);
  return response.json();
}

export async function fetchLatestRelease({ fetchImpl = fetch } = {}) {
  const sources = [
    {
      url: `https://api.github.com/repos/${REPOSITORY}/contents/package.json?ref=HEAD`,
      headers: { accept: 'application/vnd.github.raw' },
    },
    { url: `https://raw.githubusercontent.com/${REPOSITORY}/HEAD/package.json` },
    { url: `https://cdn.jsdelivr.net/gh/${REPOSITORY}@master/package.json` },
  ];
  let manifest;
  let source;
  const errors = [];
  for (const entry of sources) {
    const url = entry.url;
    try {
      const doc = await fetchJson(url, fetchImpl, entry.headers);
      if (doc?.name === PACKAGE_NAME && typeof doc.version === 'string' && parseSemver(doc.version)) {
        manifest = doc;
        source = url;
        break;
      }
      errors.push(`${url} did not publish a usable version`);
    } catch (error) {
      errors.push(error instanceof Error ? error.message : String(error));
    }
  }
  if (!manifest) {
    const error = new Error(errors.join('; ') || 'could not read the GitHub package.json');
    error.code = 'REMOTE_UNAVAILABLE';
    throw error;
  }
  let commit = null;
  try {
    const head = await fetchJson(`https://api.github.com/repos/${REPOSITORY}/commits/HEAD`, fetchImpl);
    if (typeof head?.sha === 'string' && COMMIT.test(head.sha)) commit = head.sha.toLowerCase();
  } catch {
    commit = null;
  }
  return { version: manifest.version, commit, source, engines: manifest.engines ?? null };
}

export function updateDecision(installed, latest) {
  const compared = compareSemver(latest.version, installed.version);
  if (compared === null) {
    return { available: false, reason: 'uncomparable', message: '当前版本或仓库版本不是可比较的版本号。' };
  }
  if (compared > 0) {
    return { available: true, reason: 'newer-version', message: `发现新版本 ${latest.version}。` };
  }
  if (compared < 0) {
    return { available: false, reason: 'ahead', message: '当前安装的版本高于仓库版本。' };
  }
  if (installed.commit && latest.commit && installed.commit !== latest.commit) {
    return {
      available: false,
      reason: 'unreleased-commit',
      message: `仓库有新的提交，但版本号仍是 ${latest.version}。作者需要先提升 package.json 里的版本号。`,
    };
  }
  return { available: false, reason: 'current', message: '当前已是最新版本。' };
}

export async function checkForUpdate({ profileDir, packageDir = PACKAGE_DIR, fetchImpl = fetch } = {}) {
  const installed = await readInstalledPlugin(profileDir, packageDir);
  const latest = await fetchLatestRelease({ fetchImpl });
  const decision = updateDecision(installed, latest);
  const canUpdate = decision.available && installed.kind === 'github' && Boolean(profileDir);
  return {
    installed,
    latest,
    available: decision.available,
    canUpdate,
    reason: installed.kind === 'local' && decision.available ? 'local-install' : decision.reason,
    message: installed.kind === 'local' && decision.available
      ? `发现新版本 ${latest.version}。当前是本地路径安装，请在插件目录拉取更新后重新打开 DeepSeek Harness。`
      : installed.kind !== 'github' && decision.available
        ? `发现新版本 ${latest.version}。当前安装来源不是 GitHub 仓库地址，无法在线更新。`
        : decision.message,
  };
}

export function packageManagerInvocation(profile) {
  const published = profile?.packageManager;
  if (typeof published?.command === 'string' && published.command.trim() && Array.isArray(published.args)
    && published.args.every((arg) => typeof arg === 'string')) {
    const env = {};
    if (published.env && typeof published.env === 'object' && !Array.isArray(published.env)) {
      for (const [key, value] of Object.entries(published.env)) {
        if (typeof value === 'string') env[key] = value;
      }
    }
    return { command: published.command.trim(), args: [...published.args], env };
  }
  return { command: process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm', args: [], env: {} };
}

export function updateInstallSpec(commit) {
  return COMMIT.test(commit ?? '') ? `github:${REPOSITORY}#${commit.toLowerCase()}` : `github:${REPOSITORY}`;
}

export async function startDetachedUpdate({ profileDir, profile, latest }) {
  if (!profileDir) {
    const error = new Error('找不到当前 profile 目录，无法在线更新。');
    error.code = 'NO_PROFILE';
    throw error;
  }
  const spec = updateInstallSpec(latest?.commit);
  const manager = packageManagerInvocation(profile);
  const runnerCopy = join(tmpdir(), `dsh-cursor-agent-update-${process.pid}-${Date.now()}.mjs`);
  await copyFile(RUNNER_PATH, runnerCopy);
  const statusFile = statusFilePath(profileDir);
  await mkdir(profileDir, { recursive: true });
  await writeFile(statusFile, `${JSON.stringify({
    state: 'starting',
    spec,
    version: latest?.version ?? '',
    commit: latest?.commit ?? '',
    message: '正在开始在线更新。',
    updatedAt: new Date().toISOString(),
  }, null, 2)}\n`, 'utf8');
  const child = spawn(process.execPath, [
    runnerCopy,
    '--profile-dir', profileDir,
    '--spec', spec,
    '--command', manager.command,
    '--args', JSON.stringify(manager.args),
    '--env', JSON.stringify(manager.env),
    '--status-file', statusFile,
    '--version', latest?.version ?? '',
    '--commit', latest?.commit ?? '',
  ], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  });
  child.unref();
  return { spec, statusFile };
}

function sendJson(response, status, payload) {
  response.writeHead(status, {
    'cache-control': 'no-store',
    'content-type': 'application/json; charset=utf-8',
  });
  response.end(JSON.stringify(payload));
}

function ownerAllowed(peer) {
  return peer === undefined || peer?.principal?.kind === 'owner';
}

export function resolveProfile(ctx) {
  const profile = ctx.profileContext ?? ctx.get?.('profileContext');
  const dir = typeof profile?.dir === 'string' && profile.dir ? profile.dir : profileDirFromPackage();
  return { profile, dir };
}

export function mountUpdateRoutes(ctx, { fetchImpl = fetch } = {}) {
  const webServer = ctx.webServer ?? ctx.get?.('webServer');
  if (!webServer?.register) return () => {};
  const disposers = [];
  disposers.push(webServer.register({
    kind: 'exact',
    path: UPDATE_PATH,
    handler: async (req, res, peer) => {
      if (!ownerAllowed(peer)) {
        sendJson(res, 403, { code: 'forbidden', message: 'owner access required' });
        return;
      }
      const { profile, dir } = resolveProfile(ctx);
      if (req.method === 'GET') {
        try {
          sendJson(res, 200, await checkForUpdate({ profileDir: dir, fetchImpl }));
        } catch (error) {
          sendJson(res, 502, {
            code: error.code ?? 'CHECK_FAILED',
            message: error instanceof Error ? error.message : String(error),
          });
        }
        return;
      }
      if (req.method !== 'POST') {
        res.writeHead(405, { allow: 'GET, POST', 'cache-control': 'no-store' });
        res.end();
        return;
      }
      try {
        const check = await checkForUpdate({ profileDir: dir, fetchImpl });
        if (!check.canUpdate) {
          sendJson(res, 409, check);
          return;
        }
        const started = await startDetachedUpdate({ profileDir: dir, profile, latest: check.latest });
        sendJson(res, 202, {
          ...check,
          started: true,
          spec: started.spec,
          message: '已开始在线更新。完成后请完全退出并重新打开 DeepSeek Harness。',
        });
      } catch (error) {
        sendJson(res, 500, {
          code: error.code ?? 'UPDATE_FAILED',
          message: error instanceof Error ? error.message : String(error),
        });
      }
    },
  }));
  disposers.push(webServer.register({
    kind: 'exact',
    path: UPDATE_STATUS_PATH,
    handler: async (req, res, peer) => {
      if (!ownerAllowed(peer)) {
        sendJson(res, 403, { code: 'forbidden', message: 'owner access required' });
        return;
      }
      if (req.method !== 'GET') {
        res.writeHead(405, { allow: 'GET', 'cache-control': 'no-store' });
        res.end();
        return;
      }
      const { dir } = resolveProfile(ctx);
      const status = dir ? await readJsonFile(statusFilePath(dir)) : null;
      sendJson(res, 200, status ?? { state: 'idle', message: '当前没有进行中的更新。' });
    },
  }));
  return () => {
    for (const dispose of disposers) dispose?.();
  };
}
