import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type {
  AdventureWorkspacePayload,
  UserProfile,
} from '../src/shared/etapa1-types.js';
import type {
  ClockAdvancePreviewPayload,
  Stage2SupplementPayload,
} from '../src/shared/etapa2-types.js';
import { startRpgDeskServer } from '../src/server/index.js';

const cleanupFns: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanupFns.length > 0) {
    const fn = cleanupFns.pop()!;
    await fn();
  }
});

describe('Stage 2 End-to-End Invariants (Sessions, Mural, NPC Trades, Clock Conference, Turn Locks, Weather, Memories & Hybrid Roller)', () => {
  it('enforces server-side secrecy on memories/turn-locks, mandatory weather with individual overrides, 2-step clock conference, torch expiry, hybrid rolls, and atomic NPC trades', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rpgdesk-stage2-'));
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

    // 1. Setup GM (`daniel_gm`) + two players (`lucas_elrond` & `marina_aldric`)
    const bootGm = await callApi<{ user: UserProfile; token: string }>('/api/auth/bootstrap', {
      method: 'POST',
      json: {
        username: 'daniel_gm',
        email: 'daniel@mesa.local',
        displayName: 'Daniel Mestre',
        password: 'password123',
      },
    });
    expect(bootGm.status).toBe(200);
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

    // Create Campaign + invite both players + create Old Dragon Adventure
    const campRes = await callApi<{ id: string }>('/api/campaigns', {
      method: 'POST',
      token: gmToken,
      json: {
        name: 'A Cidadela de Inverno',
        systemName: 'Old Dragon',
        creatorRole: 'gm',
      },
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
      expect(inv.status).toBe(200);
      await callApi(`/api/invites/${inv.data.id}/respond`, {
        method: 'POST',
        token: tok,
        json: { decision: 'accept' },
      });
    }

    const advRes = await callApi<{ id: string }>(`/api/campaigns/${campaignId}/adventures`, {
      method: 'POST',
      token: gmToken,
      json: { name: 'Ruínas Sob a Nevasca', templateId: 'preset_old_dragon' },
    });
    expect(advRes.status).toBe(200);
    const adventureId = advRes.data.id;

    // Create PCs (`Elrond`, `Aldric`), an NPC (`Mercador Anão`), and a `monster_template`
    const elrondRes = await callApi<{ id: string }>(`/api/adventures/${adventureId}/creatures`, {
      method: 'POST',
      token: lucasToken,
      json: { kind: 'pc', name: 'Elrond' },
    });
    const elrondId = elrondRes.data.id;

    const aldricRes = await callApi<{ id: string }>(`/api/adventures/${adventureId}/creatures`, {
      method: 'POST',
      token: marinaToken,
      json: { kind: 'pc', name: 'Aldric' },
    });
    const aldricId = aldricRes.data.id;

    const dwarfNpcRes = await callApi<{ id: string }>(`/api/adventures/${adventureId}/creatures`, {
      method: 'POST',
      token: gmToken,
      json: { kind: 'npc', name: 'Mercador Anão', visibilityScope: 'public' },
    });
    const dwarfNpcId = dwarfNpcRes.data.id;

    const tplMonsterRes = await callApi<{ id: string }>(`/api/adventures/${adventureId}/creatures`, {
      method: 'POST',
      token: gmToken,
      json: { kind: 'monster_template', name: 'Lobo Branco (Modelo)' },
    });
    const tplMonsterId = tplMonsterRes.data.id;

    // Set Elrond INT = 16 (`mod(int) = +3`) and Moedas = 100 PO
    const initWs = await callApi<AdventureWorkspacePayload>(
      `/api/adventures/${adventureId}/workspace`,
      { token: gmToken }
    );
    const intField = initWs.data.sheetFields.find((f) => f.fieldKey === 'int')!;
    const coinField = initWs.data.sheetFields.find((f) => f.fieldKey === 'moedas')!;

    await callApi(`/api/creatures/${elrondId}/fields/${intField.id}`, {
      method: 'PATCH',
      token: lucasToken,
      json: { valueJson: { value: 16 } },
    });
    await callApi(`/api/creatures/${elrondId}/fields/${coinField.id}`, {
      method: 'PATCH',
      token: gmToken,
      json: { valueJson: { value: 100 } },
    });

    // 2. Start Live Session + Mural House Rule + Restricted Clue
    const sessRes = await callApi<{ id: string; sessionNumber: number }>(
      `/api/adventures/${adventureId}/sessions`,
      {
        method: 'POST',
        token: gmToken,
        json: { title: 'O Portão Norte' },
      }
    );
    expect(sessRes.status).toBe(200);
    expect(sessRes.data.sessionNumber).toBe(1);

    await callApi(`/api/adventures/${adventureId}/mural`, {
      method: 'POST',
      token: gmToken,
      json: {
        postType: 'house_rule',
        title: 'Descanso no Gelo',
        content: 'Sem abrigo aquecido, descanso curto não recupera PV.',
        visibilityScope: 'public',
      },
    });

    await callApi(`/api/adventures/${adventureId}/mural`, {
      method: 'POST',
      token: gmToken,
      json: {
        postType: 'scene_image',
        title: 'Visão Élfica Secreta',
        content: 'Apenas Elrond enxerga o brilho azul sob o gelo.',
        visibilityScope: 'restricted',
        grantedUserIds: [lucasId],
      },
    });

    const marinaStage2Init = await callApi<Stage2SupplementPayload>(
      `/api/adventures/${adventureId}/stage2`,
      { token: marinaToken }
    );
    expect(marinaStage2Init.data.activeSession?.title).toBe('O Portão Norte');
    expect(marinaStage2Init.data.muralPosts.some((p) => p.title === 'Descanso no Gelo')).toBe(true);
    expect(marinaStage2Init.data.muralPosts.some((p) => p.title === 'Visão Élfica Secreta')).toBe(false);

    const lucasStage2Init = await callApi<Stage2SupplementPayload>(
      `/api/adventures/${adventureId}/stage2`,
      { token: lucasToken }
    );
    expect(lucasStage2Init.data.muralPosts.some((p) => p.title === 'Visão Élfica Secreta')).toBe(true);

    // 3. Share Item Without Transferring Ownership (`POST /api/items/:id/share-memory`)
    const medallionRes = await callApi<{ id: string }>(`/api/adventures/${adventureId}/items`, {
      method: 'POST',
      token: lucasToken,
      json: {
        name: 'Medalhão Runico de Valen',
        description:
          'A inscrição antiga grava claramente sete símbolos lunares apontando para a cripta leste sob a cachoeira.',
        quantity: 1,
        containerType: 'creature',
        containerCreatureId: elrondId,
      },
    });
    expect(medallionRes.status).toBe(200);
    const medallionId = medallionRes.data.id;

    // Elrond shows the medallion to Aldric WITHOUT transferring item ownership
    const shareRes = await callApi(`/api/items/${medallionId}/share-memory`, {
      method: 'POST',
      token: lucasToken,
      json: { targetCreatureIds: [aldricId], decayHalfLifeHours: 72 },
    });
    expect(shareRes.status).toBe(200);

    // Verify item STILL belongs to Elrond, while Aldric gained a 100% memory!
    const wsAfterShare = await callApi<AdventureWorkspacePayload>(
      `/api/adventures/${adventureId}/workspace`,
      { token: marinaToken }
    );
    const medallionAfterShare = wsAfterShare.data.items.find((i) => i.id === medallionId)!;
    expect(medallionAfterShare.containerCreatureId).toBe(elrondId);

    const marinaMem100 = await callApi<Stage2SupplementPayload>(
      `/api/adventures/${adventureId}/stage2`,
      { token: marinaToken }
    );
    expect(marinaMem100.data.memories.length).toBe(1);
    expect(marinaMem100.data.memories[0]!.fidelityPct).toBe(100);
    expect(marinaMem100.data.memories[0]!.playerRenderedContent).toContain('sete símbolos lunares');
    // Server-side anti-cheat: raw `originalContent` field must NEVER be sent to non-GM players!
    expect(marinaMem100.data.memories[0]!.originalContent).toBeUndefined();

    // 4. Turn Locks (`3` turns): Secrecy + Action Blocking
    const lockRes = await callApi<{ id: string }>(`/api/adventures/${adventureId}/turn-locks`, {
      method: 'POST',
      token: gmToken,
      json: {
        creatureId: elrondId,
        title: 'Arrombar Cofre Congelado',
        playerVisibleStatus: 'Trabalhando nos pinos da fechadura congelada...',
        gmNotes: 'Armadilha de agulha venenosa se desistir no meio',
        pendingOutcomeText: 'Rascunho secreto do Mestre antes de revelar',
        totalTurns: 3,
        locksMapMovement: true,
        locksActions: true,
      },
    });
    expect(lockRes.status).toBe(200);
    const turnLockId = lockRes.data.id;

    // Player sees lock progress, NEVER sees `gmNotes`, `pendingOutcomeText`, or `revealedOutcomeText` yet
    const lucasLockedView = await callApi<Stage2SupplementPayload>(
      `/api/adventures/${adventureId}/stage2`,
      { token: lucasToken }
    );
    const playerLock = lucasLockedView.data.turnLocks[0]!;
    expect(playerLock.completedTurns).toBe(0);
    expect(playerLock.totalTurns).toBe(3);
    expect(playerLock.gmNotes).toBeUndefined();
    expect(playerLock.pendingOutcomeText).toBeUndefined();
    expect(playerLock.revealedOutcomeText).toBeNull();

    // Spontaneous roll by locked Elrond MUST be blocked with HTTP 409!
    const blockedRoll = await callApi(`/api/adventures/${adventureId}/rolls/execute`, {
      method: 'POST',
      token: lucasToken,
      json: {
        creatureId: elrondId,
        title: 'Tentar vasculhar corredor',
        actionCategory: 'investigation',
        diceFormula: '1d20',
        rollSource: 'digital',
      },
    });
    expect(blockedRoll.status).toBe(409);

    // 5. Mandatory Environment (`mod_frio_intenso`) + Individual Creature Effect Editing
    const envRes = await callApi<{ id: string }>(`/api/adventures/${adventureId}/environments`, {
      method: 'POST',
      token: gmToken,
      json: {
        presetId: 'mod_frio_intenso',
        category: 'weather',
        isMandatory: true,
        visibilityScope: 'public',
      },
    });
    expect(envRes.status).toBe(200);

    const gmAfterEnv = await callApi<Stage2SupplementPayload>(
      `/api/adventures/${adventureId}/stage2`,
      { token: gmToken }
    );
    // Propagated to Elrond, Aldric, and Mercador Anão, but NOT to monster_template!
    expect(gmAfterEnv.data.activeEffects.some((e) => e.targetId === elrondId)).toBe(true);
    expect(gmAfterEnv.data.activeEffects.some((e) => e.targetId === aldricId)).toBe(true);
    expect(gmAfterEnv.data.activeEffects.some((e) => e.targetId === dwarfNpcId)).toBe(true);
    expect(gmAfterEnv.data.activeEffects.some((e) => e.targetId === tplMonsterId)).toBe(false);

    // Customize Aldric's individual weather effect (wearing heavy fur cloak -> no penalty)
    const aldricWeatherEff = gmAfterEnv.data.activeEffects.find(
      (e) => e.targetId === aldricId && e.sourceEnvironmentId === envRes.data.id
    )!;
    const patchEff = await callApi(`/api/effects/${aldricWeatherEff.id}`, {
      method: 'PATCH',
      token: gmToken,
      json: {
        statModifiers: [],
        actionModifiers: { combat: 0, movement: 0, investigation: 0 },
      },
    });
    expect(patchEff.status).toBe(200);

    // 6. GM Improvised Roll Request + Hybrid Physical Die Resolution + Random Mini-Table
    const rrRes = await callApi<{ id: string }>(`/api/adventures/${adventureId}/roll-requests`, {
      method: 'POST',
      token: gmToken,
      json: {
        targetUserId: lucasId,
        targetCreatureId: elrondId,
        actionCategory: 'investigation',
        promptText: 'Decifrar mecanismo rúnico sob nevasca',
        diceFormula: '1d20 + mod(int)',
        randomTable: [
          { min: 1, max: 14, result: 'Pinos travam no gelo' },
          { min: 15, max: 30, result: 'Mecanismo rúnico alinhado com sucesso!' },
        ],
        saveAsRecurringAction: true,
      },
    });
    expect(rrRes.status).toBe(200);

    // Elrond (`int = 16` => `mod(int) = +3`, plus `mod_frio_intenso` `investigation = -2`)
    // rolls a physical `15` on the real table: `15 + 3 - 2 = 16` -> matches `15..30`!
    const execRoll = await callApi<{
      id: string;
      result: {
        finalTotal: number;
        rollSource: string;
        randomTableHit: string | null;
      };
    }>(`/api/adventures/${adventureId}/rolls/execute`, {
      method: 'POST',
      token: lucasToken,
      json: {
        rollRequestId: rrRes.data.id,
        rollSource: 'physical',
        physicalRolls: [15],
      },
    });
    expect(execRoll.status).toBe(200);
    expect(execRoll.data.result.rollSource).toBe('physical');
    expect(execRoll.data.result.finalTotal).toBe(16);
    expect(execRoll.data.result.randomTableHit).toBe(
      'Mecanismo rúnico alinhado com sucesso!'
    );

    // 7. Torch Linked to Canonical Clock + Two-Step Turn Conference (`preview` -> `confirm`)
    const torchRes = await callApi<{ id: string }>(`/api/adventures/${adventureId}/items`, {
      method: 'POST',
      token: lucasToken,
      json: {
        name: 'Tocha de Resina',
        quantity: 1,
        isLightSource: true,
        lightConfig: {
          brightMeters: 6,
          dimMeters: 9,
          durationSeconds: 3600, // 1 hour = 6 exploration turns (6 * 600s)
          isLit: false,
        },
        containerType: 'creature',
        containerCreatureId: elrondId,
      },
    });
    const torchId = torchRes.data.id;

    // Light the torch!
    await callApi(`/api/items/${torchId}`, {
      method: 'PATCH',
      token: lucasToken,
      json: { lightLit: true },
    });

    // Step 7a: Preview advancing +6 exploration turns (3600s) -> NO DB mutation yet!
    const previewRes = await callApi<ClockAdvancePreviewPayload>(
      `/api/adventures/${adventureId}/clock/preview`,
      {
        method: 'POST',
        token: gmToken,
        json: { steps: 6 },
      }
    );
    expect(previewRes.status).toBe(200);
    expect(previewRes.data.fromTick).toBe(0);
    expect(previewRes.data.toTick).toBe(3600);
    expect(
      previewRes.data.expiringEffects.some((e) => e.name.includes('Tocha de Resina'))
    ).toBe(true);
    expect(previewRes.data.turnLocksProgress[0]?.willCompleteNow).toBe(true);

    // Verify preview did NOT mutate `currentTick` or unlight the torch yet
    const wsBeforeConfirm = await callApi<AdventureWorkspacePayload>(
      `/api/adventures/${adventureId}/workspace`,
      { token: lucasToken }
    );
    expect(wsBeforeConfirm.data.adventure.currentTick).toBe(0);
    expect(
      wsBeforeConfirm.data.items.find((i) => i.id === torchId)?.lightConfig?.isLit
    ).toBe(true);

    // Step 7b: Confirm Turn Conference (+6 turns, revealing custom Turn Lock outcome!)
    const confirmRes = await callApi<{ ok: boolean; toTick: number }>(
      `/api/adventures/${adventureId}/clock/confirm`,
      {
        method: 'POST',
        token: gmToken,
        json: {
          steps: 6,
          gmNarrativeNote: 'A última chama da tocha vacila no exato instante em que o cofre cede!',
          lockResolutions: [
            {
              lockId: turnLockId,
              outcomeText: 'O cofre se abre revelando um mapa estelar intacto!',
              revealAndUnlock: true,
            },
          ],
        },
      }
    );
    expect(confirmRes.status).toBe(200);
    expect(confirmRes.data.toTick).toBe(3600);

    // Verify Torch automatically extinguished + Turn Lock outcome revealed + Elrond unlocked!
    const wsAfterConfirm = await callApi<AdventureWorkspacePayload>(
      `/api/adventures/${adventureId}/workspace`,
      { token: lucasToken }
    );
    expect(wsAfterConfirm.data.adventure.currentTick).toBe(3600);
    expect(
      wsAfterConfirm.data.items.find((i) => i.id === torchId)?.lightConfig?.isLit
    ).toBe(false);

    const lucasAfterUnlock = await callApi<Stage2SupplementPayload>(
      `/api/adventures/${adventureId}/stage2`,
      { token: lucasToken }
    );
    const unlockedView = lucasAfterUnlock.data.turnLocks.find((l) => l.id === turnLockId)!;
    expect(unlockedView.status).toBe('completed');
    expect(unlockedView.outcomeRevealed).toBe(true);
    expect(unlockedView.revealedOutcomeText).toBe(
      'O cofre se abre revelando um mapa estelar intacto!'
    );
    expect(unlockedView.gmNotes).toBeUndefined(); // Private GM notes stay private forever!

    // Spontaneous digital roll now succeeds (200) because Elrond is unlocked
    const freeRoll = await callApi(`/api/adventures/${adventureId}/rolls/execute`, {
      method: 'POST',
      token: lucasToken,
      json: {
        creatureId: elrondId,
        title: 'Salto sobre fenda de gelo',
        actionCategory: 'movement',
        diceFormula: '1d20',
        rollSource: 'digital',
      },
    });
    expect(freeRoll.status).toBe(200);

    // 8. Memory Forgetting Curve (`40..79%` masked, `<40%` vague summary) + GM Dual Vision `👁️`
    await callApi(`/api/adventures/${adventureId}/clock-scale`, {
      method: 'PATCH',
      token: gmToken,
      json: { clockScale: 'travel_days' }, // 86400s per step (1 day)
    });

    // Advance 3 days (+259200s => ~50% fidelity on 72h half-life memory)
    await callApi(`/api/adventures/${adventureId}/clock/confirm`, {
      method: 'POST',
      token: gmToken,
      json: { steps: 3 },
    });

    const marinaDegraded50 = await callApi<Stage2SupplementPayload>(
      `/api/adventures/${adventureId}/stage2`,
      { token: marinaToken }
    );
    const aldricMem50 = marinaDegraded50.data.memories[0]!;
    expect(aldricMem50.fidelityPct).toBeGreaterThanOrEqual(40);
    expect(aldricMem50.fidelityPct).toBeLessThan(80);
    expect(aldricMem50.playerRenderedContent).toContain('[...trecho borrado...]');
    expect(aldricMem50.originalContent).toBeUndefined();

    // GM Dual-Vision check: GM receives BOTH `originalContent` AND `playerRenderedContent`!
    const gmDualVision = await callApi<Stage2SupplementPayload>(
      `/api/adventures/${adventureId}/stage2`,
      { token: gmToken }
    );
    const gmViewOfAldricMem = gmDualVision.data.memories.find((m) => m.id === aldricMem50.id)!;
    expect(gmViewOfAldricMem.originalContent).toContain('sete símbolos lunares');
    expect(gmViewOfAldricMem.playerRenderedContent).toContain('[...trecho borrado...]');
    expect(gmDualVision.data.turnSummaries.length).toBeGreaterThan(0);

    // Advance 6 more days -> fidelity drops below 40% -> player sees ONLY vague summary!
    await callApi(`/api/adventures/${adventureId}/clock/confirm`, {
      method: 'POST',
      token: gmToken,
      json: { steps: 6 },
    });

    const marinaVague = await callApi<Stage2SupplementPayload>(
      `/api/adventures/${adventureId}/stage2`,
      { token: marinaToken }
    );
    const aldricMemLow = marinaVague.data.memories[0]!;
    expect(aldricMemLow.fidelityPct).toBeLessThan(40);
    expect(aldricMemLow.playerRenderedContent).toContain('não recorda os detalhes exatos');
    expect(aldricMemLow.playerRenderedContent).not.toContain('cripta leste');
    expect(aldricMemLow.originalContent).toBeUndefined();

    // GM recharges memory back to 100%!
    await callApi(`/api/memories/${aldricMemLow.id}`, {
      method: 'PATCH',
      token: gmToken,
      json: { rechargeNow: true },
    });

    const marinaRecharged = await callApi<Stage2SupplementPayload>(
      `/api/adventures/${adventureId}/stage2`,
      { token: marinaToken }
    );
    expect(marinaRecharged.data.memories[0]!.fidelityPct).toBe(100);
    expect(marinaRecharged.data.memories[0]!.playerRenderedContent).toContain('cripta leste');

    // 9. NPC Interaction Impersonation + Atomic Trade (`item + coins + item_lost memory`)
    const interRes = await callApi<{ id: string }>(`/api/adventures/${adventureId}/interactions`, {
      method: 'POST',
      token: gmToken,
      json: { title: 'Negociação na Estalagem do Anão', visibilityScope: 'public' },
    });
    const interactionId = interRes.data.id;

    // GM speaks impersonating `Mercador Anão`
    const npcMsg = await callApi(`/api/interactions/${interactionId}/messages`, {
      method: 'POST',
      token: gmToken,
      json: {
        impersonatedCreatureId: dwarfNpcId,
        content: 'Dou um mapa seguro em troca desse medalhão e 35 peças de ouro!',
      },
    });
    expect(npcMsg.status).toBe(200);

    // Elrond executes atomic trade: hands over `Medalhão Runico de Valen` + `35 PO` to `Mercador Anão`
    const tradeRes = await callApi(`/api/interactions/${interactionId}/trade`, {
      method: 'POST',
      token: lucasToken,
      json: {
        fromCreatureId: elrondId,
        toCreatureId: dwarfNpcId,
        itemId: medallionId,
        coinsAmount: 35,
        createMemoryForGiver: true,
        notes: 'Acordo fechado na mesa da estalagem',
      },
    });
    expect(tradeRes.status).toBe(200);

    // Verify atomic transfer of item + coins + `item_lost` memory on Elrond!
    const wsFinal = await callApi<AdventureWorkspacePayload>(
      `/api/adventures/${adventureId}/workspace`,
      { token: gmToken }
    );
    const tradedItem = wsFinal.data.items.find((i) => i.id === medallionId)!;
    expect(tradedItem.containerCreatureId).toBe(dwarfNpcId);

    const elrondFinal = wsFinal.data.creatures.find((c) => c.id === elrondId)!;
    const dwarfFinal = wsFinal.data.creatures.find((c) => c.id === dwarfNpcId)!;
    expect(elrondFinal.fieldValues[coinField.id]).toEqual({ value: 65 });
    expect(dwarfFinal.fieldValues[coinField.id]).toEqual({ value: 35 });

    const lucasFinalStage2 = await callApi<Stage2SupplementPayload>(
      `/api/adventures/${adventureId}/stage2`,
      { token: lucasToken }
    );
    expect(
      lucasFinalStage2.data.memories.some(
        (m) => m.creatureId === elrondId && m.sourceType === 'item_lost'
      )
    ).toBe(true);

    // Consolidate Session #1 Chronicle
    const endSess = await callApi(`/api/sessions/${sessRes.data.id}`, {
      method: 'PATCH',
      token: gmToken,
      json: {
        chronicleSummary:
          'Os heróis abriram o cofre congelado e negociaram o medalhão com o Mercador Anão.',
        endSession: true,
      },
    });
    expect(endSess.status).toBe(200);
  });
});
