import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { profilePaths } from './profile-paths.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_PATH = fileURLToPath(new URL('./update-dsh.mjs', import.meta.url));
const BUNDLE_DIR = path.dirname(SCRIPT_PATH);
const { profileDir: PROFILE_DIR, stateBase: STATE_BASE, stateDir: STATE_DIR, isolated } = profilePaths();
const STATUS_FILE = path.join(STATE_DIR, 'status.json');
const READY_FILE = path.join(STATE_DIR, 'ready.json');
const STATUS_ROUTE = '/api/dsh-auto-update/status';

export const inject = ['webServer'];

let launched = false;

function resolveLauncher() {
  const electron = !!process.versions.electron;
  const dshExe = [electron && process.execPath, process.env.DSH_DESKTOP_NODE_EXECUTABLE, process.env.DSH_NODE_EXECUTABLE]
    .find(file => file && path.basename(file).toLowerCase() === 'deepseek harness.exe' && fs.existsSync(file));
  if (!dshExe || !['app.asar', 'app-update.yml'].every(name =>
    fs.existsSync(path.join(path.dirname(dshExe), 'resources', name)))) return null;
  const install = path.dirname(fs.realpathSync(dshExe));
  const candidates = [process.env.DSH_AUTO_UPDATE_NODE, process.execPath,
    ...(process.env.PATH || '').split(path.delimiter).filter(path.isAbsolute).map(dir => path.join(dir, 'node.exe'))];
  const cmd = candidates.find(file => file && path.isAbsolute(file) && path.basename(file).toLowerCase() === 'node.exe' &&
    fs.existsSync(file) && !fs.realpathSync(file).toLowerCase().startsWith(install.toLowerCase() + path.sep) &&
    (file === process.execPath || file === process.env.DSH_AUTO_UPDATE_NODE ||
      fs.existsSync(path.join(path.dirname(file), 'node_modules/npm/node_modules/semver/package.json'))));
  return { cmd: cmd || standaloneNode(install), dshExe: path.resolve(dshExe) };
}

// NSIS replaces files under the installation, including Electron. On Node-free
// desktops use a private copy of the bundled Node. semver comes from bundled pnpm.
function standaloneNode(install) {
  const binary = path.join(install, 'resources/runtime/primary-runtime/dependencies/node/bin/node.exe');
  const { size, mtimeMs } = fs.statSync(binary);
  const root = path.join(STATE_BASE, 'runtime');
  const node = path.join(root, 'node-' + size + '-' + mtimeMs + '.exe');
  if (fs.statSync(node, { throwIfNoEntry: false })?.size === size) return node;
  fs.mkdirSync(root, { recursive: true });
  const temp = node + '.' + process.pid + '.tmp';
  try {
    fs.copyFileSync(binary, temp, fs.constants.COPYFILE_EXCL);
    try { fs.renameSync(temp, node); }
    catch (e) { if (fs.statSync(node, { throwIfNoEntry: false })?.size !== size) throw e; }
  } finally { fs.rmSync(temp, { force: true }); }
  return node;
}

export function apply(ctx) {
  if (process.platform !== 'win32') return;
  const startedAt = Date.now();
  let acknowledged = null;
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: STATUS_ROUTE,
    handler: (req, res) => {
      let body = JSON.stringify({ state: 'idle' });
      try {
        const raw = fs.readFileSync(STATUS_FILE, 'utf8');
        const status = JSON.parse(raw);
        const id = status.phase === 'restart' ? status.runId : '';
        const previousRun = id ? status.restartAt <= startedAt : status.state === 'done' && status.finishedAt < startedAt;
        if (!previousRun) body = raw;
        if (acknowledged !== id && (!id || previousRun)) {
          fs.writeFileSync(READY_FILE, JSON.stringify({ pid: process.pid, at: Date.now(), runId: id }));
          acknowledged = id;
        }
      } catch {}
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(body);
    },
  }), 'dsh-auto-update: status route');

  if (launched || isolated || process.env.DSH_SKIP_UPDATE_CHECK === '1') return;
  ctx.effect(() => {
    const timer = setTimeout(() => {
      if (launched) return;
      try {
        if (!fs.existsSync(path.join(PROFILE_DIR, 'package.json'))) return;
        const launcher = resolveLauncher();
        if (!launcher) return;
        const env = { ...process.env, DSH_PROFILE_DIR: PROFILE_DIR };
        delete env.DSH_SESSION_ID;
        env.DSH_NODE_EXECUTABLE = launcher.dshExe;
        env.DSH_DESKTOP_NODE_EXECUTABLE = launcher.dshExe;
        delete env.ELECTRON_RUN_AS_NODE;
        const child = spawn(launcher.cmd, [SCRIPT_PATH, '--trigger=startup'], {
          detached: true, stdio: 'ignore', windowsHide: true, cwd: BUNDLE_DIR, env,
        });
        launched = true;
        child.on('error', e => {
          launched = false;
          console.error('[dsh-auto-update] launch failed:', e.message);
        });
        child.unref();
      } catch (e) { console.error('[dsh-auto-update] launch failed:', e.message); }
    }, 4000);
    return () => clearTimeout(timer);
  }, 'dsh-auto-update: startup check');
}
