import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const checkedByStaticJob = new Set([
  'README.md', 'AGENTS.md', 'LICENSE',
  'bin/check-doc-links.js', 'bin/check-skill-links.js', 'bin/setup-worktree-skills.mjs',
  'bin/ci-scope.mjs', 'bin/verify-local.mjs',
]);

export function requiresTests(paths) {
  return paths.some(file => !checkedByStaticJob.has(file) && !file.startsWith('docs/')
    && !(file.startsWith('skills/') && file.endsWith('.md'))
    && !(file.startsWith('tests/development/') && file.endsWith('.test.mjs')));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const paths = readFileSync(0, 'utf8').split('\0').filter(Boolean);
  console.log(`tests=${requiresTests(paths)}`);
}
