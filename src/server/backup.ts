import fs from 'node:fs';
import path from 'node:path';
import archiver from 'archiver';
import type { BackupInfo } from '../shared/types.js';
import type { RpgDeskDatabase } from './db.js';

export async function createHotBackupZip(db: RpgDeskDatabase): Promise<BackupInfo> {
  const now = new Date();
  const stamp = now
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d+Z$/, 'Z')
    .replace('T', '-');

  const snapshotDbPath = path.join(db.backupsDir, `snapshot-${stamp}.db`);
  const zipFileName = `rpgdesk-backup-${stamp}.zip`;
  const zipFilePath = path.join(db.backupsDir, zipFileName);

  // Safely materialize a consistent point-in-time SQLite file even while WAL is active
  const escapedPath = snapshotDbPath.replace(/'/g, "''");
  db.sqlite.exec(`VACUUM INTO '${escapedPath}';`);

  try {
    await new Promise<void>((resolve, reject) => {
      const output = fs.createWriteStream(zipFilePath);
      const archive = archiver('zip', { zlib: { level: 6 } });

      output.on('close', () => resolve());
      archive.on('error', (err) => reject(err));

      archive.pipe(output);
      archive.file(snapshotDbPath, { name: 'rpgdesk.db' });

      if (fs.existsSync(db.mediaDir)) {
        archive.directory(db.mediaDir, 'media');
      }

      void archive.finalize();
    });

    const stats = fs.statSync(zipFilePath);
    return {
      fileName: zipFileName,
      filePath: zipFilePath,
      sizeBytes: stats.size,
      createdAt: now.toISOString(),
    };
  } finally {
    if (fs.existsSync(snapshotDbPath)) {
      fs.rmSync(snapshotDbPath, { force: true });
    }
  }
}

export function getLatestBackup(backupsDir: string): BackupInfo | null {
  if (!fs.existsSync(backupsDir)) return null;
  const files = fs
    .readdirSync(backupsDir)
    .filter((f) => f.endsWith('.zip'))
    .map((fileName) => {
      const filePath = path.join(backupsDir, fileName);
      const st = fs.statSync(filePath);
      return {
        fileName,
        filePath,
        sizeBytes: st.size,
        createdAt: st.mtime.toISOString(),
        mtimeMs: st.mtimeMs,
      };
    })
    .sort((a, b) => b.mtimeMs - a.mtimeMs);

  const latest = files[0];
  if (!latest) return null;
  return {
    fileName: latest.fileName,
    filePath: latest.filePath,
    sizeBytes: latest.sizeBytes,
    createdAt: latest.createdAt,
  };
}
