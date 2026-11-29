import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { afterEach, describe, expect, it } from 'vitest';
import type { UserProfile } from '../src/shared/etapa1-types.js';
import type { Stage3SupplementPayload } from '../src/shared/etapa3-types.js';
import { startRpgDeskServer } from '../src/server/index.js';

const cleanupFns: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanupFns.length > 0) {
    const fn = cleanupFns.pop()!;
    await fn();
  }
});

describe('Stage 3 End-to-End Invariants (Macro Fog, Grid Calibration, Blocked/Env Cells, Doors, 3-State Vision, Coupled Mounts & Initiative)', () => {
  it('enforces individual macro fog, tactical wall/cell blocking, server-side LoS enemy filtering, spatial memory persistence after torch expiry, coupled mount movement, and initiative rounds', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rpgdesk-stage3-'));
    const srv = await startRpgDeskServer({ port: 0, dataDir: tmpDir });
    const addr = srv.app.server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 3097;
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

    // 1. Setup GM (`daniel_gm`) + two players (`lucas` & `marina`)
    const bootGm = await callApi<{ user: UserProfile; token: string }>('/api/auth/bootstrap', {
      method: 'POST',
      json: {
        username: 'daniel_gm',
        email: 'daniel@mesa.local',
        displayName: 'Daniel Mestre',
        password: 'password123',
      },
    });
    const gmToken = bootGm.data.token;

    const regLucas = await callApi<{ user: UserProfile; token: string }>('/api/auth/register', {
      method: 'POST',
      json: {
        username: 'lucas',
        email: 'lucas@mesa.local',
        displayName: 'Lucas',
        password: 'password123',
      },
    });
    const lucasToken = regLucas.data.token;
    const lucasId = regLucas.data.user.id;

    const regMarina = await callApi<{ user: UserProfile; token: string }>('/api/auth/register', {
      method: 'POST',
      json: {
        username: 'marina',
        email: 'marina@mesa.local',
        displayName: 'Marina',
        password: 'password123',
      },
    });
    const marinaToken = regMarina.data.token;
    const marinaId = regMarina.data.user.id;

    const campRes = await callApi<{ id: string }>('/api/campaigns', {
      method: 'POST',
      token: gmToken,
      json: { name: 'Fronteira do Norte', systemName: 'Old Dragon', creatorRole: 'gm' },
    });
    const campaignId = campRes.data.id;

    for (const [uid, tok] of [
      [lucasId, lucasToken],
      [marinaId, marinaToken],
    ] as const) {
      const inv = await callApi<{ id: string }>(`/api/campaigns/${campaignId}/invites`, {
        method: 'POST',
        token: gmToken,
        json: { targetUsernameOrId: uid, proposedRole: 'player' },
      });
      await callApi(`/api/invites/${inv.data.id}/respond`, {
        method: 'POST',
        token: tok,
        json: { decision: 'accept' },
      });
    }

    const advRes = await callApi<{ id: string }>(`/api/campaigns/${campaignId}/adventures`, {
      method: 'POST',
      token: gmToken,
      json: { name: 'O Castelo Corvo Negro', templateId: 'preset_old_dragon' },
    });
    const adventureId = advRes.data.id;

    // Create PCs (`Elrond`, `Aldric`), Enemy (`Goblin Vigia`), and Large Mount (`Cavalo de Guerra`)
    const elrondId = (
      await callApi<{ id: string }>(`/api/adventures/${adventureId}/creatures`, {
        method: 'POST',
        token: lucasToken,
        json: { kind: 'pc', name: 'Elrond' },
      })
    ).data.id;

    const aldricId = (
      await callApi<{ id: string }>(`/api/adventures/${adventureId}/creatures`, {
        method: 'POST',
        token: marinaToken,
        json: { kind: 'pc', name: 'Aldric' },
      })
    ).data.id;

    const goblinId = (
      await callApi<{ id: string }>(`/api/adventures/${adventureId}/creatures`, {
        method: 'POST',
        token: gmToken,
        json: { kind: 'monster_instance', name: 'Goblin Vigia', visibilityScope: 'public' },
      })
    ).data.id;

    const horseId = (
      await callApi<{ id: string }>(`/api/adventures/${adventureId}/creatures`, {
        method: 'POST',
        token: gmToken,
        json: {
          kind: 'companion',
          name: 'Cavalo de Guerra',
          sizeCategory: 'large',
          controllerUserId: lucasId,
          visibilityScope: 'public',
        },
      })
    ).data.id;

    // 2. Macro Map Individual Fog & Linked Portal Pin
    const macroMapRes = await callApi<{ id: string }>(`/api/adventures/${adventureId}/maps`, {
      method: 'POST',
      token: gmToken,
      json: {
        name: 'Continente de Valen',
        mapType: 'macro',
        isActiveScene: false,
        visibilityScope: 'public',
      },
    });
    const macroMapId = macroMapRes.data.id;

    const tacMapRes = await callApi<{ id: string }>(`/api/adventures/${adventureId}/maps`, {
      method: 'POST',
      token: gmToken,
      json: {
        name: 'Castelo Corvo Negro — Masmorra',
        mapType: 'tactical',
        widthPx: 1200,
        heightPx: 900,
        gridSizePx: 60,
        ambientLight: 'dark',
        occupationMode: 'blocked',
        isActiveScene: true,
        visibilityScope: 'public',
      },
    });
    const tacMapId = tacMapRes.data.id;

    // Place Portal Pin on Macro Map at (25%, 30%) pointing to `tacMapId`
    const portalPinRes = await callApi<{ id: string }>(`/api/maps/${macroMapId}/pins`, {
      method: 'POST',
      token: gmToken,
      json: {
        title: 'Entrada do Castelo Corvo Negro',
        pinType: 'portal',
        xPct: 25,
        yPct: 30,
        linkedMapId: tacMapId,
        visibilityScope: 'public',
      },
    });
    expect(portalPinRes.status).toBe(200);

    // Before revealing Macro Fog: neither Lucas nor Marina can see the portal pin!
    const lucasBeforeMacro = await callApi<Stage3SupplementPayload>(
      `/api/adventures/${adventureId}/stage3`,
      { token: lucasToken }
    );
    expect(
      lucasBeforeMacro.data.pins.some((p) => p.id === portalPinRes.data.id)
    ).toBe(false);

    // Reveal Macro region ONLY for Lucas (`targetUserIds: [lucasId]`)
    await callApi(`/api/maps/${macroMapId}/macro-reveal`, {
      method: 'POST',
      token: gmToken,
      json: {
        action: 'add',
        targetUserIds: [lucasId],
        shape: { kind: 'circle', xPct: 25, yPct: 30, radiusPct: 15 },
      },
    });

    const lucasAfterMacro = await callApi<Stage3SupplementPayload>(
      `/api/adventures/${adventureId}/stage3`,
      { token: lucasToken }
    );
    const marinaAfterMacro = await callApi<Stage3SupplementPayload>(
      `/api/adventures/${adventureId}/stage3`,
      { token: marinaToken }
    );
    expect(
      lucasAfterMacro.data.pins.some(
        (p) => p.id === portalPinRes.data.id && p.linkedMapId === tacMapId
      )
    ).toBe(true);
    expect(
      marinaAfterMacro.data.pins.some((p) => p.id === portalPinRes.data.id)
    ).toBe(false);

    // 3. Calibrate Tactical Grid + Paint Blocked Castle Wall & Mandatory Ice Zone
    const calRes = await callApi<{ ok: boolean; gridCols: number; gridRows: number }>(
      `/api/maps/${tacMapId}`,
      {
        method: 'PATCH',
        token: gmToken,
        json: {
          gridSizePx: 50,
          gridOffsetXPx: 10,
          gridOffsetYPx: 10,
          metersPerCell: 1.5,
        },
      }
    );
    expect(calRes.status).toBe(200);
    expect(calRes.data.gridCols).toBe(23);
    expect(calRes.data.gridRows).toBe(17);

    // Create a local non-global environment state (`isMandatory: true`) specifically for painted map zone
    // Note: we pass `isMandatory: false` on global creation or create one before placing creatures?
    // Wait: let's create `environment_states` with `isMandatory: true` BEFORE checking or let's remove global copy from Elrond so we prove stepping onto cell `(3, 2)` applies it!
    const iceEnvRes = await callApi<{ id: string }>(
      `/api/adventures/${adventureId}/environments`,
      {
        method: 'POST',
        token: gmToken,
        json: {
          presetId: 'mod_frio_intenso',
          name: 'Corredor Congelado',
          category: 'terrain',
          isMandatory: true,
          visibilityScope: 'public',
        },
      }
    );
    const iceEnvId = iceEnvRes.data.id;

    // Remove the initial global effect from Elrond (simulating Elrond starting in a warm anteroom before stepping onto the icy tile!)
    const s2Check = await callApi<{ activeEffects: Array<{ id: string; targetId: string }> }>(
      `/api/adventures/${adventureId}/stage2`,
      { token: gmToken }
    );
    const elrondInitCold = s2Check.data.activeEffects.find((e) => e.targetId === elrondId);
    if (elrondInitCold) {
      await callApi(`/api/effects/${elrondInitCold.id}`, {
        method: 'PATCH',
        token: gmToken,
        json: { removeManually: true, endedReason: 'Iniciou na sala aquecida' },
      });
    }

    // Batch-paint solid castle wall at `(4, 2)` and icy floor zone at `(3, 2)`
    await callApi(`/api/maps/${tacMapId}/cells/batch`, {
      method: 'POST',
      token: gmToken,
      json: {
        cells: [{ cellX: 4, cellY: 2 }],
        mode: 'block',
        blocksLight: true,
      },
    });
    await callApi(`/api/maps/${tacMapId}/cells/batch`, {
      method: 'POST',
      token: gmToken,
      json: {
        cells: [{ cellX: 3, cellY: 2 }],
        mode: 'environment',
        environmentStateId: iceEnvId,
      },
    });

    // Draw a closed door along `x = 6` (`x1: 6, y1: 0, x2: 6, y2: 12`)
    const doorRes = await callApi<{ id: string }>(`/api/maps/${tacMapId}/walls`, {
      method: 'POST',
      token: gmToken,
      json: {
        x1: 6,
        y1: 0,
        x2: 6,
        y2: 12,
        blocksLight: true,
        blocksMovement: true,
        isDoor: true,
        isOpen: false,
      },
    });
    const doorId = doorRes.data.id;

    // 4. Torch + 3-State Vision + Server-Side Anti-Cheat Enemy Filtering
    const torchRes = await callApi<{ id: string }>(`/api/adventures/${adventureId}/items`, {
      method: 'POST',
      token: lucasToken,
      json: {
        name: 'Tocha Élfica',
        quantity: 1,
        isLightSource: true,
        lightConfig: {
          brightMeters: 6,
          dimMeters: 12, // 8 cells radius!
          durationSeconds: 3600,
          isLit: false,
        },
        containerType: 'creature',
        containerCreatureId: elrondId,
      },
    });
    await callApi(`/api/items/${torchRes.data.id}`, {
      method: 'PATCH',
      token: lucasToken,
      json: { lightLit: true },
    });

    // Place Elrond at `(2, 2)` (Room A) and Goblin Vigia at `(8, 2)` (Room B behind closed door)
    const elrondTokRes = await callApi<{ id: string }>(`/api/maps/${tacMapId}/tokens`, {
      method: 'POST',
      token: lucasToken,
      json: { creatureId: elrondId, xCell: 2, yCell: 2 },
    });
    const elrondTokenId = elrondTokRes.data.id;

    await callApi(`/api/maps/${tacMapId}/tokens`, {
      method: 'POST',
      token: gmToken,
      json: { creatureId: goblinId, xCell: 8, yCell: 2 },
    });

    // Verify Goblin behind closed door is HIDDEN from Lucas on the wire!
    const lucasDoorClosed = await callApi<Stage3SupplementPayload>(
      `/api/adventures/${adventureId}/stage3`,
      { token: lucasToken }
    );
    expect(
      lucasDoorClosed.data.tokensByMap[tacMapId]?.some((t) => t.creatureId === goblinId)
    ).toBe(false);
    expect(
      (lucasDoorClosed.data.exploredCellsByMapAndUser[tacMapId]?.[lucasId] ?? []).length
    ).toBeGreaterThan(0);

    // Moving onto blocked castle wall cell `(4, 2)` MUST fail with 409!
    const blockedWallMove = await callApi(`/api/tokens/${elrondTokenId}/move`, {
      method: 'PATCH',
      token: lucasToken,
      json: { xCell: 4, yCell: 2 },
    });
    expect(blockedWallMove.status).toBe(409);

    // Moving through closed door to `(7, 2)` MUST fail with 409!
    const closedDoorMove = await callApi(`/api/tokens/${elrondTokenId}/move`, {
      method: 'PATCH',
      token: lucasToken,
      json: { xCell: 7, yCell: 2 },
    });
    expect(closedDoorMove.status).toBe(409);

    // Stepping onto icy zone cell `(3, 2)` succeeds AND triggers mandatory `Corredor Congelado` (-3m mov => 6m)!
    const iceStepMove = await callApi(`/api/tokens/${elrondTokenId}/move`, {
      method: 'PATCH',
      token: lucasToken,
      json: { xCell: 3, yCell: 2 },
    });
    expect(iceStepMove.status).toBe(200);

    const lucasAfterIce = await callApi<Stage3SupplementPayload>(
      `/api/adventures/${adventureId}/stage3`,
      { token: lucasToken }
    );
    const elrondTokAfterIce = lucasAfterIce.data.tokensByMap[tacMapId]!.find(
      (t) => t.id === elrondTokenId
    )!;
    expect(elrondTokAfterIce.effectiveMovementMeters).toBe(6);

    // Move Elrond to `(5, 4)` right next to the door (avoiding `(4, 2)` block) and GM opens the door!
    const moveNearDoor = await callApi(`/api/tokens/${elrondTokenId}/move`, {
      method: 'PATCH',
      token: lucasToken,
      json: { xCell: 5, yCell: 4 },
    });
    expect(moveNearDoor.status).toBe(200);

    await callApi(`/api/walls/${doorId}`, {
      method: 'PATCH',
      token: gmToken,
      json: { isOpen: true },
    });

    // With the door open and Torch `dimMeters = 12m` (8 cells), Goblin at `(8, 2)` is NOW visible!
    const lucasDoorOpen = await callApi<Stage3SupplementPayload>(
      `/api/adventures/${adventureId}/stage3`,
      { token: lucasToken }
    );
    expect(
      lucasDoorOpen.data.tokensByMap[tacMapId]?.some((t) => t.creatureId === goblinId)
    ).toBe(true);
    const exploredCountWithTorch =
      lucasDoorOpen.data.exploredCellsByMapAndUser[tacMapId]![lucasId]!.length;

    // Advance Canonical Clock +6 exploration turns (`3600s`) -> Torch expires!
    await callApi(`/api/adventures/${adventureId}/clock/confirm`, {
      method: 'POST',
      token: gmToken,
      json: { steps: 6 },
    });

    // In pitch darkness without torch, Goblin disappears from live vision, while Spatial Memory persists!
    const lucasAfterTorchOut = await callApi<Stage3SupplementPayload>(
      `/api/adventures/${adventureId}/stage3`,
      { token: lucasToken }
    );
    expect(
      lucasAfterTorchOut.data.tokensByMap[tacMapId]?.some((t) => t.creatureId === goblinId)
    ).toBe(false);
    expect(
      lucasAfterTorchOut.data.exploredCellsByMapAndUser[tacMapId]![lucasId]!.length
    ).toBe(exploredCountWithTorch);

    // 5. Occupation Blocking & Coupled Mount Movement (`2x2` Warhorse + Rider)
    await callApi(`/api/maps/${tacMapId}`, {
      method: 'PATCH',
      token: gmToken,
      json: { ambientLight: 'bright' },
    });

    await callApi(`/api/maps/${tacMapId}/tokens`, {
      method: 'POST',
      token: marinaToken,
      json: { creatureId: aldricId, xCell: 5, yCell: 5 },
    });

    // Elrond cannot step onto Aldric's occupied cell `(5, 5)` when `occupationMode === 'blocked'`
    const occupiedMove = await callApi(`/api/tokens/${elrondTokenId}/move`, {
      method: 'PATCH',
      token: lucasToken,
      json: { xCell: 5, yCell: 5 },
    });
    expect(occupiedMove.status).toBe(409);

    // Place Large Warhorse (`sizeFootprint === 2`) at `(2, 8)` and couple Elrond onto it!
    const horseTokRes = await callApi<{ id: string }>(`/api/maps/${tacMapId}/tokens`, {
      method: 'POST',
      token: gmToken,
      json: { creatureId: horseId, xCell: 2, yCell: 8 },
    });
    const horseTokenId = horseTokRes.data.id;

    const mountRes = await callApi(`/api/tokens/${elrondTokenId}`, {
      method: 'PATCH',
      token: lucasToken,
      json: { mountedOnTokenId: horseTokenId },
    });
    expect(mountRes.status).toBe(200);

    // Move Warhorse from `(2, 8)` to `(4, 8)` -> coupled rider Elrond moves atomically to `(4, 8)`!
    const moveHorse = await callApi(`/api/tokens/${horseTokenId}/move`, {
      method: 'PATCH',
      token: lucasToken,
      json: { xCell: 4, yCell: 8 },
    });
    expect(moveHorse.status).toBe(200);

    const s3AfterRide = await callApi<Stage3SupplementPayload>(
      `/api/adventures/${adventureId}/stage3`,
      { token: lucasToken }
    );
    const horseTokFinal = s3AfterRide.data.tokensByMap[tacMapId]!.find(
      (t) => t.id === horseTokenId
    )!;
    const elrondTokFinal = s3AfterRide.data.tokensByMap[tacMapId]!.find(
      (t) => t.id === elrondTokenId
    )!;
    expect(horseTokFinal.sizeFootprint).toBe(2);
    expect(horseTokFinal.xCell).toBe(4);
    expect(elrondTokFinal.xCell).toBe(4);
    expect(elrondTokFinal.yCell).toBe(8);

    // 6. Initiative Combat Tracker (`start`, `next`, round wrap, `end`)
    const startInit = await callApi<{ id: string; count: number }>(
      `/api/adventures/${adventureId}/initiative/start`,
      {
        method: 'POST',
        token: gmToken,
        json: {
          mapId: tacMapId,
          participants: [
            { creatureId: goblinId, initiativeScore: 9 },
            { creatureId: elrondId, initiativeScore: 19 },
            { creatureId: aldricId, initiativeScore: 14 },
          ],
        },
      }
    );
    expect(startInit.status).toBe(200);
    expect(startInit.data.count).toBe(3);

    const s3Init1 = await callApi<Stage3SupplementPayload>(
      `/api/adventures/${adventureId}/stage3`,
      { token: lucasToken }
    );
    expect(s3Init1.data.activeTurnTracker?.roundNumber).toBe(1);
    expect(s3Init1.data.activeTurnTracker?.participants[0]?.creatureId).toBe(elrondId);

    // Advance 3 turns -> wraps to Round #2, back to index 0 (`Elrond`)!
    await callApi(`/api/adventures/${adventureId}/initiative/next`, {
      method: 'POST',
      token: gmToken,
      json: {},
    });
    await callApi(`/api/adventures/${adventureId}/initiative/next`, {
      method: 'POST',
      token: gmToken,
      json: {},
    });
    const wrapTurn = await callApi<{ roundNumber: number; currentTurnIndex: number }>(
      `/api/adventures/${adventureId}/initiative/next`,
      {
        method: 'POST',
        token: gmToken,
        json: {},
      }
    );
    expect(wrapTurn.data.roundNumber).toBe(2);
    expect(wrapTurn.data.currentTurnIndex).toBe(0);

    await callApi(`/api/adventures/${adventureId}/initiative/end`, {
      method: 'POST',
      token: gmToken,
      json: {},
    });

    // 7. Image Rotation on Upload (`rotate=90`) + In-Place Map Rotation (`POST /api/maps/:id/rotate`)
    const samplePng = await sharp({
      create: {
        width: 600,
        height: 400,
        channels: 3,
        background: { r: 60, g: 50, b: 40 },
      },
    })
      .png()
      .toBuffer();

    const uploadForm = new FormData();
    uploadForm.append(
      'file',
      new Blob([new Uint8Array(samplePng)], { type: 'image/png' }),
      'planta-castelo.png'
    );

    const uploadRes = await fetch(
      `${base}/api/media/upload?campaignId=${campaignId}&preset=map&rotate=90`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${gmToken}` },
        body: uploadForm,
      }
    );
    expect(uploadRes.status).toBe(200);
    const uploadedMeta = (await uploadRes.json()) as {
      url: string;
      width: number;
      height: number;
    };
    // 600x400 rotated 90 degrees becomes 400x600!
    expect(uploadedMeta.width).toBe(400);
    expect(uploadedMeta.height).toBe(600);

    const rotMapRes = await callApi<{
      id: string;
      widthPx: number;
      heightPx: number;
      gridCols: number;
      gridRows: number;
    }>(`/api/adventures/${adventureId}/maps`, {
      method: 'POST',
      token: gmToken,
      json: {
        name: 'Torre Rotacionada',
        mapType: 'tactical',
        imageUrl: uploadedMeta.url,
        gridSizePx: 50,
      },
    });
    expect(rotMapRes.status).toBe(200);
    expect(rotMapRes.data.widthPx).toBe(400);
    expect(rotMapRes.data.heightPx).toBe(600);
    expect(rotMapRes.data.gridCols).toBe(8);
    expect(rotMapRes.data.gridRows).toBe(12);

    // Rotate existing map another +90 degrees -> swaps back to 600x400 (12x8 grid)!
    const rotateAgain = await callApi<{
      ok: boolean;
      widthPx: number;
      heightPx: number;
      gridCols: number;
      gridRows: number;
    }>(`/api/maps/${rotMapRes.data.id}/rotate`, {
      method: 'POST',
      token: gmToken,
      json: { degrees: 90 },
    });
    expect(rotateAgain.status).toBe(200);
    expect(rotateAgain.data.widthPx).toBe(600);
    expect(rotateAgain.data.heightPx).toBe(400);
    expect(rotateAgain.data.gridCols).toBe(12);
    expect(rotateAgain.data.gridRows).toBe(8);

    // 8. Universal Eraser Batch Wall/Door Deletion (`POST /api/maps/:id/walls/delete-batch`)
    const delWallsRes = await callApi<{ ok: boolean; deletedCount: number }>(
      `/api/maps/${tacMapId}/walls/delete-batch`,
      {
        method: 'POST',
        token: gmToken,
        json: { wallIds: [doorId] },
      }
    );
    expect(delWallsRes.status).toBe(200);
    expect(delWallsRes.data.deletedCount).toBe(1);

    const s3AfterWallErase = await callApi<Stage3SupplementPayload>(
      `/api/adventures/${adventureId}/stage3`,
      { token: gmToken }
    );
    expect(s3AfterWallErase.data.wallsByMap[tacMapId]?.length).toBe(0);

    // 9. Chosen-Square Token Placement Validation (Blocks Player Spawn on Wall, Allows GM Reposition Anywhere)
    const newHeroId = (
      await callApi<{ id: string }>(`/api/adventures/${adventureId}/creatures`, {
        method: 'POST',
        token: lucasToken,
        json: { kind: 'pc', name: 'Gimli' },
      })
    ).data.id;

    // Player tries to spawn Gimli onto blocked castle wall cell `(4, 2)` -> rejected with 409!
    const spawnBlocked = await callApi(`/api/maps/${tacMapId}/tokens`, {
      method: 'POST',
      token: lucasToken,
      json: { creatureId: newHeroId, xCell: 4, yCell: 2 },
    });
    expect(spawnBlocked.status).toBe(409);

    // Player clicks open courtyard square `(9, 6)` -> placed at exact chosen square `(9, 6)`!
    const spawnChosen = await callApi<{ id: string }>(`/api/maps/${tacMapId}/tokens`, {
      method: 'POST',
      token: lucasToken,
      json: { creatureId: newHeroId, xCell: 9, yCell: 6 },
    });
    expect(spawnChosen.status).toBe(200);

    // GM can reposition Gimli to `(11, 7)` at any time!
    const gmReposition = await callApi<{ id: string }>(`/api/maps/${tacMapId}/tokens`, {
      method: 'POST',
      token: gmToken,
      json: { creatureId: newHeroId, xCell: 11, yCell: 7 },
    });
    expect(gmReposition.status).toBe(200);

    const s3AfterPlace = await callApi<Stage3SupplementPayload>(
      `/api/adventures/${adventureId}/stage3`,
      { token: lucasToken }
    );
    const gimliTok = s3AfterPlace.data.tokensByMap[tacMapId]?.find(
      (t) => t.creatureId === newHeroId
    );
    expect(gimliTok?.xCell).toBe(11);
    expect(gimliTok?.yCell).toBe(7);

    // 10. Pixel-Precision Sub-Quadrant Segments, Passable Fences & Windows Carved into Solid Walls
    // 10a. Sub-quadrant wall segment: start at corner (2, 3) and end 10px at 30° on a 60px grid
    const subPxWall = await callApi<{ id: string; wallKind: string }>(
      `/api/maps/${tacMapId}/walls`,
      {
        method: 'POST',
        token: gmToken,
        json: {
          wallKind: 'wall',
          x1: 2,
          y1: 3,
          x2: Number((2 + (10 * Math.cos(Math.PI / 6)) / 60).toFixed(6)),
          y2: Number((3 - (10 * Math.sin(Math.PI / 6)) / 60).toFixed(6)),
        },
      }
    );
    expect(subPxWall.status).toBe(200);
    expect(subPxWall.data.wallKind).toBe('wall');

    // 10b. Full-height passable fence (`passable_wall`) at x = 12.0 (y = 0..16) -> player MUST cross it and CAN!
    const fenceRes = await callApi<{ id: string; wallKind: string }>(
      `/api/maps/${tacMapId}/walls`,
      {
        method: 'POST',
        token: gmToken,
        json: {
          wallKind: 'passable_wall',
          x1: 12,
          y1: 0,
          x2: 12,
          y2: 16,
        },
      }
    );
    expect(fenceRes.status).toBe(200);
    expect(fenceRes.data.wallKind).toBe('passable_wall');

    const crossFence = await callApi(`/api/tokens/${gimliTok!.id}/move`, {
      method: 'PATCH',
      token: lucasToken,
      json: { xCell: 12, yCell: 7 },
    });
    expect(crossFence.status).toBe(200);

    // 10c. Full-height solid blocking wall at x = 13.0 (y = 0..16) + illuminated Orc behind it at (14, 7)
    const solidWallRes = await callApi<{ id: string }>(`/api/maps/${tacMapId}/walls`, {
      method: 'POST',
      token: gmToken,
      json: {
        wallKind: 'wall',
        x1: 13,
        y1: 0,
        x2: 13,
        y2: 16,
      },
    });
    expect(solidWallRes.status).toBe(200);

    await callApi(`/api/maps/${tacMapId}`, {
      method: 'PATCH',
      token: gmToken,
      json: { ambientLight: 'bright' },
    });

    const orcBehindWallId = (
      await callApi<{ id: string }>(`/api/adventures/${adventureId}/creatures`, {
        method: 'POST',
        token: gmToken,
        json: { kind: 'monster_instance', name: 'Orc Arqueiro', visibilityScope: 'public' },
      })
    ).data.id;

    await callApi(`/api/maps/${tacMapId}/tokens`, {
      method: 'POST',
      token: gmToken,
      json: { creatureId: orcBehindWallId, xCell: 14, yCell: 7 },
    });

    // Solid full-height wall blocks both movement (409) AND line-of-sight to Orc at (14, 7)
    const blockedBySolid = await callApi(`/api/tokens/${gimliTok!.id}/move`, {
      method: 'PATCH',
      token: lucasToken,
      json: { xCell: 13, yCell: 7 },
    });
    expect(blockedBySolid.status).toBe(409);

    const s3BeforeWindow = await callApi<Stage3SupplementPayload>(
      `/api/adventures/${adventureId}/stage3`,
      { token: lucasToken }
    );
    expect(
      s3BeforeWindow.data.tokensByMap[tacMapId]?.some((t) => t.creatureId === orcBehindWallId)
    ).toBe(false);

    // 10d. Place a Window (`wallKind: 'window'`) right ON TOP of the x = 13 wall (y = 6.9..7.9)!
    // Server automatically carves the solid wall around the window so LoS passes through while closed!
    const winRes = await callApi<{ id: string; wallKind: string }>(
      `/api/maps/${tacMapId}/walls`,
      {
        method: 'POST',
        token: gmToken,
        json: {
          wallKind: 'window',
          x1: 13,
          y1: 6.9,
          x2: 13,
          y2: 7.9,
        },
      }
    );
    expect(winRes.status).toBe(200);
    expect(winRes.data.wallKind).toBe('window');

    const s3WithClosedWindow = await callApi<Stage3SupplementPayload>(
      `/api/adventures/${adventureId}/stage3`,
      { token: lucasToken }
    );
    // Player NOW sees Orc Arqueiro through the closed glass/barred window!
    expect(
      s3WithClosedWindow.data.tokensByMap[tacMapId]?.some(
        (t) => t.creatureId === orcBehindWallId
      )
    ).toBe(true);

    // Closed window STILL blocks normal movement through it (409)!
    const blockedByClosedWindow = await callApi(`/api/tokens/${gimliTok!.id}/move`, {
      method: 'PATCH',
      token: lucasToken,
      json: { xCell: 13, yCell: 7 },
    });
    expect(blockedByClosedWindow.status).toBe(409);

    // GM opens the window (`isOpen: true`) -> Gimli can now climb/jump through to (13, 7)!
    const openWin = await callApi(`/api/walls/${winRes.data.id}`, {
      method: 'PATCH',
      token: gmToken,
      json: { isOpen: true },
    });
    expect(openWin.status).toBe(200);

    const climbOpenWindow = await callApi(`/api/tokens/${gimliTok!.id}/move`, {
      method: 'PATCH',
      token: lucasToken,
      json: { xCell: 13, yCell: 7 },
    });
    expect(climbOpenWindow.status).toBe(200);
  });
});
