import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { Server as SocketIOServer } from 'socket.io';
import { z } from 'zod';
import { resolveTableFormulaRoll } from '../../shared/engine/dice.js';
import type {
  ActionModifiersMap,
  RandomTableEntry,
  StatModifierRule,
} from '../../shared/etapa2-types.js';
import type { SheetFieldValueJson } from '../../shared/etapa1-types.js';
import type { ActionCategory, VisibilityScope } from '../../shared/types.js';
import {
  canViewEntity,
  getCampaignMemberRole,
  isCampaignGm,
  requireAuth,
} from '../auth.js';
import type { RpgDeskDatabase } from '../db.js';
import { recalculateCreatureFormulas, syncEntityGrants } from './adventures.js';

/**
 * Computes effective numeric stats + category modifiers for a creature
 * combining sheet values and all active `active_effects` on that creature.
 */
function buildCreatureRollContext(
  db: RpgDeskDatabase,
  adventureId: string,
  creatureId: string | null,
  actionCategory: ActionCategory
): {
  statContext: Record<string, number>;
  effectModifiers: Array<{ label: string; value: number; source: string }>;
} {
  if (!creatureId) return { statContext: {}, effectModifiers: [] };

  const fields = db.sqlite
    .prepare('SELECT id, field_key, field_type, default_value FROM adventure_sheet_fields WHERE adventure_id = ?')
    .all(adventureId) as Array<{
    id: string;
    field_key: string;
    field_type: string;
    default_value: string;
  }>;

  const valRows = db.sqlite
    .prepare('SELECT field_id, value_json FROM creature_field_values WHERE creature_id = ?')
    .all(creatureId) as Array<{ field_id: string; value_json: string }>;
  const valMap = new Map(
    valRows.map((v) => [v.field_id, JSON.parse(v.value_json) as SheetFieldValueJson])
  );

  const statContext: Record<string, number> = {};
  for (const f of fields) {
    const val = valMap.get(f.id) ?? (JSON.parse(f.default_value) as SheetFieldValueJson);
    if (f.field_type === 'number' && 'value' in val) {
      statContext[f.field_key.toLowerCase()] = Number(val.value) || 0;
    } else if (f.field_type === 'resource_bar' && 'current' in val) {
      statContext[f.field_key.toLowerCase()] = Number(val.current) || 0;
    } else if (f.field_type === 'formula' && 'cached_value' in val) {
      statContext[f.field_key.toLowerCase()] = Number(val.cached_value) || 0;
    }
  }

  // Apply stat_modifiers & collect action_modifiers from active creature effects
  const effRows = db.sqlite
    .prepare(
      `SELECT name, category, stat_modifiers, action_modifiers
       FROM active_effects
       WHERE adventure_id = ? AND target_type = 'creature' AND target_id = ? AND status = 'active'`
    )
    .all(adventureId, creatureId) as Array<{
    name: string;
    category: string;
    stat_modifiers: string;
    action_modifiers: string;
  }>;

  const effectModifiers: Array<{ label: string; value: number; source: string }> = [];

  for (const eff of effRows) {
    const statRules = JSON.parse(eff.stat_modifiers || '[]') as StatModifierRule[];
    for (const rule of statRules) {
      const k = rule.fieldKey.toLowerCase();
      if (rule.op === 'set') {
        statContext[k] = rule.value;
      } else {
        statContext[k] = (statContext[k] ?? 0) + rule.value;
      }
    }

    const actMap = JSON.parse(eff.action_modifiers || '{}') as ActionModifiersMap;
    const catMod = actMap[actionCategory] ?? 0;
    const genMod = actionCategory !== 'general' ? (actMap.general ?? 0) : 0;
    const combined = catMod + genMod;
    if (combined !== 0) {
      effectModifiers.push({
        label: eff.name,
        value: combined,
        source: eff.category,
      });
    }
  }

  return { statContext, effectModifiers };
}

