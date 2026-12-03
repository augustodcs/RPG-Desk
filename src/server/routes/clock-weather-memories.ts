import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { Server as SocketIOServer } from 'socket.io';
import { z } from 'zod';
import {
  CLOCK_SCALE_SECONDS,
  computeMemoryFidelity,
  renderPlayerMemoryProjection,
} from '../../shared/engine/memory.js';
import type {
  ActionModifiersMap,
  ActiveEffectRecord,
  BundledEffectRule,
  ClockAdvancePreviewPayload,
  CustomActionRecord,
  CustomCategoryRecord,
  EnvironmentStateRecord,
  InteractionMessageRecord,
  InteractionRecord,
  MemoryViewRecord,
  ModifierPresetRecord,
  MuralPostRecord,
  RollRequestRecord,
  SessionLogRecord,
  SessionRecord,
  Stage2SupplementPayload,
  StatModifierRule,
  TurnLockViewRecord,
  TurnSummaryRecord,
} from '../../shared/etapa2-types.js';
import type { ClockScale, VisibilityScope } from '../../shared/types.js';
import {
  canViewEntity,
  getCampaignMemberRole,
  isCampaignGm,
  requireAuth,
} from '../auth.js';
import type { RpgDeskDatabase } from '../db.js';
import { syncEntityGrants } from './adventures.js';

