import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

async function ensureElectronBinary() {
  const electronDir = path.join(rootDir, 'node_modules', 'electron');
  const distDir = path.join(electronDir, 'dist');
  const exeName = process.platform === 'win32' ? 'electron.exe' : 'electron';
  const exePath = path.join(distDir, exeName);

  if (fs.existsSync(exePath)) return;

  console.log('Baixando e extraindo binário do Electron para o ambiente local...');
  const { downloadArtifact } = require('@electron/get');
  const { version } = JSON.parse(fs.readFileSync(path.join(electronDir, 'package.json'), 'utf8'));

  const zipPath = await downloadArtifact({
    version,
    artifactName: 'electron',
    platform: process.platform,
    arch: process.arch,
  });

  fs.mkdirSync(distDir, { recursive: true });
  execFileSync('tar', ['-xf', zipPath, '-C', distDir], { stdio: 'inherit' });
  fs.writeFileSync(path.join(electronDir, 'path.txt'), exeName, 'utf8');
}

await ensureElectronBinary();

await Promise.all([
  build({
    entryPoints: [path.join(rootDir, 'src/electron/main.ts')],
    outfile: path.join(rootDir, 'dist-electron/main.cjs'),
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    external: ['electron'],
    sourcemap: true,
  }),
  build({
    entryPoints: [path.join(rootDir, 'src/electron/preload.ts')],
    outfile: path.join(rootDir, 'dist-electron/preload.cjs'),
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    external: ['electron'],
    sourcemap: true,
  }),
]);

console.log('Electron main & preload compiled to dist-electron/');
