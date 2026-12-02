import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type {
  AdventureWorkspacePayload,
  RuleTemplateSummary,
  UserProfile,
} from '../src/shared/etapa1-types.js';
import type {
  ClockAdvancePreviewPayload,
  Stage2SupplementPayload,
} from '../src/shared/etapa2-types.js';
import type { Stage3SupplementPayload } from '../src/shared/etapa3-types.js';
import { startRpgDeskServer } from '../src/server/index.js';

const cleanupFns: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanupFns.length > 0) {
    const fn = cleanupFns.pop()!;
    await fn();
  }
});

describe('Stages 5, 6 & 7 End-to-End Invariants (Rooms, Wall Splits, Weighted Terrain/Obstacles, Vehicles, Multi-Effect Climates & Custom Systems)', () => {
  it('validates versioned presets & custom system builder, room tags & privacy, collinear wall splitting, weighted terrain/obstacle movement, draft vehicles with cargo limits, and progressive climate exposure', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rpgdesk-stage567-'));
    const srv = await startRpgDeskServer({ port: 0, dataDir: tmpDir });
    const addr = srv.app.server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 3099;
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

    // 1. Bootstrap GM + Register Player
    const bootGm = await callApi<{ user: UserProfile; token: string }>('/api/auth/bootstrap', {
      method: 'POST',
      json: {
        username: 'mestre_daniel',
        email: 'daniel@rpgdesk.local',
        displayName: 'Daniel Mestre',
        password: 'password123',
      },
    });
    expect(bootGm.status).toBe(200);
    const gmToken = bootGm.data.token;

    const regPlayer = await callApi<{ user: UserProfile; token: string }>('/api/auth/register', {
      method: 'POST',
      json: {
        username: 'ana_player',
        email: 'ana@rpgdesk.local',
        displayName: 'Ana Jogadora',
        password: 'password123',
      },
    });
    expect(regPlayer.status).toBe(200);
    const playerToken = regPlayer.data.token;
    const playerId = regPlayer.data.user.id;

    // 2. Etapa 7: Verify all 7 Official System Presets & Create a Custom Universe Preset
    const tplList = await callApi<RuleTemplateSummary[]>('/api/templates', { token: gmToken });
    expect(tplList.status).toBe(200);
    const presetIds = new Set(tplList.data.map((t) => t.id));
    expect(presetIds.has('preset_old_dragon')).toBe(true);
    expect(presetIds.has('preset_old_dragon_2e')).toBe(true);
    expect(presetIds.has('preset_dnd_5e_2014')).toBe(true);
    expect(presetIds.has('preset_dnd_5e_2024')).toBe(true);
    expect(presetIds.has('preset_dnd_35e')).toBe(true);
    expect(presetIds.has('preset_horror_d100_7e')).toBe(true);
    expect(presetIds.has('preset_cyberpunk_v1')).toBe(true);

    const customSysRes = await callApi<{ id: string; name: string }>('/api/templates', {
      method: 'POST',
      token: gmToken,
      json: {
        name: 'Crônicas Steampunk',
        systemFamily: 'Vapor & Engrenagens',
        versionLabel: 'v2.1',
        description: 'Sistema customizado com seções de Ficha do Jogador e Itens.',
        fields: [
          {
            section: 'Ficha do Jogador',
            fieldKey: 'vida_vapor',
            label: 'Integridade Vital',
            fieldType: 'resource_bar',
            defaultValue: { current: 18, max: 18 },
            isHpStat: true,
          },
          {
            section: 'Ficha do Jogador',
            fieldKey: 'forca',
            label: 'Força',
            fieldType: 'number',
            defaultValue: { value: 14 },
          },
          {
            section: 'Ficha do Jogador',
            fieldKey: 'destreza',
            label: 'Destreza',
            fieldType: 'number',
            defaultValue: { value: 16 },
          },
          {
            section: 'Ficha do Jogador',
            fieldKey: 'inspirado',
            label: 'Inspirado',
            fieldType: 'number',
            defaultValue: { value: 1 },
            config: { widget: 'boolean' },
          },
          {
            section: 'Combate',
            fieldKey: 'blindagem',
            label: 'Blindagem (CA)',
            fieldType: 'formula',
            formulaExpr: '10 + mod(destreza)',
            isDefenseStat: true,
          },
          {
            section: 'Combate',
            fieldKey: 'reacao',
            label: 'Reação',
            fieldType: 'formula',
            formulaExpr: 'mod(destreza) + 2',
            isInitiativeStat: true,
          },
          {
            section: 'Combate',
            fieldKey: 'passo',
            label: 'Passo Tático',
            fieldType: 'number',
            defaultValue: { value: 9 },
            config: { unit: 'm' },
            isMovementStat: true,
          },
          {
            section: 'Itens',
            fieldKey: 'arma_equipada',
            label: 'Arma Principal',
            fieldType: 'text',
            defaultValue: { text: 'Sabre de Latão' },
            config: { itemSlotCategory: 'weapon' },
          },
          {
            section: 'Itens',
            fieldKey: 'bagagens',
            label: 'Bagagens',
            fieldType: 'list',
            defaultValue: { items: ['Kit de Engrenagens'] },
            config: { itemSlotCategory: 'luggage' },
          },
        ],
      },
    });
    expect(customSysRes.status).toBe(200);
    const customTemplateId = customSysRes.data.id;

    // Create Campaign + Invite Player + Create Adventure using Custom System Template
    const campRes = await callApi<{ id: string }>('/api/campaigns', {
      method: 'POST',
      token: gmToken,
      json: {
        name: 'Expedição do Deserto de Ferro',
        systemName: 'Crônicas Steampunk',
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
      json: { name: 'Oásis das Ruínas', templateId: customTemplateId },
    });
    expect(advRes.status).toBe(200);
    const adventureId = advRes.data.id;

    // Create Heroine PC + Draft Horse Companion
    const pcRes = await callApi<{ id: string }>(`/api/adventures/${adventureId}/creatures`, {
      method: 'POST',
      token: gmToken,
      json: {
        kind: 'pc',
        name: 'Helena',
        ownerUserId: playerId,
        controllerUserId: playerId,
        visibilityScope: 'public',
      },
    });
    const pcId = pcRes.data.id;

    const horseRes = await callApi<{ id: string }>(`/api/adventures/${adventureId}/creatures`, {
      method: 'POST',
      token: gmToken,
      json: {
        kind: 'companion',
        name: 'Trovão (Cavalo de Tração)',
        sizeCategory: 'large',
        visibilityScope: 'public',
      },
    });
    const horseId = horseRes.data.id;

    // Verify Custom System Formulas & Role Bindings on PC (`destreza = 16` -> `mod = +3`, `blindagem = 13`, `reacao = +5`)
    const wsCheck = await callApi<AdventureWorkspacePayload>(
      `/api/adventures/${adventureId}/workspace`,
      { token: playerToken }
    );
    expect(wsCheck.status).toBe(200);
    const blindagemField = wsCheck.data.sheetFields.find((f) => f.fieldKey === 'blindagem')!;
    const reacaoField = wsCheck.data.sheetFields.find((f) => f.fieldKey === 'reacao')!;
    const helena = wsCheck.data.creatures.find((c) => c.id === pcId)!;
    expect(blindagemField.isDefenseStat).toBe(true);
    expect(reacaoField.isInitiativeStat).toBe(true);
    expect(helena.fieldValues[blindagemField.id]).toEqual({ cached_value: 13 });
    expect(helena.fieldValues[reacaoField.id]).toEqual({ cached_value: 5 });

    // 3. Etapa 5: Tactical Map Rooms, Collinear Wall Split & Weighted Terrain / Obstacles
    const mapRes = await callApi<{ id: string }>(`/api/adventures/${adventureId}/maps`, {
      method: 'POST',
      token: gmToken,
      json: {
        name: 'Posto Avançado do Deserto',
        mapType: 'tactical',
        widthPx: 1500,
        heightPx: 1500,
        gridSizePx: 50,
        metersPerCell: 1.5,
        ambientLight: 'bright',
        isActiveScene: true,
      },
    });
    const mapId = mapRes.data.id;

    // Create Public Room [0..4, 0..4] and Secret GM Room [10..14, 10..14]
    const pubRoom = await callApi<{ id: string }>(`/api/maps/${mapId}/rooms`, {
      method: 'POST',
      token: gmToken,
      json: {
        name: 'Salão da Forja',
        color: '#d97706',
        visibilityScope: 'public',
        polygonPoints: [
          { x: 0, y: 0 },
          { x: 4, y: 0 },
          { x: 4, y: 4 },
          { x: 0, y: 4 },
        ],
      },
    });
    expect(pubRoom.status).toBe(200);

    const secretRoom = await callApi<{ id: string }>(`/api/maps/${mapId}/rooms`, {
      method: 'POST',
      token: gmToken,
      json: {
        name: 'Câmara do Cofre Secreto',
        color: '#7c3aed',
        visibilityScope: 'gm_only',
        polygonPoints: [
          { x: 10, y: 10 },
          { x: 14, y: 10 },
          { x: 14, y: 14 },
          { x: 10, y: 14 },
        ],
      },
    });
    expect(secretRoom.status).toBe(200);

    // Place PC token at (2, 2) inside Public Room & Horse at (11, 11) inside Secret Room
    const pcTokRes = await callApi<{ id: string }>(`/api/maps/${mapId}/tokens`, {
      method: 'POST',
      token: gmToken,
      json: { creatureId: pcId, xCell: 2, yCell: 2 },
    });
    const pcTokenId = pcTokRes.data.id;

    const horseTokRes = await callApi<{ id: string }>(`/api/maps/${mapId}/tokens`, {
      method: 'POST',
      token: gmToken,
      json: { creatureId: horseId, xCell: 11, yCell: 11 },
    });
    const horseTokenId = horseTokRes.data.id;

    const s3Gm = await callApi<Stage3SupplementPayload>(
      `/api/adventures/${adventureId}/stage3`,
      { token: gmToken }
    );
    const s3Player = await callApi<Stage3SupplementPayload>(
      `/api/adventures/${adventureId}/stage3`,
      { token: playerToken }
    );

    const gmTokens = s3Gm.data.tokensByMap[mapId]!;
    const plTokens = s3Player.data.tokensByMap[mapId]!;
    expect(gmTokens.find((t) => t.id === pcTokenId)?.currentRoomName).toBe('Salão da Forja');
    expect(plTokens.find((t) => t.id === pcTokenId)?.currentRoomName).toBe('Salão da Forja');
    // Secret room tag visible ONLY to GM, masked (`null`) for Player!
    expect(gmTokens.find((t) => t.id === horseTokenId)?.currentRoomName).toBe(
      'Câmara do Cofre Secreto'
    );
    expect(plTokens.find((t) => t.id === horseTokenId)?.currentRoomName).toBeNull();
    expect(s3Player.data.roomsByMap?.[mapId]?.length).toBe(1);

    // Place a continuous wall along x = 4 from y = 0 to y = 6
    const mainWallRes = await callApi<{ id: string }>(`/api/maps/${mapId}/walls`, {
      method: 'POST',
      token: gmToken,
      json: { x1: 4, y1: 0, x2: 4, y2: 6, wallKind: 'wall' },
    });
    expect(mainWallRes.status).toBe(200);

    // Place a Door in the middle of that wall: (4, 2) -> (4, 3) -> MUST split into 2 sub-walls + 1 door = 3 edges!
    const splitDoorRes = await callApi<{
      id: string;
      splitWallIds: string[];
      createdSubWallIds: string[];
    }>(`/api/maps/${mapId}/walls`, {
      method: 'POST',
      token: gmToken,
      json: { x1: 4, y1: 2, x2: 4, y2: 3, wallKind: 'door', isOpen: false },
    });
    expect(splitDoorRes.status).toBe(200);
    expect(splitDoorRes.data.splitWallIds).toEqual([mainWallRes.data.id]);
    expect(splitDoorRes.data.createdSubWallIds).toHaveLength(2);

    // Place a Window in the middle of the lower sub-wall (4, 3)->(4, 6) at (4, 4)->(4, 5)!
    const splitWinRes = await callApi<{
      id: string;
      splitWallIds: string[];
      createdSubWallIds: string[];
    }>(`/api/maps/${mapId}/walls`, {
      method: 'POST',
      token: gmToken,
      json: { x1: 4, y1: 4, x2: 4, y2: 5, wallKind: 'window', isOpen: true },
    });
    expect(splitWinRes.status).toBe(200);
    expect(splitWinRes.data.splitWallIds).toHaveLength(1);
    expect(splitWinRes.data.createdSubWallIds).toHaveLength(2);

    // Start Combat Initiative so tactical movement budget (`passo = 9m`, `1.5m/cell`) is enforced!
    await callApi(`/api/adventures/${adventureId}/initiative/start`, {
      method: 'POST',
      token: gmToken,
      json: { mapId },
    });

    // Move PC from (2, 2) to (6, 2) while door at (4, 2)-(4, 3) is CLOSED -> must detour via open window at y = 4 (`+3.0m` window penalty -> total > 9m -> 409 conflict!)
    const blockedByClosedDoor = await callApi(`/api/tokens/${pcTokenId}/move`, {
      method: 'PATCH',
      token: playerToken,
      json: { xCell: 6, yCell: 2 },
    });
    expect(blockedByClosedDoor.status).toBe(409);

    // Move PC to (3, 4) first (GM override to position right in front of the open window at x=4, y=4)
    await callApi(`/api/tokens/${pcTokenId}/move`, {
      method: 'PATCH',
      token: gmToken,
      json: { xCell: 3, yCell: 4, gmOverride: true },
    });
    // Crossing open window `(4,4)-(4,5)` costs `1.5m` cell + `3.0m` window = `4.5m`. Moving to `(7, 4)` (`4 cells = 6.0m + 3.0m = 9.0m`) succeeds, while `(8, 4)` (`5 cells = 7.5m + 3.0m = 10.5m > 9m`) fails with 409!
    const tooFarAcrossWindow = await callApi(`/api/tokens/${pcTokenId}/move`, {
      method: 'PATCH',
      token: playerToken,
      json: { xCell: 8, yCell: 4 },
    });
    expect(tooFarAcrossWindow.status).toBe(409);

    const validAcrossWindow = await callApi(`/api/tokens/${pcTokenId}/move`, {
      method: 'PATCH',
      token: playerToken,
      json: { xCell: 7, yCell: 4 },
    });
    expect(validAcrossWindow.status).toBe(200);

    // Test Weighted Cell Terrain: Sidewalk (`-1` => `0.75x` = `1.125m/cell` -> 8 cells = `9.0m`!) vs Mud (`+1` => `2.0x` = `3.0m/cell` -> max 3 cells = `9.0m`!)
    await callApi(`/api/tokens/${pcTokenId}/move`, {
      method: 'PATCH',
      token: gmToken,
      json: { xCell: 10, yCell: 2, gmOverride: true },
    });
    await callApi(`/api/maps/${mapId}/cells/batch`, {
      method: 'POST',
      token: gmToken,
      json: {
        mode: 'terrain',
        movementCostLevel: -1,
        cells: Array.from({ length: 8 }, (_, idx) => ({ cellX: 11 + idx, cellY: 2 })),
      },
    });
    // Normally 8 cells = 12m (> 9m), but on `-1` sidewalk (`0.75x`), 8 cells = `9.0m` -> SUCCEEDS!
    const fastSidewalkMove = await callApi(`/api/tokens/${pcTokenId}/move`, {
      method: 'PATCH',
      token: playerToken,
      json: { xCell: 18, yCell: 2 },
    });
    expect(fastSidewalkMove.status).toBe(200);

    // Paint a wide Mud swamp (`+1` => `2.0x` = `3.0m/cell`) across rows y = 5..7 so detours also exceed 9m:
    // 3 mud cells (`9.0m`) succeeds, while 4 mud cells (`12m > 9m`) is rejected with 409!
    await callApi(`/api/tokens/${pcTokenId}/move`, {
      method: 'PATCH',
      token: gmToken,
      json: { xCell: 10, yCell: 6, gmOverride: true },
    });
    const mudCells: Array<{ cellX: number; cellY: number }> = [];
    for (let my = 4; my <= 8; my++) {
      for (let mx = 11; mx <= 15; mx++) {
        mudCells.push({ cellX: mx, cellY: my });
      }
    }
    await callApi(`/api/maps/${mapId}/cells/batch`, {
      method: 'POST',
      token: gmToken,
      json: {
        mode: 'terrain',
        movementCostLevel: 1,
        cells: mudCells,
      },
    });
    const mudBlockedMove = await callApi(`/api/tokens/${pcTokenId}/move`, {
      method: 'PATCH',
      token: playerToken,
      json: { xCell: 14, yCell: 6 },
    });
    expect(mudBlockedMove.status).toBe(409);

    const mudMaxReachMove = await callApi(`/api/tokens/${pcTokenId}/move`, {
      method: 'PATCH',
      token: playerToken,
      json: { xCell: 13, yCell: 6 },
    });
    expect(mudMaxReachMove.status).toBe(200);

    await callApi(`/api/adventures/${adventureId}/initiative/end`, {
      method: 'POST',
      token: gmToken,
      json: {},
    });

    // 4. Etapa 6A: Vehicles (Draft Wagon without Consciousness, Coupled Puller/Passenger Move & Cargo Capacity)
    const wagonRes = await callApi<{ id: string; cargoPinId: string }>(
      `/api/adventures/${adventureId}/vehicles`,
      {
        method: 'POST',
        token: gmToken,
        json: {
          name: 'Carroça Blindada',
          vehicleKind: 'wagon',
          sizeCategory: 'large',
          propulsionType: 'draft',
          minPullers: 1,
          maxPullers: 2,
          maxPassengers: 4,
          baseMovementMeters: 12,
          maxCargoKg: 100,
          helmUserId: playerId,
        },
      }
    );
    expect(wagonRes.status).toBe(200);
    const vehicleId = wagonRes.data.id;
    const cargoPinId = wagonRes.data.cargoPinId;

    const mapVehRes = await callApi<{ id: string }>(`/api/maps/${mapId}/vehicles`, {
      method: 'POST',
      token: gmToken,
      json: { vehicleId, xCell: 6, yCell: 8 },
    });
    expect(mapVehRes.status).toBe(200);
    const mapVehicleId = mapVehRes.data.id;

    // Without a puller horse, draft wagon cannot move (409)!
    const unhitchedMove = await callApi(`/api/map-vehicles/${mapVehicleId}/move`, {
      method: 'PATCH',
      token: playerToken,
      json: { xCell: 8, yCell: 8 },
    });
    expect(unhitchedMove.status).toBe(409);

    // Hitch Horse (`puller`) and Board Helena (`passenger`)
    await callApi(`/api/vehicles/${vehicleId}/members`, {
      method: 'POST',
      token: gmToken,
      json: { creatureId: horseId, memberRole: 'puller' },
    });
    await callApi(`/api/vehicles/${vehicleId}/members`, {
      method: 'POST',
      token: playerToken,
      json: { creatureId: pcId, memberRole: 'passenger' },
    });

    // Align tokens at (6, 8) and move the hitched wagon (+3, +2) -> moves wagon, horse AND passenger!
    await callApi(`/api/tokens/${pcTokenId}/move`, {
      method: 'PATCH',
      token: gmToken,
      json: { xCell: 6, yCell: 8, gmOverride: true },
    });
    await callApi(`/api/tokens/${horseTokenId}/move`, {
      method: 'PATCH',
      token: gmToken,
      json: { xCell: 5, yCell: 8, gmOverride: true },
    });

    const hitchedMove = await callApi(`/api/map-vehicles/${mapVehicleId}/move`, {
      method: 'PATCH',
      token: playerToken,
      json: { xCell: 9, yCell: 10 },
    });
    expect(hitchedMove.status).toBe(200);

    const s3AfterWagon = await callApi<Stage3SupplementPayload>(
      `/api/adventures/${adventureId}/stage3`,
      { token: gmToken }
    );
    expect(s3AfterWagon.data.tokensByMap[mapId]!.find((t) => t.id === pcTokenId)?.xCell).toBe(9);
    expect(s3AfterWagon.data.tokensByMap[mapId]!.find((t) => t.id === pcTokenId)?.yCell).toBe(10);
    expect(s3AfterWagon.data.tokensByMap[mapId]!.find((t) => t.id === horseTokenId)?.xCell).toBe(8);
    expect(s3AfterWagon.data.tokensByMap[mapId]!.find((t) => t.id === horseTokenId)?.yCell).toBe(10);

    // Test Vehicle Cargo Hold Capacity (`maxCargoKg = 100`)
    const crateRes = await callApi<{ id: string }>(`/api/adventures/${adventureId}/items`, {
      method: 'POST',
      token: gmToken,
      json: {
        name: 'Barril de Água',
        quantity: 1,
        properties: { weightKg: 60 },
        containerType: 'map_pin',
        containerPinId: cargoPinId,
      },
    });
    expect(crateRes.status).toBe(200);

    const heavyAnvilRes = await callApi<{ id: string }>(`/api/adventures/${adventureId}/items`, {
      method: 'POST',
      token: gmToken,
      json: {
        name: 'Bigorna de Ferro',
        quantity: 1,
        properties: { weightKg: 55 },
        containerType: 'creature',
        containerCreatureId: pcId,
      },
    });
    // Transferring 55 kg into cargo hold already holding 60 kg (`115 > 100`) MUST fail with 409!
    const overweightTransfer = await callApi(
      `/api/items/${heavyAnvilRes.data.id}/transfer`,
      {
        method: 'POST',
        token: playerToken,
        json: { toContainerType: 'map_pin', toPinId: cargoPinId },
      }
    );
    expect(overweightTransfer.status).toBe(409);

    // Deleting vehicle safely relocates its cargo items without breaking SQLite CHECK constraints
    const delVeh = await callApi(`/api/vehicles/${vehicleId}`, {
      method: 'DELETE',
      token: gmToken,
    });
    expect(delVeh.status).toBe(200);

    // 5. Etapa 6B: Custom Categories & Multi-Effect Progressive Exposure Climate (`mod_clima_arido`)
    const catRes = await callApi<{ id: string }>(`/api/adventures/${adventureId}/categories`, {
      method: 'POST',
      token: gmToken,
      json: {
        domain: 'environment',
        name: 'Deserto Vulcânico',
        color: '#dc2626',
        description: 'Calor extremo e cinzas',
      },
    });
    expect(catRes.status).toBe(200);

    // Switch clock scale to `social_hours` (`3600s = 1h` per step)
    await callApi(`/api/adventures/${adventureId}/clock-scale`, {
      method: 'PATCH',
      token: gmToken,
      json: { clockScale: 'social_hours' },
    });

    // Activate official `mod_clima_arido` (0h: Calor Escaldante; +2h: Desidratação; +4h: Insolação)
    const envAct = await callApi<{ id: string }>(`/api/adventures/${adventureId}/environments`, {
      method: 'POST',
      token: gmToken,
      json: { presetId: 'mod_clima_arido', isMandatory: true },
    });
    expect(envAct.status).toBe(200);

    const s2Immediate = await callApi<Stage2SupplementPayload>(
      `/api/adventures/${adventureId}/stage2`,
      { token: gmToken }
    );
    const pcImmediateEffects = s2Immediate.data.activeEffects
      .filter((e) => e.targetId === pcId)
      .map((e) => e.name);
    expect(pcImmediateEffects).toContain('Calor Escaldante');
    expect(pcImmediateEffects).not.toContain('Desidratação');
    expect(pcImmediateEffects).not.toContain('Insolação');

    // Preview +2 hours (`7200s`): must preview `Desidratação`!
    const prev2h = await callApi<ClockAdvancePreviewPayload>(
      `/api/adventures/${adventureId}/clock/preview`,
      {
        method: 'POST',
        token: gmToken,
        json: { steps: 2 },
      }
    );
    expect(prev2h.status).toBe(200);
    expect(prev2h.data.triggeredExposureEffects?.map((t) => t.effectName)).toContain(
      'Desidratação'
    );
    expect(prev2h.data.triggeredExposureEffects?.map((t) => t.effectName)).not.toContain(
      'Insolação'
    );

    await callApi(`/api/adventures/${adventureId}/clock/confirm`, {
      method: 'POST',
      token: gmToken,
      json: { steps: 2 },
    });

    const s2After2h = await callApi<Stage2SupplementPayload>(
      `/api/adventures/${adventureId}/stage2`,
      { token: gmToken }
    );
    const pcEffects2h = s2After2h.data.activeEffects
      .filter((e) => e.targetId === pcId)
      .map((e) => e.name);
    expect(pcEffects2h).toContain('Calor Escaldante');
    expect(pcEffects2h).toContain('Desidratação');
    expect(pcEffects2h).not.toContain('Insolação');

    // Preview +2 more hours (`14400s` = 4h total): must preview ONLY `Insolação` (not duplicate `Desidratação`)!
    const prev4h = await callApi<ClockAdvancePreviewPayload>(
      `/api/adventures/${adventureId}/clock/preview`,
      {
        method: 'POST',
        token: gmToken,
        json: { steps: 2 },
      }
    );
    expect(prev4h.data.triggeredExposureEffects?.map((t) => t.effectName)).toEqual([
      'Insolação',
    ]);

    await callApi(`/api/adventures/${adventureId}/clock/confirm`, {
      method: 'POST',
      token: gmToken,
      json: { steps: 2 },
    });

    const s2After4h = await callApi<Stage2SupplementPayload>(
      `/api/adventures/${adventureId}/stage2`,
      { token: gmToken }
    );
    const pcEffects4h = s2After4h.data.activeEffects
      .filter((e) => e.targetId === pcId)
      .map((e) => e.name);
    expect(pcEffects4h).toContain('Calor Escaldante');
    expect(pcEffects4h).toContain('Desidratação');
    expect(pcEffects4h).toContain('Insolação');
  });
});
