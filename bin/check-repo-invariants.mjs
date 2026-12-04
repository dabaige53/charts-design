#!/usr/bin/env bun
// Enforce repository invariants that previously lived only as unstructured prose.
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const defaultRoot = fileURLToPath(new URL('..', import.meta.url));
const VALID_WU_TEST_TYPES = new Set([
  'behavior',
  'boundary',
  'regression',
  'integration',
  'performance',
  'security',
  'unit',
]);
const VALID_WU_TEST_DEBT = new Set([
  'over-mock',
  'impl-detail',
  'weak-assert',
  'flaky',
  'snapshot',
  'duplicate',
  'wrong-layer',
]);
const CHART_HELPER_MODULES = new Set([
  'adaptive',
  'adaptive.test',
  'encoding',
  'index',
  'presentation',
  'types',
]);

function walkFiles(dir, filter) {
  if (!existsSync(dir)) return [];
  const results = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'target' || entry.name === 'dist') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) results.push(...walkFiles(full, filter));
    else if (filter(full, entry.name)) results.push(full);
  }
  return results;
}

function resolveTsImport(fromFile, specifier) {
  if (!specifier.startsWith('.')) return null;
  const base = path.resolve(path.dirname(fromFile), specifier);
  const candidates = [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    `${base}.js`,
    `${base}.jsx`,
    `${base}.mjs`,
    `${base}.json`,
    path.join(base, 'index.ts'),
    path.join(base, 'index.tsx'),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  return base;
}

export function checkProductionUiBoundary(root) {
  const failures = [];
  const uiRoot = path.join(root, 'runtime-ui/src');
  const entries = ['main.tsx', 'published-preview.tsx', 'static.tsx', 'index.ts']
    .map(file => path.join(uiRoot, file))
    .filter(existsSync);
  const forbidden = [
    path.join(uiRoot, 'design.tsx'),
    path.join(root, 'runtime-ui/fixtures') + path.sep,
    path.join(root, 'docs') + path.sep,
  ];
  const visited = new Set();
  const queue = [...entries];
  while (queue.length) {
    const file = queue.pop();
    if (visited.has(file)) continue;
    visited.add(file);
    if (!/\.[cm]?[jt]sx?$/.test(file)) continue;
    const loader = path.extname(file).slice(1).replace(/^[cm]/, '');
    const imports = new Bun.Transpiler({ loader }).scanImports(readFileSync(file, 'utf8'));
    for (const imp of imports) {
      const target = resolveTsImport(file, imp.path);
      if (!target) continue;
      const hit = forbidden.find(rule => rule.endsWith(path.sep) ? target.startsWith(rule) : target === rule);
      if (hit) {
        failures.push(`production-ui-boundary: ${path.relative(root, file)} imports forbidden target ${path.relative(root, target)}`);
        continue;
      }
      if (!visited.has(target) && existsSync(target) && statSync(target).isFile()) queue.push(target);
    }
  }
  return failures;
}

export function checkUiHygiene(root) {
  const failures = [];
  const uiRoot = path.join(root, 'runtime-ui/src');
  const files = walkFiles(uiRoot, (full, name) =>
    /\.[jt]sx?$/.test(name) && !/\.test\.[jt]sx?$/.test(name) && name !== 'design.tsx',
  );
  const pictographEmoji = /[\u{1F300}-\u{1FAFF}]/u;
  for (const file of files) {
    const rel = path.relative(root, file);
    const source = readFileSync(file, 'utf8');
    const stripped = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:\\])\/\/.*$/gm, '$1');
    if (/\beval\s*\(|\bnew\s+Function\s*\(/.test(stripped)) {
      failures.push(`ui-hygiene: ${rel} uses forbidden dynamic evaluation (eval / new Function)`);
    }
    const emojiMatch = source.match(pictographEmoji);
    if (emojiMatch) {
      failures.push(`ui-hygiene: ${rel} contains pictograph emoji ${emojiMatch[0]}; use Lucide SVG icons instead`);
    }
  }
  return failures;
}

