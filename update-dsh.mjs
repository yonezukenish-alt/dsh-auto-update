import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

if (process.platform !== 'win32') {
  console.log('skipped: only Windows desktop (NSIS) is supported');
  process.exit(0);
}

function resolveDshExe() {
  const candidates = [
    process.env.DSH_DESKTOP_NODE_EXECUTABLE, process.env.DSH_NODE_EXECUTABLE,
    process.versions.electron ? process.execPath : null,
    path.join(path.dirname(process.execPath), 'DeepSeek Harness.exe'),
    process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Programs', 'DeepSeek Harness', 'DeepSeek Harness.exe') : null,
    path.join(process.env.ProgramFiles || 'C:\\Program Files', 'DeepSeek Harness', 'DeepSeek Harness.exe'),
  ].filter(Boolean);
  const hit = candidates.find(p => path.basename(p).toLowerCase() === 'deepseek harness.exe' && fs.existsSync(p));
  if (hit) return path.resolve(hit);
  if (!process.argv.includes('--trigger=startup')) {
    try {
      const out = execFileSync('powershell.exe', ['-NoProfile', '-Command',
        "(Get-Process -Name 'DeepSeek Harness' -ErrorAction SilentlyContinue | Where-Object { $_.Path } | Select-Object -First 1 -ExpandProperty Path)"],
        { encoding: 'utf8', windowsHide: true, timeout: 15000 }).trim();
      if (out && fs.existsSync(out)) return path.resolve(out);
    } catch {}
  }
  return null;
}

function loadSemver(dshDir) {
  const localRequire = createRequire(import.meta.url);
  try { return localRequire('semver'); } catch {}
  // Electron-as-Node can require straight out of app.asar; plain Node cannot.
  try { return createRequire(path.join(dshDir, 'resources', 'app.asar', 'dsh', 'package.json'))('semver'); } catch {}
  try { return localRequire(path.join(dshDir, 'resources/runtime/primary-runtime/dependencies/pnpm/dist/node_modules/semver')); } catch {}
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    if (!dir) continue;
    try { return localRequire(path.resolve(dir, 'node_modules', 'npm', 'node_modules', 'semver')); } catch {}
  }
  throw new Error('找不到 semver 模块；请使用 DSH 自带运行时启动更新器');
}

