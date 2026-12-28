import { spawn } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const PACKAGE_NAME = 'dsh-cursor-agent';

function arg(name, fallback = '') {
  const index = process.argv.indexOf(name);
  return index >= 0 ? String(process.argv[index + 1] ?? fallback) : fallback;
}

function parseJson(text, fallback) {
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

async function writeStatus(path, payload) {
  await writeFile(path, `${JSON.stringify({ ...payload, updatedAt: new Date().toISOString() }, null, 2)}\n`, 'utf8');
}

export async function restoreBundleSelection(profileDir) {
  const file = join(profileDir, 'package.json');
  const manifest = JSON.parse(await readFile(file, 'utf8'));
  const bundles = Array.isArray(manifest?.dsh?.profile?.bundles) ? manifest.dsh.profile.bundles : [];
  if (bundles.includes(PACKAGE_NAME)) return false;
  manifest.dsh = manifest.dsh && typeof manifest.dsh === 'object' ? manifest.dsh : {};
  manifest.dsh.profile = manifest.dsh.profile && typeof manifest.dsh.profile === 'object' ? manifest.dsh.profile : {};
  manifest.dsh.profile.bundles = [...bundles, PACKAGE_NAME];
  await writeFile(file, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  return true;
}

function runPackageManager(command, args, cwd, env) {
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      cwd,
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let output = '';
    const collect = (chunk) => {
      output += chunk.toString('utf8');
      if (output.length > 8000) output = output.slice(-8000);
    };
    child.stdout?.on('data', collect);
    child.stderr?.on('data', collect);
    child.on('error', (error) => resolve({ exitCode: 1, output: error.message }));
    child.on('close', (exitCode) => resolve({ exitCode: exitCode ?? 1, output }));
  });
}

export async function runUpdate({
  profileDir,
  spec,
  command,
  args = [],
  env = {},
  statusFile,
  version = '',
  commit = '',
  waitMs = 1500,
} = {}) {
  await writeStatus(statusFile, {
    state: 'running',
    spec,
    version,
    commit,
    message: '正在从 GitHub 安装新版本。',
  });
  if (waitMs > 0) await new Promise((resolve) => setTimeout(resolve, waitMs));
  const result = await runPackageManager(command, [...args, 'add', spec], profileDir, env);
  if (result.exitCode !== 0) {
    await writeStatus(statusFile, {
      state: 'failed',
      spec,
      version,
      commit,
      message: `在线更新失败：${result.output.trim() || `pnpm 退出码 ${result.exitCode}`}`,
    });
    return result;
  }
  await restoreBundleSelection(profileDir);
  let installedVersion = version;
  try {
    const manifest = JSON.parse(await readFile(join(profileDir, 'node_modules', PACKAGE_NAME, 'package.json'), 'utf8'));
    if (typeof manifest.version === 'string') installedVersion = manifest.version;
  } catch {
    // The status still reports the version that was requested.
  }
  await writeStatus(statusFile, {
    state: 'succeeded',
    spec,
    version: installedVersion,
    commit,
    message: `已安装 ${installedVersion}。请完全退出并重新打开 DeepSeek Harness。`,
  });
  return { ...result, version: installedVersion };
}

const launchedDirectly = process.argv.includes('--profile-dir') && process.argv.includes('--status-file');
if (launchedDirectly) {
  const statusFile = arg('--status-file');
  runUpdate({
    profileDir: arg('--profile-dir'),
    spec: arg('--spec'),
    command: arg('--command', process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm'),
    args: parseJson(arg('--args', '[]'), []),
    env: parseJson(arg('--env', '{}'), {}),
    statusFile,
    version: arg('--version'),
    commit: arg('--commit'),
  }).catch(async (error) => {
    if (statusFile) {
      await writeStatus(statusFile, {
        state: 'failed',
        message: error instanceof Error ? error.message : String(error),
      }).catch(() => {});
    }
    process.exitCode = 1;
  });
}
