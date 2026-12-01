import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const checkedByStaticJob = new Set([
  'bin/check-doc-links.js', 'bin/check-skill-links.js', 'bin/setup-worktree-skills.mjs',
  'bin/check-js-syntax.mjs', 'bin/ci-scope.mjs', 'bin/verify-local.mjs',
]);

function isDocumentation(file) {
  return ['README.md', 'AGENTS.md', 'LICENSE'].includes(file) || file.startsWith('docs/')
    || (file.startsWith('skills/') && file.endsWith('.md'));
}

export function checkScope(paths) {
  const code = paths.filter(file => !isDocumentation(file));
  return {
    scripts: code.length > 0,
    tests: code.some(file => !checkedByStaticJob.has(file)
      && !(file.startsWith('tests/development/') && file.endsWith('.test.mjs'))),
    container: code.some(file => /^(deploy\/|tests\/(?:deploy|integration)\/|\.github\/)/.test(file)
      || /^(?:runtime-core\/(?:Cargo\.|rust-toolchain\.toml|src\/runtime\/publication)|runtime-ui\/(?:bun\.lock|package\.json|scripts\/))/.test(file)),
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const paths = readFileSync(0, 'utf8').split('\0').filter(Boolean);
  for (const [job, enabled] of Object.entries(checkScope(paths))) console.log(`${job}=${enabled}`);
}