function resolveFeedUrl(dshDir) {
  try {
    const yml = fs.readFileSync(path.join(dshDir, 'resources', 'app-update.yml'), 'utf8');
    if (!/^provider:[ \t]*['"]?generic['"]?[ \t]*\r?$/m.test(yml)) return null;
    const rawUrl = yml.match(/^url:\s*(.+?)\s*$/m)?.[1];
    const url = rawUrl?.replace(/^['"]|['"]$/g, '');
    const rawChannel = yml.match(/^channel:\s*(.+?)\s*$/m)?.[1];
    const channel = rawChannel?.replace(/^['"]|['"]$/g, '') || 'latest';
    const base = new URL(url);
    if (base.protocol === 'https:' && !base.username && !base.password && !base.search && !base.hash &&
        /^[a-z0-9_-]+$/i.test(channel)) return base.href.replace(/\/+$/, '') + '/' + channel + '.yml';
  } catch {}
  return null;
}

const DSH_EXE = resolveDshExe();
const DSH_DIR = DSH_EXE && path.dirname(DSH_EXE);
const FEED_URL = DSH_DIR && resolveFeedUrl(DSH_DIR);
if (!FEED_URL || !fs.existsSync(path.join(DSH_DIR, 'resources', 'app.asar'))) {
  console.log('skipped: Windows desktop (NSIS) layout not found');
  process.exit(0);
}
const FEED_ARCH = new URL(FEED_URL).pathname.match(/\/win-(x64|arm64|ia32)\//i)?.[1] || process.arch;
const FEED_CHANNEL = path.basename(FEED_URL, '.yml');
const semver = loadSemver(DSH_DIR);

const DEFAULT_DSH_HOME = path.resolve(path.join(os.homedir(), '.dsh'));
const DSH_HOME = path.resolve(process.env.DSH_HOME || DEFAULT_DSH_HOME);
const ISOLATED_HOME = DSH_HOME.toLowerCase() !== DEFAULT_DSH_HOME.toLowerCase();
const PROFILE_DIR = path.resolve(process.env.DSH_PROFILE_DIR ||
  path.join(DSH_HOME, 'profiles', process.env.DSH_PROFILE || 'desktop'));
const PROFILE_NAME = path.basename(PROFILE_DIR) || 'desktop';
// Use DSH's bundled pnpm (11.x) via Electron-as-Node, matching dsh-desktop-host's packageManager config.
const PNPM_MJS = path.join(DSH_DIR, 'resources', 'runtime', 'primary-runtime', 'dependencies', 'pnpm', 'bin', 'pnpm.mjs');
const NODE_BIN_DIR = path.join(DSH_DIR, 'resources', 'runtime', 'bin');
const NPM_REGISTRY = (process.env.DSH_AUTO_UPDATE_REGISTRY || 'https://registry.npmjs.org').replace(/\/+$/, '') + '/';

const STATE_BASE = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'dsh-auto-update');
const HOME_SCOPE = ISOLATED_HOME ? crypto.createHash('sha256').update(DSH_HOME.toLowerCase()).digest('hex').slice(0, 12) : '';
const STATE_DIR = ISOLATED_HOME
  ? path.join(STATE_BASE, 'homes', HOME_SCOPE, PROFILE_NAME.toLowerCase() === 'desktop' ? 'desktop' : PROFILE_NAME)
  : PROFILE_NAME.toLowerCase() === 'desktop' ? STATE_BASE : path.join(STATE_BASE, 'profiles', PROFILE_NAME);
const RUN_ID = crypto.randomUUID();
const PACKAGE_FILE = path.join(PROFILE_DIR, 'package.json');
const COMPAT_FILE = path.join(PROFILE_DIR, 'compatibility.json');
const RUN_FILE = path.join(PROFILE_DIR, '.plugin-manager', 'run.json');
const READY_FILE = path.join(STATE_DIR, 'ready.json');
const LOCK_FILE = path.join(STATE_DIR, 'lock');
// Profiles have separate cards and backups but share one Windows installation.
const INSTALL_ID = crypto.createHash('sha256').update(fs.realpathSync(DSH_DIR).toLowerCase()).digest('hex').slice(0, 16);
const INSTALL_LOCK = path.join(STATE_BASE, INSTALL_ID + '.lock');
const RESTART_FILE = path.join(STATE_BASE, INSTALL_ID + '.restart.json');
const STATE_FILE = path.join(STATE_DIR, 'state.json');
const LOG_DIR = path.join(STATE_DIR, 'logs');
const LOG_FILE = path.join(LOG_DIR, 'update.log');
const BACKUP_DIR = path.join(STATE_DIR, 'backups');
const DOWNLOAD_DIR = path.join(STATE_DIR, 'download');
const STATUS_FILE = path.join(STATE_DIR, 'status.json');

const PLUGIN_FAIL_COOLDOWN = 24 * 3600 * 1000;
const CORE_FAIL_COOLDOWN = 6 * 3600 * 1000;
const LOCK_STALE_MS = 15 * 60 * 1000;

const args = process.argv.slice(2);
const DRY_RUN = args.includes('--dry-run');
const NO_RESTART = args.includes('--no-restart');
const trigger = (args.find(a => a.startsWith('--trigger=')) || '--trigger=manual').slice('--trigger='.length);

if (!DRY_RUN) for (const d of [STATE_DIR, LOG_DIR, BACKUP_DIR, DOWNLOAD_DIR]) fs.mkdirSync(d, { recursive: true });

function log(msg) {
  const line = `[${new Date().toISOString()}] ${msg}`;
  if (!DRY_RUN) try { fs.appendFileSync(LOG_FILE, line + '\n', 'utf8'); } catch {}
  console.log(line);
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

function pidAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0 || pid > 0x7fffffff) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code !== 'ESRCH'; }
}

function writeJson(file, value) {
  const tmp = file + '.' + RUN_ID + '.tmp';
  try {
    fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    fs.renameSync(tmp, file);
  } finally { fs.rmSync(tmp, { force: true }); }
}

function optionalText(file) {
  try { return fs.readFileSync(file, 'utf8'); }
  catch (e) { if (e.code !== 'ENOENT') throw e; }
}

function staleLock(file, text) {
  if (file !== LOCK_FILE && file !== INSTALL_LOCK) {
    // DSH dsh-atomic-write uses a bare PID and LF. Never steal an incomplete record.
    return /^\d+\n$/.test(text) && Number(text) > 0 && Number(text) <= 0x7fffffff && !pidAlive(Number(text));
  }
  const stat = fs.statSync(file, { throwIfNoEntry: false });
  if (!stat || Date.now() - stat.mtimeMs <= LOCK_STALE_MS) return false;
  let holder;
  try { holder = JSON.parse(text); } catch {}
  return !pidAlive(holder?.pid);
}

// Match the official writer lock and its takeover claim, including the exact record hash.
async function takeLock(file, waitMs = 0) {
  const mine = (file === LOCK_FILE || file === INSTALL_LOCK) ? JSON.stringify({ pid: process.pid, at: Date.now(), trigger, runId: RUN_ID }) : `${process.pid}\n`;
  const deadline = Date.now() + waitMs;
  for (;;) {
    try {
      fs.writeFileSync(file, mine, { flag: 'wx', mode: 0o600 });
      return () => { if (optionalText(file) === mine) fs.unlinkSync(file); };
    } catch (e) {
      if (e.code !== 'EEXIST' && !(e.code === 'EPERM' && fs.existsSync(file))) throw e;
    }
    const text = optionalText(file);
    if (text !== undefined && staleLock(file, text)) {
      const claim = file + '.takeover-' + crypto.createHash('sha256').update(text).digest('hex').slice(0, 16);
      let owned = false;
      try {
        fs.writeFileSync(claim, `${process.pid}\n`, { flag: 'wx' });
        owned = true;
        if (optionalText(file) === text && staleLock(file, text)) {
          fs.unlinkSync(file);
          continue;
        }
      } catch (e) { if (e.code !== 'EEXIST') throw e; }
      finally { if (owned) fs.unlinkSync(claim); }
    }
    if (Date.now() >= deadline) return null;
    await sleep(200);
  }
}

async function withWriter(file, fn) {
  const release = await takeLock(file + '.lock', 120000);
  if (!release) throw new Error(`等待 ${path.basename(file)} 写锁超时，已推迟更新`);
  try {
    if (file === PACKAGE_FILE && fs.existsSync(RUN_FILE)) {
      const run = readJsonSafe(RUN_FILE);
      if (!Number.isSafeInteger(run?.pid) || run.pid < 1 || run.pid > 0x7fffffff ||
          run.grouped !== false || pidAlive(run.pid)) throw new Error('官方插件任务仍在运行或记录异常，已推迟更新');
      fs.unlinkSync(RUN_FILE);
    }
    return await fn();
  } finally { release(); }
}

let currentStatus = null;
let statusHeartbeat = null;
function writeStatus(obj) {
  try {
    const payload = { ...obj, updatedAt: Date.now() };
    writeJson(STATUS_FILE, payload);
    currentStatus = payload;
  } catch (e) { log(`status write failed: ${e.message}`); }
}
function setActiveStatus(phase, title, detail) {
  if (DRY_RUN) return;
  const restartAt = phase === 'restart' ? Date.now() + 10000 : undefined;
  writeStatus({ state: 'active', phase, title, detail, runId: RUN_ID, noRestart: NO_RESTART, restartAt });
  if (!statusHeartbeat) {
    statusHeartbeat = setInterval(() => {
      if (currentStatus?.state === 'active') writeStatus(currentStatus);
    }, 10000);
    statusHeartbeat.unref?.();
  }
}
function setDoneStatus(title, detail, warning = false) {
  if (DRY_RUN) return;
  if (statusHeartbeat) { clearInterval(statusHeartbeat); statusHeartbeat = null; }
  writeStatus({ state: 'done', title, detail, warning, runId: RUN_ID, finishedAt: Date.now() });
}

function loadState() {
  try {
    const s = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    for (const k of ['pluginFailures', 'coreFailures']) {
      if (!s[k] || typeof s[k] !== 'object' || Array.isArray(s[k])) s[k] = {};
    }
    if (!s.deviceId) s.deviceId = crypto.randomUUID();
    return s;
  } catch {
    return { deviceId: crypto.randomUUID(), pluginFailures: {}, coreFailures: {} };
  }
}

function saveState(state) {
  writeJson(STATE_FILE, state);
}

function readJsonSafe(p) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; }
}

function localManifest(name) {
  return readJsonSafe(path.join(PROFILE_DIR, 'node_modules', name, 'package.json'));
}

function getDshVersion() {
  const disk = process.versions.electron ? createRequire(import.meta.url)('original-fs') : fs;
  const fd = disk.openSync(path.join(DSH_DIR, 'resources', 'app.asar'), 'r');
  try {
    const read = (offset, size) => {
      if (!Number.isSafeInteger(size) || size <= 0 || size > 64 * 1024 * 1024) throw new Error('invalid ASAR size');
      const bytes = Buffer.alloc(size);
      if (disk.readSync(fd, bytes, 0, size, offset) !== size) throw new Error('incomplete ASAR');
      return bytes;
    };
    const header = read(0, 16);
    const root = JSON.parse(read(16, header.readUInt32LE(12)));
    const entry = root.files.dsh.files['package.json'];
    return JSON.parse(read(8 + header.readUInt32LE(4) + Number(entry.offset), entry.size)).version;
  } finally { disk.closeSync(fd); }
}

function desktopPids(beforeStop = false) {
  const exe = DSH_EXE.replace(/'/g, "''");
  // Refuse to close another desktop or independent Electron-as-Node process.
  const script = `Get-CimInstance Win32_Process -Filter "Name='DeepSeek Harness.exe'" -ErrorAction Stop |
    Where-Object { $_.ProcessId -ne ${process.pid} -and $_.ExecutablePath -eq '${exe}' } |
    ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId)" }`;
  const output = execFileSync('powershell.exe', ['-NoProfile', '-Command', script],
    { encoding: 'utf8', windowsHide: true, timeout: 15000 });
  const rows = output.trim() ? output.trim().split(/\r?\n/).map(line => line.split(' ').map(Number)) : [];
  const ids = rows.map(([id]) => id);
  if (ids.some(id => !Number.isSafeInteger(id) || id <= 0)) throw new Error('无法核对桌面进程');
  if (beforeStop && (rows.filter(([, parent]) => !ids.includes(parent)).length > 1 ||
      (trigger === 'startup' && (!ids.length || !pidAlive(process.ppid))))) {
    throw new Error('桌面已关闭或存在多个独立进程，已暂停重启');
  }
  return ids;
}

function desktopEnv() {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (/^ELECTRON_RUN_AS_NODE$/i.test(key)) delete env[key];
  return env;
}

function startDsh() {
  const child = spawn(DSH_EXE, [], { cwd: DSH_DIR, detached: true, stdio: 'ignore', env: desktopEnv() });
  child.on('error', e => log(`start DSH error: ${e.message}`));
  child.unref();
}

function checkEngine(manifest, coreVersion) {
  if (!manifest) return { ok: false, reason: 'manifest missing' };
  let mismatch;
  const eng = manifest.engines?.dsh;
  if (eng !== undefined) {
    if (typeof eng !== 'string' || !eng.trim() || eng.startsWith('workspace:') || !semver.validRange(eng)) {
      return { ok: false, reason: `invalid engines.dsh ${String(eng)}` };
    }
    if (!semver.satisfies(coreVersion, eng, { includePrerelease: true })) {
      mismatch = `engines.dsh ${eng}`;
    }
  }
  const peers = manifest.peerDependencies || {};
  const ranges = Object.entries(peers)
    .filter(([k]) => k === '@deepseek-ai/dsh' || k.startsWith('@deepseek-ai/dsh-'))
    .map(([, v]) => v);
  for (const r of ranges) {
    if (['workspace:^', 'workspace:~', 'workspace:*'].includes(r)) continue;
    if (typeof r !== 'string' || !r.trim() || r.startsWith('workspace:') || !semver.validRange(r)) {
      return { ok: false, reason: `invalid peer range ${String(r)}` };
    }
    if (!semver.satisfies(coreVersion, r, { includePrerelease: true })) {
      mismatch = `peer @deepseek-ai/dsh* ${r}`;
    }
  }
  return mismatch ? { ok: false, reason: mismatch } : { ok: true };
}

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) {
      const idx = i++;
      out[idx] = await fn(items[idx], idx);
    }
  }));
  return out;
}

