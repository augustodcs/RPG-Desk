import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import type { Server as SocketIOServer } from 'socket.io';
import { z } from 'zod';
import { detectRawImageMeta, loadSharp } from '../lib/sharp-loader.js';
import { rollUniformDie } from '../../shared/engine/dice.js';
import {
  carveOpeningInCollinearWalls,
  computeVisibilityGrid,
  defaultWallMaxHp,
  defaultWallMovementPenaltyMeters,
  getOccupiedGridCells,
  isMacroPointRevealed,
  isTokenCurrentlyVisible,
  resolvePointRoom,
  sizeCategoryToFootprint,
  tokensCollide,
  validateTacticalMove,
  type MinimalCellOverride,
  type MinimalTokenPlacement,
  type MinimalWall,
  type VisibilityLightInput,
  type VisibilityObserverInput,
} from '../../shared/engine/tactical-map.js';
import type {
  CreatureSenses,
  CreatureSizeCategory,
  LightSourceConfig,
  SheetFieldValueJson,
  VehicleKind,
  VehiclePropulsionType,
} from '../../shared/etapa1-types.js';
import type { StatModifierRule } from '../../shared/etapa2-types.js';
import type {
  AmbientLightLevel,
  GridStyleConfig,
  MacroRevealShape,
  MapCellOverrideRecord,
  MapLightShape,
  MapLightSourceRecord,
  MapLightType,
  MapPinType,
  MapPinViewRecord,
  MapRecord,
  MapRoomPoint,
  MapRoomRecord,
  MapTokenRecord,
  MapType,
  MapVehicleTokenRecord,
  MapWallKind,
  MapWallRecord,
  OccupationMode,
  Stage3SupplementPayload,
  TerrainDifficultyLevel,
  TurnParticipantRecord,
  TurnTrackerRecord,
} from '../../shared/etapa3-types.js';
import type { AdventureSyncScope } from '../../shared/etapa4-types.js';
import type { VisibilityScope } from '../../shared/types.js';
import {
  canViewEntity,
  getCampaignMemberRole,
  isCampaignGm,
  requireAuth,
} from '../auth.js';
import type { RpgDeskDatabase } from '../db.js';
import { syncEntityGrants } from './adventures.js';

interface EnrichedCreatureCombatMeta {
  effectiveMovementMeters: number;
  hpCurrent: number | null;
  hpMax: number | null;
  dexScore: number;
  initiativeBonus: number;
  hasExplicitInitiativeStat: boolean;
  isMovementLocked: boolean;
  movementLockTitle: string | null;
  carryingLitTorch: boolean;
  torchBrightMeters: number;
  torchDimMeters: number;
}

function buildCreatureCombatMetaMap(
  db: RpgDeskDatabase,
  adventureId: string
): Map<string, EnrichedCreatureCombatMeta> {
  const fields = db.sqlite
    .prepare(
      'SELECT id, field_key, field_type, default_value, is_movement_stat, is_hp_stat, is_initiative_stat FROM adventure_sheet_fields WHERE adventure_id = ?'
    )
    .all(adventureId) as Array<{
    id: string;
    field_key: string;
    field_type: string;
    default_value: string;
    is_movement_stat: number;
    is_hp_stat: number;
    is_initiative_stat: number;
  }>;

  const movField =
    fields.find((f) => Boolean(f.is_movement_stat)) ??
    fields.find((f) => f.field_key.toLowerCase() === 'mov');
  const hpField =
    fields.find((f) => Boolean(f.is_hp_stat)) ??
    fields.find((f) => f.field_key.toLowerCase() === 'pv');
  const initField = fields.find((f) => Boolean(f.is_initiative_stat));
  const dexField = fields.find((f) => f.field_key.toLowerCase() === 'des');

  const creatures = db.sqlite
    .prepare('SELECT id FROM creatures WHERE adventure_id = ?')
    .all(adventureId) as Array<{ id: string }>;

  const valRows = db.sqlite
    .prepare(
      `SELECT cfv.creature_id, cfv.field_id, cfv.value_json
       FROM creature_field_values cfv
       JOIN creatures c ON c.id = cfv.creature_id
       WHERE c.adventure_id = ?`
    )
    .all(adventureId) as Array<{ creature_id: string; field_id: string; value_json: string }>;

  const valsByCreature = new Map<string, Map<string, SheetFieldValueJson>>();
  for (const r of valRows) {
    let m = valsByCreature.get(r.creature_id);
    if (!m) {
      m = new Map();
      valsByCreature.set(r.creature_id, m);
    }
    m.set(r.field_id, JSON.parse(r.value_json) as SheetFieldValueJson);
  }

  const effRows = db.sqlite
    .prepare(
      "SELECT target_id, stat_modifiers FROM active_effects WHERE adventure_id = ? AND target_type = 'creature' AND status = 'active'"
    )
    .all(adventureId) as Array<{ target_id: string; stat_modifiers: string }>;

  const effectsByCreature = new Map<string, StatModifierRule[]>();
  for (const e of effRows) {
    const rules = JSON.parse(e.stat_modifiers || '[]') as StatModifierRule[];
    const prev = effectsByCreature.get(e.target_id) ?? [];
    prev.push(...rules);
    effectsByCreature.set(e.target_id, prev);
  }

  const lockRows = db.sqlite
    .prepare(
      "SELECT creature_id, title FROM turn_locks WHERE adventure_id = ? AND status = 'active' AND locks_map_movement = 1"
    )
    .all(adventureId) as Array<{ creature_id: string; title: string }>;
  const lockByCreature = new Map<string, string>();
  for (const lk of lockRows) {
    if (!lockByCreature.has(lk.creature_id)) {
      lockByCreature.set(lk.creature_id, lk.title);
    }
  }

  const itemRows = db.sqlite
    .prepare(
      "SELECT container_creature_id, light_config FROM items WHERE adventure_id = ? AND container_type = 'creature' AND is_light_source = 1"
    )
    .all(adventureId) as Array<{ container_creature_id: string | null; light_config: string | null }>;

  const torchByCreature = new Map<string, { bright: number; dim: number }>();
  for (const it of itemRows) {
    if (!it.container_creature_id || !it.light_config) continue;
    const cfg = JSON.parse(it.light_config) as LightSourceConfig;
    if (!cfg.isLit) continue;
    const cur = torchByCreature.get(it.container_creature_id) ?? { bright: 0, dim: 0 };
    torchByCreature.set(it.container_creature_id, {
      bright: Math.max(cur.bright, Number(cfg.brightMeters ?? 6)),
      dim: Math.max(cur.dim, Number(cfg.dimMeters ?? 9)),
    });
  }

  const out = new Map<string, EnrichedCreatureCombatMeta>();
  const movKey = movField?.field_key.toLowerCase() ?? 'mov';

  for (const c of creatures) {
    const cVals = valsByCreature.get(c.id);

    let baseMov = 9;
    if (movField) {
      const v = cVals?.get(movField.id) ?? (JSON.parse(movField.default_value) as SheetFieldValueJson);
      if ('value' in v) baseMov = Number(v.value) || 9;
      else if ('cached_value' in v) baseMov = Number(v.cached_value) || 9;
    }

    const statRules = effectsByCreature.get(c.id) ?? [];
    let effectiveMov = baseMov;
    for (const r of statRules) {
      if (r.fieldKey.toLowerCase() === movKey) {
        if (r.op === 'set') effectiveMov = r.value;
        else effectiveMov += r.value;
      }
    }
    effectiveMov = Math.max(1.5, effectiveMov);

    let hpCurrent: number | null = null;
    let hpMax: number | null = null;
    if (hpField) {
      const hv = cVals?.get(hpField.id) ?? (JSON.parse(hpField.default_value) as SheetFieldValueJson);
      if ('current' in hv && 'max' in hv) {
        hpCurrent = Number(hv.current);
        hpMax = Number(hv.max);
      } else if ('value' in hv) {
        hpCurrent = Number(hv.value);
        hpMax = Number(hv.value);
      }
    }

    let dexScore = 10;
    if (dexField) {
      const dv = cVals?.get(dexField.id) ?? (JSON.parse(dexField.default_value) as SheetFieldValueJson);
      if ('value' in dv) dexScore = Number(dv.value) || 10;
    }

    let initiativeBonus = Math.floor((dexScore - 10) / 2);
    let hasExplicitInitiativeStat = false;
    if (initField) {
      hasExplicitInitiativeStat = true;
      const iv = cVals?.get(initField.id) ?? (JSON.parse(initField.default_value) as SheetFieldValueJson);
      if ('value' in iv) initiativeBonus = Number(iv.value) || 0;
      else if ('cached_value' in iv) initiativeBonus = Number(iv.cached_value) || 0;
    }

    const lockTitle = lockByCreature.get(c.id) ?? null;
    const torch = torchByCreature.get(c.id);

    out.set(c.id, {
      effectiveMovementMeters: effectiveMov,
      hpCurrent,
      hpMax,
      dexScore,
      initiativeBonus,
      hasExplicitInitiativeStat,
      isMovementLocked: Boolean(lockTitle),
      movementLockTitle: lockTitle,
      carryingLitTorch: Boolean(torch),
      torchBrightMeters: torch?.bright ?? 0,
      torchDimMeters: torch?.dim ?? 0,
    });
  }

  return out;
}

