import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { Server as SocketIOServer } from 'socket.io';
import { z } from 'zod';
import { evaluateFormula, parseFormula } from '../../shared/engine/formula.js';
import type {
  AdventureSheetField,
  AdventureSummary,
  AdventureWorkspacePayload,
  CreatureLink,
  CreatureRecord,
  ItemRecord,
  LootPinContainer,
  RuleTemplateSummary,
  SheetFieldConfig,
  SheetFieldValueJson,
  TemplateFieldDef,
  VehicleKind,
  VehicleMemberRecord,
  VehicleMemberRole,
  VehiclePropulsionType,
  VehicleRecord,
} from '../../shared/etapa1-types.js';
import type { VisibilityScope } from '../../shared/types.js';
import {
  canViewEntity,
  getCampaignMemberRole,
  isCampaignGm,
  requireAuth,
} from '../auth.js';
import { OLD_DRAGON_TEMPLATE_ID, type RpgDeskDatabase } from '../db.js';

function getNumericValueFromFieldJson(
  fieldType: string,
  val: SheetFieldValueJson | undefined
): number {
  if (!val) return 0;
  if (fieldType === 'number' && 'value' in val) return Number(val.value) || 0;
  if (fieldType === 'resource_bar' && 'current' in val) return Number(val.current) || 0;
  if (fieldType === 'formula' && 'cached_value' in val) return Number(val.cached_value) || 0;
  return 0;
}

/**
 * Re-evaluates all `formula` sheet fields for a creature using our safe AST engine (2 passes for chained formulas).
 */
export function recalculateCreatureFormulas(db: RpgDeskDatabase, creatureId: string) {
  const creature = db.sqlite
    .prepare('SELECT id, adventure_id FROM creatures WHERE id = ?')
    .get(creatureId) as { id: string; adventure_id: string } | undefined;
  if (!creature) return;

  const fields = db.sqlite
    .prepare(
      'SELECT id, field_key, field_type, formula_expr, default_value FROM adventure_sheet_fields WHERE adventure_id = ? ORDER BY display_order ASC'
    )
    .all(creature.adventure_id) as Array<{
    id: string;
    field_key: string;
    field_type: string;
    formula_expr: string | null;
    default_value: string;
  }>;

  const valRows = db.sqlite
    .prepare('SELECT field_id, value_json FROM creature_field_values WHERE creature_id = ?')
    .all(creatureId) as Array<{ field_id: string; value_json: string }>;

  const valByFieldId = new Map<string, SheetFieldValueJson>();
  for (const r of valRows) {
    try {
      valByFieldId.set(r.field_id, JSON.parse(r.value_json) as SheetFieldValueJson);
    } catch {
      // Ignore malformed JSON
    }
  }

  const upsertStmt = db.sqlite.prepare(`
    INSERT INTO creature_field_values (id, creature_id, field_id, value_json, updated_at)
    VALUES (?, ?, ?, ?, datetime('now'))
    ON CONFLICT(creature_id, field_id) DO UPDATE SET
      value_json = excluded.value_json,
      updated_at = datetime('now')
  `);

  for (let pass = 0; pass < 2; pass++) {
    const numericContext: Record<string, number> = {};
    for (const f of fields) {
      const currentVal =
        valByFieldId.get(f.id) ?? (JSON.parse(f.default_value) as SheetFieldValueJson);
      numericContext[f.field_key.toLowerCase()] = getNumericValueFromFieldJson(
        f.field_type,
        currentVal
      );
    }

    for (const f of fields) {
      if (f.field_type !== 'formula' || !f.formula_expr) continue;
      let computed = 0;
      try {
        computed = Math.round(evaluateFormula(f.formula_expr, numericContext) * 100) / 100;
      } catch {
        computed = 0;
      }
      const nextJson: SheetFieldValueJson = { cached_value: computed };
      valByFieldId.set(f.id, nextJson);
      numericContext[f.field_key.toLowerCase()] = computed;

      if (pass === 1) {
        upsertStmt.run(crypto.randomUUID(), creatureId, f.id, JSON.stringify(nextJson));
      }
    }
  }
}

export function syncEntityGrants(
  db: RpgDeskDatabase,
  adventureId: string,
  entityType: 'creature' | 'item' | 'map_pin',
  entityId: string,
  scope: VisibilityScope,
  grantedUserIds: string[] | undefined,
  actorId: string
) {
  db.sqlite
    .prepare('DELETE FROM entity_visibility_grants WHERE entity_type = ? AND entity_id = ?')
    .run(entityType, entityId);

  if (scope === 'restricted' && grantedUserIds && grantedUserIds.length > 0) {
    const insertGrant = db.sqlite.prepare(
      `INSERT OR IGNORE INTO entity_visibility_grants (id, adventure_id, entity_type, entity_id, user_id, granted_by)
       VALUES (?, ?, ?, ?, ?, ?)`
    );
    for (const uid of grantedUserIds) {
      insertGrant.run(crypto.randomUUID(), adventureId, entityType, entityId, uid, actorId);
    }
  }
}

