// Read the verified installer as data. Never import or execute candidate code.
import nodeFs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { pipeline } from 'node:stream/promises';
import { createHash } from 'node:crypto';

const fs = process.versions.electron ? createRequire(import.meta.url)('original-fs') : nodeFs;

function readAt(file, offset, size) {
  const data = Buffer.alloc(size);
  if (fs.readSync(file, data, 0, size, offset) !== size) throw new Error('安装包内容不完整');
  return data;
}

// Electron-builder currently embeds a 7z payload in its Windows NSIS installer.
async function extractAsar(installer, dir) {
  const payload = path.join(dir, 'payload.7z');
  const archive = path.join(dir, 'app.asar');
  const fd = fs.openSync(installer, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    const head = readAt(fd, 0, Math.min(size, 8 * 1024 * 1024));
    const start = head.indexOf(Buffer.from('377abcaf271c', 'hex'));
    if (start < 0) throw new Error('无法识别安装包布局');
    const length = 32 + Number(head.readBigUInt64LE(start + 12) + head.readBigUInt64LE(start + 20));
    if (length <= 32 || start + length > size) throw new Error('安装包边界异常');
    await pipeline(fs.createReadStream(installer, { fd, autoClose: false, start, end: start + length - 1 }),
      fs.createWriteStream(payload, { flags: 'wx' }));
  } finally { fs.closeSync(fd); }
  // -O writes only the requested entry, without trusting any archive paths.
  const out = fs.openSync(archive, 'wx');
  try {
    await new Promise((resolve, reject) => {
      const tarExe = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
      const child = spawn(tarExe, ['-xOf', payload, 'resources/app.asar'],
        { windowsHide: true, stdio: ['ignore', out, 'ignore'], timeout: 120000 });
      child.once('error', reject);
      child.once('close', code => code === 0 ? resolve() : reject(new Error('无法读取候选核心文件')));
    });
  } finally { fs.closeSync(out); }
  return archive;
}

function snapshot(file, expected, names) {
  const fd = fs.openSync(file, 'r');
  try {
    const header = readAt(fd, 0, 16);
    const size = header.readUInt32LE(12);
    if (!size || size > 64 * 1024 * 1024) throw new Error('ASAR 清单长度异常');
    const root = JSON.parse(readAt(fd, 16, size).toString('utf8'));
    const data = key => {
      const rel = 'dsh/node_modules/@deepseek-ai/' + key;
      const entry = rel.split('/').reduce((n, k) => n?.files?.[k], root);
      if (!entry?.size || entry.unpacked || entry.size > 32 * 1024 * 1024) throw new Error('缺少内置模块 ' + key);
      return readAt(fd, 8 + header.readUInt32LE(4) + Number(entry.offset), entry.size);
    };
    const hash = key => createHash('sha256').update(data(key)).digest('hex');
    const result = { standard: hash('dsh-web-app/presets/standard.patch.yml') };
    for (const spec of names) {
      const [name, subpath] = spec.split('/');
      const pkg = JSON.parse(data(name + '/package.json').toString('utf8'));
      const entry = pkg.exports?.[subpath ? './' + subpath : '.'];
      if (pkg.version !== expected || !entry?.default) throw new Error('模块版本或导出异常 ' + spec);
      const key = name + '/' + entry.default.replace(/^\.\//, '');
      result[spec] = [key, hash(key)].join('|');
    }
    return result;
  } finally { fs.closeSync(fd); }
}

export function presetFingerprint(profile) {
  const hash = createHash('sha256');
  for (const f of ['package.json', 'cordis.patch.yml', 'index.js', 'compaction.js', 'prompt-text.js', 'tool-descriptions.js']) {
    const content = fs.readFileSync(path.join(profile, 'vendor/dsh-claude-preset', f));
    if (!content.equals(fs.readFileSync(path.join(profile, 'node_modules/dsh-claude-preset', f))))
      throw new Error('本地预设与已安装版本不同');
    hash.update(content);
  }
  return hash.digest('hex');
}

export async function verifyPreset({ installer, profile, installedAsar, current, target }) {
  const stamp = presetFingerprint(profile);
  const patch = fs.readFileSync(path.join(profile, 'vendor/dsh-claude-preset/cordis.patch.yml'), 'utf8');
  const names = new Set(['dsh-agent-preset-registry', 'dsh-compaction-basic', 'dsh-system-prompt', 'dsh-session']);
  for (const [, name] of patch.matchAll(/^\s*name:\s*['"]?@deepseek-ai\/([\w-]+(?:\/[\w-]+)?)/gm)) names.add(name);
  if (!names.has('dsh-agent-preset') || !names.has('dsh-tool-fs')) throw new Error('无法识别预设工具清单');
  const before = snapshot(installedAsar, current, names);
  const dir = fs.mkdtempSync(path.join(path.dirname(installer), 'inspect-'));
  try {
    const after = snapshot(await extractAsar(installer, dir), target, names);
    const changed = Object.keys(before).filter(k => before[k] !== after[k]);
    if (changed.length) throw new Error('预设依赖发生变化：' + changed.slice(0, 3).join('、'));
    return { stamp, modules: names.size };
  } finally {
    for (const f of ['app.asar', 'payload.7z']) fs.rmSync(path.join(dir, f), { force: true });
    fs.rmdirSync(dir);
  }
}
