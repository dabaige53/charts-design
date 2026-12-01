import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const native = path.join(root, 'runtime-core');
const env = { ...process.env };
// Match native:dev so switching between building and testing reuses DuckDB on macOS.
if (process.platform === 'darwin') env.DEVELOPER_DIR = '/Library/Developer/CommandLineTools';

const build = spawnSync('cargo', ['test', '--locked', '--no-run', '--message-format=json-render-diagnostics'], {
  cwd: native, env, stdio: ['inherit', 'pipe', 'inherit'], encoding: 'utf8', maxBuffer: 16 * 1024 * 1024,
});
if (build.error) throw build.error;
if (build.status !== 0) process.exit(build.status ?? 1);
const artifacts = build.stdout.trim().split('\n').map(line => JSON.parse(line))
  .filter(message => message.reason === 'compiler-artifact');
const binary = artifacts.find(message => message.target.name === 'charts-design-core' &&
  message.target.kind.includes('bin') && !message.profile.test && message.executable);
if (!binary) throw Error('Cargo 未返回本次构建的 charts-design-core。');
env.CHARTS_CORE_BIN = env.CHARTS_CORE_BIN ? path.resolve(root, env.CHARTS_CORE_BIN) : binary.executable;

async function run(label, command, cwd) {
  const result = Bun.spawn(command, { cwd, env, stdin: 'inherit', stdout: 'inherit', stderr: 'inherit' });
  const status = await result.exited;
  console.log(`${label} 退出码 ${status}`);
  return status;
}

// PostgreSQL cases serialize changes to their process environment. Run that target
// alongside the other integration binaries and discover their names from Cargo.
const integration = artifacts.filter(message => message.profile.test && message.target.kind.includes('test'))
  .map(message => message.target.name);
const groups = [integration.filter(name => name === 'runtime_cloud'), integration.filter(name => name !== 'runtime_cloud')];
const results = await Promise.allSettled([
  run('Rust 单元', ['cargo', 'test', '--locked', '--no-fail-fast', '--lib', '--bins'], native),
  ...groups.filter(names => names.length).map(names => run(names.join(', '),
    ['cargo', 'test', '--locked', '--no-fail-fast', ...names.flatMap(name => ['--test', name])], native)),
  run('Rust 文档', ['cargo', 'test', '--locked', '--doc'], native),
  run('Bun', [process.execPath, 'run', 'test:js'], root),
  run('UI', [process.execPath, 'run', 'test:components', ...process.argv.slice(2)], root),
]);
for (const result of results) {
  if (result.status === 'rejected') console.error(result.reason);
}
if (results.some(result => result.status === 'rejected' || result.value !== 0)) process.exitCode = 1;
