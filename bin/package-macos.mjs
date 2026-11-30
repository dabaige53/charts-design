#!/usr/bin/env bun
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { nativeRelease } from './install-native.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const output = resolve(process.argv[2] ?? 'release');
const release = nativeRelease(root, 'darwin', 'arm64');
const binary = join(release.destination, release.executable);
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));

if (process.platform !== 'darwin' || process.arch !== 'arm64') {
  throw new Error('请在 Apple Silicon macOS 上打包。');
}
const architectures = execFileSync('lipo', ['-archs', binary], { encoding: 'utf8' }).trim();
const reported = execFileSync(binary, ['--version'], { encoding: 'utf8', timeout: 10_000 }).trim();
if (architectures !== 'arm64' || pkg.version !== release.version || reported !== `charts-design-core ${release.version}`) {
  throw new Error('原生程序的架构或版本与发布声明不一致。');
}

const stage = mkdtempSync('/private/tmp/charts-macos-');
try {
  const name = `charts-design-v${release.version}-macos-arm64`;
  const bundle = join(stage, name);
  mkdirSync(bundle);
  for (const relative of ['package.json', ...pkg.files]) {
    const destination = join(bundle, relative);
    mkdirSync(dirname(destination), { recursive: true });
    cpSync(join(root, relative), destination, { recursive: true });
  }
  const bundledBinary = join(bundle, release.executable);
  copyFileSync(binary, bundledBinary);
  chmodSync(bundledBinary, 0o755);
  writeFileSync(join(bundle, 'INSTALL.txt'), `Charts Design ${release.version} · Apple Silicon macOS\n\n解压后，在终端进入此目录并运行 ./charts-design-core --version。\n\n使用 MCP 时，将客户端的 command 设为此目录内 charts-design-core 的绝对路径，将 args 设为 ["mcp"]。配置项目时使用项目资产的绝对路径作为 projectRoot。\n\n预览界面和 Skills 随包提供，请保留解压后的目录结构。\n`);

  const archive = `${name}.zip`;
  execFileSync('ditto', ['-c', '-k', '--keepParent', bundle, join(stage, archive)]);
  mkdirSync(output, { recursive: true });
  copyFileSync(binary, join(output, release.asset));
  copyFileSync(join(stage, archive), join(output, archive));
  const checksums = [release.asset, archive].map(file => {
    const hash = createHash('sha256').update(readFileSync(join(output, file))).digest('hex');
    return `${hash}  ${file}`;
  });
  writeFileSync(join(output, 'SHA256SUMS'), `${checksums.join('\n')}\n`);
  console.log(output);
} finally {
  rmSync(stage, { recursive: true, force: true });
}
