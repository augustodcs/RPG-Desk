import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import type { Server as SocketIOServer } from 'socket.io';
import { z } from 'zod';
import type {
  ItemHistoryEventType,
  ItemHistoryRecord,
  ItemProperties,
  LightSourceConfig,
} from '../../shared/etapa1-types.js';
import type { VisibilityScope } from '../../shared/types.js';
import {
  canViewEntity,
  getCampaignMemberRole,
  isCampaignGm,
  requireAuth,
} from '../auth.js';
import type { RpgDeskDatabase } from '../db.js';
import {
  detectRawImageMeta,
  loadSharp,
  mimeTypeFromFileName,
} from '../lib/sharp-loader.js';
import { syncEntityGrants } from './adventures.js';

function describeContainer(
  db: RpgDeskDatabase,
  containerType: 'creature' | 'map_pin' | 'lost_destroyed',
  creatureId: string | null,
  pinId: string | null,
  lostReason?: string | null
): string {
  if (containerType === 'creature' && creatureId) {
    const c = db.sqlite
      .prepare('SELECT name FROM creatures WHERE id = ?')
      .get(creatureId) as { name: string } | undefined;
    return c ? `Inventário: ${c.name}` : 'Criatura';
  }
  if (containerType === 'map_pin' && pinId) {
    const p = db.sqlite
      .prepare('SELECT title FROM map_pins WHERE id = ?')
      .get(pinId) as { title: string } | undefined;
    return p ? `Local/Baú: ${p.title}` : 'Local';
  }
  return lostReason ? `Perdido/Destruído (${lostReason})` : 'Perdido / Destruído';
}