function exactVersion(v) {
  const parsed = typeof v === 'string' && semver.parse(v);
  return !!parsed && v === parsed.version + (parsed.build.length ? '+' + parsed.build.join('.') : '');
}

function parseFeed(text) {
  const lines = text.split(/\r?\n/);
  const norm = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const m = line.match(/^(\s*(?:-\s+)?[\w-]+):\s*>-\s*$/);
    if (!m) { norm.push(line); continue; }
    const keyIndent = line.indexOf(line.trimStart()) + (line.trimStart().startsWith('- ') ? 2 : 0);
    const parts = [];
    while (i + 1 < lines.length && lines[i + 1].trim() && (lines[i + 1].match(/^\s*/)[0].length > keyIndent)) {
      parts.push(lines[++i].trim());
    }
    norm.push(`${m[1]}: ${parts.join(' ')}`);
  }
  const s = norm.join('\n');
  const version = s.match(/^version:\s*['"]?([^'"\s]+)['"]?/m)?.[1];
  const filesBlock = (s.match(/^files:[ \t]*\n((?:[ \t]+.*(?:\n|$))+)/m)?.[1] || '').split(/\n[ \t]+-\s+/)[0];
  const url = filesBlock.match(/-\s+url:\s*['"]?([^'"\s]+)['"]?/)?.[1] || s.match(/^path:\s*['"]?([^'"\s]+)['"]?/m)?.[1];
  const sizeStr = filesBlock.match(/\bsize:\s*(\d+)/)?.[1];
  const rawSha = filesBlock.match(/\bsha512:\s*['"]?([^'"\s]+)['"]?/)?.[1] || s.match(/^sha512:\s*['"]?([^'"\s]+)['"]?/m)?.[1];
  const sha512 = rawSha && /^[A-Za-z0-9+/]{86}==$/.test(rawSha) ? rawSha : undefined;
  const size = Number(sizeStr);
  const download = new URL(url || '', FEED_URL);
  if (!exactVersion(version) || !Number.isSafeInteger(size) || size < 1 || !sha512 || !url ||
      download.protocol !== 'https:' || download.origin !== new URL(FEED_URL).origin ||
      download.username || download.password || download.hash) throw new Error('invalid core feed metadata');
  return { version, url: download.href, size, sha512 };
}

