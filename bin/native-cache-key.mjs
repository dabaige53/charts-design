import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { TOML } from 'bun';

export function nativeCacheKey(manifestToml, lockfileToml, toolchainToml) {
  const manifest = TOML.parse(manifestToml);
  const lockfile = TOML.parse(lockfileToml);
  const localPackage = lockfile.package.find(pkg => pkg.name === manifest.package.name && !pkg.source);
  // A product version bump recompiles the program without invalidating its dependencies.
  delete manifest.package.version;
  delete localPackage.version;

  return createHash('sha256')
    .update(JSON.stringify([manifest, lockfile, TOML.parse(toolchainToml)]))
    .digest('hex');
}

if (import.meta.main) {
  const files = ['Cargo.toml', 'Cargo.lock', 'rust-toolchain.toml'];
  const inputs = files.map(file => readFileSync(new URL(`../runtime-core/${file}`, import.meta.url), 'utf8'));
  console.log(nativeCacheKey(...inputs));
}
