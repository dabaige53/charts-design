#!/usr/bin/env bun
import { execFileSync } from 'node:child_process';
import { constants, copyFileSync, mkdirSync, chmodSync, mkdtempSync, renameSync, rmSync } from 'node:fs';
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
mkdirSync(destination, { recursive: true });
const staging = mkdtempSync(path.join(destination, '.build-'));
try {
  const candidate = path.join(staging, name);
  copyFileSync(artifact.executable, candidate, constants.COPYFILE_FICLONE);
  chmodSync(candidate, 0o755);
  const reported = execFileSync(candidate, ['--version'], { encoding: 'utf8', timeout: 10_000 }).trim();
  if (reported !== `charts-design-core ${nativeVersion(root)}`) throw Error('原生构建版本不匹配，原安装保持不变。');
  renameSync(candidate, path.join(destination, name));
} finally { rmSync(staging, { recursive: true, force: true }); }
console.log(`Rust Runtime ${dev ? 'dev' : 'release'} 已准备：${path.join(destination, name)}\nCargo 缓存：${path.resolve(native, target)}`);