async function fetchText(url, headers = {}, timeoutMs = 30000) {
  const res = await fetch(url, { headers, redirect: url === FEED_URL ? 'error' : 'follow', signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return res.text();
}

async function fetchPackument(name) {
  const text = await fetchText(NPM_REGISTRY + encodeURIComponent(name), { Accept: 'application/vnd.npm.install-v1+json' }, 20000);
  const j = JSON.parse(text);
  const latest = j['dist-tags']?.latest;
  return { latest, manifest: j.versions?.[latest] };
}

function runProcess(cmd, args, opts = {}) {
  return new Promise(resolve => {
    const { timeoutMs = 300000, record = false, ...options } = opts;
    const child = spawn(cmd, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], ...options });
    let out = '', err = '', failure;
    const stop = () => {
      if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
      // Only the spawned tool and its descendants, never the DSH image name.
      try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true, timeout: 10000 }); }
      catch { try { child.kill(); } catch {} }
    };
    const timer = setTimeout(() => {
      failure = 'timed out';
      stop();
      // A descendant can inherit a pipe and keep 'close' pending after the tool has exited.
      child.stdout.destroy();
      child.stderr.destroy();
    }, timeoutMs);
    child.stdout.on('data', d => { out = (out + d.toString()).slice(-20000); });
    child.stderr.on('data', d => { err = (err + d.toString()).slice(-20000); });
    child.on('error', e => { failure = e.message; });
    child.once('close', code => {
      clearTimeout(timer);
      resolve({ pid: child.pid, code: failure ? -1 : code, out, err: failure || err });
    });
    if (record && child.pid) {
      try { writeJson(RUN_FILE, { pid: child.pid, grouped: false }); }
      catch (e) { failure = e.message; stop(); }
    }
  });
}

async function pnpmAdd(spec) {
  if (!fs.existsSync(PNPM_MJS)) {
    log(`bundled pnpm not found at ${PNPM_MJS}`);
    return false;
  }
  const env = {
    ...process.env, CI: '1', ELECTRON_RUN_AS_NODE: '1', DSH_DESKTOP_NODE_EXECUTABLE: DSH_EXE,
    PATH: `${fs.existsSync(NODE_BIN_DIR) ? NODE_BIN_DIR + path.delimiter : ''}${process.env.PATH || ''}`,
  };
  fs.mkdirSync(path.dirname(RUN_FILE), { recursive: true });
  const r = await runProcess(DSH_EXE, ['--expose-internals', PNPM_MJS, '--dir', PROFILE_DIR, 'add', '--save-exact', '--config.minimumReleaseAge=0', spec], {
    cwd: PROFILE_DIR, env, timeoutMs: 240000, record: true,
  });
  // On a hard updater crash this record survives so the official manager can wait for our pnpm.
  if (r.pid && readJsonSafe(RUN_FILE)?.pid === r.pid) fs.unlinkSync(RUN_FILE);
  if (r.code !== 0) log(`pnpm add failed (${spec}, code=${r.code}): ${(r.err || r.out).slice(-800)}`);
  return r.code === 0;
}

function backupProfile() {
  const stamp = new Date().toISOString().replace(/\D/g, '');
  const dir = path.join(BACKUP_DIR, stamp);
  fs.mkdirSync(dir);
  for (const f of ['package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', 'cordis.patch.yml', 'compatibility.json']) {
    const src = path.join(PROFILE_DIR, f);
    if (fs.existsSync(src)) fs.copyFileSync(src, path.join(dir, f));
  }
  const all = fs.readdirSync(BACKUP_DIR, { withFileTypes: true }).filter(d => d.isDirectory() && /^\d{14}(?:\d{3})?$/.test(d.name)).map(d => d.name).sort();
  while (all.length > 10) {
    const oldest = all.shift();
    try { fs.rmSync(path.join(BACKUP_DIR, oldest), { recursive: true, force: true }); } catch {}
  }
  return dir;
}

async function sha512File(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha512');
    const s = fs.createReadStream(file);
    s.on('data', c => h.update(c));
    s.on('error', reject);
    s.on('end', () => resolve(h.digest('base64')));
  });
}

