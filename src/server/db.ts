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

  // Migration 003: Stage 2 (Sessions, Mural, Chronicle, Weather/Effects, Turn Locks, Summaries, Memories, Interactions, Roll Requests)
  const hasMig3 = sqlite.prepare('SELECT version FROM schema_migrations WHERE version = 3').get();
  if (!hasMig3) {
    runTransaction(() => {
      sqlite.exec(`
        CREATE TABLE IF NOT EXISTS sessions (
          id TEXT PRIMARY KEY,
          adventure_id TEXT NOT NULL REFERENCES adventures(id) ON DELETE CASCADE,
          session_number INTEGER NOT NULL DEFAULT 1,
          title TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'live' CHECK (status IN ('planned', 'live', 'ended')),
          in_game_start_tick INTEGER NOT NULL DEFAULT 0,
          in_game_end_tick INTEGER,
          chronicle_summary TEXT NOT NULL DEFAULT '',
          started_at TEXT,
          ended_at TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );

        CREATE TABLE IF NOT EXISTS session_logs (
          id TEXT PRIMARY KEY,
          adventure_id TEXT NOT NULL REFERENCES adventures(id) ON DELETE CASCADE,
          session_id TEXT REFERENCES sessions(id) ON DELETE SET NULL,
          channel TEXT NOT NULL CHECK (channel IN ('narrative', 'dice_log', 'system')),
          author_user_id TEXT NOT NULL REFERENCES profiles(id),
          creature_id TEXT REFERENCES creatures(id) ON DELETE SET NULL,
          content TEXT NOT NULL,
          payload TEXT,
          in_game_tick INTEGER NOT NULL DEFAULT 0,
          visibility_scope TEXT NOT NULL DEFAULT 'public' CHECK (visibility_scope IN ('gm_only', 'public', 'restricted')),
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );

        CREATE TABLE IF NOT EXISTS mural_posts (
          id TEXT PRIMARY KEY,
          adventure_id TEXT NOT NULL REFERENCES adventures(id) ON DELETE CASCADE,
          post_type TEXT NOT NULL CHECK (post_type IN ('scene_image', 'shared_item', 'house_rule', 'announcement')),
          title TEXT NOT NULL,
          content TEXT NOT NULL DEFAULT '',
          image_url TEXT,
          linked_item_id TEXT REFERENCES items(id) ON DELETE SET NULL,
          is_pinned INTEGER NOT NULL DEFAULT 0,
          visibility_scope TEXT NOT NULL DEFAULT 'public' CHECK (visibility_scope IN ('gm_only', 'public', 'restricted')),
          author_user_id TEXT NOT NULL REFERENCES profiles(id),
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );

        CREATE TABLE IF NOT EXISTS modifier_presets (
          id TEXT PRIMARY KEY,
          adventure_id TEXT REFERENCES adventures(id) ON DELETE CASCADE,
          name TEXT NOT NULL,
          category TEXT NOT NULL CHECK (category IN ('weather', 'terrain', 'buff', 'debuff', 'status')),
          description TEXT NOT NULL DEFAULT '',
          default_stat_modifiers TEXT NOT NULL DEFAULT '[]',
          default_action_modifiers TEXT NOT NULL DEFAULT '{}',
          is_system_preset INTEGER NOT NULL DEFAULT 0,
          created_by TEXT REFERENCES profiles(id) ON DELETE SET NULL,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );

        CREATE TABLE IF NOT EXISTS environment_states (
          id TEXT PRIMARY KEY,
          adventure_id TEXT NOT NULL REFERENCES adventures(id) ON DELETE CASCADE,
          map_id TEXT,
          preset_id TEXT REFERENCES modifier_presets(id) ON DELETE SET NULL,
          name TEXT NOT NULL,
          category TEXT NOT NULL CHECK (category IN ('weather', 'terrain', 'ambient')),
          description TEXT NOT NULL DEFAULT '',
          default_stat_modifiers TEXT NOT NULL DEFAULT '[]',
          default_action_modifiers TEXT NOT NULL DEFAULT '{}',
          is_mandatory INTEGER NOT NULL DEFAULT 1,
          is_active INTEGER NOT NULL DEFAULT 1,
          visibility_scope TEXT NOT NULL DEFAULT 'public' CHECK (visibility_scope IN ('gm_only', 'public', 'restricted')),
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );

        CREATE TABLE IF NOT EXISTS active_effects (
          id TEXT PRIMARY KEY,
          adventure_id TEXT NOT NULL REFERENCES adventures(id) ON DELETE CASCADE,
          name TEXT NOT NULL,
          description TEXT NOT NULL DEFAULT '',
          category TEXT NOT NULL CHECK (category IN ('weather', 'terrain', 'buff', 'debuff', 'condition', 'light', 'control')),
          target_type TEXT NOT NULL CHECK (target_type IN ('creature', 'creature_link', 'map_light', 'item')),
          target_id TEXT NOT NULL,
          source_environment_id TEXT REFERENCES environment_states(id) ON DELETE CASCADE,
          preset_id TEXT REFERENCES modifier_presets(id) ON DELETE SET NULL,
          stat_modifiers TEXT NOT NULL DEFAULT '[]',
          action_modifiers TEXT NOT NULL DEFAULT '{}',
          duration_type TEXT NOT NULL DEFAULT 'unlimited' CHECK (duration_type IN ('finite', 'unlimited')),
          duration_ticks INTEGER,
          started_at_tick INTEGER NOT NULL DEFAULT 0,
          expires_at_tick INTEGER,
          status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'expired', 'removed_manually')),
          ended_reason TEXT,
          visibility_scope TEXT NOT NULL DEFAULT 'public' CHECK (visibility_scope IN ('gm_only', 'public', 'restricted')),
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );

        CREATE TABLE IF NOT EXISTS turn_locks (
          id TEXT PRIMARY KEY,
          adventure_id TEXT NOT NULL REFERENCES adventures(id) ON DELETE CASCADE,
          creature_id TEXT NOT NULL REFERENCES creatures(id) ON DELETE CASCADE,
          title TEXT NOT NULL,
          player_visible_status TEXT NOT NULL,
          gm_notes TEXT,
          pending_outcome_text TEXT,
          total_turns INTEGER NOT NULL CHECK (total_turns >= 1),
          completed_turns INTEGER NOT NULL DEFAULT 0,
          bound_clock_scale TEXT,
          locks_map_movement INTEGER NOT NULL DEFAULT 1,
          locks_actions INTEGER NOT NULL DEFAULT 1,
          status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'ready_to_reveal', 'completed', 'cancelled')),
          outcome_revealed INTEGER NOT NULL DEFAULT 0,
          created_by TEXT NOT NULL REFERENCES profiles(id),
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          completed_at TEXT
        );

        CREATE TABLE IF NOT EXISTS turn_summaries (
          id TEXT PRIMARY KEY,
          adventure_id TEXT NOT NULL REFERENCES adventures(id) ON DELETE CASCADE,
          session_id TEXT REFERENCES sessions(id) ON DELETE SET NULL,
          steps_advanced INTEGER NOT NULL,
          from_tick INTEGER NOT NULL,
          to_tick INTEGER NOT NULL,
          clock_scale TEXT NOT NULL,
          summary_payload TEXT NOT NULL DEFAULT '{}',
          gm_narrative_note TEXT,
          confirmed_by TEXT NOT NULL REFERENCES profiles(id),
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );

        CREATE TABLE IF NOT EXISTS memories (
          id TEXT PRIMARY KEY,
          adventure_id TEXT NOT NULL REFERENCES adventures(id) ON DELETE CASCADE,
          creature_id TEXT NOT NULL REFERENCES creatures(id) ON DELETE CASCADE,
          source_type TEXT NOT NULL CHECK (source_type IN ('item_shared', 'item_lost', 'interaction', 'manual')),
          source_id TEXT,
          title TEXT NOT NULL,
          original_content TEXT NOT NULL,
          original_image_url TEXT,
          degraded_summary TEXT,
          decay_half_life_ticks INTEGER,
          created_at_tick INTEGER NOT NULL DEFAULT 0,
          last_refreshed_tick INTEGER NOT NULL DEFAULT 0,
          manual_fidelity_override INTEGER CHECK (manual_fidelity_override IS NULL OR (manual_fidelity_override >= 0 AND manual_fidelity_override <= 100)),
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );

        CREATE TABLE IF NOT EXISTS interactions (
          id TEXT PRIMARY KEY,
          adventure_id TEXT NOT NULL REFERENCES adventures(id) ON DELETE CASCADE,
          session_id TEXT REFERENCES sessions(id) ON DELETE SET NULL,
          title TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'closed')),
          visibility_scope TEXT NOT NULL DEFAULT 'public' CHECK (visibility_scope IN ('gm_only', 'public', 'restricted')),
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );

        CREATE TABLE IF NOT EXISTS interaction_participants (
          id TEXT PRIMARY KEY,
          interaction_id TEXT NOT NULL REFERENCES interactions(id) ON DELETE CASCADE,
          creature_id TEXT REFERENCES creatures(id) ON DELETE CASCADE,
          user_id TEXT REFERENCES profiles(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS interaction_messages (
          id TEXT PRIMARY KEY,
          interaction_id TEXT NOT NULL REFERENCES interactions(id) ON DELETE CASCADE,
          sender_user_id TEXT NOT NULL REFERENCES profiles(id),
          impersonated_creature_id TEXT REFERENCES creatures(id) ON DELETE SET NULL,
          message_type TEXT NOT NULL CHECK (message_type IN ('dialogue', 'trade', 'memory_saved', 'system')),
          content TEXT NOT NULL,
          trade_payload TEXT,
          in_game_tick INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );

        CREATE TABLE IF NOT EXISTS custom_actions (
          id TEXT PRIMARY KEY,
          adventure_id TEXT NOT NULL REFERENCES adventures(id) ON DELETE CASCADE,
          creature_id TEXT REFERENCES creatures(id) ON DELETE CASCADE,
          name TEXT NOT NULL,
          action_category TEXT NOT NULL CHECK (action_category IN ('combat', 'movement', 'investigation', 'interaction', 'perception', 'general')),
          prompt_description TEXT NOT NULL DEFAULT '',
          dice_formula TEXT NOT NULL DEFAULT '1d20',
          random_table TEXT NOT NULL DEFAULT '[]',
          created_by TEXT NOT NULL REFERENCES profiles(id),
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );

        CREATE TABLE IF NOT EXISTS roll_requests (
          id TEXT PRIMARY KEY,
          adventure_id TEXT NOT NULL REFERENCES adventures(id) ON DELETE CASCADE,
          session_id TEXT REFERENCES sessions(id) ON DELETE SET NULL,
          target_user_id TEXT NOT NULL REFERENCES profiles(id),
          target_creature_id TEXT REFERENCES creatures(id) ON DELETE SET NULL,
          action_id TEXT REFERENCES custom_actions(id) ON DELETE SET NULL,
          action_category TEXT NOT NULL CHECK (action_category IN ('combat', 'movement', 'investigation', 'interaction', 'perception', 'general')),
          prompt_text TEXT NOT NULL,
          dice_formula TEXT NOT NULL DEFAULT '1d20',
          random_table TEXT NOT NULL DEFAULT '[]',
          status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'completed', 'cancelled')),
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );

        CREATE INDEX IF NOT EXISTS idx_active_effects_lookup ON active_effects(adventure_id, status, expires_at_tick);
        CREATE INDEX IF NOT EXISTS idx_session_logs_lookup ON session_logs(adventure_id, channel, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_memories_creature ON memories(creature_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_turn_locks_adventure ON turn_locks(adventure_id, status);
        CREATE INDEX IF NOT EXISTS idx_roll_requests_target ON roll_requests(adventure_id, target_user_id, status);
      `);

      // Seed Official Weather, Terrain & Buff/Debuff System Presets
      const insPreset = sqlite.prepare(`
        INSERT OR IGNORE INTO modifier_presets (
          id, adventure_id, name, category, description,
          default_stat_modifiers, default_action_modifiers, is_system_preset
        ) VALUES (?, NULL, ?, ?, ?, ?, ?, 1)
      `);

      const systemPresets = [
        {
          id: 'mod_frio_intenso',
          name: 'Frio Intenso (Caminho Gelado)',
          category: 'weather',
          description: 'Vento cortante e piso congelado; reduz deslocamento e dificulta precisão.',
          stats: [{ fieldKey: 'mov', op: 'add', value: -3 }],
          actions: { movement: -2, investigation: -2, combat: -1 },
        },
        {
          id: 'mod_terreno_ruim',
          name: 'Terreno Ruim / Lamaçal',
          category: 'terrain',
          description: 'Lama funda, escombros ou neve espessa que reduz o deslocamento.',
          stats: [{ fieldKey: 'mov', op: 'add', value: -3 }],
          actions: { movement: -2 },
        },
        {
          id: 'mod_neblina_densa',
          name: 'Neblina Densa',
          category: 'weather',
          description: 'Visibilidade reduzida severamente para percepção, busca e ataques distantes.',
          stats: [],
          actions: { perception: -3, investigation: -2, combat: -1 },
        },
        {
          id: 'mod_solo_sagrado',
          name: 'Solo Sagrado / Consagrado',
          category: 'terrain',
          description: 'Energia protetora que fortalece aliados em combate e interações solenes.',
          stats: [],
          actions: { combat: 1, interaction: 1 },
        },
        {
          id: 'mod_bencao',
          name: 'Bênção / Moral Elevada',
          category: 'buff',
          description: 'Bônus temporário em testes de combate e ações gerais.',
          stats: [],
          actions: { combat: 1, general: 1 },
        },
        {
          id: 'mod_exausto',
          name: 'Exaustão / Fadiga',
          category: 'debuff',
          description: 'Cansaço acumulado reduzindo movimento e eficiência geral.',
          stats: [{ fieldKey: 'mov', op: 'add', value: -2 }],
          actions: { combat: -2, movement: -2, perception: -1 },
        },
      ];

      for (const p of systemPresets) {
        insPreset.run(
          p.id,
          p.name,
          p.category,
          p.description,
          JSON.stringify(p.stats),
          JSON.stringify(p.actions)
        );
      }

      sqlite
        .prepare('INSERT INTO schema_migrations (version, name) VALUES (?, ?)')
        .run(3, '003_etapa2_session_clock_weather_memories_dice');
    });
  }

  // Migration 004: Stage 3 (Multi-Perspective Macro & Tactical Maps, Grid Calibration, Cell Overrides, Walls/Doors, Tokens, Mounts, Lights, Spatial Memory & Initiative)
  const hasMig4 = sqlite.prepare('SELECT version FROM schema_migrations WHERE version = 4').get();
  if (!hasMig4) {
    runTransaction(() => {
      sqlite.exec(`
        CREATE TABLE IF NOT EXISTS maps (
          id TEXT PRIMARY KEY,
          adventure_id TEXT NOT NULL REFERENCES adventures(id) ON DELETE CASCADE,
          name TEXT NOT NULL,
          map_type TEXT NOT NULL CHECK (map_type IN ('macro', 'tactical')),
          image_url TEXT,
          width_px INTEGER NOT NULL DEFAULT 1440,
          height_px INTEGER NOT NULL DEFAULT 960,
          grid_size_px REAL NOT NULL DEFAULT 60,
          grid_offset_x_px REAL NOT NULL DEFAULT 0,
          grid_offset_y_px REAL NOT NULL DEFAULT 0,
          grid_cols INTEGER NOT NULL DEFAULT 24,
          grid_rows INTEGER NOT NULL DEFAULT 16,
          grid_style TEXT NOT NULL DEFAULT '{"color":"#f59e0b","opacity":0.32,"visible":true}',
          meters_per_cell REAL NOT NULL DEFAULT 1.5,
          occupation_mode TEXT NOT NULL DEFAULT 'blocked' CHECK (occupation_mode IN ('blocked', 'free')),
          ambient_light TEXT NOT NULL DEFAULT 'bright' CHECK (ambient_light IN ('bright', 'dim', 'dark')),
          is_active_scene INTEGER NOT NULL DEFAULT 0,
          visibility_scope TEXT NOT NULL DEFAULT 'public' CHECK (visibility_scope IN ('gm_only', 'public', 'restricted')),
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );

        CREATE TABLE IF NOT EXISTS map_visibility_grants (
          map_id TEXT NOT NULL REFERENCES maps(id) ON DELETE CASCADE,
          user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
          PRIMARY KEY (map_id, user_id)
        );

        CREATE TABLE IF NOT EXISTS map_cell_overrides (
          id TEXT PRIMARY KEY,
          map_id TEXT NOT NULL REFERENCES maps(id) ON DELETE CASCADE,
          cell_x INTEGER NOT NULL,
          cell_y INTEGER NOT NULL,
          is_blocked INTEGER NOT NULL DEFAULT 0,
          blocks_light INTEGER NOT NULL DEFAULT 0,
          environment_state_id TEXT REFERENCES environment_states(id) ON DELETE SET NULL,
          notes TEXT,
          UNIQUE(map_id, cell_x, cell_y)
        );

        CREATE TABLE IF NOT EXISTS map_macro_knowledge (
          id TEXT PRIMARY KEY,
          map_id TEXT NOT NULL REFERENCES maps(id) ON DELETE CASCADE,
          user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
          revealed_shapes TEXT NOT NULL DEFAULT '[]',
          updated_at TEXT NOT NULL DEFAULT (datetime('now')),
          UNIQUE(map_id, user_id)
        );

        CREATE TABLE IF NOT EXISTS map_tokens (
          id TEXT PRIMARY KEY,
          map_id TEXT NOT NULL REFERENCES maps(id) ON DELETE CASCADE,
          creature_id TEXT NOT NULL REFERENCES creatures(id) ON DELETE CASCADE,
          x_cell REAL NOT NULL DEFAULT 0,
          y_cell REAL NOT NULL DEFAULT 0,
          size_footprint REAL NOT NULL DEFAULT 1,
          mounted_on_token_id TEXT REFERENCES map_tokens(id) ON DELETE SET NULL,
          is_hidden INTEGER NOT NULL DEFAULT 0,
          elevation INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          UNIQUE(map_id, creature_id)
        );

        CREATE TABLE IF NOT EXISTS map_walls (
          id TEXT PRIMARY KEY,
          map_id TEXT NOT NULL REFERENCES maps(id) ON DELETE CASCADE,
          x1 REAL NOT NULL,
          y1 REAL NOT NULL,
          x2 REAL NOT NULL,
          y2 REAL NOT NULL,
          blocks_light INTEGER NOT NULL DEFAULT 1,
          blocks_movement INTEGER NOT NULL DEFAULT 1,
          is_door INTEGER NOT NULL DEFAULT 0,
          is_open INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );

        CREATE TABLE IF NOT EXISTS map_light_sources (
          id TEXT PRIMARY KEY,
          map_id TEXT NOT NULL REFERENCES maps(id) ON DELETE CASCADE,
          attached_token_id TEXT REFERENCES map_tokens(id) ON DELETE CASCADE,
          attached_item_id TEXT REFERENCES items(id) ON DELETE CASCADE,
          label TEXT NOT NULL DEFAULT 'Fonte de Luz',
          x_cell REAL,
          y_cell REAL,
          bright_radius_cells REAL NOT NULL DEFAULT 4,
          dim_radius_cells REAL NOT NULL DEFAULT 6,
          color TEXT NOT NULL DEFAULT '#fbbf24',
          effect_id TEXT REFERENCES active_effects(id) ON DELETE SET NULL,
          is_active INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );

        CREATE TABLE IF NOT EXISTS map_explored_cells (
          id TEXT PRIMARY KEY,
          map_id TEXT NOT NULL REFERENCES maps(id) ON DELETE CASCADE,
          user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
          explored_cells TEXT NOT NULL DEFAULT '[]',
          updated_at TEXT NOT NULL DEFAULT (datetime('now')),
          UNIQUE(map_id, user_id)
        );

        CREATE TABLE IF NOT EXISTS turn_trackers (
          id TEXT PRIMARY KEY,
          adventure_id TEXT NOT NULL REFERENCES adventures(id) ON DELETE CASCADE,
          session_id TEXT REFERENCES sessions(id) ON DELETE SET NULL,
          map_id TEXT REFERENCES maps(id) ON DELETE SET NULL,
          round_number INTEGER NOT NULL DEFAULT 1,
          current_turn_index INTEGER NOT NULL DEFAULT 0,
          is_active INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );

        CREATE TABLE IF NOT EXISTS turn_participants (
          id TEXT PRIMARY KEY,
          tracker_id TEXT NOT NULL REFERENCES turn_trackers(id) ON DELETE CASCADE,
          creature_id TEXT NOT NULL REFERENCES creatures(id) ON DELETE CASCADE,
          initiative_score REAL NOT NULL DEFAULT 0,
          sort_order INTEGER NOT NULL DEFAULT 0,
          has_acted INTEGER NOT NULL DEFAULT 0,
          UNIQUE(tracker_id, creature_id)
        );

        CREATE INDEX IF NOT EXISTS idx_maps_adventure ON maps(adventure_id, is_active_scene DESC);
        CREATE INDEX IF NOT EXISTS idx_map_cells_lookup ON map_cell_overrides(map_id, cell_x, cell_y);
        CREATE INDEX IF NOT EXISTS idx_map_tokens_lookup ON map_tokens(map_id, creature_id);
        CREATE INDEX IF NOT EXISTS idx_map_walls_lookup ON map_walls(map_id);
        CREATE INDEX IF NOT EXISTS idx_map_lights_lookup ON map_light_sources(map_id, is_active);
        CREATE INDEX IF NOT EXISTS idx_turn_trackers_active ON turn_trackers(adventure_id, is_active);
      `);

      sqlite
        .prepare('INSERT INTO schema_migrations (version, name) VALUES (?, ?)')
        .run(4, '004_etapa3_maps_tokens_vision_initiative');
    });
  }

  // Migration 005: Wall Categories (Blocking vs Passable Fence) & Interactive Windows
  const hasMig5 = sqlite.prepare('SELECT version FROM schema_migrations WHERE version = 5').get();
  if (!hasMig5) {
    runTransaction(() => {
      const wallCols = sqlite.prepare("PRAGMA table_info('map_walls')").all() as Array<{
        name: string;
      }>;
      if (!wallCols.some((c) => c.name === 'wall_kind')) {
        sqlite.exec(`
          ALTER TABLE map_walls
          ADD COLUMN wall_kind TEXT NOT NULL DEFAULT 'wall'
          CHECK (wall_kind IN ('wall', 'passable_wall', 'door', 'window'));
        `);
      }

      sqlite.exec(`
        UPDATE map_walls
        SET wall_kind = 'door'
        WHERE is_door = 1 AND wall_kind = 'wall';
      `);

      sqlite
        .prepare('INSERT INTO schema_migrations (version, name) VALUES (?, ?)')
        .run(5, '005_etapa3_wall_categories_and_windows');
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
