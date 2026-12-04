import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { parseArgs } from 'node:util';

const { values, positionals } = parseArgs({
  options: { base: { type: 'string', default: 'HEAD' }, related: { type: 'boolean' } },
  allowPositionals: true,
});
const root = process.cwd();
const [input] = positionals;
const testFile = input && path.relative(root, path.resolve(input));
const bunTest = /\.test\.[cm]?[jt]sx?$/;
const rustTest = /^runtime-core\/tests\/([\w-]+)\.rs$/;
if (positionals.length > 1 || (testFile !== undefined &&
    (!(bunTest.test(testFile) || rustTest.test(testFile)) || !statSync(testFile, { throwIfNoEntry: false })?.isFile()))) {
  throw new Error('用法：bun run test [--base <commit>] [Bun 测试文件或 runtime-core/tests/<目标>.rs]');
}

function gitPaths(args) {
  return execFileSync('git', args, { encoding: 'utf8' }).split('\0').filter(Boolean);
}

const run = (command, args, cwd = root) => execFileSync(command, args, { cwd, stdio: 'inherit' });
function runTest(file) {
  const target = rustTest.exec(file);
  console.log(`运行测试文件：${file}`);
  if (target) {
    run('cargo', ['test', '--locked', '--test', target[1]], path.join(root, 'runtime-core'));
  } else {
    const cwd = file.startsWith('runtime-ui/') ? path.join(root, 'runtime-ui') : root;
    run(process.execPath, ['test', path.resolve(file)], cwd);
  }
}

if (testFile) {
  runTest(testFile);
  process.exit(0);
}

const files = new Set([
  ...gitPaths(['diff', '--name-only', '--no-renames', '-z', '--end-of-options', values.base, '--']),
  ...gitPaths(['ls-files', '--others', '--exclude-standard', '-z']),
]);
const textOf = file => readFileSync(file, 'utf8');
const uiRequire = createRequire(path.join(root, 'runtime-ui/package.json'));
const parseFile = {
  '.json': file => JSON.parse(textOf(file)),
  '.yml': file => Bun.YAML.parse(textOf(file)),
  '.yaml': file => Bun.YAML.parse(textOf(file)),
  '.toml': file => Bun.TOML.parse(textOf(file)),
  '.css': file => uiRequire('postcss').parse(textOf(file), { from: file }),
};

let docs = false;
let skills = false;
let rust = false;
let parsed = 0;
const skipped = [];
for (const file of files) {
  if (!existsSync(file)) {
    docs = true; // Moving or deleting a target can break links in unchanged Markdown.
    continue;
  }
  if (/^(README\.md|AGENTS\.md)$|^(docs|skills)\/.*\.md$/.test(file)) {
    docs = true;
    if (file.startsWith('skills/')) skills = true;
    continue;
  }
  if (file.startsWith('runtime-core/') && file.endsWith('.rs')) {
    rust = true;
    continue;
  }
  const extension = path.extname(file);
  try {
    if (/^\.[cm]?[jt]sx?$/.test(extension)) {
      const loader = extension.slice(1).replace(/^[cm]/, '');
      new Bun.Transpiler({ loader }).transformSync(textOf(file));
    } else if (parseFile[extension]) {
      parseFile[extension](file);
    } else {
      skipped.push(file);
      continue;
    }
    parsed++;
  } catch (cause) {
    throw new Error(`解析失败：${file}`, { cause });
  }
}

if (parsed) console.log(`语法检查通过：${parsed} 个文件`);
if (docs) run(process.execPath, ['run', 'check:docs']);
if (skills) run(process.execPath, ['run', 'check:skills']);
if ((parsed || rust) && existsSync(path.join(root, 'bin/check-repo-invariants.mjs'))) {
  run(process.execPath, ['bin/check-repo-invariants.mjs']);
}
if (rust) run('cargo', ['fmt', '--check'], path.join(root, 'runtime-core'));
if (skipped.length) console.log('需按改动另选检查：', skipped.join('、'));
if (!files.size) console.log(`工作区相对 ${values.base} 没有改动。`);
const selected = new Set();
if (values.related) {
  for (const file of files) {
    if (!existsSync(file)) continue;
    if (bunTest.test(file) || rustTest.test(file)) {
      selected.add(file);
    } else if (/\.[cm]?[jt]sx?$/.test(file)) {
      const stem = file.slice(0, -path.extname(file).length);
      for (const ext of ['ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'mts', 'cts']) {
        const sibling = `${stem}.test.${ext}`;
        if (existsSync(sibling)) selected.add(sibling);
      }
    }
  }
}
for (const file of selected) runTest(file);
if (values.related && files.size && !selected.size) {
  console.log('未匹配到测试文件，本次仅做静态检查。若改动影响行为，请指定相关用例。');
} else if (values.related && [...files].some(file => file.endsWith('.rs') && !rustTest.test(file))) {
  console.log('Rust 源码或共享测试模块有改动，请另选覆盖该行为的 Cargo 用例。');
}
console.log(`本地检查耗时 ${(performance.now() / 1000).toFixed(2)} 秒。`);