export function registerAdventureAndCreatureRoutes(
  app: FastifyInstance,
  db: RpgDeskDatabase,
  io: SocketIOServer
) {
  function emitAdventureSync(adventureId: string) {
    io.to(`adventure:${adventureId}`).emit('adventure:sync', { adventureId });
  }

  function getAdventureContext(adventureId: string) {
    return db.sqlite
      .prepare('SELECT * FROM adventures WHERE id = ?')
      .get(adventureId) as
      | {
          id: string;
          campaign_id: string;
          name: string;
          description: string;
          status: 'active' | 'paused' | 'archived';
          source_template_id: string | null;
          current_tick: number;
          clock_scale: AdventureSummary['clockScale'];
          is_custom_clock_step?: number;
          seconds_per_step: number;
          created_at: string;
        }
      | undefined;
  }

  // 1. Rule Templates Library (Official Multi-Version OD & D&D Presets + Custom Universes CRUD)
  app.get('/api/templates', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const rows = db.sqlite
      .prepare(
        `SELECT t.*, (SELECT COUNT(*) FROM template_fields tf WHERE tf.template_id = t.id) AS fields_count
         FROM rule_templates t
         ORDER BY t.is_system_preset DESC, t.system_family ASC, t.created_at ASC`
      )
      .all() as Array<Record<string, unknown>>;

    return rows.map((r): RuleTemplateSummary => {
      const fRows = db.sqlite
        .prepare('SELECT * FROM template_fields WHERE template_id = ? ORDER BY display_order ASC')
        .all(String(r.id)) as Array<Record<string, unknown>>;

      const fields: TemplateFieldDef[] = fRows.map((f) => ({
        id: String(f.id),
        templateId: String(f.template_id),
        section: String(f.section),
        fieldKey: String(f.field_key),
        label: String(f.label),
        fieldType: f.field_type as TemplateFieldDef['fieldType'],
        formulaExpr: f.formula_expr ? String(f.formula_expr) : null,
        defaultValue: JSON.parse(String(f.default_value ?? '{}')) as SheetFieldValueJson,
        config: JSON.parse(String(f.config ?? '{}')) as SheetFieldConfig,
        isMovementStat: Boolean(f.is_movement_stat),
        isHpStat: Boolean(f.is_hp_stat),
        isInitiativeStat: Boolean(f.is_initiative_stat),
        isDefenseStat: Boolean(f.is_defense_stat),
        displayOrder: Number(f.display_order ?? 0),
      }));

      return {
        id: String(r.id),
        campaignId: r.campaign_id ? String(r.campaign_id) : null,
        name: String(r.name),
        description: String(r.description ?? ''),
        systemFamily: r.system_family ? String(r.system_family) : 'Personalizado',
        versionLabel: r.version_label ? String(r.version_label) : 'v1.0',
        isSystemPreset: Boolean(r.is_system_preset),
        fieldsCount: Number(r.fields_count ?? fields.length),
        fields,
      };
    });
  });

  const templateFieldInputSchema = z.object({
    section: z.string().trim().min(1).max(60).default('Ficha do Jogador'),
    fieldKey: z
      .string()
      .trim()
      .min(1)
      .max(40)
      .regex(/^[a-zA-Z_][a-zA-Z0-9_]*$/, 'Chave inválida (use letras, números e _ sem espaços).'),
    label: z.string().trim().min(1).max(70),
    fieldType: z.enum(['number', 'resource_bar', 'text', 'list', 'formula']),
    formulaExpr: z.string().trim().max(240).nullable().optional(),
    defaultValue: z.record(z.string(), z.unknown()).optional(),
    config: z.record(z.string(), z.unknown()).optional(),
    isMovementStat: z.boolean().default(false),
    isHpStat: z.boolean().default(false),
    isInitiativeStat: z.boolean().default(false),
    isDefenseStat: z.boolean().default(false),
  });

  function buildDefaultValueForTemplateField(
    f: z.infer<typeof templateFieldInputSchema>
  ): SheetFieldValueJson {
    if (f.defaultValue && Object.keys(f.defaultValue).length > 0) {
      return f.defaultValue as unknown as SheetFieldValueJson;
    }
    const isBool = f.config && f.config.widget === 'boolean';
    if (f.fieldType === 'number') return { value: isBool ? 0 : 10 };
    if (f.fieldType === 'resource_bar') return { current: 10, max: 10 };
    if (f.fieldType === 'text') return { text: '' };
    if (f.fieldType === 'list') return { items: [] };
    return { cached_value: 0 };
  }

  app.post('/api/templates', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const schema = z.object({
      name: z.string().trim().min(2, 'Informe o nome do sistema/preset.').max(90),
      systemFamily: z.string().trim().min(1).max(60).default('Personalizado'),
      versionLabel: z.string().trim().min(1).max(40).default('v1.0'),
      description: z.string().trim().max(800).default(''),
      campaignId: z.string().uuid().nullable().optional(),
      fields: z.array(templateFieldInputSchema).min(1, 'Adicione ao menos 1 campo ao sistema.').max(200),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? 'Dados do molde inválidos.' });
    }

    const d = parsed.data;
    const seenKeys = new Set<string>();
    for (const f of d.fields) {
      const k = f.fieldKey.toLowerCase();
      if (seenKeys.has(k)) {
        return reply.code(400).send({ error: `Chave duplicada no molde: "${k}".` });
      }
      seenKeys.add(k);
      if (f.fieldType === 'formula') {
        if (!f.formulaExpr) {
          return reply.code(400).send({ error: `Informe a fórmula do campo "${f.label}".` });
        }
        try {
          parseFormula(f.formulaExpr);
        } catch (err) {
          return reply
            .code(400)
            .send({ error: err instanceof Error ? err.message : `Fórmula inválida em "${f.label}".` });
        }
      }
    }

    const templateId = crypto.randomUUID();
    db.runTransaction(() => {
      db.sqlite
        .prepare(
          `INSERT INTO rule_templates (
            id, campaign_id, name, description, system_family, version_label, is_system_preset, created_by
          ) VALUES (?, ?, ?, ?, ?, ?, 0, ?)`
        )
        .run(
          templateId,
          d.campaignId ?? null,
          d.name,
          d.description,
          d.systemFamily,
          d.versionLabel,
          user.id
        );

      const ins = db.sqlite.prepare(`
        INSERT INTO template_fields (
          id, template_id, section, field_key, label, field_type, formula_expr,
          default_value, config, is_movement_stat, is_hp_stat, is_initiative_stat, is_defense_stat, display_order
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);

      d.fields.forEach((f, idx) => {
        ins.run(
          crypto.randomUUID(),
          templateId,
          f.section,
          f.fieldKey.toLowerCase(),
          f.label,
          f.fieldType,
          f.fieldType === 'formula' ? f.formulaExpr ?? null : null,
          JSON.stringify(buildDefaultValueForTemplateField(f)),
          JSON.stringify(f.config ?? {}),
          f.isMovementStat ? 1 : 0,
          f.isHpStat ? 1 : 0,
          f.isInitiativeStat ? 1 : 0,
          f.isDefenseStat ? 1 : 0,
          idx + 1
        );
      });
    });

    return { id: templateId, name: d.name };
  });

  app.patch('/api/templates/:templateId', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const templateId = String((req.params as { templateId: string }).templateId);
    const tplRow = db.sqlite
      .prepare('SELECT * FROM rule_templates WHERE id = ?')
      .get(templateId) as Record<string, unknown> | undefined;
    if (!tplRow) return reply.code(404).send({ error: 'Molde de sistema não encontrado.' });

    if (Boolean(tplRow.is_system_preset)) {
      return reply.code(403).send({
        error: 'Presets oficiais de referência não são sobrescritos; use "Criar Nova Versão / Duplicar" para derivar seu sistema.',
      });
    }

    const schema = z.object({
      name: z.string().trim().min(2).max(90).optional(),
      systemFamily: z.string().trim().min(1).max(60).optional(),
      versionLabel: z.string().trim().min(1).max(40).optional(),
      description: z.string().trim().max(800).optional(),
      fields: z.array(templateFieldInputSchema).min(1).max(200).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? 'Dados inválidos.' });
    }

    const d = parsed.data;
    if (d.fields) {
      const seenKeys = new Set<string>();
      for (const f of d.fields) {
        const k = f.fieldKey.toLowerCase();
        if (seenKeys.has(k)) {
          return reply.code(400).send({ error: `Chave duplicada no molde: "${k}".` });
        }
        seenKeys.add(k);
        if (f.fieldType === 'formula') {
          if (!f.formulaExpr) {
            return reply.code(400).send({ error: `Informe a fórmula do campo "${f.label}".` });
          }
          try {
            parseFormula(f.formulaExpr);
          } catch (err) {
            return reply
              .code(400)
              .send({ error: err instanceof Error ? err.message : `Fórmula inválida em "${f.label}".` });
          }
        }
      }
    }

    db.runTransaction(() => {
      db.sqlite
        .prepare(
          `UPDATE rule_templates
           SET name = ?, system_family = ?, version_label = ?, description = ?
           WHERE id = ?`
        )
        .run(
          d.name ?? String(tplRow.name),
          d.systemFamily ?? String(tplRow.system_family ?? 'Personalizado'),
          d.versionLabel ?? String(tplRow.version_label ?? 'v1.0'),
          d.description ?? String(tplRow.description ?? ''),
          templateId
        );

      if (d.fields) {
        db.sqlite.prepare('DELETE FROM template_fields WHERE template_id = ?').run(templateId);
        const ins = db.sqlite.prepare(`
          INSERT INTO template_fields (
            id, template_id, section, field_key, label, field_type, formula_expr,
            default_value, config, is_movement_stat, is_hp_stat, is_initiative_stat, is_defense_stat, display_order
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        d.fields.forEach((f, idx) => {
          ins.run(
            crypto.randomUUID(),
            templateId,
            f.section,
            f.fieldKey.toLowerCase(),
            f.label,
            f.fieldType,
            f.fieldType === 'formula' ? f.formulaExpr ?? null : null,
            JSON.stringify(buildDefaultValueForTemplateField(f)),
            JSON.stringify(f.config ?? {}),
            f.isMovementStat ? 1 : 0,
            f.isHpStat ? 1 : 0,
            f.isInitiativeStat ? 1 : 0,
            f.isDefenseStat ? 1 : 0,
            idx + 1
          );
        });
      }
    });

    return { ok: true };
  });

  app.delete('/api/templates/:templateId', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const templateId = String((req.params as { templateId: string }).templateId);
    const tplRow = db.sqlite
      .prepare('SELECT is_system_preset, created_by FROM rule_templates WHERE id = ?')
      .get(templateId) as { is_system_preset: number; created_by: string | null } | undefined;
    if (!tplRow) return reply.code(404).send({ error: 'Molde não encontrado.' });

    if (Boolean(tplRow.is_system_preset)) {
      return reply.code(403).send({ error: 'Presets oficiais do sistema não podem ser removidos.' });
    }
    if (tplRow.created_by && tplRow.created_by !== user.id && user.platformRole === 'user') {
      return reply.code(403).send({ error: 'Apenas o criador ou um administrador pode excluir este molde.' });
    }

    db.sqlite.prepare('DELETE FROM rule_templates WHERE id = ?').run(templateId);
    return { ok: true };
  });

  // Save Adventure's current customized sheet as a reusable Template
  app.post('/api/adventures/:adventureId/save-as-template', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const adventureId = String((req.params as { adventureId: string }).adventureId);
    const adv = getAdventureContext(adventureId);
    if (!adv) return reply.code(404).send({ error: 'Aventura não encontrada.' });
    if (!isCampaignGm(db, adv.campaign_id, user.id)) {
      return reply.code(403).send({ error: 'Apenas o Mestre pode salvar moldes de sistema.' });
    }

    const schema = z.object({
      name: z.string().trim().min(2).max(80),
      systemFamily: z.string().trim().min(1).max(60).default('Personalizado'),
      versionLabel: z.string().trim().min(1).max(40).default('v1.0'),
      description: z.string().trim().max(500).default(''),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Informe um nome válido.' });

    const templateId = crypto.randomUUID();
    const sheetFields = db.sqlite
      .prepare('SELECT * FROM adventure_sheet_fields WHERE adventure_id = ? ORDER BY display_order ASC')
      .all(adventureId) as Array<Record<string, unknown>>;

    db.runTransaction(() => {
      db.sqlite
        .prepare(
          `INSERT INTO rule_templates (
            id, campaign_id, name, description, system_family, version_label, is_system_preset, created_by
          ) VALUES (?, ?, ?, ?, ?, ?, 0, ?)`
        )
        .run(
          templateId,
          adv.campaign_id,
          parsed.data.name,
          parsed.data.description,
          parsed.data.systemFamily,
          parsed.data.versionLabel,
          user.id
        );

      const ins = db.sqlite.prepare(`
        INSERT INTO template_fields (
          id, template_id, section, field_key, label, field_type, formula_expr,
          default_value, config, is_movement_stat, is_hp_stat, is_initiative_stat, is_defense_stat, display_order
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);

      sheetFields.forEach((f, idx) => {
        ins.run(
          crypto.randomUUID(),
          templateId,
          String(f.section),
          String(f.field_key),
          String(f.label),
          String(f.field_type),
          f.formula_expr ? String(f.formula_expr) : null,
          String(f.default_value ?? '{}'),
          String(f.config ?? '{}'),
          Number(f.is_movement_stat ?? 0),
          Number(f.is_hp_stat ?? 0),
          Number(f.is_initiative_stat ?? 0),
          Number(f.is_defense_stat ?? 0),
          idx + 1
        );
      });
    });

    return { id: templateId, name: parsed.data.name };
  });

  // 2. Create Adventure (Copies Template Fields into `adventure_sheet_fields`)
  app.post('/api/campaigns/:campaignId/adventures', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const campaignId = String((req.params as { campaignId: string }).campaignId);
    if (!isCampaignGm(db, campaignId, user.id)) {
      return reply
        .code(403)
        .send({ error: 'Apenas um Mestre ativo da campanha pode criar novas aventuras.' });
    }

    const schema = z.object({
      name: z.string().trim().min(2, 'Informe o nome da aventura.').max(100),
      description: z.string().trim().max(1500).default(''),
      templateId: z.string().default(OLD_DRAGON_TEMPLATE_ID),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? 'Dados inválidos.' });
    }

    const templateFields = db.sqlite
      .prepare('SELECT * FROM template_fields WHERE template_id = ? ORDER BY display_order ASC')
      .all(parsed.data.templateId) as Array<Record<string, unknown>>;

    const adventureId = crypto.randomUUID();

    db.runTransaction(() => {
      db.sqlite
        .prepare(
          `INSERT INTO adventures (id, campaign_id, name, description, status, source_template_id)
           VALUES (?, ?, ?, ?, 'active', ?)`
        )
        .run(
          adventureId,
          campaignId,
          parsed.data.name,
          parsed.data.description,
          templateFields.length > 0 ? parsed.data.templateId : null
        );

      const insField = db.sqlite.prepare(`
        INSERT INTO adventure_sheet_fields (
          id, adventure_id, section, field_key, label, field_type, formula_expr,
          default_value, config, is_movement_stat, is_hp_stat, is_initiative_stat, is_defense_stat, visibility_scope, display_order
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'public', ?)
      `);

      templateFields.forEach((tf, idx) => {
        insField.run(
          crypto.randomUUID(),
          adventureId,
          String(tf.section),
          String(tf.field_key),
          String(tf.label),
          String(tf.field_type),
          tf.formula_expr ? String(tf.formula_expr) : null,
          String(tf.default_value ?? '{}'),
          String(tf.config ?? '{}'),
          Number(tf.is_movement_stat ?? 0),
          Number(tf.is_hp_stat ?? 0),
          Number(tf.is_initiative_stat ?? 0),
          Number(tf.is_defense_stat ?? 0),
          idx + 1
        );
      });

      // Seed an initial public Party Loot / Scene Chest container for quick item drops
      db.sqlite
        .prepare(
          `INSERT INTO map_pins (id, adventure_id, title, description, pin_type, visibility_scope)
           VALUES (?, ?, 'Chão da Cena / Espólio Visível', 'Itens largados ou visíveis na cena atual.', 'loot_container', 'public')`
        )
        .run(crypto.randomUUID(), adventureId);

      // Seed an initial GM-only Secret Chest container
      db.sqlite
        .prepare(
          `INSERT INTO map_pins (id, adventure_id, title, description, pin_type, visibility_scope)
           VALUES (?, ?, 'Baú Oculto do Mestre', 'Recompensas preparadas aguardando descoberta.', 'loot_container', 'gm_only')`
        )
        .run(crypto.randomUUID(), adventureId);
    });

    io.emit('campaigns:changed', { campaignId });
    return { id: adventureId, campaignId, name: parsed.data.name };
  });

  // 3. Get Adventure Workspace Payload (Filtered by Server-Side Visibility Guards!)
  app.get('/api/adventures/:adventureId/workspace', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const adventureId = String((req.params as { adventureId: string }).adventureId);
    const adv = getAdventureContext(adventureId);
    if (!adv) return reply.code(404).send({ error: 'Aventura não encontrada.' });

    const myRole = getCampaignMemberRole(db, adv.campaign_id, user.id);
    if (!myRole) {
      return reply.code(403).send({ error: 'Você não é membro ativo desta campanha.' });
    }

    const isGm = isCampaignGm(db, adv.campaign_id, user.id);
    const campRow = db.sqlite
      .prepare('SELECT id, name, owner_id FROM campaigns WHERE id = ?')
      .get(adv.campaign_id) as { id: string; name: string; owner_id: string };

    const memberRows = db.sqlite
      .prepare(
        `SELECT m.*, p.username, p.display_name, p.avatar_url
         FROM campaign_members m
         JOIN profiles p ON p.id = m.user_id
         WHERE m.campaign_id = ? AND m.status = 'active'
         ORDER BY m.joined_at ASC`
      )
      .all(adv.campaign_id) as Array<Record<string, unknown>>;

    // Sheet Fields (filter out gm_only fields for players!)
    const rawFields = db.sqlite
      .prepare('SELECT * FROM adventure_sheet_fields WHERE adventure_id = ? ORDER BY display_order ASC')
      .all(adventureId) as Array<Record<string, unknown>>;

    const visibleFields: AdventureSheetField[] = rawFields
      .filter((f) => isGm || f.visibility_scope === 'public')
      .map((f) => ({
        id: String(f.id),
        adventureId,
        section: String(f.section),
        fieldKey: String(f.field_key),
        label: String(f.label),
        fieldType: f.field_type as AdventureSheetField['fieldType'],
        formulaExpr: f.formula_expr ? String(f.formula_expr) : null,
        defaultValue: JSON.parse(String(f.default_value ?? '{}')) as SheetFieldValueJson,
        config: JSON.parse(String(f.config ?? '{}')) as SheetFieldConfig,
        isMovementStat: Boolean(f.is_movement_stat),
        isHpStat: Boolean(f.is_hp_stat),
        isInitiativeStat: Boolean(f.is_initiative_stat),
        isDefenseStat: Boolean(f.is_defense_stat),
        visibilityScope: f.visibility_scope as 'gm_only' | 'public',
        displayOrder: Number(f.display_order ?? 0),
      }));

    const visibleFieldIds = new Set(visibleFields.map((f) => f.id));

    // Grants map for this adventure
    const grantRows = db.sqlite
      .prepare('SELECT entity_type, entity_id, user_id FROM entity_visibility_grants WHERE adventure_id = ?')
      .all(adventureId) as Array<{ entity_type: string; entity_id: string; user_id: string }>;
    const grantsByKey = new Map<string, string[]>();
    for (const g of grantRows) {
      const k = `${g.entity_type}:${g.entity_id}`;
      const arr = grantsByKey.get(k) ?? [];
      arr.push(g.user_id);
      grantsByKey.set(k, arr);
    }

    // Creatures
    const rawCreatures = db.sqlite
      .prepare(
        `SELECT c.*, own.display_name AS owner_name, ctrl.display_name AS ctrl_name
         FROM creatures c
         LEFT JOIN profiles own ON own.id = c.owner_user_id
         LEFT JOIN profiles ctrl ON ctrl.id = c.controller_user_id
         WHERE c.adventure_id = ? AND c.is_archived = 0
         ORDER BY CASE c.kind
           WHEN 'pc' THEN 1
           WHEN 'companion' THEN 2
           WHEN 'npc' THEN 3
           WHEN 'monster_instance' THEN 4
           ELSE 5
         END, c.created_at ASC`
      )
      .all(adventureId) as Array<Record<string, unknown>>;

    const allFieldValuesRows = db.sqlite
      .prepare(
        `SELECT fv.creature_id, fv.field_id, fv.value_json
         FROM creature_field_values fv
         JOIN creatures c ON c.id = fv.creature_id
         WHERE c.adventure_id = ?`
      )
      .all(adventureId) as Array<{ creature_id: string; field_id: string; value_json: string }>;

    const valuesByCreature = new Map<string, Record<string, SheetFieldValueJson>>();
    for (const fv of allFieldValuesRows) {
      if (!visibleFieldIds.has(fv.field_id)) continue; // Never leak gm_only field values!
      const mapObj = valuesByCreature.get(fv.creature_id) ?? {};
      mapObj[fv.field_id] = JSON.parse(fv.value_json) as SheetFieldValueJson;
      valuesByCreature.set(fv.creature_id, mapObj);
    }

    const creatures: CreatureRecord[] = rawCreatures
      .filter((c) => {
        if (isGm) return true;
        if (c.kind === 'monster_template') return false; // Bestiary templates are GM-only
        const isMine =
          String(c.owner_user_id ?? '') === user.id ||
          String(c.controller_user_id ?? '') === user.id;
        if (isMine) return true;
        return canViewEntity(
          db,
          adv.campaign_id,
          'creature',
          String(c.id),
          c.visibility_scope as VisibilityScope,
          user.id
        );
      })
      .map((c) => ({
        id: String(c.id),
        adventureId,
        kind: c.kind as CreatureRecord['kind'],
        sourceCreatureId: c.source_creature_id ? String(c.source_creature_id) : null,
        name: String(c.name),
        avatarUrl: c.avatar_url ? String(c.avatar_url) : null,
        biography: String(c.biography ?? ''),
        sizeCategory: c.size_category as CreatureRecord['sizeCategory'],
        senses: JSON.parse(
          String(c.senses ?? '{"normalMeters":18,"infravisionMeters":0}')
        ) as CreatureRecord['senses'],
        ownerUserId: c.owner_user_id ? String(c.owner_user_id) : null,
        ownerDisplayName: c.owner_name ? String(c.owner_name) : null,
        controllerUserId: c.controller_user_id ? String(c.controller_user_id) : null,
        controllerDisplayName: c.ctrl_name ? String(c.ctrl_name) : null,
        visibilityScope: c.visibility_scope as VisibilityScope,
        grantedUserIds: isGm ? (grantsByKey.get(`creature:${String(c.id)}`) ?? []) : [],
        isArchived: Boolean(c.is_archived),
        fieldValues: valuesByCreature.get(String(c.id)) ?? {},
        createdAt: String(c.created_at),
      }));

    const visibleCreatureIds = new Set(creatures.map((c) => c.id));

    // Creature Links
    const rawLinks = db.sqlite
      .prepare(
        `SELECT l.*, p.name AS parent_name, ch.name AS child_name, ch.kind AS child_kind
         FROM creature_links l
         JOIN creatures p ON p.id = l.parent_creature_id
         JOIN creatures ch ON ch.id = l.child_creature_id
         WHERE l.adventure_id = ? AND l.is_active = 1
         ORDER BY l.created_at DESC`
      )
      .all(adventureId) as Array<Record<string, unknown>>;

    const links: CreatureLink[] = rawLinks
      .filter(
        (l) =>
          isGm ||
          visibleCreatureIds.has(String(l.parent_creature_id)) ||
          visibleCreatureIds.has(String(l.child_creature_id))
      )
      .map((l) => ({
        id: String(l.id),
        adventureId,
        parentCreatureId: String(l.parent_creature_id),
        parentCreatureName: String(l.parent_name),
        childCreatureId: String(l.child_creature_id),
        childCreatureName: String(l.child_name),
        childKind: l.child_kind as CreatureRecord['kind'],
        linkType: l.link_type as 'permanent' | 'temporary',
        previousControllerUserId: l.previous_controller_user_id
          ? String(l.previous_controller_user_id)
          : null,
        isMounted: Boolean(l.is_mounted),
        isActive: Boolean(l.is_active),
        notes: l.notes ? String(l.notes) : null,
        createdAt: String(l.created_at),
      }));

    // Loot Containers (`map_pins`)
    const rawPins = db.sqlite
      .prepare('SELECT * FROM map_pins WHERE adventure_id = ? ORDER BY created_at ASC')
      .all(adventureId) as Array<Record<string, unknown>>;

    const lootContainers: LootPinContainer[] = rawPins
      .filter((p) =>
        canViewEntity(
          db,
          adv.campaign_id,
          'map_pin',
          String(p.id),
          p.visibility_scope as VisibilityScope,
          user.id
        )
      )
      .map((p) => ({
        id: String(p.id),
        adventureId,
        title: String(p.title),
        description: String(p.description ?? ''),
        pinType: p.pin_type as LootPinContainer['pinType'],
        visibilityScope: p.visibility_scope as VisibilityScope,
        createdAt: String(p.created_at),
      }));

    const visiblePinIds = new Set(lootContainers.map((p) => p.id));

    // Items
    const rawItems = db.sqlite
      .prepare(
        `SELECT i.*, c.name AS creature_name, c.owner_user_id AS creature_owner,
                c.controller_user_id AS creature_ctrl, mp.title AS pin_title
         FROM items i
         LEFT JOIN creatures c ON c.id = i.container_creature_id
         LEFT JOIN map_pins mp ON mp.id = i.container_pin_id
         WHERE i.adventure_id = ?
         ORDER BY i.created_at DESC`
      )
      .all(adventureId) as Array<Record<string, unknown>>;

    const items: ItemRecord[] = rawItems
      .filter((it) => {
        if (isGm) return true;
        const itemScope = it.visibility_scope as VisibilityScope;
        if (itemScope === 'gm_only') return false;

        // Check container visibility too so items inside hidden chests/NPCs don't leak!
        const cType = String(it.container_type);
        if (cType === 'creature' && !visibleCreatureIds.has(String(it.container_creature_id))) {
          return false;
        }
        if (cType === 'map_pin' && !visiblePinIds.has(String(it.container_pin_id))) {
          return false;
        }

        const controlledByViewer =
          String(it.creature_owner ?? '') === user.id ||
          String(it.creature_ctrl ?? '') === user.id;
        if (controlledByViewer && itemScope !== 'restricted') return true;

        return canViewEntity(
          db,
          adv.campaign_id,
          'item',
          String(it.id),
          itemScope,
          user.id
        );
      })
      .map((it) => ({
        id: String(it.id),
        adventureId,
        name: String(it.name),
        description: String(it.description ?? ''),
        imageUrl: it.image_url ? String(it.image_url) : null,
        quantity: Number(it.quantity ?? 1),
        properties: JSON.parse(String(it.properties ?? '{}')) as ItemRecord['properties'],
        isLightSource: Boolean(it.is_light_source),
        lightConfig: it.light_config
          ? (JSON.parse(String(it.light_config)) as ItemRecord['lightConfig'])
          : null,
        containerType: it.container_type as ItemRecord['containerType'],
        containerCreatureId: it.container_creature_id ? String(it.container_creature_id) : null,
        containerCreatureName: it.creature_name ? String(it.creature_name) : null,
        containerPinId: it.container_pin_id ? String(it.container_pin_id) : null,
        containerPinTitle: it.pin_title ? String(it.pin_title) : null,
        lostReason: it.lost_reason ? String(it.lost_reason) : null,
        isEquipped: Boolean(it.is_equipped),
        visibilityScope: it.visibility_scope as VisibilityScope,
        grantedUserIds: isGm ? (grantsByKey.get(`item:${String(it.id)}`) ?? []) : [],
        createdBy: String(it.created_by),
        createdAt: String(it.created_at),
      }));

    // Vehicles (`vehicles` + `vehicle_members` + Cargo Hold Weight)
    const movFieldRow = rawFields.find(
      (f) => Boolean(f.is_movement_stat) || String(f.field_key).toLowerCase() === 'mov'
    );
    const movFieldId = movFieldRow ? String(movFieldRow.id) : null;

    const rawVehicles = db.sqlite
      .prepare('SELECT * FROM vehicles WHERE adventure_id = ? ORDER BY created_at ASC')
      .all(adventureId) as Array<Record<string, unknown>>;

    const rawVMembers = db.sqlite
      .prepare(
        `SELECT vm.*, c.name AS creature_name, c.kind AS creature_kind
         FROM vehicle_members vm
         JOIN vehicles v ON v.id = vm.vehicle_id
         JOIN creatures c ON c.id = vm.creature_id
         WHERE v.adventure_id = ?
         ORDER BY vm.created_at ASC`
      )
      .all(adventureId) as Array<Record<string, unknown>>;

    const membersByVehicle = new Map<string, VehicleMemberRecord[]>();
    for (const vm of rawVMembers) {
      const vid = String(vm.vehicle_id);
      const list = membersByVehicle.get(vid) ?? [];
      list.push({
        id: String(vm.id),
        vehicleId: vid,
        creatureId: String(vm.creature_id),
        creatureName: String(vm.creature_name),
        creatureKind: vm.creature_kind as CreatureRecord['kind'],
        memberRole: vm.member_role as VehicleMemberRole,
      });
      membersByVehicle.set(vid, list);
    }

    const cargoKgByPin = new Map<string, number>();
    for (const it of rawItems) {
      if (it.container_type !== 'map_pin' || !it.container_pin_id) continue;
      const pid = String(it.container_pin_id);
      const props = JSON.parse(String(it.properties ?? '{}')) as ItemRecord['properties'];
      const w = (Number(it.quantity) || 1) * (Number(props.weightKg) || 0);
      cargoKgByPin.set(pid, (cargoKgByPin.get(pid) ?? 0) + w);
    }

    const vehicles: VehicleRecord[] = rawVehicles
      .filter((v) => isGm || v.visibility_scope === 'public' || v.helm_user_id === user.id)
      .map((v) => {
        const vid = String(v.id);
        const members = membersByVehicle.get(vid) ?? [];
        const pullers = members.filter((m) => m.memberRole === 'puller');
        const propType = String(v.propulsion_type) as VehiclePropulsionType;
        const baseMov = Number(v.base_movement_meters ?? 12);
        const minPullers = Number(v.min_pullers ?? 1);

        let effMov = baseMov;
        if (Number(v.hull_hp_current ?? 1) <= 0) {
          effMov = 0;
        } else if (propType === 'draft') {
          if (pullers.length < minPullers) {
            effMov = 0;
          } else if (movFieldId) {
            const pMovs = pullers.map((p) => {
              const cv = valuesByCreature.get(p.creatureId)?.[movFieldId];
              if (cv && 'value' in cv) return Number(cv.value) || 12;
              if (cv && 'cached_value' in cv) return Number(cv.cached_value) || 12;
              return 12;
            });
            effMov = Math.min(baseMov, ...pMovs);
          }
        }

        const cargoPinId = v.cargo_pin_id ? String(v.cargo_pin_id) : null;
        const currentCargoKg = cargoPinId
          ? Number((cargoKgByPin.get(cargoPinId) ?? 0).toFixed(2))
          : 0;

        return {
          id: vid,
          adventureId,
          name: String(v.name),
          vehicleKind: String(v.vehicle_kind) as VehicleKind,
          description: String(v.description ?? ''),
          imageUrl: v.image_url ? String(v.image_url) : null,
          propulsionType: propType,
          baseMovementMeters: baseMov,
          effectiveMovementMeters: effMov,
          minPullers,
          hullHpCurrent: Number(v.hull_hp_current ?? 40),
          hullHpMax: Number(v.hull_hp_max ?? 40),
          armorClass: Number(v.armor_class ?? 12),
          maxPassengers: Number(v.max_passengers ?? 4),
          maxCargoKg: Number(v.max_cargo_kg ?? 300),
          currentCargoKg,
          sizeCategory: String(v.size_category ?? 'large') as VehicleRecord['sizeCategory'],
          cargoPinId,
          helmUserId: v.helm_user_id ? String(v.helm_user_id) : null,
          visibilityScope: v.visibility_scope as VisibilityScope,
          members,
          createdAt: String(v.created_at),
        };
      });

    const payload: AdventureWorkspacePayload = {
      adventure: {
        id: adv.id,
        campaignId: adv.campaign_id,
        name: adv.name,
        description: adv.description,
        status: adv.status,
        sourceTemplateId: adv.source_template_id,
        currentTick: Number(adv.current_tick),
        clockScale: Number(adv.is_custom_clock_step ?? 0) ? 'custom' : adv.clock_scale,
        secondsPerStep: Number(adv.seconds_per_step),
        creaturesCount: creatures.length,
        itemsCount: items.length,
        createdAt: adv.created_at,
      },
      campaign: {
        id: campRow.id,
        name: campRow.name,
        myRole,
        isGm,
        members: memberRows.map((m) => ({
          id: String(m.id),
          campaignId: adv.campaign_id,
          userId: String(m.user_id),
          username: String(m.username),
          displayName: String(m.display_name),
          avatarUrl: m.avatar_url ? String(m.avatar_url) : null,
          role: m.role as AdventureWorkspacePayload['campaign']['myRole'],
          status: 'active',
          isOwner: String(m.user_id) === campRow.owner_id,
          joinedAt: String(m.joined_at),
        })),
      },
      sheetFields: visibleFields,
      creatures,
      links,
      lootContainers,
      items,
      vehicles,
    };

    return payload;
  });

  // ==========================================================================
  // Live Template Field Customization (`adventure_sheet_fields`)
  // ==========================================================================

  app.post('/api/adventures/:adventureId/fields', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const adventureId = String((req.params as { adventureId: string }).adventureId);
    const adv = getAdventureContext(adventureId);
    if (!adv) return reply.code(404).send({ error: 'Aventura não encontrada.' });
    if (!isCampaignGm(db, adv.campaign_id, user.id)) {
      return reply.code(403).send({ error: 'Apenas o Mestre pode editar os campos da ficha.' });
    }

    const schema = z.object({
      section: z.string().trim().min(1).max(50).default('Customizado'),
      fieldKey: z
        .string()
        .trim()
        .min(1)
        .max(40)
        .regex(/^[a-zA-Z_][a-zA-Z0-9_]*$/, 'A chave deve usar letras/números sem espaços (ex: sanidade).'),
      label: z.string().trim().min(1).max(60),
      fieldType: z.enum(['number', 'resource_bar', 'text', 'list', 'formula']),
      formulaExpr: z.string().trim().max(200).nullable().optional(),
      visibilityScope: z.enum(['public', 'gm_only']).default('public'),
      unit: z.string().trim().max(16).optional(),
      config: z.record(z.string(), z.unknown()).optional(),
      isMovementStat: z.boolean().default(false),
      isHpStat: z.boolean().default(false),
      isInitiativeStat: z.boolean().default(false),
      isDefenseStat: z.boolean().default(false),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? 'Campo inválido.' });
    }

    const d = parsed.data;
    if (d.fieldType === 'formula') {
      if (!d.formulaExpr) {
        return reply.code(400).send({ error: 'Informe a expressão da fórmula (ex: 10 + mod(sab)).' });
      }
      try {
        parseFormula(d.formulaExpr);
      } catch (err) {
        return reply
          .code(400)
          .send({ error: err instanceof Error ? err.message : 'Fórmula inválida.' });
      }
    }

    const mergedConfig: Record<string, unknown> = {
      ...(d.config ?? {}),
      ...(d.unit ? { unit: d.unit } : {}),
    };
    const isBoolWidget = mergedConfig['widget'] === 'boolean';

    const defaultVal: SheetFieldValueJson =
      d.fieldType === 'number'
        ? { value: isBoolWidget ? 0 : 10 }
        : d.fieldType === 'resource_bar'
          ? { current: 10, max: 10 }
          : d.fieldType === 'text'
            ? { text: '' }
            : d.fieldType === 'list'
              ? { items: [] }
              : { cached_value: 0 };

    const maxOrderRow = db.sqlite
      .prepare('SELECT COALESCE(MAX(display_order), 0) AS m FROM adventure_sheet_fields WHERE adventure_id = ?')
      .get(adventureId) as { m: number };

    const fieldId = crypto.randomUUID();

    try {
      db.runTransaction(() => {
        db.sqlite
          .prepare(
            `INSERT INTO adventure_sheet_fields (
              id, adventure_id, section, field_key, label, field_type, formula_expr,
              default_value, config, is_movement_stat, is_hp_stat, is_initiative_stat, is_defense_stat, visibility_scope, display_order
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            fieldId,
            adventureId,
            d.section,
            d.fieldKey.toLowerCase(),
            d.label,
            d.fieldType,
            d.fieldType === 'formula' ? d.formulaExpr ?? null : null,
            JSON.stringify(defaultVal),
            JSON.stringify(mergedConfig),
            d.isMovementStat ? 1 : 0,
            d.isHpStat ? 1 : 0,
            d.isInitiativeStat ? 1 : 0,
            d.isDefenseStat ? 1 : 0,
            d.visibilityScope,
            Number(maxOrderRow.m) + 1
          );

        // Initialize value on all existing creatures of the adventure
        const creatureRows = db.sqlite
          .prepare('SELECT id FROM creatures WHERE adventure_id = ?')
          .all(adventureId) as Array<{ id: string }>;

        const insVal = db.sqlite.prepare(
          'INSERT OR IGNORE INTO creature_field_values (id, creature_id, field_id, value_json) VALUES (?, ?, ?, ?)'
        );
        for (const c of creatureRows) {
          insVal.run(crypto.randomUUID(), c.id, fieldId, JSON.stringify(defaultVal));
          recalculateCreatureFormulas(db, c.id);
        }
      });
    } catch {
      return reply
        .code(409)
        .send({ error: `Já existe um campo com a chave "${d.fieldKey.toLowerCase()}" nesta aventura.` });
    }

    emitAdventureSync(adventureId);
    return { id: fieldId };
  });

  app.patch('/api/adventures/:adventureId/fields/:fieldId', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const { adventureId, fieldId } = req.params as { adventureId: string; fieldId: string };
    const adv = getAdventureContext(adventureId);
    if (!adv) return reply.code(404).send({ error: 'Aventura não encontrada.' });
    if (!isCampaignGm(db, adv.campaign_id, user.id)) {
      return reply.code(403).send({ error: 'Apenas o Mestre pode editar os campos da ficha.' });
    }

    const schema = z.object({
      label: z.string().trim().min(1).max(60).optional(),
      section: z.string().trim().min(1).max(50).optional(),
      formulaExpr: z.string().trim().max(200).nullable().optional(),
      visibilityScope: z.enum(['public', 'gm_only']).optional(),
      displayOrder: z.number().int().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Dados inválidos.' });

    const existing = db.sqlite
      .prepare('SELECT * FROM adventure_sheet_fields WHERE id = ? AND adventure_id = ?')
      .get(fieldId, adventureId) as Record<string, unknown> | undefined;
    if (!existing) return reply.code(404).send({ error: 'Campo não encontrado.' });

    if (parsed.data.formulaExpr) {
      try {
        parseFormula(parsed.data.formulaExpr);
      } catch (err) {
        return reply
          .code(400)
          .send({ error: err instanceof Error ? err.message : 'Fórmula inválida.' });
      }
    }

    db.runTransaction(() => {
      db.sqlite
        .prepare(
          `UPDATE adventure_sheet_fields
           SET label = ?, section = ?, formula_expr = ?, visibility_scope = ?, display_order = ?
           WHERE id = ?`
        )
        .run(
          parsed.data.label ?? String(existing.label),
          parsed.data.section ?? String(existing.section),
          parsed.data.formulaExpr === undefined
            ? (existing.formula_expr as string | null)
            : parsed.data.formulaExpr,
          parsed.data.visibilityScope ?? String(existing.visibility_scope),
          parsed.data.displayOrder ?? Number(existing.display_order),
          fieldId
        );

      const creatureRows = db.sqlite
        .prepare('SELECT id FROM creatures WHERE adventure_id = ?')
        .all(adventureId) as Array<{ id: string }>;
      for (const c of creatureRows) {
        recalculateCreatureFormulas(db, c.id);
      }
    });

    emitAdventureSync(adventureId);
    return { ok: true };
  });

  app.delete('/api/adventures/:adventureId/fields/:fieldId', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const { adventureId, fieldId } = req.params as { adventureId: string; fieldId: string };
    const adv = getAdventureContext(adventureId);
    if (!adv) return reply.code(404).send({ error: 'Aventura não encontrada.' });
    if (!isCampaignGm(db, adv.campaign_id, user.id)) {
      return reply.code(403).send({ error: 'Apenas o Mestre pode remover campos da ficha.' });
    }

    db.sqlite
      .prepare('DELETE FROM adventure_sheet_fields WHERE id = ? AND adventure_id = ?')
      .run(fieldId, adventureId);

    emitAdventureSync(adventureId);
    return { ok: true };
  });

  // ==========================================================================
  // Unified Creature Engine (PC, NPC, Bestiary, Monster Instances, Companions)
  // ==========================================================================

  app.post('/api/adventures/:adventureId/creatures', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const adventureId = String((req.params as { adventureId: string }).adventureId);
    const adv = getAdventureContext(adventureId);
    if (!adv) return reply.code(404).send({ error: 'Aventura não encontrada.' });

    const myRole = getCampaignMemberRole(db, adv.campaign_id, user.id);
    if (!myRole) return reply.code(403).send({ error: 'Sem acesso a esta aventura.' });
    const isGm = isCampaignGm(db, adv.campaign_id, user.id);

    const schema = z.object({
      kind: z.enum(['pc', 'npc', 'monster_template', 'monster_instance', 'companion']).default('pc'),
      name: z.string().trim().min(1, 'Informe o nome da criatura.').max(90),
      avatarUrl: z.string().trim().max(500).nullable().optional(),
      biography: z.string().trim().max(4000).default(''),
      sizeCategory: z
        .enum(['tiny', 'small', 'medium', 'large', 'huge', 'gargantuan'])
        .default('medium'),
      normalMeters: z.number().min(0).max(120).default(18),
      infravisionMeters: z.number().min(0).max(120).default(0),
      ownerUserId: z.string().uuid().nullable().optional(),
      controllerUserId: z.string().uuid().nullable().optional(),
      visibilityScope: z.enum(['gm_only', 'public', 'restricted']).optional(),
      grantedUserIds: z.array(z.string().uuid()).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? 'Dados inválidos.' });
    }

    const d = parsed.data;
    if (!isGm && d.kind !== 'pc' && d.kind !== 'companion') {
      return reply
        .code(403)
        .send({ error: 'Jogadores podem criar apenas seus Personagens (PC) ou Companheiros.' });
    }

    const effectiveVisibility: VisibilityScope = isGm
      ? (d.visibilityScope ?? (d.kind === 'pc' ? 'public' : 'gm_only'))
      : 'public';

    const effectiveOwner = isGm ? (d.ownerUserId ?? null) : user.id;
    const effectiveController = isGm
      ? (d.controllerUserId ?? (d.kind === 'pc' ? effectiveOwner : null))
      : user.id;

    const creatureId = crypto.randomUUID();
    const fields = db.sqlite
      .prepare('SELECT id, default_value FROM adventure_sheet_fields WHERE adventure_id = ?')
      .all(adventureId) as Array<{ id: string; default_value: string }>;

    db.runTransaction(() => {
      db.sqlite
        .prepare(
          `INSERT INTO creatures (
            id, adventure_id, kind, name, avatar_url, biography, size_category,
            senses, owner_user_id, controller_user_id, visibility_scope
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          creatureId,
          adventureId,
          d.kind,
          d.name,
          d.avatarUrl ?? null,
          d.biography,
          d.sizeCategory,
          JSON.stringify({
            normalMeters: d.normalMeters,
            infravisionMeters: d.infravisionMeters,
          }),
          effectiveOwner,
          effectiveController,
          effectiveVisibility
        );

      const insVal = db.sqlite.prepare(
        'INSERT INTO creature_field_values (id, creature_id, field_id, value_json) VALUES (?, ?, ?, ?)'
      );
      for (const f of fields) {
        insVal.run(crypto.randomUUID(), creatureId, f.id, f.default_value);
      }

      recalculateCreatureFormulas(db, creatureId);
      if (isGm) {
        syncEntityGrants(
          db,
          adventureId,
          'creature',
          creatureId,
          effectiveVisibility,
          d.grantedUserIds,
          user.id
        );
      }
    });

    emitAdventureSync(adventureId);
    return { id: creatureId };
  });

  // Update Creature Metadata / Controller / Visibility
  app.patch('/api/creatures/:creatureId', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const creatureId = String((req.params as { creatureId: string }).creatureId);
    const creature = db.sqlite
      .prepare('SELECT * FROM creatures WHERE id = ?')
      .get(creatureId) as Record<string, unknown> | undefined;
    if (!creature) return reply.code(404).send({ error: 'Criatura não encontrada.' });

    const adv = getAdventureContext(String(creature.adventure_id));
    if (!adv) return reply.code(404).send({ error: 'Aventura não encontrada.' });

    const isGm = isCampaignGm(db, adv.campaign_id, user.id);
    const canControl =
      isGm ||
      String(creature.owner_user_id ?? '') === user.id ||
      String(creature.controller_user_id ?? '') === user.id;

    if (!canControl) {
      return reply.code(403).send({ error: 'Você não controla esta ficha.' });
    }

    const schema = z.object({
      name: z.string().trim().min(1).max(90).optional(),
      avatarUrl: z.string().trim().max(500).nullable().optional(),
      biography: z.string().trim().max(4000).optional(),
      sizeCategory: z
        .enum(['tiny', 'small', 'medium', 'large', 'huge', 'gargantuan'])
        .optional(),
      senses: z
        .object({
          normalMeters: z.number().min(0).max(120),
          infravisionMeters: z.number().min(0).max(120),
        })
        .optional(),
      ownerUserId: z.string().uuid().nullable().optional(),
      controllerUserId: z.string().uuid().nullable().optional(),
      visibilityScope: z.enum(['gm_only', 'public', 'restricted']).optional(),
      grantedUserIds: z.array(z.string().uuid()).optional(),
      isArchived: z.boolean().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Dados inválidos.' });

    const d = parsed.data;
    const nextScope = isGm
      ? (d.visibilityScope ?? (creature.visibility_scope as VisibilityScope))
      : (creature.visibility_scope as VisibilityScope);

    db.runTransaction(() => {
      db.sqlite
        .prepare(
          `UPDATE creatures
           SET name = ?, avatar_url = ?, biography = ?, size_category = ?, senses = ?,
               owner_user_id = ?, controller_user_id = ?, visibility_scope = ?, is_archived = ?
           WHERE id = ?`
        )
        .run(
          d.name ?? String(creature.name),
          d.avatarUrl === undefined ? (creature.avatar_url as string | null) : d.avatarUrl,
          d.biography ?? String(creature.biography ?? ''),
          d.sizeCategory ?? String(creature.size_category),
          d.senses ? JSON.stringify(d.senses) : String(creature.senses),
          isGm && d.ownerUserId !== undefined
            ? d.ownerUserId
            : (creature.owner_user_id as string | null),
          isGm && d.controllerUserId !== undefined
            ? d.controllerUserId
            : (creature.controller_user_id as string | null),
          nextScope,
          isGm && d.isArchived !== undefined
            ? d.isArchived
              ? 1
              : 0
            : Number(creature.is_archived ?? 0),
          creatureId
        );

      if (isGm && (d.visibilityScope !== undefined || d.grantedUserIds !== undefined)) {
        syncEntityGrants(
          db,
          adv.id,
          'creature',
          creatureId,
          nextScope,
          d.grantedUserIds,
          user.id
        );
      }
    });

    emitAdventureSync(adv.id);
    return { ok: true };
  });

  // Granular Per-Field Value Update (`creature_field_values`) + Automatic Formula Recalc
  app.patch('/api/creatures/:creatureId/fields/:fieldId', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const { creatureId, fieldId } = req.params as { creatureId: string; fieldId: string };
    const creature = db.sqlite
      .prepare('SELECT * FROM creatures WHERE id = ?')
      .get(creatureId) as Record<string, unknown> | undefined;
    if (!creature) return reply.code(404).send({ error: 'Criatura não encontrada.' });

    const adv = getAdventureContext(String(creature.adventure_id));
    if (!adv) return reply.code(404).send({ error: 'Aventura não encontrada.' });

    const isGm = isCampaignGm(db, adv.campaign_id, user.id);
    const canControl =
      isGm ||
      String(creature.owner_user_id ?? '') === user.id ||
      String(creature.controller_user_id ?? '') === user.id;

    if (!canControl) {
      return reply.code(403).send({ error: 'Sem permissão para editar esta ficha.' });
    }

    const field = db.sqlite
      .prepare('SELECT * FROM adventure_sheet_fields WHERE id = ? AND adventure_id = ?')
      .get(fieldId, adv.id) as Record<string, unknown> | undefined;
    if (!field) return reply.code(404).send({ error: 'Campo não pertence a esta aventura.' });

    if (!isGm && field.visibility_scope === 'gm_only') {
      return reply.code(403).send({ error: 'Campo restrito ao Mestre.' });
    }
    if (field.field_type === 'formula') {
      return reply.code(400).send({ error: 'Campos de fórmula são calculados automaticamente.' });
    }

    const body = req.body as { valueJson?: SheetFieldValueJson };
    if (!body?.valueJson || typeof body.valueJson !== 'object') {
      return reply.code(400).send({ error: 'Valor inválido.' });
    }

    db.runTransaction(() => {
      db.sqlite
        .prepare(
          `INSERT INTO creature_field_values (id, creature_id, field_id, value_json, updated_at)
           VALUES (?, ?, ?, ?, datetime('now'))
           ON CONFLICT(creature_id, field_id) DO UPDATE SET
             value_json = excluded.value_json,
             updated_at = datetime('now')`
        )
        .run(crypto.randomUUID(), creatureId, fieldId, JSON.stringify(body.valueJson));

      recalculateCreatureFormulas(db, creatureId);
    });

    emitAdventureSync(adv.id);
    return { ok: true };
  });

  // 1-Click Bestiary Monster Instantiation (`monster_template` -> `monster_instance` x N)
  app.post('/api/creatures/:creatureId/instantiate', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const templateCreatureId = String((req.params as { creatureId: string }).creatureId);
    const source = db.sqlite
      .prepare('SELECT * FROM creatures WHERE id = ?')
      .get(templateCreatureId) as Record<string, unknown> | undefined;
    if (!source) return reply.code(404).send({ error: 'Molde do bestiário não encontrado.' });

    const adv = getAdventureContext(String(source.adventure_id));
    if (!adv) return reply.code(404).send({ error: 'Aventura não encontrada.' });
    if (!isCampaignGm(db, adv.campaign_id, user.id)) {
      return reply.code(403).send({ error: 'Apenas o Mestre pode instanciar criaturas do bestiário.' });
    }

    const schema = z.object({
      count: z.number().int().min(1).max(20).default(1),
      visibilityScope: z.enum(['gm_only', 'public']).default('gm_only'),
    });
    const parsed = schema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: 'Quantidade inválida.' });

    const existingCountRow = db.sqlite
      .prepare('SELECT COUNT(*) AS count FROM creatures WHERE source_creature_id = ?')
      .get(templateCreatureId) as { count: number };
    let seq = Number(existingCountRow.count) + 1;

    const sourceVals = db.sqlite
      .prepare('SELECT field_id, value_json FROM creature_field_values WHERE creature_id = ?')
      .all(templateCreatureId) as Array<{ field_id: string; value_json: string }>;

    const createdIds: string[] = [];

    db.runTransaction(() => {
      const insCreature = db.sqlite.prepare(`
        INSERT INTO creatures (
          id, adventure_id, kind, source_creature_id, name, avatar_url, biography,
          size_category, senses, owner_user_id, controller_user_id, visibility_scope
        ) VALUES (?, ?, 'monster_instance', ?, ?, ?, ?, ?, ?, NULL, NULL, ?)
      `);
      const insVal = db.sqlite.prepare(
        'INSERT INTO creature_field_values (id, creature_id, field_id, value_json) VALUES (?, ?, ?, ?)'
      );

      for (let i = 0; i < parsed.data.count; i++) {
        const newId = crypto.randomUUID();
        createdIds.push(newId);
        insCreature.run(
          newId,
          adv.id,
          templateCreatureId,
          `${String(source.name)} #${seq++}`,
          source.avatar_url as string | null,
          String(source.biography ?? ''),
          String(source.size_category),
          String(source.senses),
          parsed.data.visibilityScope
        );
        for (const sv of sourceVals) {
          insVal.run(crypto.randomUUID(), newId, sv.field_id, sv.value_json);
        }
      }
    });

    emitAdventureSync(adv.id);
    return { createdIds };
  });

  // ==========================================================================
  // Creature Links (Mounts, Companions & Temporary Dominated Creatures)
  // ==========================================================================

  app.post('/api/adventures/:adventureId/links', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const adventureId = String((req.params as { adventureId: string }).adventureId);
    const adv = getAdventureContext(adventureId);
    if (!adv) return reply.code(404).send({ error: 'Aventura não encontrada.' });
    if (!isCampaignGm(db, adv.campaign_id, user.id)) {
      return reply
        .code(403)
        .send({ error: 'Apenas o Mestre pode criar vínculos de companheiros, montarias ou domínio.' });
    }

    const schema = z.object({
      parentCreatureId: z.string().uuid(),
      childCreatureId: z.string().uuid(),
      linkType: z.enum(['permanent', 'temporary']).default('permanent'),
      isMounted: z.boolean().default(false),
      durationSeconds: z.number().int().min(1).nullable().optional(),
      notes: z.string().trim().max(300).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Dados do vínculo inválidos.' });

    if (parsed.data.parentCreatureId === parsed.data.childCreatureId) {
      return reply.code(400).send({ error: 'Uma criatura não pode ser vinculada a si mesma.' });
    }

    const parent = db.sqlite
      .prepare('SELECT id, controller_user_id, owner_user_id FROM creatures WHERE id = ? AND adventure_id = ?')
      .get(parsed.data.parentCreatureId, adventureId) as
      | { id: string; controller_user_id: string | null; owner_user_id: string | null }
      | undefined;

    const child = db.sqlite
      .prepare('SELECT id, controller_user_id FROM creatures WHERE id = ? AND adventure_id = ?')
      .get(parsed.data.childCreatureId, adventureId) as
      | { id: string; controller_user_id: string | null }
      | undefined;

    if (!parent || !child) {
      return reply.code(404).send({ error: 'Criaturas informadas não pertencem a esta aventura.' });
    }

    const linkId = crypto.randomUUID();
    const delegatedController = parent.controller_user_id ?? parent.owner_user_id ?? null;

    db.runTransaction(() => {
      db.sqlite
        .prepare(
          `INSERT INTO creature_links (
            id, adventure_id, parent_creature_id, child_creature_id, link_type,
            previous_controller_user_id, is_mounted, is_active, notes
          ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)`
        )
        .run(
          linkId,
          adventureId,
          parent.id,
          child.id,
          parsed.data.linkType,
          child.controller_user_id,
          parsed.data.isMounted ? 1 : 0,
          parsed.data.notes ?? null
        );

      // Grant control & visibility to the parent's player while linked
      db.sqlite
        .prepare(
          `UPDATE creatures
           SET controller_user_id = ?,
               visibility_scope = CASE WHEN visibility_scope = 'gm_only' THEN 'public' ELSE visibility_scope END
           WHERE id = ?`
        )
        .run(delegatedController, child.id);

      if (parsed.data.linkType === 'temporary' && parsed.data.durationSeconds) {
        const curTick = Number(adv.current_tick ?? 0);
        const effId = crypto.randomUUID();
        db.sqlite
          .prepare(
            `INSERT INTO active_effects (
              id, adventure_id, name, description, category, target_type, target_id,
              duration_type, duration_ticks, started_at_tick, expires_at_tick, status, visibility_scope
            ) VALUES (?, ?, ?, ?, 'control', 'creature_link', ?, 'finite', ?, ?, ?, 'active', 'public')`
          )
          .run(
            effId,
            adventureId,
            `Vínculo Temporário (#${linkId.slice(0, 4)})`,
            parsed.data.notes ?? 'Controle condicional ativo',
            linkId,
            parsed.data.durationSeconds,
            curTick,
            curTick + parsed.data.durationSeconds
          );
        db.sqlite
          .prepare('UPDATE creature_links SET effect_id = ? WHERE id = ?')
          .run(effId, linkId);
      }
    });

    emitAdventureSync(adventureId);
    return { id: linkId };
  });

  // 1-Click GM "Retomar Controle" (Ends temporary/permanent link & restores previous controller)
  app.post('/api/links/:linkId/reclaim', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const linkId = String((req.params as { linkId: string }).linkId);
    const link = db.sqlite
      .prepare('SELECT * FROM creature_links WHERE id = ? AND is_active = 1')
      .get(linkId) as Record<string, unknown> | undefined;
    if (!link) return reply.code(404).send({ error: 'Vínculo ativo não encontrado.' });

    const adv = getAdventureContext(String(link.adventure_id));
    if (!adv) return reply.code(404).send({ error: 'Aventura não encontrada.' });
    if (!isCampaignGm(db, adv.campaign_id, user.id)) {
      return reply.code(403).send({ error: 'Apenas o Mestre pode retomar o controle.' });
    }

    db.runTransaction(() => {
      db.sqlite
        .prepare('UPDATE creature_links SET is_active = 0, is_mounted = 0 WHERE id = ?')
        .run(linkId);

      db.sqlite
        .prepare('UPDATE creatures SET controller_user_id = ? WHERE id = ?')
        .run(
          link.previous_controller_user_id ? String(link.previous_controller_user_id) : null,
          String(link.child_creature_id)
        );
    });

    emitAdventureSync(adv.id);
    return { ok: true };
  });

  // Toggle Mount / Unmount
  app.patch('/api/links/:linkId', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const linkId = String((req.params as { linkId: string }).linkId);
    const link = db.sqlite
      .prepare('SELECT * FROM creature_links WHERE id = ? AND is_active = 1')
      .get(linkId) as Record<string, unknown> | undefined;
    if (!link) return reply.code(404).send({ error: 'Vínculo não encontrado.' });

    const adv = getAdventureContext(String(link.adventure_id));
    if (!adv) return reply.code(404).send({ error: 'Aventura não encontrada.' });

    const parent = db.sqlite
      .prepare('SELECT owner_user_id, controller_user_id FROM creatures WHERE id = ?')
      .get(String(link.parent_creature_id)) as
      | { owner_user_id: string | null; controller_user_id: string | null }
      | undefined;

    const canAct =
      isCampaignGm(db, adv.campaign_id, user.id) ||
      parent?.owner_user_id === user.id ||
      parent?.controller_user_id === user.id;

    if (!canAct) return reply.code(403).send({ error: 'Sem permissão para montar/desmontar.' });

    const schema = z.object({ isMounted: z.boolean() });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Dados inválidos.' });

    db.sqlite
      .prepare('UPDATE creature_links SET is_mounted = ? WHERE id = ?')
      .run(parsed.data.isMounted ? 1 : 0, linkId);

    emitAdventureSync(adv.id);
    return { ok: true };
  });

  // ==========================================================================
  // Material Vehicles Without Consciousness (`vehicles` & `vehicle_members`)
  // ==========================================================================
  app.post('/api/adventures/:adventureId/vehicles', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const adventureId = String((req.params as { adventureId: string }).adventureId);
    const adv = getAdventureContext(adventureId);
    if (!adv) return reply.code(404).send({ error: 'Aventura não encontrada.' });
    if (!isCampaignGm(db, adv.campaign_id, user.id)) {
      return reply.code(403).send({ error: 'Apenas o Mestre cadastra veículos na aventura.' });
    }

    const schema = z.object({
      name: z.string().trim().min(1, 'Informe o nome do veículo.').max(90),
      vehicleKind: z
        .enum(['wagon', 'carriage', 'boat', 'ship', 'train', 'siege_other'])
        .default('wagon'),
      description: z.string().trim().max(1500).default(''),
      imageUrl: z.string().trim().max(500).nullable().optional(),
      sizeCategory: z.enum(['medium', 'large', 'huge', 'gargantuan']).default('large'),
      propulsionType: z
        .enum(['draft', 'sail_row', 'steam_engine', 'mechanical_magic'])
        .default('draft'),
      minPullers: z.number().int().min(0).max(20).default(1),
      maxPassengers: z.number().int().min(0).max(500).default(4),
      baseMovementMeters: z.number().min(1).max(300).default(12),
      hullHpMax: z.number().int().min(1).max(10000).default(40),
      hullHpCurrent: z.number().int().min(0).max(10000).optional(),
      armorClass: z.number().int().min(0).max(60).default(12),
      maxCargoKg: z.number().min(0).max(500000).default(300),
      helmUserId: z.string().uuid().nullable().optional(),
      visibilityScope: z.enum(['gm_only', 'public', 'restricted']).default('public'),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? 'Dados do veículo inválidos.' });
    }

    const d = parsed.data;
    const vehicleId = crypto.randomUUID();
    const cargoPinId = crypto.randomUUID();
    const footprint =
      d.sizeCategory === 'medium'
        ? 1
        : d.sizeCategory === 'huge' || d.sizeCategory === 'gargantuan'
          ? 3
          : 2;
    const hpCur = d.hullHpCurrent ?? d.hullHpMax;

    db.runTransaction(() => {
      db.sqlite
        .prepare(
          `INSERT INTO map_pins (
            id, adventure_id, map_id, title, description, pin_type, visibility_scope
          ) VALUES (?, ?, NULL, ?, ?, 'loot_container', ?)`
        )
        .run(
          cargoPinId,
          adventureId,
          `Bagageiro: ${d.name}`,
          `Compartimento de carga do veículo ${d.name} (máx. ${d.maxCargoKg} kg).`,
          d.visibilityScope
        );

      db.sqlite
        .prepare(
          `INSERT INTO vehicles (
            id, adventure_id, name, vehicle_kind, description, image_url,
            size_category, size_footprint, propulsion_type, min_pullers, max_pullers,
            max_passengers, base_movement_meters, hull_hp_current, hull_hp_max,
            armor_class, max_cargo_kg, cargo_pin_id, helm_user_id, visibility_scope
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          vehicleId,
          adventureId,
          d.name,
          d.vehicleKind,
          d.description,
          d.imageUrl ?? null,
          d.sizeCategory,
          footprint,
          d.propulsionType,
          d.propulsionType === 'draft' ? Math.max(1, d.minPullers) : 0,
          Math.max(4, d.minPullers * 2),
          d.maxPassengers,
          d.baseMovementMeters,
          hpCur,
          d.hullHpMax,
          d.armorClass,
          d.maxCargoKg,
          cargoPinId,
          d.helmUserId ?? null,
          d.visibilityScope
        );
    });

    emitAdventureSync(adventureId);
    return { id: vehicleId, cargoPinId };
  });

  app.patch('/api/vehicles/:vehicleId', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const vehicleId = String((req.params as { vehicleId: string }).vehicleId);
    const veh = db.sqlite
      .prepare('SELECT * FROM vehicles WHERE id = ?')
      .get(vehicleId) as Record<string, unknown> | undefined;
    if (!veh) return reply.code(404).send({ error: 'Veículo não encontrado.' });

    const adv = getAdventureContext(String(veh.adventure_id));
    if (!adv) return reply.code(404).send({ error: 'Aventura não encontrada.' });
    const isGm = isCampaignGm(db, adv.campaign_id, user.id);
    if (!isGm && veh.helm_user_id !== user.id) {
      return reply.code(403).send({ error: 'Sem permissão para editar este veículo.' });
    }

    const schema = z.object({
      name: z.string().trim().min(1).max(90).optional(),
      vehicleKind: z.enum(['wagon', 'carriage', 'boat', 'ship', 'train', 'siege_other']).optional(),
      description: z.string().trim().max(1500).optional(),
      imageUrl: z.string().trim().max(500).nullable().optional(),
      sizeCategory: z.enum(['medium', 'large', 'huge', 'gargantuan']).optional(),
      propulsionType: z.enum(['draft', 'sail_row', 'steam_engine', 'mechanical_magic']).optional(),
      minPullers: z.number().int().min(0).max(20).optional(),
      maxPassengers: z.number().int().min(0).max(500).optional(),
      baseMovementMeters: z.number().min(1).max(300).optional(),
      hullHpCurrent: z.number().int().min(0).max(10000).optional(),
      hullHpMax: z.number().int().min(1).max(10000).optional(),
      armorClass: z.number().int().min(0).max(60).optional(),
      maxCargoKg: z.number().min(0).max(500000).optional(),
      helmUserId: z.string().uuid().nullable().optional(),
      visibilityScope: z.enum(['gm_only', 'public', 'restricted']).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Dados inválidos.' });

    const d = parsed.data;
    const nextName = d.name ?? String(veh.name);
    const nextScope = isGm
      ? (d.visibilityScope ?? (veh.visibility_scope as VisibilityScope))
      : (veh.visibility_scope as VisibilityScope);
    const nextSize = d.sizeCategory ?? String(veh.size_category);
    const nextFootprint =
      nextSize === 'medium' ? 1 : nextSize === 'huge' || nextSize === 'gargantuan' ? 3 : 2;

    db.runTransaction(() => {
      db.sqlite
        .prepare(
          `UPDATE vehicles
           SET name = ?, vehicle_kind = ?, description = ?, image_url = ?,
               size_category = ?, size_footprint = ?, propulsion_type = ?,
               min_pullers = ?, max_passengers = ?, base_movement_meters = ?,
               hull_hp_current = ?, hull_hp_max = ?, armor_class = ?,
               max_cargo_kg = ?, helm_user_id = ?, visibility_scope = ?
           WHERE id = ?`
        )
        .run(
          nextName,
          d.vehicleKind ?? String(veh.vehicle_kind),
          d.description ?? String(veh.description ?? ''),
          d.imageUrl === undefined ? (veh.image_url as string | null) : d.imageUrl,
          nextSize,
          nextFootprint,
          d.propulsionType ?? String(veh.propulsion_type),
          d.minPullers ?? Number(veh.min_pullers ?? 1),
          d.maxPassengers ?? Number(veh.max_passengers ?? 4),
          d.baseMovementMeters ?? Number(veh.base_movement_meters ?? 12),
          d.hullHpCurrent ?? Number(veh.hull_hp_current ?? 40),
          d.hullHpMax ?? Number(veh.hull_hp_max ?? 40),
          d.armorClass ?? Number(veh.armor_class ?? 12),
          d.maxCargoKg ?? Number(veh.max_cargo_kg ?? 300),
          isGm && d.helmUserId !== undefined ? d.helmUserId : (veh.helm_user_id as string | null),
          nextScope,
          vehicleId
        );

      if (veh.cargo_pin_id) {
        db.sqlite
          .prepare('UPDATE map_pins SET title = ?, visibility_scope = ? WHERE id = ?')
          .run(`Bagageiro: ${nextName}`, nextScope, String(veh.cargo_pin_id));
      }
    });

    io.to(`adventure:${adv.id}`).emit('adventure:sync', {
      adventureId: adv.id,
      scopes: ['workspace', 'stage3'],
    });
    return { ok: true };
  });

  app.delete('/api/vehicles/:vehicleId', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const vehicleId = String((req.params as { vehicleId: string }).vehicleId);
    const veh = db.sqlite
      .prepare('SELECT * FROM vehicles WHERE id = ?')
      .get(vehicleId) as Record<string, unknown> | undefined;
    if (!veh) return reply.code(404).send({ error: 'Veículo não encontrado.' });

    const adv = getAdventureContext(String(veh.adventure_id));
    if (!adv || !isCampaignGm(db, adv.campaign_id, user.id)) {
      return reply.code(403).send({ error: 'Apenas o Mestre remove veículos.' });
    }

    db.runTransaction(() => {
      if (veh.cargo_pin_id) {
        const cargoPinId = String(veh.cargo_pin_id);
        const fallbackPin = db.sqlite
          .prepare(
            "SELECT id FROM map_pins WHERE adventure_id = ? AND id != ? AND pin_type = 'loot_container' ORDER BY visibility_scope = 'public' DESC LIMIT 1"
          )
          .get(adv.id, cargoPinId) as { id: string } | undefined;

        if (fallbackPin) {
          db.sqlite
            .prepare(
              "UPDATE items SET container_pin_id = ? WHERE container_type = 'map_pin' AND container_pin_id = ?"
            )
            .run(fallbackPin.id, cargoPinId);
        } else {
          db.sqlite
            .prepare(
              "UPDATE items SET container_type = 'lost_destroyed', container_pin_id = NULL, lost_reason = 'Veículo removido' WHERE container_type = 'map_pin' AND container_pin_id = ?"
            )
            .run(cargoPinId);
        }
        db.sqlite.prepare('UPDATE vehicles SET cargo_pin_id = NULL WHERE id = ?').run(vehicleId);
        db.sqlite.prepare('DELETE FROM map_pins WHERE id = ?').run(cargoPinId);
      }
      db.sqlite.prepare('DELETE FROM vehicles WHERE id = ?').run(vehicleId);
    });

    io.to(`adventure:${adv.id}`).emit('adventure:sync', {
      adventureId: adv.id,
      scopes: ['workspace', 'stage3'],
    });
    return { ok: true };
  });

  app.post('/api/vehicles/:vehicleId/members', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const vehicleId = String((req.params as { vehicleId: string }).vehicleId);
    const veh = db.sqlite
      .prepare('SELECT * FROM vehicles WHERE id = ?')
      .get(vehicleId) as Record<string, unknown> | undefined;
    if (!veh) return reply.code(404).send({ error: 'Veículo não encontrado.' });

    const adv = getAdventureContext(String(veh.adventure_id));
    if (!adv) return reply.code(404).send({ error: 'Aventura não encontrada.' });
    const isGm = isCampaignGm(db, adv.campaign_id, user.id);

    const schema = z.object({
      creatureId: z.string().uuid(),
      memberRole: z.enum(['puller', 'driver', 'passenger']).default('passenger'),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Dados inválidos.' });

    const d = parsed.data;
    const creature = db.sqlite
      .prepare('SELECT * FROM creatures WHERE id = ? AND adventure_id = ?')
      .get(d.creatureId, adv.id) as Record<string, unknown> | undefined;
    if (!creature) return reply.code(404).send({ error: 'Criatura não encontrada.' });

    const canControlCreature =
      isGm ||
      creature.owner_user_id === user.id ||
      creature.controller_user_id === user.id;
    if (!canControlCreature) {
      return reply.code(403).send({ error: 'Sem permissão para atrelar ou embarcar esta criatura.' });
    }

    if (d.memberRole !== 'puller' && !isGm) {
      const aboardCountRow = db.sqlite
        .prepare("SELECT COUNT(*) AS c FROM vehicle_members WHERE vehicle_id = ? AND member_role != 'puller' AND creature_id != ?")
        .get(vehicleId, d.creatureId) as { c: number };
      if (Number(aboardCountRow.c) >= Number(veh.max_passengers ?? 4)) {
        return reply.code(409).send({
          error: `Capacidade máxima de passageiros (${veh.max_passengers}) atingida em ${String(veh.name)}.`,
        });
      }
    }

    db.runTransaction(() => {
      // Remove from any other vehicle first so a creature isn't hitched to two wagons at once
      db.sqlite.prepare('DELETE FROM vehicle_members WHERE creature_id = ?').run(d.creatureId);

      db.sqlite
        .prepare(
          `INSERT INTO vehicle_members (id, vehicle_id, creature_id, member_role)
           VALUES (?, ?, ?, ?)`
        )
        .run(crypto.randomUUID(), vehicleId, d.creatureId, d.memberRole);

      if (d.memberRole === 'driver' && !veh.helm_user_id) {
        const driverUser =
          (creature.controller_user_id as string | null) ??
          (creature.owner_user_id as string | null);
        if (driverUser) {
          db.sqlite
            .prepare('UPDATE vehicles SET helm_user_id = ? WHERE id = ?')
            .run(driverUser, vehicleId);
        }
      }
    });

    io.to(`adventure:${adv.id}`).emit('adventure:sync', {
      adventureId: adv.id,
      scopes: ['workspace', 'stage3'],
    });
    return { ok: true };
  });

  app.delete('/api/vehicles/:vehicleId/members/:creatureId', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const { vehicleId, creatureId } = req.params as { vehicleId: string; creatureId: string };
    const veh = db.sqlite
      .prepare('SELECT * FROM vehicles WHERE id = ?')
      .get(vehicleId) as Record<string, unknown> | undefined;
    if (!veh) return reply.code(404).send({ error: 'Veículo não encontrado.' });

    const adv = getAdventureContext(String(veh.adventure_id));
    if (!adv) return reply.code(404).send({ error: 'Aventura não encontrada.' });
    const isGm = isCampaignGm(db, adv.campaign_id, user.id);

    const creature = db.sqlite
      .prepare('SELECT owner_user_id, controller_user_id FROM creatures WHERE id = ?')
      .get(creatureId) as { owner_user_id: string | null; controller_user_id: string | null } | undefined;

    if (
      !isGm &&
      creature?.owner_user_id !== user.id &&
      creature?.controller_user_id !== user.id
    ) {
      return reply.code(403).send({ error: 'Sem permissão para desatrelar ou desembarcar.' });
    }

    db.sqlite
      .prepare('DELETE FROM vehicle_members WHERE vehicle_id = ? AND creature_id = ?')
      .run(vehicleId, creatureId);

    io.to(`adventure:${adv.id}`).emit('adventure:sync', {
      adventureId: adv.id,
      scopes: ['workspace', 'stage3'],
    });
    return { ok: true };
  });

  // Delete Creature Sheet Completely (Cleans up items, tokens, links, effects & memories!)
  app.delete('/api/creatures/:creatureId', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const creatureId = String((req.params as { creatureId: string }).creatureId);
    const creature = db.sqlite
      .prepare('SELECT * FROM creatures WHERE id = ?')
      .get(creatureId) as Record<string, unknown> | undefined;
    if (!creature) return reply.code(404).send({ error: 'Ficha não encontrada.' });

    const adv = getAdventureContext(String(creature.adventure_id));
    if (!adv) return reply.code(404).send({ error: 'Aventura não encontrada.' });
    const isGm = isCampaignGm(db, adv.campaign_id, user.id);
    const isOwner = String(creature.owner_user_id ?? '') === user.id;

    if (!isGm && !isOwner) {
      return reply
        .code(403)
        .send({ error: 'Apenas o Mestre ou o dono da ficha pode excluí-la permanentemente.' });
    }

    db.runTransaction(() => {
      // Delete items carried by this creature BEFORE deleting creature so `items` CHECK constraint never fails!
      db.sqlite
        .prepare("DELETE FROM active_effects WHERE target_type = 'item' AND target_id IN (SELECT id FROM items WHERE container_creature_id = ?)")
        .run(creatureId);
      db.sqlite
        .prepare('DELETE FROM items WHERE container_creature_id = ?')
        .run(creatureId);
      db.sqlite
        .prepare("DELETE FROM active_effects WHERE target_type = 'creature' AND target_id = ?")
        .run(creatureId);
      db.sqlite
        .prepare("DELETE FROM entity_visibility_grants WHERE entity_type = 'creature' AND entity_id = ?")
        .run(creatureId);
      db.sqlite.prepare('DELETE FROM creatures WHERE id = ?').run(creatureId);
    });

    io.to(`adventure:${adv.id}`).emit('adventure:sync', {
      adventureId: adv.id,
      scopes: ['workspace', 'stage2', 'stage3'],
    });
    io.emit('campaigns:changed', { campaignId: adv.campaign_id });
    return { ok: true };
  });

  // Delete Adventure Completely
  app.delete('/api/adventures/:adventureId', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const adventureId = String((req.params as { adventureId: string }).adventureId);
    const adv = getAdventureContext(adventureId);
    if (!adv) return reply.code(404).send({ error: 'Aventura não encontrada.' });

    const camp = db.sqlite
      .prepare('SELECT owner_id FROM campaigns WHERE id = ?')
      .get(adv.campaign_id) as { owner_id: string } | undefined;
    const isGm = isCampaignGm(db, adv.campaign_id, user.id);
    const isOwner = camp?.owner_id === user.id;

    if (!isGm && !isOwner && user.platformRole === 'user') {
      return reply
        .code(403)
        .send({ error: 'Apenas o Mestre ou o Dono da campanha pode excluir aventuras.' });
    }

    db.runTransaction(() => {
      db.sqlite.prepare('DELETE FROM items WHERE adventure_id = ?').run(adventureId);
      db.sqlite.prepare('DELETE FROM adventures WHERE id = ?').run(adventureId);
    });

    io.emit('campaigns:changed', { campaignId: adv.campaign_id });
    return { ok: true };
  });
}
