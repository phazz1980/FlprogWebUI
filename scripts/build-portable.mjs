import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { bumpSemver, syncVersionFiles } from './set-version.mjs';

const rootDir = process.cwd();
const tauriDir = resolve(rootDir, 'src-tauri');
const distDir = resolve(rootDir, 'dist');
const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const cargoCmd = process.platform === 'win32' ? 'cargo.exe' : 'cargo';
const targetExe = resolve(tauriDir, 'target', 'release', 'flprog-webui.exe');

function run(command, args, cwd, extraEnv = {}) {
  const result = spawnSync(command, args, {
    cwd,
    stdio: 'inherit',
    shell: process.platform === 'win32',
    env: { ...process.env, ...extraEnv },
  });
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
}

const pkg = JSON.parse(readFileSync(resolve(rootDir, 'package.json'), 'utf8'));
const argVer = process.argv[2];
const releaseVersion = argVer ? bumpSemver(pkg.version, argVer) : pkg.version;
syncVersionFiles(releaseVersion);

const outExe = resolve(distDir, `FlprogWebUI-v${releaseVersion}-win-x64.exe`);

console.log(`[build:portable] Release version: v${releaseVersion}`);
console.log('[build:portable] 1/3 Building React frontend with PUBLIC_URL=/ ...');
run(npmCmd, ['run', 'build'], rootDir, {
  PUBLIC_URL: '/',
  CI: 'false',
});

console.log('[build:portable] 2/3 Compiling Rust/Tauri standalone executable ...');
run(cargoCmd, ['build', '--release'], tauriDir);

if (!existsSync(targetExe)) {
  console.error(`[build:portable] Expected binary not found: ${targetExe}`);
  process.exit(1);
}

console.log(`[build:portable] 3/3 Writing versioned release binary ${outExe} ...`);
mkdirSync(distDir, { recursive: true });
copyFileSync(targetExe, outExe);
for (const file of ['LICENSE', 'THIRD_PARTY_NOTICES.md']) {
  copyFileSync(resolve(rootDir, file), resolve(distDir, file));
}

console.log(`[build:portable] Done! Release executable: ${outExe}`);
