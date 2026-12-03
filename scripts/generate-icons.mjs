import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const iconsDir = path.join(rootDir, 'assets', 'icons');
const publicDir = path.join(rootDir, 'src', 'client', 'public');

const REQUIRED_EXISTING_ICONS = [
  path.join(iconsDir, 'app.ico'),
  path.join(iconsDir, 'tray-running.ico'),
  path.join(iconsDir, 'tray-stopped.ico'),
  path.join(iconsDir, 'tray-error.ico'),
  path.join(publicDir, 'favicon.svg'),
  path.join(publicDir, 'pwa-192.png'),
  path.join(publicDir, 'pwa-512.png'),
];

function allCommittedIconsPresent() {
  return REQUIRED_EXISTING_ICONS.every((p) => fsSync.existsSync(p));
}

/**
 * Packs multiple PNG buffers (sizes <= 256) into a valid Windows .ico file.
 */
function buildIcoFromPngs(frames) {
  const count = frames.length;
  const headerSize = 6;
  const dirEntrySize = 16;
  let dataOffset = headerSize + count * dirEntrySize;

  const header = Buffer.alloc(headerSize);
  header.writeUInt16LE(0, 0); // Reserved
  header.writeUInt16LE(1, 2); // Type 1 = ICO
  header.writeUInt16LE(count, 4); // Image count

  const entries = [];
  const payloads = [];

  for (const { size, buffer } of frames) {
    const entry = Buffer.alloc(dirEntrySize);
    entry.writeUInt8(size >= 256 ? 0 : size, 0); // Width (0 means 256)
    entry.writeUInt8(size >= 256 ? 0 : size, 1); // Height (0 means 256)
    entry.writeUInt8(0, 2); // Color palette
    entry.writeUInt8(0, 3); // Reserved
    entry.writeUInt16LE(1, 4); // Color planes
    entry.writeUInt16LE(32, 6); // Bits per pixel (RGBA)
    entry.writeUInt32LE(buffer.length, 8); // Image byte size
    entry.writeUInt32LE(dataOffset, 12); // Offset in file

    entries.push(entry);
    payloads.push(buffer);
    dataOffset += buffer.length;
  }

  return Buffer.concat([header, ...entries, ...payloads]);
}

async function renderIco(sharp, svgPath, icoOutPath, sizes) {
  const svgBuffer = await fs.readFile(svgPath);
  const frames = [];
  for (const size of sizes) {
    const buffer = await sharp(svgBuffer, { density: 384 })
      .resize(size, size, { fit: 'contain' })
      .png({ compressionLevel: 9 })
      .toBuffer();
    frames.push({ size, buffer });
  }
  const icoBuffer = buildIcoFromPngs(frames);
  await fs.writeFile(icoOutPath, icoBuffer);
}

async function main() {
  await fs.mkdir(iconsDir, { recursive: true });
  await fs.mkdir(publicDir, { recursive: true });

  let sharp = null;
  try {
    const mod = await import('sharp');
    sharp = mod.default;
  } catch (err) {
    if (allCommittedIconsPresent()) {
      console.log(
        '[generate-icons] Modulo nativo sharp indisponivel; usando icones pre-gerados do repositorio.'
      );
      return;
    }
    throw new Error(
      `Pacote 'sharp' nao encontrado e icones pre-gerados ausentes. Execute "npm install" na pasta do projeto antes do build. Detalhe: ${err instanceof Error ? err.message : String(err)}`
    );
  }

  const logoSvgPath = path.join(iconsDir, 'logo.svg');
  const logoSvg = await fs.readFile(logoSvgPath);

  // 1. Main Windows 11 App Icon (.ico with 16..256px)
  await renderIco(
    sharp,
    logoSvgPath,
    path.join(iconsDir, 'app.ico'),
    [16, 24, 32, 48, 64, 128, 256]
  );

  // 2. High-DPI PNGs for Electron Window, PWA & README
  for (const [name, size] of [
    ['icon-64.png', 64],
    ['icon-192.png', 192],
    ['icon-256.png', 256],
    ['icon-512.png', 512],
  ]) {
    const buf = await sharp(logoSvg, { density: 384 })
      .resize(size, size)
      .png({ compressionLevel: 9 })
      .toBuffer();
    await fs.writeFile(path.join(iconsDir, name), buf);
  }

  // Copy favicon & PWA icons to client/public
  await fs.copyFile(logoSvgPath, path.join(publicDir, 'favicon.svg'));
  await fs.copyFile(path.join(iconsDir, 'icon-192.png'), path.join(publicDir, 'pwa-192.png'));
  await fs.copyFile(path.join(iconsDir, 'icon-512.png'), path.join(publicDir, 'pwa-512.png'));

  // 3. Windows 11 System Tray Icons (.ico + 32px .png)
  for (const state of ['running', 'stopped', 'error']) {
    const svgFile = path.join(iconsDir, `tray-${state}.svg`);
    await renderIco(
      sharp,
      svgFile,
      path.join(iconsDir, `tray-${state}.ico`),
      [16, 20, 24, 32, 48, 64]
    );
    const png32 = await sharp(await fs.readFile(svgFile), { density: 384 })
      .resize(32, 32)
      .png({ compressionLevel: 9 })
      .toBuffer();
    await fs.writeFile(path.join(iconsDir, `tray-${state}.png`), png32);
  }

  console.log('RPG Desk icons generated successfully in assets/icons/ and src/client/public/');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
