import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { DatabaseTelemetry } from '../shared/types.js';

const MMAP_BYTES = 512 * 1024 * 1024; // 512 MB RAM memory-mapped I/O for sub-ms queries
export const OLD_DRAGON_TEMPLATE_ID = 'preset_old_dragon';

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

interface PresetFieldSeed {
  section: string;
  fieldKey: string;
  label: string;
  fieldType: 'number' | 'resource_bar' | 'text' | 'list' | 'formula';
  formulaExpr: string | null;
  defaultValue: Record<string, unknown>;
  config: Record<string, unknown>;
  isMovementStat?: boolean;
  isHpStat?: boolean;
}

const OLD_DRAGON_FIELDS: PresetFieldSeed[] = [
  {
    section: 'Identidade',
    fieldKey: 'raca',
    label: 'Raça',
    fieldType: 'text',
    formulaExpr: null,
    defaultValue: { text: 'Humano' },
    config: {},
  },
  {
    section: 'Identidade',
    fieldKey: 'classe',
    label: 'Classe',
    fieldType: 'text',
    formulaExpr: null,
    defaultValue: { text: 'Guerreiro' },
    config: {},
  },
  {
    section: 'Identidade',
    fieldKey: 'nivel',
    label: 'Nível',
    fieldType: 'number',
    formulaExpr: null,
    defaultValue: { value: 1 },
    config: { min: 1, max: 20 },
  },
  {
    section: 'Atributos',
    fieldKey: 'for',
    label: 'Força (FOR)',
    fieldType: 'number',
    formulaExpr: null,
    defaultValue: { value: 10 },
    config: { min: 1, max: 30, helperText: 'mod = floor((FOR - 10) / 2)' },
  },
  {
    section: 'Atributos',
    fieldKey: 'des',
    label: 'Destreza (DES)',
    fieldType: 'number',
    formulaExpr: null,
    defaultValue: { value: 10 },
    config: { min: 1, max: 30, helperText: 'mod = floor((DES - 10) / 2)' },
  },
  {
    section: 'Atributos',
    fieldKey: 'con',
    label: 'Constituição (CON)',
    fieldType: 'number',
    formulaExpr: null,
    defaultValue: { value: 10 },
    config: { min: 1, max: 30, helperText: 'mod = floor((CON - 10) / 2)' },
  },
  {
    section: 'Atributos',
    fieldKey: 'int',
    label: 'Inteligência (INT)',
    fieldType: 'number',
    formulaExpr: null,
    defaultValue: { value: 10 },
    config: { min: 1, max: 30, helperText: 'mod = floor((INT - 10) / 2)' },
  },
  {
    section: 'Atributos',
    fieldKey: 'sab',
    label: 'Sabedoria (SAB)',
    fieldType: 'number',
    formulaExpr: null,
    defaultValue: { value: 10 },
    config: { min: 1, max: 30, helperText: 'mod = floor((SAB - 10) / 2)' },
  },
  {
    section: 'Atributos',
    fieldKey: 'car',
    label: 'Carisma (CAR)',
    fieldType: 'number',
    formulaExpr: null,
    defaultValue: { value: 10 },
    config: { min: 1, max: 30, helperText: 'mod = floor((CAR - 10) / 2)' },
  },
  {
    section: 'Combate',
    fieldKey: 'pv',
    label: 'Pontos de Vida (PV)',
    fieldType: 'resource_bar',
    formulaExpr: null,
    defaultValue: { current: 10, max: 10 },
    config: { barColor: 'emerald' },
    isHpStat: true,
  },
  {
    section: 'Combate',
    fieldKey: 'armadura_bonus',
    label: 'Bônus Armadura/Escudo',
    fieldType: 'number',
    formulaExpr: null,
    defaultValue: { value: 0 },
    config: { min: -10, max: 20 },
  },
  {
    section: 'Combate',
    fieldKey: 'ca',
    label: 'Classe de Armadura (CA)',
    fieldType: 'formula',
    formulaExpr: '10 + mod(des) + armadura_bonus',
    defaultValue: { cached_value: 10 },
    config: {},
  },
  {
    section: 'Combate',
    fieldKey: 'ba',
    label: 'Base de Ataque (BA)',
    fieldType: 'number',
    formulaExpr: null,
    defaultValue: { value: 1 },
    config: {},
  },
  {
    section: 'Combate',
    fieldKey: 'jp',
    label: 'Jogada de Proteção (JP)',
    fieldType: 'number',
    formulaExpr: null,
    defaultValue: { value: 15 },
    config: {},
  },
  {
    section: 'Movimento',
    fieldKey: 'mov',
    label: 'Movimento',
    fieldType: 'number',
    formulaExpr: null,
    defaultValue: { value: 9 },
    config: { unit: 'm', min: 0, max: 60 },
    isMovementStat: true,
  },
  {
    section: 'Carga & Recursos',
    fieldKey: 'moedas',
    label: 'Moedas de Ouro (PO)',
    fieldType: 'number',
    formulaExpr: null,
    defaultValue: { value: 0 },
    config: { unit: 'PO', min: 0 },
  },
  {
    section: 'Carga & Recursos',
    fieldKey: 'habilidades',
    label: 'Habilidades e Talentos',
    fieldType: 'list',
    formulaExpr: null,
    defaultValue: { items: [] },
    config: {},
  },
];

