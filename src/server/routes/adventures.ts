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
          seconds_per_step: number;
          created_at: string;
        }
      | undefined;
  }

  // 1. Rule Templates Library (Old Dragon + Custom)
  app.get('/api/templates', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const rows = db.sqlite
      .prepare(
        `SELECT t.*, (SELECT COUNT(*) FROM template_fields tf WHERE tf.template_id = t.id) AS fields_count
         FROM rule_templates t
         ORDER BY t.is_system_preset DESC, t.created_at ASC`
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
        displayOrder: Number(f.display_order ?? 0),
      }));

      return {
        id: String(r.id),
        campaignId: r.campaign_id ? String(r.campaign_id) : null,
        name: String(r.name),
        description: String(r.description ?? ''),
        isSystemPreset: Boolean(r.is_system_preset),
        fieldsCount: Number(r.fields_count ?? fields.length),
        fields,
      };
    });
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
          `INSERT INTO rule_templates (id, campaign_id, name, description, is_system_preset, created_by)
           VALUES (?, ?, ?, ?, 0, ?)`
        )
        .run(templateId, adv.campaign_id, parsed.data.name, parsed.data.description, user.id);

      const ins = db.sqlite.prepare(`
        INSERT INTO template_fields (
          id, template_id, section, field_key, label, field_type, formula_expr,
          default_value, config, is_movement_stat, is_hp_stat, display_order
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
          default_value, config, is_movement_stat, is_hp_stat, visibility_scope, display_order
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'public', ?)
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

    const payload: AdventureWorkspacePayload = {
      adventure: {
        id: adv.id,
        campaignId: adv.campaign_id,
        name: adv.name,
        description: adv.description,
        status: adv.status,
        sourceTemplateId: adv.source_template_id,
        currentTick: Number(adv.current_tick),
        clockScale: adv.clock_scale,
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

    const defaultVal: SheetFieldValueJson =
      d.fieldType === 'number'
        ? { value: 10 }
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
              default_value, config, visibility_scope, display_order
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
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
            JSON.stringify(d.unit ? { unit: d.unit } : {}),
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
}
