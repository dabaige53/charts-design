import assert from 'node:assert/strict';
import { test, afterEach, expect } from 'bun:test';
const temporaryDirectories = [];
afterEach(() => { for (const dir of temporaryDirectories.splice(0)) rmSync(dir, { recursive: true, force: true }); });
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { checkScope } from '../../bin/ci-scope.mjs';
import { isCurrent, recordBuild } from '../../runtime-ui/scripts/build-state.mjs';

function fixture() {
  const root = mkdtempSync(path.join(tmpdir(), 'charts-build-'));
  temporaryDirectories.push(root);
  for (const dir of ['runtime-ui/src', 'runtime-ui/scripts', 'runtime-ui/fixtures', 'runtime-ui/dist', 'runtime-ui/shared', 'runtime-core/src/runtime']) {
    mkdirSync(path.join(root, dir), { recursive: true });
  }
  writeFileSync(path.join(root, 'runtime-ui/src/app.ts'), 'export const value = 1;');
  writeFileSync(path.join(root, 'runtime-ui/bun.lock'), '{}');
  writeFileSync(path.join(root, 'runtime-ui/dist/app.js'), 'compiled');
  return root;
}

// @wu-test type=behavior | scope=checkScope | protects=纯文档触发编译、混合改动漏跑检查或交付、CI 配置改动触发生产镜像
test('selects checks and production delivery by affected inputs', () => {
  const docs = ['docs/operations/testing.md', 'README.md', 'skills/analytical-reports/SKILL.md'];
  assert.deepEqual(checkScope(docs), { scripts: false, rust: false, ui: false, server: false });
  assert.deepEqual(checkScope(['bin/check-doc-links.js']), { scripts: true, rust: false, ui: false, server: false });
  assert.deepEqual(checkScope([...docs, 'runtime-core/src/runtime/service.rs']),
    { scripts: true, rust: true, ui: false, server: true });
  assert.deepEqual(checkScope([...docs, 'runtime-core/src/lib.rs', 'runtime-ui/src/app.tsx']),
    { scripts: true, rust: true, ui: true, server: true });
  assert.deepEqual(checkScope(['runtime-ui/package.json']), { scripts: true, rust: false, ui: true, server: true });
  assert.deepEqual(checkScope(['.github/workflows/dashboard-runtime.yml']),
    { scripts: true, rust: true, ui: true, server: false });
  for (const file of ['deploy/Dockerfile', 'deploy/Dockerfile.dockerignore', 'tests/deploy/container-smoke.mjs']) {
    assert.deepEqual(checkScope([file]), { scripts: true, rust: false, ui: false, server: true }, file);
  }
});

// @wu-test type=behavior | scope=UI资源复用 | protects=无改动或仅后端改动时重复构建UI
test('complete unchanged resources survive unrelated backend edits', () => {
  const root = fixture();
  assert.equal(isCurrent(root), false);
  recordBuild(root);
  writeFileSync(path.join(root, 'runtime-core/src/runtime/service.rs'), '// backend only');
  assert.equal(isCurrent(root), true);
});

// @wu-test type=boundary | scope=UI资源复用 | protects=源码锁文件或共享Worker变更后复用旧UI
test('build inputs invalidate existing resources', () => {
  const root = fixture();
  for (const file of ['runtime-ui/src/app.ts', 'runtime-ui/bun.lock', 'runtime-ui/shared/worker.mjs', 'runtime-ui/scripts/build.mjs']) {
    recordBuild(root);
    writeFileSync(path.join(root, file), `changed ${file}`);
    assert.equal(isCurrent(root), false, file);
  }
});

// @wu-test type=boundary | scope=UI资源复用 | protects=产物缺失或被改写后继续交付
test('missing or changed output requires a rebuild', () => {
  const root = fixture();
  recordBuild(root);
  writeFileSync(path.join(root, 'runtime-ui/dist/app.js'), 'damaged');
  assert.equal(isCurrent(root), false);
  recordBuild(root);
  rmSync(path.join(root, 'runtime-ui/dist/app.js'));
  assert.equal(isCurrent(root), false);
});

const entry = fileURLToPath(new URL('../../bin/verify-local.mjs', import.meta.url));

// @wu-test type=integration | scope=本地快速检查 | protects=漏报暂存或新文件的语法错误，或让无关改动阻塞指定测试
test('checks staged and untracked working files and reports the broken path', () => {
  const cwd = mkdtempSync(path.join(tmpdir(), 'charts-local-check-'));
  const git = (...args) => execFileSync('git', args, {
    cwd,
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
  });
  const verify = (...args) => spawnSync(process.execPath, [entry, ...args], { cwd, encoding: 'utf8' });
  try {
    git('init', '--quiet');
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgSign=false',
      'commit', '--quiet', '--allow-empty', '-m', 'baseline');
    writeFileSync(path.join(cwd, 'staged.ts'), 'export const count: number = 1;');
    git('add', 'staged.ts');
    writeFileSync(path.join(cwd, 'new config.json'), '{}');
    const valid = verify();
    expect(valid.status).toBe(0);
    expect(valid.stdout).toContain('2 个文件');

    writeFileSync(path.join(cwd, 'new config.json'), '{');
    const invalid = verify();
    expect(invalid.status).toBe(1);
    expect(invalid.stderr).toContain('new config.json');

    writeFileSync(path.join(cwd, 'target.test.mjs'), 'import { test } from "bun:test"; test("selected target", () => {});');
    const selected = verify('--related', 'target.test.mjs');
    expect(selected.status).toBe(0);
    expect(selected.stderr).toContain('selected target');
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