export function initDatabase(customDataDir?: string): RpgDeskDatabase {
  const dataDir = path.resolve(
    customDataDir ?? process.env.RPG_DESK_DATA_DIR ?? path.join(process.cwd(), 'data')
  );
  const mediaDir = path.join(dataDir, 'media');
  const backupsDir = path.join(dataDir, 'backups');

  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(mediaDir, { recursive: true });
  fs.mkdirSync(backupsDir, { recursive: true });

  const dbPath = path.join(dataDir, 'rpgdesk.db');
  const sqlite = new DatabaseSync(dbPath);

  sqlite.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;
    PRAGMA temp_store = MEMORY;
    PRAGMA cache_size = -65536;
    PRAGMA mmap_size = ${MMAP_BYTES};
  `);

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

  // Migration 001: Core IAM & App Settings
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
      actor_id TEXT REFERENCES profiles(id) ON DELETE SET NULL,
      action TEXT NOT NULL,
      target_user_id TEXT REFERENCES profiles(id) ON DELETE SET NULL,
      metadata TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);

  const hasMig1 = sqlite.prepare('SELECT version FROM schema_migrations WHERE version = 1').get();
  if (!hasMig1) {
    sqlite
      .prepare('INSERT INTO schema_migrations (version, name) VALUES (?, ?)')
      .run(1, '001_foundation_service_and_iam_core');
  }

  // Migration 002: Full Stage 1 Schema (Sessions, Role Requests, Campaigns, Governance, Templates, Creatures, Inventory)
  const hasMig2 = sqlite.prepare('SELECT version FROM schema_migrations WHERE version = 2').get();
  if (!hasMig2) {
    runTransaction(() => {
      sqlite.exec(`
        CREATE TABLE IF NOT EXISTS auth_sessions (
          token_hash TEXT PRIMARY KEY,
          user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
          user_agent TEXT,
          ip_address TEXT,
          expires_at TEXT NOT NULL,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );

        CREATE TABLE IF NOT EXISTS iam_role_requests (
          id TEXT PRIMARY KEY,
          requester_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
          requested_role TEXT NOT NULL DEFAULT 'admin' CHECK (requested_role IN ('admin')),
          justification TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
          reviewed_by TEXT REFERENCES profiles(id) ON DELETE SET NULL,
          review_notes TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          reviewed_at TEXT
        );

        CREATE TABLE IF NOT EXISTS campaigns (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          description TEXT NOT NULL DEFAULT '',
          system_name TEXT NOT NULL DEFAULT 'Old Dragon',
          lore_notes TEXT NOT NULL DEFAULT '',
          cover_image_url TEXT,
          owner_id TEXT NOT NULL REFERENCES profiles(id),
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );

        CREATE TABLE IF NOT EXISTS campaign_members (
          id TEXT PRIMARY KEY,
          campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
          user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
          role TEXT NOT NULL CHECK (role IN ('gm', 'co_gm', 'player')),
          status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'left', 'removed')),
          joined_at TEXT NOT NULL DEFAULT (datetime('now')),
          left_at TEXT,
          UNIQUE(campaign_id, user_id)
        );

        CREATE TABLE IF NOT EXISTS campaign_invites (
          id TEXT PRIMARY KEY,
          campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
          token TEXT NOT NULL UNIQUE,
          invited_email TEXT,
          invited_user_id TEXT REFERENCES profiles(id) ON DELETE CASCADE,
          proposed_role TEXT NOT NULL CHECK (proposed_role IN ('gm', 'co_gm', 'player')),
          created_by TEXT NOT NULL REFERENCES profiles(id),
          approved_by_gm_id TEXT REFERENCES profiles(id),
          status TEXT NOT NULL CHECK (status IN ('pending_gm_approval', 'pending_invitee', 'accepted', 'rejected', 'revoked')),
          expires_at TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );

        CREATE TABLE IF NOT EXISTS campaign_role_requests (
          id TEXT PRIMARY KEY,
          campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
          target_user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
          requested_role TEXT NOT NULL CHECK (requested_role IN ('gm', 'co_gm', 'player')),
          requested_by TEXT NOT NULL REFERENCES profiles(id),
          requires_gm_approval INTEGER NOT NULL DEFAULT 1,
          requires_owner_approval INTEGER NOT NULL DEFAULT 0,
          gm_approved_by TEXT REFERENCES profiles(id),
          owner_approved_by TEXT REFERENCES profiles(id),
          target_accepted INTEGER NOT NULL DEFAULT 0,
          status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled')),
          reason TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );

        CREATE TABLE IF NOT EXISTS campaign_membership_audit (
          id TEXT PRIMARY KEY,
          campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
          actor_id TEXT NOT NULL REFERENCES profiles(id),
          target_user_id TEXT NOT NULL REFERENCES profiles(id),
          event_type TEXT NOT NULL CHECK (event_type IN ('created', 'invited', 'joined', 'left', 'role_changed', 'consent_approved')),
          old_role TEXT,
          new_role TEXT,
          notes TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );

        CREATE TABLE IF NOT EXISTS rule_templates (
          id TEXT PRIMARY KEY,
          campaign_id TEXT REFERENCES campaigns(id) ON DELETE CASCADE,
          name TEXT NOT NULL,
          description TEXT NOT NULL DEFAULT '',
          is_system_preset INTEGER NOT NULL DEFAULT 0,
          created_by TEXT REFERENCES profiles(id) ON DELETE SET NULL,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );

        CREATE TABLE IF NOT EXISTS template_fields (
          id TEXT PRIMARY KEY,
          template_id TEXT NOT NULL REFERENCES rule_templates(id) ON DELETE CASCADE,
          section TEXT NOT NULL,
          field_key TEXT NOT NULL,
          label TEXT NOT NULL,
          field_type TEXT NOT NULL CHECK (field_type IN ('number', 'resource_bar', 'text', 'list', 'formula')),
          formula_expr TEXT,
          default_value TEXT NOT NULL DEFAULT '{}',
          config TEXT NOT NULL DEFAULT '{}',
          is_movement_stat INTEGER NOT NULL DEFAULT 0,
          is_hp_stat INTEGER NOT NULL DEFAULT 0,
          display_order INTEGER NOT NULL DEFAULT 0,
          UNIQUE(template_id, field_key)
        );

        CREATE TABLE IF NOT EXISTS adventures (
          id TEXT PRIMARY KEY,
          campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
          name TEXT NOT NULL,
          description TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'archived')),
          source_template_id TEXT REFERENCES rule_templates(id) ON DELETE SET NULL,
          current_tick INTEGER NOT NULL DEFAULT 0,
          clock_scale TEXT NOT NULL DEFAULT 'exploration_minutes' CHECK (clock_scale IN ('combat_seconds', 'exploration_minutes', 'social_hours', 'travel_days')),
          seconds_per_step INTEGER NOT NULL DEFAULT 600,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );

        CREATE TABLE IF NOT EXISTS adventure_sheet_fields (
          id TEXT PRIMARY KEY,
          adventure_id TEXT NOT NULL REFERENCES adventures(id) ON DELETE CASCADE,
          section TEXT NOT NULL,
          field_key TEXT NOT NULL,
          label TEXT NOT NULL,
          field_type TEXT NOT NULL CHECK (field_type IN ('number', 'resource_bar', 'text', 'list', 'formula')),
          formula_expr TEXT,
          default_value TEXT NOT NULL DEFAULT '{}',
          config TEXT NOT NULL DEFAULT '{}',
          is_movement_stat INTEGER NOT NULL DEFAULT 0,
          is_hp_stat INTEGER NOT NULL DEFAULT 0,
          visibility_scope TEXT NOT NULL DEFAULT 'public' CHECK (visibility_scope IN ('gm_only', 'public')),
          display_order INTEGER NOT NULL DEFAULT 0,
          UNIQUE(adventure_id, field_key)
        );

        CREATE TABLE IF NOT EXISTS entity_visibility_grants (
          id TEXT PRIMARY KEY,
          adventure_id TEXT NOT NULL REFERENCES adventures(id) ON DELETE CASCADE,
          entity_type TEXT NOT NULL CHECK (entity_type IN ('creature', 'item', 'map_pin', 'interaction', 'mural_post', 'session_log')),
          entity_id TEXT NOT NULL,
          user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
          granted_by TEXT NOT NULL REFERENCES profiles(id),
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          UNIQUE(entity_type, entity_id, user_id)
        );

        CREATE TABLE IF NOT EXISTS creatures (
          id TEXT PRIMARY KEY,
          adventure_id TEXT NOT NULL REFERENCES adventures(id) ON DELETE CASCADE,
          kind TEXT NOT NULL CHECK (kind IN ('pc', 'npc', 'monster_template', 'monster_instance', 'companion')),
          source_creature_id TEXT REFERENCES creatures(id) ON DELETE SET NULL,
          name TEXT NOT NULL,
          avatar_url TEXT,
          biography TEXT NOT NULL DEFAULT '',
          size_category TEXT NOT NULL DEFAULT 'medium' CHECK (size_category IN ('tiny', 'small', 'medium', 'large', 'huge', 'gargantuan')),
          senses TEXT NOT NULL DEFAULT '{"normalMeters":18,"infravisionMeters":0}',
          owner_user_id TEXT REFERENCES profiles(id) ON DELETE SET NULL,
          controller_user_id TEXT REFERENCES profiles(id) ON DELETE SET NULL,
          visibility_scope TEXT NOT NULL DEFAULT 'public' CHECK (visibility_scope IN ('gm_only', 'public', 'restricted')),
          is_archived INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );

        CREATE TABLE IF NOT EXISTS creature_field_values (
          id TEXT PRIMARY KEY,
          creature_id TEXT NOT NULL REFERENCES creatures(id) ON DELETE CASCADE,
          field_id TEXT NOT NULL REFERENCES adventure_sheet_fields(id) ON DELETE CASCADE,
          value_json TEXT NOT NULL,
          updated_at TEXT NOT NULL DEFAULT (datetime('now')),
          UNIQUE(creature_id, field_id)
        );

        CREATE TABLE IF NOT EXISTS creature_links (
          id TEXT PRIMARY KEY,
          adventure_id TEXT NOT NULL REFERENCES adventures(id) ON DELETE CASCADE,
          parent_creature_id TEXT NOT NULL REFERENCES creatures(id) ON DELETE CASCADE,
          child_creature_id TEXT NOT NULL REFERENCES creatures(id) ON DELETE CASCADE,
          link_type TEXT NOT NULL CHECK (link_type IN ('permanent', 'temporary')),
          previous_controller_user_id TEXT REFERENCES profiles(id) ON DELETE SET NULL,
          is_mounted INTEGER NOT NULL DEFAULT 0,
          effect_id TEXT,
          is_active INTEGER NOT NULL DEFAULT 1,
          notes TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );

        CREATE TABLE IF NOT EXISTS map_pins (
          id TEXT PRIMARY KEY,
          adventure_id TEXT NOT NULL REFERENCES adventures(id) ON DELETE CASCADE,
          map_id TEXT,
          title TEXT NOT NULL,
          description TEXT NOT NULL DEFAULT '',
          pin_type TEXT NOT NULL DEFAULT 'loot_container' CHECK (pin_type IN ('location', 'loot_container', 'note', 'portal')),
          x_pct REAL NOT NULL DEFAULT 50,
          y_pct REAL NOT NULL DEFAULT 50,
          icon TEXT NOT NULL DEFAULT 'chest',
          color TEXT NOT NULL DEFAULT '#f59e0b',
          linked_map_id TEXT,
          visibility_scope TEXT NOT NULL DEFAULT 'gm_only' CHECK (visibility_scope IN ('gm_only', 'public', 'restricted')),
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );

        CREATE TABLE IF NOT EXISTS items (
          id TEXT PRIMARY KEY,
          adventure_id TEXT NOT NULL REFERENCES adventures(id) ON DELETE CASCADE,
          name TEXT NOT NULL,
          description TEXT NOT NULL DEFAULT '',
          image_url TEXT,
          quantity INTEGER NOT NULL DEFAULT 1 CHECK (quantity >= 0),
          properties TEXT NOT NULL DEFAULT '{}',
          is_light_source INTEGER NOT NULL DEFAULT 0,
          light_config TEXT,
          container_type TEXT NOT NULL CHECK (container_type IN ('creature', 'map_pin', 'lost_destroyed')),
          container_creature_id TEXT REFERENCES creatures(id) ON DELETE SET NULL,
          container_pin_id TEXT REFERENCES map_pins(id) ON DELETE SET NULL,
          lost_reason TEXT,
          is_equipped INTEGER NOT NULL DEFAULT 0,
          visibility_scope TEXT NOT NULL DEFAULT 'public' CHECK (visibility_scope IN ('gm_only', 'public', 'restricted')),
          created_by TEXT NOT NULL REFERENCES profiles(id),
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          CHECK (
            (container_type = 'creature' AND container_creature_id IS NOT NULL AND container_pin_id IS NULL) OR
            (container_type = 'map_pin' AND container_pin_id IS NOT NULL AND container_creature_id IS NULL) OR
            (container_type = 'lost_destroyed' AND container_creature_id IS NULL AND container_pin_id IS NULL)
          )
        );

        CREATE TABLE IF NOT EXISTS item_history (
          id TEXT PRIMARY KEY,
          item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
          adventure_id TEXT NOT NULL REFERENCES adventures(id) ON DELETE CASCADE,
          session_id TEXT,
          event_type TEXT NOT NULL CHECK (event_type IN ('created', 'transferred', 'dropped', 'picked_up', 'bought', 'sold', 'stolen', 'lost', 'destroyed')),
          from_container_type TEXT,
          from_entity_id TEXT,
          from_label TEXT,
          to_container_type TEXT,
          to_entity_id TEXT,
          to_label TEXT,
          actor_user_id TEXT NOT NULL REFERENCES profiles(id),
          notes TEXT,
          in_game_tick INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );

        -- Performance Indexes per 02-modelo-dados.md
        CREATE INDEX IF NOT EXISTS idx_auth_sessions_user ON auth_sessions(user_id, expires_at);
        CREATE INDEX IF NOT EXISTS idx_campaign_members_lookup ON campaign_members(campaign_id, user_id, status);
        CREATE INDEX IF NOT EXISTS idx_visibility_grants_lookup ON entity_visibility_grants(entity_type, entity_id, user_id);
        CREATE INDEX IF NOT EXISTS idx_creature_field_values_lookup ON creature_field_values(creature_id, field_id);
        CREATE INDEX IF NOT EXISTS idx_items_container ON items(adventure_id, container_type, container_creature_id);
        CREATE INDEX IF NOT EXISTS idx_item_history_item ON item_history(item_id, created_at DESC);
      `);

      sqlite
        .prepare('INSERT INTO schema_migrations (version, name) VALUES (?, ?)')
        .run(2, '002_etapa1_iam_campaigns_sheets_inventory');
    });
  }

  // Idempotent Seed: Official Old Dragon System Preset
  const existingPreset = sqlite
    .prepare('SELECT id FROM rule_templates WHERE id = ?')
    .get(OLD_DRAGON_TEMPLATE_ID);

  if (!existingPreset) {
    runTransaction(() => {
      sqlite
        .prepare(
          `INSERT INTO rule_templates (id, campaign_id, name, description, is_system_preset, created_by)
           VALUES (?, NULL, ?, ?, 1, NULL)`
        )
        .run(
          OLD_DRAGON_TEMPLATE_ID,
          'Old Dragon (Clássico)',
          'Preset oficial de referência com FOR, DES, CON, INT, SAB, CAR, PV, CA automática por fórmula, BA, JP, Movimento, Moedas e Habilidades.'
        );

      const insertField = sqlite.prepare(`
        INSERT INTO template_fields (
          id, template_id, section, field_key, label, field_type, formula_expr,
          default_value, config, is_movement_stat, is_hp_stat, display_order
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);

      OLD_DRAGON_FIELDS.forEach((f, idx) => {
        insertField.run(
          `od_field_${f.fieldKey}`,
          OLD_DRAGON_TEMPLATE_ID,
          f.section,
          f.fieldKey,
          f.label,
          f.fieldType,
          f.formulaExpr,
          JSON.stringify(f.defaultValue),
          JSON.stringify(f.config),
          f.isMovementStat ? 1 : 0,
          f.isHpStat ? 1 : 0,
          idx + 1
        );
      });
    });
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
