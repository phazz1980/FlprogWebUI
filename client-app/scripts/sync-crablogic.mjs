import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const srcDir = path.resolve(__dirname, '..', '..', 'public', 'crablogic', 'src');
const destDir = path.resolve(__dirname, '..', 'public', 'crablogic');

fs.mkdirSync(destDir, { recursive: true });
for (const file of ['core.css', 'core.js', 'widgets.js']) {
  const from = path.join(srcDir, file);
  const to = path.join(destDir, file);
  if (!fs.existsSync(from)) {
    throw new Error(`Missing CrabDashbord source file: ${from}`);
  }
  fs.copyFileSync(from, to);
}
console.log('[sync-crablogic] Copied core.css, core.js, widgets.js');
