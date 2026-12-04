import assert from 'node:assert/strict';
import { afterEach, test } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  checkDesignTokenSync,
  checkNoShadowDocsOrCatalogs,
  checkProductionUiBoundary,
  checkRustFormat,
  checkRustUnitTestPlacement,
  checkUiHygiene,
  checkUiTestHygiene,
  checkVersionAndManifestSync,
  checkWuTestTags,
} from '../../bin/check-repo-invariants.mjs';

const temporaryDirectories = [];
afterEach(() => {
  for (const dir of temporaryDirectories.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempRepo() {
  const root = mkdtempSync(path.join(tmpdir(), 'charts-invariants-'));
  temporaryDirectories.push(root);
  return root;
}

function write(root, relative, content) {
  const full = path.join(root, relative);
  mkdirSync(path.dirname(full), { recursive: true });
  writeFileSync(full, content);
}

// @wu-test type=boundary | scope=checkProductionUiBoundary | protects=生产 UI 入口间接导入 design.tsx 或 fixtures 导致示例数据进入正式包
test('rejects production UI imports reaching design adapter or fixtures', () => {
  const root = tempRepo();
  write(root, 'runtime-ui/src/main.tsx', 'import { x } from "./helper";\nexport const ok = x;\n');
  write(root, 'runtime-ui/src/helper.ts', 'import d from "./design";\nexport const x = d;\n');
  write(root, 'runtime-ui/src/design.tsx', 'export default 1;\n');
  const failures = checkProductionUiBoundary(root);
  assert.equal(failures.length, 1);
  assert.match(failures[0], /design\.tsx/);
});

// @wu-test type=boundary | scope=checkUiHygiene | protects=主应用 UI 源码引入 eval 或 pictograph emoji 替代 Lucide 图标
test('rejects eval and pictograph emoji in production UI source while ignoring tests', () => {
  const root = tempRepo();
  write(root, 'runtime-ui/src/bad.tsx', 'export const f = () => eval("1");\nexport const icon = "🚀";\n');
  write(root, 'runtime-ui/src/bad.test.tsx', 'export const icon = "🚀";\n');
  const failures = checkUiHygiene(root);
  assert.equal(failures.length, 2);
  assert.ok(failures.some(msg => msg.includes('dynamic evaluation')));
  assert.ok(failures.some(msg => msg.includes('pictograph emoji')));
});

// @wu-test type=behavior | scope=checkDesignTokenSync | protects=styles.css 与 design.json 或 DESIGN.md 主色令牌漂移
test('detects color token drift between styles.css and design.json', () => {
  const root = tempRepo();
  write(root, 'runtime-ui/src/styles.css', ':root { --primary: #000000; --ring: #2c6485; }\n@theme inline { --color-brand: #051c2c; }\n');
  write(root, 'docs/.impeccable/design.json', JSON.stringify({
    extensions: {
      colorMeta: {
        primary: { canonical: '#123b5d' },
        focus: { canonical: '#2c6485' },
        'brand-ink': { canonical: '#051c2c' },
      },
    },
  }));
  const failures = checkDesignTokenSync(root);
  assert.equal(failures.length, 1);
  assert.match(failures[0], /--primary/);
});

// @wu-test type=boundary | scope=checkRustUnitTestPlacement | protects=Rust 单元测试正文写进 runtime-core/src 而非 tests/unit
test('rejects inline #[test] blocks inside runtime-core/src', () => {
  const root = tempRepo();
  write(root, 'runtime-core/src/runtime/sample.rs', '#[test]\nfn inline_test() {}\n');
  const failures = checkRustUnitTestPlacement(root);
  assert.equal(failures.length, 1);
  assert.match(failures[0], /runtime-core\/tests\/unit/);
});

// @wu-test type=boundary | scope=checkVersionAndManifestSync | protects=包清单、版本号或 Codex 环境配置引用已删除的脚本路径
test('detects missing package.json#files paths, divergent versions, and dead codex scripts', () => {
  const root = tempRepo();
  write(root, 'package.json', JSON.stringify({
    version: '1.2.53',
    files: ['README.md', 'docs/missing.md', 'runtime-ui/dist/app.js'],
    scripts: { check: 'bun bin/missing.mjs' },
  }));
  write(root, 'README.md', '# ok\n');
  write(root, 'runtime-core/Cargo.toml', '[package]\nname = "charts-design-core"\nversion = "1.2.52"\n');
  write(root, '.codex/environments/environment.toml', 'command = "bun bin/ghost.js"\n');
  const failures = checkVersionAndManifestSync(root);
  assert.equal(failures.length, 4);
});

// @wu-test type=boundary | scope=checkWuTestTags | protects=测试注释 @wu-test 缺少必填字段或使用未定义 type/debt
test('validates @wu-test tag fields and rejects invalid types or debt values', () => {
  const root = tempRepo();
  write(root, 'tests/development/sample.test.mjs', [
    '// @wu-test type=behavior | scope=ok | protects=valid tag passes',
    '// @wu-test type=bogus | scope=bad | protects=invalid type fails',
    '// @wu-test type=behavior | scope=bad2 | protects=invalid debt fails | debt=made-up',
  ].join('\n'));
  const failures = checkWuTestTags(root);
  assert.equal(failures.length, 2);
});

// @wu-test type=boundary | scope=checkNoShadowDocsOrCatalogs | protects=归档设计目录重新出现重复 md、冗余 chart_catalog.json 或 .agents/skills 注入终端技能
test('rejects shadow markdown copies, duplicate chart_catalog.json, and .agents/skills symlinks', () => {
  const root = tempRepo();
  write(root, 'docs/design-canvas/project/stale.md', '# stale\n');
  write(root, 'skills/executive-charts/references/chart_catalog.json', '[]');
  write(root, 'skills/executive-charts/SKILL.md', '# skill\n');
  mkdirSync(path.join(root, '.agents/skills'), { recursive: true });
  symlinkSync('../../skills/executive-charts', path.join(root, '.agents/skills/executive-charts'));
  const failures = checkNoShadowDocsOrCatalogs(root);
  assert.equal(failures.length, 3);
  assert.ok(failures.some(msg => msg.includes('shadow-doc')));
  assert.ok(failures.some(msg => msg.includes('duplicate-catalog')));
  assert.ok(failures.some(msg => msg.includes('agent-skill-leak')));
});

// @wu-test type=boundary | scope=checkUiTestHygiene | protects=UI 组件测试使用原始 setTimeout sleep 引入不稳定断言
test('rejects raw setTimeout sleep promises in UI component tests', () => {
  const root = tempRepo();
  write(root, 'runtime-ui/src/flaky.test.tsx', 'await new Promise(resolve => setTimeout(resolve, 10));\n');
  const failures = checkUiTestHygiene(root);
  assert.equal(failures.length, 1);
  assert.match(failures[0], /ui-test-hygiene/);
});

// @wu-test type=boundary | scope=checkRustFormat | protects=未执行 cargo fmt 的 Rust 改动通过仓库不变量检查
test('rejects unformatted Rust source when Cargo.toml and src/lib.rs exist', () => {
  const root = tempRepo();
  write(root, 'runtime-core/Cargo.toml', '[package]\nname = "tmp-fmt"\nversion = "0.1.0"\nedition = "2021"\n');
  write(root, 'runtime-core/src/lib.rs', 'pub fn   ugly( x:i32 )->i32{x+1}\n');
  const failures = checkRustFormat(root);
  assert.equal(failures.length, 1);
  assert.match(failures[0], /rust-format/);
});