export function registerMapsAndCombatRoutes(
  app: FastifyInstance,
  db: RpgDeskDatabase,
  io: SocketIOServer
) {
  function emitAdventureSync(
    adventureId: string,
    scopes: AdventureSyncScope[] = ['stage3']
  ) {
    io.to(`adventure:${adventureId}`).emit('adventure:sync', { adventureId, scopes });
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

  function canUserViewMap(
    campaignId: string,
    mapRow: Record<string, unknown>,
    userId: string,
    isGm: boolean
  ): boolean {
    if (isGm) return true;
    if (Boolean(mapRow.is_active_scene)) return true;
    const scope = String(mapRow.visibility_scope) as VisibilityScope;
    if (scope === 'public') return Boolean(getCampaignMemberRole(db, campaignId, userId));
    if (scope === 'restricted') {
      const g = db.sqlite
        .prepare('SELECT 1 FROM map_visibility_grants WHERE map_id = ? AND user_id = ?')
        .get(String(mapRow.id), userId);
      return Boolean(g);
    }
    return false;
  }

  function loadMapGeometryBundle(
    mapRow: Record<string, unknown>,
    combatMeta: Map<string, EnrichedCreatureCombatMeta>,
    viewerIsGm = true
  ) {
    const mapId = String(mapRow.id);
    const metersPerCell = Math.max(0.5, Number(mapRow.meters_per_cell ?? 1.5));

    const cellRows = db.sqlite
      .prepare(
        `SELECT o.*, e.name AS env_name
         FROM map_cell_overrides o
         LEFT JOIN environment_states e ON e.id = o.environment_state_id
         WHERE o.map_id = ?`
      )
      .all(mapId) as Array<Record<string, unknown>>;

    const cellOverrides: MapCellOverrideRecord[] = cellRows.map((c) => {
      const rawLevel = Number(c.movement_cost_level ?? 0);
      const movementCostLevel = (
        [-1, 0, 1, 2].includes(rawLevel) ? rawLevel : 0
      ) as TerrainDifficultyLevel;
      return {
        id: String(c.id),
        mapId,
        cellX: Number(c.cell_x),
        cellY: Number(c.cell_y),
        isBlocked: Boolean(c.is_blocked),
        blocksLight: Boolean(c.blocks_light),
        movementCostLevel,
        customCostMultiplier:
          c.custom_cost_multiplier !== null && c.custom_cost_multiplier !== undefined
            ? Number(c.custom_cost_multiplier)
            : null,
        environmentStateId: c.environment_state_id ? String(c.environment_state_id) : null,
        environmentName: c.env_name ? String(c.env_name) : null,
        notes: c.notes ? String(c.notes) : null,
      };
    });

    const wallRows = db.sqlite
      .prepare('SELECT * FROM map_walls WHERE map_id = ? ORDER BY created_at ASC')
      .all(mapId) as Array<Record<string, unknown>>;

    const walls: MapWallRecord[] = wallRows.map((w) => {
      const isDoor = Boolean(w.is_door);
      const rawKind = w.wall_kind ? String(w.wall_kind) : isDoor ? 'door' : 'wall';
      const wallKind = (
        ['wall', 'passable_wall', 'door', 'window'].includes(rawKind) ? rawKind : 'wall'
      ) as MapWallKind;
      const rawPen =
        w.movement_penalty_meters !== null && w.movement_penalty_meters !== undefined
          ? Number(w.movement_penalty_meters)
          : defaultWallMovementPenaltyMeters(wallKind);
      const defMaxHp = defaultWallMaxHp(wallKind);
      const hpMax = Math.max(
        1,
        w.hp_max !== null && w.hp_max !== undefined ? Number(w.hp_max) : defMaxHp
      );
      const hpCurrent = Math.max(
        0,
        Math.min(
          hpMax,
          w.hp_current !== null && w.hp_current !== undefined ? Number(w.hp_current) : hpMax
        )
      );
      return {
        id: String(w.id),
        mapId,
        wallKind,
        x1: Number(w.x1),
        y1: Number(w.y1),
        x2: Number(w.x2),
        y2: Number(w.y2),
        blocksLight: Boolean(w.blocks_light),
        blocksMovement: Boolean(w.blocks_movement),
        isDoor: isDoor || wallKind === 'door',
        isOpen: Boolean(w.is_open),
        isLocked: Boolean(w.is_locked),
        lockDc:
          w.lock_dc !== null && w.lock_dc !== undefined ? Number(w.lock_dc) : null,
        hpCurrent,
        hpMax,
        movementPenaltyMeters: Number.isFinite(rawPen) ? rawPen : defaultWallMovementPenaltyMeters(wallKind),
      };
    });

    const roomRows = db.sqlite
      .prepare(
        `SELECT r.*, e.name AS env_name
         FROM map_rooms r
         LEFT JOIN environment_states e ON e.id = r.environment_state_id
         WHERE r.map_id = ?
         ORDER BY r.created_at ASC`
      )
      .all(mapId) as Array<Record<string, unknown>>;

    const allRooms: MapRoomRecord[] = roomRows.map((r) => ({
      id: String(r.id),
      mapId,
      adventureId: String(r.adventure_id),
      name: String(r.name),
      description: String(r.description ?? ''),
      color: String(r.color ?? '#d97706'),
      polygonPoints: JSON.parse(String(r.polygon_points ?? '[]')) as MapRoomPoint[],
      environmentStateId: r.environment_state_id ? String(r.environment_state_id) : null,
      environmentName: r.env_name ? String(r.env_name) : null,
      visibilityScope: (r.visibility_scope === 'gm_only' ? 'gm_only' : 'public') as VisibilityScope,
      createdAt: String(r.created_at),
    }));

    const visibleRooms = viewerIsGm
      ? allRooms
      : allRooms.filter((rm) => rm.visibilityScope === 'public');

    const tokenRows = db.sqlite
      .prepare(
        `SELECT t.*, c.name AS creature_name, c.kind AS creature_kind, c.avatar_url,
                c.owner_user_id, c.controller_user_id, c.size_category, c.senses
         FROM map_tokens t
         JOIN creatures c ON c.id = t.creature_id
         WHERE t.map_id = ?
         ORDER BY t.created_at ASC`
      )
      .all(mapId) as Array<Record<string, unknown>>;

    const ridersByMount = new Map<string, string[]>();
    for (const tr of tokenRows) {
      if (tr.mounted_on_token_id) {
        const mid = String(tr.mounted_on_token_id);
        const list = ridersByMount.get(mid) ?? [];
        list.push(String(tr.id));
        ridersByMount.set(mid, list);
      }
    }

    const tokens: MapTokenRecord[] = tokenRows.map((tr) => {
      const cid = String(tr.creature_id);
      const meta = combatMeta.get(cid);
      const senses = JSON.parse(
        String(tr.senses ?? '{"normalMeters":18,"infravisionMeters":0}')
      ) as CreatureSenses;
      const xCell = Number(tr.x_cell);
      const yCell = Number(tr.y_cell);
      const footprint = Number(tr.size_footprint);
      const half = footprint < 1 ? 0.25 : footprint / 2;
      const roomHit = resolvePointRoom(xCell + half, yCell + half, visibleRooms);

      return {
        id: String(tr.id),
        mapId,
        creatureId: cid,
        creatureName: String(tr.creature_name),
        creatureKind: tr.creature_kind as MapTokenRecord['creatureKind'],
        avatarUrl: tr.avatar_url ? String(tr.avatar_url) : null,
        ownerUserId: tr.owner_user_id ? String(tr.owner_user_id) : null,
        controllerUserId: tr.controller_user_id ? String(tr.controller_user_id) : null,
        sizeCategory: tr.size_category as CreatureSizeCategory,
        senses,
        effectiveMovementMeters: meta?.effectiveMovementMeters ?? 9,
        hpCurrent: meta?.hpCurrent ?? null,
        hpMax: meta?.hpMax ?? null,
        isMovementLocked: meta?.isMovementLocked ?? false,
        movementLockTitle: meta?.movementLockTitle ?? null,
        carryingLitTorch: meta?.carryingLitTorch ?? false,
        torchBrightMeters: meta?.torchBrightMeters ?? 0,
        torchDimMeters: meta?.torchDimMeters ?? 0,
        xCell,
        yCell,
        sizeFootprint: footprint,
        mountedOnTokenId: tr.mounted_on_token_id ? String(tr.mounted_on_token_id) : null,
        riderTokenIds: ridersByMount.get(String(tr.id)) ?? [],
        isHidden: Boolean(tr.is_hidden),
        elevation: Number(tr.elevation ?? 0),
        currentRoomId: roomHit?.id ?? null,
        currentRoomName: roomHit?.name ?? null,
        currentRoomColor: roomHit?.color ?? null,
      };
    });

    const mvRows = db.sqlite
      .prepare(
        `SELECT mv.*, v.name AS vehicle_name, v.vehicle_kind, v.propulsion_type,
                v.image_url, v.hull_hp_current, v.hull_hp_max, v.base_movement_meters,
                v.min_pullers, v.helm_user_id
         FROM map_vehicles mv
         JOIN vehicles v ON v.id = mv.vehicle_id
         WHERE mv.map_id = ?
         ORDER BY mv.created_at ASC`
      )
      .all(mapId) as Array<Record<string, unknown>>;

    const mapVehicles: MapVehicleTokenRecord[] = mvRows.map((mv) => {
      const vid = String(mv.vehicle_id);
      const memRows = db.sqlite
        .prepare('SELECT creature_id, member_role FROM vehicle_members WHERE vehicle_id = ?')
        .all(vid) as Array<{ creature_id: string; member_role: string }>;

      const pullerIds = memRows
        .filter((m) => m.member_role === 'puller')
        .map((m) => m.creature_id);
      const passengerIds = memRows
        .filter((m) => m.member_role !== 'puller')
        .map((m) => m.creature_id);

      const propType = String(mv.propulsion_type) as VehiclePropulsionType;
      const baseMov = Number(mv.base_movement_meters ?? 12);
      const minPullers = Number(mv.min_pullers ?? 1);

      let canMove = true;
      let effMov = baseMov;
      if (propType === 'draft') {
        if (pullerIds.length < minPullers) {
          canMove = false;
          effMov = 0;
        } else {
          const pullerMovs = pullerIds.map(
            (pid) => combatMeta.get(pid)?.effectiveMovementMeters ?? 12
          );
          effMov = Math.min(baseMov, ...pullerMovs);
        }
      }
      if (Number(mv.hull_hp_current ?? 1) <= 0) {
        canMove = false;
        effMov = 0;
      }

      const vx = Number(mv.x_cell);
      const vy = Number(mv.y_cell);
      const vFoot = Number(mv.size_footprint ?? 2);
      const vHalf = vFoot / 2;
      const vRoom = resolvePointRoom(vx + vHalf, vy + vHalf, visibleRooms);

      return {
        id: String(mv.id),
        mapId,
        vehicleId: vid,
        vehicleName: String(mv.vehicle_name),
        vehicleKind: String(mv.vehicle_kind) as VehicleKind,
        propulsionType: propType,
        imageUrl: mv.image_url ? String(mv.image_url) : null,
        hullHpCurrent: Number(mv.hull_hp_current ?? 40),
        hullHpMax: Number(mv.hull_hp_max ?? 40),
        effectiveMovementMeters: effMov,
        canMoveUnderOwnOrDraftPower: canMove,
        helmUserId: mv.helm_user_id ? String(mv.helm_user_id) : null,
        pullerCreatureIds: pullerIds,
        passengerCreatureIds: passengerIds,
        xCell: vx,
        yCell: vy,
        sizeFootprint: vFoot,
        isHidden: Boolean(mv.is_hidden),
        currentRoomId: vRoom?.id ?? null,
        currentRoomName: vRoom?.name ?? null,
      };
    });

    const lightRows = db.sqlite
      .prepare('SELECT * FROM map_light_sources WHERE map_id = ? ORDER BY created_at ASC')
      .all(mapId) as Array<Record<string, unknown>>;

    const tokenById = new Map(tokens.map((t) => [t.id, t]));
    const mapVehicleById = new Map(mapVehicles.map((mv) => [mv.id, mv]));
    const lights: MapLightSourceRecord[] = lightRows.map((lr) => {
      const attachedTok = lr.attached_token_id
        ? tokenById.get(String(lr.attached_token_id))
        : undefined;
      const attachedVeh = lr.attached_vehicle_id
        ? mapVehicleById.get(String(lr.attached_vehicle_id))
        : undefined;
      const tokHalf = attachedTok
        ? attachedTok.sizeFootprint < 1
          ? 0.25
          : attachedTok.sizeFootprint / 2
        : 0;
      const vehHalf = attachedVeh ? attachedVeh.sizeFootprint / 2 : 0;

      const rawShape = String(lr.shape ?? 'radial');
      const shape: MapLightShape =
        rawShape === 'cone' || rawShape === 'beam' ? rawShape : 'radial';
      const rawType = String(lr.light_type ?? 'torch');
      const lightType: MapLightType = [
        'torch',
        'oil_lamp',
        'lantern_bullseye',
        'headlight',
        'spotlight',
        'beam',
        'candle',
        'custom',
      ].includes(rawType)
        ? (rawType as MapLightType)
        : 'torch';

      return {
        id: String(lr.id),
        mapId,
        attachedTokenId: lr.attached_token_id ? String(lr.attached_token_id) : null,
        attachedVehicleId: lr.attached_vehicle_id ? String(lr.attached_vehicle_id) : null,
        attachedItemId: lr.attached_item_id ? String(lr.attached_item_id) : null,
        label: String(lr.label ?? 'Fonte de Luz'),
        lightType,
        shape,
        directionDeg: Number(lr.direction_deg ?? 0),
        coneAngleDeg: Number(lr.cone_angle_deg ?? (shape === 'cone' ? 60 : 360)),
        beamWidthCells: Number(lr.beam_width_cells ?? 1.2),
        xCell: attachedTok
          ? attachedTok.xCell + tokHalf
          : attachedVeh
            ? attachedVeh.xCell + vehHalf
            : lr.x_cell !== null
              ? Number(lr.x_cell)
              : null,
        yCell: attachedTok
          ? attachedTok.yCell + tokHalf
          : attachedVeh
            ? attachedVeh.yCell + vehHalf
            : lr.y_cell !== null
              ? Number(lr.y_cell)
              : null,
        brightRadiusCells: Number(lr.bright_radius_cells),
        dimRadiusCells: Number(lr.dim_radius_cells),
        color: String(lr.color ?? '#fbbf24'),
        effectId: lr.effect_id ? String(lr.effect_id) : null,
        isActive: Boolean(lr.is_active),
      };
    });

    // Combine explicit map lights + carried lit torches on non-hidden tokens for visibility calculation!
    const effectiveVisibilityLights: VisibilityLightInput[] = [];
    for (const l of lights) {
      if (l.isActive && l.xCell !== null && l.yCell !== null) {
        effectiveVisibilityLights.push({
          xCell: l.xCell,
          yCell: l.yCell,
          brightRadiusCells: l.brightRadiusCells,
          dimRadiusCells: l.dimRadiusCells,
          shape: l.shape,
          directionDeg: l.directionDeg,
          coneAngleDeg: l.coneAngleDeg,
          beamWidthCells: l.beamWidthCells,
        });
      }
    }
    for (const t of tokens) {
      if (t.carryingLitTorch && !t.isHidden) {
        const half = t.sizeFootprint < 1 ? 0.25 : t.sizeFootprint / 2;
        effectiveVisibilityLights.push({
          xCell: t.xCell + half,
          yCell: t.yCell + half,
          brightRadiusCells: t.torchBrightMeters / metersPerCell,
          dimRadiusCells: t.torchDimMeters / metersPerCell,
        });
      }
    }

    return {
      cellOverrides,
      walls,
      allRooms,
      rooms: visibleRooms,
      tokens,
      mapVehicles,
      lights,
      effectiveVisibilityLights,
    };
  }

  /**
   * Recomputes and persists Spatial Memory (`map_explored_cells`) for active campaign players on a tactical map.
   */
  function syncTacticalMapExploredCells(
    mapRow: Record<string, unknown>,
    campaignId: string,
    adventureId: string
  ): Map<string, { states: Uint8Array; exploredIndices: number[] }> {
    const resultByUser = new Map<string, { states: Uint8Array; exploredIndices: number[] }>();
    if (String(mapRow.map_type) !== 'tactical') return resultByUser;

    const mapId = String(mapRow.id);
    const gridCols = Math.max(1, Number(mapRow.grid_cols ?? 24));
    const gridRows = Math.max(1, Number(mapRow.grid_rows ?? 16));
    const metersPerCell = Math.max(0.5, Number(mapRow.meters_per_cell ?? 1.5));
    const ambientLight = String(mapRow.ambient_light ?? 'bright') as AmbientLightLevel;

    const combatMeta = buildCreatureCombatMetaMap(db, adventureId);
    const bundle = loadMapGeometryBundle(mapRow, combatMeta);

    const playerRows = db.sqlite
      .prepare(
        "SELECT user_id FROM campaign_members WHERE campaign_id = ? AND status = 'active'"
      )
      .all(campaignId) as Array<{ user_id: string }>;

    const expRows = db.sqlite
      .prepare('SELECT user_id, explored_cells FROM map_explored_cells WHERE map_id = ?')
      .all(mapId) as Array<{ user_id: string; explored_cells: string }>;
    const prevExploredMap = new Map<string, number[]>(
      expRows.map((r) => [r.user_id, JSON.parse(r.explored_cells || '[]') as number[]])
    );

    const upsertExplored = db.sqlite.prepare(`
      INSERT INTO map_explored_cells (id, map_id, user_id, explored_cells, updated_at)
      VALUES (?, ?, ?, ?, datetime('now'))
      ON CONFLICT(map_id, user_id) DO UPDATE
      SET explored_cells = excluded.explored_cells, updated_at = datetime('now')
    `);

    for (const pr of playerRows) {
      const uid = pr.user_id;
      const observers: VisibilityObserverInput[] = bundle.tokens
        .filter((t) => t.controllerUserId === uid || t.ownerUserId === uid)
        .map((t) => ({
          xCell: t.xCell,
          yCell: t.yCell,
          sizeFootprint: t.sizeFootprint,
          normalMeters: t.senses.normalMeters ?? 18,
          infravisionMeters: t.senses.infravisionMeters ?? 0,
        }));

      const prev = prevExploredMap.get(uid) ?? [];
      const vis = computeVisibilityGrid({
        gridCols,
        gridRows,
        metersPerCell,
        ambientLight,
        observers,
        lights: bundle.effectiveVisibilityLights,
        cellOverrides: bundle.cellOverrides,
        walls: bundle.walls,
        previouslyExplored: prev,
      });

      if (vis.updatedExploredIndices.length !== prev.length) {
        upsertExplored.run(
          crypto.randomUUID(),
          mapId,
          uid,
          JSON.stringify(vis.updatedExploredIndices)
        );
      }

      resultByUser.set(uid, {
        states: vis.states,
        exploredIndices: vis.updatedExploredIndices,
      });
    }

    return resultByUser;
  }

  // ==========================================================================
  // 1. Consolidated Stage 3 Workspace Query (Sanitized Fog-of-War per Viewer!)
  // ==========================================================================
  app.get('/api/adventures/:adventureId/stage3', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const adventureId = String((req.params as { adventureId: string }).adventureId);
    const adv = getAdventureRow(adventureId);
    if (!adv) return reply.code(404).send({ error: 'Aventura não encontrada.' });

    const myRole = getCampaignMemberRole(db, adv.campaign_id, user.id);
    if (!myRole) return reply.code(403).send({ error: 'Sem acesso a esta aventura.' });
    const isGm = isCampaignGm(db, adv.campaign_id, user.id);

    const combatMeta = buildCreatureCombatMetaMap(db, adventureId);

    // Map visibility grants
    const mapGrantRows = db.sqlite
      .prepare(
        `SELECT mvg.map_id, mvg.user_id
         FROM map_visibility_grants mvg
         JOIN maps m ON m.id = mvg.map_id
         WHERE m.adventure_id = ?`
      )
      .all(adventureId) as Array<{ map_id: string; user_id: string }>;
    const mapGrants = new Map<string, string[]>();
    for (const g of mapGrantRows) {
      const list = mapGrants.get(g.map_id) ?? [];
      list.push(g.user_id);
      mapGrants.set(g.map_id, list);
    }

    const mapRows = db.sqlite
      .prepare('SELECT * FROM maps WHERE adventure_id = ? ORDER BY is_active_scene DESC, created_at ASC')
      .all(adventureId) as Array<Record<string, unknown>>;

    const visibleMapRows = mapRows.filter((m) =>
      canUserViewMap(adv.campaign_id, m, user.id, isGm)
    );

    const maps: MapRecord[] = visibleMapRows.map((m) => ({
      id: String(m.id),
      adventureId,
      name: String(m.name),
      mapType: m.map_type as MapType,
      imageUrl: m.image_url ? String(m.image_url) : null,
      widthPx: Number(m.width_px),
      heightPx: Number(m.height_px),
      gridSizePx: Number(m.grid_size_px),
      gridOffsetXPx: Number(m.grid_offset_x_px ?? 0),
      gridOffsetYPx: Number(m.grid_offset_y_px ?? 0),
      gridCols: Number(m.grid_cols ?? 24),
      gridRows: Number(m.grid_rows ?? 16),
      gridStyle: JSON.parse(
        String(m.grid_style ?? '{"color":"#f59e0b","opacity":0.32,"visible":true}')
      ) as GridStyleConfig,
      metersPerCell: Number(m.meters_per_cell ?? 1.5),
      occupationMode: m.occupation_mode as OccupationMode,
      ambientLight: m.ambient_light as AmbientLightLevel,
      isActiveScene: Boolean(m.is_active_scene),
      visibilityScope: m.visibility_scope as VisibilityScope,
      grantedUserIds: isGm ? (mapGrants.get(String(m.id)) ?? []) : [],
      createdAt: String(m.created_at),
    }));

    const activeSceneMapId =
      maps.find((m) => m.isActiveScene)?.id ?? maps[0]?.id ?? null;

    // Macro Knowledge per Map & User
    const macroKnowledgeByMapAndUser: Record<string, Record<string, MacroRevealShape[]>> = {};
    for (const m of maps) {
      if (m.mapType !== 'macro') continue;
      const rows = db.sqlite
        .prepare('SELECT user_id, revealed_shapes FROM map_macro_knowledge WHERE map_id = ?')
        .all(m.id) as Array<{ user_id: string; revealed_shapes: string }>;
      const byUser: Record<string, MacroRevealShape[]> = {};
      for (const r of rows) {
        if (isGm || r.user_id === user.id) {
          byUser[r.user_id] = JSON.parse(r.revealed_shapes || '[]') as MacroRevealShape[];
        }
      }
      macroKnowledgeByMapAndUser[m.id] = byUser;
    }

    // Entity grants for pins
    const pinGrantRows = db.sqlite
      .prepare(
        "SELECT entity_id, user_id FROM entity_visibility_grants WHERE adventure_id = ? AND entity_type = 'map_pin'"
      )
      .all(adventureId) as Array<{ entity_id: string; user_id: string }>;
    const pinGrantsMap = new Map<string, string[]>();
    for (const g of pinGrantRows) {
      const arr = pinGrantsMap.get(g.entity_id) ?? [];
      arr.push(g.user_id);
      pinGrantsMap.set(g.entity_id, arr);
    }

    // Tactical Maps Geometry, Spatial Memory & Fog-Sanitized Tokens
    const cellOverridesByMap: Record<string, MapCellOverrideRecord[]> = {};
    const wallsByMap: Record<string, MapWallRecord[]> = {};
    const roomsByMap: Record<string, MapRoomRecord[]> = {};
    const tokensByMap: Record<string, MapTokenRecord[]> = {};
    const vehiclesByMap: Record<string, MapVehicleTokenRecord[]> = {};
    const lightsByMap: Record<string, MapLightSourceRecord[]> = {};
    const exploredCellsByMapAndUser: Record<string, Record<string, number[]>> = {};

    for (const mRow of visibleMapRows) {
      const mapId = String(mRow.id);
      if (String(mRow.map_type) !== 'tactical') continue;

      const bundle = loadMapGeometryBundle(mRow, combatMeta, isGm);
      const visByUser = syncTacticalMapExploredCells(mRow, adv.campaign_id, adventureId);

      const gridCols = Math.max(1, Number(mRow.grid_cols ?? 24));
      const gridRows = Math.max(1, Number(mRow.grid_rows ?? 16));

      if (isGm) {
        cellOverridesByMap[mapId] = bundle.cellOverrides;
        wallsByMap[mapId] = bundle.walls;
        roomsByMap[mapId] = bundle.rooms;
        tokensByMap[mapId] = bundle.tokens;
        vehiclesByMap[mapId] = bundle.mapVehicles;
        lightsByMap[mapId] = bundle.lights;

        const byUser: Record<string, number[]> = {};
        for (const [uid, v] of visByUser.entries()) {
          byUser[uid] = v.exploredIndices;
        }
        exploredCellsByMapAndUser[mapId] = byUser;
      } else {
        const myVis = visByUser.get(user.id);
        const myStates = myVis?.states ?? new Uint8Array(gridCols * gridRows);

        // Sanitize cell overrides (hide private GM notes on cells)
        cellOverridesByMap[mapId] = bundle.cellOverrides.map((c) => ({
          ...c,
          notes: null,
        }));
        wallsByMap[mapId] = bundle.walls;
        roomsByMap[mapId] = bundle.rooms;
        lightsByMap[mapId] = bundle.lights.filter((l) => l.isActive);

        // Anti-Cheat Fog-of-War: NEVER send hidden tokens or out-of-sight enemy tokens to players!
        tokensByMap[mapId] = bundle.tokens.filter((t) => {
          if (t.isHidden) return false;
          if (t.controllerUserId === user.id || t.ownerUserId === user.id) return true;
          return isTokenCurrentlyVisible(t, myStates, gridCols, gridRows);
        });

        vehiclesByMap[mapId] = bundle.mapVehicles.filter((mv) => {
          if (mv.isHidden) return false;
          if (mv.helmUserId === user.id) return true;
          return isTokenCurrentlyVisible(mv, myStates, gridCols, gridRows);
        });

        exploredCellsByMapAndUser[mapId] = {
          [user.id]: myVis?.exploredIndices ?? [],
        };
      }
    }

    // Pins (filtered by visibilityScope AND macro fog for non-GM players!)
    const pinRows = db.sqlite
      .prepare(
        `SELECT p.*, lm.name AS linked_map_name, m.map_type AS host_map_type
         FROM map_pins p
         LEFT JOIN maps lm ON lm.id = p.linked_map_id
         LEFT JOIN maps m ON m.id = p.map_id
         WHERE p.adventure_id = ?
         ORDER BY p.created_at ASC`
      )
      .all(adventureId) as Array<Record<string, unknown>>;

    const pins: MapPinViewRecord[] = pinRows
      .filter((p) => {
        if (
          !canViewEntity(
            db,
            adv.campaign_id,
            'map_pin',
            String(p.id),
            p.visibility_scope as VisibilityScope,
            user.id
          )
        ) {
          return false;
        }
        if (!isGm && p.map_id && String(p.host_map_type) === 'macro') {
          const myShapes =
            macroKnowledgeByMapAndUser[String(p.map_id)]?.[user.id] ?? [];
          if (!isMacroPointRevealed(Number(p.x_pct), Number(p.y_pct), myShapes)) {
            return false;
          }
        }
        return true;
      })
      .map((p) => ({
        id: String(p.id),
        adventureId,
        mapId: p.map_id ? String(p.map_id) : null,
        title: String(p.title),
        description: String(p.description ?? ''),
        pinType: p.pin_type as MapPinType,
        xPct: Number(p.x_pct),
        yPct: Number(p.y_pct),
        icon: String(p.icon ?? 'pin'),
        color: String(p.color ?? '#f59e0b'),
        linkedMapId: p.linked_map_id ? String(p.linked_map_id) : null,
        linkedMapName: p.linked_map_name ? String(p.linked_map_name) : null,
        visibilityScope: p.visibility_scope as VisibilityScope,
        grantedUserIds: isGm ? (pinGrantsMap.get(String(p.id)) ?? []) : [],
        createdAt: String(p.created_at),
      }));

    // Active Initiative Turn Tracker
    const trackerRow = db.sqlite
      .prepare(
        'SELECT * FROM turn_trackers WHERE adventure_id = ? AND is_active = 1 ORDER BY created_at DESC LIMIT 1'
      )
      .get(adventureId) as Record<string, unknown> | undefined;

    let activeTurnTracker: TurnTrackerRecord | null = null;
    if (trackerRow) {
      const tid = String(trackerRow.id);
      const partRows = db.sqlite
        .prepare(
          `SELECT tp.*, c.name AS creature_name, c.kind AS creature_kind, c.avatar_url, c.visibility_scope
           FROM turn_participants tp
           JOIN creatures c ON c.id = tp.creature_id
           WHERE tp.tracker_id = ?
           ORDER BY tp.sort_order ASC`
        )
        .all(tid) as Array<Record<string, unknown>>;

      const visibleParts: TurnParticipantRecord[] = partRows
        .filter((pr) =>
          canViewEntity(
            db,
            adv.campaign_id,
            'creature',
            String(pr.creature_id),
            pr.visibility_scope as VisibilityScope,
            user.id
          )
        )
        .map((pr) => ({
          id: String(pr.id),
          trackerId: tid,
          creatureId: String(pr.creature_id),
          creatureName: String(pr.creature_name),
          creatureKind: pr.creature_kind as TurnParticipantRecord['creatureKind'],
          avatarUrl: pr.avatar_url ? String(pr.avatar_url) : null,
          initiativeScore: Number(pr.initiative_score),
          sortOrder: Number(pr.sort_order),
          hasActed: Boolean(pr.has_acted),
        }));

      activeTurnTracker = {
        id: tid,
        adventureId,
        sessionId: trackerRow.session_id ? String(trackerRow.session_id) : null,
        mapId: trackerRow.map_id ? String(trackerRow.map_id) : null,
        roundNumber: Number(trackerRow.round_number ?? 1),
        currentTurnIndex: Math.min(
          Math.max(0, Number(trackerRow.current_turn_index ?? 0)),
          Math.max(0, visibleParts.length - 1)
        ),
        isActive: true,
        participants: visibleParts,
      };
    }

    const payload: Stage3SupplementPayload = {
      maps,
      activeSceneMapId,
      pins,
      cellOverridesByMap,
      wallsByMap,
      roomsByMap,
      tokensByMap,
      vehiclesByMap,
      lightsByMap,
      macroKnowledgeByMapAndUser,
      exploredCellsByMapAndUser,
      activeTurnTracker,
    };

    return payload;
  });

  // ==========================================================================
  // 2. Maps CRUD & Grid Calibrator
  // ==========================================================================
  app.post('/api/adventures/:adventureId/maps', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const adventureId = String((req.params as { adventureId: string }).adventureId);
    const adv = getAdventureRow(adventureId);
    if (!adv || !isCampaignGm(db, adv.campaign_id, user.id)) {
      return reply.code(403).send({ error: 'Apenas o Mestre cria mapas na aventura.' });
    }

    const schema = z.object({
      name: z.string().trim().min(1).max(100),
      mapType: z.enum(['macro', 'tactical']).default('tactical'),
      imageUrl: z.string().trim().max(500).nullable().optional(),
      widthPx: z.number().int().min(200).max(12000).optional(),
      heightPx: z.number().int().min(200).max(12000).optional(),
      gridSizePx: z.number().min(16).max(400).default(60),
      gridOffsetXPx: z.number().min(-400).max(400).default(0),
      gridOffsetYPx: z.number().min(-400).max(400).default(0),
      metersPerCell: z.number().min(0.5).max(100).default(1.5),
      occupationMode: z.enum(['blocked', 'free']).default('blocked'),
      ambientLight: z.enum(['bright', 'dim', 'dark']).default('bright'),
      isActiveScene: z.boolean().default(true),
      visibilityScope: z.enum(['gm_only', 'public', 'restricted']).default('public'),
      grantedUserIds: z.array(z.string().uuid()).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Dados do mapa inválidos.' });

    const d = parsed.data;
    let widthPx = d.widthPx ?? 1440;
    let heightPx = d.heightPx ?? 960;

    // Auto-detect real pixel dimensions if imageUrl references our local media folder!
    if (d.imageUrl && d.imageUrl.startsWith('/api/media/')) {
      const parts = d.imageUrl.replace('/api/media/', '').split('/');
      if (parts.length === 2) {
        const mediaFile = path.join(db.mediaDir, parts[0]!, path.basename(parts[1]!));
        if (fs.existsSync(mediaFile)) {
          try {
            const fileBuf = await fs.promises.readFile(mediaFile);
            const sharpFn = await loadSharp();
            if (sharpFn) {
              const meta = await sharpFn(fileBuf).metadata();
              if (meta.width && meta.height) {
                widthPx = meta.width;
                heightPx = meta.height;
              }
            } else {
              const rawMeta = detectRawImageMeta(fileBuf);
              if (rawMeta) {
                widthPx = rawMeta.width;
                heightPx = rawMeta.height;
              }
            }
          } catch {
            // Keep fallback dimensions
          }
        }
      }
    }

    const gridCols = Math.max(
      4,
      Math.min(200, Math.floor((widthPx - d.gridOffsetXPx) / d.gridSizePx))
    );
    const gridRows = Math.max(
      4,
      Math.min(200, Math.floor((heightPx - d.gridOffsetYPx) / d.gridSizePx))
    );

    const mapId = crypto.randomUUID();
    const defaultGridStyle: GridStyleConfig = {
      color: '#f59e0b',
      opacity: 0.34,
      visible: d.mapType === 'tactical',
    };

    db.runTransaction(() => {
      if (d.isActiveScene) {
        db.sqlite
          .prepare('UPDATE maps SET is_active_scene = 0 WHERE adventure_id = ?')
          .run(adventureId);
      }

      db.sqlite
        .prepare(
          `INSERT INTO maps (
            id, adventure_id, name, map_type, image_url, width_px, height_px,
            grid_size_px, grid_offset_x_px, grid_offset_y_px, grid_cols, grid_rows,
            grid_style, meters_per_cell, occupation_mode, ambient_light,
            is_active_scene, visibility_scope
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          mapId,
          adventureId,
          d.name,
          d.mapType,
          d.imageUrl ?? null,
          widthPx,
          heightPx,
          d.gridSizePx,
          d.gridOffsetXPx,
          d.gridOffsetYPx,
          gridCols,
          gridRows,
          JSON.stringify(defaultGridStyle),
          d.metersPerCell,
          d.occupationMode,
          d.ambientLight,
          d.isActiveScene ? 1 : 0,
          d.visibilityScope
        );

      if (d.visibilityScope === 'restricted' && d.grantedUserIds) {
        for (const uid of d.grantedUserIds) {
          db.sqlite
            .prepare('INSERT OR IGNORE INTO map_visibility_grants (map_id, user_id) VALUES (?, ?)')
            .run(mapId, uid);
        }
      }
    });

    emitAdventureSync(adventureId);
    return { id: mapId, widthPx, heightPx, gridCols, gridRows };
  });

  app.patch('/api/maps/:mapId', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const mapId = String((req.params as { mapId: string }).mapId);
    const mapRow = db.sqlite
      .prepare('SELECT * FROM maps WHERE id = ?')
      .get(mapId) as Record<string, unknown> | undefined;
    if (!mapRow) return reply.code(404).send({ error: 'Mapa não encontrado.' });

    const adv = getAdventureRow(String(mapRow.adventure_id));
    if (!adv || !isCampaignGm(db, adv.campaign_id, user.id)) {
      return reply.code(403).send({ error: 'Apenas o Mestre calibra ou edita o mapa.' });
    }

    const schema = z.object({
      name: z.string().trim().min(1).max(100).optional(),
      imageUrl: z.string().trim().max(500).nullable().optional(),
      widthPx: z.number().int().min(200).max(12000).optional(),
      heightPx: z.number().int().min(200).max(12000).optional(),
      gridSizePx: z.number().min(16).max(400).optional(),
      gridOffsetXPx: z.number().min(-400).max(400).optional(),
      gridOffsetYPx: z.number().min(-400).max(400).optional(),
      gridCols: z.number().int().min(4).max(200).optional(),
      gridRows: z.number().int().min(4).max(200).optional(),
      gridStyle: z
        .object({
          color: z.string(),
          opacity: z.number().min(0).max(1),
          visible: z.boolean(),
        })
        .optional(),
      metersPerCell: z.number().min(0.5).max(100).optional(),
      occupationMode: z.enum(['blocked', 'free']).optional(),
      ambientLight: z.enum(['bright', 'dim', 'dark']).optional(),
      isActiveScene: z.boolean().optional(),
      visibilityScope: z.enum(['gm_only', 'public', 'restricted']).optional(),
      grantedUserIds: z.array(z.string().uuid()).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Parâmetros de calibração inválidos.' });

    const d = parsed.data;
    const nextW = d.widthPx ?? Number(mapRow.width_px);
    const nextH = d.heightPx ?? Number(mapRow.height_px);
    const nextSize = d.gridSizePx ?? Number(mapRow.grid_size_px);
    const nextOffX = d.gridOffsetXPx ?? Number(mapRow.grid_offset_x_px ?? 0);
    const nextOffY = d.gridOffsetYPx ?? Number(mapRow.grid_offset_y_px ?? 0);

    const recalcDimensions =
      d.widthPx !== undefined ||
      d.heightPx !== undefined ||
      d.gridSizePx !== undefined ||
      d.gridOffsetXPx !== undefined ||
      d.gridOffsetYPx !== undefined;

    const nextCols =
      d.gridCols ??
      (recalcDimensions
        ? Math.max(4, Math.min(200, Math.floor((nextW - nextOffX) / nextSize)))
        : Number(mapRow.grid_cols));
    const nextRows =
      d.gridRows ??
      (recalcDimensions
        ? Math.max(4, Math.min(200, Math.floor((nextH - nextOffY) / nextSize)))
        : Number(mapRow.grid_rows));

    const nextScope = d.visibilityScope ?? (mapRow.visibility_scope as VisibilityScope);

    db.runTransaction(() => {
      if (d.isActiveScene) {
        db.sqlite
          .prepare('UPDATE maps SET is_active_scene = 0 WHERE adventure_id = ?')
          .run(adv.id);
      }

      db.sqlite
        .prepare(
          `UPDATE maps
           SET name = ?, image_url = ?, width_px = ?, height_px = ?,
               grid_size_px = ?, grid_offset_x_px = ?, grid_offset_y_px = ?,
               grid_cols = ?, grid_rows = ?, grid_style = ?, meters_per_cell = ?,
               occupation_mode = ?, ambient_light = ?, is_active_scene = ?, visibility_scope = ?
           WHERE id = ?`
        )
        .run(
          d.name ?? String(mapRow.name),
          d.imageUrl === undefined ? (mapRow.image_url as string | null) : d.imageUrl,
          nextW,
          nextH,
          nextSize,
          nextOffX,
          nextOffY,
          nextCols,
          nextRows,
          d.gridStyle ? JSON.stringify(d.gridStyle) : String(mapRow.grid_style),
          d.metersPerCell ?? Number(mapRow.meters_per_cell),
          d.occupationMode ?? String(mapRow.occupation_mode),
          d.ambientLight ?? String(mapRow.ambient_light),
          d.isActiveScene === undefined
            ? Number(mapRow.is_active_scene)
            : d.isActiveScene
              ? 1
              : 0,
          nextScope,
          mapId
        );

      if (d.grantedUserIds !== undefined || d.visibilityScope !== undefined) {
        db.sqlite.prepare('DELETE FROM map_visibility_grants WHERE map_id = ?').run(mapId);
        if (nextScope === 'restricted' && d.grantedUserIds) {
          for (const uid of d.grantedUserIds) {
            db.sqlite
              .prepare('INSERT OR IGNORE INTO map_visibility_grants (map_id, user_id) VALUES (?, ?)')
              .run(mapId, uid);
          }
        }
      }
    });

    const freshMap = db.sqlite.prepare('SELECT * FROM maps WHERE id = ?').get(mapId) as Record<
      string,
      unknown
    >;
    syncTacticalMapExploredCells(freshMap, adv.campaign_id, adv.id);

    emitAdventureSync(adv.id);
    return { ok: true, gridCols: nextCols, gridRows: nextRows };
  });

  app.delete('/api/maps/:mapId', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const mapId = String((req.params as { mapId: string }).mapId);
    const mapRow = db.sqlite
      .prepare('SELECT adventure_id FROM maps WHERE id = ?')
      .get(mapId) as { adventure_id: string } | undefined;
    if (!mapRow) return reply.code(404).send({ error: 'Mapa não encontrado.' });

    const adv = getAdventureRow(mapRow.adventure_id);
    if (!adv || !isCampaignGm(db, adv.campaign_id, user.id)) {
      return reply.code(403).send({ error: 'Apenas o Mestre remove mapas.' });
    }

    db.runTransaction(() => {
      db.sqlite
        .prepare("UPDATE map_pins SET map_id = NULL WHERE map_id = ? AND pin_type = 'loot_container'")
        .run(mapId);
      db.sqlite
        .prepare('UPDATE map_pins SET linked_map_id = NULL WHERE linked_map_id = ?')
        .run(mapId);
      db.sqlite
        .prepare("DELETE FROM map_pins WHERE map_id = ? AND pin_type != 'loot_container'")
        .run(mapId);
      db.sqlite.prepare('DELETE FROM maps WHERE id = ?').run(mapId);
    });
    emitAdventureSync(adv.id, ['workspace', 'stage3']);
    return { ok: true };
  });

  app.post('/api/maps/:mapId/rotate', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const mapId = String((req.params as { mapId: string }).mapId);
    const mapRow = db.sqlite
      .prepare('SELECT * FROM maps WHERE id = ?')
      .get(mapId) as Record<string, unknown> | undefined;
    if (!mapRow) return reply.code(404).send({ error: 'Mapa não encontrado.' });

    const adv = getAdventureRow(String(mapRow.adventure_id));
    if (!adv || !isCampaignGm(db, adv.campaign_id, user.id)) {
      return reply.code(403).send({ error: 'Apenas o Mestre pode girar a imagem do mapa.' });
    }

    const schema = z.object({
      degrees: z.union([z.literal(90), z.literal(180), z.literal(270)]).default(90),
    });
    const parsed = schema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: 'Ângulo inválido (use 90, 180 ou 270).' });

    const degrees = parsed.data.degrees;
    const curImageUrl = mapRow.image_url ? String(mapRow.image_url) : null;
    let nextImageUrl = curImageUrl;
    let nextW =
      degrees === 90 || degrees === 270 ? Number(mapRow.height_px) : Number(mapRow.width_px);
    let nextH =
      degrees === 90 || degrees === 270 ? Number(mapRow.width_px) : Number(mapRow.height_px);

    if (curImageUrl && curImageUrl.startsWith('/api/media/')) {
      const parts = curImageUrl.replace('/api/media/', '').split('/');
      if (parts.length === 2) {
        const campFolder = parts[0]!;
        const oldFile = path.join(db.mediaDir, campFolder, path.basename(parts[1]!));
        if (fs.existsSync(oldFile)) {
          const sharpFn = await loadSharp();
          if (!sharpFn) {
            return reply
              .code(501)
              .send({ error: 'Rotação física indisponível neste ambiente sem o módulo sharp.' });
          }
          const oldBuf = await fs.promises.readFile(oldFile);
          const rotated = await sharpFn(oldBuf)
            .rotate(degrees)
            .webp({ quality: 86, effort: 4 })
            .toBuffer({ resolveWithObject: true });

          const newFileName = `map-${crypto.randomUUID()}.webp`;
          const newFilePath = path.join(db.mediaDir, campFolder, newFileName);
          await fs.promises.writeFile(newFilePath, rotated.data);

          nextImageUrl = `/api/media/${campFolder}/${newFileName}`;
          nextW = rotated.info.width;
          nextH = rotated.info.height;

          try {
            await fs.promises.unlink(oldFile);
          } catch {
            // Ignore cleanup failure
          }
        }
      }
    }

    const sizePx = Number(mapRow.grid_size_px ?? 60);
    const offX = Number(mapRow.grid_offset_x_px ?? 0);
    const offY = Number(mapRow.grid_offset_y_px ?? 0);
    const nextCols = Math.max(4, Math.min(200, Math.floor((nextW - offX) / sizePx)));
    const nextRows = Math.max(4, Math.min(200, Math.floor((nextH - offY) / sizePx)));

    db.sqlite
      .prepare(
        'UPDATE maps SET image_url = ?, width_px = ?, height_px = ?, grid_cols = ?, grid_rows = ? WHERE id = ?'
      )
      .run(nextImageUrl, nextW, nextH, nextCols, nextRows, mapId);

    const freshMap = db.sqlite.prepare('SELECT * FROM maps WHERE id = ?').get(mapId) as Record<
      string,
      unknown
    >;
    syncTacticalMapExploredCells(freshMap, adv.campaign_id, adv.id);
    emitAdventureSync(adv.id);

    return {
      ok: true,
      imageUrl: nextImageUrl,
      widthPx: nextW,
      heightPx: nextH,
      gridCols: nextCols,
      gridRows: nextRows,
    };
  });

  // ==========================================================================
  // 3. Macro Map Fog Knowledge & Pins
  // ==========================================================================
  app.post('/api/maps/:mapId/macro-reveal', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const mapId = String((req.params as { mapId: string }).mapId);
    const mapRow = db.sqlite
      .prepare('SELECT * FROM maps WHERE id = ?')
      .get(mapId) as Record<string, unknown> | undefined;
    if (!mapRow) return reply.code(404).send({ error: 'Mapa não encontrado.' });

    const adv = getAdventureRow(String(mapRow.adventure_id));
    if (!adv || !isCampaignGm(db, adv.campaign_id, user.id)) {
      return reply.code(403).send({ error: 'Apenas o Mestre revela áreas do Mapa Macro.' });
    }

    const schema = z.object({
      action: z.enum(['add', 'clear']).default('add'),
      targetUserIds: z.array(z.string().uuid()).optional(),
      shape: z
        .object({
          kind: z.enum(['circle', 'rect']).default('circle'),
          xPct: z.number().min(0).max(100),
          yPct: z.number().min(0).max(100),
          radiusPct: z.number().min(2).max(100).optional(),
          widthPct: z.number().min(2).max(100).optional(),
          heightPct: z.number().min(2).max(100).optional(),
        })
        .optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Região inválida.' });

    const d = parsed.data;
    let targetIds = d.targetUserIds ?? [];
    if (targetIds.length === 0) {
      const members = db.sqlite
        .prepare(
          "SELECT user_id FROM campaign_members WHERE campaign_id = ? AND status = 'active'"
        )
        .all(adv.campaign_id) as Array<{ user_id: string }>;
      targetIds = members.map((m) => m.user_id);
    }

    db.runTransaction(() => {
      for (const uid of targetIds) {
        if (d.action === 'clear') {
          db.sqlite
            .prepare('DELETE FROM map_macro_knowledge WHERE map_id = ? AND user_id = ?')
            .run(mapId, uid);
          continue;
        }
        if (!d.shape) continue;

        const existing = db.sqlite
          .prepare('SELECT revealed_shapes FROM map_macro_knowledge WHERE map_id = ? AND user_id = ?')
          .get(mapId, uid) as { revealed_shapes: string } | undefined;
        const shapes: MacroRevealShape[] = existing
          ? (JSON.parse(existing.revealed_shapes) as MacroRevealShape[])
          : [];

        shapes.push({
          id: crypto.randomUUID(),
          kind: d.shape.kind,
          xPct: d.shape.xPct,
          yPct: d.shape.yPct,
          radiusPct: d.shape.radiusPct ?? 15,
          widthPct: d.shape.widthPct,
          heightPct: d.shape.heightPct,
        });

        db.sqlite
          .prepare(
            `INSERT INTO map_macro_knowledge (id, map_id, user_id, revealed_shapes, updated_at)
             VALUES (?, ?, ?, ?, datetime('now'))
             ON CONFLICT(map_id, user_id) DO UPDATE
             SET revealed_shapes = excluded.revealed_shapes, updated_at = datetime('now')`
          )
          .run(crypto.randomUUID(), mapId, uid, JSON.stringify(shapes));
      }
    });

    emitAdventureSync(adv.id);
    return { ok: true };
  });

  app.post('/api/maps/:mapId/pins', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const mapId = String((req.params as { mapId: string }).mapId);
    const mapRow = db.sqlite
      .prepare('SELECT * FROM maps WHERE id = ?')
      .get(mapId) as Record<string, unknown> | undefined;
    if (!mapRow) return reply.code(404).send({ error: 'Mapa não encontrado.' });

    const adv = getAdventureRow(String(mapRow.adventure_id));
    if (!adv || !isCampaignGm(db, adv.campaign_id, user.id)) {
      return reply.code(403).send({ error: 'Apenas o Mestre adiciona pinos ao mapa.' });
    }

    const schema = z.object({
      title: z.string().trim().min(1).max(100),
      description: z.string().trim().max(1500).default(''),
      pinType: z.enum(['location', 'loot_container', 'note', 'portal']).default('location'),
      xPct: z.number().min(0).max(100),
      yPct: z.number().min(0).max(100),
      icon: z.string().trim().max(30).default('pin'),
      color: z.string().trim().max(24).default('#f59e0b'),
      linkedMapId: z.string().uuid().nullable().optional(),
      visibilityScope: z.enum(['gm_only', 'public', 'restricted']).default('public'),
      grantedUserIds: z.array(z.string().uuid()).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Dados do pino inválidos.' });

    const d = parsed.data;
    const pinId = crypto.randomUUID();

    db.runTransaction(() => {
      db.sqlite
        .prepare(
          `INSERT INTO map_pins (
            id, adventure_id, map_id, title, description, pin_type,
            x_pct, y_pct, icon, color, linked_map_id, visibility_scope
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          pinId,
          adv.id,
          mapId,
          d.title,
          d.description,
          d.pinType,
          d.xPct,
          d.yPct,
          d.icon,
          d.color,
          d.linkedMapId ?? null,
          d.visibilityScope
        );

      syncEntityGrants(
        db,
        adv.id,
        'map_pin',
        pinId,
        d.visibilityScope,
        d.grantedUserIds,
        user.id
      );
    });

    emitAdventureSync(adv.id, ['workspace', 'stage3']);
    return { id: pinId };
  });

  app.patch('/api/pins/:pinId', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const pinId = String((req.params as { pinId: string }).pinId);
    const pinRow = db.sqlite
      .prepare('SELECT * FROM map_pins WHERE id = ?')
      .get(pinId) as Record<string, unknown> | undefined;
    if (!pinRow) return reply.code(404).send({ error: 'Pino não encontrado.' });

    const adv = getAdventureRow(String(pinRow.adventure_id));
    if (!adv || !isCampaignGm(db, adv.campaign_id, user.id)) {
      return reply.code(403).send({ error: 'Apenas o Mestre altera pinos.' });
    }

    const schema = z.object({
      title: z.string().trim().min(1).max(100).optional(),
      description: z.string().trim().max(1500).optional(),
      xPct: z.number().min(0).max(100).optional(),
      yPct: z.number().min(0).max(100).optional(),
      linkedMapId: z.string().uuid().nullable().optional(),
      visibilityScope: z.enum(['gm_only', 'public', 'restricted']).optional(),
      grantedUserIds: z.array(z.string().uuid()).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Dados inválidos.' });

    const d = parsed.data;
    const nextScope = d.visibilityScope ?? (pinRow.visibility_scope as VisibilityScope);

    db.runTransaction(() => {
      db.sqlite
        .prepare(
          `UPDATE map_pins
           SET title = ?, description = ?, x_pct = ?, y_pct = ?,
               linked_map_id = ?, visibility_scope = ?
           WHERE id = ?`
        )
        .run(
          d.title ?? String(pinRow.title),
          d.description ?? String(pinRow.description ?? ''),
          d.xPct ?? Number(pinRow.x_pct),
          d.yPct ?? Number(pinRow.y_pct),
          d.linkedMapId === undefined ? (pinRow.linked_map_id as string | null) : d.linkedMapId,
          nextScope,
          pinId
        );

      if (d.visibilityScope !== undefined || d.grantedUserIds !== undefined) {
        syncEntityGrants(db, adv.id, 'map_pin', pinId, nextScope, d.grantedUserIds, user.id);
      }
    });

    emitAdventureSync(adv.id, ['workspace', 'stage3']);
    return { ok: true };
  });

  app.delete('/api/pins/:pinId', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const pinId = String((req.params as { pinId: string }).pinId);
    const pinRow = db.sqlite
      .prepare('SELECT adventure_id FROM map_pins WHERE id = ?')
      .get(pinId) as { adventure_id: string } | undefined;
    if (!pinRow) return reply.code(404).send({ error: 'Pino não encontrado.' });

    const adv = getAdventureRow(pinRow.adventure_id);
    if (!adv || !isCampaignGm(db, adv.campaign_id, user.id)) {
      return reply.code(403).send({ error: 'Apenas o Mestre remove pinos.' });
    }

    db.runTransaction(() => {
      db.sqlite.prepare('DELETE FROM items WHERE container_pin_id = ?').run(pinId);
      db.sqlite.prepare('DELETE FROM map_pins WHERE id = ?').run(pinId);
    });
    emitAdventureSync(adv.id, ['workspace', 'stage3']);
    return { ok: true };
  });

  // ==========================================================================
  // 4. Tactical Cell Brush (`map_cell_overrides`) & Thin Walls/Doors (`map_walls`)
  // ==========================================================================
  app.post('/api/maps/:mapId/cells/batch', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const mapId = String((req.params as { mapId: string }).mapId);
    const mapRow = db.sqlite
      .prepare('SELECT * FROM maps WHERE id = ?')
      .get(mapId) as Record<string, unknown> | undefined;
    if (!mapRow) return reply.code(404).send({ error: 'Mapa não encontrado.' });

    const adv = getAdventureRow(String(mapRow.adventure_id));
    if (!adv || !isCampaignGm(db, adv.campaign_id, user.id)) {
      return reply.code(403).send({ error: 'Apenas o Mestre pinta células bloqueadas/ambientais.' });
    }

    const schema = z.object({
      cells: z
        .array(
          z.object({
            cellX: z.number().int().min(0).max(300),
            cellY: z.number().int().min(0).max(300),
          })
        )
        .min(1)
        .max(2000),
      mode: z.enum(['block', 'environment', 'terrain', 'clear']),
      blocksLight: z.boolean().default(true),
      movementCostLevel: z.union([z.literal(-1), z.literal(0), z.literal(1), z.literal(2)]).optional(),
      customCostMultiplier: z.number().min(0.25).max(10).nullable().optional(),
      environmentStateId: z.string().uuid().nullable().optional(),
      notes: z.string().trim().max(300).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Lote de células inválido.' });

    const d = parsed.data;
    const delStmt = db.sqlite.prepare(
      'DELETE FROM map_cell_overrides WHERE map_id = ? AND cell_x = ? AND cell_y = ?'
    );
    const upsertBlockStmt = db.sqlite.prepare(`
      INSERT INTO map_cell_overrides (id, map_id, cell_x, cell_y, is_blocked, blocks_light, notes)
      VALUES (?, ?, ?, ?, 1, ?, ?)
      ON CONFLICT(map_id, cell_x, cell_y) DO UPDATE
      SET is_blocked = 1, blocks_light = excluded.blocks_light, notes = COALESCE(excluded.notes, map_cell_overrides.notes)
    `);
    const upsertEnvStmt = db.sqlite.prepare(`
      INSERT INTO map_cell_overrides (id, map_id, cell_x, cell_y, is_blocked, blocks_light, environment_state_id, notes)
      VALUES (?, ?, ?, ?, 0, 0, ?, ?)
      ON CONFLICT(map_id, cell_x, cell_y) DO UPDATE
      SET environment_state_id = excluded.environment_state_id, notes = COALESCE(excluded.notes, map_cell_overrides.notes)
    `);
    const upsertTerrainStmt = db.sqlite.prepare(`
      INSERT INTO map_cell_overrides (id, map_id, cell_x, cell_y, is_blocked, blocks_light, movement_cost_level, custom_cost_multiplier, notes)
      VALUES (?, ?, ?, ?, 0, 0, ?, ?, ?)
      ON CONFLICT(map_id, cell_x, cell_y) DO UPDATE
      SET movement_cost_level = excluded.movement_cost_level,
          custom_cost_multiplier = excluded.custom_cost_multiplier,
          notes = COALESCE(excluded.notes, map_cell_overrides.notes)
    `);
    const pruneEmptyStmt = db.sqlite.prepare(`
      DELETE FROM map_cell_overrides
      WHERE map_id = ? AND cell_x = ? AND cell_y = ?
        AND is_blocked = 0
        AND environment_state_id IS NULL
        AND movement_cost_level = 0
        AND custom_cost_multiplier IS NULL
    `);

    db.runTransaction(() => {
      for (const c of d.cells) {
        if (d.mode === 'clear') {
          delStmt.run(mapId, c.cellX, c.cellY);
        } else if (d.mode === 'block') {
          upsertBlockStmt.run(
            crypto.randomUUID(),
            mapId,
            c.cellX,
            c.cellY,
            d.blocksLight ? 1 : 0,
            d.notes ?? null
          );
        } else if (d.mode === 'terrain') {
          const lvl = d.movementCostLevel ?? 0;
          const mult = d.customCostMultiplier ?? null;
          upsertTerrainStmt.run(
            crypto.randomUUID(),
            mapId,
            c.cellX,
            c.cellY,
            lvl,
            mult,
            d.notes ?? null
          );
          if (lvl === 0 && mult === null) {
            pruneEmptyStmt.run(mapId, c.cellX, c.cellY);
          }
        } else {
          upsertEnvStmt.run(
            crypto.randomUUID(),
            mapId,
            c.cellX,
            c.cellY,
            d.environmentStateId ?? null,
            d.notes ?? null
          );
        }
      }
    });

    syncTacticalMapExploredCells(mapRow, adv.campaign_id, adv.id);
    emitAdventureSync(adv.id);
    return { ok: true, count: d.cells.length };
  });

  app.post('/api/maps/:mapId/walls', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const mapId = String((req.params as { mapId: string }).mapId);
    const mapRow = db.sqlite
      .prepare('SELECT * FROM maps WHERE id = ?')
      .get(mapId) as Record<string, unknown> | undefined;
    if (!mapRow) return reply.code(404).send({ error: 'Mapa não encontrado.' });

    const adv = getAdventureRow(String(mapRow.adventure_id));
    if (!adv || !isCampaignGm(db, adv.campaign_id, user.id)) {
      return reply.code(403).send({ error: 'Apenas o Mestre desenha paredes e portas.' });
    }

    const schema = z.object({
      wallKind: z.enum(['wall', 'passable_wall', 'door', 'window']).optional(),
      x1: z.number().min(-50).max(500),
      y1: z.number().min(-50).max(500),
      x2: z.number().min(-50).max(500),
      y2: z.number().min(-50).max(500),
      blocksLight: z.boolean().optional(),
      blocksMovement: z.boolean().optional(),
      isDoor: z.boolean().optional(),
      isOpen: z.boolean().default(false),
      isLocked: z.boolean().default(false),
      lockDc: z.number().int().min(1).max(100).nullable().optional(),
      hpCurrent: z.number().int().min(0).max(10000).optional(),
      hpMax: z.number().int().min(1).max(10000).optional(),
      movementPenaltyMeters: z.number().min(0).max(60).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Segmento de parede inválido.' });

    const d = parsed.data;
    const resolvedKind: MapWallKind =
      d.wallKind ??
      (d.isDoor ? 'door' : d.blocksMovement === false ? 'passable_wall' : 'wall');
    const blocksLight =
      d.blocksLight ?? (resolvedKind === 'wall' || resolvedKind === 'door');
    const blocksMovement =
      d.blocksMovement ?? (resolvedKind !== 'passable_wall');
    const isDoor = resolvedKind === 'door';
    const movementPenaltyMeters =
      d.movementPenaltyMeters ?? defaultWallMovementPenaltyMeters(resolvedKind);
    const hpMax = d.hpMax ?? defaultWallMaxHp(resolvedKind);
    const hpCurrent = Math.max(0, Math.min(hpMax, d.hpCurrent ?? hpMax));
    const isLocked =
      (resolvedKind === 'door' || resolvedKind === 'window') && d.isLocked;
    const lockDc =
      resolvedKind === 'door' || resolvedKind === 'window' ? (d.lockDc ?? null) : null;
    const wallId = crypto.randomUUID();

    let finalX1 = d.x1;
    let finalY1 = d.y1;
    let finalX2 = d.x2;
    let finalY2 = d.y2;
    let splitWallIds: string[] = [];
    const createdSubWallIds: string[] = [];

    db.runTransaction(() => {
      if (resolvedKind === 'door' || resolvedKind === 'window') {
        const existingRows = db.sqlite
          .prepare('SELECT * FROM map_walls WHERE map_id = ?')
          .all(mapId) as Array<Record<string, unknown>>;

        const existingWalls = existingRows.map((w) => {
          const wDoor = Boolean(w.is_door);
          const wKind = (w.wall_kind ? String(w.wall_kind) : wDoor ? 'door' : 'wall') as MapWallKind;
          const defMax = defaultWallMaxHp(wKind);
          const wHpMax = Math.max(1, Number(w.hp_max ?? defMax));
          return {
            id: String(w.id),
            wallKind: wKind,
            x1: Number(w.x1),
            y1: Number(w.y1),
            x2: Number(w.x2),
            y2: Number(w.y2),
            blocksLight: Boolean(w.blocks_light),
            blocksMovement: Boolean(w.blocks_movement),
            isDoor: wDoor || wKind === 'door',
            isOpen: Boolean(w.is_open),
            isLocked: Boolean(w.is_locked),
            lockDc: w.lock_dc !== null && w.lock_dc !== undefined ? Number(w.lock_dc) : null,
            hpCurrent: Math.max(0, Math.min(wHpMax, Number(w.hp_current ?? wHpMax))),
            hpMax: wHpMax,
            movementPenaltyMeters:
              w.movement_penalty_meters !== null && w.movement_penalty_meters !== undefined
                ? Number(w.movement_penalty_meters)
                : defaultWallMovementPenaltyMeters(wKind),
          };
        });

        const gridSizePx = Math.max(16, Number(mapRow.grid_size_px ?? 60));
        const tolCells = Math.max(0.24, 10 / gridSizePx);
        const carved = carveOpeningInCollinearWalls(
          existingWalls,
          d.x1,
          d.y1,
          d.x2,
          d.y2,
          tolCells
        );

        finalX1 = carved.openingX1;
        finalY1 = carved.openingY1;
        finalX2 = carved.openingX2;
        finalY2 = carved.openingY2;
        splitWallIds = carved.deletedWallIds;

        if (carved.deletedWallIds.length > 0) {
          const delWallStmt = db.sqlite.prepare(
            'DELETE FROM map_walls WHERE id = ? AND map_id = ?'
          );
          for (const wid of carved.deletedWallIds) {
            delWallStmt.run(wid, mapId);
          }

          const insSegStmt = db.sqlite.prepare(
            `INSERT INTO map_walls (
              id, map_id, wall_kind, x1, y1, x2, y2, blocks_light, blocks_movement,
              is_door, is_open, is_locked, lock_dc, hp_current, hp_max, movement_penalty_meters
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          );
          for (const seg of carved.replacementSegments) {
            const subId = crypto.randomUUID();
            createdSubWallIds.push(subId);
            const srcKind = seg.sourceWall.wallKind ?? 'wall';
            const srcMaxHp = seg.sourceWall.hpMax ?? defaultWallMaxHp(srcKind);
            const srcCurHp = seg.sourceWall.hpCurrent ?? srcMaxHp;
            insSegStmt.run(
              subId,
              mapId,
              srcKind,
              seg.x1,
              seg.y1,
              seg.x2,
              seg.y2,
              seg.sourceWall.blocksLight ? 1 : 0,
              seg.sourceWall.blocksMovement ? 1 : 0,
              seg.sourceWall.isDoor ? 1 : 0,
              seg.sourceWall.isOpen ? 1 : 0,
              0,
              null,
              srcCurHp,
              srcMaxHp,
              seg.sourceWall.movementPenaltyMeters ?? defaultWallMovementPenaltyMeters(srcKind)
            );
          }
        }
      }

      db.sqlite
        .prepare(
          `INSERT INTO map_walls (
            id, map_id, wall_kind, x1, y1, x2, y2, blocks_light, blocks_movement,
            is_door, is_open, is_locked, lock_dc, hp_current, hp_max, movement_penalty_meters
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          wallId,
          mapId,
          resolvedKind,
          finalX1,
          finalY1,
          finalX2,
          finalY2,
          blocksLight ? 1 : 0,
          blocksMovement ? 1 : 0,
          isDoor ? 1 : 0,
          isLocked ? 0 : d.isOpen ? 1 : 0,
          isLocked ? 1 : 0,
          lockDc,
          hpCurrent,
          hpMax,
          movementPenaltyMeters
        );
    });

    syncTacticalMapExploredCells(mapRow, adv.campaign_id, adv.id);
    emitAdventureSync(adv.id);
    return {
      id: wallId,
      wallKind: resolvedKind,
      movementPenaltyMeters,
      splitWallIds,
      createdSubWallIds,
    };
  });

  app.post('/api/maps/:mapId/walls/batch', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const mapId = String((req.params as { mapId: string }).mapId);
    const mapRow = db.sqlite
      .prepare('SELECT * FROM maps WHERE id = ?')
      .get(mapId) as Record<string, unknown> | undefined;
    if (!mapRow) return reply.code(404).send({ error: 'Mapa não encontrado.' });

    const adv = getAdventureRow(String(mapRow.adventure_id));
    if (!adv || !isCampaignGm(db, adv.campaign_id, user.id)) {
      return reply.code(403).send({ error: 'Apenas o Mestre constrói paredes e cercas em lote.' });
    }

    const segSchema = z.object({
      wallKind: z.enum(['wall', 'passable_wall', 'door', 'window']).default('wall'),
      x1: z.number().min(-50).max(500),
      y1: z.number().min(-50).max(500),
      x2: z.number().min(-50).max(500),
      y2: z.number().min(-50).max(500),
      blocksLight: z.boolean().optional(),
      blocksMovement: z.boolean().optional(),
      isOpen: z.boolean().default(false),
      isLocked: z.boolean().default(false),
      lockDc: z.number().int().min(1).max(100).nullable().optional(),
      hpCurrent: z.number().int().min(0).max(10000).optional(),
      hpMax: z.number().int().min(1).max(10000).optional(),
      movementPenaltyMeters: z.number().min(0).max(60).optional(),
    });
    const schema = z.object({
      segments: z.array(segSchema).min(1).max(120),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Lote de arestas inválido.' });

    const wallIds: string[] = [];
    const insStmt = db.sqlite.prepare(
      `INSERT INTO map_walls (
        id, map_id, wall_kind, x1, y1, x2, y2, blocks_light, blocks_movement,
        is_door, is_open, is_locked, lock_dc, hp_current, hp_max, movement_penalty_meters
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );

    db.runTransaction(() => {
      for (const seg of parsed.data.segments) {
        if (Math.hypot(seg.x2 - seg.x1, seg.y2 - seg.y1) < 1e-4) continue;
        const wid = crypto.randomUUID();
        const bLight =
          seg.blocksLight ?? (seg.wallKind === 'wall' || seg.wallKind === 'door');
        const bMove = seg.blocksMovement ?? seg.wallKind !== 'passable_wall';
        const pen =
          seg.movementPenaltyMeters ?? defaultWallMovementPenaltyMeters(seg.wallKind);
        const hpMax = seg.hpMax ?? defaultWallMaxHp(seg.wallKind);
        const hpCurrent = Math.max(0, Math.min(hpMax, seg.hpCurrent ?? hpMax));
        const isLocked =
          (seg.wallKind === 'door' || seg.wallKind === 'window') && seg.isLocked;
        insStmt.run(
          wid,
          mapId,
          seg.wallKind,
          seg.x1,
          seg.y1,
          seg.x2,
          seg.y2,
          bLight ? 1 : 0,
          bMove ? 1 : 0,
          seg.wallKind === 'door' ? 1 : 0,
          isLocked ? 0 : seg.isOpen ? 1 : 0,
          isLocked ? 1 : 0,
          seg.lockDc ?? null,
          hpCurrent,
          hpMax,
          pen
        );
        wallIds.push(wid);
      }
    });

    syncTacticalMapExploredCells(mapRow, adv.campaign_id, adv.id);
    emitAdventureSync(adv.id);
    return { ok: true, wallIds };
  });

  app.patch('/api/walls/:wallId', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const wallId = String((req.params as { wallId: string }).wallId);
    const wallRow = db.sqlite
      .prepare('SELECT * FROM map_walls WHERE id = ?')
      .get(wallId) as Record<string, unknown> | undefined;
    if (!wallRow) return reply.code(404).send({ error: 'Parede/porta não encontrada.' });

    const mapRow = db.sqlite
      .prepare('SELECT * FROM maps WHERE id = ?')
      .get(String(wallRow.map_id)) as Record<string, unknown> | undefined;
    if (!mapRow) return reply.code(404).send({ error: 'Mapa não encontrado.' });

    const adv = getAdventureRow(String(mapRow.adventure_id));
    if (!adv) return reply.code(404).send({ error: 'Aventura não encontrada.' });
    const myRole = getCampaignMemberRole(db, adv.campaign_id, user.id);
    if (!myRole) return reply.code(403).send({ error: 'Sem acesso a esta aventura.' });
    const isGm = isCampaignGm(db, adv.campaign_id, user.id);

    const schema = z.object({
      isOpen: z.boolean().optional(),
      isLocked: z.boolean().optional(),
      lockDc: z.number().int().min(1).max(100).nullable().optional(),
      hpCurrent: z.number().int().min(0).max(10000).optional(),
      hpMax: z.number().int().min(1).max(10000).optional(),
      hpDelta: z.number().int().min(-10000).max(10000).optional(),
      blocksLight: z.boolean().optional(),
      blocksMovement: z.boolean().optional(),
      movementPenaltyMeters: z.number().min(0).max(60).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Dados inválidos.' });

    const d = parsed.data;
    const rawKind = wallRow.wall_kind
      ? String(wallRow.wall_kind)
      : Boolean(wallRow.is_door)
        ? 'door'
        : 'wall';
    const wKind = (
      ['wall', 'passable_wall', 'door', 'window'].includes(rawKind) ? rawKind : 'wall'
    ) as MapWallKind;
    const curHpMax = Math.max(1, Number(wallRow.hp_max ?? defaultWallMaxHp(wKind)));
    const curHpCurrent = Math.max(0, Math.min(curHpMax, Number(wallRow.hp_current ?? curHpMax)));
    const curLocked = Boolean(wallRow.is_locked);

    if (!isGm) {
      // Non-GM players can open/close unlocked (or shattered) doors/windows!
      if (wKind !== 'door' && wKind !== 'window') {
        return reply.code(403).send({ error: 'Apenas o Mestre altera paredes e cercas.' });
      }
      const wantsGmOnlyFields =
        d.isLocked !== undefined ||
        d.lockDc !== undefined ||
        d.hpCurrent !== undefined ||
        d.hpMax !== undefined ||
        d.hpDelta !== undefined ||
        d.blocksLight !== undefined ||
        d.blocksMovement !== undefined ||
        d.movementPenaltyMeters !== undefined;
      if (wantsGmOnlyFields || d.isOpen === undefined) {
        return reply
          .code(403)
          .send({ error: 'Apenas o Mestre tranca/destranca ou aplica dano estrutural direto.' });
      }
      if (curLocked && curHpCurrent > 0 && d.isOpen) {
        const dcHint =
          wallRow.lock_dc !== null && wallRow.lock_dc !== undefined
            ? ` (CD ${Number(wallRow.lock_dc)})`
            : '';
        return reply.code(409).send({
          error: `Esta ${wKind === 'window' ? 'janela' : 'porta'} está trancada${dcHint}! É necessário destrancá-la ou arrombá-la.`,
        });
      }

      db.sqlite
        .prepare('UPDATE map_walls SET is_open = ? WHERE id = ?')
        .run(d.isOpen ? 1 : 0, wallId);
      syncTacticalMapExploredCells(mapRow, adv.campaign_id, adv.id);
      emitAdventureSync(adv.id);
      return { ok: true, hpCurrent: curHpCurrent, hpMax: curHpMax, isLocked: curLocked };
    }

    const nextHpMax = d.hpMax ?? curHpMax;
    const rawNextHp =
      d.hpCurrent !== undefined
        ? d.hpCurrent
        : d.hpDelta !== undefined
          ? curHpCurrent + d.hpDelta
          : curHpCurrent;
    const nextHpCurrent = Math.max(0, Math.min(nextHpMax, rawNextHp));
    const nextLocked = d.isLocked === undefined ? curLocked : d.isLocked;
    // Locking a door/window automatically closes it unless explicitly overridden
    const nextOpen =
      d.isOpen !== undefined
        ? d.isOpen
        : d.isLocked === true
          ? false
          : Boolean(wallRow.is_open);
    const nextLockDc =
      d.lockDc === undefined
        ? wallRow.lock_dc !== null && wallRow.lock_dc !== undefined
          ? Number(wallRow.lock_dc)
          : null
        : d.lockDc;

    db.sqlite
      .prepare(
        `UPDATE map_walls
         SET is_open = ?, is_locked = ?, lock_dc = ?, hp_current = ?, hp_max = ?,
             blocks_light = ?, blocks_movement = ?, movement_penalty_meters = ?
         WHERE id = ?`
      )
      .run(
        nextOpen ? 1 : 0,
        nextLocked ? 1 : 0,
        nextLockDc,
        nextHpCurrent,
        nextHpMax,
        d.blocksLight === undefined ? Number(wallRow.blocks_light) : d.blocksLight ? 1 : 0,
        d.blocksMovement === undefined ? Number(wallRow.blocks_movement) : d.blocksMovement ? 1 : 0,
        d.movementPenaltyMeters === undefined
          ? Number(wallRow.movement_penalty_meters ?? 0)
          : d.movementPenaltyMeters,
        wallId
      );

    // Opening or shattering a structure immediately reveals newly illuminated rooms & updates spatial memory!
    syncTacticalMapExploredCells(mapRow, adv.campaign_id, adv.id);
    emitAdventureSync(adv.id);
    return { ok: true, hpCurrent: nextHpCurrent, hpMax: nextHpMax, isLocked: nextLocked };
  });

  app.delete('/api/walls/:wallId', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const wallId = String((req.params as { wallId: string }).wallId);
    const wallRow = db.sqlite
      .prepare('SELECT map_id FROM map_walls WHERE id = ?')
      .get(wallId) as { map_id: string } | undefined;
    if (!wallRow) return reply.code(404).send({ error: 'Parede não encontrada.' });

    const mapRow = db.sqlite
      .prepare('SELECT * FROM maps WHERE id = ?')
      .get(wallRow.map_id) as Record<string, unknown> | undefined;
    if (!mapRow) return reply.code(404).send({ error: 'Mapa não encontrado.' });

    const adv = getAdventureRow(String(mapRow.adventure_id));
    if (!adv || !isCampaignGm(db, adv.campaign_id, user.id)) {
      return reply.code(403).send({ error: 'Apenas o Mestre remove paredes.' });
    }

    db.sqlite.prepare('DELETE FROM map_walls WHERE id = ?').run(wallId);
    syncTacticalMapExploredCells(mapRow, adv.campaign_id, adv.id);
    emitAdventureSync(adv.id);
    return { ok: true };
  });

  app.post('/api/maps/:mapId/walls/delete-batch', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const mapId = String((req.params as { mapId: string }).mapId);
    const mapRow = db.sqlite
      .prepare('SELECT * FROM maps WHERE id = ?')
      .get(mapId) as Record<string, unknown> | undefined;
    if (!mapRow) return reply.code(404).send({ error: 'Mapa não encontrado.' });

    const adv = getAdventureRow(String(mapRow.adventure_id));
    if (!adv || !isCampaignGm(db, adv.campaign_id, user.id)) {
      return reply.code(403).send({ error: 'Apenas o Mestre remove paredes e portas.' });
    }

    const schema = z.object({
      wallIds: z.array(z.string().uuid()).min(1).max(500),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Lista de paredes inválida.' });

    const delStmt = db.sqlite.prepare('DELETE FROM map_walls WHERE id = ? AND map_id = ?');
    db.runTransaction(() => {
      for (const wid of parsed.data.wallIds) {
        delStmt.run(wid, mapId);
      }
    });

    syncTacticalMapExploredCells(mapRow, adv.campaign_id, adv.id);
    emitAdventureSync(adv.id);
    return { ok: true, deletedCount: parsed.data.wallIds.length };
  });

  // ==========================================================================
  // 4B. Named Map Rooms (`map_rooms` — Room Tags on Characters & Room Climate)
  // ==========================================================================
  app.post('/api/maps/:mapId/rooms', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const mapId = String((req.params as { mapId: string }).mapId);
    const mapRow = db.sqlite
      .prepare('SELECT * FROM maps WHERE id = ?')
      .get(mapId) as Record<string, unknown> | undefined;
    if (!mapRow) return reply.code(404).send({ error: 'Mapa não encontrado.' });

    const adv = getAdventureRow(String(mapRow.adventure_id));
    if (!adv || !isCampaignGm(db, adv.campaign_id, user.id)) {
      return reply.code(403).send({ error: 'Apenas o Mestre cadastra cômodos no mapa.' });
    }

    const ptSchema = z.object({
      x: z.number().min(-50).max(500),
      y: z.number().min(-50).max(500),
    });
    const schema = z.object({
      name: z.string().trim().min(1).max(80),
      description: z.string().trim().max(500).default(''),
      color: z.string().trim().max(24).default('#d97706'),
      polygonPoints: z.array(ptSchema).min(3).max(60),
      environmentStateId: z.string().uuid().nullable().optional(),
      visibilityScope: z.enum(['gm_only', 'public']).default('public'),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Dados do cômodo inválidos (mínimo 3 pontos).' });

    const d = parsed.data;
    const roomId = crypto.randomUUID();

    db.sqlite
      .prepare(
        `INSERT INTO map_rooms (
          id, map_id, adventure_id, name, description, color, polygon_points, environment_state_id, visibility_scope
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        roomId,
        mapId,
        adv.id,
        d.name,
        d.description,
        d.color,
        JSON.stringify(d.polygonPoints),
        d.environmentStateId ?? null,
        d.visibilityScope
      );

    emitAdventureSync(adv.id);
    return { id: roomId };
  });

  app.patch('/api/rooms/:roomId', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const roomId = String((req.params as { roomId: string }).roomId);
    const roomRow = db.sqlite
      .prepare('SELECT * FROM map_rooms WHERE id = ?')
      .get(roomId) as Record<string, unknown> | undefined;
    if (!roomRow) return reply.code(404).send({ error: 'Cômodo não encontrado.' });

    const adv = getAdventureRow(String(roomRow.adventure_id));
    if (!adv || !isCampaignGm(db, adv.campaign_id, user.id)) {
      return reply.code(403).send({ error: 'Apenas o Mestre altera cômodos.' });
    }

    const ptSchema = z.object({
      x: z.number().min(-50).max(500),
      y: z.number().min(-50).max(500),
    });
    const schema = z.object({
      name: z.string().trim().min(1).max(80).optional(),
      description: z.string().trim().max(500).optional(),
      color: z.string().trim().max(24).optional(),
      polygonPoints: z.array(ptSchema).min(3).max(60).optional(),
      environmentStateId: z.string().uuid().nullable().optional(),
      visibilityScope: z.enum(['gm_only', 'public']).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Dados inválidos.' });

    const d = parsed.data;
    db.sqlite
      .prepare(
        `UPDATE map_rooms
         SET name = ?, description = ?, color = ?, polygon_points = ?, environment_state_id = ?, visibility_scope = ?
         WHERE id = ?`
      )
      .run(
        d.name ?? String(roomRow.name),
        d.description ?? String(roomRow.description ?? ''),
        d.color ?? String(roomRow.color ?? '#d97706'),
        d.polygonPoints ? JSON.stringify(d.polygonPoints) : String(roomRow.polygon_points),
        d.environmentStateId === undefined
          ? (roomRow.environment_state_id as string | null)
          : d.environmentStateId,
        d.visibilityScope ?? String(roomRow.visibility_scope ?? 'public'),
        roomId
      );

    emitAdventureSync(adv.id);
    return { ok: true };
  });

  app.delete('/api/rooms/:roomId', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const roomId = String((req.params as { roomId: string }).roomId);
    const roomRow = db.sqlite
      .prepare('SELECT adventure_id FROM map_rooms WHERE id = ?')
      .get(roomId) as { adventure_id: string } | undefined;
    if (!roomRow) return reply.code(404).send({ error: 'Cômodo não encontrado.' });

    const adv = getAdventureRow(roomRow.adventure_id);
    if (!adv || !isCampaignGm(db, adv.campaign_id, user.id)) {
      return reply.code(403).send({ error: 'Apenas o Mestre remove cômodos.' });
    }

    db.sqlite.prepare('DELETE FROM map_rooms WHERE id = ?').run(roomId);
    emitAdventureSync(adv.id);
    return { ok: true };
  });

  // ==========================================================================
  // 5. Tactical Tokens, Sizes, Coupled Mounts & Authoritative Movement
  // ==========================================================================
  app.post('/api/maps/:mapId/tokens', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const mapId = String((req.params as { mapId: string }).mapId);
    const mapRow = db.sqlite
      .prepare('SELECT * FROM maps WHERE id = ?')
      .get(mapId) as Record<string, unknown> | undefined;
    if (!mapRow) return reply.code(404).send({ error: 'Mapa não encontrado.' });

    const adv = getAdventureRow(String(mapRow.adventure_id));
    if (!adv) return reply.code(404).send({ error: 'Aventura não encontrada.' });
    const isGm = isCampaignGm(db, adv.campaign_id, user.id);

    const schema = z.object({
      creatureId: z.string().uuid(),
      xCell: z.number().min(0).max(300).default(1),
      yCell: z.number().min(0).max(300).default(1),
      sizeFootprint: z.number().optional(),
      isHidden: z.boolean().default(false),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Dados do token inválidos.' });

    const d = parsed.data;
    const creature = db.sqlite
      .prepare('SELECT * FROM creatures WHERE id = ? AND adventure_id = ?')
      .get(d.creatureId, adv.id) as Record<string, unknown> | undefined;
    if (!creature) return reply.code(404).send({ error: 'Criatura não encontrada.' });

    if (
      !isGm &&
      creature.owner_user_id !== user.id &&
      creature.controller_user_id !== user.id
    ) {
      return reply.code(403).send({ error: 'Sem permissão para posicionar este token.' });
    }

    const footprint =
      d.sizeFootprint ??
      sizeCategoryToFootprint(String(creature.size_category) as CreatureSizeCategory);
    const gridCols = Math.max(1, Number(mapRow.grid_cols ?? 24));
    const gridRows = Math.max(1, Number(mapRow.grid_rows ?? 16));
    const maxSpan = footprint < 1 ? 0.5 : Math.max(1, Math.round(footprint));

    const rawSnapX = footprint < 1 ? Math.floor(d.xCell * 2) / 2 : Math.round(d.xCell);
    const rawSnapY = footprint < 1 ? Math.floor(d.yCell * 2) / 2 : Math.round(d.yCell);
    const snappedX = Math.max(0, Math.min(gridCols - maxSpan, rawSnapX));
    const snappedY = Math.max(0, Math.min(gridRows - maxSpan, rawSnapY));

    const existing = db.sqlite
      .prepare('SELECT id FROM map_tokens WHERE map_id = ? AND creature_id = ?')
      .get(mapId, d.creatureId) as { id: string } | undefined;

    if (!isGm) {
      if (existing) {
        return reply.code(409).send({
          error:
            'Seu token já está no mapa. Selecione-o e arraste (ou clique em uma célula verde) para mover.',
        });
      }

      const targetCells = getOccupiedGridCells(snappedX, snappedY, footprint);
      for (const tc of targetCells) {
        const blocked = db.sqlite
          .prepare(
            'SELECT 1 FROM map_cell_overrides WHERE map_id = ? AND cell_x = ? AND cell_y = ? AND is_blocked = 1'
          )
          .get(mapId, tc.cellX, tc.cellY);
        if (blocked) {
          return reply.code(409).send({
            error:
              'Este quadrante está bloqueado por parede ou obstáculo. Clique em um quadrante livre para posicionar seu token.',
          });
        }
      }

      if (String(mapRow.occupation_mode) === 'blocked') {
        const otherRows = db.sqlite
          .prepare('SELECT id, x_cell, y_cell, size_footprint, mounted_on_token_id FROM map_tokens WHERE map_id = ? AND is_hidden = 0')
          .all(mapId) as Array<Record<string, unknown>>;
        const others: MinimalTokenPlacement[] = otherRows.map((r) => ({
          id: String(r.id),
          xCell: Number(r.x_cell),
          yCell: Number(r.y_cell),
          sizeFootprint: Number(r.size_footprint),
          mountedOnTokenId: r.mounted_on_token_id ? String(r.mounted_on_token_id) : null,
        }));
        if (tokensCollide('__new__', null, snappedX, snappedY, footprint, others)) {
          return reply.code(409).send({
            error: 'Este quadrante já está ocupado por outro personagem.',
          });
        }
      }
    }

    let tokenId: string;
    if (existing) {
      tokenId = existing.id;
      db.sqlite
        .prepare('UPDATE map_tokens SET x_cell = ?, y_cell = ?, size_footprint = ?, is_hidden = ? WHERE id = ?')
        .run(snappedX, snappedY, footprint, isGm && d.isHidden ? 1 : 0, tokenId);
    } else {
      tokenId = crypto.randomUUID();
      db.sqlite
        .prepare(
          `INSERT INTO map_tokens (
            id, map_id, creature_id, x_cell, y_cell, size_footprint, is_hidden
          ) VALUES (?, ?, ?, ?, ?, ?, ?)`
        )
        .run(tokenId, mapId, d.creatureId, snappedX, snappedY, footprint, isGm && d.isHidden ? 1 : 0);
    }

    syncTacticalMapExploredCells(mapRow, adv.campaign_id, adv.id);
    emitAdventureSync(adv.id);
    return { id: tokenId };
  });

  app.patch('/api/tokens/:tokenId/move', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const tokenId = String((req.params as { tokenId: string }).tokenId);
    const tokRow = db.sqlite
      .prepare(
        `SELECT t.*, c.adventure_id, c.owner_user_id, c.controller_user_id, c.name AS creature_name
         FROM map_tokens t
         JOIN creatures c ON c.id = t.creature_id
         WHERE t.id = ?`
      )
      .get(tokenId) as Record<string, unknown> | undefined;
    if (!tokRow) return reply.code(404).send({ error: 'Token não encontrado.' });

    const mapRow = db.sqlite
      .prepare('SELECT * FROM maps WHERE id = ?')
      .get(String(tokRow.map_id)) as Record<string, unknown> | undefined;
    if (!mapRow) return reply.code(404).send({ error: 'Mapa não encontrado.' });

    const adv = getAdventureRow(String(tokRow.adventure_id));
    if (!adv) return reply.code(404).send({ error: 'Aventura não encontrada.' });
    const isGm = isCampaignGm(db, adv.campaign_id, user.id);

    const isController =
      tokRow.owner_user_id === user.id || tokRow.controller_user_id === user.id;
    if (!isGm && !isController) {
      return reply.code(403).send({ error: 'Você só pode mover tokens sob seu controle.' });
    }

    const schema = z.object({
      xCell: z.number().min(0).max(300),
      yCell: z.number().min(0).max(300),
      gmOverride: z.boolean().default(false),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Destino inválido.' });

    const d = parsed.data;
    const useOverride = isGm && d.gmOverride;

    const combatMeta = buildCreatureCombatMetaMap(db, adv.id);
    const meta = combatMeta.get(String(tokRow.creature_id));

    // Block movement if creature has an active Turn Lock (`locks_map_movement = 1`)!
    if (!isGm && meta?.isMovementLocked) {
      return reply.code(409).send({
        error: `${String(tokRow.creature_name)} está com movimento bloqueado em ação prolongada ("${meta.movementLockTitle}").`,
      });
    }

    const bundle = loadMapGeometryBundle(mapRow, combatMeta);
    const movingTok: MinimalTokenPlacement = {
      id: tokenId,
      xCell: Number(tokRow.x_cell),
      yCell: Number(tokRow.y_cell),
      sizeFootprint: Number(tokRow.size_footprint),
      mountedOnTokenId: tokRow.mounted_on_token_id ? String(tokRow.mounted_on_token_id) : null,
    };

    const otherTokens: MinimalTokenPlacement[] = bundle.tokens
      .filter((t) => t.id !== tokenId && (!t.isHidden || isGm))
      .map((t) => ({
        id: t.id,
        xCell: t.xCell,
        yCell: t.yCell,
        sizeFootprint: t.sizeFootprint,
        mountedOnTokenId: t.mountedOnTokenId,
        isHidden: t.isHidden,
      }));

    const validation = validateTacticalMove({
      gridCols: Number(mapRow.grid_cols),
      gridRows: Number(mapRow.grid_rows),
      metersPerCell: Number(mapRow.meters_per_cell ?? 1.5),
      occupationMode: mapRow.occupation_mode as OccupationMode,
      token: movingTok,
      targetXCell: d.xCell,
      targetYCell: d.yCell,
      maxMovementMeters: meta?.effectiveMovementMeters ?? 9,
      enforceMovementRange: !isGm,
      gmOverride: useOverride,
      cellOverrides: bundle.cellOverrides as MinimalCellOverride[],
      walls: bundle.walls as MinimalWall[],
      otherTokens,
    });

    if (!validation.valid) {
      return reply.code(409).send({ error: validation.reason ?? 'Movimento inválido.' });
    }

    const deltaX = validation.snappedX - movingTok.xCell;
    const deltaY = validation.snappedY - movingTok.yCell;
    const currentTick = Number(adv.current_tick ?? 0);

    const half = movingTok.sizeFootprint < 1 ? 0.25 : movingTok.sizeFootprint / 2;
    const destRoom = resolvePointRoom(
      validation.snappedX + half,
      validation.snappedY + half,
      bundle.allRooms
    );
    const combinedEnvIds = new Set<string>(validation.enteredEnvironmentIds);
    if (destRoom?.environmentStateId) {
      combinedEnvIds.add(destRoom.environmentStateId);
    }

    // Find all riders mounted on this token so they move coupled together!
    const riderRows = db.sqlite
      .prepare('SELECT id, creature_id, x_cell, y_cell FROM map_tokens WHERE mounted_on_token_id = ?')
      .all(tokenId) as Array<{ id: string; creature_id: string; x_cell: number; y_cell: number }>;

    db.runTransaction(() => {
      db.sqlite
        .prepare('UPDATE map_tokens SET x_cell = ?, y_cell = ? WHERE id = ?')
        .run(validation.snappedX, validation.snappedY, tokenId);

      for (const rider of riderRows) {
        db.sqlite
          .prepare('UPDATE map_tokens SET x_cell = ?, y_cell = ? WHERE id = ?')
          .run(rider.x_cell + deltaX, rider.y_cell + deltaY, rider.id);
      }

      // Apply mandatory environmental cell/room zone effects to creature & coupled riders!
      if (combinedEnvIds.size > 0) {
        const affectedCreatureIds = [
          String(tokRow.creature_id),
          ...riderRows.map((r) => r.creature_id),
        ];

        for (const envId of combinedEnvIds) {
          const envState = db.sqlite
            .prepare('SELECT * FROM environment_states WHERE id = ? AND is_active = 1 AND is_mandatory = 1')
            .get(envId) as Record<string, unknown> | undefined;
          if (!envState) continue;

          for (const cid of affectedCreatureIds) {
            const alreadyHas = db.sqlite
              .prepare(
                "SELECT id FROM active_effects WHERE adventure_id = ? AND target_type = 'creature' AND target_id = ? AND source_environment_id = ? AND status = 'active'"
              )
              .get(adv.id, cid, envId);
            if (alreadyHas) continue;

            db.sqlite
              .prepare(
                `INSERT INTO active_effects (
                  id, adventure_id, name, description, category, target_type, target_id,
                  source_environment_id, preset_id, stat_modifiers, action_modifiers,
                  duration_type, started_at_tick, status, visibility_scope
                ) VALUES (?, ?, ?, ?, ?, 'creature', ?, ?, ?, ?, ?, 'unlimited', ?, 'active', ?)`
              )
              .run(
                crypto.randomUUID(),
                adv.id,
                String(envState.name),
                String(envState.description ?? ''),
                String(envState.category) === 'terrain' ? 'terrain' : 'weather',
                cid,
                envId,
                envState.preset_id ? String(envState.preset_id) : null,
                String(envState.default_stat_modifiers ?? '[]'),
                String(envState.default_action_modifiers ?? '{}'),
                currentTick,
                String(envState.visibility_scope ?? 'public')
              );
          }
        }
      }
    });

    syncTacticalMapExploredCells(mapRow, adv.campaign_id, adv.id);
    emitAdventureSync(
      adv.id,
      combinedEnvIds.size > 0
        ? ['workspace', 'stage2', 'stage3']
        : ['stage3']
    );
    const visibleRoom =
      isGm || destRoom?.visibilityScope === 'public' ? destRoom : null;
    return {
      ok: true,
      xCell: validation.snappedX,
      yCell: validation.snappedY,
      distanceMeters: validation.distanceMeters,
      currentRoomId: visibleRoom?.id ?? null,
      currentRoomName: visibleRoom?.name ?? null,
    };
  });

  // ==========================================================================
  // 5B. Map Vehicles Placement & Coupled Movement (`map_vehicles`)
  // ==========================================================================
  app.post('/api/maps/:mapId/vehicles', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const mapId = String((req.params as { mapId: string }).mapId);
    const mapRow = db.sqlite
      .prepare('SELECT * FROM maps WHERE id = ?')
      .get(mapId) as Record<string, unknown> | undefined;
    if (!mapRow) return reply.code(404).send({ error: 'Mapa não encontrado.' });

    const adv = getAdventureRow(String(mapRow.adventure_id));
    if (!adv) return reply.code(404).send({ error: 'Aventura não encontrada.' });
    const isGm = isCampaignGm(db, adv.campaign_id, user.id);

    const schema = z.object({
      vehicleId: z.string().uuid(),
      xCell: z.number().min(0).max(300).default(1),
      yCell: z.number().min(0).max(300).default(1),
      sizeFootprint: z.number().min(1).max(6).optional(),
      isHidden: z.boolean().default(false),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Dados do veículo no mapa inválidos.' });

    const d = parsed.data;
    const vehRow = db.sqlite
      .prepare('SELECT * FROM vehicles WHERE id = ? AND adventure_id = ?')
      .get(d.vehicleId, adv.id) as Record<string, unknown> | undefined;
    if (!vehRow) return reply.code(404).send({ error: 'Veículo não encontrado.' });

    if (!isGm && vehRow.helm_user_id !== user.id) {
      return reply.code(403).send({ error: 'Apenas o Mestre ou o condutor posiciona este veículo no mapa.' });
    }

    const footprint = d.sizeFootprint ?? Number(vehRow.size_footprint ?? 2);
    const gridCols = Math.max(1, Number(mapRow.grid_cols ?? 24));
    const gridRows = Math.max(1, Number(mapRow.grid_rows ?? 16));
    const maxSpan = Math.max(1, Math.round(footprint));
    const snappedX = Math.max(0, Math.min(gridCols - maxSpan, Math.round(d.xCell)));
    const snappedY = Math.max(0, Math.min(gridRows - maxSpan, Math.round(d.yCell)));

    const existing = db.sqlite
      .prepare('SELECT id FROM map_vehicles WHERE map_id = ? AND vehicle_id = ?')
      .get(mapId, d.vehicleId) as { id: string } | undefined;

    let mvId: string;
    if (existing) {
      mvId = existing.id;
      db.sqlite
        .prepare('UPDATE map_vehicles SET x_cell = ?, y_cell = ?, size_footprint = ?, is_hidden = ? WHERE id = ?')
        .run(snappedX, snappedY, footprint, isGm && d.isHidden ? 1 : 0, mvId);
    } else {
      mvId = crypto.randomUUID();
      db.sqlite
        .prepare(
          `INSERT INTO map_vehicles (
            id, map_id, vehicle_id, x_cell, y_cell, size_footprint, is_hidden
          ) VALUES (?, ?, ?, ?, ?, ?, ?)`
        )
        .run(mvId, mapId, d.vehicleId, snappedX, snappedY, footprint, isGm && d.isHidden ? 1 : 0);
    }

    emitAdventureSync(adv.id);
    return { id: mvId, xCell: snappedX, yCell: snappedY };
  });

  app.patch('/api/map-vehicles/:mapVehicleId/move', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const mapVehicleId = String((req.params as { mapVehicleId: string }).mapVehicleId);
    const mvRow = db.sqlite
      .prepare(
        `SELECT mv.*, v.adventure_id, v.name AS vehicle_name, v.propulsion_type,
                v.base_movement_meters, v.min_pullers, v.hull_hp_current, v.helm_user_id
         FROM map_vehicles mv
         JOIN vehicles v ON v.id = mv.vehicle_id
         WHERE mv.id = ?`
      )
      .get(mapVehicleId) as Record<string, unknown> | undefined;
    if (!mvRow) return reply.code(404).send({ error: 'Veículo no mapa não encontrado.' });

    const mapRow = db.sqlite
      .prepare('SELECT * FROM maps WHERE id = ?')
      .get(String(mvRow.map_id)) as Record<string, unknown> | undefined;
    if (!mapRow) return reply.code(404).send({ error: 'Mapa não encontrado.' });

    const adv = getAdventureRow(String(mvRow.adventure_id));
    if (!adv) return reply.code(404).send({ error: 'Aventura não encontrada.' });
    const isGm = isCampaignGm(db, adv.campaign_id, user.id);

    const memRows = db.sqlite
      .prepare(
        `SELECT vm.creature_id, vm.member_role, c.owner_user_id, c.controller_user_id
         FROM vehicle_members vm
         JOIN creatures c ON c.id = vm.creature_id
         WHERE vm.vehicle_id = ?`
      )
      .all(String(mvRow.vehicle_id)) as Array<{
      creature_id: string;
      member_role: string;
      owner_user_id: string | null;
      controller_user_id: string | null;
    }>;

    const isDriverController = memRows.some(
      (m) =>
        m.member_role === 'driver' &&
        (m.owner_user_id === user.id || m.controller_user_id === user.id)
    );
    if (!isGm && mvRow.helm_user_id !== user.id && !isDriverController) {
      return reply
        .code(403)
        .send({ error: 'Apenas o Mestre ou o condutor pode guiar este veículo.' });
    }

    const schema = z.object({
      xCell: z.number().min(0).max(300),
      yCell: z.number().min(0).max(300),
      gmOverride: z.boolean().default(false),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Destino inválido.' });

    const d = parsed.data;
    const useOverride = isGm && d.gmOverride;
    const combatMeta = buildCreatureCombatMetaMap(db, adv.id);
    const bundle = loadMapGeometryBundle(mapRow, combatMeta, isGm);

    const pullerIds = memRows
      .filter((m) => m.member_role === 'puller')
      .map((m) => m.creature_id);
    const allCoupledCreatureIds = new Set(memRows.map((m) => m.creature_id));

    if (!useOverride && Number(mvRow.hull_hp_current ?? 1) <= 0) {
      return reply
        .code(409)
        .send({ error: `${String(mvRow.vehicle_name)} está destruído/avariado (0 PV de casco) e não pode se mover.` });
    }

    const propType = String(mvRow.propulsion_type) as VehiclePropulsionType;
    const minPullers = Number(mvRow.min_pullers ?? 1);
    const baseMov = Number(mvRow.base_movement_meters ?? 12);
    let effMov = baseMov;

    if (propType === 'draft') {
      if (!useOverride && pullerIds.length < minPullers) {
        return reply.code(409).send({
          error: `${String(mvRow.vehicle_name)} é de tração animal e exige ao menos ${minPullers} criatura(s) atrelada(s) para se locomover.`,
        });
      }
      if (pullerIds.length > 0) {
        effMov = Math.min(
          baseMov,
          ...pullerIds.map((pid) => combatMeta.get(pid)?.effectiveMovementMeters ?? 12)
        );
      }
    }

    const movingVeh: MinimalTokenPlacement = {
      id: `__veh_${mapVehicleId}`,
      xCell: Number(mvRow.x_cell),
      yCell: Number(mvRow.y_cell),
      sizeFootprint: Number(mvRow.size_footprint ?? 2),
      mountedOnTokenId: null,
    };

    const otherTokens: MinimalTokenPlacement[] = bundle.tokens
      .filter((t) => !allCoupledCreatureIds.has(t.creatureId) && (!t.isHidden || isGm))
      .map((t) => ({
        id: t.id,
        xCell: t.xCell,
        yCell: t.yCell,
        sizeFootprint: t.sizeFootprint,
        mountedOnTokenId: t.mountedOnTokenId,
        isHidden: t.isHidden,
      }));

    const validation = validateTacticalMove({
      gridCols: Number(mapRow.grid_cols),
      gridRows: Number(mapRow.grid_rows),
      metersPerCell: Number(mapRow.meters_per_cell ?? 1.5),
      occupationMode: mapRow.occupation_mode as OccupationMode,
      token: movingVeh,
      targetXCell: d.xCell,
      targetYCell: d.yCell,
      maxMovementMeters: effMov,
      enforceMovementRange: !isGm,
      gmOverride: useOverride,
      cellOverrides: bundle.cellOverrides as MinimalCellOverride[],
      walls: bundle.walls as MinimalWall[],
      otherTokens,
    });

    if (!validation.valid) {
      return reply.code(409).send({ error: validation.reason ?? 'Movimento de veículo inválido.' });
    }

    const deltaX = validation.snappedX - movingVeh.xCell;
    const deltaY = validation.snappedY - movingVeh.yCell;
    const gridCols = Math.max(1, Number(mapRow.grid_cols ?? 24));
    const gridRows = Math.max(1, Number(mapRow.grid_rows ?? 16));

    db.runTransaction(() => {
      db.sqlite
        .prepare('UPDATE map_vehicles SET x_cell = ?, y_cell = ? WHERE id = ?')
        .run(validation.snappedX, validation.snappedY, mapVehicleId);

      // Coupled movement: shift all hitched pullers & boarded driver/passengers present on this map!
      if (allCoupledCreatureIds.size > 0) {
        const coupledToks = bundle.tokens.filter((t) => allCoupledCreatureIds.has(t.creatureId));
        const updTokStmt = db.sqlite.prepare(
          'UPDATE map_tokens SET x_cell = ?, y_cell = ? WHERE id = ?'
        );
        for (const ct of coupledToks) {
          const maxSpan = ct.sizeFootprint < 1 ? 0.5 : Math.max(1, Math.round(ct.sizeFootprint));
          const nx = Math.max(0, Math.min(gridCols - maxSpan, ct.xCell + deltaX));
          const ny = Math.max(0, Math.min(gridRows - maxSpan, ct.yCell + deltaY));
          updTokStmt.run(nx, ny, ct.id);
        }
      }
    });

    syncTacticalMapExploredCells(mapRow, adv.campaign_id, adv.id);
    emitAdventureSync(adv.id);
    return {
      ok: true,
      xCell: validation.snappedX,
      yCell: validation.snappedY,
      distanceMeters: validation.distanceMeters,
    };
  });

  app.delete('/api/map-vehicles/:mapVehicleId', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const mapVehicleId = String((req.params as { mapVehicleId: string }).mapVehicleId);
    const mvRow = db.sqlite
      .prepare(
        `SELECT mv.map_id, v.helm_user_id
         FROM map_vehicles mv
         JOIN vehicles v ON v.id = mv.vehicle_id
         WHERE mv.id = ?`
      )
      .get(mapVehicleId) as { map_id: string; helm_user_id: string | null } | undefined;
    if (!mvRow) return reply.code(404).send({ error: 'Veículo não encontrado no mapa.' });

    const mapRow = db.sqlite
      .prepare('SELECT * FROM maps WHERE id = ?')
      .get(mvRow.map_id) as Record<string, unknown> | undefined;
    if (!mapRow) return reply.code(404).send({ error: 'Mapa não encontrado.' });

    const adv = getAdventureRow(String(mapRow.adventure_id));
    if (!adv) return reply.code(404).send({ error: 'Aventura não encontrada.' });
    const isGm = isCampaignGm(db, adv.campaign_id, user.id);
    if (!isGm && mvRow.helm_user_id !== user.id) {
      return reply.code(403).send({ error: 'Apenas o Mestre ou o condutor remove veículos do mapa.' });
    }

    db.sqlite.prepare('DELETE FROM map_vehicles WHERE id = ?').run(mapVehicleId);
    syncTacticalMapExploredCells(mapRow, adv.campaign_id, adv.id);
    emitAdventureSync(adv.id);
    return { ok: true };
  });

  // Mount/Dismount Coupling + GM Token Options (`isHidden`, `sizeFootprint`, `elevation`)
  app.patch('/api/tokens/:tokenId', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const tokenId = String((req.params as { tokenId: string }).tokenId);
    const tokRow = db.sqlite
      .prepare(
        `SELECT t.*, c.adventure_id, c.owner_user_id, c.controller_user_id
         FROM map_tokens t
         JOIN creatures c ON c.id = t.creature_id
         WHERE t.id = ?`
      )
      .get(tokenId) as Record<string, unknown> | undefined;
    if (!tokRow) return reply.code(404).send({ error: 'Token não encontrado.' });

    const mapRow = db.sqlite
      .prepare('SELECT * FROM maps WHERE id = ?')
      .get(String(tokRow.map_id)) as Record<string, unknown> | undefined;
    if (!mapRow) return reply.code(404).send({ error: 'Mapa não encontrado.' });

    const adv = getAdventureRow(String(tokRow.adventure_id));
    if (!adv) return reply.code(404).send({ error: 'Aventura não encontrada.' });
    const isGm = isCampaignGm(db, adv.campaign_id, user.id);
    const isController =
      tokRow.owner_user_id === user.id || tokRow.controller_user_id === user.id;

    if (!isGm && !isController) {
      return reply.code(403).send({ error: 'Sem permissão para alterar este token.' });
    }

    const schema = z.object({
      mountedOnTokenId: z.string().uuid().nullable().optional(),
      isHidden: z.boolean().optional(),
      sizeFootprint: z.number().min(0.5).max(4).optional(),
      elevation: z.number().int().min(-100).max(500).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Dados inválidos.' });

    const d = parsed.data;
    let nextX = Number(tokRow.x_cell);
    let nextY = Number(tokRow.y_cell);
    const nextMountId =
      d.mountedOnTokenId === undefined
        ? (tokRow.mounted_on_token_id as string | null)
        : d.mountedOnTokenId;

    let mountCreatureId: string | null = null;
    if (d.mountedOnTokenId) {
      if (d.mountedOnTokenId === tokenId) {
        return reply.code(400).send({ error: 'Um token não pode montar em si mesmo.' });
      }
      const mountTok = db.sqlite
        .prepare('SELECT * FROM map_tokens WHERE id = ? AND map_id = ?')
        .get(d.mountedOnTokenId, String(tokRow.map_id)) as Record<string, unknown> | undefined;
      if (!mountTok) return reply.code(404).send({ error: 'Montaria não encontrada no mapa.' });
      nextX = Number(mountTok.x_cell);
      nextY = Number(mountTok.y_cell);
      mountCreatureId = String(mountTok.creature_id);
    }

    db.runTransaction(() => {
      db.sqlite
        .prepare(
          `UPDATE map_tokens
           SET mounted_on_token_id = ?,
               x_cell = ?,
               y_cell = ?,
               is_hidden = ?,
               size_footprint = ?,
               elevation = ?
           WHERE id = ?`
        )
        .run(
          nextMountId,
          nextX,
          nextY,
          isGm && d.isHidden !== undefined ? (d.isHidden ? 1 : 0) : Number(tokRow.is_hidden),
          isGm && d.sizeFootprint !== undefined ? d.sizeFootprint : Number(tokRow.size_footprint),
          d.elevation ?? Number(tokRow.elevation ?? 0),
          tokenId
        );

      if (d.mountedOnTokenId !== undefined) {
        if (mountCreatureId) {
          db.sqlite
            .prepare(
              'UPDATE creature_links SET is_mounted = 1 WHERE adventure_id = ? AND is_active = 1 AND ((parent_creature_id = ? AND child_creature_id = ?) OR (parent_creature_id = ? AND child_creature_id = ?))'
            )
            .run(
              adv.id,
              String(tokRow.creature_id),
              mountCreatureId,
              mountCreatureId,
              String(tokRow.creature_id)
            );
        } else {
          db.sqlite
            .prepare(
              'UPDATE creature_links SET is_mounted = 0 WHERE adventure_id = ? AND (parent_creature_id = ? OR child_creature_id = ?)'
            )
            .run(adv.id, String(tokRow.creature_id), String(tokRow.creature_id));
        }
      }
    });

    syncTacticalMapExploredCells(mapRow, adv.campaign_id, adv.id);
    emitAdventureSync(
      adv.id,
      d.mountedOnTokenId !== undefined ? ['workspace', 'stage3'] : ['stage3']
    );
    return { ok: true };
  });

  app.delete('/api/tokens/:tokenId', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const tokenId = String((req.params as { tokenId: string }).tokenId);
    const tokRow = db.sqlite
      .prepare(
        `SELECT t.map_id, c.owner_user_id, c.controller_user_id
         FROM map_tokens t
         JOIN creatures c ON c.id = t.creature_id
         WHERE t.id = ?`
      )
      .get(tokenId) as
      | { map_id: string; owner_user_id: string | null; controller_user_id: string | null }
      | undefined;
    if (!tokRow) return reply.code(404).send({ error: 'Token não encontrado.' });

    const mapRow = db.sqlite
      .prepare('SELECT * FROM maps WHERE id = ?')
      .get(tokRow.map_id) as Record<string, unknown> | undefined;
    if (!mapRow) return reply.code(404).send({ error: 'Mapa não encontrado.' });

    const adv = getAdventureRow(String(mapRow.adventure_id));
    if (!adv) return reply.code(404).send({ error: 'Aventura não encontrada.' });
    const isGm = isCampaignGm(db, adv.campaign_id, user.id);
    const isController =
      tokRow.owner_user_id === user.id || tokRow.controller_user_id === user.id;
    if (!isGm && !isController) {
      return reply
        .code(403)
        .send({ error: 'Apenas o Mestre ou o controlador da ficha remove este token do mapa.' });
    }

    db.sqlite.prepare('DELETE FROM map_tokens WHERE id = ?').run(tokenId);
    syncTacticalMapExploredCells(mapRow, adv.campaign_id, adv.id);
    emitAdventureSync(adv.id);
    return { ok: true };
  });

  // ==========================================================================
  // 6. Map Light Sources (`map_light_sources`)
  // ==========================================================================
  app.post('/api/maps/:mapId/lights', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const mapId = String((req.params as { mapId: string }).mapId);
    const mapRow = db.sqlite
      .prepare('SELECT * FROM maps WHERE id = ?')
      .get(mapId) as Record<string, unknown> | undefined;
    if (!mapRow) return reply.code(404).send({ error: 'Mapa não encontrado.' });

    const adv = getAdventureRow(String(mapRow.adventure_id));
    if (!adv || !isCampaignGm(db, adv.campaign_id, user.id)) {
      return reply.code(403).send({ error: 'Apenas o Mestre posiciona fontes de luz no mapa.' });
    }

    const schema = z.object({
      label: z.string().trim().min(1).max(80).default('Braseiro / Luz'),
      lightType: z
        .enum([
          'torch',
          'oil_lamp',
          'lantern_bullseye',
          'headlight',
          'spotlight',
          'beam',
          'candle',
          'custom',
        ])
        .default('torch'),
      shape: z.enum(['radial', 'cone', 'beam']).default('radial'),
      directionDeg: z.number().min(-720).max(720).default(0),
      coneAngleDeg: z.number().min(5).max(360).default(60),
      beamWidthCells: z.number().min(0.25).max(16).default(1.2),
      attachedTokenId: z.string().uuid().nullable().optional(),
      attachedVehicleId: z.string().uuid().nullable().optional(),
      attachedItemId: z.string().uuid().nullable().optional(),
      xCell: z.number().min(-50).max(500).nullable().optional(),
      yCell: z.number().min(-50).max(500).nullable().optional(),
      brightRadiusCells: z.number().min(0.5).max(60).default(4),
      dimRadiusCells: z.number().min(0.5).max(80).default(6),
      color: z.string().trim().max(24).default('#fbbf24'),
      durationSeconds: z.number().int().min(6).nullable().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Dados de iluminação inválidos.' });

    const d = parsed.data;
    const lightId = crypto.randomUUID();
    const curTick = Number(adv.current_tick ?? 0);
    let effectId: string | null = null;
    const resolvedConeAngle = d.shape === 'radial' ? 360 : d.coneAngleDeg;

    db.runTransaction(() => {
      if (d.durationSeconds) {
        effectId = crypto.randomUUID();
        db.sqlite
          .prepare(
            `INSERT INTO active_effects (
              id, adventure_id, name, description, category, target_type, target_id,
              duration_type, duration_ticks, started_at_tick, expires_at_tick, status, visibility_scope
            ) VALUES (?, ?, ?, 'Luz posicionada no mapa ligada ao relógio', 'light', 'map_light', ?, 'finite', ?, ?, ?, 'active', 'public')`
          )
          .run(
            effectId,
            adv.id,
            `🔥 ${d.label}`,
            lightId,
            d.durationSeconds,
            curTick,
            curTick + d.durationSeconds
          );
      }

      db.sqlite
        .prepare(
          `INSERT INTO map_light_sources (
            id, map_id, attached_token_id, attached_vehicle_id, attached_item_id, label,
            light_type, shape, direction_deg, cone_angle_deg, beam_width_cells,
            x_cell, y_cell, bright_radius_cells, dim_radius_cells, color, effect_id, is_active
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`
        )
        .run(
          lightId,
          mapId,
          d.attachedTokenId ?? null,
          d.attachedVehicleId ?? null,
          d.attachedItemId ?? null,
          d.label,
          d.lightType,
          d.shape,
          ((d.directionDeg % 360) + 360) % 360,
          resolvedConeAngle,
          d.beamWidthCells,
          d.xCell ?? null,
          d.yCell ?? null,
          d.brightRadiusCells,
          Math.max(d.brightRadiusCells, d.dimRadiusCells),
          d.color,
          effectId
        );
    });

    syncTacticalMapExploredCells(mapRow, adv.campaign_id, adv.id);
    emitAdventureSync(
      adv.id,
      d.durationSeconds ? ['stage2', 'stage3'] : ['stage3']
    );
    return { id: lightId };
  });

  app.patch('/api/lights/:lightId', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const lightId = String((req.params as { lightId: string }).lightId);
    const lightRow = db.sqlite
      .prepare('SELECT * FROM map_light_sources WHERE id = ?')
      .get(lightId) as Record<string, unknown> | undefined;
    if (!lightRow) return reply.code(404).send({ error: 'Luz não encontrada.' });

    const mapRow = db.sqlite
      .prepare('SELECT * FROM maps WHERE id = ?')
      .get(String(lightRow.map_id)) as Record<string, unknown> | undefined;
    if (!mapRow) return reply.code(404).send({ error: 'Mapa não encontrado.' });

    const adv = getAdventureRow(String(mapRow.adventure_id));
    if (!adv || !isCampaignGm(db, adv.campaign_id, user.id)) {
      return reply.code(403).send({ error: 'Apenas o Mestre altera luzes do mapa.' });
    }

    const schema = z.object({
      label: z.string().trim().min(1).max(80).optional(),
      lightType: z
        .enum([
          'torch',
          'oil_lamp',
          'lantern_bullseye',
          'headlight',
          'spotlight',
          'beam',
          'candle',
          'custom',
        ])
        .optional(),
      shape: z.enum(['radial', 'cone', 'beam']).optional(),
      directionDeg: z.number().min(-720).max(720).optional(),
      coneAngleDeg: z.number().min(5).max(360).optional(),
      beamWidthCells: z.number().min(0.25).max(16).optional(),
      attachedTokenId: z.string().uuid().nullable().optional(),
      attachedVehicleId: z.string().uuid().nullable().optional(),
      color: z.string().trim().max(24).optional(),
      isActive: z.boolean().optional(),
      xCell: z.number().min(-50).max(500).nullable().optional(),
      yCell: z.number().min(-50).max(500).nullable().optional(),
      brightRadiusCells: z.number().min(0.5).max(60).optional(),
      dimRadiusCells: z.number().min(0.5).max(80).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Dados inválidos.' });

    const d = parsed.data;
    const nextShape = d.shape ?? String(lightRow.shape ?? 'radial');
    const nextBright = d.brightRadiusCells ?? Number(lightRow.bright_radius_cells);
    const nextDim = Math.max(nextBright, d.dimRadiusCells ?? Number(lightRow.dim_radius_cells));
    const nextDirection =
      d.directionDeg === undefined
        ? Number(lightRow.direction_deg ?? 0)
        : ((d.directionDeg % 360) + 360) % 360;
    const nextConeAngle =
      nextShape === 'radial'
        ? 360
        : d.coneAngleDeg ?? Number(lightRow.cone_angle_deg ?? 60);

    db.sqlite
      .prepare(
        `UPDATE map_light_sources
         SET label = ?, light_type = ?, shape = ?, direction_deg = ?, cone_angle_deg = ?, beam_width_cells = ?,
             attached_token_id = ?, attached_vehicle_id = ?, color = ?,
             is_active = ?, x_cell = ?, y_cell = ?, bright_radius_cells = ?, dim_radius_cells = ?
         WHERE id = ?`
      )
      .run(
        d.label ?? String(lightRow.label ?? 'Fonte de Luz'),
        d.lightType ?? String(lightRow.light_type ?? 'torch'),
        nextShape,
        nextDirection,
        nextConeAngle,
        d.beamWidthCells ?? Number(lightRow.beam_width_cells ?? 1.2),
        d.attachedTokenId === undefined
          ? (lightRow.attached_token_id as string | null)
          : d.attachedTokenId,
        d.attachedVehicleId === undefined
          ? (lightRow.attached_vehicle_id as string | null)
          : d.attachedVehicleId,
        d.color ?? String(lightRow.color ?? '#fbbf24'),
        d.isActive === undefined ? Number(lightRow.is_active) : d.isActive ? 1 : 0,
        d.xCell === undefined ? (lightRow.x_cell as number | null) : d.xCell,
        d.yCell === undefined ? (lightRow.y_cell as number | null) : d.yCell,
        nextBright,
        nextDim,
        lightId
      );

    syncTacticalMapExploredCells(mapRow, adv.campaign_id, adv.id);
    emitAdventureSync(adv.id);
    return { ok: true };
  });

  app.delete('/api/lights/:lightId', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const lightId = String((req.params as { lightId: string }).lightId);
    const lightRow = db.sqlite
      .prepare('SELECT map_id, effect_id FROM map_light_sources WHERE id = ?')
      .get(lightId) as { map_id: string; effect_id: string | null } | undefined;
    if (!lightRow) return reply.code(404).send({ error: 'Luz não encontrada.' });

    const mapRow = db.sqlite
      .prepare('SELECT * FROM maps WHERE id = ?')
      .get(lightRow.map_id) as Record<string, unknown> | undefined;
    if (!mapRow) return reply.code(404).send({ error: 'Mapa não encontrado.' });

    const adv = getAdventureRow(String(mapRow.adventure_id));
    if (!adv || !isCampaignGm(db, adv.campaign_id, user.id)) {
      return reply.code(403).send({ error: 'Apenas o Mestre remove luzes.' });
    }

    db.runTransaction(() => {
      if (lightRow.effect_id) {
        db.sqlite
          .prepare("UPDATE active_effects SET status = 'removed_manually' WHERE id = ?")
          .run(lightRow.effect_id);
      }
      db.sqlite.prepare('DELETE FROM map_light_sources WHERE id = ?').run(lightId);
    });

    syncTacticalMapExploredCells(mapRow, adv.campaign_id, adv.id);
    emitAdventureSync(adv.id);
    return { ok: true };
  });

  // ==========================================================================
  // 7. Initiative & Combat Turn Tracker (`turn_trackers` & `turn_participants`)
  // ==========================================================================
  app.post('/api/adventures/:adventureId/initiative/start', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const adventureId = String((req.params as { adventureId: string }).adventureId);
    const adv = getAdventureRow(adventureId);
    if (!adv || !isCampaignGm(db, adv.campaign_id, user.id)) {
      return reply.code(403).send({ error: 'Apenas o Mestre inicia o rastreador de iniciativa.' });
    }

    const schema = z.object({
      mapId: z.string().uuid().nullable().optional(),
      participants: z
        .array(
          z.object({
            creatureId: z.string().uuid(),
            initiativeScore: z.number().optional(),
          })
        )
        .optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Dados de iniciativa inválidos.' });

    const d = parsed.data;
    const combatMeta = buildCreatureCombatMetaMap(db, adventureId);

    let entries = d.participants ?? [];
    if (entries.length === 0) {
      // Auto-populate from tokens on `mapId` (or active PCs/NPCs in adventure)
      if (d.mapId) {
        const tks = db.sqlite
          .prepare('SELECT creature_id FROM map_tokens WHERE map_id = ?')
          .all(d.mapId) as Array<{ creature_id: string }>;
        entries = tks.map((t) => ({ creatureId: t.creature_id }));
      }
      if (entries.length === 0) {
        const crs = db.sqlite
          .prepare(
            "SELECT id FROM creatures WHERE adventure_id = ? AND is_archived = 0 AND kind IN ('pc', 'monster_instance', 'companion')"
          )
          .all(adventureId) as Array<{ id: string }>;
        entries = crs.map((c) => ({ creatureId: c.id }));
      }
    }

    const resolved = entries
      .map((e) => {
        const meta = combatMeta.get(e.creatureId);
        const bonus = meta?.initiativeBonus ?? Math.floor(((meta?.dexScore ?? 10) - 10) / 2);
        const autoScore =
          meta?.hasExplicitInitiativeStat && bonus >= 20
            ? bonus
            : rollUniformDie('d20') + bonus;
        return {
          creatureId: e.creatureId,
          score: e.initiativeScore ?? autoScore,
        };
      })
      .sort((a, b) => b.score - a.score);

    const trackerId = crypto.randomUUID();
    const liveSessionId = getLiveSessionId(adventureId);

    db.runTransaction(() => {
      db.sqlite
        .prepare('UPDATE turn_trackers SET is_active = 0 WHERE adventure_id = ? AND is_active = 1')
        .run(adventureId);

      db.sqlite
        .prepare(
          `INSERT INTO turn_trackers (
            id, adventure_id, session_id, map_id, round_number, current_turn_index, is_active
          ) VALUES (?, ?, ?, ?, 1, 0, 1)`
        )
        .run(trackerId, adventureId, liveSessionId, d.mapId ?? null);

      const insPart = db.sqlite.prepare(`
        INSERT OR IGNORE INTO turn_participants (
          id, tracker_id, creature_id, initiative_score, sort_order, has_acted
        ) VALUES (?, ?, ?, ?, ?, 0)
      `);

      resolved.forEach((p, idx) => {
        insPart.run(crypto.randomUUID(), trackerId, p.creatureId, p.score, idx);
      });
    });

    emitAdventureSync(adventureId);
    return { id: trackerId, count: resolved.length };
  });

  app.post('/api/adventures/:adventureId/initiative/participants', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const adventureId = String((req.params as { adventureId: string }).adventureId);
    const adv = getAdventureRow(adventureId);
    if (!adv || !isCampaignGm(db, adv.campaign_id, user.id)) {
      return reply.code(403).send({ error: 'Apenas o Mestre edita a ordem de iniciativa.' });
    }

    const tracker = db.sqlite
      .prepare(
        'SELECT * FROM turn_trackers WHERE adventure_id = ? AND is_active = 1 ORDER BY created_at DESC LIMIT 1'
      )
      .get(adventureId) as Record<string, unknown> | undefined;
    if (!tracker) return reply.code(404).send({ error: 'Nenhum combate ativo.' });

    const schema = z.object({
      creatureId: z.string().uuid(),
      initiativeScore: z.number(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Iniciativa inválida.' });

    const tid = String(tracker.id);

    db.runTransaction(() => {
      db.sqlite
        .prepare(
          `INSERT INTO turn_participants (id, tracker_id, creature_id, initiative_score, sort_order, has_acted)
           VALUES (?, ?, ?, ?, 999, 0)
           ON CONFLICT(tracker_id, creature_id) DO UPDATE
           SET initiative_score = excluded.initiative_score`
        )
        .run(crypto.randomUUID(), tid, parsed.data.creatureId, parsed.data.initiativeScore);

      const all = db.sqlite
        .prepare('SELECT id FROM turn_participants WHERE tracker_id = ? ORDER BY initiative_score DESC')
        .all(tid) as Array<{ id: string }>;
      const upd = db.sqlite.prepare('UPDATE turn_participants SET sort_order = ? WHERE id = ?');
      all.forEach((row, idx) => upd.run(idx, row.id));
    });

    emitAdventureSync(adventureId);
    return { ok: true };
  });

  app.post('/api/adventures/:adventureId/initiative/next', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const adventureId = String((req.params as { adventureId: string }).adventureId);
    const adv = getAdventureRow(adventureId);
    if (!adv || !isCampaignGm(db, adv.campaign_id, user.id)) {
      return reply.code(403).send({ error: 'Apenas o Mestre avança o turno de iniciativa.' });
    }

    const tracker = db.sqlite
      .prepare(
        'SELECT * FROM turn_trackers WHERE adventure_id = ? AND is_active = 1 ORDER BY created_at DESC LIMIT 1'
      )
      .get(adventureId) as Record<string, unknown> | undefined;
    if (!tracker) return reply.code(404).send({ error: 'Nenhum rastreador de iniciativa ativo.' });

    const tid = String(tracker.id);
    const parts = db.sqlite
      .prepare('SELECT * FROM turn_participants WHERE tracker_id = ? ORDER BY sort_order ASC')
      .all(tid) as Array<Record<string, unknown>>;
    if (parts.length === 0) return reply.code(400).send({ error: 'Sem participantes na iniciativa.' });

    const curIdx = Math.min(Number(tracker.current_turn_index ?? 0), parts.length - 1);
    let nextIdx = curIdx + 1;
    let nextRound = Number(tracker.round_number ?? 1);
    const wrappedNewRound = nextIdx >= parts.length;

    if (wrappedNewRound) {
      nextIdx = 0;
      nextRound += 1;
    }

    db.runTransaction(() => {
      if (wrappedNewRound) {
        db.sqlite
          .prepare('UPDATE turn_participants SET has_acted = 0 WHERE tracker_id = ?')
          .run(tid);
      } else {
        db.sqlite
          .prepare('UPDATE turn_participants SET has_acted = 1 WHERE id = ?')
          .run(String(parts[curIdx]!.id));
      }

      db.sqlite
        .prepare('UPDATE turn_trackers SET round_number = ?, current_turn_index = ? WHERE id = ?')
        .run(nextRound, nextIdx, tid);
    });

    emitAdventureSync(adventureId);
    return { ok: true, roundNumber: nextRound, currentTurnIndex: nextIdx, wrappedNewRound };
  });

  app.post('/api/adventures/:adventureId/initiative/end', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const adventureId = String((req.params as { adventureId: string }).adventureId);
    const adv = getAdventureRow(adventureId);
    if (!adv || !isCampaignGm(db, adv.campaign_id, user.id)) {
      return reply.code(403).send({ error: 'Apenas o Mestre encerra a iniciativa.' });
    }

    db.sqlite
      .prepare('UPDATE turn_trackers SET is_active = 0 WHERE adventure_id = ? AND is_active = 1')
      .run(adventureId);

    emitAdventureSync(adventureId);
    return { ok: true };
  });
}