export function registerInventoryAndMediaRoutes(
  app: FastifyInstance,
  db: RpgDeskDatabase,
  io: SocketIOServer
) {
  function emitAdventureSync(adventureId: string) {
    io.to(`adventure:${adventureId}`).emit('adventure:sync', { adventureId });
  }

  function getAdventureContext(adventureId: string) {
    return db.sqlite
      .prepare('SELECT id, campaign_id, current_tick FROM adventures WHERE id = ?')
      .get(adventureId) as
      | { id: string; campaign_id: string; current_tick: number }
      | undefined;
  }

  // ==========================================================================
  // 1. Multi-Core Image Upload (`sharp` WebP) & Protected Media Delivery
  // ==========================================================================

  app.post('/api/media/upload', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const query = req.query as {
      campaignId?: string;
      preset?: 'avatar' | 'item' | 'cover' | 'map';
      rotate?: string;
    };
    const campaignId = String(query.campaignId ?? 'global').replace(/[^a-zA-Z0-9_-]/g, '');
    const preset = query.preset ?? 'item';
    const rawRotate = Number(query.rotate ?? 0);
    const extraRotate =
      rawRotate === 90 || rawRotate === 180 || rawRotate === 270 ? rawRotate : 0;

    if (campaignId !== 'global') {
      const camp = db.sqlite
        .prepare('SELECT owner_id FROM campaigns WHERE id = ?')
        .get(campaignId) as { owner_id: string } | undefined;
      if (!camp) return reply.code(404).send({ error: 'Campanha não encontrada.' });
      const role = getCampaignMemberRole(db, campaignId, user.id);
      if (!role && camp.owner_id !== user.id) {
        return reply.code(403).send({ error: 'Sem permissão para enviar arquivos nesta campanha.' });
      }
    }

    const file = await req.file();
    if (!file) {
      return reply.code(400).send({ error: 'Nenhum arquivo de imagem enviado.' });
    }

    const rawBuffer = await file.toBuffer();
    const maxDim =
      preset === 'avatar' ? 512 : preset === 'map' ? 4096 : 1024;
    const quality = preset === 'map' ? 86 : 82;

    let optimizedBuffer: Buffer;
    let outWidth = 0;
    let outHeight = 0;
    let outExt = 'webp';

    const sharpFn = await loadSharp();
    if (sharpFn) {
      try {
        const baseBuffer =
          extraRotate !== 0 ? await sharpFn(rawBuffer).rotate().toBuffer() : rawBuffer;
        const pipeline =
          extraRotate !== 0 ? sharpFn(baseBuffer).rotate(extraRotate) : sharpFn(baseBuffer).rotate();

        const result = await pipeline
          .resize({
            width: maxDim,
            height: maxDim,
            fit: 'inside',
            withoutEnlargement: true,
          })
          .webp({ quality, effort: 4 })
          .toBuffer({ resolveWithObject: true });
        optimizedBuffer = result.data;
        outWidth = result.info.width;
        outHeight = result.info.height;
      } catch {
        return reply
          .code(400)
          .send({ error: 'Formato de imagem inválido. Use PNG, JPG, WebP ou AVIF.' });
      }
    } else {
      const detected = detectRawImageMeta(rawBuffer);
      if (!detected) {
        return reply
          .code(400)
          .send({ error: 'Formato de imagem inválido. Use PNG, JPG, WebP ou AVIF.' });
      }
      optimizedBuffer = rawBuffer;
      outWidth = detected.width;
      outHeight = detected.height;
      outExt = detected.ext;
    }

    const targetDir = path.join(db.mediaDir, campaignId);
    fs.mkdirSync(targetDir, { recursive: true });

    const fileName = `${preset}-${crypto.randomUUID()}.${outExt}`;
    const filePath = path.join(targetDir, fileName);
    await fs.promises.writeFile(filePath, optimizedBuffer);

    return {
      url: `/api/media/${campaignId}/${fileName}`,
      sizeBytes: optimizedBuffer.length,
      width: outWidth,
      height: outHeight,
    };
  });

  app.get('/api/media/:campaignId/:fileName', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const { campaignId: rawCamp, fileName: rawName } = req.params as {
      campaignId: string;
      fileName: string;
    };
    const campaignId = rawCamp.replace(/[^a-zA-Z0-9_-]/g, '');
    const fileName = path.basename(rawName);

    if (campaignId !== 'global') {
      const camp = db.sqlite
        .prepare('SELECT owner_id FROM campaigns WHERE id = ?')
        .get(campaignId) as { owner_id: string } | undefined;
      if (!camp) return reply.code(404).send({ error: 'Campanha não encontrada.' });
      const role = getCampaignMemberRole(db, campaignId, user.id);
      if (!role && camp.owner_id !== user.id) {
        return reply.code(403).send({ error: 'Acesso negado à mídia desta campanha.' });
      }
    }

    const filePath = path.join(db.mediaDir, campaignId, fileName);
    if (!fs.existsSync(filePath)) {
      return reply.code(404).send({ error: 'Imagem não encontrada.' });
    }

    reply.header('Content-Type', mimeTypeFromFileName(fileName));
    reply.header('Cache-Control', 'private, max-age=86400');
    return reply.send(fs.createReadStream(filePath));
  });

  // ==========================================================================
  // 2. Loot / Scene Containers (`map_pins`)
  // ==========================================================================

  app.post('/api/adventures/:adventureId/containers', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const adventureId = String((req.params as { adventureId: string }).adventureId);
    const adv = getAdventureContext(adventureId);
    if (!adv) return reply.code(404).send({ error: 'Aventura não encontrada.' });
    if (!isCampaignGm(db, adv.campaign_id, user.id)) {
      return reply
        .code(403)
        .send({ error: 'Apenas o Mestre pode criar novos contêineres/baús na aventura.' });
    }

    const schema = z.object({
      title: z.string().trim().min(1, 'Informe o nome do contêiner/baú.').max(90),
      description: z.string().trim().max(500).default(''),
      visibilityScope: z.enum(['gm_only', 'public', 'restricted']).default('gm_only'),
      grantedUserIds: z.array(z.string().uuid()).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? 'Dados inválidos.' });
    }

    const pinId = crypto.randomUUID();
    db.runTransaction(() => {
      db.sqlite
        .prepare(
          `INSERT INTO map_pins (id, adventure_id, title, description, pin_type, visibility_scope)
           VALUES (?, ?, ?, ?, 'loot_container', ?)`
        )
        .run(
          pinId,
          adventureId,
          parsed.data.title,
          parsed.data.description,
          parsed.data.visibilityScope
        );

      syncEntityGrants(
        db,
        adventureId,
        'map_pin',
        pinId,
        parsed.data.visibilityScope,
        parsed.data.grantedUserIds,
        user.id
      );
    });

    emitAdventureSync(adventureId);
    return { id: pinId };
  });

  app.patch('/api/containers/:pinId', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const pinId = String((req.params as { pinId: string }).pinId);
    const pin = db.sqlite
      .prepare('SELECT * FROM map_pins WHERE id = ?')
      .get(pinId) as Record<string, unknown> | undefined;
    if (!pin) return reply.code(404).send({ error: 'Contêiner não encontrado.' });

    const adv = getAdventureContext(String(pin.adventure_id));
    if (!adv) return reply.code(404).send({ error: 'Aventura não encontrada.' });
    if (!isCampaignGm(db, adv.campaign_id, user.id)) {
      return reply.code(403).send({ error: 'Apenas o Mestre pode editar contêineres.' });
    }

    const schema = z.object({
      title: z.string().trim().min(1).max(90).optional(),
      visibilityScope: z.enum(['gm_only', 'public', 'restricted']).optional(),
      grantedUserIds: z.array(z.string().uuid()).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Dados inválidos.' });

    const nextScope =
      parsed.data.visibilityScope ?? (pin.visibility_scope as VisibilityScope);

    db.runTransaction(() => {
      db.sqlite
        .prepare('UPDATE map_pins SET title = ?, visibility_scope = ? WHERE id = ?')
        .run(parsed.data.title ?? String(pin.title), nextScope, pinId);

      if (
        parsed.data.visibilityScope !== undefined ||
        parsed.data.grantedUserIds !== undefined
      ) {
        syncEntityGrants(
          db,
          adv.id,
          'map_pin',
          pinId,
          nextScope,
          parsed.data.grantedUserIds,
          user.id
        );
      }
    });

    emitAdventureSync(adv.id);
    return { ok: true };
  });

  app.delete('/api/containers/:pinId', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const pinId = String((req.params as { pinId: string }).pinId);
    const pin = db.sqlite
      .prepare('SELECT * FROM map_pins WHERE id = ?')
      .get(pinId) as Record<string, unknown> | undefined;
    if (!pin) return reply.code(404).send({ error: 'Baú/contêiner não encontrado.' });

    const adv = getAdventureContext(String(pin.adventure_id));
    if (!adv) return reply.code(404).send({ error: 'Aventura não encontrada.' });
    if (!isCampaignGm(db, adv.campaign_id, user.id)) {
      return reply.code(403).send({ error: 'Apenas o Mestre remove baús e contêineres.' });
    }

    db.runTransaction(() => {
      db.sqlite.prepare('DELETE FROM items WHERE container_pin_id = ?').run(pinId);
      db.sqlite.prepare('UPDATE vehicles SET cargo_pin_id = NULL WHERE cargo_pin_id = ?').run(pinId);
      db.sqlite
        .prepare("DELETE FROM entity_visibility_grants WHERE entity_type = 'map_pin' AND entity_id = ?")
        .run(pinId);
      db.sqlite.prepare('DELETE FROM map_pins WHERE id = ?').run(pinId);
    });

    emitAdventureSync(adv.id);
    return { ok: true };
  });

  // ==========================================================================
  // 3. Container Inventory CRUD, Atomic Transfers & History
  // ==========================================================================

  app.post('/api/adventures/:adventureId/items', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const adventureId = String((req.params as { adventureId: string }).adventureId);
    const adv = getAdventureContext(adventureId);
    if (!adv) return reply.code(404).send({ error: 'Aventura não encontrada.' });

    const myRole = getCampaignMemberRole(db, adv.campaign_id, user.id);
    if (!myRole) return reply.code(403).send({ error: 'Sem acesso a esta aventura.' });
    const isGm = isCampaignGm(db, adv.campaign_id, user.id);

    const schema = z.object({
      name: z.string().trim().min(1, 'Informe o nome do item.').max(100),
      description: z.string().trim().max(2000).default(''),
      imageUrl: z.string().trim().max(500).nullable().optional(),
      quantity: z.number().int().min(1).max(999999).default(1),
      properties: z
        .object({
          weightKg: z.number().min(0).optional(),
          slots: z.number().min(0).optional(),
          damageFormula: z.string().max(60).optional(),
          armorBonus: z.number().optional(),
          valueCoins: z.number().min(0).optional(),
          tags: z.array(z.string().max(30)).optional(),
        })
        .default({}),
      isLightSource: z.boolean().default(false),
      lightConfig: z
        .object({
          brightMeters: z.number().min(0).max(120).default(6),
          dimMeters: z.number().min(0).max(120).default(9),
          durationSeconds: z.number().int().min(1).nullable().default(3600),
          isLit: z.boolean().default(false),
        })
        .nullable()
        .optional(),
      containerType: z.enum(['creature', 'map_pin', 'lost_destroyed']),
      containerCreatureId: z.string().uuid().nullable().optional(),
      containerPinId: z.string().uuid().nullable().optional(),
      lostReason: z.string().trim().max(250).nullable().optional(),
      isEquipped: z.boolean().default(false),
      visibilityScope: z.enum(['gm_only', 'public', 'restricted']).optional(),
      grantedUserIds: z.array(z.string().uuid()).optional(),
    });

    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? 'Item inválido.' });
    }

    const d = parsed.data;

    // Validate container ownership for non-GM players
    if (!isGm) {
      if (d.containerType !== 'creature' || !d.containerCreatureId) {
        return reply
          .code(403)
          .send({ error: 'Jogadores só podem adicionar itens ao próprio personagem ou montaria.' });
      }
      const creature = db.sqlite
        .prepare('SELECT owner_user_id, controller_user_id FROM creatures WHERE id = ? AND adventure_id = ?')
        .get(d.containerCreatureId, adventureId) as
        | { owner_user_id: string | null; controller_user_id: string | null }
        | undefined;
      if (
        !creature ||
        (creature.owner_user_id !== user.id && creature.controller_user_id !== user.id)
      ) {
        return reply.code(403).send({ error: 'Você não controla este contêiner.' });
      }
    }

    const cCreatureId = d.containerType === 'creature' ? (d.containerCreatureId ?? null) : null;
    const cPinId = d.containerType === 'map_pin' ? (d.containerPinId ?? null) : null;
    if (d.containerType === 'creature' && !cCreatureId) {
      return reply.code(400).send({ error: 'Selecione a criatura dona do inventário.' });
    }
    if (d.containerType === 'map_pin' && !cPinId) {
      return reply.code(400).send({ error: 'Selecione o baú/local do mapa.' });
    }

    const effectiveScope: VisibilityScope = isGm
      ? (d.visibilityScope ?? 'public')
      : 'public';

    const itemId = crypto.randomUUID();
    const toLabel = describeContainer(
      db,
      d.containerType,
      cCreatureId,
      cPinId,
      d.lostReason
    );

    db.runTransaction(() => {
      db.sqlite
        .prepare(
          `INSERT INTO items (
            id, adventure_id, name, description, image_url, quantity, properties,
            is_light_source, light_config, container_type, container_creature_id,
            container_pin_id, lost_reason, is_equipped, visibility_scope, created_by
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          itemId,
          adventureId,
          d.name,
          d.description,
          d.imageUrl ?? null,
          d.quantity,
          JSON.stringify(d.properties as ItemProperties),
          d.isLightSource ? 1 : 0,
          d.isLightSource && d.lightConfig
            ? JSON.stringify(d.lightConfig as LightSourceConfig)
            : null,
          d.containerType,
          cCreatureId,
          cPinId,
          d.containerType === 'lost_destroyed' ? (d.lostReason ?? null) : null,
          d.isEquipped ? 1 : 0,
          effectiveScope,
          user.id
        );

      db.sqlite
        .prepare(
          `INSERT INTO item_history (
            id, item_id, adventure_id, event_type, from_container_type, from_entity_id, from_label,
            to_container_type, to_entity_id, to_label, actor_user_id, notes, in_game_tick
          ) VALUES (?, ?, ?, 'created', NULL, NULL, NULL, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          crypto.randomUUID(),
          itemId,
          adventureId,
          d.containerType,
          cCreatureId ?? cPinId,
          toLabel,
          user.id,
          'Item registrado na aventura.',
          Number(adv.current_tick ?? 0)
        );

      if (isGm) {
        syncEntityGrants(
          db,
          adventureId,
          'item',
          itemId,
          effectiveScope,
          d.grantedUserIds,
          user.id
        );
      }
    });

    emitAdventureSync(adventureId);
    return { id: itemId };
  });

  // Update Item Properties / Equip / Torch Lit / Visibility
  app.patch('/api/items/:itemId', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const itemId = String((req.params as { itemId: string }).itemId);
    const item = db.sqlite
      .prepare('SELECT * FROM items WHERE id = ?')
      .get(itemId) as Record<string, unknown> | undefined;
    if (!item) return reply.code(404).send({ error: 'Item não encontrado.' });

    const adv = getAdventureContext(String(item.adventure_id));
    if (!adv) return reply.code(404).send({ error: 'Aventura não encontrada.' });
    const isGm = isCampaignGm(db, adv.campaign_id, user.id);

    let controlsHolder = false;
    if (item.container_type === 'creature' && item.container_creature_id) {
      const holder = db.sqlite
        .prepare('SELECT owner_user_id, controller_user_id FROM creatures WHERE id = ?')
        .get(String(item.container_creature_id)) as
        | { owner_user_id: string | null; controller_user_id: string | null }
        | undefined;
      controlsHolder =
        holder?.owner_user_id === user.id || holder?.controller_user_id === user.id;
    }

    if (!isGm && !controlsHolder) {
      return reply.code(403).send({ error: 'Sem permissão para alterar este item.' });
    }

    const schema = z.object({
      name: z.string().trim().min(1).max(100).optional(),
      description: z.string().trim().max(2000).optional(),
      imageUrl: z.string().trim().max(500).nullable().optional(),
      quantity: z.number().int().min(0).max(999999).optional(),
      isEquipped: z.boolean().optional(),
      lightLit: z.boolean().optional(),
      visibilityScope: z.enum(['gm_only', 'public', 'restricted']).optional(),
      grantedUserIds: z.array(z.string().uuid()).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Dados inválidos.' });

    const d = parsed.data;
    let nextLightJson = item.light_config ? String(item.light_config) : null;
    if (d.lightLit !== undefined && Boolean(item.is_light_source)) {
      const currentCfg: LightSourceConfig = nextLightJson
        ? (JSON.parse(nextLightJson) as LightSourceConfig)
        : { brightMeters: 6, dimMeters: 9, durationSeconds: 3600, isLit: false };
      nextLightJson = JSON.stringify({ ...currentCfg, isLit: d.lightLit });
    }

    const nextScope = isGm
      ? (d.visibilityScope ?? (item.visibility_scope as VisibilityScope))
      : (item.visibility_scope as VisibilityScope);

    db.runTransaction(() => {
      db.sqlite
        .prepare(
          `UPDATE items
           SET name = ?, description = ?, image_url = ?, quantity = ?,
               is_equipped = ?, light_config = ?, visibility_scope = ?
           WHERE id = ?`
        )
        .run(
          d.name ?? String(item.name),
          d.description ?? String(item.description ?? ''),
          d.imageUrl === undefined ? (item.image_url as string | null) : d.imageUrl,
          d.quantity ?? Number(item.quantity ?? 1),
          d.isEquipped === undefined ? Number(item.is_equipped ?? 0) : d.isEquipped ? 1 : 0,
          nextLightJson,
          nextScope,
          itemId
        );

      // Sync Torch / Light Source active_effect timer with Canonical Clock!
      if (d.lightLit !== undefined && Boolean(item.is_light_source)) {
        db.sqlite
          .prepare(
            "UPDATE active_effects SET status = 'removed_manually', ended_reason = 'Luz apagada manualmente' WHERE target_type = 'item' AND target_id = ? AND status = 'active'"
          )
          .run(itemId);
        db.sqlite
          .prepare('UPDATE map_light_sources SET is_active = ? WHERE attached_item_id = ?')
          .run(d.lightLit ? 1 : 0, itemId);

        if (d.lightLit && nextLightJson) {
          const parsedLight = JSON.parse(nextLightJson) as LightSourceConfig;
          const dur = parsedLight.durationSeconds ?? 3600;
          const curTick = Number(adv.current_tick ?? 0);
          db.sqlite
            .prepare(
              `INSERT INTO active_effects (
                id, adventure_id, name, description, category, target_type, target_id,
                duration_type, duration_ticks, started_at_tick, expires_at_tick, status, visibility_scope
              ) VALUES (?, ?, ?, 'Fonte de luz acesa ligada ao relógio', 'light', 'item', ?, 'finite', ?, ?, ?, 'active', 'public')`
            )
            .run(
              crypto.randomUUID(),
              adv.id,
              `🔥 ${d.name ?? String(item.name)}`,
              itemId,
              dur,
              curTick,
              curTick + dur
            );
        }
      }

      if (isGm && (d.visibilityScope !== undefined || d.grantedUserIds !== undefined)) {
        syncEntityGrants(
          db,
          adv.id,
          'item',
          itemId,
          nextScope,
          d.grantedUserIds,
          user.id
        );
      }
    });

    emitAdventureSync(adv.id);
    return { ok: true };
  });

  // Direct Item Deletion (No Transfer Needed!)
  app.delete('/api/items/:itemId', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const itemId = String((req.params as { itemId: string }).itemId);
    const item = db.sqlite
      .prepare('SELECT * FROM items WHERE id = ?')
      .get(itemId) as Record<string, unknown> | undefined;
    if (!item) return reply.code(404).send({ error: 'Item não encontrado.' });

    const adv = getAdventureContext(String(item.adventure_id));
    if (!adv) return reply.code(404).send({ error: 'Aventura não encontrada.' });
    const isGm = isCampaignGm(db, adv.campaign_id, user.id);

    let canDelete = isGm || String(item.created_by ?? '') === user.id;
    if (!canDelete && item.container_type === 'creature' && item.container_creature_id) {
      const holder = db.sqlite
        .prepare('SELECT owner_user_id, controller_user_id FROM creatures WHERE id = ?')
        .get(String(item.container_creature_id)) as
        | { owner_user_id: string | null; controller_user_id: string | null }
        | undefined;
      canDelete =
        holder?.owner_user_id === user.id || holder?.controller_user_id === user.id;
    }

    if (!canDelete) {
      return reply.code(403).send({ error: 'Sem permissão para excluir este item.' });
    }

    db.runTransaction(() => {
      db.sqlite
        .prepare("DELETE FROM active_effects WHERE target_type = 'item' AND target_id = ?")
        .run(itemId);
      db.sqlite
        .prepare('DELETE FROM map_light_sources WHERE attached_item_id = ?')
        .run(itemId);
      db.sqlite
        .prepare("DELETE FROM entity_visibility_grants WHERE entity_type = 'item' AND entity_id = ?")
        .run(itemId);
      db.sqlite.prepare('DELETE FROM items WHERE id = ?').run(itemId);
    });

    emitAdventureSync(adv.id);
    return { ok: true };
  });

  // Atomic Item Transfer Between Containers + Immutable History Log
  app.post('/api/items/:itemId/transfer', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const itemId = String((req.params as { itemId: string }).itemId);
    const item = db.sqlite
      .prepare('SELECT * FROM items WHERE id = ?')
      .get(itemId) as Record<string, unknown> | undefined;
    if (!item) return reply.code(404).send({ error: 'Item não encontrado.' });

    const adv = getAdventureContext(String(item.adventure_id));
    if (!adv) return reply.code(404).send({ error: 'Aventura não encontrada.' });
    const isGm = isCampaignGm(db, adv.campaign_id, user.id);

    // Check permission on current container
    let canMove = isGm;
    if (!canMove) {
      if (item.container_type === 'creature' && item.container_creature_id) {
        const holder = db.sqlite
          .prepare('SELECT owner_user_id, controller_user_id FROM creatures WHERE id = ?')
          .get(String(item.container_creature_id)) as
          | { owner_user_id: string | null; controller_user_id: string | null }
          | undefined;
        canMove =
          holder?.owner_user_id === user.id || holder?.controller_user_id === user.id;
      } else if (item.container_type === 'map_pin' && item.container_pin_id) {
        // Players can pick up items from visible loot containers
        const pin = db.sqlite
          .prepare('SELECT visibility_scope FROM map_pins WHERE id = ?')
          .get(String(item.container_pin_id)) as { visibility_scope: VisibilityScope } | undefined;
        if (
          pin &&
          canViewEntity(
            db,
            adv.campaign_id,
            'map_pin',
            String(item.container_pin_id),
            pin.visibility_scope,
            user.id
          )
        ) {
          canMove = true;
        }
      }
    }

    if (!canMove) {
      return reply.code(403).send({ error: 'Você não tem permissão para mover este item.' });
    }

    const schema = z.object({
      toContainerType: z.enum(['creature', 'map_pin', 'lost_destroyed']),
      toCreatureId: z.string().uuid().nullable().optional(),
      toPinId: z.string().uuid().nullable().optional(),
      eventType: z
        .enum([
          'transferred',
          'dropped',
          'picked_up',
          'bought',
          'sold',
          'stolen',
          'lost',
          'destroyed',
        ])
        .optional(),
      notes: z.string().trim().max(300).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Destino inválido.' });

    const d = parsed.data;
    const targetCreatureId = d.toContainerType === 'creature' ? (d.toCreatureId ?? null) : null;
    const targetPinId = d.toContainerType === 'map_pin' ? (d.toPinId ?? null) : null;

    if (d.toContainerType === 'creature' && !targetCreatureId) {
      return reply.code(400).send({ error: 'Selecione o personagem ou companheiro de destino.' });
    }
    if (d.toContainerType === 'map_pin' && !targetPinId) {
      return reply.code(400).send({ error: 'Selecione o baú/local de destino.' });
    }

    if (targetPinId && !isGm && item.container_pin_id !== targetPinId) {
      const targetVehicle = db.sqlite
        .prepare('SELECT name, max_cargo_kg FROM vehicles WHERE cargo_pin_id = ?')
        .get(targetPinId) as { name: string; max_cargo_kg: number } | undefined;
      if (targetVehicle) {
        const existingItems = db.sqlite
          .prepare("SELECT quantity, properties FROM items WHERE container_type = 'map_pin' AND container_pin_id = ?")
          .all(targetPinId) as Array<{ quantity: number; properties: string }>;
        let curKg = 0;
        for (const ei of existingItems) {
          const props = JSON.parse(ei.properties || '{}') as ItemProperties;
          curKg += (Number(ei.quantity) || 1) * (Number(props.weightKg) || 0);
        }
        const movingProps = JSON.parse(String(item.properties || '{}')) as ItemProperties;
        const movingKg = (Number(item.quantity) || 1) * (Number(movingProps.weightKg) || 0);
        if (movingKg > 0 && curKg + movingKg > Number(targetVehicle.max_cargo_kg) + 1e-6) {
          return reply.code(409).send({
            error: `Capacidade do bagageiro de ${targetVehicle.name} excedida (${(curKg + movingKg).toFixed(1)}kg / ${targetVehicle.max_cargo_kg}kg).`,
          });
        }
      }
    }

    const inferredEvent: ItemHistoryEventType =
      d.eventType ??
      (d.toContainerType === 'lost_destroyed'
        ? 'lost'
        : d.toContainerType === 'map_pin'
          ? 'dropped'
          : item.container_type === 'map_pin'
            ? 'picked_up'
            : 'transferred');

    const fromLabel = describeContainer(
      db,
      item.container_type as 'creature' | 'map_pin' | 'lost_destroyed',
      item.container_creature_id ? String(item.container_creature_id) : null,
      item.container_pin_id ? String(item.container_pin_id) : null,
      item.lost_reason ? String(item.lost_reason) : null
    );
    const toLabel = describeContainer(
      db,
      d.toContainerType,
      targetCreatureId,
      targetPinId,
      d.notes
    );

    db.runTransaction(() => {
      db.sqlite
        .prepare(
          `UPDATE items
           SET container_type = ?,
               container_creature_id = ?,
               container_pin_id = ?,
               lost_reason = ?,
               is_equipped = CASE WHEN ? != 'creature' THEN 0 ELSE is_equipped END
           WHERE id = ?`
        )
        .run(
          d.toContainerType,
          targetCreatureId,
          targetPinId,
          d.toContainerType === 'lost_destroyed' ? (d.notes ?? 'Perdido/Destruído') : null,
          d.toContainerType,
          itemId
        );

      db.sqlite
        .prepare(
          `INSERT INTO item_history (
            id, item_id, adventure_id, event_type, from_container_type, from_entity_id, from_label,
            to_container_type, to_entity_id, to_label, actor_user_id, notes, in_game_tick
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          crypto.randomUUID(),
          itemId,
          adv.id,
          inferredEvent,
          String(item.container_type),
          (item.container_creature_id as string | null) ??
            (item.container_pin_id as string | null),
          fromLabel,
          d.toContainerType,
          targetCreatureId ?? targetPinId,
          toLabel,
          user.id,
          d.notes ?? null,
          Number(adv.current_tick ?? 0)
        );
    });

    emitAdventureSync(adv.id);
    return { ok: true };
  });

  // Item Ownership History Timeline
  app.get('/api/items/:itemId/history', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const itemId = String((req.params as { itemId: string }).itemId);
    const item = db.sqlite
      .prepare('SELECT * FROM items WHERE id = ?')
      .get(itemId) as Record<string, unknown> | undefined;
    if (!item) return reply.code(404).send({ error: 'Item não encontrado.' });

    const adv = getAdventureContext(String(item.adventure_id));
    if (!adv) return reply.code(404).send({ error: 'Aventura não encontrada.' });

    if (
      !canViewEntity(
        db,
        adv.campaign_id,
        'item',
        itemId,
        item.visibility_scope as VisibilityScope,
        user.id
      )
    ) {
      return reply.code(403).send({ error: 'Sem permissão para visualizar o histórico deste item.' });
    }

    const rows = db.sqlite
      .prepare(
        `SELECT h.*, p.display_name AS actor_name
         FROM item_history h
         JOIN profiles p ON p.id = h.actor_user_id
         WHERE h.item_id = ?
         ORDER BY h.created_at DESC, h.rowid DESC`
      )
      .all(itemId) as Array<Record<string, unknown>>;

    return rows.map(
      (r): ItemHistoryRecord => ({
        id: String(r.id),
        itemId,
        adventureId: adv.id,
        eventType: r.event_type as ItemHistoryEventType,
        fromLabel: r.from_label ? String(r.from_label) : null,
        toLabel: r.to_label ? String(r.to_label) : null,
        actorDisplayName: String(r.actor_name),
        notes: r.notes ? String(r.notes) : null,
        inGameTick: Number(r.in_game_tick ?? 0),
        createdAt: String(r.created_at),
      })
    );
  });
}
