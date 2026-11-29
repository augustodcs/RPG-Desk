import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { DatabaseTelemetry } from '../shared/types.js';

const MMAP_BYTES = 512 * 1024 * 1024; // 512 MB RAM memory-mapped I/O for sub-ms queries

export interface RpgDeskDatabase {
  sqlite: DatabaseSync;
  dbPath: string;
  dataDir: string;
  mediaDir: string;
  backupsDir: string;
  runTransaction: <T>(fn: () => T) => T;
  getTelemetry: () => DatabaseTelemetry;
  close: () => void;
}

export function initDatabase(customDataDir?: string): RpgDeskDatabase {
  const dataDir = path.resolve(customDataDir ?? process.env.RPG_DESK_DATA_DIR ?? path.join(process.cwd(), 'data'));
  const mediaDir = path.join(dataDir, 'media');
  const backupsDir = path.join(dataDir, 'backups');

  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(mediaDir, { recursive: true });
  fs.mkdirSync(backupsDir, { recursive: true });

  const dbPath = path.join(dataDir, 'rpgdesk.db');
  const sqlite = new DatabaseSync(dbPath);

  // High-performance WAL + RAM configuration tailored for local multi-user tabletop server
  sqlite.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;
    PRAGMA temp_store = MEMORY;
    PRAGMA cache_size = -65536;
    PRAGMA mmap_size = ${MMAP_BYTES};
  `);

  // Core bootstrap schema (expanded incrementally in Etapa 1..3 migrations)
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS app_settings (
      key TEXT PRIMARY KEY,
      value_json TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS profiles (
      id TEXT PRIMARY KEY,
      username TEXT NOT NULL UNIQUE COLLATE NOCASE,
      email TEXT NOT NULL UNIQUE COLLATE NOCASE,
      password_hash TEXT NOT NULL,
      display_name TEXT NOT NULL,
      avatar_url TEXT,
      platform_role TEXT NOT NULL DEFAULT 'user' CHECK (platform_role IN ('super_admin', 'admin', 'user')),
      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'pending')),
      must_change_password INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS iam_audit_logs (
      id TEXT PRIMARY KEY,
      actor_id TEXT REFERENCES profiles(id),
      action TEXT NOT NULL,
      target_user_id TEXT REFERENCES profiles(id),
      metadata TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);

  const hasInitialMigration = sqlite
    .prepare('SELECT version FROM schema_migrations WHERE version = 1')
    .get();
  if (!hasInitialMigration) {
    sqlite
      .prepare('INSERT INTO schema_migrations (version, name) VALUES (?, ?)')
      .run(1, '001_foundation_service_and_iam_core');
  }

  function runTransaction<T>(fn: () => T): T {
    sqlite.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      sqlite.exec('COMMIT');
      return result;
    } catch (err) {
      sqlite.exec('ROLLBACK');
      throw err;
    }
  }

  function getTelemetry(): DatabaseTelemetry {
    let sizeBytes = 0;
    for (const suffix of ['', '-wal', '-shm']) {
      const target = `${dbPath}${suffix}`;
      if (fs.existsSync(target)) {
        sizeBytes += fs.statSync(target).size;
      }
    }

    const journalRow = sqlite.prepare('PRAGMA journal_mode').get() as { journal_mode?: string } | undefined;
    const mmapRow = sqlite.prepare('PRAGMA mmap_size').get() as { mmap_size?: number } | undefined;
    const tablesRow = sqlite
      .prepare("SELECT COUNT(*) AS count FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
      .get() as { count: number };
    const superAdminRow = sqlite
      .prepare("SELECT COUNT(*) AS count FROM profiles WHERE platform_role = 'super_admin' AND status = 'active'")
      .get() as { count: number };

    return {
      path: dbPath,
      sizeBytes,
      journalMode: String(journalRow?.journal_mode ?? 'wal').toUpperCase(),
      mmapBytes: Number(mmapRow?.mmap_size ?? MMAP_BYTES),
      tablesCount: Number(tablesRow?.count ?? 0),
      bootstrappedSuperAdmin: Number(superAdminRow?.count ?? 0) > 0,
    };
  }

  function close(): void {
    try {
      sqlite.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    } catch {
      // Ignore checkpoint error if already closing
    }
    sqlite.close();
  }

  return {
    sqlite,
    dbPath,
    dataDir,
    mediaDir,
    backupsDir,
    runTransaction,
    getTelemetry,
    close,
  };
}