export function registerSessionMuralInteractionsDiceRoutes(
  app: FastifyInstance,
  db: RpgDeskDatabase,
  io: SocketIOServer
) {
  function emitAdventureSync(adventureId: string) {
    io.to(`adventure:${adventureId}`).emit('adventure:sync', { adventureId });
  }

  function getAdventureRow(adventureId: string) {
    return db.sqlite
      .prepare('SELECT id, campaign_id, current_tick FROM adventures WHERE id = ?')
      .get(adventureId) as
      | { id: string; campaign_id: string; current_tick: number }
      | undefined;
  }

  function getLiveSessionId(adventureId: string): string | null {
    const row = db.sqlite
      .prepare(
        "SELECT id FROM sessions WHERE adventure_id = ? AND status = 'live' ORDER BY session_number DESC LIMIT 1"
      )
      .get(adventureId) as { id: string } | undefined;
    return row?.id ?? null;
  }

  // ==========================================================================
  // 1. Sessions & Chronicle ("Descrição do Momento")
  // ==========================================================================

  app.post('/api/adventures/:adventureId/sessions', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const adventureId = String((req.params as { adventureId: string }).adventureId);
    const adv = getAdventureRow(adventureId);
    if (!adv || !isCampaignGm(db, adv.campaign_id, user.id)) {
      return reply.code(403).send({ error: 'Apenas o Mestre inicia sessões.' });
    }

    const schema = z.object({
      title: z.string().trim().min(1).max(120),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Informe o título da sessão.' });

    const maxNumRow = db.sqlite
      .prepare('SELECT COALESCE(MAX(session_number), 0) AS n FROM sessions WHERE adventure_id = ?')
      .get(adventureId) as { n: number };
    const nextNum = Number(maxNumRow.n) + 1;
    const sessionId = crypto.randomUUID();
    const currentTick = Number(adv.current_tick ?? 0);

    db.runTransaction(() => {
      // End any previous live session cleanly
      db.sqlite
        .prepare(
          "UPDATE sessions SET status = 'ended', in_game_end_tick = ?, ended_at = datetime('now') WHERE adventure_id = ? AND status = 'live'"
        )
        .run(currentTick, adventureId);

      db.sqlite
        .prepare(
          `INSERT INTO sessions (
            id, adventure_id, session_number, title, status, in_game_start_tick, started_at
          ) VALUES (?, ?, ?, ?, 'live', ?, datetime('now'))`
        )
        .run(sessionId, adventureId, nextNum, parsed.data.title, currentTick);

      db.sqlite
        .prepare(
          `INSERT INTO session_logs (
            id, adventure_id, session_id, channel, author_user_id, content, in_game_tick, visibility_scope
          ) VALUES (?, ?, ?, 'system', ?, ?, ?, 'public')`
        )
        .run(
          crypto.randomUUID(),
          adventureId,
          sessionId,
          user.id,
          `Sessão #${nextNum} iniciada: ${parsed.data.title}`,
          currentTick
        );
    });

    emitAdventureSync(adventureId);
    return { id: sessionId, sessionNumber: nextNum };
  });

  app.patch('/api/sessions/:sessionId', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const sessionId = String((req.params as { sessionId: string }).sessionId);
    const sess = db.sqlite
      .prepare('SELECT * FROM sessions WHERE id = ?')
      .get(sessionId) as Record<string, unknown> | undefined;
    if (!sess) return reply.code(404).send({ error: 'Sessão não encontrada.' });

    const adv = getAdventureRow(String(sess.adventure_id));
    if (!adv || !isCampaignGm(db, adv.campaign_id, user.id)) {
      return reply.code(403).send({ error: 'Apenas o Mestre encerra ou consolida a Crônica.' });
    }

    const schema = z.object({
      title: z.string().trim().min(1).max(120).optional(),
      chronicleSummary: z.string().trim().max(10000).optional(),
      endSession: z.boolean().optional(),
      status: z.enum(['planned', 'live', 'ended']).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Dados inválidos.' });

    const currentTick = Number(adv.current_tick ?? 0);
    const shouldEnd = Boolean(parsed.data.endSession || parsed.data.status === 'ended');
    const nextTitle = parsed.data.title ?? String(sess.title);
    const nextSummary =
      parsed.data.chronicleSummary !== undefined
        ? parsed.data.chronicleSummary
        : String(sess.chronicle_summary ?? '');
    const sessionNumber = Number(sess.session_number ?? 1);

    db.runTransaction(() => {
      db.sqlite
        .prepare(
          `UPDATE sessions
           SET title = ?,
               chronicle_summary = ?,
               status = ?,
               in_game_end_tick = CASE WHEN ? = 1 THEN ? ELSE in_game_end_tick END,
               ended_at = CASE WHEN ? = 1 THEN datetime('now') ELSE ended_at END
           WHERE id = ?`
        )
        .run(
          nextTitle,
          nextSummary,
          shouldEnd ? 'ended' : (parsed.data.status ?? String(sess.status)),
          shouldEnd ? 1 : 0,
          currentTick,
          shouldEnd ? 1 : 0,
          sessionId
        );

      // Persist / Sync the published Session Summary directly into the Chronicle (`session_logs` narrative)!
      if (parsed.data.chronicleSummary !== undefined) {
        const existingSummaryLog = db.sqlite
          .prepare(
            `SELECT id FROM session_logs
             WHERE session_id = ? AND channel = 'narrative'
               AND payload LIKE '%"kind":"session_summary"%'
             LIMIT 1`
          )
          .get(sessionId) as { id: string } | undefined;

        const summaryPayload = JSON.stringify({
          kind: 'session_summary',
          sessionNumber,
          sessionTitle: nextTitle,
        });

        if (nextSummary.length > 0) {
          if (existingSummaryLog) {
            db.sqlite
              .prepare(
                'UPDATE session_logs SET content = ?, payload = ?, in_game_tick = ? WHERE id = ?'
              )
              .run(nextSummary, summaryPayload, currentTick, existingSummaryLog.id);
          } else {
            db.sqlite
              .prepare(
                `INSERT INTO session_logs (
                  id, adventure_id, session_id, channel, author_user_id,
                  content, payload, in_game_tick, visibility_scope
                ) VALUES (?, ?, ?, 'narrative', ?, ?, ?, ?, 'public')`
              )
              .run(
                crypto.randomUUID(),
                adv.id,
                sessionId,
                user.id,
                nextSummary,
                summaryPayload,
                currentTick
              );
          }
        } else if (existingSummaryLog) {
          db.sqlite.prepare('DELETE FROM session_logs WHERE id = ?').run(existingSummaryLog.id);
        }
      }
    });

    emitAdventureSync(adv.id);
    return { ok: true };
  });

  app.delete('/api/sessions/:sessionId', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const sessionId = String((req.params as { sessionId: string }).sessionId);
    const sess = db.sqlite
      .prepare('SELECT adventure_id FROM sessions WHERE id = ?')
      .get(sessionId) as { adventure_id: string } | undefined;
    if (!sess) return reply.code(404).send({ error: 'Sessão não encontrada.' });

    const adv = getAdventureRow(sess.adventure_id);
    if (!adv || !isCampaignGm(db, adv.campaign_id, user.id)) {
      return reply.code(403).send({ error: 'Apenas o Mestre exclui sessões.' });
    }

    db.runTransaction(() => {
      db.sqlite
        .prepare(
          `DELETE FROM session_logs WHERE session_id = ? AND payload LIKE '%"kind":"session_summary"%'`
        )
        .run(sessionId);
      db.sqlite.prepare('UPDATE session_logs SET session_id = NULL WHERE session_id = ?').run(sessionId);
      db.sqlite.prepare('DELETE FROM sessions WHERE id = ?').run(sessionId);
    });

    emitAdventureSync(adv.id);
    return { ok: true };
  });

  // Post Narrative ("Descrição do Momento") Log
  app.post('/api/adventures/:adventureId/logs', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const adventureId = String((req.params as { adventureId: string }).adventureId);
    const adv = getAdventureRow(adventureId);
    if (!adv) return reply.code(404).send({ error: 'Aventura não encontrada.' });

    const myRole = getCampaignMemberRole(db, adv.campaign_id, user.id);
    if (!myRole) return reply.code(403).send({ error: 'Sem acesso.' });
    const isGm = isCampaignGm(db, adv.campaign_id, user.id);

    const schema = z.object({
      content: z.string().trim().min(1).max(3000),
      creatureId: z.string().uuid().nullable().optional(),
      visibilityScope: z.enum(['public', 'gm_only']).default('public'),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Escreva a descrição do momento.' });

    const id = crypto.randomUUID();
    const liveSessionId = getLiveSessionId(adventureId);
    const scope: VisibilityScope = isGm ? parsed.data.visibilityScope : 'public';

    db.sqlite
      .prepare(
        `INSERT INTO session_logs (
          id, adventure_id, session_id, channel, author_user_id, creature_id,
          content, in_game_tick, visibility_scope
        ) VALUES (?, ?, ?, 'narrative', ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        adventureId,
        liveSessionId,
        user.id,
        parsed.data.creatureId ?? null,
        parsed.data.content,
        Number(adv.current_tick ?? 0),
        scope
      );

    emitAdventureSync(adventureId);
    return { id };
  });

  // ==========================================================================
  // 2. Mural da Aventura (House Rules & Shared Gallery)
  // ==========================================================================

  app.post('/api/adventures/:adventureId/mural', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const adventureId = String((req.params as { adventureId: string }).adventureId);
    const adv = getAdventureRow(adventureId);
    if (!adv) return reply.code(404).send({ error: 'Aventura não encontrada.' });

    const myRole = getCampaignMemberRole(db, adv.campaign_id, user.id);
    if (!myRole) return reply.code(403).send({ error: 'Sem acesso.' });
    const isGm = isCampaignGm(db, adv.campaign_id, user.id);

    const schema = z.object({
      postType: z
        .enum(['scene_image', 'shared_item', 'house_rule', 'announcement'])
        .default('scene_image'),
      title: z.string().trim().min(1).max(120),
      content: z.string().trim().max(4000).default(''),
      imageUrl: z.string().trim().max(500).nullable().optional(),
      isPinned: z.boolean().default(false),
      visibilityScope: z.enum(['public', 'gm_only', 'restricted']).default('public'),
      grantedUserIds: z.array(z.string().uuid()).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Dados do post inválidos.' });

    const d = parsed.data;
    const id = crypto.randomUUID();
    const effectiveScope: VisibilityScope = isGm ? d.visibilityScope : 'public';
    const effectivePinned = isGm ? (d.isPinned || d.postType === 'house_rule') : false;

    db.runTransaction(() => {
      db.sqlite
        .prepare(
          `INSERT INTO mural_posts (
            id, adventure_id, post_type, title, content, image_url, is_pinned,
            visibility_scope, author_user_id
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          id,
          adventureId,
          d.postType,
          d.title,
          d.content,
          d.imageUrl ?? null,
          effectivePinned ? 1 : 0,
          effectiveScope,
          user.id
        );

      if (isGm && effectiveScope === 'restricted') {
        db.sqlite
          .prepare('DELETE FROM entity_visibility_grants WHERE entity_type = ? AND entity_id = ?')
          .run('mural_post', id);
        for (const uid of d.grantedUserIds ?? []) {
          db.sqlite
            .prepare(
              'INSERT OR IGNORE INTO entity_visibility_grants (id, adventure_id, entity_type, entity_id, user_id, granted_by) VALUES (?, ?, ?, ?, ?, ?)'
            )
            .run(crypto.randomUUID(), adventureId, 'mural_post', id, uid, user.id);
        }
      }
    });

    emitAdventureSync(adventureId);
    return { id };
  });

  app.delete('/api/mural/:postId', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const postId = String((req.params as { postId: string }).postId);
    const post = db.sqlite
      .prepare('SELECT * FROM mural_posts WHERE id = ?')
      .get(postId) as Record<string, unknown> | undefined;
    if (!post) return reply.code(404).send({ error: 'Post não encontrado.' });

    const adv = getAdventureRow(String(post.adventure_id));
    if (!adv) return reply.code(404).send({ error: 'Aventura não encontrada.' });

    const isGm = isCampaignGm(db, adv.campaign_id, user.id);
    if (!isGm && String(post.author_user_id) !== user.id) {
      return reply.code(403).send({ error: 'Sem permissão para excluir.' });
    }

    db.sqlite.prepare('DELETE FROM mural_posts WHERE id = ?').run(postId);
    emitAdventureSync(adv.id);
    return { ok: true };
  });

  // ==========================================================================
  // 3. NPC Interactions, Atomic Trades & Save Excerpt to Memory
  // ==========================================================================

  app.post('/api/adventures/:adventureId/interactions', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const adventureId = String((req.params as { adventureId: string }).adventureId);
    const adv = getAdventureRow(adventureId);
    if (!adv) return reply.code(404).send({ error: 'Aventura não encontrada.' });

    const myRole = getCampaignMemberRole(db, adv.campaign_id, user.id);
    if (!myRole) return reply.code(403).send({ error: 'Sem acesso.' });
    const isGm = isCampaignGm(db, adv.campaign_id, user.id);

    const schema = z.object({
      title: z.string().trim().min(1).max(120),
      visibilityScope: z.enum(['public', 'gm_only', 'restricted']).default('public'),
      grantedUserIds: z.array(z.string().uuid()).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Informe o título da interação.' });

    const id = crypto.randomUUID();
    const scope: VisibilityScope = isGm ? parsed.data.visibilityScope : 'public';

    db.runTransaction(() => {
      db.sqlite
        .prepare(
          `INSERT INTO interactions (id, adventure_id, session_id, title, status, visibility_scope)
           VALUES (?, ?, ?, ?, 'active', ?)`
        )
        .run(id, adventureId, getLiveSessionId(adventureId), parsed.data.title, scope);

      if (isGm && scope === 'restricted') {
        for (const uid of parsed.data.grantedUserIds ?? []) {
          db.sqlite
            .prepare(
              'INSERT OR IGNORE INTO entity_visibility_grants (id, adventure_id, entity_type, entity_id, user_id, granted_by) VALUES (?, ?, ?, ?, ?, ?)'
            )
            .run(crypto.randomUUID(), adventureId, 'interaction', id, uid, user.id);
        }
      }
    });

    emitAdventureSync(adventureId);
    return { id };
  });

  app.post('/api/interactions/:interactionId/messages', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const interactionId = String((req.params as { interactionId: string }).interactionId);
    const inter = db.sqlite
      .prepare('SELECT * FROM interactions WHERE id = ?')
      .get(interactionId) as Record<string, unknown> | undefined;
    if (!inter) return reply.code(404).send({ error: 'Interação não encontrada.' });

    const adv = getAdventureRow(String(inter.adventure_id));
    if (!adv) return reply.code(404).send({ error: 'Aventura não encontrada.' });

    if (
      !canViewEntity(
        db,
        adv.campaign_id,
        'interaction',
        interactionId,
        inter.visibility_scope as VisibilityScope,
        user.id
      )
    ) {
      return reply.code(403).send({ error: 'Sem acesso a esta interação.' });
    }

    const isGm = isCampaignGm(db, adv.campaign_id, user.id);
    const schema = z.object({
      content: z.string().trim().min(1).max(3000),
      impersonatedCreatureId: z.string().uuid().nullable().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Mensagem vazia.' });

    let speakerId: string | null = parsed.data.impersonatedCreatureId ?? null;
    if (speakerId && !isGm) {
      // Non-GM can only speak as a creature they own/control
      const c = db.sqlite
        .prepare('SELECT owner_user_id, controller_user_id FROM creatures WHERE id = ?')
        .get(speakerId) as
        | { owner_user_id: string | null; controller_user_id: string | null }
        | undefined;
      if (!c || (c.owner_user_id !== user.id && c.controller_user_id !== user.id)) {
        speakerId = null;
      }
    }

    const msgId = crypto.randomUUID();
    db.sqlite
      .prepare(
        `INSERT INTO interaction_messages (
          id, interaction_id, sender_user_id, impersonated_creature_id,
          message_type, content, in_game_tick
        ) VALUES (?, ?, ?, ?, 'dialogue', ?, ?)`
      )
      .run(
        msgId,
        interactionId,
        user.id,
        speakerId,
        parsed.data.content,
        Number(adv.current_tick ?? 0)
      );

    emitAdventureSync(adv.id);
    return { id: msgId };
  });

  // Atomic Interaction Trade (`execute_interaction_trade`)
  app.post('/api/interactions/:interactionId/trade', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const interactionId = String((req.params as { interactionId: string }).interactionId);
    const inter = db.sqlite
      .prepare('SELECT * FROM interactions WHERE id = ?')
      .get(interactionId) as Record<string, unknown> | undefined;
    if (!inter) return reply.code(404).send({ error: 'Interação não encontrada.' });

    const adv = getAdventureRow(String(inter.adventure_id));
    if (!adv) return reply.code(404).send({ error: 'Aventura não encontrada.' });
    const isGm = isCampaignGm(db, adv.campaign_id, user.id);

    const schema = z.object({
      fromCreatureId: z.string().uuid(),
      toCreatureId: z.string().uuid(),
      itemId: z.string().uuid().nullable().optional(),
      coinsAmount: z.number().int().min(0).default(0),
      createMemoryForGiver: z.boolean().default(true),
      notes: z.string().trim().max(300).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Dados da troca inválidos.' });

    const d = parsed.data;
    if (!d.itemId && d.coinsAmount <= 0) {
      return reply.code(400).send({ error: 'Selecione um item ou informe moedas para transferir.' });
    }

    const fromCreature = db.sqlite
      .prepare('SELECT * FROM creatures WHERE id = ? AND adventure_id = ?')
      .get(d.fromCreatureId, adv.id) as Record<string, unknown> | undefined;
    const toCreature = db.sqlite
      .prepare('SELECT * FROM creatures WHERE id = ? AND adventure_id = ?')
      .get(d.toCreatureId, adv.id) as Record<string, unknown> | undefined;

    if (!fromCreature || !toCreature) {
      return reply.code(404).send({ error: 'Participantes da troca não encontrados.' });
    }

    if (
      !isGm &&
      fromCreature.owner_user_id !== user.id &&
      fromCreature.controller_user_id !== user.id
    ) {
      return reply
        .code(403)
        .send({ error: 'Você só pode entregar itens/moedas de fichas que você controla.' });
    }

    const currentTick = Number(adv.current_tick ?? 0);

    try {
      db.runTransaction(() => {
        const summaryParts: string[] = [];

        if (d.itemId) {
          const item = db.sqlite
            .prepare('SELECT * FROM items WHERE id = ? AND adventure_id = ?')
            .get(d.itemId, adv.id) as Record<string, unknown> | undefined;

          if (!item || String(item.container_creature_id ?? '') !== d.fromCreatureId) {
            throw new Error('O item selecionado não está mais na posse do remetente.');
          }

          db.sqlite
            .prepare(
              "UPDATE items SET container_type = 'creature', container_creature_id = ?, container_pin_id = NULL, is_equipped = 0 WHERE id = ?"
            )
            .run(d.toCreatureId, d.itemId);

          db.sqlite
            .prepare(
              `INSERT INTO item_history (
                id, item_id, adventure_id, session_id, event_type,
                from_container_type, from_entity_id, from_label,
                to_container_type, to_entity_id, to_label,
                actor_user_id, notes, in_game_tick
              ) VALUES (?, ?, ?, ?, ?, 'creature', ?, ?, 'creature', ?, ?, ?, ?, ?)`
            )
            .run(
              crypto.randomUUID(),
              d.itemId,
              adv.id,
              getLiveSessionId(adv.id),
              d.coinsAmount > 0 ? 'sold' : 'transferred',
              d.fromCreatureId,
              `Inventário: ${String(fromCreature.name)}`,
              d.toCreatureId,
              `Inventário: ${String(toCreature.name)}`,
              user.id,
              d.notes ?? 'Troca realizada em diálogo',
              currentTick
            );

          summaryParts.push(`Item "${String(item.name)}"`);

          if (d.createMemoryForGiver) {
            db.sqlite
              .prepare(
                `INSERT INTO memories (
                  id, adventure_id, creature_id, source_type, source_id, title,
                  original_content, original_image_url, degraded_summary,
                  decay_half_life_ticks, created_at_tick, last_refreshed_tick
                ) VALUES (?, ?, ?, 'item_lost', ?, ?, ?, ?, ?, 259200, ?, ?)`
              )
              .run(
                crypto.randomUUID(),
                adv.id,
                d.fromCreatureId,
                d.itemId,
                `Antiga Posse: ${String(item.name)}`,
                String(
                  item.description ||
                    `Item "${String(item.name)}" entregue a ${String(toCreature.name)}.`
                ),
                item.image_url ? String(item.image_url) : null,
                `Você lembra de já ter possuído "${String(item.name)}" antes de passá-lo adiante.`,
                currentTick,
                currentTick
              );
          }
        }

        if (d.coinsAmount > 0) {
          const coinField = db.sqlite
            .prepare(
              "SELECT id FROM adventure_sheet_fields WHERE adventure_id = ? AND field_key = 'moedas'"
            )
            .get(adv.id) as { id: string } | undefined;

          if (coinField) {
            const getCoins = (cid: string) => {
              const r = db.sqlite
                .prepare('SELECT value_json FROM creature_field_values WHERE creature_id = ? AND field_id = ?')
                .get(cid, coinField.id) as { value_json: string } | undefined;
              const parsedVal = r ? (JSON.parse(r.value_json) as { value?: number }) : { value: 0 };
              return Number(parsedVal.value ?? 0);
            };

            const fromCoins = getCoins(d.fromCreatureId);
            if (!isGm && fromCoins < d.coinsAmount) {
              throw new Error(`${String(fromCreature.name)} não possui ${d.coinsAmount} PO suficientes.`);
            }
            const toCoins = getCoins(d.toCreatureId);

            const upsertCoin = db.sqlite.prepare(`
              INSERT INTO creature_field_values (id, creature_id, field_id, value_json, updated_at)
              VALUES (?, ?, ?, ?, datetime('now'))
              ON CONFLICT(creature_id, field_id) DO UPDATE SET value_json = excluded.value_json, updated_at = datetime('now')
            `);

            upsertCoin.run(
              crypto.randomUUID(),
              d.fromCreatureId,
              coinField.id,
              JSON.stringify({ value: Math.max(0, fromCoins - d.coinsAmount) })
            );
            upsertCoin.run(
              crypto.randomUUID(),
              d.toCreatureId,
              coinField.id,
              JSON.stringify({ value: toCoins + d.coinsAmount })
            );

            recalculateCreatureFormulas(db, d.fromCreatureId);
            recalculateCreatureFormulas(db, d.toCreatureId);
          }
          summaryParts.push(`${d.coinsAmount} PO`);
        }

        const tradeText = `${String(fromCreature.name)} entregou ${summaryParts.join(' + ')} para ${String(toCreature.name)}${d.notes ? ` (${d.notes})` : ''}.`;

        db.sqlite
          .prepare(
            `INSERT INTO interaction_messages (
              id, interaction_id, sender_user_id, impersonated_creature_id,
              message_type, content, trade_payload, in_game_tick
            ) VALUES (?, ?, ?, ?, 'trade', ?, ?, ?)`
          )
          .run(
            crypto.randomUUID(),
            interactionId,
            user.id,
            d.fromCreatureId,
            tradeText,
            JSON.stringify(d),
            currentTick
          );
      });
    } catch (err) {
      return reply
        .code(400)
        .send({ error: err instanceof Error ? err.message : 'Erro na troca.' });
    }

    emitAdventureSync(adv.id);
    return { ok: true };
  });

  // Save Dialogue Excerpt into Participant's Memories
  app.post('/api/interactions/:interactionId/save-memory', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const interactionId = String((req.params as { interactionId: string }).interactionId);
    const inter = db.sqlite
      .prepare('SELECT * FROM interactions WHERE id = ?')
      .get(interactionId) as Record<string, unknown> | undefined;
    if (!inter) return reply.code(404).send({ error: 'Interação não encontrada.' });

    const adv = getAdventureRow(String(inter.adventure_id));
    if (!adv || !isCampaignGm(db, adv.campaign_id, user.id)) {
      return reply.code(403).send({ error: 'Apenas o Mestre registra trechos de diálogo em Lembranças.' });
    }

    const schema = z.object({
      targetCreatureIds: z.array(z.string().uuid()).min(1),
      title: z.string().trim().min(1).max(120),
      excerpt: z.string().trim().min(1).max(4000),
      decayHalfLifeHours: z.number().min(0).default(96),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Dados inválidos.' });

    const d = parsed.data;
    const currentTick = Number(adv.current_tick ?? 0);
    const halfLifeTicks =
      d.decayHalfLifeHours > 0 ? Math.round(d.decayHalfLifeHours * 3600) : null;

    db.runTransaction(() => {
      for (const cid of d.targetCreatureIds) {
        db.sqlite
          .prepare(
            `INSERT INTO memories (
              id, adventure_id, creature_id, source_type, source_id, title,
              original_content, degraded_summary, decay_half_life_ticks,
              created_at_tick, last_refreshed_tick
            ) VALUES (?, ?, ?, 'interaction', ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            crypto.randomUUID(),
            adv.id,
            cid,
            interactionId,
            d.title,
            d.excerpt,
            `Você recorda uma conversa sobre "${d.title}", mas as palavras exatas já escapam da memória.`,
            halfLifeTicks,
            currentTick,
            currentTick
          );
      }

      db.sqlite
        .prepare(
          `INSERT INTO interaction_messages (
            id, interaction_id, sender_user_id, message_type, content, in_game_tick
          ) VALUES (?, ?, ?, 'memory_saved', ?, ?)`
        )
        .run(
          crypto.randomUUID(),
          interactionId,
          user.id,
          `Trecho registrado nas Lembranças: "${d.title}"`,
          currentTick
        );
    });

    emitAdventureSync(adv.id);
    return { ok: true };
  });

  // ==========================================================================
  // 4. Custom Actions, Improvised Roll Requests & Hybrid Dice Execution
  // ==========================================================================

  app.post('/api/adventures/:adventureId/actions', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const adventureId = String((req.params as { adventureId: string }).adventureId);
    const adv = getAdventureRow(adventureId);
    if (!adv) return reply.code(404).send({ error: 'Aventura não encontrada.' });

    const myRole = getCampaignMemberRole(db, adv.campaign_id, user.id);
    if (!myRole) return reply.code(403).send({ error: 'Sem acesso.' });

    const schema = z.object({
      creatureId: z.string().uuid().nullable().optional(),
      name: z.string().trim().min(1).max(90),
      actionCategory: z
        .enum(['combat', 'movement', 'investigation', 'interaction', 'perception', 'general'])
        .default('general'),
      promptDescription: z.string().trim().max(300).default(''),
      diceFormula: z.string().trim().min(1).max(80).default('1d20'),
      randomTable: z
        .array(
          z.object({
            min: z.number().int(),
            max: z.number().int(),
            result: z.string().trim().min(1).max(200),
          })
        )
        .default([]),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Dados da ação inválidos.' });

    const d = parsed.data;
    const id = crypto.randomUUID();

    db.sqlite
      .prepare(
        `INSERT INTO custom_actions (
          id, adventure_id, creature_id, name, action_category,
          prompt_description, dice_formula, random_table, created_by
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        adventureId,
        d.creatureId ?? null,
        d.name,
        d.actionCategory,
        d.promptDescription,
        d.diceFormula,
        JSON.stringify(d.randomTable),
        user.id
      );

    emitAdventureSync(adventureId);
    return { id };
  });

  // GM Improvised Roll Request ("Pedido de Rolagem ao Vivo")
  app.post('/api/adventures/:adventureId/roll-requests', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const adventureId = String((req.params as { adventureId: string }).adventureId);
    const adv = getAdventureRow(adventureId);
    if (!adv || !isCampaignGm(db, adv.campaign_id, user.id)) {
      return reply.code(403).send({ error: 'Apenas o Mestre envia pedidos de rolagem.' });
    }

    const schema = z.object({
      targetUserId: z.string().uuid(),
      targetCreatureId: z.string().uuid().nullable().optional(),
      actionCategory: z
        .enum(['combat', 'movement', 'investigation', 'interaction', 'perception', 'general'])
        .default('general'),
      promptText: z.string().trim().min(1).max(200),
      diceFormula: z.string().trim().min(1).max(80).default('1d20'),
      randomTable: z
        .array(
          z.object({
            min: z.number().int(),
            max: z.number().int(),
            result: z.string().trim().min(1).max(200),
          })
        )
        .default([]),
      saveAsRecurringAction: z.boolean().default(false),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Pedido de rolagem inválido.' });

    const d = parsed.data;
    const id = crypto.randomUUID();
    let savedActionId: string | null = null;

    db.runTransaction(() => {
      if (d.saveAsRecurringAction) {
        savedActionId = crypto.randomUUID();
        db.sqlite
          .prepare(
            `INSERT INTO custom_actions (
              id, adventure_id, creature_id, name, action_category,
              prompt_description, dice_formula, random_table, created_by
            ) VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            savedActionId,
            adventureId,
            d.promptText,
            d.actionCategory,
            d.promptText,
            d.diceFormula,
            JSON.stringify(d.randomTable),
            user.id
          );
      }

      db.sqlite
        .prepare(
          `INSERT INTO roll_requests (
            id, adventure_id, session_id, target_user_id, target_creature_id, action_id,
            action_category, prompt_text, dice_formula, random_table, status
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')`
        )
        .run(
          id,
          adventureId,
          getLiveSessionId(adventureId),
          d.targetUserId,
          d.targetCreatureId ?? null,
          savedActionId,
          d.actionCategory,
          d.promptText,
          d.diceFormula,
          JSON.stringify(d.randomTable)
        );
    });

    emitAdventureSync(adventureId);
    return { id };
  });

  // Resolve Hybrid Roll (Physical or Digital) for a Roll Request or Direct Action
  app.post('/api/adventures/:adventureId/rolls/execute', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const adventureId = String((req.params as { adventureId: string }).adventureId);
    const adv = getAdventureRow(adventureId);
    if (!adv) return reply.code(404).send({ error: 'Aventura não encontrada.' });

    const myRole = getCampaignMemberRole(db, adv.campaign_id, user.id);
    if (!myRole) return reply.code(403).send({ error: 'Sem acesso.' });
    const isGm = isCampaignGm(db, adv.campaign_id, user.id);

    const schema = z.object({
      rollRequestId: z.string().uuid().nullable().optional(),
      creatureId: z.string().uuid().nullable().optional(),
      title: z.string().trim().min(1).max(160).default('Rolagem de Dados'),
      actionCategory: z
        .enum(['combat', 'movement', 'investigation', 'interaction', 'perception', 'general'])
        .default('general'),
      diceFormula: z.string().trim().min(1).max(80).default('1d20'),
      rollSource: z.enum(['physical', 'digital']),
      physicalRolls: z.array(z.number().int()).optional(),
      randomTable: z
        .array(
          z.object({
            min: z.number().int(),
            max: z.number().int(),
            result: z.string(),
          })
        )
        .optional(),
      visibilityScope: z.enum(['public', 'gm_only']).default('public'),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Parâmetros de rolagem inválidos.' });

    const d = parsed.data;
    let effectiveCreatureId = d.creatureId ?? null;
    let effectiveTitle = d.title;
    let effectiveCategory = d.actionCategory;
    let effectiveFormula = d.diceFormula;
    let effectiveTable: RandomTableEntry[] = d.randomTable ?? [];

    if (d.rollRequestId) {
      const rr = db.sqlite
        .prepare("SELECT * FROM roll_requests WHERE id = ? AND adventure_id = ? AND status = 'pending'")
        .get(d.rollRequestId, adventureId) as Record<string, unknown> | undefined;
      if (!rr) return reply.code(404).send({ error: 'Pedido de rolagem já foi resolvido.' });
      if (!isGm && String(rr.target_user_id) !== user.id) {
        return reply.code(403).send({ error: 'Este pedido foi enviado para outro jogador.' });
      }
      effectiveCreatureId = rr.target_creature_id
        ? String(rr.target_creature_id)
        : effectiveCreatureId;
      effectiveTitle = String(rr.prompt_text);
      effectiveCategory = rr.action_category as ActionCategory;
      effectiveFormula = String(rr.dice_formula);
      effectiveTable = JSON.parse(String(rr.random_table ?? '[]')) as RandomTableEntry[];
    } else if (!isGm && effectiveCreatureId) {
      // Spontaneous action by player: verify creature is not action-locked by a Turn Lock!
      const activeLock = db.sqlite
        .prepare(
          "SELECT title, total_turns, completed_turns FROM turn_locks WHERE creature_id = ? AND status = 'active' AND locks_actions = 1 LIMIT 1"
        )
        .get(effectiveCreatureId) as
        | { title: string; total_turns: number; completed_turns: number }
        | undefined;
      if (activeLock) {
        return reply.code(409).send({
          error: `Personagem ocupado em ação prolongada ("${activeLock.title}" — ${activeLock.completed_turns}/${activeLock.total_turns} turnos).`,
        });
      }
    }

    const { statContext, effectModifiers } = buildCreatureRollContext(
      db,
      adventureId,
      effectiveCreatureId,
      effectiveCategory
    );

    let resolved;
    try {
      resolved = resolveTableFormulaRoll({
        diceFormula: effectiveFormula,
        rollSource: d.rollSource,
        physicalRolls: d.physicalRolls,
        statContext,
        effectModifiers,
        actionCategory: effectiveCategory,
        randomTable: effectiveTable,
      });
    } catch (err) {
      return reply
        .code(400)
        .send({ error: err instanceof Error ? err.message : 'Fórmula ou dado inválido.' });
    }

    const logId = crypto.randomUUID();
    const scope: VisibilityScope = isGm ? d.visibilityScope : 'public';

    db.runTransaction(() => {
      if (d.rollRequestId) {
        db.sqlite
          .prepare("UPDATE roll_requests SET status = 'completed' WHERE id = ?")
          .run(d.rollRequestId);
      }

      db.sqlite
        .prepare(
          `INSERT INTO session_logs (
            id, adventure_id, session_id, channel, author_user_id, creature_id,
            content, payload, in_game_tick, visibility_scope
          ) VALUES (?, ?, ?, 'dice_log', ?, ?, ?, ?, ?, ?)`
        )
        .run(
          logId,
          adventureId,
          getLiveSessionId(adventureId),
          user.id,
          effectiveCreatureId,
          effectiveTitle,
          JSON.stringify(resolved),
          Number(adv.current_tick ?? 0),
          scope
        );
    });

    emitAdventureSync(adventureId);
    return { id: logId, result: resolved };
  });

  app.delete('/api/logs/:logId', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const logId = String((req.params as { logId: string }).logId);
    const row = db.sqlite
      .prepare('SELECT adventure_id, author_user_id FROM session_logs WHERE id = ?')
      .get(logId) as { adventure_id: string; author_user_id: string } | undefined;
    if (!row) return reply.code(404).send({ error: 'Registro não encontrado.' });

    const adv = getAdventureRow(row.adventure_id);
    if (!adv) return reply.code(404).send({ error: 'Aventura não encontrada.' });
    const isGm = isCampaignGm(db, adv.campaign_id, user.id);
    if (!isGm && row.author_user_id !== user.id) {
      return reply.code(403).send({ error: 'Sem permissão para excluir este momento.' });
    }

    db.sqlite.prepare('DELETE FROM session_logs WHERE id = ?').run(logId);
    emitAdventureSync(adv.id);
    return { ok: true };
  });

  app.delete('/api/interactions/:interactionId', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const interactionId = String((req.params as { interactionId: string }).interactionId);
    const inter = db.sqlite
      .prepare('SELECT adventure_id FROM interactions WHERE id = ?')
      .get(interactionId) as { adventure_id: string } | undefined;
    if (!inter) return reply.code(404).send({ error: 'Interação não encontrada.' });

    const adv = getAdventureRow(inter.adventure_id);
    if (!adv || !isCampaignGm(db, adv.campaign_id, user.id)) {
      return reply.code(403).send({ error: 'Apenas o Mestre exclui interações.' });
    }

    db.runTransaction(() => {
      db.sqlite
        .prepare("DELETE FROM entity_visibility_grants WHERE entity_type = 'interaction' AND entity_id = ?")
        .run(interactionId);
      db.sqlite.prepare('DELETE FROM interactions WHERE id = ?').run(interactionId);
    });

    emitAdventureSync(adv.id);
    return { ok: true };
  });

  app.delete('/api/actions/:actionId', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const actionId = String((req.params as { actionId: string }).actionId);
    const act = db.sqlite
      .prepare('SELECT adventure_id, created_by FROM custom_actions WHERE id = ?')
      .get(actionId) as { adventure_id: string; created_by: string } | undefined;
    if (!act) return reply.code(404).send({ error: 'Ação não encontrada.' });

    const adv = getAdventureRow(act.adventure_id);
    if (!adv) return reply.code(404).send({ error: 'Aventura não encontrada.' });
    const isGm = isCampaignGm(db, adv.campaign_id, user.id);
    if (!isGm && act.created_by !== user.id) {
      return reply.code(403).send({ error: 'Sem permissão para excluir esta ação.' });
    }

    db.sqlite.prepare('DELETE FROM custom_actions WHERE id = ?').run(actionId);
    emitAdventureSync(adv.id);
    return { ok: true };
  });

  // Unused helper reference check
  void syncEntityGrants;
}
