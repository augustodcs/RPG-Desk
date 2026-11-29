import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { io as createClient, type Socket as ClientSocket } from 'socket.io-client';
import { afterEach, describe, expect, it } from 'vitest';
import type { UserProfile } from '../src/shared/etapa1-types.js';
import type { Stage3SupplementPayload } from '../src/shared/etapa3-types.js';
import type {
  AdventurePresencePayload,
  AdventureSyncEventPayload,
  MapPingBroadcastPayload,
  TokenDragPreviewBroadcastPayload,
} from '../src/shared/etapa4-types.js';
import { startRpgDeskServer } from '../src/server/index.js';

const cleanupFns: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanupFns.length > 0) {
    const fn = cleanupFns.pop()!;
    await fn();
  }
});

function waitForSocketEvent<T>(
  socket: ClientSocket,
  eventName: string,
  predicate: (payload: T) => boolean = () => true,
  timeoutMs = 3000
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(eventName, handler);
      reject(new Error(`Timeout waiting for socket event "${eventName}"`));
    }, timeoutMs);

    const handler = (payload: T) => {
      if (predicate(payload)) {
        clearTimeout(timer);
        socket.off(eventName, handler);
        resolve(payload);
      }
    };

    socket.on(eventName, handler);
  });
}

describe('Stage 4 End-to-End Invariants (Edge-Builder Batch Rooms, Real-Time Presence, Map Pings, Anti-Cheat Drag Previews & Granular Sync)', () => {
  it('enforces multi-client adventure presence, batch 4-wall room creation & undo, map pings with GM-only camera focus, and zero leak of hidden/occluded monster drags', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rpgdesk-stage4-'));
    const srv = await startRpgDeskServer({ port: 0, dataDir: tmpDir });
    const addr = srv.app.server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 3098;
    const base = `http://127.0.0.1:${port}`;

    const openSockets: ClientSocket[] = [];

    cleanupFns.push(async () => {
      for (const s of openSockets) {
        if (s.connected) s.disconnect();
      }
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

    // 1. Setup GM + Mobile Player (`lucas`) + Campaign + Adventure + Tactical Map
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
    const gmId = bootGm.data.user.id;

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

    const campRes = await callApi<{ id: string }>('/api/campaigns', {
      method: 'POST',
      token: gmToken,
      json: { name: 'Crônicas em Tempo Real', systemName: 'Old Dragon', creatorRole: 'gm' },
    });
    const campaignId = campRes.data.id;

    const inv = await callApi<{ id: string }>(`/api/campaigns/${campaignId}/invites`, {
      method: 'POST',
      token: gmToken,
      json: { targetUsernameOrId: lucasId, proposedRole: 'player' },
    });
    await callApi(`/api/invites/${inv.data.id}/respond`, {
      method: 'POST',
      token: lucasToken,
      json: { decision: 'accept' },
    });

    const advRes = await callApi<{ id: string }>(`/api/campaigns/${campaignId}/adventures`, {
      method: 'POST',
      token: gmToken,
      json: { name: 'Salão dos Espelhos', templateId: 'preset_old_dragon' },
    });
    const adventureId = advRes.data.id;

    const mapRes = await callApi<{ id: string }>(`/api/adventures/${adventureId}/maps`, {
      method: 'POST',
      token: gmToken,
      json: {
        name: 'Pátio e Cripta',
        mapType: 'tactical',
        widthPx: 1200,
        heightPx: 900,
        gridSizePx: 60,
        ambientLight: 'bright',
      },
    });
    const mapId = mapRes.data.id;

    // 2. Connect GM (Desktop) & Player (Mobile Phone over Wi-Fi) via Socket.IO
    const gmSocket = createClient(base, {
      auth: { token: gmToken },
      extraHeaders: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' },
      transports: ['websocket'],
    });
    const playerSocket = createClient(base, {
      auth: { token: lucasToken },
      extraHeaders: { 'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile' },
      transports: ['websocket'],
    });
    openSockets.push(gmSocket, playerSocket);

    await Promise.all([
      new Promise<void>((res) => gmSocket.once('connect', () => res())),
      new Promise<void>((res) => playerSocket.once('connect', () => res())),
    ]);

    const bothPresentPromise = waitForSocketEvent<AdventurePresencePayload>(
      gmSocket,
      'adventure:presence',
      (p) => p.adventureId === adventureId && p.members.length === 2
    );

    gmSocket.emit('adventure:join', { adventureId });
    playerSocket.emit('adventure:join', { adventureId });

    const presence = await bothPresentPromise;
    expect(presence.members.map((m) => m.userId)).toEqual([gmId, lucasId]);
    expect(presence.members.find((m) => m.userId === lucasId)?.deviceTypes).toContain('mobile');

    // 3. Batch 4-Wall Room Construction (`POST /api/maps/:mapId/walls/batch`) + Granular Sync Scope!
    const syncScopePromise = waitForSocketEvent<AdventureSyncEventPayload>(
      playerSocket,
      'adventure:sync',
      (s) => s.adventureId === adventureId
    );

    const batchRoom = await callApi<{ ok: boolean; wallIds: string[] }>(
      `/api/maps/${mapId}/walls/batch`,
      {
        method: 'POST',
        token: gmToken,
        json: {
          segments: [
            { wallKind: 'wall', x1: 8, y1: 2, x2: 14, y2: 2 },
            { wallKind: 'wall', x1: 14, y1: 2, x2: 14, y2: 8 },
            { wallKind: 'wall', x1: 14, y1: 8, x2: 8, y2: 8 },
            { wallKind: 'wall', x1: 8, y1: 8, x2: 8, y2: 2 },
          ],
        },
      }
    );
    expect(batchRoom.status).toBe(200);
    expect(batchRoom.data.wallIds.length).toBe(4);

    const syncEvt = await syncScopePromise;
    expect(syncEvt.scopes).toEqual(['stage3']);

    // 4. Real-Time Map Beacon Pings (Player focusCamera sanitized -> false; GM focusCamera -> true)
    const gmHeardPlayerPing = waitForSocketEvent<MapPingBroadcastPayload>(
      gmSocket,
      'map:pinged',
      (p) => p.senderUserId === lucasId
    );
    playerSocket.emit('map:ping', {
      adventureId,
      mapId,
      xPct: 25.5,
      yPct: 40.25,
      focusCamera: true, // Player attempts focusCamera -> server must sanitize to false!
    });
    const pPing = await gmHeardPlayerPing;
    expect(pPing.xPct).toBeCloseTo(25.5, 2);
    expect(pPing.focusCamera).toBe(false);

    const playerHeardGmPing = waitForSocketEvent<MapPingBroadcastPayload>(
      playerSocket,
      'map:pinged',
      (p) => p.senderUserId === gmId
    );
    gmSocket.emit('map:ping', {
      adventureId,
      mapId,
      xPct: 62.125,
      yPct: 33.5,
      focusCamera: true,
    });
    const gmPing = await playerHeardGmPing;
    expect(gmPing.focusCamera).toBe(true);

    // 5. Real-Time Token Drag Preview & Strict Anti-Cheat Isolation!
    const heroId = (
      await callApi<{ id: string }>(`/api/adventures/${adventureId}/creatures`, {
        method: 'POST',
        token: lucasToken,
        json: { kind: 'pc', name: 'Aragorn' },
      })
    ).data.id;

    const hiddenAssassinId = (
      await callApi<{ id: string }>(`/api/adventures/${adventureId}/creatures`, {
        method: 'POST',
        token: gmToken,
        json: { kind: 'monster_instance', name: 'Assassino das Sombras', visibilityScope: 'public' },
      })
    ).data.id;

    const occludedOrcId = (
      await callApi<{ id: string }>(`/api/adventures/${adventureId}/creatures`, {
        method: 'POST',
        token: gmToken,
        json: { kind: 'monster_instance', name: 'Orc na Cripta Fechada', visibilityScope: 'public' },
      })
    ).data.id;

    // Place Aragorn outside at (3, 5), Hidden Assassin right next to him at (4, 5) with `isHidden: true`,
    // and Occluded Orc inside the sealed 4-wall room `(8..14, 2..8)` at `(11, 5)`!
    const heroTokId = (
      await callApi<{ id: string }>(`/api/maps/${mapId}/tokens`, {
        method: 'POST',
        token: lucasToken,
        json: { creatureId: heroId, xCell: 3, yCell: 5 },
      })
    ).data.id;

    const hiddenTokId = (
      await callApi<{ id: string }>(`/api/maps/${mapId}/tokens`, {
        method: 'POST',
        token: gmToken,
        json: { creatureId: hiddenAssassinId, xCell: 4, yCell: 5, isHidden: true },
      })
    ).data.id;

    const occludedTokId = (
      await callApi<{ id: string }>(`/api/maps/${mapId}/tokens`, {
        method: 'POST',
        token: gmToken,
        json: { creatureId: occludedOrcId, xCell: 11, yCell: 5, isHidden: false },
      })
    ).data.id;

    // 5a. Player drags Aragorn -> GM receives live `token:drag-previewed`!
    const gmSawHeroDrag = waitForSocketEvent<TokenDragPreviewBroadcastPayload>(
      gmSocket,
      'token:drag-previewed',
      (d) => d.tokenId === heroTokId && d.active === true
    );
    playerSocket.emit('token:drag-preview', {
      adventureId,
      mapId,
      tokenId: heroTokId,
      xCell: 5,
      yCell: 5,
      active: true,
    });
    const heroDragEvt = await gmSawHeroDrag;
    expect(heroDragEvt.xCell).toBe(5);

    // 5b. GM drags Hidden Assassin AND Occluded Orc inside sealed room -> Player MUST receive ZERO drag leaks!
    const leakedDragsToPlayer: TokenDragPreviewBroadcastPayload[] = [];
    playerSocket.on('token:drag-previewed', (d: TokenDragPreviewBroadcastPayload) => {
      leakedDragsToPlayer.push(d);
    });

    gmSocket.emit('token:drag-preview', {
      adventureId,
      mapId,
      tokenId: hiddenTokId,
      xCell: 4,
      yCell: 6,
      active: true,
    });
    gmSocket.emit('token:drag-preview', {
      adventureId,
      mapId,
      tokenId: occludedTokId,
      xCell: 12,
      yCell: 5,
      active: true,
    });

    await new Promise((r) => setTimeout(r, 220));
    expect(leakedDragsToPlayer).toEqual([]);

    // 5c. Undo the 4-wall sealed room (`POST /api/maps/:mapId/walls/delete-batch`) -> room walls removed,
    // so now Orc at (11, 5) IS in open line-of-sight and Player DOES receive live drag preview!
    await callApi(`/api/maps/${mapId}/walls/delete-batch`, {
      method: 'POST',
      token: gmToken,
      json: { wallIds: batchRoom.data.wallIds },
    });

    const s3AfterUndo = await callApi<Stage3SupplementPayload>(
      `/api/adventures/${adventureId}/stage3`,
      { token: gmToken }
    );
    expect(s3AfterUndo.data.wallsByMap[mapId]?.length).toBe(0);

    const playerSawVisibleOrcDrag = waitForSocketEvent<TokenDragPreviewBroadcastPayload>(
      playerSocket,
      'token:drag-previewed',
      (d) => d.tokenId === occludedTokId
    );
    gmSocket.emit('token:drag-preview', {
      adventureId,
      mapId,
      tokenId: occludedTokId,
      xCell: 10,
      yCell: 5,
      active: true,
    });
    const visibleOrcDrag = await playerSawVisibleOrcDrag;
    expect(visibleOrcDrag.xCell).toBe(10);

    // 6. Disconnect Player -> GM immediately receives updated presence (`1` member left)!
    const presenceAfterLeave = waitForSocketEvent<AdventurePresencePayload>(
      gmSocket,
      'adventure:presence',
      (p) => p.adventureId === adventureId && p.members.length === 1
    );
    playerSocket.disconnect();
    const afterLeave = await presenceAfterLeave;
    expect(afterLeave.members[0]?.userId).toBe(gmId);
  });
});