export function checkDesignTokenSync(root) {
  const failures = [];
  const cssPath = path.join(root, 'runtime-ui/src/styles.css');
  const designJsonPath = path.join(root, 'docs/.impeccable/design.json');
  if (!existsSync(cssPath) || !existsSync(designJsonPath)) return failures;

  const css = readFileSync(cssPath, 'utf8');
  const designJson = JSON.parse(readFileSync(designJsonPath, 'utf8'));
  const cssVar = name => {
    const match = css.match(new RegExp(`--${name}\\s*:\\s*([^;]+);`));
    return match ? match[1].trim().toLowerCase() : null;
  };
  const mappings = [
    ['primary', 'primary'],
    ['focus', 'ring'],
    ['brand-ink', 'color-brand'],
  ];
  for (const [tokenName, cssName] of mappings) {
    const expected = designJson?.extensions?.colorMeta?.[tokenName]?.canonical?.toLowerCase();
    const actual = cssVar(cssName);
    if (expected && actual !== expected) {
      failures.push(`design-tokens: runtime-ui/src/styles.css --${cssName} (${actual}) != docs/.impeccable/design.json ${tokenName} (${expected})`);
    }
  }
  const designMdPath = path.join(root, 'docs/reference/DESIGN.md');
  if (existsSync(designMdPath)) {
    const md = readFileSync(designMdPath, 'utf8');
    const frontmatter = md.match(/^---\n([\s\S]*?)\n---/);
    if (frontmatter) {
      const fm = Bun.YAML.parse(frontmatter[1]);
      for (const [tokenName, cssName] of mappings) {
        const mdVal = fm?.colors?.[tokenName]?.toLowerCase();
        const actual = cssVar(cssName);
        if (mdVal && actual && mdVal !== actual) {
          failures.push(`design-tokens: docs/reference/DESIGN.md colors.${tokenName} (${mdVal}) != styles.css --${cssName} (${actual})`);
        }
      }
    }
  }
  return failures;
}

