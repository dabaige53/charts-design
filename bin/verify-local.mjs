import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { parseArgs } from 'node:util';

const { values, positionals } = parseArgs({
  options: { base: { type: 'string', default: 'HEAD' } },
  allowPositionals: true,
});
const root = process.cwd();
const [testFile] = positionals;
if (positionals.length > 1 || (testFile !== undefined &&
    (!/\.test\.[cm]?[jt]sx?$/.test(testFile) || !statSync(testFile, { throwIfNoEntry: false })?.isFile()))) {
  throw new Error('用法：bun run verify:local [--base <commit>] [已有的单个 .test 文件]');
}

function gitPaths(args) {
  return execFileSync('git', args, { encoding: 'utf8' }).split('\0').filter(Boolean);
}

const files = new Set([
  ...gitPaths(['diff', '--name-only', '--no-renames', '-z', '--end-of-options', values.base, '--']),
  ...gitPaths(['ls-files', '--others', '--exclude-standard', '-z']),
]);
const run = (command, args, cwd = root) => execFileSync(command, args, { cwd, stdio: 'inherit' });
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
if (rust) run('cargo', ['fmt', '--check'], path.join(root, 'runtime-core'));
if (skipped.length) console.log('需按改动另选检查：', skipped.join('、'));
if (!files.size) console.log(`工作区相对 ${values.base} 没有改动。`);
if (testFile) {
  const file = path.resolve(testFile);
  const ui = path.join(root, 'runtime-ui');
  const cwd = file.startsWith(ui + path.sep) ? ui : root;
  run(process.execPath, ['test', file], cwd);
}
console.log(`本地检查耗时 ${(performance.now() / 1000).toFixed(2)} 秒。`);