async function ensureInstaller(feed, version) {
  const dest = path.join(DOWNLOAD_DIR, `deepseek-harness-${version}-win-${FEED_ARCH}.exe`);
  const curlExe = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'curl.exe');
  const valid = async p => {
    if (!fs.existsSync(p)) return { ok: false, why: 'missing' };
    const size = fs.statSync(p).size;
    if (size !== feed.size) return { ok: false, why: `size=${size} expected=${feed.size}` };
    const sha = await sha512File(p);
    if (sha !== feed.sha512) return { ok: false, why: `sha512=${sha} expected=${feed.sha512}` };
    return { ok: true };
  };
  const cached = await valid(dest);
  if (cached.ok) { log(`using cached verified installer: ${dest}`); return dest; }
  if (fs.existsSync(dest)) log(`cached installer invalid (${cached.why}); re-downloading`);
  const tmp = dest + '.part';
  for (let attempt = 1; attempt <= 2; attempt++) {
    try { fs.rmSync(tmp, { force: true }); } catch {}
    log(`downloading core installer ${version} (attempt ${attempt}) from ${feed.url}`);
    const url = feed.url + (feed.url.includes('?') ? '&' : '?') + `noCache=${Date.now()}`;
    const r = await runProcess(curlExe, ['-q', '-fSL', '--max-redirs', '0', '--proto', '=https', '--connect-timeout', '30', '--max-time', '600', '-H', 'Cache-Control: no-cache', '-o', tmp, url], { timeoutMs: 660000 });
    if (r.code !== 0) { log(`installer curl failed code=${r.code}: ${(r.err || r.out).slice(-300)}`); continue; }
    const check = await valid(tmp);
    if (!check.ok) { log(`installer verify failed: ${check.why}`); continue; }
    fs.renameSync(tmp, dest);
    return dest;
  }
  throw new Error('installer download or size/sha512 verification failed');
}

async function installCore(installerPath, targetVersion) {
  log(`running NSIS silent installer for ${targetVersion}`);
  const child = spawn(installerPath, ['--updated', '/S', '--force-run', `/D=${DSH_DIR}`], {
    stdio: 'ignore', cwd: DSH_DIR, windowsHide: true, windowsVerbatimArguments: true, env: desktopEnv(),
  });
  const exitCode = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { child.unref(); resolve(null); }, 300000);
    child.once('close', code => { clearTimeout(timer); resolve(code); });
    child.once('error', error => { clearTimeout(timer); reject(error); });
  });
  for (let i = 0; i < 60; i++) {
    try { if (getDshVersion() === targetVersion) return true; } catch {}
    await sleep(2000);
  }
  if (exitCode !== null && exitCode !== 0) throw new Error(`NSIS exit ${exitCode}`);
  return false;
}

const PACKAGE_NAME = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;

// A version exemption cannot fix a changed session API. For 0.x, a minor bump
// is also a breaking boundary. Inspect the actual enabled bundles, including file: presets.
function coreRisks(pkg, current, target, planned = new Map()) {
  const breaking = semver.major(current) !== semver.major(target) ||
    (semver.major(current) === 0 && semver.minor(current) !== semver.minor(target));
  const active = pkg.dsh?.profile?.bundles;
  const risks = [];
  for (const name of Object.keys(pkg.dependencies)) {
    if (Array.isArray(active) && !active.includes(name)) continue;
    if (!PACKAGE_NAME.test(name)) {
      risks.push({ name, reason: '插件包名异常' });
      continue;
    }
    const local = localManifest(name);
    const m = planned.get(name) || local;
    const patch = local?.dsh?.bundle?.patch;
    const base = path.resolve(PROFILE_DIR, 'node_modules', name);
    let preset = /(?:^|[-/])(preset|session|conversation)(?:-|$)/.test(name);
    if (!preset && typeof patch === 'string' && path.resolve(base, patch).startsWith(base + path.sep)) {
      preset = /@deepseek-ai\/dsh-agent-preset\b/.test(optionalText(path.resolve(base, patch)) ?? '');
    }
    const check = checkEngine(m, target);
    let reason;
    if (m?.name !== name || !exactVersion(m.version)) reason = '插件清单缺失或版本异常';
    else if (!planned.has(name) && exactVersion(pkg.dependencies[name]) && pkg.dependencies[name] !== m.version)
      reason = '安装版本与配置不一致';
    else if (!check.ok && (breaking || preset || check.reason.startsWith('invalid'))) reason = check.reason;
    else if (breaking && preset && (!m.engines?.dsh || semver.validRange(m.engines.dsh) === '*')) reason = '会话插件未明确声明支持目标核心';
    if (reason) risks.push({ name, version: m?.version, reason });
  }
  return risks;
}

function grantsFor(pkg, version) {
  const keys = new Set();
  for (const name of Object.keys(pkg.dependencies)) {
    const active = pkg.dsh?.profile?.bundles;
    if (Array.isArray(active) && !active.includes(name)) continue;
    const m = localManifest(name);
    const verdict = checkEngine(m, version);
    if (!m || m.name !== name || verdict.ok || verdict.reason.startsWith('invalid')) continue;
    if (typeof m.name !== 'string' || !PACKAGE_NAME.test(m.name) || !exactVersion(m.version)) {
      log(`cannot grant non-exact plugin: ${name}`);
      continue;
    }
    keys.add(`${m.name}@${m.version}`);
  }
  return [...keys];
}

async function grantCompatibility(pkg, version) {
  const keys = grantsFor(pkg, version);
  if (!keys.length) return [];
  return withWriter(COMPAT_FILE, () => {
    const entries = JSON.parse(optionalText(COMPAT_FILE) ?? '{}');
    if (!entries || typeof entries !== 'object' || Array.isArray(entries) ||
        Object.entries(entries).some(([key, versions]) => {
          const i = key.lastIndexOf('@');
          return i <= 0 || !PACKAGE_NAME.test(key.slice(0, i)) || !exactVersion(key.slice(i + 1)) ||
            !Array.isArray(versions) || !versions.every(exactVersion);
        })) throw new Error('compatibility.json 包含无效记录，已保留原文件');
    // Other entries can be manual grants. DSH only matches the exact package and runtime pair.
    const added = keys.filter(k => !entries[k]?.includes(version));
    for (const k of added) (entries[k] ??= []).push(version);
    if (added.length) writeJson(COMPAT_FILE, entries);
    return added;
  });
}

async function installPlugin(name, version) {
  const spec = `${name}@${version}`;
  let ok = false;
  try { ok = await pnpmAdd(spec); } catch (e) { log(`pnpm ${spec}: ${e.message}`); }
  const actual = localManifest(name)?.version;
  const saved = readJsonSafe(PACKAGE_FILE)?.dependencies?.[name];
  if (ok && actual === version && saved === version) return true;
  log(`plugin failed: ${spec}, installed=${actual}, saved=${saved}`);
  return false;
}