export function checkChartRegistry(root) {
  const failures = [];
  const chartsDir = path.join(root, 'runtime-ui/src/charts');
  const indexPath = path.join(chartsDir, 'index.ts');
  const discoveryPath = path.join(root, 'runtime-core/resources/discovery.json');
  if (!existsSync(indexPath) || !existsSync(discoveryPath)) return failures;

  const indexSource = readFileSync(indexPath, 'utf8');
  const registered = [...indexSource.matchAll(/import\s+(\w+)\s+from\s+["']\.\/(\w+)["']/g)]
    .map(m => m[2])
    .sort();
  const chartFiles = readdirSync(chartsDir)
    .filter(name => name.endsWith('.ts') && !CHART_HELPER_MODULES.has(name.slice(0, -3)))
    .map(name => name.slice(0, -3))
    .sort();
  if (JSON.stringify(registered) !== JSON.stringify(chartFiles)) {
    failures.push(`chart-registry: runtime-ui/src/charts/index.ts (${registered.length}) does not match chart files (${chartFiles.length})`);
  }

  const discovery = JSON.parse(readFileSync(discoveryPath, 'utf8'));
  const recommendCharts = Object.keys(discovery.recommend?.rules ?? {}).sort();
  const catalogKpis = discovery.catalog.map(item => item.id).filter(id => id.startsWith('mc')).sort();
  if (JSON.stringify(registered) !== JSON.stringify(recommendCharts)) {
    failures.push(`chart-registry: UI chart presets (${registered.length}) do not match discovery.json recommend.rules (${recommendCharts.length})`);
  }

  const structuresPath = path.join(root, 'skills/executive-charts/references/chart-structures.json');
  if (existsSync(structuresPath)) {
    const structKeys = Object.keys(JSON.parse(readFileSync(structuresPath, 'utf8'))).sort();
    const expected = [...recommendCharts, 'boxplot', 'histogram', 'regression'].sort();
    if (JSON.stringify(structKeys) !== JSON.stringify(expected)) {
      failures.push('chart-registry: skills/executive-charts/references/chart-structures.json keys drifted from discovery.json');
    }
  }

  const kpiPath = path.join(root, 'skills/executive-charts/references/kpi-cards.json');
  if (existsSync(kpiPath)) {
    const kpiKeys = Object.keys(JSON.parse(readFileSync(kpiPath, 'utf8'))).sort();
    if (JSON.stringify(kpiKeys) !== JSON.stringify(catalogKpis)) {
      failures.push('chart-registry: skills/executive-charts/references/kpi-cards.json keys drifted from discovery.json');
    }
  }
  return failures;
}

export function checkRustUnitTestPlacement(root) {
  const failures = [];
  const rustSrc = path.join(root, 'runtime-core/src');
  for (const file of walkFiles(rustSrc, (_, name) => name.endsWith('.rs'))) {
    const lines = readFileSync(file, 'utf8').split('\n');
    for (let i = 0; i < lines.length; i++) {
      if (/^\s*#\[test\]/.test(lines[i])) {
        failures.push(`rust-unit-tests: ${path.relative(root, file)}:${i + 1} places #[test] inside runtime-core/src/; put unit test bodies in runtime-core/tests/unit/`);
      }
    }
  }
  return failures;
}

export function checkVersionAndManifestSync(root) {
  const failures = [];
  const pkgPath = path.join(root, 'package.json');
  if (!existsSync(pkgPath)) return failures;
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));

  const cargoTomlPath = path.join(root, 'runtime-core/Cargo.toml');
  const cargoLockPath = path.join(root, 'runtime-core/Cargo.lock');
  if (existsSync(cargoTomlPath)) {
    const cargoVer = readFileSync(cargoTomlPath, 'utf8').match(/\[package\][\s\S]*?\nversion\s*=\s*"([^"]+)"/)?.[1];
    if (cargoVer !== pkg.version) {
      failures.push(`version-sync: runtime-core/Cargo.toml (${cargoVer}) != package.json (${pkg.version})`);
    }
  }
  if (existsSync(cargoLockPath)) {
    const lockVer = readFileSync(cargoLockPath, 'utf8').match(/\[\[package\]\]\s*\nname = "charts-design-core"\s*\nversion = "([^"]+)"/)?.[1];
    if (lockVer !== pkg.version) {
      failures.push(`version-sync: runtime-core/Cargo.lock (${lockVer}) != package.json (${pkg.version})`);
    }
  }

  for (const entry of pkg.files ?? []) {
    if (entry.startsWith('runtime-ui/dist/')) continue;
    const resolved = path.join(root, entry);
    if (!existsSync(resolved)) {
      failures.push(`package-manifest: package.json#files references missing path "${entry}"`);
    }
  }

  for (const [scriptName, command] of Object.entries(pkg.scripts ?? {})) {
    for (const match of command.matchAll(/(?:^|[\s"'])((?:bin|deploy|runtime-ui\/scripts)\/[\w.-]+\.[cm]?js)(?=$|[\s"'])/g)) {
      if (!existsSync(path.join(root, match[1]))) {
        failures.push(`script-path: package.json#scripts.${scriptName} references missing file "${match[1]}"`);
      }
    }
  }

  const codexEnvPath = path.join(root, '.codex/environments/environment.toml');
  if (existsSync(codexEnvPath)) {
    const toml = readFileSync(codexEnvPath, 'utf8');
    for (const match of toml.matchAll(/(?:^|[\s"'])(bin\/[\w.-]+\.(?:[cm]?js|py|sh))(?=$|[\s"'])/g)) {
      if (!existsSync(path.join(root, match[1]))) {
        failures.push(`config-script-path: .codex/environments/environment.toml references missing file "${match[1]}"`);
      }
    }
  }
  return failures;
}

export function checkWuTestTags(root) {
  const failures = [];
  const files = [
    ...walkFiles(path.join(root, 'tests'), (_, name) => /\.test\.[cm]?[jt]sx?$/.test(name)),
    ...walkFiles(path.join(root, 'runtime-ui/src'), (_, name) => /\.test\.[jt]sx?$/.test(name)),
    ...walkFiles(path.join(root, 'runtime-core/tests'), (_, name) => name.endsWith('.rs')),
  ];
  for (const file of files) {
    const lines = readFileSync(file, 'utf8').split('\n');
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!/^\s*(?:\/\/|#)\s*@wu-test\b/.test(line)) continue;
      const match = line.match(/@wu-test\s+(.+)$/);
      const rel = `${path.relative(root, file)}:${i + 1}`;
      if (!match) {
        failures.push(`wu-test-tag: ${rel} has empty @wu-test tag`);
        continue;
      }
      const kv = {};
      for (const part of match[1].split('|')) {
        const idx = part.indexOf('=');
        if (idx === -1) continue;
        kv[part.slice(0, idx).trim()] = part.slice(idx + 1).trim();
      }
      if (!VALID_WU_TEST_TYPES.has(kv.type)) {
        failures.push(`wu-test-tag: ${rel} has invalid type="${kv.type ?? ''}"`);
      }
      if (!kv.scope) failures.push(`wu-test-tag: ${rel} is missing scope=...`);
      if (!kv.protects) failures.push(`wu-test-tag: ${rel} is missing protects=...`);
      if (kv.debt !== undefined) {
        const debts = kv.debt.split(',').map(d => d.trim()).filter(Boolean);
        if (!debts.length || debts.some(d => !VALID_WU_TEST_DEBT.has(d))) {
          failures.push(`wu-test-tag: ${rel} has invalid debt="${kv.debt}"`);
        }
      }
    }
  }
  return failures;
}

export function checkRustFormat(root) {
  const manifest = path.join(root, 'runtime-core/Cargo.toml');
  const libRs = path.join(root, 'runtime-core/src/lib.rs');
  if (!existsSync(manifest) || !existsSync(libRs)) return [];
  const res = spawnSync('cargo', ['fmt', '--manifest-path', manifest, '--check'], {
    cwd: root,
    encoding: 'utf8',
  });
  if (res.error) {
    return [`rust-format: failed to invoke cargo fmt --check (${res.error.message})`];
  }
  if (res.status !== 0) {
    return ['rust-format: runtime-core fails `cargo fmt --manifest-path runtime-core/Cargo.toml --check`; run `cargo fmt --manifest-path runtime-core/Cargo.toml`'];
  }
  return [];
}

export function checkNoShadowDocsOrCatalogs(root) {
  const failures = [];
  for (const relDir of ['docs/design-canvas', 'docs/design-system']) {
    const dir = path.join(root, relDir);
    for (const file of walkFiles(dir, (_, name) => name.endsWith('.md'))) {
      failures.push(`shadow-doc: ${path.relative(root, file)} duplicates generated design artifacts; delete prose copies`);
    }
  }
  const dupCatalog = path.join(root, 'skills/executive-charts/references/chart_catalog.json');
  if (existsSync(dupCatalog)) {
    failures.push('duplicate-catalog: skills/executive-charts/references/chart_catalog.json duplicates runtime-core/resources/discovery.json#catalog');
  }
  const agentSkillsDir = path.join(root, '.agents/skills');
  if (existsSync(agentSkillsDir)) {
    for (const entry of readdirSync(agentSkillsDir, { withFileTypes: true })) {
      if (entry.isSymbolicLink() || entry.isDirectory()) {
        failures.push(`agent-skill-leak: .agents/skills/${entry.name} injects end-user MCP skills into repo-dev agent prompts`);
      }
    }
  }
  return failures;
}

export function checkUiTestHygiene(root) {
  const failures = [];
  const uiRoot = path.join(root, 'runtime-ui/src');
  const testFiles = walkFiles(uiRoot, (_, name) => /\.test\.[jt]sx?$/.test(name));
  const rawSleepPattern = /new\s+Promise\s*\([^)]*setTimeout\s*\(/;
  for (const file of testFiles) {
    const source = readFileSync(file, 'utf8');
    if (rawSleepPattern.test(source)) {
      failures.push(`ui-test-hygiene: ${path.relative(root, file)} uses a raw setTimeout sleep promise; use waitFor(...) instead`);
    }
  }
  return failures;
}

export function checkRepoInvariants(root = defaultRoot) {
  return [
    ...checkProductionUiBoundary(root),
    ...checkUiHygiene(root),
    ...checkDesignTokenSync(root),
    ...checkChartRegistry(root),
    ...checkRustUnitTestPlacement(root),
    ...checkRustFormat(root),
    ...checkVersionAndManifestSync(root),
    ...checkWuTestTags(root),
    ...checkNoShadowDocsOrCatalogs(root),
    ...checkUiTestHygiene(root),
  ];
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const failures = checkRepoInvariants(defaultRoot);
  if (failures.length) {
    console.error(failures.join('\n'));
    process.exitCode = 1;
  } else {
    console.log('Repository invariants passed.');
  }
}
