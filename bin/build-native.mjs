#!/usr/bin/env bun
import { execFileSync } from 'node:child_process';
import { constants, copyFileSync, mkdirSync, chmodSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { nativeVersion } from './install-native.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const native = path.join(root, 'runtime-core');
const args = process.argv.slice(2);
if (args.length && (args.length !== 1 || args[0] !== '--dev')) throw Error('Usage: build-native.mjs [--dev]');
const dev = args[0] === '--dev';
const target = process.env.CARGO_TARGET_DIR || path.join(native, 'target');
const messages = execFileSync('cargo', ['build', '--profile', dev ? 'dev' : 'release', '--bin', 'charts-design-core',
  '--locked', '--target-dir', target, '--message-format=json-render-diagnostics'],
  { cwd: native, env: {...process.env, CARGO_BUILD_JOBS: process.env.CARGO_BUILD_JOBS || '2',
    ...(process.platform === 'darwin' ? {DEVELOPER_DIR: '/Library/Developer/CommandLineTools'} : {}),
    ...(!dev && process.platform !== 'win32' ? {CXXFLAGS: process.env.CXXFLAGS || '-g0'} : {})},
    encoding: 'utf8', maxBuffer: 8 * 1024 * 1024, stdio: ['inherit', 'pipe', 'inherit'] });
const artifact = messages.trim().split('\n').map(line => JSON.parse(line)).findLast(message =>
  message.reason === 'compiler-artifact' && message.target?.name === 'charts-design-core' && message.executable);
if (!artifact) throw Error('Cargo 未返回可执行程序；原安装保持不变。');
const name = 'charts-design-core' + (process.platform === 'win32' ? '.exe' : '');
const destination = path.join(root, 'runtime-core/native', `${process.platform}-${process.arch}`);
const installed = path.join(destination, name);
const receipt = path.join(destination, '.dev-build');
const expected = `charts-design-core ${nativeVersion(root)}`;

function fileIdentity(file) {
  const stat = statSync(file, { bigint: true, throwIfNoEntry: false });
  return stat?.isFile() ? [stat.dev, stat.ino, stat.size, stat.mode, stat.mtimeNs].join(':') : '';
}

// Cargo can recreate its top-level executable from a fresh artifact with a new inode.
const built = dev && statSync(artifact.executable, { bigint: true });
const source = built ? [expected, artifact.executable, built.size, built.mtimeNs].join('\n') : '';
if (dev && artifact.fresh) {
  try {
    const identity = fileIdentity(installed);
    if (identity && readFileSync(receipt, 'utf8') === `${source}\n${identity}`) {
      console.log(`复用已验证的 Rust Runtime dev：${installed}\nCargo 缓存：${path.resolve(native, target)}`);
      process.exit(0);
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

mkdirSync(destination, { recursive: true });
const staging = mkdtempSync(path.join(destination, '.build-'));
try {
  const candidate = path.join(staging, name);
  copyFileSync(artifact.executable, candidate, constants.COPYFILE_FICLONE);
  chmodSync(candidate, 0o755);
  const reported = execFileSync(candidate, ['--version'], { encoding: 'utf8', timeout: 10_000 }).trim();
  if (reported !== expected) throw Error('原生构建版本不匹配，原安装保持不变。');
  const record = path.join(staging, 'receipt');
  if (dev) writeFileSync(record, `${source}\n${fileIdentity(candidate)}`);
  renameSync(candidate, installed);
  if (dev) renameSync(record, receipt);
} finally { rmSync(staging, { recursive: true, force: true }); }
console.log(`Rust Runtime ${dev ? 'dev' : 'release'} 已准备：${installed}\nCargo 缓存：${path.resolve(native, target)}`);