export function registerClockWeatherMemoriesRoutes(
  app: FastifyInstance,
  db: RpgDeskDatabase,
  io: SocketIOServer
) {
  function emitAdventureSync(adventureId: string) {
    io.to(`adventure:${adventureId}`).emit('adventure:sync', { adventureId });
  }

  function getAdventureRow(adventureId: string) {
    return db.sqlite
      .prepare('SELECT * FROM adventures WHERE id = ?')
      .get(adventureId) as
      | {
          id: string;
          campaign_id: string;
          name: string;
          current_tick: number;
          clock_scale: ClockScale;
          is_custom_clock_step?: number;
          seconds_per_step: number;
        }
      | undefined;
  }

  function resolveAdventureClockScale(adv: {
    clock_scale: ClockScale;
    is_custom_clock_step?: number;
  }): ClockScale {
    return Number(adv.is_custom_clock_step ?? 0) ? 'custom' : adv.clock_scale;
  }

  function getLiveSessionId(adventureId: string): string | null {
    const row = db.sqlite
      .prepare("SELECT id FROM sessions WHERE adventure_id = ? AND status = 'live' ORDER BY session_number DESC LIMIT 1")
      .get(adventureId) as { id: string } | undefined;
    return row?.id ?? null;
  }

  function formatExposureDurationLabel(seconds: number): string {
    if (seconds >= 86400 && seconds % 86400 === 0) {
      return `${seconds / 86400}d`;
    }
    if (seconds >= 3600) {
      const hrs = +(seconds / 3600).toFixed(1);
      return `${hrs}h`;
    }
    if (seconds >= 60) {
      return `${Math.round(seconds / 60)} min`;
    }
    return `${seconds}s`;
  }

  function resolveExposedCreaturesForEnvironment(
    adventureId: string,
    envRow: Record<string, unknown>
  ): Array<{ id: string; name: string }> {
    const envId = String(envRow.id);
    const mapId = envRow.map_id ? String(envRow.map_id) : null;
    if (mapId) {
      const tokenCreatures = db.sqlite
        .prepare(
          `SELECT DISTINCT c.id, c.name
           FROM map_tokens mt
           JOIN creatures c ON c.id = mt.creature_id
           WHERE mt.map_id = ? AND c.adventure_id = ? AND c.is_archived = 0 AND c.kind != 'monster_template'`
        )
        .all(mapId, adventureId) as Array<{ id: string; name: string }>;
      if (tokenCreatures.length > 0) return tokenCreatures;
    }

    if (Boolean(envRow.is_mandatory)) {
      return db.sqlite
        .prepare(
          "SELECT id, name FROM creatures WHERE adventure_id = ? AND is_archived = 0 AND kind != 'monster_template'"
        )
        .all(adventureId) as Array<{ id: string; name: string }>;
    }

    return db.sqlite
      .prepare(
        `SELECT DISTINCT c.id, c.name
         FROM active_effects ae
         JOIN creatures c ON c.id = ae.target_id
         WHERE ae.adventure_id = ? AND ae.source_environment_id = ?
           AND ae.target_type = 'creature' AND ae.status = 'active'
           AND c.is_archived = 0`
      )
      .all(adventureId, envId) as Array<{ id: string; name: string }>;
  }

  function computePendingExposureTriggers(adventureId: string, toTick: number) {
    const activeEnvs = db.sqlite
      .prepare('SELECT * FROM environment_states WHERE adventure_id = ? AND is_active = 1')
      .all(adventureId) as Array<Record<string, unknown>>;

    const checkExistingStmt = db.sqlite.prepare(
      `SELECT id FROM active_effects
       WHERE adventure_id = ? AND target_type = 'creature' AND target_id = ?
         AND source_environment_id = ? AND source_rule_id = ?
         AND status IN ('active', 'removed_manually')
       LIMIT 1`
    );

    const pending: Array<{
      envRow: Record<string, unknown>;
      rule: BundledEffectRule;
      targets: Array<{ id: string; name: string }>;
    }> = [];

    for (const env of activeEnvs) {
      const bundled = JSON.parse(
        String(env.bundled_effects_json ?? '[]')
      ) as BundledEffectRule[];
      if (!Array.isArray(bundled) || bundled.length === 0) continue;

      const activatedAt = Number(env.activated_at_tick ?? 0);
      const elapsedSeconds = toTick - activatedAt;
      if (elapsedSeconds <= 0) continue;

      const exposed = resolveExposedCreaturesForEnvironment(adventureId, env);
      if (exposed.length === 0) continue;

      for (const rule of bundled) {
        const threshold = Number(rule.triggerAfterSeconds ?? 0);
        if (threshold <= 0 || elapsedSeconds < threshold) continue;

        const missingTargets = exposed.filter(
          (c) => !checkExistingStmt.get(adventureId, c.id, String(env.id), rule.id)
        );
        if (missingTargets.length > 0) {
          pending.push({ envRow: env, rule, targets: missingTargets });
        }
      }
    }

    return pending;
  }

  // ==========================================================================
  // 1. Consolidated Stage 2 Workspace Query (Sanitized per Viewer Role!)
  // ==========================================================================
  app.get('/api/adventures/:adventureId/stage2', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const adventureId = String((req.params as { adventureId: string }).adventureId);
    const adv = getAdventureRow(adventureId);
    if (!adv) return reply.code(404).send({ error: 'Aventura não encontrada.' });

    const myRole = getCampaignMemberRole(db, adv.campaign_id, user.id);
    if (!myRole) return reply.code(403).send({ error: 'Sem acesso a esta aventura.' });

    const isGm = isCampaignGm(db, adv.campaign_id, user.id);
    const currentTick = Number(adv.current_tick ?? 0);

    // Grants lookup
    const grantRows = db.sqlite
      .prepare('SELECT entity_type, entity_id, user_id FROM entity_visibility_grants WHERE adventure_id = ?')
      .all(adventureId) as Array<{ entity_type: string; entity_id: string; user_id: string }>;
    const grantsMap = new Map<string, string[]>();
    for (const g of grantRows) {
      const k = `${g.entity_type}:${g.entity_id}`;
      const arr = grantsMap.get(k) ?? [];
      arr.push(g.user_id);
      grantsMap.set(k, arr);
    }

    // Sessions
    const sessionRows = db.sqlite
      .prepare('SELECT * FROM sessions WHERE adventure_id = ? ORDER BY session_number DESC')
      .all(adventureId) as Array<Record<string, unknown>>;

    const sessions: SessionRecord[] = sessionRows.map((s) => ({
      id: String(s.id),
      adventureId,
      sessionNumber: Number(s.session_number),
      title: String(s.title),
      status: s.status as SessionRecord['status'],
      inGameStartTick: Number(s.in_game_start_tick ?? 0),
      inGameEndTick: s.in_game_end_tick !== null ? Number(s.in_game_end_tick) : null,
      chronicleSummary: String(s.chronicle_summary ?? ''),
      startedAt: s.started_at ? String(s.started_at) : null,
      endedAt: s.ended_at ? String(s.ended_at) : null,
      createdAt: String(s.created_at),
    }));

    const activeSession = sessions.find((s) => s.status === 'live') ?? null;

    // Session Logs (`narrative`, `dice_log`, `system`)
    const logRows = db.sqlite
      .prepare(
        `SELECT l.*, p.display_name AS author_name, c.name AS creature_name
         FROM session_logs l
         JOIN profiles p ON p.id = l.author_user_id
         LEFT JOIN creatures c ON c.id = l.creature_id
         WHERE l.adventure_id = ?
         ORDER BY l.created_at DESC, l.rowid DESC
         LIMIT 120`
      )
      .all(adventureId) as Array<Record<string, unknown>>;

    const visibleLogs: SessionLogRecord[] = logRows
      .filter((l) =>
        canViewEntity(
          db,
          adv.campaign_id,
          'session_log',
          String(l.id),
          l.visibility_scope as VisibilityScope,
          user.id
        )
      )
      .map((l) => ({
        id: String(l.id),
        adventureId,
        sessionId: l.session_id ? String(l.session_id) : null,
        channel: l.channel as SessionLogRecord['channel'],
        authorUserId: String(l.author_user_id),
        authorDisplayName: String(l.author_name),
        creatureId: l.creature_id ? String(l.creature_id) : null,
        creatureName: l.creature_name ? String(l.creature_name) : null,
        content: String(l.content),
        payload: l.payload ? (JSON.parse(String(l.payload)) as Record<string, unknown>) : null,
        inGameTick: Number(l.in_game_tick ?? 0),
        visibilityScope: l.visibility_scope as VisibilityScope,
        createdAt: String(l.created_at),
      }));

    // Mural Posts
    const muralRows = db.sqlite
      .prepare(
        `SELECT m.*, p.display_name AS author_name
         FROM mural_posts m
         JOIN profiles p ON p.id = m.author_user_id
         WHERE m.adventure_id = ?
         ORDER BY m.is_pinned DESC, m.created_at DESC, m.rowid DESC`
      )
      .all(adventureId) as Array<Record<string, unknown>>;

    const muralPosts: MuralPostRecord[] = muralRows
      .filter((m) =>
        canViewEntity(
          db,
          adv.campaign_id,
          'mural_post',
          String(m.id),
          m.visibility_scope as VisibilityScope,
          user.id
        )
      )
      .map((m) => ({
        id: String(m.id),
        adventureId,
        postType: m.post_type as MuralPostRecord['postType'],
        title: String(m.title),
        content: String(m.content ?? ''),
        imageUrl: m.image_url ? String(m.image_url) : null,
        linkedItemId: m.linked_item_id ? String(m.linked_item_id) : null,
        isPinned: Boolean(m.is_pinned),
        visibilityScope: m.visibility_scope as VisibilityScope,
        grantedUserIds: isGm ? (grantsMap.get(`mural_post:${String(m.id)}`) ?? []) : [],
        authorUserId: String(m.author_user_id),
        authorDisplayName: String(m.author_name),
        createdAt: String(m.created_at),
      }));

    // Custom Categories (Global + Adventure-scoped)
    const categoryRows = db.sqlite
      .prepare(
        'SELECT * FROM custom_categories WHERE adventure_id IS NULL OR adventure_id = ? ORDER BY adventure_id IS NULL DESC, name ASC'
      )
      .all(adventureId) as Array<Record<string, unknown>>;

    const customCategories: CustomCategoryRecord[] = categoryRows.map((cat) => ({
      id: String(cat.id),
      adventureId: cat.adventure_id ? String(cat.adventure_id) : null,
      domain: cat.domain as CustomCategoryRecord['domain'],
      name: String(cat.name),
      color: String(cat.color ?? '#d97706'),
      description: String(cat.description ?? ''),
    }));

    // Modifier Presets (System + Adventure custom)
    const presetRows = db.sqlite
      .prepare(
        'SELECT * FROM modifier_presets WHERE adventure_id IS NULL OR adventure_id = ? ORDER BY is_system_preset DESC, name ASC'
      )
      .all(adventureId) as Array<Record<string, unknown>>;

    const modifierPresets: ModifierPresetRecord[] = presetRows.map((p) => ({
      id: String(p.id),
      adventureId: p.adventure_id ? String(p.adventure_id) : null,
      name: String(p.name),
      category: p.category as ModifierPresetRecord['category'],
      customCategoryLabel: p.custom_category_label ? String(p.custom_category_label) : null,
      description: String(p.description ?? ''),
      defaultStatModifiers: JSON.parse(String(p.default_stat_modifiers ?? '[]')) as StatModifierRule[],
      defaultActionModifiers: JSON.parse(String(p.default_action_modifiers ?? '{}')) as ActionModifiersMap,
      bundledEffects: JSON.parse(String(p.bundled_effects_json ?? '[]')) as BundledEffectRule[],
      isSystemPreset: Boolean(p.is_system_preset),
    }));

    // Environment States
    const envRows = db.sqlite
      .prepare('SELECT * FROM environment_states WHERE adventure_id = ? ORDER BY is_active DESC, created_at DESC')
      .all(adventureId) as Array<Record<string, unknown>>;

    const environmentStates: EnvironmentStateRecord[] = envRows
      .filter((e) => isGm || e.visibility_scope === 'public')
      .map((e) => ({
        id: String(e.id),
        adventureId,
        mapId: e.map_id ? String(e.map_id) : null,
        presetId: e.preset_id ? String(e.preset_id) : null,
        name: String(e.name),
        category: e.category as EnvironmentStateRecord['category'],
        customCategoryLabel: e.custom_category_label ? String(e.custom_category_label) : null,
        description: String(e.description ?? ''),
        defaultStatModifiers: JSON.parse(String(e.default_stat_modifiers ?? '[]')) as StatModifierRule[],
        defaultActionModifiers: JSON.parse(String(e.default_action_modifiers ?? '{}')) as ActionModifiersMap,
        bundledEffects: JSON.parse(String(e.bundled_effects_json ?? '[]')) as BundledEffectRule[],
        activatedAtTick: Number(e.activated_at_tick ?? 0),
        isMandatory: Boolean(e.is_mandatory),
        isActive: Boolean(e.is_active),
        visibilityScope: e.visibility_scope as VisibilityScope,
        createdAt: String(e.created_at),
      }));

    // Active Effects
    const effRows = db.sqlite
      .prepare(
        `SELECT e.*,
                COALESCE(c.name, it.name) AS resolved_target_name
         FROM active_effects e
         LEFT JOIN creatures c ON e.target_type = 'creature' AND c.id = e.target_id
         LEFT JOIN items it ON e.target_type = 'item' AND it.id = e.target_id
         WHERE e.adventure_id = ? AND e.status = 'active'
         ORDER BY e.created_at DESC`
      )
      .all(adventureId) as Array<Record<string, unknown>>;

    const activeEffects: ActiveEffectRecord[] = effRows
      .filter((e) => isGm || e.visibility_scope === 'public')
      .map((e) => {
        const exp = e.expires_at_tick !== null ? Number(e.expires_at_tick) : null;
        return {
          id: String(e.id),
          adventureId,
          name: String(e.name),
          description: String(e.description ?? ''),
          category: e.category as ActiveEffectRecord['category'],
          customCategoryLabel: e.custom_category_label ? String(e.custom_category_label) : null,
          targetType: e.target_type as ActiveEffectRecord['targetType'],
          targetId: String(e.target_id),
          targetName: e.resolved_target_name ? String(e.resolved_target_name) : null,
          sourceEnvironmentId: e.source_environment_id ? String(e.source_environment_id) : null,
          sourceRuleId: e.source_rule_id ? String(e.source_rule_id) : null,
          presetId: e.preset_id ? String(e.preset_id) : null,
          statModifiers: JSON.parse(String(e.stat_modifiers ?? '[]')) as StatModifierRule[],
          actionModifiers: JSON.parse(String(e.action_modifiers ?? '{}')) as ActionModifiersMap,
          durationType: e.duration_type as 'finite' | 'unlimited',
          durationTicks: e.duration_ticks !== null ? Number(e.duration_ticks) : null,
          startedAtTick: Number(e.started_at_tick ?? 0),
          expiresAtTick: exp,
          remainingSeconds: exp !== null ? Math.max(0, exp - currentTick) : null,
          status: e.status as ActiveEffectRecord['status'],
          endedReason: e.ended_reason ? String(e.ended_reason) : null,
          visibilityScope: e.visibility_scope as VisibilityScope,
          createdAt: String(e.created_at),
        };
      });

    // Turn Locks (STRICT SERVER-SIDE SECRECY: omit gmNotes & pendingOutcomeText for players!)
    const lockRows = db.sqlite
      .prepare(
        `SELECT tl.*, c.name AS creature_name
         FROM turn_locks tl
         JOIN creatures c ON c.id = tl.creature_id
         WHERE tl.adventure_id = ? AND tl.status != 'cancelled'
         ORDER BY CASE tl.status WHEN 'active' THEN 0 WHEN 'ready_to_reveal' THEN 1 ELSE 2 END, tl.created_at DESC`
      )
      .all(adventureId) as Array<Record<string, unknown>>;

    const turnLocks: TurnLockViewRecord[] = lockRows.map((tl) => {
      const revealed = Boolean(tl.outcome_revealed);
      const base: TurnLockViewRecord = {
        id: String(tl.id),
        adventureId,
        creatureId: String(tl.creature_id),
        creatureName: String(tl.creature_name),
        title: String(tl.title),
        playerVisibleStatus: String(tl.player_visible_status),
        totalTurns: Number(tl.total_turns),
        completedTurns: Number(tl.completed_turns),
        boundClockScale: tl.bound_clock_scale ? (String(tl.bound_clock_scale) as ClockScale) : null,
        locksMapMovement: Boolean(tl.locks_map_movement),
        locksActions: Boolean(tl.locks_actions),
        status: tl.status as TurnLockViewRecord['status'],
        outcomeRevealed: revealed,
        revealedOutcomeText:
          revealed && tl.pending_outcome_text ? String(tl.pending_outcome_text) : null,
        createdAt: String(tl.created_at),
      };

      if (isGm) {
        base.gmNotes = tl.gm_notes ? String(tl.gm_notes) : null;
        base.pendingOutcomeText = tl.pending_outcome_text
          ? String(tl.pending_outcome_text)
          : null;
      }
      return base;
    });

    // Turn Summaries (GM history & audit)
    const sumRows = isGm
      ? (db.sqlite
          .prepare(
            `SELECT ts.*, p.display_name AS confirmed_name
             FROM turn_summaries ts
             JOIN profiles p ON p.id = ts.confirmed_by
             WHERE ts.adventure_id = ?
             ORDER BY ts.created_at DESC, ts.rowid DESC
             LIMIT 25`
          )
          .all(adventureId) as Array<Record<string, unknown>>)
      : [];

    const turnSummaries: TurnSummaryRecord[] = sumRows.map((ts) => ({
      id: String(ts.id),
      adventureId,
      sessionId: ts.session_id ? String(ts.session_id) : null,
      stepsAdvanced: Number(ts.steps_advanced),
      fromTick: Number(ts.from_tick),
      toTick: Number(ts.to_tick),
      clockScale: ts.clock_scale as ClockScale,
      summaryPayload: JSON.parse(String(ts.summary_payload ?? '{}')) as Record<string, unknown>,
      gmNarrativeNote: ts.gm_narrative_note ? String(ts.gm_narrative_note) : null,
      confirmedByDisplayName: String(ts.confirmed_name),
      createdAt: String(ts.created_at),
    }));

    // Memories (STRICT SERVER-SIDE MASKING + GM DUAL VISION!)
    const memRows = db.sqlite
      .prepare(
        `SELECT m.*, c.name AS creature_name, c.owner_user_id, c.controller_user_id
         FROM memories m
         JOIN creatures c ON c.id = m.creature_id
         WHERE m.adventure_id = ?
         ORDER BY m.created_at DESC, m.rowid DESC`
      )
      .all(adventureId) as Array<Record<string, unknown>>;

    const memories: MemoryViewRecord[] = memRows
      .filter(
        (m) =>
          isGm ||
          String(m.owner_user_id ?? '') === user.id ||
          String(m.controller_user_id ?? '') === user.id
      )
      .map((m) => {
        const projection = renderPlayerMemoryProjection(
          {
            id: String(m.id),
            originalContent: String(m.original_content),
            originalImageUrl: m.original_image_url ? String(m.original_image_url) : null,
            degradedSummary: m.degraded_summary ? String(m.degraded_summary) : null,
            decayHalfLifeTicks:
              m.decay_half_life_ticks !== null ? Number(m.decay_half_life_ticks) : null,
            lastRefreshedTick: Number(m.last_refreshed_tick ?? 0),
            manualFidelityOverride:
              m.manual_fidelity_override !== null
                ? Number(m.manual_fidelity_override)
                : null,
          },
          currentTick
        );

        const rec: MemoryViewRecord = {
          id: String(m.id),
          adventureId,
          creatureId: String(m.creature_id),
          creatureName: String(m.creature_name),
          sourceType: m.source_type as MemoryViewRecord['sourceType'],
          sourceId: m.source_id ? String(m.source_id) : null,
          title: String(m.title),
          fidelityPct: projection.fidelityPct,
          playerRenderedContent: projection.playerRenderedContent,
          playerImageUrl: projection.playerImageUrl,
          imageBlurLevel: projection.imageBlurLevel,
          createdAtTick: Number(m.created_at_tick ?? 0),
          lastRefreshedTick: Number(m.last_refreshed_tick ?? 0),
          decayHalfLifeTicks:
            m.decay_half_life_ticks !== null ? Number(m.decay_half_life_ticks) : null,
          createdAt: String(m.created_at),
        };

        // ONLY attach original unmasked content for the GM!
        if (isGm) {
          rec.originalContent = String(m.original_content);
          rec.originalImageUrl = m.original_image_url ? String(m.original_image_url) : null;
          rec.degradedSummary = m.degraded_summary ? String(m.degraded_summary) : null;
          rec.manualFidelityOverride =
            m.manual_fidelity_override !== null
              ? Number(m.manual_fidelity_override)
              : null;
        }

        return rec;
      });

    // Interactions & Messages
    const intRows = db.sqlite
      .prepare('SELECT * FROM interactions WHERE adventure_id = ? ORDER BY created_at DESC')
      .all(adventureId) as Array<Record<string, unknown>>;

    const interactions: InteractionRecord[] = intRows
      .filter((inter) =>
        canViewEntity(
          db,
          adv.campaign_id,
          'interaction',
          String(inter.id),
          inter.visibility_scope as VisibilityScope,
          user.id
        )
      )
      .map((inter) => {
        const iid = String(inter.id);
        const partRows = db.sqlite
          .prepare(
            `SELECT ip.*, c.name AS creature_name, p.display_name AS user_name
             FROM interaction_participants ip
             LEFT JOIN creatures c ON c.id = ip.creature_id
             LEFT JOIN profiles p ON p.id = ip.user_id
             WHERE ip.interaction_id = ?`
          )
          .all(iid) as Array<Record<string, unknown>>;

        const msgRows = db.sqlite
          .prepare(
            `SELECT im.*, p.display_name AS sender_name,
                    c.name AS imp_name, c.avatar_url AS imp_avatar
             FROM interaction_messages im
             JOIN profiles p ON p.id = im.sender_user_id
             LEFT JOIN creatures c ON c.id = im.impersonated_creature_id
             WHERE im.interaction_id = ?
             ORDER BY im.created_at ASC, im.rowid ASC`
          )
          .all(iid) as Array<Record<string, unknown>>;

        const messages: InteractionMessageRecord[] = msgRows.map((msg) => ({
          id: String(msg.id),
          interactionId: iid,
          senderUserId: String(msg.sender_user_id),
          senderDisplayName: String(msg.sender_name),
          impersonatedCreatureId: msg.impersonated_creature_id
            ? String(msg.impersonated_creature_id)
            : null,
          impersonatedCreatureName: msg.imp_name ? String(msg.imp_name) : null,
          impersonatedAvatarUrl: msg.imp_avatar ? String(msg.imp_avatar) : null,
          messageType: msg.message_type as InteractionMessageRecord['messageType'],
          content: String(msg.content),
          tradePayload: msg.trade_payload
            ? (JSON.parse(String(msg.trade_payload)) as Record<string, unknown>)
            : null,
          inGameTick: Number(msg.in_game_tick ?? 0),
          createdAt: String(msg.created_at),
        }));

        return {
          id: iid,
          adventureId,
          sessionId: inter.session_id ? String(inter.session_id) : null,
          title: String(inter.title),
          status: inter.status as 'active' | 'closed',
          visibilityScope: inter.visibility_scope as VisibilityScope,
          grantedUserIds: isGm ? (grantsMap.get(`interaction:${iid}`) ?? []) : [],
          participants: partRows.map((pr) => ({
            id: String(pr.id),
            creatureId: pr.creature_id ? String(pr.creature_id) : null,
            creatureName: pr.creature_name ? String(pr.creature_name) : null,
            userId: pr.user_id ? String(pr.user_id) : null,
            userDisplayName: pr.user_name ? String(pr.user_name) : null,
          })),
          messages,
          createdAt: String(inter.created_at),
        };
      });

    // Custom Actions & Roll Requests
    const actRows = db.sqlite
      .prepare(
        `SELECT ca.*, c.name AS creature_name
         FROM custom_actions ca
         LEFT JOIN creatures c ON c.id = ca.creature_id
         WHERE ca.adventure_id = ?
         ORDER BY ca.created_at DESC`
      )
      .all(adventureId) as Array<Record<string, unknown>>;

    const customActions: CustomActionRecord[] = actRows.map((a) => ({
      id: String(a.id),
      adventureId,
      creatureId: a.creature_id ? String(a.creature_id) : null,
      creatureName: a.creature_name ? String(a.creature_name) : null,
      name: String(a.name),
      actionCategory: a.action_category as CustomActionRecord['actionCategory'],
      promptDescription: String(a.prompt_description ?? ''),
      diceFormula: String(a.dice_formula),
      randomTable: JSON.parse(String(a.random_table ?? '[]')) as CustomActionRecord['randomTable'],
      createdBy: String(a.created_by),
    }));

    const rrRows = db.sqlite
      .prepare(
        `SELECT rr.*, u.display_name AS target_user_name, c.name AS target_creature_name
         FROM roll_requests rr
         JOIN profiles u ON u.id = rr.target_user_id
         LEFT JOIN creatures c ON c.id = rr.target_creature_id
         WHERE rr.adventure_id = ? AND rr.status = 'pending'
         ORDER BY rr.created_at DESC`
      )
      .all(adventureId) as Array<Record<string, unknown>>;

    const rollRequests: RollRequestRecord[] = rrRows
      .filter((rr) => isGm || String(rr.target_user_id) === user.id)
      .map((rr) => ({
        id: String(rr.id),
        adventureId,
        sessionId: rr.session_id ? String(rr.session_id) : null,
        targetUserId: String(rr.target_user_id),
        targetUserDisplayName: String(rr.target_user_name),
        targetCreatureId: rr.target_creature_id ? String(rr.target_creature_id) : null,
        targetCreatureName: rr.target_creature_name ? String(rr.target_creature_name) : null,
        actionId: rr.action_id ? String(rr.action_id) : null,
        actionCategory: rr.action_category as RollRequestRecord['actionCategory'],
        promptText: String(rr.prompt_text),
        diceFormula: String(rr.dice_formula),
        randomTable: JSON.parse(String(rr.random_table ?? '[]')) as RollRequestRecord['randomTable'],
        status: rr.status as RollRequestRecord['status'],
        createdAt: String(rr.created_at),
      }));

    const payload: Stage2SupplementPayload = {
      activeSession,
      sessions,
      narrativeLogs: visibleLogs.filter((l) => l.channel === 'narrative'),
      diceLogs: visibleLogs.filter((l) => l.channel === 'dice_log'),
      systemLogs: visibleLogs.filter((l) => l.channel === 'system'),
      muralPosts,
      modifierPresets,
      customCategories,
      environmentStates,
      activeEffects,
      turnLocks,
      turnSummaries,
      memories,
      interactions,
      customActions,
      rollRequests,
    };

    return payload;
  });

  // ==========================================================================
  // 2. Canonical Clock Scale + Two-Step Turn Conference (`preview` -> `confirm`)
  // ==========================================================================

  app.patch('/api/adventures/:adventureId/clock-scale', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const adventureId = String((req.params as { adventureId: string }).adventureId);
    const adv = getAdventureRow(adventureId);
    if (!adv) return reply.code(404).send({ error: 'Aventura não encontrada.' });
    if (!isCampaignGm(db, adv.campaign_id, user.id)) {
      return reply.code(403).send({ error: 'Apenas o Mestre altera a escala do relógio.' });
    }

    const schema = z.object({
      clockScale: z.enum([
        'combat_seconds',
        'exploration_minutes',
        'social_hours',
        'travel_days',
        'custom',
      ]),
      secondsPerStep: z.number().int().min(1).max(31536000).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Escala inválida.' });

    const isCustom = parsed.data.clockScale === 'custom';
    const secs =
      parsed.data.secondsPerStep ??
      (isCustom
        ? Math.max(1, Number(adv.seconds_per_step ?? 300))
        : CLOCK_SCALE_SECONDS[parsed.data.clockScale]);

    // Respect Migration 001 CHECK constraint on `adventures.clock_scale` while persisting `is_custom_clock_step`!
    const storedScale = isCustom ? 'exploration_minutes' : parsed.data.clockScale;

    db.sqlite
      .prepare(
        'UPDATE adventures SET clock_scale = ?, is_custom_clock_step = ?, seconds_per_step = ? WHERE id = ?'
      )
      .run(storedScale, isCustom ? 1 : 0, secs, adventureId);

    emitAdventureSync(adventureId);
    return { ok: true, clockScale: parsed.data.clockScale, secondsPerStep: secs };
  });

  // Step 1: Preview Clock Advance (NO database writes!)
  app.post('/api/adventures/:adventureId/clock/preview', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const adventureId = String((req.params as { adventureId: string }).adventureId);
    const adv = getAdventureRow(adventureId);
    if (!adv) return reply.code(404).send({ error: 'Aventura não encontrada.' });
    if (!isCampaignGm(db, adv.campaign_id, user.id)) {
      return reply.code(403).send({ error: 'Apenas o Mestre avança o relógio.' });
    }

    const schema = z.object({
      steps: z.number().int().min(1).max(500).default(1),
      secondsPerStepOverride: z.number().int().min(1).max(31536000).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Número de turnos inválido.' });

    const steps = parsed.data.steps;
    const fromTick = Number(adv.current_tick ?? 0);
    const secondsPerStep =
      parsed.data.secondsPerStepOverride ?? Number(adv.seconds_per_step ?? 600);
    const effectiveScale: ClockScale = parsed.data.secondsPerStepOverride
      ? 'custom'
      : resolveAdventureClockScale(adv);
    const toTick = fromTick + steps * secondsPerStep;

    // 1. Recent events since last confirmed turn summary
    const lastSummary = db.sqlite
      .prepare(
        'SELECT created_at FROM turn_summaries WHERE adventure_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1'
      )
      .get(adventureId) as { created_at: string } | undefined;

    const itemEvents = db.sqlite
      .prepare(
        `SELECT h.event_type, h.to_label, i.name AS item_name, h.created_at
         FROM item_history h
         JOIN items i ON i.id = h.item_id
         WHERE h.adventure_id = ? AND (? IS NULL OR h.created_at >= ?)
         ORDER BY h.created_at DESC, h.rowid DESC LIMIT 8`
      )
      .all(adventureId, lastSummary?.created_at ?? null, lastSummary?.created_at ?? null) as Array<
      Record<string, unknown>
    >;

    const recentTurnEvents = itemEvents.map((ev) => ({
      label: `Item "${String(ev.item_name)}" (${String(ev.event_type)}) → ${String(ev.to_label ?? '')}`,
      timestamp: String(ev.created_at),
    }));

    // 2. Expiring Effects in [fromTick..toTick]
    const expRows = db.sqlite
      .prepare(
        `SELECT e.*, COALESCE(c.name, it.name) AS target_name
         FROM active_effects e
         LEFT JOIN creatures c ON e.target_type = 'creature' AND c.id = e.target_id
         LEFT JOIN items it ON e.target_type = 'item' AND it.id = e.target_id
         WHERE e.adventure_id = ? AND e.status = 'active'
           AND e.duration_type = 'finite' AND e.expires_at_tick IS NOT NULL
           AND e.expires_at_tick <= ?`
      )
      .all(adventureId, toTick) as Array<Record<string, unknown>>;

    const expiringEffects = expRows.map((e) => ({
      id: String(e.id),
      name: String(e.name),
      targetName: e.target_name ? String(e.target_name) : null,
      category: String(e.category),
      expiresAtTick: Number(e.expires_at_tick),
    }));

    // 3. Decaying Memories
    const memRows = db.sqlite
      .prepare(
        `SELECT m.*, c.name AS creature_name
         FROM memories m
         JOIN creatures c ON c.id = m.creature_id
         WHERE m.adventure_id = ? AND m.decay_half_life_ticks IS NOT NULL AND m.manual_fidelity_override IS NULL`
      )
      .all(adventureId) as Array<Record<string, unknown>>;

    const decayingMemories: ClockAdvancePreviewPayload['decayingMemories'] = [];
    for (const m of memRows) {
      const input = {
        id: String(m.id),
        originalContent: String(m.original_content),
        originalImageUrl: null,
        degradedSummary: null,
        decayHalfLifeTicks: Number(m.decay_half_life_ticks),
        lastRefreshedTick: Number(m.last_refreshed_tick ?? 0),
        manualFidelityOverride: null,
      };
      const fBefore = computeMemoryFidelity(input, fromTick);
      const fAfter = computeMemoryFidelity(input, toTick);
      if (fAfter < fBefore) {
        decayingMemories.push({
          id: String(m.id),
          creatureName: String(m.creature_name),
          title: String(m.title),
          fromFidelity: fBefore,
          toFidelity: fAfter,
        });
      }
    }

    // 4. Turn Locks Progress
    const lockRows = db.sqlite
      .prepare(
        `SELECT tl.*, c.name AS creature_name
         FROM turn_locks tl
         JOIN creatures c ON c.id = tl.creature_id
         WHERE tl.adventure_id = ? AND tl.status IN ('active', 'ready_to_reveal')`
      )
      .all(adventureId) as Array<Record<string, unknown>>;

    const turnLocksProgress = lockRows.map((tl) => {
      const fromCompleted = Number(tl.completed_turns ?? 0);
      const totalTurns = Number(tl.total_turns);
      const matchesScale =
        !tl.bound_clock_scale || String(tl.bound_clock_scale) === effectiveScale;
      const toCompleted = matchesScale
        ? Math.min(totalTurns, fromCompleted + steps)
        : fromCompleted;

      return {
        id: String(tl.id),
        creatureId: String(tl.creature_id),
        creatureName: String(tl.creature_name),
        title: String(tl.title),
        fromCompleted,
        toCompleted,
        totalTurns,
        willCompleteNow: toCompleted >= totalTurns,
        pendingOutcomeText: tl.pending_outcome_text ? String(tl.pending_outcome_text) : null,
      };
    });

    // 5. Progressive Environmental Exposure Triggers (e.g., Dehydration after 2h, Sunstroke after 4h)
    const pendingExposure = computePendingExposureTriggers(adventureId, toTick);
    const triggeredExposureEffects = pendingExposure.map((item) => ({
      environmentId: String(item.envRow.id),
      environmentName: String(item.envRow.name),
      effectRuleId: item.rule.id,
      effectName: item.rule.name,
      exposedHoursLabel: formatExposureDurationLabel(Number(item.rule.triggerAfterSeconds)),
      affectedCount: item.targets.length,
    }));

    const preview: ClockAdvancePreviewPayload = {
      stepsAdvanced: steps,
      clockScale: effectiveScale,
      secondsPerStep,
      fromTick,
      toTick,
      recentTurnEvents,
      expiringEffects,
      decayingMemories,
      turnLocksProgress,
      triggeredExposureEffects,
    };

    return preview;
  });

  // Step 2: Confirm Clock Advance Transactionally
  app.post('/api/adventures/:adventureId/clock/confirm', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const adventureId = String((req.params as { adventureId: string }).adventureId);
    const adv = getAdventureRow(adventureId);
    if (!adv) return reply.code(404).send({ error: 'Aventura não encontrada.' });
    if (!isCampaignGm(db, adv.campaign_id, user.id)) {
      return reply.code(403).send({ error: 'Apenas o Mestre consolida viradas de turno.' });
    }

    const schema = z.object({
      steps: z.number().int().min(1).max(500).default(1),
      secondsPerStepOverride: z.number().int().min(1).max(31536000).optional(),
      gmNarrativeNote: z.string().trim().max(2000).optional(),
      lockResolutions: z
        .array(
          z.object({
            lockId: z.string().uuid(),
            outcomeText: z.string().trim().max(2000).optional(),
            revealAndUnlock: z.boolean().default(true),
          })
        )
        .default([]),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Dados de confirmação inválidos.' });

    const { steps, secondsPerStepOverride, gmNarrativeNote, lockResolutions } = parsed.data;
    const fromTick = Number(adv.current_tick ?? 0);
    const stepSeconds = secondsPerStepOverride ?? Number(adv.seconds_per_step ?? 600);
    const effectiveScale: ClockScale = secondsPerStepOverride
      ? 'custom'
      : resolveAdventureClockScale(adv);
    const toTick = fromTick + steps * stepSeconds;
    const liveSessionId = getLiveSessionId(adventureId);

    const resolutionById = new Map(lockResolutions.map((r) => [r.lockId, r]));

    db.runTransaction(() => {
      // 1. Advance Canonical Clock
      db.sqlite
        .prepare('UPDATE adventures SET current_tick = ? WHERE id = ?')
        .run(toTick, adventureId);

      // 2. Expire finite active effects + unlight expired torches + reclaim expired temporary links!
      const expiring = db.sqlite
        .prepare(
          `SELECT * FROM active_effects
           WHERE adventure_id = ? AND status = 'active'
             AND duration_type = 'finite' AND expires_at_tick IS NOT NULL
             AND expires_at_tick <= ?`
        )
        .all(adventureId, toTick) as Array<Record<string, unknown>>;

      for (const eff of expiring) {
        db.sqlite
          .prepare(
            "UPDATE active_effects SET status = 'expired', ended_reason = 'Expirado no avanço do relógio' WHERE id = ?"
          )
          .run(String(eff.id));

        if (eff.target_type === 'item') {
          const item = db.sqlite
            .prepare('SELECT light_config FROM items WHERE id = ?')
            .get(String(eff.target_id)) as { light_config: string | null } | undefined;
          if (item?.light_config) {
            const cfg = JSON.parse(item.light_config) as Record<string, unknown>;
            cfg.isLit = false;
            db.sqlite
              .prepare('UPDATE items SET light_config = ? WHERE id = ?')
              .run(JSON.stringify(cfg), String(eff.target_id));
          }
          db.sqlite
            .prepare('UPDATE map_light_sources SET is_active = 0 WHERE attached_item_id = ? OR effect_id = ?')
            .run(String(eff.target_id), String(eff.id));
        }

        if (eff.target_type === 'map_light') {
          db.sqlite
            .prepare('UPDATE map_light_sources SET is_active = 0 WHERE id = ? OR effect_id = ?')
            .run(String(eff.target_id), String(eff.id));
        }

        if (eff.target_type === 'creature_link') {
          const lk = db.sqlite
            .prepare('SELECT * FROM creature_links WHERE id = ? AND is_active = 1')
            .get(String(eff.target_id)) as Record<string, unknown> | undefined;
          if (lk) {
            db.sqlite
              .prepare('UPDATE creature_links SET is_active = 0, is_mounted = 0 WHERE id = ?')
              .run(String(lk.id));
            db.sqlite
              .prepare('UPDATE creatures SET controller_user_id = ? WHERE id = ?')
              .run(
                lk.previous_controller_user_id
                  ? String(lk.previous_controller_user_id)
                  : null,
                String(lk.child_creature_id)
              );
          }
        }
      }

      // 3. Advance Turn Locks & Apply GM Resolutions
      const activeLocks = db.sqlite
        .prepare(
          "SELECT * FROM turn_locks WHERE adventure_id = ? AND status IN ('active', 'ready_to_reveal')"
        )
        .all(adventureId) as Array<Record<string, unknown>>;

      const completedLockTitles: string[] = [];

      for (const lk of activeLocks) {
        const lkId = String(lk.id);
        const matchesScale =
          !lk.bound_clock_scale || String(lk.bound_clock_scale) === effectiveScale;
        const total = Number(lk.total_turns);
        const nextCompleted = matchesScale
          ? Math.min(total, Number(lk.completed_turns ?? 0) + steps)
          : Number(lk.completed_turns ?? 0);

        const resCfg = resolutionById.get(lkId);
        const updatedOutcome =
          resCfg?.outcomeText !== undefined
            ? resCfg.outcomeText
            : (lk.pending_outcome_text as string | null);

        if (nextCompleted >= total) {
          const shouldReveal = resCfg ? resCfg.revealAndUnlock : true;
          if (shouldReveal) {
            db.sqlite
              .prepare(
                `UPDATE turn_locks
                 SET completed_turns = ?, pending_outcome_text = ?, status = 'completed',
                     outcome_revealed = 1, completed_at = datetime('now')
                 WHERE id = ?`
              )
              .run(nextCompleted, updatedOutcome, lkId);
            completedLockTitles.push(String(lk.title));
          } else {
            db.sqlite
              .prepare(
                `UPDATE turn_locks
                 SET completed_turns = ?, pending_outcome_text = ?, status = 'ready_to_reveal'
                 WHERE id = ?`
              )
              .run(nextCompleted, updatedOutcome, lkId);
          }
        } else {
          db.sqlite
            .prepare(
              'UPDATE turn_locks SET completed_turns = ?, pending_outcome_text = ? WHERE id = ?'
            )
            .run(nextCompleted, updatedOutcome, lkId);
        }
      }

      // 4. Apply Progressive Environmental Exposure Effects (e.g., Arid Heat -> Dehydration -> Sunstroke)
      const pendingExposure = computePendingExposureTriggers(adventureId, toTick);
      const triggeredExposureLabels: string[] = [];
      if (pendingExposure.length > 0) {
        const insExposureEffect = db.sqlite.prepare(`
          INSERT INTO active_effects (
            id, adventure_id, name, description, category, custom_category_label,
            target_type, target_id, source_environment_id, source_rule_id, preset_id,
            stat_modifiers, action_modifiers, duration_type, started_at_tick, status, visibility_scope
          ) VALUES (?, ?, ?, ?, ?, ?, 'creature', ?, ?, ?, ?, ?, ?, 'unlimited', ?, 'active', ?)
        `);

        for (const item of pendingExposure) {
          const envId = String(item.envRow.id);
          const envName = String(item.envRow.name);
          const envPresetId = item.envRow.preset_id ? String(item.envRow.preset_id) : null;
          const envScope = String(item.envRow.visibility_scope ?? 'public');
          const customCat =
            item.rule.customCategoryLabel ??
            (item.envRow.custom_category_label
              ? String(item.envRow.custom_category_label)
              : null);

          for (const target of item.targets) {
            insExposureEffect.run(
              crypto.randomUUID(),
              adventureId,
              item.rule.name,
              item.rule.description || `Exposição prolongada a ${envName}`,
              item.rule.effectCategory || 'condition',
              customCat,
              target.id,
              envId,
              item.rule.id,
              envPresetId,
              JSON.stringify(item.rule.statModifiers ?? []),
              JSON.stringify(item.rule.actionModifiers ?? {}),
              toTick,
              envScope
            );
          }

          triggeredExposureLabels.push(
            `${item.rule.name} (${envName} • ${item.targets.length} criatura(s))`
          );
        }
      }

      // 5. Persist Turn Summary Snapshot & Logs
      const summaryId = crypto.randomUUID();
      const summaryPayload = {
        expiredEffectsCount: expiring.length,
        expiredEffectNames: expiring.map((e) => String(e.name)),
        completedLocks: completedLockTitles,
        triggeredExposureEffects: triggeredExposureLabels,
      };

      db.sqlite
        .prepare(
          `INSERT INTO turn_summaries (
            id, adventure_id, session_id, steps_advanced, from_tick, to_tick,
            clock_scale, summary_payload, gm_narrative_note, confirmed_by
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          summaryId,
          adventureId,
          liveSessionId,
          steps,
          fromTick,
          toTick,
          effectiveScale,
          JSON.stringify(summaryPayload),
          gmNarrativeNote ?? null,
          user.id
        );

      db.sqlite
        .prepare(
          `INSERT INTO session_logs (
            id, adventure_id, session_id, channel, author_user_id, content, payload, in_game_tick, visibility_scope
          ) VALUES (?, ?, ?, 'system', ?, ?, ?, ?, 'public')`
        )
        .run(
          crypto.randomUUID(),
          adventureId,
          liveSessionId,
          user.id,
          `Relógio avançou +${steps} turno(s).`,
          JSON.stringify(summaryPayload),
          toTick
        );

      if (gmNarrativeNote && gmNarrativeNote.trim()) {
        db.sqlite
          .prepare(
            `INSERT INTO session_logs (
              id, adventure_id, session_id, channel, author_user_id, content, in_game_tick, visibility_scope
            ) VALUES (?, ?, ?, 'narrative', ?, ?, ?, 'public')`
          )
          .run(
            crypto.randomUUID(),
            adventureId,
            liveSessionId,
            user.id,
            gmNarrativeNote.trim(),
            toTick
          );
      }
    });

    emitAdventureSync(adventureId);
    return { ok: true, toTick };
  });

  // ==========================================================================
  // 3. Turn Locks CRUD (Prolonged Actions with Hidden Outcome)
  // ==========================================================================

  app.post('/api/adventures/:adventureId/turn-locks', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const adventureId = String((req.params as { adventureId: string }).adventureId);
    const adv = getAdventureRow(adventureId);
    if (!adv) return reply.code(404).send({ error: 'Aventura não encontrada.' });
    if (!isCampaignGm(db, adv.campaign_id, user.id)) {
      return reply.code(403).send({ error: 'Apenas o Mestre cria bloqueios de turno.' });
    }

    const schema = z.object({
      creatureId: z.string().uuid(),
      title: z.string().trim().min(1).max(100),
      playerVisibleStatus: z.string().trim().min(1).max(160),
      gmNotes: z.string().trim().max(1000).optional(),
      pendingOutcomeText: z.string().trim().max(2000).optional(),
      totalTurns: z.number().int().min(1).max(100).default(3),
      locksMapMovement: z.boolean().default(true),
      locksActions: z.boolean().default(true),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Dados do bloqueio inválidos.' });

    const d = parsed.data;
    const id = crypto.randomUUID();

    db.sqlite
      .prepare(
        `INSERT INTO turn_locks (
          id, adventure_id, creature_id, title, player_visible_status, gm_notes,
          pending_outcome_text, total_turns, completed_turns, locks_map_movement, locks_actions,
          status, outcome_revealed, created_by
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, 'active', 0, ?)`
      )
      .run(
        id,
        adventureId,
        d.creatureId,
        d.title,
        d.playerVisibleStatus,
        d.gmNotes ?? null,
        d.pendingOutcomeText ?? null,
        d.totalTurns,
        d.locksMapMovement ? 1 : 0,
        d.locksActions ? 1 : 0,
        user.id
      );

    emitAdventureSync(adventureId);
    return { id };
  });

  app.patch('/api/turn-locks/:lockId', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const lockId = String((req.params as { lockId: string }).lockId);
    const lk = db.sqlite
      .prepare('SELECT * FROM turn_locks WHERE id = ?')
      .get(lockId) as Record<string, unknown> | undefined;
    if (!lk) return reply.code(404).send({ error: 'Bloqueio não encontrado.' });

    const adv = getAdventureRow(String(lk.adventure_id));
    if (!adv || !isCampaignGm(db, adv.campaign_id, user.id)) {
      return reply.code(403).send({ error: 'Apenas o Mestre edita bloqueios de turno.' });
    }

    const schema = z.object({
      totalTurns: z.number().int().min(1).max(100).optional(),
      completedTurns: z.number().int().min(0).max(100).optional(),
      gmNotes: z.string().trim().max(1000).optional(),
      pendingOutcomeText: z.string().trim().max(2000).optional(),
      action: z.enum(['reveal_now', 'cancel']).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Dados inválidos.' });

    const d = parsed.data;
    if (d.action === 'cancel') {
      db.sqlite
        .prepare("UPDATE turn_locks SET status = 'cancelled' WHERE id = ?")
        .run(lockId);
    } else if (d.action === 'reveal_now') {
      db.sqlite
        .prepare(
          `UPDATE turn_locks
           SET status = 'completed', outcome_revealed = 1,
               pending_outcome_text = ?, completed_at = datetime('now')
           WHERE id = ?`
        )
        .run(
          d.pendingOutcomeText ?? (lk.pending_outcome_text as string | null),
          lockId
        );
    } else {
      db.sqlite
        .prepare(
          `UPDATE turn_locks
           SET total_turns = ?, completed_turns = ?, gm_notes = ?, pending_outcome_text = ?
           WHERE id = ?`
        )
        .run(
          d.totalTurns ?? Number(lk.total_turns),
          d.completedTurns ?? Number(lk.completed_turns),
          d.gmNotes === undefined ? (lk.gm_notes as string | null) : d.gmNotes,
          d.pendingOutcomeText === undefined
            ? (lk.pending_outcome_text as string | null)
            : d.pendingOutcomeText,
          lockId
        );
    }

    emitAdventureSync(adv.id);
    return { ok: true };
  });

  // ==========================================================================
  // 4. Custom Categories, Multi-Effect Modifier Presets & Mandatory Environments
  // ==========================================================================

  const statModifierSchema = z.object({
    fieldKey: z.string().trim().min(1).max(60),
    op: z.enum(['add', 'set']),
    value: z.number(),
  });

  const bundledEffectRuleSchema = z.object({
    id: z.string().trim().min(1).max(80).optional(),
    name: z.string().trim().min(1).max(90),
    effectCategory: z
      .enum(['weather', 'terrain', 'buff', 'debuff', 'condition'])
      .default('condition'),
    customCategoryLabel: z.string().trim().max(60).nullable().optional(),
    description: z.string().trim().max(400).default(''),
    triggerAfterSeconds: z.number().int().min(0).max(2592000).default(0),
    statModifiers: z.array(statModifierSchema).default([]),
    actionModifiers: z.record(z.string(), z.number()).default({}),
  });

  // --- 4A. Custom Categories (`environment`, `preset`, `class`) ---
  app.post('/api/adventures/:adventureId/categories', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const adventureId = String((req.params as { adventureId: string }).adventureId);
    const adv = getAdventureRow(adventureId);
    if (!adv || !isCampaignGm(db, adv.campaign_id, user.id)) {
      return reply.code(403).send({ error: 'Apenas o Mestre cria categorias customizadas.' });
    }

    const schema = z.object({
      domain: z.enum(['environment', 'preset', 'class']),
      name: z.string().trim().min(1).max(60),
      color: z.string().trim().min(3).max(24).default('#d97706'),
      description: z.string().trim().max(300).default(''),
      isGlobal: z.boolean().default(false),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Dados da categoria inválidos.' });

    const d = parsed.data;
    const id = crypto.randomUUID();
    db.sqlite
      .prepare(
        `INSERT INTO custom_categories (id, adventure_id, domain, name, color, description)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(id, d.isGlobal ? null : adventureId, d.domain, d.name, d.color, d.description);

    emitAdventureSync(adventureId);
    return { id };
  });

  app.patch('/api/categories/:categoryId', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const categoryId = String((req.params as { categoryId: string }).categoryId);
    const cat = db.sqlite
      .prepare('SELECT * FROM custom_categories WHERE id = ?')
      .get(categoryId) as Record<string, unknown> | undefined;
    if (!cat) return reply.code(404).send({ error: 'Categoria não encontrada.' });

    if (cat.adventure_id) {
      const adv = getAdventureRow(String(cat.adventure_id));
      if (!adv || !isCampaignGm(db, adv.campaign_id, user.id)) {
        return reply.code(403).send({ error: 'Apenas o Mestre edita esta categoria.' });
      }
    }

    const schema = z.object({
      name: z.string().trim().min(1).max(60).optional(),
      color: z.string().trim().min(3).max(24).optional(),
      description: z.string().trim().max(300).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Dados inválidos.' });

    const d = parsed.data;
    db.sqlite
      .prepare(
        'UPDATE custom_categories SET name = ?, color = ?, description = ? WHERE id = ?'
      )
      .run(
        d.name ?? String(cat.name),
        d.color ?? String(cat.color ?? '#d97706'),
        d.description === undefined ? String(cat.description ?? '') : d.description,
        categoryId
      );

    if (cat.adventure_id) emitAdventureSync(String(cat.adventure_id));
    return { ok: true };
  });

  app.delete('/api/categories/:categoryId', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const categoryId = String((req.params as { categoryId: string }).categoryId);
    const cat = db.sqlite
      .prepare('SELECT * FROM custom_categories WHERE id = ?')
      .get(categoryId) as Record<string, unknown> | undefined;
    if (!cat) return reply.code(404).send({ error: 'Categoria não encontrada.' });

    if (cat.adventure_id) {
      const adv = getAdventureRow(String(cat.adventure_id));
      if (!adv || !isCampaignGm(db, adv.campaign_id, user.id)) {
        return reply.code(403).send({ error: 'Apenas o Mestre remove categorias.' });
      }
    }

    db.sqlite.prepare('DELETE FROM custom_categories WHERE id = ?').run(categoryId);
    if (cat.adventure_id) emitAdventureSync(String(cat.adventure_id));
    return { ok: true };
  });

  // --- 4B. Modifier & Multi-Effect Climate Presets CRUD ---
  app.post('/api/adventures/:adventureId/modifier-presets', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const adventureId = String((req.params as { adventureId: string }).adventureId);
    const adv = getAdventureRow(adventureId);
    if (!adv || !isCampaignGm(db, adv.campaign_id, user.id)) {
      return reply.code(403).send({ error: 'Apenas o Mestre cria presets de clima e condições.' });
    }

    const schema = z.object({
      name: z.string().trim().min(1).max(90),
      category: z.enum(['weather', 'terrain', 'buff', 'debuff', 'status']).default('weather'),
      customCategoryLabel: z.string().trim().max(60).nullable().optional(),
      description: z.string().trim().max(500).default(''),
      defaultStatModifiers: z.array(statModifierSchema).default([]),
      defaultActionModifiers: z.record(z.string(), z.number()).default({}),
      bundledEffects: z.array(bundledEffectRuleSchema).default([]),
      isGlobal: z.boolean().default(false),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Dados do preset inválidos.' });

    const d = parsed.data;
    const id = crypto.randomUUID();
    const normalizedBundled: BundledEffectRule[] = d.bundledEffects.map((r) => ({
      id: r.id || crypto.randomUUID(),
      name: r.name,
      effectCategory: r.effectCategory,
      customCategoryLabel: r.customCategoryLabel ?? null,
      description: r.description,
      triggerAfterSeconds: r.triggerAfterSeconds,
      statModifiers: r.statModifiers,
      actionModifiers: r.actionModifiers as ActionModifiersMap,
    }));

    db.sqlite
      .prepare(
        `INSERT INTO modifier_presets (
          id, adventure_id, name, category, custom_category_label, description,
          default_stat_modifiers, default_action_modifiers, bundled_effects_json, is_system_preset
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`
      )
      .run(
        id,
        d.isGlobal ? null : adventureId,
        d.name,
        d.category,
        d.customCategoryLabel ?? null,
        d.description,
        JSON.stringify(d.defaultStatModifiers),
        JSON.stringify(d.defaultActionModifiers),
        JSON.stringify(normalizedBundled)
      );

    emitAdventureSync(adventureId);
    return { id };
  });

  app.patch('/api/modifier-presets/:presetId', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const presetId = String((req.params as { presetId: string }).presetId);
    const preset = db.sqlite
      .prepare('SELECT * FROM modifier_presets WHERE id = ?')
      .get(presetId) as Record<string, unknown> | undefined;
    if (!preset) return reply.code(404).send({ error: 'Preset não encontrado.' });

    if (preset.adventure_id) {
      const adv = getAdventureRow(String(preset.adventure_id));
      if (!adv || !isCampaignGm(db, adv.campaign_id, user.id)) {
        return reply.code(403).send({ error: 'Apenas o Mestre edita este preset.' });
      }
    } else {
      const gmCheck = db.sqlite
        .prepare(
          "SELECT 1 FROM campaign_members WHERE user_id = ? AND role IN ('gm', 'co_gm') LIMIT 1"
        )
        .get(user.id);
      if (!gmCheck && user.platformRole === 'user') {
        return reply.code(403).send({ error: 'Apenas Mestres editam presets de clima/condição.' });
      }
    }

    const schema = z.object({
      adventureId: z.string().uuid().optional(),
      name: z.string().trim().min(1).max(90).optional(),
      category: z.enum(['weather', 'terrain', 'buff', 'debuff', 'status']).optional(),
      customCategoryLabel: z.string().trim().max(60).nullable().optional(),
      description: z.string().trim().max(500).optional(),
      defaultStatModifiers: z.array(statModifierSchema).optional(),
      defaultActionModifiers: z.record(z.string(), z.number()).optional(),
      bundledEffects: z.array(bundledEffectRuleSchema).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Dados inválidos.' });

    const d = parsed.data;
    const normalizedBundled = d.bundledEffects
      ? d.bundledEffects.map((r) => ({
          id: r.id || crypto.randomUUID(),
          name: r.name,
          effectCategory: r.effectCategory,
          customCategoryLabel: r.customCategoryLabel ?? null,
          description: r.description,
          triggerAfterSeconds: r.triggerAfterSeconds,
          statModifiers: r.statModifiers,
          actionModifiers: r.actionModifiers as ActionModifiersMap,
        }))
      : undefined;

    db.sqlite
      .prepare(
        `UPDATE modifier_presets
         SET name = ?, category = ?, custom_category_label = ?, description = ?,
             default_stat_modifiers = ?, default_action_modifiers = ?, bundled_effects_json = ?
         WHERE id = ?`
      )
      .run(
        d.name ?? String(preset.name),
        d.category ?? String(preset.category),
        d.customCategoryLabel === undefined
          ? (preset.custom_category_label as string | null)
          : d.customCategoryLabel,
        d.description === undefined ? String(preset.description ?? '') : d.description,
        d.defaultStatModifiers
          ? JSON.stringify(d.defaultStatModifiers)
          : String(preset.default_stat_modifiers ?? '[]'),
        d.defaultActionModifiers
          ? JSON.stringify(d.defaultActionModifiers)
          : String(preset.default_action_modifiers ?? '{}'),
        normalizedBundled
          ? JSON.stringify(normalizedBundled)
          : String(preset.bundled_effects_json ?? '[]'),
        presetId
      );

    if (preset.adventure_id) {
      emitAdventureSync(String(preset.adventure_id));
    } else if (d.adventureId) {
      emitAdventureSync(d.adventureId);
    }
    return { ok: true };
  });

  app.delete('/api/modifier-presets/:presetId', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const presetId = String((req.params as { presetId: string }).presetId);
    const preset = db.sqlite
      .prepare('SELECT * FROM modifier_presets WHERE id = ?')
      .get(presetId) as Record<string, unknown> | undefined;
    if (!preset) return reply.code(404).send({ error: 'Preset não encontrado.' });

    if (Boolean(preset.is_system_preset)) {
      return reply.code(400).send({ error: 'Presets oficiais de sistema podem ser editados, mas não excluídos.' });
    }

    if (preset.adventure_id) {
      const adv = getAdventureRow(String(preset.adventure_id));
      if (!adv || !isCampaignGm(db, adv.campaign_id, user.id)) {
        return reply.code(403).send({ error: 'Apenas o Mestre remove este preset.' });
      }
    }

    db.sqlite.prepare('DELETE FROM modifier_presets WHERE id = ?').run(presetId);
    if (preset.adventure_id) emitAdventureSync(String(preset.adventure_id));
    return { ok: true };
  });

  // --- 4C. Activate Weather / Environment (Multi-Effect Immediate + Timed Exposure) ---
  app.post('/api/adventures/:adventureId/environments', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const adventureId = String((req.params as { adventureId: string }).adventureId);
    const adv = getAdventureRow(adventureId);
    if (!adv || !isCampaignGm(db, adv.campaign_id, user.id)) {
      return reply.code(403).send({ error: 'Apenas o Mestre configura climas e ambientes.' });
    }

    const schema = z.object({
      presetId: z.string().nullable().optional(),
      mapId: z.string().uuid().nullable().optional(),
      name: z.string().trim().min(1).max(90).optional(),
      category: z.enum(['weather', 'terrain', 'ambient']).default('weather'),
      customCategoryLabel: z.string().trim().max(60).nullable().optional(),
      description: z.string().trim().max(500).default(''),
      defaultStatModifiers: z.array(statModifierSchema).optional(),
      defaultActionModifiers: z.record(z.string(), z.number()).optional(),
      bundledEffects: z.array(bundledEffectRuleSchema).optional(),
      isMandatory: z.boolean().default(true),
      visibilityScope: z.enum(['public', 'gm_only']).default('public'),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Dados do ambiente inválidos.' });

    const d = parsed.data;
    let resolvedName = d.name ?? 'Estado Ambiental';
    let resolvedDesc = d.description;
    let resolvedCategory: 'weather' | 'terrain' | 'ambient' = d.category;
    let resolvedCustomCat: string | null = d.customCategoryLabel ?? null;
    let resolvedStats: StatModifierRule[] = d.defaultStatModifiers ?? [];
    let resolvedActions: ActionModifiersMap =
      (d.defaultActionModifiers as ActionModifiersMap | undefined) ?? {};
    let resolvedBundled: BundledEffectRule[] = (d.bundledEffects ?? []).map((r) => ({
      id: r.id || crypto.randomUUID(),
      name: r.name,
      effectCategory: r.effectCategory,
      customCategoryLabel: r.customCategoryLabel ?? null,
      description: r.description,
      triggerAfterSeconds: r.triggerAfterSeconds,
      statModifiers: r.statModifiers,
      actionModifiers: r.actionModifiers as ActionModifiersMap,
    }));

    if (d.presetId) {
      const preset = db.sqlite
        .prepare('SELECT * FROM modifier_presets WHERE id = ?')
        .get(d.presetId) as Record<string, unknown> | undefined;
      if (preset) {
        resolvedName = d.name || String(preset.name);
        resolvedDesc = d.description || String(preset.description ?? '');
        if (preset.category === 'terrain') resolvedCategory = 'terrain';
        if (d.customCategoryLabel === undefined && preset.custom_category_label) {
          resolvedCustomCat = String(preset.custom_category_label);
        }
        if (!d.defaultStatModifiers) {
          resolvedStats = JSON.parse(String(preset.default_stat_modifiers ?? '[]')) as StatModifierRule[];
        }
        if (!d.defaultActionModifiers) {
          resolvedActions = JSON.parse(String(preset.default_action_modifiers ?? '{}')) as ActionModifiersMap;
        }
        if (!d.bundledEffects) {
          resolvedBundled = JSON.parse(
            String(preset.bundled_effects_json ?? '[]')
          ) as BundledEffectRule[];
        }
      }
    }

    const envId = crypto.randomUUID();
    const currentTick = Number(adv.current_tick ?? 0);

    db.runTransaction(() => {
      db.sqlite
        .prepare(
          `INSERT INTO environment_states (
            id, adventure_id, map_id, preset_id, name, category, custom_category_label, description,
            default_stat_modifiers, default_action_modifiers, bundled_effects_json,
            activated_at_tick, is_mandatory, is_active, visibility_scope
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`
        )
        .run(
          envId,
          adventureId,
          d.mapId ?? null,
          d.presetId ?? null,
          resolvedName,
          resolvedCategory,
          resolvedCustomCat,
          resolvedDesc,
          JSON.stringify(resolvedStats),
          JSON.stringify(resolvedActions),
          JSON.stringify(resolvedBundled),
          currentTick,
          d.isMandatory ? 1 : 0,
          d.visibilityScope
        );

      // Mandatory Environment Propagation: apply ALL immediate (`triggerAfterSeconds <= 0`) bundled effects
      // OR fallback to the base stat/action modifiers onto every exposed creature!
      if (d.isMandatory) {
        const exposedCreatures = d.mapId
          ? (db.sqlite
              .prepare(
                `SELECT DISTINCT c.id
                 FROM map_tokens mt
                 JOIN creatures c ON c.id = mt.creature_id
                 WHERE mt.map_id = ? AND c.adventure_id = ? AND c.is_archived = 0 AND c.kind != 'monster_template'`
              )
              .all(d.mapId, adventureId) as Array<{ id: string }>)
          : (db.sqlite
              .prepare(
                "SELECT id FROM creatures WHERE adventure_id = ? AND is_archived = 0 AND kind != 'monster_template'"
              )
              .all(adventureId) as Array<{ id: string }>);

        const insEff = db.sqlite.prepare(`
          INSERT INTO active_effects (
            id, adventure_id, name, description, category, custom_category_label,
            target_type, target_id, source_environment_id, source_rule_id, preset_id,
            stat_modifiers, action_modifiers, duration_type, started_at_tick, status, visibility_scope
          ) VALUES (?, ?, ?, ?, ?, ?, 'creature', ?, ?, ?, ?, ?, ?, 'unlimited', ?, 'active', ?)
        `);

        const immediateRules = resolvedBundled.filter(
          (r) => Number(r.triggerAfterSeconds ?? 0) <= 0
        );

        if (immediateRules.length > 0) {
          for (const rule of immediateRules) {
            for (const c of exposedCreatures) {
              insEff.run(
                crypto.randomUUID(),
                adventureId,
                rule.name,
                rule.description || resolvedDesc,
                rule.effectCategory || (resolvedCategory === 'terrain' ? 'terrain' : 'weather'),
                rule.customCategoryLabel ?? resolvedCustomCat,
                c.id,
                envId,
                rule.id,
                d.presetId ?? null,
                JSON.stringify(rule.statModifiers ?? []),
                JSON.stringify(rule.actionModifiers ?? {}),
                currentTick,
                d.visibilityScope
              );
            }
          }
        } else if (
          resolvedBundled.length === 0 ||
          resolvedStats.length > 0 ||
          Object.keys(resolvedActions).length > 0
        ) {
          for (const c of exposedCreatures) {
            insEff.run(
              crypto.randomUUID(),
              adventureId,
              resolvedName,
              resolvedDesc,
              resolvedCategory === 'terrain' ? 'terrain' : 'weather',
              resolvedCustomCat,
              c.id,
              envId,
              null,
              d.presetId ?? null,
              JSON.stringify(resolvedStats),
              JSON.stringify(resolvedActions),
              currentTick,
              d.visibilityScope
            );
          }
        }
      }
    });

    emitAdventureSync(adventureId);
    return { id: envId };
  });

  app.patch('/api/environments/:envId', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const envId = String((req.params as { envId: string }).envId);
    const envRow = db.sqlite
      .prepare('SELECT * FROM environment_states WHERE id = ?')
      .get(envId) as Record<string, unknown> | undefined;
    if (!envRow) return reply.code(404).send({ error: 'Ambiente não encontrado.' });

    const adv = getAdventureRow(String(envRow.adventure_id));
    if (!adv || !isCampaignGm(db, adv.campaign_id, user.id)) {
      return reply.code(403).send({ error: 'Apenas o Mestre altera estados ambientais.' });
    }

    const schema = z.object({ isActive: z.boolean() });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Dados inválidos.' });

    db.runTransaction(() => {
      db.sqlite
        .prepare('UPDATE environment_states SET is_active = ? WHERE id = ?')
        .run(parsed.data.isActive ? 1 : 0, envId);

      if (!parsed.data.isActive) {
        db.sqlite
          .prepare(
            "UPDATE active_effects SET status = 'removed_manually', ended_reason = 'Ambiente encerrado' WHERE source_environment_id = ? AND status = 'active'"
          )
          .run(envId);
      }
    });

    emitAdventureSync(adv.id);
    return { ok: true };
  });

  // Create Individual Active Effect (Buff, Debuff, Torch, Condition)
  app.post('/api/adventures/:adventureId/effects', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const adventureId = String((req.params as { adventureId: string }).adventureId);
    const adv = getAdventureRow(adventureId);
    if (!adv || !isCampaignGm(db, adv.campaign_id, user.id)) {
      return reply.code(403).send({ error: 'Apenas o Mestre adiciona condições/efeitos.' });
    }

    const schema = z.object({
      targetCreatureId: z.string().uuid(),
      name: z.string().trim().min(1).max(90),
      description: z.string().trim().max(400).default(''),
      category: z.enum(['buff', 'debuff', 'condition', 'weather', 'terrain', 'light']).default('buff'),
      customCategoryLabel: z.string().trim().max(60).nullable().optional(),
      statModifiers: z
        .array(
          z.object({
            fieldKey: z.string(),
            op: z.enum(['add', 'set']),
            value: z.number(),
          })
        )
        .default([]),
      actionModifiers: z.record(z.string(), z.number()).default({}),
      durationType: z.enum(['finite', 'unlimited']).default('finite'),
      durationSeconds: z.number().int().min(1).nullable().optional(),
      visibilityScope: z.enum(['public', 'gm_only']).default('public'),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Dados do efeito inválidos.' });

    const d = parsed.data;
    const currentTick = Number(adv.current_tick ?? 0);
    const durTicks =
      d.durationType === 'finite' ? (d.durationSeconds ?? Number(adv.seconds_per_step ?? 600)) : null;
    const expiresAt = durTicks !== null ? currentTick + durTicks : null;
    const effId = crypto.randomUUID();

    db.sqlite
      .prepare(
        `INSERT INTO active_effects (
          id, adventure_id, name, description, category, custom_category_label, target_type, target_id,
          stat_modifiers, action_modifiers, duration_type, duration_ticks,
          started_at_tick, expires_at_tick, status, visibility_scope
        ) VALUES (?, ?, ?, ?, ?, ?, 'creature', ?, ?, ?, ?, ?, ?, ?, 'active', ?)`
      )
      .run(
        effId,
        adventureId,
        d.name,
        d.description,
        d.category,
        d.customCategoryLabel ?? null,
        d.targetCreatureId,
        JSON.stringify(d.statModifiers),
        JSON.stringify(d.actionModifiers),
        d.durationType,
        durTicks,
        currentTick,
        expiresAt,
        d.visibilityScope
      );

    emitAdventureSync(adventureId);
    return { id: effId };
  });

  // Edit Individual Creature Modifiers OR Manually End Effect Immediately!
  app.patch('/api/effects/:effectId', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const effectId = String((req.params as { effectId: string }).effectId);
    const eff = db.sqlite
      .prepare('SELECT * FROM active_effects WHERE id = ?')
      .get(effectId) as Record<string, unknown> | undefined;
    if (!eff) return reply.code(404).send({ error: 'Efeito não encontrado.' });

    const adv = getAdventureRow(String(eff.adventure_id));
    if (!adv || !isCampaignGm(db, adv.campaign_id, user.id)) {
      return reply.code(403).send({ error: 'Apenas o Mestre edita ou encerra efeitos.' });
    }

    const schema = z.object({
      name: z.string().trim().min(1).max(90).optional(),
      description: z.string().trim().max(400).optional(),
      customCategoryLabel: z.string().trim().max(60).nullable().optional(),
      statModifiers: z
        .array(
          z.object({
            fieldKey: z.string(),
            op: z.enum(['add', 'set']),
            value: z.number(),
          })
        )
        .optional(),
      actionModifiers: z.record(z.string(), z.number()).optional(),
      removeManually: z.boolean().optional(),
      endedReason: z.string().trim().max(200).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Dados inválidos.' });

    const d = parsed.data;
    if (d.removeManually) {
      db.sqlite
        .prepare(
          "UPDATE active_effects SET status = 'removed_manually', ended_reason = ? WHERE id = ?"
        )
        .run(d.endedReason ?? 'Encerrado manualmente pelo Mestre', effectId);
    } else {
      db.sqlite
        .prepare(
          'UPDATE active_effects SET name = ?, description = ?, custom_category_label = ?, stat_modifiers = ?, action_modifiers = ? WHERE id = ?'
        )
        .run(
          d.name ?? String(eff.name),
          d.description === undefined ? String(eff.description ?? '') : d.description,
          d.customCategoryLabel === undefined
            ? (eff.custom_category_label as string | null)
            : d.customCategoryLabel,
          d.statModifiers
            ? JSON.stringify(d.statModifiers)
            : String(eff.stat_modifiers ?? '[]'),
          d.actionModifiers
            ? JSON.stringify(d.actionModifiers)
            : String(eff.action_modifiers ?? '{}'),
          effectId
        );
    }

    emitAdventureSync(adv.id);
    return { ok: true };
  });

  // ==========================================================================
  // 5. Memories with Forgetting, Share Item Without Ownership & GM Controls
  // ==========================================================================

  app.post('/api/adventures/:adventureId/memories', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const adventureId = String((req.params as { adventureId: string }).adventureId);
    const adv = getAdventureRow(adventureId);
    if (!adv || !isCampaignGm(db, adv.campaign_id, user.id)) {
      return reply.code(403).send({ error: 'Apenas o Mestre cria registros manuais de lembrança.' });
    }

    const schema = z.object({
      creatureId: z.string().uuid(),
      title: z.string().trim().min(1).max(120),
      originalContent: z.string().trim().min(1).max(6000),
      originalImageUrl: z.string().trim().max(500).nullable().optional(),
      degradedSummary: z.string().trim().max(1000).nullable().optional(),
      decayHalfLifeHours: z.number().min(0).nullable().default(72), // default 72h (3 days) half-life; 0/null = never forgets
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Dados da lembrança inválidos.' });

    const d = parsed.data;
    const currentTick = Number(adv.current_tick ?? 0);
    const halfLifeTicks =
      d.decayHalfLifeHours && d.decayHalfLifeHours > 0
        ? Math.round(d.decayHalfLifeHours * 3600)
        : null;

    const id = crypto.randomUUID();
    db.sqlite
      .prepare(
        `INSERT INTO memories (
          id, adventure_id, creature_id, source_type, title, original_content,
          original_image_url, degraded_summary, decay_half_life_ticks, created_at_tick, last_refreshed_tick
        ) VALUES (?, ?, ?, 'manual', ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        adventureId,
        d.creatureId,
        d.title,
        d.originalContent,
        d.originalImageUrl ?? null,
        d.degradedSummary ?? null,
        halfLifeTicks,
        currentTick,
        currentTick
      );

    emitAdventureSync(adventureId);
    return { id };
  });

  // Share Item Without Transferring Ownership -> Creates or Recharges (100%) Memory!
  app.post('/api/items/:itemId/share-memory', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const itemId = String((req.params as { itemId: string }).itemId);
    const item = db.sqlite
      .prepare('SELECT * FROM items WHERE id = ?')
      .get(itemId) as Record<string, unknown> | undefined;
    if (!item) return reply.code(404).send({ error: 'Item não encontrado.' });

    const adv = getAdventureRow(String(item.adventure_id));
    if (!adv) return reply.code(404).send({ error: 'Aventura não encontrada.' });
    const isGm = isCampaignGm(db, adv.campaign_id, user.id);

    let isItemHolder = false;
    if (item.container_type === 'creature' && item.container_creature_id) {
      const holder = db.sqlite
        .prepare('SELECT owner_user_id, controller_user_id FROM creatures WHERE id = ?')
        .get(String(item.container_creature_id)) as
        | { owner_user_id: string | null; controller_user_id: string | null }
        | undefined;
      isItemHolder =
        holder?.owner_user_id === user.id || holder?.controller_user_id === user.id;
    }

    if (!isGm && !isItemHolder) {
      return reply
        .code(403)
        .send({ error: 'Apenas quem possui o item (ou o Mestre) pode mostrá-lo a outros.' });
    }

    const schema = z.object({
      targetCreatureIds: z.array(z.string().uuid()).min(1),
      decayHalfLifeHours: z.number().min(0).default(72),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Selecione ao menos um personagem para visualizar o item.' });
    }

    const currentTick = Number(adv.current_tick ?? 0);
    const halfLifeTicks =
      parsed.data.decayHalfLifeHours > 0
        ? Math.round(parsed.data.decayHalfLifeHours * 3600)
        : null;

    db.runTransaction(() => {
      for (const cid of parsed.data.targetCreatureIds) {
        const existing = db.sqlite
          .prepare(
            "SELECT id FROM memories WHERE creature_id = ? AND source_type = 'item_shared' AND source_id = ?"
          )
          .get(cid, itemId) as { id: string } | undefined;

        if (existing) {
          // Recharge memory back to 100%!
          db.sqlite
            .prepare(
              'UPDATE memories SET last_refreshed_tick = ?, manual_fidelity_override = NULL WHERE id = ?'
            )
            .run(currentTick, existing.id);
        } else {
          db.sqlite
            .prepare(
              `INSERT INTO memories (
                id, adventure_id, creature_id, source_type, source_id, title,
                original_content, original_image_url, degraded_summary,
                decay_half_life_ticks, created_at_tick, last_refreshed_tick
              ) VALUES (?, ?, ?, 'item_shared', ?, ?, ?, ?, ?, ?, ?, ?)`
            )
            .run(
              crypto.randomUUID(),
              adv.id,
              cid,
              itemId,
              `Item Visualizado: ${String(item.name)}`,
              String(item.description || `Você examinou o item "${String(item.name)}".`),
              item.image_url ? String(item.image_url) : null,
              `Você lembra de já ter visto "${String(item.name)}", mas não recorda os detalhes exatos da inscrição.`,
              halfLifeTicks,
              currentTick,
              currentTick
            );
        }
      }
    });

    emitAdventureSync(adv.id);
    return { ok: true };
  });

  // GM Memory Controls: Recharge 100%, Manual Fidelity Override, or Edit Vague Summary
  app.patch('/api/memories/:memoryId', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const memoryId = String((req.params as { memoryId: string }).memoryId);
    const mem = db.sqlite
      .prepare('SELECT * FROM memories WHERE id = ?')
      .get(memoryId) as Record<string, unknown> | undefined;
    if (!mem) return reply.code(404).send({ error: 'Lembrança não encontrada.' });

    const adv = getAdventureRow(String(mem.adventure_id));
    if (!adv || !isCampaignGm(db, adv.campaign_id, user.id)) {
      return reply.code(403).send({ error: 'Apenas o Mestre altera fidelidade ou resumos de lembranças.' });
    }

    const schema = z.object({
      rechargeNow: z.boolean().optional(),
      manualFidelityOverride: z.number().int().min(0).max(100).nullable().optional(),
      degradedSummary: z.string().trim().max(1000).nullable().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Dados inválidos.' });

    const d = parsed.data;
    const currentTick = Number(adv.current_tick ?? 0);

    db.sqlite
      .prepare(
        `UPDATE memories
         SET last_refreshed_tick = ?,
             manual_fidelity_override = ?,
             degraded_summary = ?
         WHERE id = ?`
      )
      .run(
        d.rechargeNow ? currentTick : Number(mem.last_refreshed_tick ?? 0),
        d.rechargeNow
          ? null
          : d.manualFidelityOverride === undefined
            ? (mem.manual_fidelity_override as number | null)
            : d.manualFidelityOverride,
        d.degradedSummary === undefined
          ? (mem.degraded_summary as string | null)
          : d.degradedSummary,
        memoryId
      );

    emitAdventureSync(adv.id);
    return { ok: true };
  });

  app.delete('/api/memories/:memoryId', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const memoryId = String((req.params as { memoryId: string }).memoryId);
    const mem = db.sqlite
      .prepare(
        `SELECT m.adventure_id, c.owner_user_id, c.controller_user_id
         FROM memories m
         JOIN creatures c ON c.id = m.creature_id
         WHERE m.id = ?`
      )
      .get(memoryId) as
      | { adventure_id: string; owner_user_id: string | null; controller_user_id: string | null }
      | undefined;
    if (!mem) return reply.code(404).send({ error: 'Lembrança não encontrada.' });

    const adv = getAdventureRow(mem.adventure_id);
    if (!adv) return reply.code(404).send({ error: 'Aventura não encontrada.' });
    const isGm = isCampaignGm(db, adv.campaign_id, user.id);
    const isHolder =
      mem.owner_user_id === user.id || mem.controller_user_id === user.id;
    if (!isGm && !isHolder) {
      return reply.code(403).send({ error: 'Sem permissão para excluir esta lembrança.' });
    }

    db.sqlite.prepare('DELETE FROM memories WHERE id = ?').run(memoryId);
    emitAdventureSync(adv.id);
    return { ok: true };
  });
}
