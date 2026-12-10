import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const rootDir = process.cwd();
const pkgPath = resolve(rootDir, 'package.json');
const cargoPath = resolve(rootDir, 'src-tauri', 'Cargo.toml');
const tauriConfPath = resolve(rootDir, 'src-tauri', 'tauri.conf.json');
const tsVersionPath = resolve(rootDir, 'src', 'version.ts');

export function bumpSemver(current, arg) {
  if (/^\d+\.\d+\.\d+$/.test(arg)) return arg;
  const parts = current.split('.').map((n) => parseInt(n, 10) || 0);
  if (arg === 'major') return `${parts[0] + 1}.0.0`;
  if (arg === 'minor') return `${parts[0]}.${parts[1] + 1}.0`;
  if (arg === 'patch') return `${parts[0]}.${parts[1]}.${parts[2] + 1}`;
  throw new Error(`Invalid version or bump keyword: "${arg}". Use X.Y.Z, patch, minor, or major.`);
}

export function syncVersionFiles(nextVersion) {
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
  pkg.version = nextVersion;
  writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n', 'utf8');

  const cargo = readFileSync(cargoPath, 'utf8');
  const updatedCargo = cargo.replace(
    /(^\[package\][\s\S]*?^version\s*=\s*")[^"]*(")/m,
    `$1${nextVersion}$2`,
  );
  writeFileSync(cargoPath, updatedCargo, 'utf8');

  const tauriConf = JSON.parse(readFileSync(tauriConfPath, 'utf8'));
  tauriConf.version = nextVersion;
  writeFileSync(tauriConfPath, JSON.stringify(tauriConf, null, 2) + '\n', 'utf8');

  writeFileSync(tsVersionPath, `export const APP_VERSION = '${nextVersion}';\n`, 'utf8');
}

const isCli = process.argv[1] && resolve(process.argv[1]) === resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
if (isCli) {
  const arg = process.argv[2];
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
  if (!arg) {
    console.log(`Current release version: ${pkg.version}`);
    console.log('Usage: npm run version:set -- <X.Y.Z | patch | minor | major>');
    process.exit(0);
  }
  const next = bumpSemver(pkg.version, arg);
  syncVersionFiles(next);
  console.log(`[version] Synced version ${next} across package.json, src/version.ts, src-tauri/Cargo.toml, src-tauri/tauri.conf.json`);
}