async function stopDsh() {
  for (const pid of desktopPids(true)) {
    try { execFileSync('taskkill', ['/PID', String(pid), '/F'], { stdio: 'ignore', windowsHide: true, timeout: 30000 }); }
    catch (e) { log(`taskkill: ${e.message}`); }
  }
  for (let i = 0; i < 30 && desktopPids().length; i++) await sleep(1000);
  if (desktopPids().length) throw new Error('DSH 未退出，已中止安装，避免覆盖运行中的文件');
  try { fs.rmSync(READY_FILE, { force: true }); } catch (e) { log(e.message); }
}

// A running Electron helper is not proof that the desktop host and overlay loaded.
async function waitForDesktop() {
  for (let i = 0; i < 45; i++) {
    const ready = readJsonSafe(READY_FILE);
    if (ready?.runId === RUN_ID && ready.at >= currentStatus?.restartAt && pidAlive(ready.pid)) {
      await sleep(4000);
      return pidAlive(ready.pid);
    }
    await sleep(1000);
  }
  return false;
}

async function main() {
  const release = DRY_RUN ? () => {} : await takeLock(LOCK_FILE);
  if (!release) {
    log(`another updater instance is running; exit (trigger=${trigger})`);
    return;
  }
  let releaseInstall;
  try {
    if (!DRY_RUN) {
      releaseInstall = await takeLock(INSTALL_LOCK);
      if (!releaseInstall) return log('another profile is updating this installation; skipped');
    }
    await run();
  }
  catch (e) {
    log(`FATAL ${e.stack || e}`);
    // A probe home without a profile manifest must not surface a banner in the real desktop UI.
    if (fs.existsSync(PACKAGE_FILE)) {
      setDoneStatus('本次自动更新已中止', `${String(e.message || e).slice(0, 110)}。详见更新日志。`, true);
    }
    process.exitCode = 1;
  } finally {
    try { releaseInstall?.(); } finally { release(); }
  }
}

function recentRestart(at, now) {
  return Number.isSafeInteger(at) && now >= at && now - at < 120000;
}

