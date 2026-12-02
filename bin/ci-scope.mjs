import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

function isDocumentation(file) {
  return ['README.md', 'AGENTS.md', 'LICENSE'].includes(file) || file.startsWith('docs/')
    || (file.startsWith('skills/') && file.endsWith('.md'));
}

export function checkScope(paths) {
  const code = paths.filter(file => !isDocumentation(file));
  const workflow = code.includes('.github/workflows/dashboard-runtime.yml');
  return {
    scripts: code.length > 0,
    rust: workflow || code.some(file => file.startsWith('runtime-core/')),
    ui: workflow || code.some(file => file.startsWith('runtime-ui/') || file === '.bun-version' || file === 'package.json'),
    server: code.some(file => /^(runtime-core|runtime-ui|deploy)\//.test(file)
      || file === '.bun-version' || file === 'tests/deploy/container-smoke.mjs'),
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const paths = readFileSync(0, 'utf8').split('\0').filter(Boolean);
  for (const [job, enabled] of Object.entries(checkScope(paths))) console.log(`${job}=${enabled}`);
}
