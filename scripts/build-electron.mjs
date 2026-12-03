import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const rootRequire = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

function resolveElectronGet(electronDir) {
  const electronPkgPath = path.join(electronDir, 'package.json');
  if (fs.existsSync(electronPkgPath)) {
    try {
      const electronRequire = createRequire(electronPkgPath);
      return electronRequire('@electron/get');
    } catch {
      // Fallback to root require
    }
  }
  return rootRequire('@electron/get');
}

async function ensureElectronBinary() {
  const electronDir = path.join(rootDir, 'node_modules', 'electron');
  if (!fs.existsSync(path.join(electronDir, 'package.json'))) {
    console.warn(
      '[build-electron] Pacote electron nao encontrado em node_modules. Execute "npm install" primeiro.'
    );
    return;
  }

  const distDir = path.join(electronDir, 'dist');
  const exeName = process.platform === 'win32' ? 'electron.exe' : 'electron';
  const exePath = path.join(distDir, exeName);
  const pathTxtFile = path.join(electronDir, 'path.txt');

  if (fs.existsSync(exePath)) {
    if (!fs.existsSync(pathTxtFile)) {
      fs.writeFileSync(pathTxtFile, exeName, 'utf8');
    }
    return;
  }

  try {
    console.log('Baixando e extraindo binario do Electron para o ambiente local...');
    const { downloadArtifact } = resolveElectronGet(electronDir);
    const { version } = JSON.parse(
      fs.readFileSync(path.join(electronDir, 'package.json'), 'utf8')
    );

    const zipPath = await downloadArtifact({
      version,
      artifactName: 'electron',
      platform: process.platform,
      arch: process.arch,
    });

    fs.mkdirSync(distDir, { recursive: true });
    execFileSync('tar', ['-xf', zipPath, '-C', distDir], { stdio: 'inherit' });
    fs.writeFileSync(pathTxtFile, exeName, 'utf8');
  } catch (err) {
    console.warn(
      `[build-electron] Aviso: nao foi possivel baixar o binario do Electron automaticamente (${err instanceof Error ? err.message : String(err)}). O modo servidor web direto ("npm run start:server") permanece funcional.`
    );
  }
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