async function run() {
  if (!fs.existsSync(PACKAGE_FILE)) throw new Error('找不到 profile 的 package.json：' + PROFILE_DIR);
  const now = Date.now();
  const state = loadState();
  log(`=== start trigger=${trigger} pid=${process.pid} dryRun=${DRY_RUN} noRestart=${NO_RESTART} profile=${PROFILE_DIR} ===`);

  const currentVersion = getDshVersion();
  const pkg = readJsonSafe(PACKAGE_FILE);
  if (!exactVersion(currentVersion) || !pkg?.dependencies || typeof pkg.dependencies !== 'object' || Array.isArray(pkg.dependencies)) throw new Error('invalid DSH version or profile manifest');
  const deps = pkg.dependencies;

  const feedHeaders = {
    'x-dsh-config-version': '1',
    'x-client-update-channel': FEED_CHANNEL,
    'x-client-channel-source': 'default',
    'x-client-version': currentVersion,
    'x-client-bundled-dsh-version': currentVersion,
    'x-client-platform': 'desktop-win',
    'x-client-arch': FEED_ARCH,
    'x-client-device-id': state.deviceId,
  };
  let feed = null;
  try {
    feed = parseFeed(await fetchText(FEED_URL, feedHeaders, 20000));
  } catch (e) {
    log(`core feed fetch failed: ${e.message}; continue plugin checks`);
  }

  // --save-exact must not silently rewrite ranges, aliases or local link:/file: sources.
  const npmDeps = Object.keys(deps).filter(name => PACKAGE_NAME.test(name) && exactVersion(deps[name]));
  const meta = await mapLimit(npmDeps, 6, async name => {
    try { return { name, ...await fetchPackument(name) }; }
    catch (e) { log(`npm metadata failed for ${name}: ${e.message}`); return null; }
  });

  const updates = meta.filter(item => {
    if (!item) return false;
    const { name, latest, manifest } = item;
    const installed = localManifest(name)?.version;
    return exactVersion(latest) && semver.gt(latest, deps[name]) &&
      !(now - state.pluginFailures[`${name}@${latest}`] < PLUGIN_FAIL_COOLDOWN) &&
      !(exactVersion(installed) && semver.gte(installed, latest)) &&
      manifest?.name === name && manifest.version === latest;
  });
  const feedVersion = feed?.version ?? null;
  let corePlan = feedVersion && semver.gt(feedVersion, currentVersion) &&
    !(now - state.coreFailures[feedVersion] < CORE_FAIL_COOLDOWN) ? feedVersion : null;
  let installerPath;
  const warnings = [];
  if (!feed) warnings.push('核心版本检查失败，已跳过本次核心升级');
  const unavailable = meta.filter(x => !x).length;
  if (unavailable) warnings.push(unavailable + ' 个插件未能查询版本');
  let coreBlockedBy = [];
  let inspectPreset = false, presetProof;
  const presetName = 'dsh-claude-preset';
  const presetVersion = deps[presetName] === 'file:vendor/dsh-claude-preset' ? localManifest(presetName)?.version : undefined;
  const presetKey = presetName + '@' + presetVersion;
  if (corePlan) {
    const planned = new Map(updates.filter(x => checkEngine(x.manifest, currentVersion).ok && checkEngine(x.manifest, corePlan).ok)
      .map(x => [x.name, x.manifest]));
    coreBlockedBy = coreRisks(pkg, currentVersion, corePlan, planned);
    // Only the known local adaptation may use a content comparison, and only within 0.4.x.
    const onlyPreset = coreBlockedBy.length === 1 && coreBlockedBy[0].name === presetName &&
      coreBlockedBy[0].reason === 'engines.dsh 0.4.0-rc.1';
    const priorGrants = onlyPreset && presetVersion && readJsonSafe(COMPAT_FILE)?.[presetKey];
    const trustedBaseline = currentVersion === '0.4.0-rc.1' || (Array.isArray(priorGrants) && priorGrants.includes(currentVersion));
    inspectPreset = onlyPreset && trustedBaseline && deps[presetName] === 'file:vendor/dsh-claude-preset' &&
      presetVersion === '1.0.4+local.dsh040.1' && /^0\.4\./.test(currentVersion) && /^0\.4\./.test(corePlan);
    if (inspectPreset && !DRY_RUN && !NO_RESTART) coreBlockedBy = [];
    if (coreBlockedBy.length) {
      warnings.push('为保护会话，暂缓升级到 ' + corePlan + '。待适配：' + riskLabel(coreBlockedBy));
      corePlan = null;
    }
  }
  // Keep checking on startup, but don't chain automatic restarts after a delayed launch.
  if (!DRY_RUN && trigger === 'startup' && recentRestart(readJsonSafe(RESTART_FILE)?.at, Date.now())) {
    return log('recent automatic restart; deferring further changes until next launch');
  }
  if (corePlan && !DRY_RUN && !NO_RESTART &&
      fs.realpathSync(process.execPath).toLowerCase().startsWith(fs.realpathSync(DSH_DIR).toLowerCase() + path.sep)) {
    warnings.push('更新器正在使用安装目录内的运行时，暂缓核心升级');
    corePlan = null;
  }
  if (corePlan && !DRY_RUN) {
    setActiveStatus('core-download', `正在准备 DSH ${corePlan}，请暂时不要发消息`,
      NO_RESTART ? '正在下载并校验官方安装包，本次不会重启。' : '正在下载并校验官方安装包，完成后将自动安装并重启。');
    try { installerPath = await ensureInstaller(feed, corePlan); }
    catch (e) {
      state.coreFailures[corePlan] = Date.now();
      saveState(state);
      log(`core download/verify failed: ${e.message}`);
      warnings.push('核心下载或校验失败，6 小时后可重试');
      corePlan = null;
    }
  }

  if (inspectPreset && corePlan && installerPath && !NO_RESTART) {
    setActiveStatus('preset-check', '正在核对新版会话预设，请暂停输入', '仅在预设和所需模块一致时继续升级。');
    try {
      const { verifyPreset } = await import('./preset-check.mjs');
      presetProof = await verifyPreset({
        installer: installerPath, profile: PROFILE_DIR, installedAsar: path.join(DSH_DIR, 'resources/app.asar'),
        current: currentVersion, target: corePlan,
      });
      log('verified preset baseline ' + presetKey + ' for ' + corePlan + ': ' + presetProof.modules + ' modules');
    } catch (e) {
      log('preset inspection failed: ' + e.message);
      coreBlockedBy = [{ name: presetName, version: presetVersion, reason: e.message }];
      warnings.push('预设校验未通过，暂缓核心升级：' + riskLabel(coreBlockedBy));
      corePlan = null;
    }
  }

  const effectiveCoreVersion = NO_RESTART && !DRY_RUN ? currentVersion : corePlan || currentVersion;
  const pluginCandidates = [], skippedIncompatible = [];
  for (const { name, latest, manifest } of updates) {
    const from = deps[name];
    const current = checkEngine(manifest, currentVersion);
    const verdict = current.ok ? checkEngine(manifest, effectiveCoreVersion) : current;
    if (!verdict.ok) {
      skippedIncompatible.push({ name, to: latest, reason: verdict.reason });
      continue;
    }
    pluginCandidates.push({ name, from, to: latest });
  }

  const summary = {
    time: new Date().toISOString(), trigger, currentVersion, feedVersion, corePlan, effectiveCoreVersion,
    coreBlockedBy, inspectPreset, checkedModules: presetProof?.modules, pluginCandidates, skippedIncompatible, failedPlugins: [], appliedPlugins: [], coreAdaptations: [],
    appliedCore: null, restarted: false, dryRun: DRY_RUN, noRestart: NO_RESTART, warnings,
  };
  log('PLAN ' + JSON.stringify({ currentVersion, feedVersion, corePlan, coreBlockedBy, pluginCandidates, skippedIncompatible }));
  if (DRY_RUN) {
    if (corePlan) {
      const existing = readJsonSafe(COMPAT_FILE);
      summary.coreAdaptations = grantsFor(pkg, corePlan).filter(key =>
        !existing?.[key]?.includes?.(corePlan) && !pluginCandidates.some(c => key.startsWith(c.name + '@')));
    }
    console.log('DRY_RUN_RESULT ' + JSON.stringify(summary, null, 2));
    return;
  }

  // A manual --no-restart install may predate this host. Clear its pending card only
  // after the new client has polled and all recorded pins still match.
  const prior = state.lastRun;
  const pending = prior?.noRestart && Array.isArray(prior.appliedPlugins) ? prior.appliedPlugins : [];
  if (trigger === 'startup' && pending.length && !prior.restarted) {
    for (let i = 0; i < 10; i++) {
      const ready = readJsonSafe(READY_FILE);
      if (ready?.pid === process.ppid && ready.at > Date.parse(prior.time) && pidAlive(ready.pid)) {
        const pinsOK = pending.every(c => deps[c.name] === c.to && localManifest(c.name)?.version === c.to);
        if (pinsOK) summary.reloadedPlugins = pending;
        else warnings.push('待生效插件的版本已变更，请核对安装记录');
        break;
      }
      await sleep(500);
    }
    if (!summary.reloadedPlugins && !warnings.length) warnings.push('未收到本次重启的客户端回执');
  }
  state.lastRun = summary;
  let installCoreNow = !!corePlan && !NO_RESTART;
  if (pluginCandidates.length || installCoreNow) {
    await withWriter(PACKAGE_FILE, async () => {
      // The official manager may have committed changes while we fetched metadata or waited.
      if (JSON.stringify(readJsonSafe(PACKAGE_FILE)) !== JSON.stringify(pkg) ||
          getDshVersion() !== currentVersion) throw new Error('插件或核心版本已变更，本次更新推迟');
      summary.backup = backupProfile();
      log(`profile backup: ${summary.backup}`);
      if (pluginCandidates.length) {
        setActiveStatus('plugins', '正在更新 DSH 插件，请暂时不要发消息',
          `逐个安装 ${pluginCandidates.length} 个插件（${pkgLabel(pluginCandidates)}）。${NO_RESTART ? '本次不会重启。' : '完成后将自动重启。'}`);
      }
      for (const c of pluginCandidates) {
        const key = `${c.name}@${c.to}`;
        if (await installPlugin(c.name, c.to)) {
          summary.appliedPlugins.push(c);
          delete state.pluginFailures[key];
          log(`plugin updated ${c.name}: ${c.from} -> ${c.to}`);
        } else {
          state.pluginFailures[key] = Date.now();
          summary.failedPlugins.push(c);
        }
        saveState(state);
      }
      if (summary.failedPlugins.length) warnings.push(`${summary.failedPlugins.length} 个插件失败，24 小时后可重试`);
      const saved = readJsonSafe(PACKAGE_FILE);
      const inconsistent = pluginCandidates.filter(c => {
        const pin = saved?.dependencies?.[c.name];
        const actual = localManifest(c.name);
        return ![c.from, c.to].includes(pin) || actual?.name !== c.name || actual.version !== pin ||
          (pin === c.to && !checkEngine(actual, currentVersion).ok);
      });
      if (inconsistent.length) {
        throw new Error('安装版本与配置不一致，已暂停重启。请核对备份：' + pkgLabel(inconsistent));
      }
      if (installCoreNow) {
        // Recheck after pnpm. A projected update may have failed or resolved a different tree.
        summary.coreBlockedBy = coreRisks(saved, currentVersion, corePlan);
        if (presetProof) {
          const { presetFingerprint } = await import('./preset-check.mjs');
          if (saved.dependencies[presetName] === deps[presetName] && presetFingerprint(PROFILE_DIR) === presetProof.stamp) {
            summary.coreBlockedBy = summary.coreBlockedBy.filter(item =>
              item.name !== presetName || item.version !== presetVersion || !item.reason.startsWith('engines.dsh '));
          }
        }
        if (summary.coreBlockedBy.length) {
          warnings.push('安装后兼容检查未通过，暂缓核心升级：' + riskLabel(summary.coreBlockedBy));
          installCoreNow = false;
          summary.corePlan = null;
        } else {
          summary.coreAdaptations = await grantCompatibility(saved, corePlan);
          log('exact grants for ' + corePlan + ': ' + summary.coreAdaptations.join(', '));
        }
      }
      if (NO_RESTART || (!installCoreNow && !summary.appliedPlugins.length)) return;
      if (installCoreNow) state.coreFailures[corePlan] = Date.now();
      saveState(state);
      setActiveStatus('restart', 'DSH 将在 10 秒后自动重启，请暂停输入',
        installCoreNow ? `即将安装核心 ${corePlan}，请保存草稿，暂时不要发送消息。` : '插件已更新，请保存草稿，暂时不要发送消息。');
      if (currentStatus?.phase !== 'restart') throw new Error('重启提醒写入失败，已暂停重启');
      await sleep(10000);
      if (getDshVersion() !== currentVersion) throw new Error('核心版本已变更，暂停重启');
      writeJson(RESTART_FILE, { at: Date.now(), runId: RUN_ID });
      await stopDsh();
    });
  }

  if (!NO_RESTART && (installCoreNow || summary.appliedPlugins.length)) {
    let manualLaunch = !installCoreNow;
    if (installCoreNow) {
      let ok = false;
      try { ok = await installCore(installerPath, corePlan); }
      catch (e) {
        // A late --force-run is possible even when the version check fails.
        manualLaunch = e.syscall?.startsWith('spawn ') === true;
        log(`core install failed: ${e.message}`);
      }
      if (ok) {
        summary.appliedCore = { from: currentVersion, to: corePlan };
        delete state.coreFailures[corePlan];
      } else {
        state.coreFailures[corePlan] = Date.now();
        warnings.push('核心安装未通过版本核对，详见日志');
      }
    }
    if (manualLaunch && !desktopPids().length) startDsh();
    saveState(state);
    summary.restarted = await waitForDesktop();
    if (!summary.restarted) warnings.push('未确认桌面启动，请检查日志和备份');
  }

  summary.finishedAt = new Date().toISOString();
  saveState(state);
  const detail = [];
  if (summary.reloadedPlugins) detail.push('桌面已重启，已核对上次安装的 ' + summary.reloadedPlugins.length + ' 个插件版本');
  if (summary.appliedCore) detail.push(`核心已更新到 ${corePlan}，新增 ${summary.coreAdaptations.length} 条精确版本豁免`);
  else if (NO_RESTART && installerPath) detail.push('核心安装包已校验，尚未安装');
  if (summary.appliedPlugins.length) detail.push(`已更新 ${summary.appliedPlugins.length} 个插件（${pkgLabel(summary.appliedPlugins)}）`);
  if (NO_RESTART && summary.appliedPlugins.length) detail.push('重启后生效');
  if (summary.restarted) detail.push('桌面已重新连接');
  if (warnings.length || detail.length) {
    setDoneStatus(summary.coreBlockedBy.length ? 'DSH 已暂缓核心升级' : warnings.length ? 'DSH 更新遇到问题' : NO_RESTART ? 'DSH 更新已准备好' : 'DSH 更新已完成',
      [...detail, ...warnings].join('。'), !!warnings.length);
  } else if (readJsonSafe(STATUS_FILE)?.state === 'active') writeStatus({ state: 'idle' });
  log('SUMMARY ' + JSON.stringify(summary));
}

function riskLabel(list) {
  return list.map(item => `${item.name}（${item.reason}）`).join('、');
}

function pkgLabel(list) {
  const names = list.slice(0, 3).map(c => c.name);
  return names.join('、') + (list.length > names.length ? ` 等 ${list.length} 个` : '');
}

main().catch(e => {
  log(`FATAL ${e.stack || e.message || e}`);
  process.exitCode = 1;
});
