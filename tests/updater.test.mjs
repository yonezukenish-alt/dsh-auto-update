import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { profilePaths } from '../profile-paths.mjs';

const worker = fileURLToPath(new URL('../update-dsh.mjs', import.meta.url));
const user = path.resolve('Example User');
const paths = (env = {}, argv = []) => profilePaths(env, argv, user);

test('default desktop and named profiles retain existing state paths', () => {
  const { stateBase, stateDir, isolated } = paths();
  assert.equal(stateDir, stateBase);
  assert.equal(isolated, false);
  const named = paths({ DSH_PROFILE: 'office' });
  assert.equal(named.stateDir, path.join(stateBase, 'profiles', 'office'));
  assert.equal(named.isolated, false);
});

test('desktop host argv overrides stale environment and agrees with worker', () => {
  const profile = path.join(user, '.dsh', 'profiles', 'work');
  const host = paths({ DSH_PROFILE_DIR: paths().profileDir },
    ['node', '--expose-internals', '/app/dsh-desktop-host/lib/index.js', 'runtime', profile]);
  assert.deepEqual(host, paths({ DSH_PROFILE_DIR: profile }));
});

test('same-name external profiles and custom homes cannot reuse desktop state', () => {
  const locations = [paths()];
  for (const name of ['内部测试', 'second home']) {
    const home = path.join(user, name);
    locations.push(paths({ DSH_HOME: home }), paths({ DSH_PROFILE_DIR: path.join(home, 'desktop') }));
  }
  assert.equal(new Set(locations.map(p => p.stateDir)).size, locations.length);
  assert.ok(locations.slice(1).every(p => p.isolated));
});

// Exercise the real CLI against a miniature desktop layout, with no registry or installer access.
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh updater 测试-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const resources = path.join(root, 'resources');
  const profile = path.join(root, 'profiles', 'desktop');
  const exe = path.join(root, 'DeepSeek Harness.exe');
  const local = path.join(root, 'Local');
  fs.mkdirSync(resources);
  fs.mkdirSync(profile, { recursive: true });
  fs.writeFileSync(exe, '');
  fs.writeFileSync(path.join(resources, 'app-update.yml'), 'provider: generic\nurl: https://feed.invalid/\n');
  const pkg = JSON.stringify({ version: '0.4.0' });
  const tree = JSON.stringify({ files: { dsh: { files: { 'package.json': { offset: '0', size: pkg.length } } } } });
  const header = Buffer.alloc(16);
  header.writeUInt32LE(tree.length + 8, 4);
  header.writeUInt32LE(tree.length, 12);
  fs.writeFileSync(path.join(resources, 'app.asar'), Buffer.concat([header, Buffer.from(tree + pkg)]));
  const manifest = { dependencies: { example: '1.0.0', local: 'link:local', ranged: '^1.0.0' },
    dsh: { profile: { bundles: ['example'] } } };
  fs.writeFileSync(path.join(profile, 'package.json'), JSON.stringify(manifest));
  const plugin = path.join(profile, 'node_modules', 'example');
  fs.mkdirSync(plugin, { recursive: true });
  fs.writeFileSync(path.join(plugin, 'package.json'), JSON.stringify({ name: 'example', version: '1.0.0' }));
  const mock = path.join(root, 'offline.mjs');
  fs.writeFileSync(mock, `globalThis.fetch = async url => {
    if (url === 'https://feed.invalid/latest.yml') return new Response([
      'version: 0.4.1', 'files:', '  - url: installer.exe', '    size: 10',
      '    sha512: ' + 'A'.repeat(86) + '=='
    ].join('\\n'));
    if (url !== 'https://registry.invalid/example') throw Error('unexpected query ' + url);
    return Response.json({ 'dist-tags': { latest: '1.1.0' }, versions: {
      '1.1.0': { name: 'example', version: '1.1.0', engines: { dsh: '0.4.0' } }
    } });
  };`);
  return (...args) => {
    const result = spawnSync(process.execPath, ['--import', pathToFileURL(mock).href, worker, ...args], {
      encoding: 'utf8', timeout: 10000, windowsHide: true,
      env: { ...process.env, LOCALAPPDATA: local, DSH_HOME: root, DSH_PROFILE_DIR: profile,
        DSH_DESKTOP_NODE_EXECUTABLE: exe, DSH_AUTO_UPDATE_REGISTRY: 'https://registry.invalid' },
    });
    assert.equal(fs.existsSync(local), false, 'preview and isolated startup must not write state');
    assert.equal(result.status, 0, result.stderr + result.stdout);
    return result.stdout;
  };
}

test('unknown options cannot silently launch a live update', () => {
  const result = spawnSync(process.execPath, [worker, '--dry-rnu', '--dry-run'], {
    encoding: 'utf8', timeout: 5000, windowsHide: true,
  });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /Usage/);
});

const windows = { skip: process.platform !== 'win32' };
test('dry-run uses the correct core for --no-restart and skips ranges and links', windows, t => {
  const run = fixture(t);
  const plan = (...args) => JSON.parse(run('--dry-run', ...args).split('DRY_RUN_RESULT ')[1]);
  const normal = plan();
  assert.equal(normal.effectiveCoreVersion, '0.4.1');
  assert.equal(normal.skippedIncompatible[0].name, 'example');
  const preview = plan('--no-restart');
  assert.deepEqual(preview.warnings, []);
  assert.equal(preview.effectiveCoreVersion, '0.4.0');
  assert.deepEqual(preview.pluginCandidates, [{ name: 'example', from: '1.0.0', to: '1.1.0' }]);
  assert.deepEqual(preview.coreAdaptations, []);
});

test('isolated startup exits before creating logs, locks or banners', windows, t => {
  assert.match(fixture(t)('--trigger=startup', '--no-restart'), /skipped: isolated profile/);
});
