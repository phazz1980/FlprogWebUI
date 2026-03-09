import { mkdirSync, copyFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

const rootDir = process.cwd();
const sourceDir = resolve(rootDir, 'Parser');
const targetDir = resolve(rootDir, 'public', 'Parser');
const files = ['constants.js', 'parser.js', 'generator.js'];

if (!existsSync(sourceDir)) {
  console.warn('[prepare:parser] Source folder "Parser" was not found. Skipping.');
  process.exit(0);
}

mkdirSync(targetDir, { recursive: true });

for (const file of files) {
  copyFileSync(resolve(sourceDir, file), resolve(targetDir, file));
}

console.log('[prepare:parser] Parser scripts copied to public/Parser');
