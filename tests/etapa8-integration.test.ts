import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  computeReachableCells,
  computeVisibilityGrid,
} from '../src/shared/engine/tactical-map.js';
import type {
  AdventureWorkspacePayload,
  RuleTemplateSummary,
  UserProfile,
} from '../src/shared/etapa1-types.js';
import type {
  ClockAdvancePreviewPayload,
  Stage2SupplementPayload,
} from '../src/shared/etapa2-types.js';
import {
  VISION_BRIGHT,
  VISION_UNKNOWN,
  type Stage3SupplementPayload,
} from '../src/shared/etapa3-types.js';
import { describeTemplateField } from '../src/client/pages/TemplatesLibraryPage.js';
import { startRpgDeskServer } from '../src/server/index.js';

const cleanupFns: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanupFns.length > 0) {
    const fn = cleanupFns.pop()!;
    await fn();
  }
});

describe('Stage 8 End-to-End Invariants (Chest Selection & Direct Delete, Custom Turn Clock, Locks, Wall HP Breaching, Directional Cone/Beam Lights, Session Chronicle Sync, Categorized System Descriptions & Full Removals)', () => {
  it('validates all 8 Stage 8 additions across SQLite WAL, tactical engine, and HTTP routes', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rpgdesk-stage8-'));
    const srv = await startRpgDeskServer({ port: 0, dataDir: tmpDir });
    const addr = srv.app.server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 3098;
    const base = `http://127.0.0.1:${port}`;

    cleanupFns.push(async () => {
      await srv.shutdown();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    async function callApi<T>(
      urlPath: string,
      opts: { method?: string; token?: string; json?: unknown } = {}
    ): Promise<{ status: number; data: T }> {
      const headers: Record<string, string> = {};
      if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
      if (opts.json !== undefined) headers['Content-Type'] = 'application/json';

      const res = await fetch(`${base}${urlPath}`, {
        method: opts.method ?? 'GET',
        headers,
        body: opts.json !== undefined ? JSON.stringify(opts.json) : undefined,
      });
      const data = (await res.json()) as T;
      return { status: res.status, data };
    }

    // 1. Bootstrap GM & Register Player
    const bootGm = await callApi<{ user: UserProfile; token: string }>('/api/auth/bootstrap', {
      method: 'POST',
      json: {
        username: 'mestre_etapa8',
        email: 'gm8@rpgdesk.local',
        displayName: 'Mestre Etapa 8',
        password: 'password123',
      },
    });
    expect(bootGm.status).toBe(200);
    const gmToken = bootGm.data.token;

    const regPlayer = await callApi<{ user: UserProfile; token: string }>('/api/auth/register', {
      method: 'POST',
      json: {
        username: 'jogador_etapa8',
        email: 'p8@rpgdesk.local',
        displayName: 'Jogador Etapa 8',
        password: 'password123',
      },
    });
    expect(regPlayer.status).toBe(200);
    const playerToken = regPlayer.data.token;
    const playerId = regPlayer.data.user.id;

    // 2. Templates Library: Custom System with Field Descriptions (`config.helperText`)
    const customTplRes = await callApi<{ id: string; name: string }>('/api/templates', {
      method: 'POST',
      token: gmToken,
      json: {
        name: 'Noite de Vapor',
        systemFamily: 'Steampunk',
        versionLabel: 'v1.2',
        description: 'Sistema com descrições detalhadas por campo.',
        fields: [
          {
            section: 'Atributos',
            fieldKey: 'vigor',
            label: 'Vigor Mecânico',
            fieldType: 'number',
            defaultValue: { value: 12 },
            config: { helperText: 'Mede a resistência física e tolerância à pressão de vapor.' },
          },
          {
            section: 'Vitalidade',
            fieldKey: 'pv',
            label: 'Pontos de Vida',
            fieldType: 'resource_bar',
            defaultValue: { current: 20, max: 20 },
            isHpStat: true,
          },
          {
            section: 'Movimento',
            fieldKey: 'mov',
            label: 'Deslocamento',
            fieldType: 'number',
            defaultValue: { value: 9 },
            config: { unit: 'm' },
            isMovementStat: true,
          },
        ],
      },
    });
    expect(customTplRes.status).toBe(200);

    const templatesRes = await callApi<RuleTemplateSummary[]>('/api/templates', { token: gmToken });
    const createdTpl = templatesRes.data.find((t) => t.id === customTplRes.data.id)!;
    expect(createdTpl.systemFamily).toBe('Steampunk');
    const vigorField = createdTpl.fields!.find((f) => f.fieldKey === 'vigor')!;
    expect(vigorField.config.helperText).toContain('tolerância à pressão de vapor');
    expect(describeTemplateField(vigorField)).toContain('tolerância à pressão de vapor');
    const pvField = createdTpl.fields!.find((f) => f.fieldKey === 'pv')!;
    expect(describeTemplateField(pvField)).toContain('tokens do mapa');

    // Create Campaign, Invite Player, Create Adventure
    const campRes = await callApi<{ id: string }>('/api/campaigns', {
      method: 'POST',
      token: gmToken,
      json: {
        name: 'Crônicas da Fortaleza',
        systemName: 'Noite de Vapor',
        creatorRole: 'gm',
      },
    });
    const campaignId = campRes.data.id;

    const invRes = await callApi<{ id: string }>(`/api/campaigns/${campaignId}/invites`, {
      method: 'POST',
      token: gmToken,
      json: { targetUsernameOrId: playerId, proposedRole: 'player' },
    });
    await callApi(`/api/invites/${invRes.data.id}/respond`, {
      method: 'POST',
      token: playerToken,
      json: { decision: 'accept' },
    });

    const advRes = await callApi<{ id: string }>(`/api/campaigns/${campaignId}/adventures`, {
      method: 'POST',
      token: gmToken,
      json: { name: 'Invasão Noturna', templateId: customTplRes.data.id },
    });
    const adventureId = advRes.data.id;

    const pcRes = await callApi<{ id: string }>(`/api/adventures/${adventureId}/creatures`, {
      method: 'POST',
      token: gmToken,
      json: {
        kind: 'pc',
        name: 'Arthur',
        ownerUserId: playerId,
        controllerUserId: playerId,
        visibilityScope: 'public',
      },
    });
    const pcId = pcRes.data.id;

    // 3. Chests (`Baús`): Choose Specific Chest for Item + Direct Delete Item & Chest Without Transfer
    const chestA = await callApi<{ id: string }>(`/api/adventures/${adventureId}/containers`, {
      method: 'POST',
      token: gmToken,
      json: { title: 'Baú da Guarda', visibilityScope: 'public' },
    });
    const chestB = await callApi<{ id: string }>(`/api/adventures/${adventureId}/containers`, {
      method: 'POST',
      token: gmToken,
      json: { title: 'Cofre do Alquimista', visibilityScope: 'public' },
    });
    expect(chestA.status).toBe(200);
    expect(chestB.status).toBe(200);

    const potionItem = await callApi<{ id: string }>(`/api/adventures/${adventureId}/items`, {
      method: 'POST',
      token: gmToken,
      json: {
        name: 'Elixir Rubro',
        quantity: 2,
        containerType: 'map_pin',
        containerPinId: chestB.data.id,
        visibilityScope: 'public',
      },
    });
    expect(potionItem.status).toBe(200);

    const daggerItem = await callApi<{ id: string }>(`/api/adventures/${adventureId}/items`, {
      method: 'POST',
      token: gmToken,
      json: {
        name: 'Adaga Enferrujada',
        quantity: 1,
        containerType: 'map_pin',
        containerPinId: chestA.data.id,
        visibilityScope: 'public',
      },
    });
    expect(daggerItem.status).toBe(200);

    let ws = await callApi<AdventureWorkspacePayload>(`/api/adventures/${adventureId}/workspace`, {
      token: gmToken,
    });
    const elixirInWs = ws.data.items.find((i) => i.id === potionItem.data.id)!;
    expect(elixirInWs.containerType).toBe('map_pin');
    expect(elixirInWs.containerPinId).toBe(chestB.data.id);

    // Direct delete item WITHOUT transferring to any creature first
    const delDagger = await callApi(`/api/items/${daggerItem.data.id}`, {
      method: 'DELETE',
      token: gmToken,
    });
    expect(delDagger.status).toBe(200);

    // Delete Chest B directly (automatically cleans up items inside Chest B)
    const delChestB = await callApi(`/api/containers/${chestB.data.id}`, {
      method: 'DELETE',
      token: gmToken,
    });
    expect(delChestB.status).toBe(200);

    ws = await callApi<AdventureWorkspacePayload>(`/api/adventures/${adventureId}/workspace`, {
      token: gmToken,
    });
    expect(ws.data.items.some((i) => i.id === daggerItem.data.id)).toBe(false);
    expect(ws.data.items.some((i) => i.id === potionItem.data.id)).toBe(false);
    expect(ws.data.lootContainers.some((c) => c.id === chestB.data.id)).toBe(false);

    // 4. Customizable Turn Durations (`clockScale: 'custom'` + `secondsPerStepOverride`)
    const setCustomClock = await callApi(`/api/adventures/${adventureId}/clock-scale`, {
      method: 'PATCH',
      token: gmToken,
      json: { clockScale: 'custom', secondsPerStep: 180 }, // 3 minutes per turn
    });
    expect(setCustomClock.status).toBe(200);

    ws = await callApi<AdventureWorkspacePayload>(`/api/adventures/${adventureId}/workspace`, {
      token: gmToken,
    });
    expect(ws.data.adventure.clockScale).toBe('custom');
    expect(ws.data.adventure.secondsPerStep).toBe(180);

    const previewCustom = await callApi<ClockAdvancePreviewPayload>(
      `/api/adventures/${adventureId}/clock/preview`,
      {
        method: 'POST',
        token: gmToken,
        json: { steps: 2, clockScale: 'custom', secondsPerStepOverride: 45 },
      }
    );
    expect(previewCustom.status).toBe(200);
    expect(previewCustom.data.secondsPerStep).toBe(45);
    expect(previewCustom.data.toTick - previewCustom.data.fromTick).toBe(90);

    const confirmCustom = await callApi<{ ok: boolean; toTick: number }>(
      `/api/adventures/${adventureId}/clock/confirm`,
      {
        method: 'POST',
        token: gmToken,
        json: { steps: 2, clockScale: 'custom', secondsPerStepOverride: 45 },
      }
    );
    expect(confirmCustom.status).toBe(200);
    expect(confirmCustom.data.toTick).toBe(90);

    // 5. Doors/Windows Lock Status, Wall HP Breaching & Directional Lighting (Cone & Beam)
    const mapRes = await callApi<{ id: string }>(`/api/adventures/${adventureId}/maps`, {
      method: 'POST',
      token: gmToken,
      json: {
        name: 'Pátio Escuro',
        mapType: 'tactical',
        widthPx: 1000,
        heightPx: 1000,
        gridSizePx: 50,
        metersPerCell: 1.5,
        ambientLight: 'dark',
        isActiveScene: true,
      },
    });
    const mapId = mapRes.data.id;

    // Room Creation + Editing (`POST /api/maps/:mapId/rooms` + `PATCH /api/rooms/:roomId`)
    const roomCreate = await callApi<{ id: string }>(`/api/maps/${mapId}/rooms`, {
      method: 'POST',
      token: gmToken,
      json: {
        name: 'Antessala',
        description: 'Entrada de pedra',
        color: '#d97706',
        visibilityScope: 'gm_only',
        polygonPoints: [
          { x: 0, y: 0 },
          { x: 3, y: 0 },
          { x: 3, y: 3 },
          { x: 0, y: 3 },
        ],
      },
    });
    expect(roomCreate.status).toBe(200);

    const roomEdit = await callApi(`/api/rooms/${roomCreate.data.id}`, {
      method: 'PATCH',
      token: gmToken,
      json: {
        name: 'Salão da Guarda',
        visibilityScope: 'public',
        color: '#10b981',
      },
    });
    expect(roomEdit.status).toBe(200);

    // Locked Door between (2,0)-(2,1)
    const doorRes = await callApi<{ id: string }>(`/api/maps/${mapId}/walls`, {
      method: 'POST',
      token: gmToken,
      json: {
        x1: 2,
        y1: 0,
        x2: 2,
        y2: 1,
        wallKind: 'door',
        isOpen: false,
        isLocked: true,
        lockDc: 15,
        hpMax: 20,
        hpCurrent: 20,
      },
    });
    expect(doorRes.status).toBe(200);
    const doorId = doorRes.data.id;

    // Player tries to open locked door -> 409 blocked!
    const playerTryLocked = await callApi<{ error: string }>(`/api/walls/${doorId}`, {
      method: 'PATCH',
      token: playerToken,
      json: { isOpen: true },
    });
    expect(playerTryLocked.status).toBe(409);

    // GM unlocks door -> Player can now open it!
    const gmUnlock = await callApi(`/api/walls/${doorId}`, {
      method: 'PATCH',
      token: gmToken,
      json: { isLocked: false },
    });
    expect(gmUnlock.status).toBe(200);

    const playerOpenUnlocked = await callApi(`/api/walls/${doorId}`, {
      method: 'PATCH',
      token: playerToken,
      json: { isOpen: true },
    });
    expect(playerOpenUnlocked.status).toBe(200);

    // Destructible Wall along x = 4 from y = 0 to y = 6 blocking movement and sight from (2,3) to (6,3)
    const wallRes = await callApi<{ id: string }>(`/api/maps/${mapId}/walls`, {
      method: 'POST',
      token: gmToken,
      json: {
        x1: 4,
        y1: 0,
        x2: 4,
        y2: 6,
        wallKind: 'wall',
        hpMax: 50,
        hpCurrent: 50,
      },
    });
    expect(wallRes.status).toBe(200);
    const wallId = wallRes.data.id;

    // Place Directional Cone Headlight at (2.5, 3.5) pointing East (0 deg, 50 deg cone, bright 6 cells = 9m)
    const coneLightRes = await callApi<{ id: string }>(`/api/maps/${mapId}/lights`, {
      method: 'POST',
      token: gmToken,
      json: {
        label: 'Farol do Blindado',
        xCell: 2.5,
        yCell: 3.5,
        brightRadiusCells: 6,
        dimRadiusCells: 8,
        color: '#fef08a',
        lightType: 'headlight',
        shape: 'cone',
        directionDeg: 0,
        coneAngleDeg: 50,
      },
    });
    expect(coneLightRes.status).toBe(200);

    let s3 = await callApi<Stage3SupplementPayload>(
      `/api/adventures/${adventureId}/stage3`,
      { token: gmToken }
    );
    const loadedWalls = s3.data.wallsByMap[mapId] ?? [];
    const loadedLights = s3.data.lightsByMap[mapId] ?? [];

    // Verify while wall has 50 HP:
    // - Cell (3,3) in front of headlight before wall is VISION_BRIGHT
    // - Cell (0,3) behind the directional cone headlight is VISION_UNKNOWN (cone does NOT illuminate behind!)
    // - Cell (5,3) behind intact wall is VISION_UNKNOWN (wall blocks cone light & vision)
    const visIntact = computeVisibilityGrid({
      gridCols: 20,
      gridRows: 20,
      metersPerCell: 1.5,
      ambientLight: 'dark',
      walls: loadedWalls,
      cellOverrides: [],
      previouslyExplored: [],
      observers: [
        {
          xCell: 2,
          yCell: 3,
          sizeFootprint: 1,
          normalMeters: 18,
          infravisionMeters: 0,
        },
      ],
      lights: loadedLights
        .filter((l) => l.isActive && l.xCell !== null && l.yCell !== null)
        .map((l) => ({
          xCell: l.xCell!,
          yCell: l.yCell!,
          brightRadiusCells: l.brightRadiusCells,
          dimRadiusCells: l.dimRadiusCells,
          shape: l.shape,
          directionDeg: l.directionDeg,
          coneAngleDeg: l.coneAngleDeg,
          beamWidthCells: l.beamWidthCells,
        })),
    });
    expect(visIntact.states[3 * 20 + 3]).toBe(VISION_BRIGHT);
    expect(visIntact.states[3 * 20 + 0]).toBe(VISION_UNKNOWN);
    expect(visIntact.states[3 * 20 + 5]).toBe(VISION_UNKNOWN);

    const reachIntact = computeReachableCells({
      gridCols: 20,
      gridRows: 20,
      metersPerCell: 1.5,
      occupationMode: 'blocked',
      token: {
        id: 'tok_test',
        xCell: 2,
        yCell: 3,
        sizeFootprint: 1,
        mountedOnTokenId: null,
      },
      maxMovementMeters: 9,
      cellOverrides: [],
      walls: loadedWalls,
      otherTokens: [],
    });
    expect(reachIntact.some((c) => c.cellX === 5 && c.cellY === 3)).toBe(false);

    // Breach / Destroy Wall (`hpDelta: -50` -> `hpCurrent = 0`)
    const destroyWall = await callApi(`/api/walls/${wallId}`, {
      method: 'PATCH',
      token: gmToken,
      json: { hpDelta: -50 },
    });
    expect(destroyWall.status).toBe(200);

    s3 = await callApi<Stage3SupplementPayload>(
      `/api/adventures/${adventureId}/stage3`,
      { token: gmToken }
    );
    const wallsAfterBreach = s3.data.wallsByMap[mapId] ?? [];
    const breachedWall = wallsAfterBreach.find((w) => w.id === wallId)!;
    expect(breachedWall.hpCurrent).toBe(0);

    // Now cone light and movement pass straight through the shattered wall to (5,3), while (0,3) behind cone stays dark!
    const visBreached = computeVisibilityGrid({
      gridCols: 20,
      gridRows: 20,
      metersPerCell: 1.5,
      ambientLight: 'dark',
      walls: wallsAfterBreach,
      cellOverrides: [],
      previouslyExplored: [],
      observers: [
        {
          xCell: 2,
          yCell: 3,
          sizeFootprint: 1,
          normalMeters: 18,
          infravisionMeters: 0,
        },
      ],
      lights: loadedLights
        .filter((l) => l.isActive && l.xCell !== null && l.yCell !== null)
        .map((l) => ({
          xCell: l.xCell!,
          yCell: l.yCell!,
          brightRadiusCells: l.brightRadiusCells,
          dimRadiusCells: l.dimRadiusCells,
          shape: l.shape,
          directionDeg: l.directionDeg,
          coneAngleDeg: l.coneAngleDeg,
          beamWidthCells: l.beamWidthCells,
        })),
    });
    expect(visBreached.states[3 * 20 + 5]).toBe(VISION_BRIGHT);
    expect(visBreached.states[3 * 20 + 0]).toBe(VISION_UNKNOWN);

    const reachBreached = computeReachableCells({
      gridCols: 20,
      gridRows: 20,
      metersPerCell: 1.5,
      occupationMode: 'blocked',
      token: {
        id: 'tok_test',
        xCell: 2,
        yCell: 3,
        sizeFootprint: 1,
        mountedOnTokenId: null,
      },
      maxMovementMeters: 9,
      cellOverrides: [],
      walls: wallsAfterBreach,
      otherTokens: [],
    });
    expect(reachBreached.some((c) => c.cellX === 5 && c.cellY === 3)).toBe(true);

    // 6. Session Summaries Published to Chronicle (`narrativeLogs`) & Preserved After Session Ends
    const startSess = await callApi<{ id: string; sessionNumber: number }>(
      `/api/adventures/${adventureId}/sessions`,
      {
        method: 'POST',
        token: gmToken,
        json: { title: 'O Portão Estilhaçado' },
      }
    );
    expect(startSess.status).toBe(200);
    const sessionId = startSess.data.id;

    const publishSummary = await callApi(`/api/sessions/${sessionId}`, {
      method: 'PATCH',
      token: gmToken,
      json: {
        chronicleSummary: 'Arthur iluminou o pátio com o farol e derrubou o muro leste.',
      },
    });
    expect(publishSummary.status).toBe(200);

    // End the session and verify the summary STILL remains in `narrativeLogs` AND `sessions`!
    const endSess = await callApi(`/api/sessions/${sessionId}`, {
      method: 'PATCH',
      token: gmToken,
      json: {
        endSession: true,
        chronicleSummary:
          'Arthur iluminou o pátio com o farol, derrubou o muro leste e garantiu o forte.',
      },
    });
    expect(endSess.status).toBe(200);

    const s2 = await callApi<Stage2SupplementPayload>(
      `/api/adventures/${adventureId}/stage2`,
      { token: playerToken }
    );
    expect(s2.status).toBe(200);
    expect(s2.data.activeSession).toBeNull();
    expect(s2.data.sessions.some((s) => s.id === sessionId && s.status === 'ended')).toBe(true);
    const publishedLog = s2.data.narrativeLogs.find(
      (l) => l.payload?.kind === 'session_summary' && l.sessionId === sessionId
    );
    expect(publishedLog).toBeDefined();
    expect(publishedLog!.content).toContain('garantiu o forte');

    // Delete narrative log entry directly
    const delLog = await callApi(`/api/logs/${publishedLog!.id}`, {
      method: 'DELETE',
      token: gmToken,
    });
    expect(delLog.status).toBe(200);

    // 7. Full Removal Capabilities (Player removes own Token; Delete Creature carrying items; Delete Map, Adventure & Campaign)
    const placeToken = await callApi<{ id: string }>(`/api/maps/${mapId}/tokens`, {
      method: 'POST',
      token: playerToken,
      json: { creatureId: pcId, xCell: 2, yCell: 3 },
    });
    expect(placeToken.status).toBe(200);

    const playerRemoveOwnToken = await callApi(`/api/tokens/${placeToken.data.id}`, {
      method: 'DELETE',
      token: playerToken,
    });
    expect(playerRemoveOwnToken.status).toBe(200);

    // Give Arthur an item, then delete Arthur's sheet permanently (verifies items CHECK constraint safety!)
    const pcSword = await callApi<{ id: string }>(`/api/adventures/${adventureId}/items`, {
      method: 'POST',
      token: playerToken,
      json: {
        name: 'Sabre de Engrenagem',
        containerType: 'creature',
        containerCreatureId: pcId,
      },
    });
    expect(pcSword.status).toBe(200);

    const delPc = await callApi(`/api/creatures/${pcId}`, {
      method: 'DELETE',
      token: playerToken,
    });
    expect(delPc.status).toBe(200);

    const delMap = await callApi(`/api/maps/${mapId}`, {
      method: 'DELETE',
      token: gmToken,
    });
    expect(delMap.status).toBe(200);

    const delAdv = await callApi(`/api/adventures/${adventureId}`, {
      method: 'DELETE',
      token: gmToken,
    });
    expect(delAdv.status).toBe(200);

    const delCamp = await callApi(`/api/campaigns/${campaignId}`, {
      method: 'DELETE',
      token: gmToken,
    });
    expect(delCamp.status).toBe(200);
  });
});
