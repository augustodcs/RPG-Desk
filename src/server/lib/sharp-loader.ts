import type sharp from 'sharp';

type SharpFn = typeof sharp;

let cachedSharp: SharpFn | null | undefined;

/**
 * Lazily loads `sharp` so server startup never fails even on machines/ABIs
 * without prebuilt libvips binaries.
 */
export async function loadSharp(): Promise<SharpFn | null> {
  if (cachedSharp !== undefined) return cachedSharp;
  try {
    const mod = await import('sharp');
    const fn = mod.default;
    fn.concurrency(0);
    cachedSharp = fn;
    return fn;
  } catch {
    cachedSharp = null;
    return null;
  }
}

export interface DetectedImageMeta {
  ext: 'png' | 'jpg' | 'webp' | 'gif' | 'avif';
  mime: string;
  width: number;
  height: number;
}

/**
 * Pure-Node binary header parser used only as a fallback when native `sharp` is unavailable.
 */
export function detectRawImageMeta(buf: Buffer): DetectedImageMeta | null {
  if (buf.length < 24) return null;

  // 1. PNG: 89 50 4E 47 0D 0A 1A 0A + IHDR width/height at bytes 16..23
  if (
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47
  ) {
    const width = buf.readUInt32BE(16);
    const height = buf.readUInt32BE(20);
    return { ext: 'png', mime: 'image/png', width: width || 1024, height: height || 1024 };
  }

  // 2. GIF: "GIF87a" / "GIF89a"
  if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46) {
    const width = buf.readUInt16LE(6);
    const height = buf.readUInt16LE(8);
    return { ext: 'gif', mime: 'image/gif', width: width || 512, height: height || 512 };
  }

  // 3. WebP: "RIFF"...."WEBP"
  if (
    buf.toString('ascii', 0, 4) === 'RIFF' &&
    buf.toString('ascii', 8, 12) === 'WEBP'
  ) {
    let width = 1024;
    let height = 1024;
    const chunk = buf.toString('ascii', 12, 16);
    if (chunk === 'VP8 ' && buf.length >= 30) {
      width = buf.readUInt16LE(26) & 0x3fff;
      height = buf.readUInt16LE(28) & 0x3fff;
    } else if (chunk === 'VP8L' && buf.length >= 25) {
      const b0 = buf[21]!;
      const b1 = buf[22]!;
      const b2 = buf[23]!;
      const b3 = buf[24]!;
      width = 1 + (((b1 & 0x3f) << 8) | b0);
      height = 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6));
    } else if (chunk === 'VP8X' && buf.length >= 30) {
      width = 1 + buf.readUIntLE(24, 3);
      height = 1 + buf.readUIntLE(27, 3);
    }
    return { ext: 'webp', mime: 'image/webp', width, height };
  }

  // 4. JPEG: FF D8 ... scan SOF0/SOF1/SOF2 markers
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    let offset = 2;
    while (offset + 9 < buf.length) {
      if (buf[offset] !== 0xff) {
        offset++;
        continue;
      }
      const marker = buf[offset + 1]!;
      if (marker === 0xff) {
        offset++;
        continue;
      }
      if (marker === 0xd8 || marker === 0xd9) {
        offset += 2;
        continue;
      }
      const segLen = buf.readUInt16BE(offset + 2);
      if (segLen < 2) break;
      if (
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf)
      ) {
        const height = buf.readUInt16BE(offset + 5);
        const width = buf.readUInt16BE(offset + 7);
        return { ext: 'jpg', mime: 'image/jpeg', width: width || 1024, height: height || 1024 };
      }
      offset += 2 + segLen;
    }
    return { ext: 'jpg', mime: 'image/jpeg', width: 1024, height: 1024 };
  }

  // 5. AVIF / ISOBMFF ("ftypavif" / "ftypavis")
  if (buf.toString('ascii', 4, 8) === 'ftyp') {
    return { ext: 'avif', mime: 'image/avif', width: 1024, height: 1024 };
  }

  return null;
}

export function mimeTypeFromFileName(fileName: string): string {
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.gif')) return 'image/gif';
  if (lower.endsWith('.avif')) return 'image/avif';
  if (lower.endsWith('.svg')) return 'image/svg+xml';
  return 'image/webp';
}
