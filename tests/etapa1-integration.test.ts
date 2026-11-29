import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type {
  AdventureWorkspacePayload,
  ItemHistoryRecord,
  UserProfile,
} from '../src/shared/etapa1-types.ts';
import { startRpgDeskServer } from '../src/server/index.ts';

const cleanupFns: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanupFns.length > 0) {
    const fn = cleanupFns.pop()!;
    await fn();
  }
});

describe('Stage 1 End-to-End Invariants (IAM, Anti-Cheat, Old Dragon, Creatures & Inventory)', () => {
  it('enforces super_admin bootstrap, owner-vs-gm anti-cheat isolation, live AST formulas, links, and container transfers', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rpgdesk-stage1-'));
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

    // 1. Bootstrap initial super_admin (`daniel_gm`)
    const bootRes = await callApi<{ user: UserProfile; token: string }>('/api/auth/bootstrap', {
      method: 'POST',
      json: {
        username: 'daniel_gm',
        email: 'daniel@mesa.local',
        displayName: 'Daniel Mestre',
        password: 'password123',
      },
    });
    expect(bootRes.status).toBe(200);
    expect(bootRes.data.user.platformRole).toBe('super_admin');
    const gmToken = bootRes.data.token;
    const gmId = bootRes.data.user.id;

    // Second bootstrap attempt must be locked (409)
    const secondBoot = await callApi('/api/auth/bootstrap', {
      method: 'POST',
      json: {
        username: 'hacker',
        email: 'h@mesa.local',
        displayName: 'Hacker',
        password: 'password123',
      },
    });
    expect(secondBoot.status).toBe(409);

    // 2. Open registration creates common `user` (`lucas_owner_player`)
    const regLucas = await callApi<{ user: UserProfile; token: string }>('/api/auth/register', {
      method: 'POST',
      json: {
        username: 'lucas_player',
        email: 'lucas@mesa.local',
        displayName: 'Lucas (Dono/Jogador)',
        password: 'password123',
      },
    });
    expect(regLucas.status).toBe(200);
    expect(regLucas.data.user.platformRole).toBe('user');
    const lucasToken = regLucas.data.token;
    const lucasId = regLucas.data.user.id;

    // 3. IAM Role Request (`lucas_player` -> `admin`, approved by `super_admin`)
    const reqRole = await callApi<{ id: string }>('/api/iam/role-requests', {
      method: 'POST',
      token: lucasToken,
      json: { justification: 'Auxiliar gerenciamento de usuários' },
    });
    expect(reqRole.status).toBe(200);

    const approveRole = await callApi(`/api/iam/role-requests/${reqRole.data.id}/review`, {
      method: 'POST',
      token: gmToken,
      json: { decision: 'approved' },
    });
    expect(approveRole.status).toBe(200);

    const lucasMe = await callApi<{ user: UserProfile }>('/api/auth/me', { token: lucasToken });
    expect(lucasMe.data.user.platformRole).toBe('admin');

    // 4. Anti-Cheat Campaign: Lucas creates campaign as Owner playing as `player`, nominating Daniel as `gm`
    const campRes = await callApi<{ id: string }>('/api/campaigns', {
      method: 'POST',
      token: lucasToken,
      json: {
        name: 'Crônicas de Valen',
        systemName: 'Old Dragon',
        creatorRole: 'player',
        nominatedGmUserId: gmId,
      },
    });
    expect(campRes.status).toBe(200);
    const campaignId = campRes.data.id;

    // Daniel accepts the GM invite
    const danielHub = await callApi<{ myPendingInvites: Array<{ id: string }> }>(
      '/api/campaigns',
      { token: gmToken }
    );
    expect(danielHub.data.myPendingInvites.length).toBe(1);

    await callApi(`/api/invites/${danielHub.data.myPendingInvites[0]!.id}/respond`, {
      method: 'POST',
      token: gmToken,
      json: { decision: 'accept' },
    });

    // ANTI-CHEAT CHECK: Lucas (`owner_id`!) tries to self-promote to `gm` -> MUST stay `pending`!
    const selfPromote = await callApi<{ status: string }>(
      `/api/campaigns/${campaignId}/role-requests`,
      {
        method: 'POST',
        token: lucasToken,
        json: { targetUserId: lucasId, requestedRole: 'gm', reason: 'Tentando virar GM sozinho' },
      }
    );
    expect(selfPromote.data.status).toBe('pending');

    // 5. GM creates Adventure (copies Old Dragon template) + secret GM field + hidden NPC + PC for Lucas
    const advRes = await callApi<{ id: string }>(`/api/campaigns/${campaignId}/adventures`, {
      method: 'POST',
      token: gmToken,
      json: { name: 'A Fortaleza Congelada', templateId: 'preset_old_dragon' },
    });
    expect(advRes.status).toBe(200);
    const adventureId = advRes.data.id;

    // Add secret `gm_only` field live
    const secretField = await callApi<{ id: string }>(`/api/adventures/${adventureId}/fields`, {
      method: 'POST',
      token: gmToken,
      json: {
        section: 'Segredos',
        fieldKey: 'corrupcao_oculta',
        label: 'Corrupção Oculta',
        fieldType: 'number',
        visibilityScope: 'gm_only',
      },
    });
    expect(secretField.status).toBe(200);

    // GM creates hidden NPC (`gm_only`)
    await callApi(`/api/adventures/${adventureId}/creatures`, {
      method: 'POST',
      token: gmToken,
      json: { kind: 'npc', name: 'Assassino nas Sombras', visibilityScope: 'gm_only' },
    });

    // Lucas creates his own PC (`Elrond`)
    const pcRes = await callApi<{ id: string }>(`/api/adventures/${adventureId}/creatures`, {
      method: 'POST',
      token: lucasToken,
      json: { kind: 'pc', name: 'Elrond' },
    });
    expect(pcRes.status).toBe(200);
    const elrondId = pcRes.data.id;

    // Verify ANTI-CHEAT isolation when Owner-as-Player (`lucas_player`) fetches workspace!
    const lucasWs = await callApi<AdventureWorkspacePayload>(
      `/api/adventures/${adventureId}/workspace`,
      { token: lucasToken }
    );
    expect(lucasWs.data.campaign.isGm).toBe(false);
    expect(lucasWs.data.sheetFields.some((f) => f.fieldKey === 'corrupcao_oculta')).toBe(false);
    expect(lucasWs.data.creatures.some((c) => c.name === 'Assassino nas Sombras')).toBe(false);
    expect(
      lucasWs.data.lootContainers.some((p) => p.title === 'Baú Oculto do Mestre')
    ).toBe(false);

    // 6. Verify Old Dragon AST Formula Recalculation (`ca = 10 + mod(des) + armadura_bonus`)
    const desField = lucasWs.data.sheetFields.find((f) => f.fieldKey === 'des')!;
    const armField = lucasWs.data.sheetFields.find((f) => f.fieldKey === 'armadura_bonus')!;
    const caField = lucasWs.data.sheetFields.find((f) => f.fieldKey === 'ca')!;

    await callApi(`/api/creatures/${elrondId}/fields/${desField.id}`, {
      method: 'PATCH',
      token: lucasToken,
      json: { valueJson: { value: 16 } }, // mod(16) = +3
    });
    await callApi(`/api/creatures/${elrondId}/fields/${armField.id}`, {
      method: 'PATCH',
      token: lucasToken,
      json: { valueJson: { value: 2 } }, // +2 shield/leather
    });

    const updatedWs = await callApi<AdventureWorkspacePayload>(
      `/api/adventures/${adventureId}/workspace`,
      { token: lucasToken }
    );
    const elrond = updatedWs.data.creatures.find((c) => c.id === elrondId)!;
    expect(elrond.fieldValues[caField.id]).toEqual({ cached_value: 15 });

    // 7. Bestiary Instantiation + Temporary Mind-Control Link + 1-Click Reclaim
    const goblinTpl = await callApi<{ id: string }>(`/api/adventures/${adventureId}/creatures`, {
      method: 'POST',
      token: gmToken,
      json: { kind: 'monster_template', name: 'Zumbi da Cripta' },
    });
    const instRes = await callApi<{ createdIds: string[] }>(
      `/api/creatures/${goblinTpl.data.id}/instantiate`,
      {
        method: 'POST',
        token: gmToken,
        json: { count: 2, visibilityScope: 'public' },
      }
    );
    expect(instRes.data.createdIds.length).toBe(2);
    const zombie1Id = instRes.data.createdIds[0]!;

    const linkRes = await callApi<{ id: string }>(`/api/adventures/${adventureId}/links`, {
      method: 'POST',
      token: gmToken,
      json: {
        parentCreatureId: elrondId,
        childCreatureId: zombie1Id,
        linkType: 'temporary',
        notes: 'Anel de Comando de Mortos-Vivos',
      },
    });
    expect(linkRes.status).toBe(200);

    // Reclaim control in 1 click
    const reclaimRes = await callApi(`/api/links/${linkRes.data.id}/reclaim`, {
      method: 'POST',
      token: gmToken,
    });
    expect(reclaimRes.status).toBe(200);

    // 8. Container Inventory Creation, Transfer & History
    const swordRes = await callApi<{ id: string }>(`/api/adventures/${adventureId}/items`, {
      method: 'POST',
      token: lucasToken,
      json: {
        name: 'Espada Élfica',
        quantity: 1,
        properties: { weightKg: 1.5, damageFormula: '1d8+1' },
        containerType: 'creature',
        containerCreatureId: elrondId,
      },
    });
    expect(swordRes.status).toBe(200);

    const publicChest = updatedWs.data.lootContainers[0]!;
    await callApi(`/api/items/${swordRes.data.id}/transfer`, {
      method: 'POST',
      token: lucasToken,
      json: {
        toContainerType: 'map_pin',
        toPinId: publicChest.id,
        notes: 'Guardada no baú da entrada',
      },
    });

    const historyRes = await callApi<ItemHistoryRecord[]>(
      `/api/items/${swordRes.data.id}/history`,
      { token: lucasToken }
    );
    expect(historyRes.data.length).toBe(2);
    expect(historyRes.data[0]?.eventType).toBe('dropped');
  });
});
