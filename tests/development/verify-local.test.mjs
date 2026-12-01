import { expect, test } from 'bun:test';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const entry = fileURLToPath(new URL('../../bin/verify-local.mjs', import.meta.url));

// @wu-test type=integration | scope=本地快速检查 | protects=漏查暂存或新建文件，或将语法错误报告为通过
test('checks staged and untracked working files and reports the broken path', () => {
  const cwd = mkdtempSync(path.join(tmpdir(), 'charts-local-check-'));
  const git = (...args) => execFileSync('git', args, {
    cwd,
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
  });
  const verify = () => spawnSync(process.execPath, [entry], { cwd, encoding: 'utf8' });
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
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
