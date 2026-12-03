import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Fastify from 'fastify';
import fastifyCookie from '@fastify/cookie';
import fastifyCors from '@fastify/cors';
import fastifyMultipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import { Server as SocketIOServer } from 'socket.io';
import { z } from 'zod';
import { resolveHybridRoll } from '../shared/engine/dice.js';
import { hasUnobstructedLineOfSight, type MinimalWall } from '../shared/engine/tactical-map.js';
import type {
  AdventurePresenceMember,
  AdventurePresencePayload,
  MapPingBroadcastPayload,
  TokenDragPreviewBroadcastPayload,
} from '../shared/etapa4-types.js';
import type {
  BackupInfo,
  CampaignRole,
  ConnectedDevice,
  HybridRollEvent,
  LogEntry,
  ServiceStatus,
} from '../shared/types.js';
import {
  getCampaignMemberRole,
  hashSessionToken,
  isCampaignGm,
  SESSION_COOKIE_NAME,
} from './auth.js';
import { createHotBackupZip, getLatestBackup } from './backup.js';
import { initDatabase } from './db.js';
import { discoverLanEndpoints, generateLanQrDataUrl } from './network.js';
import { registerAdventureAndCreatureRoutes } from './routes/adventures.js';
import { registerCampaignRoutes } from './routes/campaigns.js';
import { registerClockWeatherMemoriesRoutes } from './routes/clock-weather-memories.js';
import { registerIamRoutes } from './routes/iam.js';
import { registerInventoryAndMediaRoutes } from './routes/inventory-and-media.js';
import { registerMapsAndCombatRoutes } from './routes/maps-and-combat.js';
import { registerSessionMuralInteractionsDiceRoutes } from './routes/session-mural-interactions-dice.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '../..');

export interface StartServerOptions {
  port?: number;
  dataDir?: string;
  hostControlToken?: string;
}

const rollRequestSchema = z.object({
  actorName: z.string().min(1).max(60).default('Elrond'),
  actionTitle: z.string().min(1).max(100).default('Teste de Investigação'),
  actionCategory: z
    .enum(['combat', 'movement', 'investigation', 'interaction', 'perception', 'general'])
    .default('investigation'),
  die: z.enum(['d4', 'd6', 'd8', 'd10', 'd12', 'd20', 'd100']).default('d20'),
  rollSource: z.enum(['physical', 'digital']),
  physicalValue: z.number().int().optional(),
  modifiers: z
    .array(
      z.object({
        label: z.string(),
        value: z.number(),
        source: z.enum(['attribute', 'environment', 'effect', 'custom']),
      })
    )
    .optional(),
});

function parseCookieHeader(cookieHeader: string | undefined): Record<string, string> {
  if (!cookieHeader) return {};
  const out: Record<string, string> = {};
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = decodeURIComponent(part.slice(idx + 1).trim());
    out[k] = v;
  }
  return out;
}

export async function startRpgDeskServer(options: StartServerOptions = {}) {
  const port = Number(options.port ?? process.env.PORT ?? 3000);
  const hostToken = options.hostControlToken ?? process.env.RPG_DESK_HOST_TOKEN ?? '';
  const startedAtDate = new Date();

  const recentLogs: LogEntry[] = [];
  const recentRolls: HybridRollEvent[] = [];
  const connectedDevices = new Map<string, ConnectedDevice>();

  interface RoomSocketMember {
    socketId: string;
    userId: string;
    displayName: string;
    username: string;
    role: CampaignRole;
    deviceType: 'desktop' | 'mobile';
    connectedAt: string;
  }
  const adventureRoomSockets = new Map<string, Map<string, RoomSocketMember>>();

  function pushLog(level: LogEntry['level'], source: LogEntry['source'], message: string) {
    const entry: LogEntry = {
      id: crypto.randomUUID(),
      timestamp: new Date().toISOString(),
      level,
      source,
      message,
    };
    recentLogs.unshift(entry);
    if (recentLogs.length > 80) recentLogs.pop();

    if (hostToken && typeof process.send === 'function') {
      process.send({ type: 'server-log', payload: entry });
    }
  }

  const db = initDatabase(options.dataDir);
  let lastBackup: BackupInfo | null = getLatestBackup(db.backupsDir);
  pushLog('info', 'db', `SQLite pronto em modo WAL (mmap 512 MB) em ${db.dbPath}`);

  const app = Fastify({ logger: false });
  await app.register(fastifyCors, { origin: true, credentials: true });
  await app.register(fastifyCookie);
  await app.register(fastifyMultipart, {
    limits: { fileSize: 60 * 1024 * 1024 },
  });

  const io = new SocketIOServer(app.server, {
    cors: { origin: true, credentials: true },
  });

  const lanEndpoints = discoverLanEndpoints(port);
  const localUrl = `http://localhost:${port}`;
  const primaryLanUrl = lanEndpoints[0]?.url ?? localUrl;
  const qrCodeDataUrl = await generateLanQrDataUrl(primaryLanUrl);

  const cpus = os.cpus();
  const cpuModel = cpus[0]?.model?.trim() ?? 'CPU x64';
  const cpuCores = cpus.length;
  const totalRamGb = Math.round((os.totalmem() / 1024 ** 3) * 10) / 10;

  function buildServiceStatus(): ServiceStatus {
    const freshEndpoints = discoverLanEndpoints(port);
    return {
      state: 'running',
      port,
      startedAt: startedAtDate.toISOString(),
      uptimeSeconds: Math.floor((Date.now() - startedAtDate.getTime()) / 1000),
      localUrl,
      primaryLanUrl: freshEndpoints[0]?.url ?? localUrl,
      lanEndpoints: freshEndpoints,
      qrCodeDataUrl,
      connectedDevices: [...connectedDevices.values()],
      db: db.getTelemetry(),
      hardware: {
        cpuModel,
        cpuCores,
        totalRamGb,
        processRssMb: Math.round((process.memoryUsage().rss / 1024 ** 2) * 10) / 10,
        nodeVersion: process.version,
      },
      dataDir: db.dataDir,
      lastBackup,
      autoStartWindows: false,
      recentLogs: recentLogs.slice(0, 40),
    };
  }

  function isLocalOrAuthorizedHost(ip: string, reqHeaderToken?: string): boolean {
    if (hostToken && reqHeaderToken === hostToken) return true;
    return ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
  }

  // --- Service & Health Endpoints ---
  app.get('/api/health', async () => ({
    ok: true,
    name: 'RPG Desk Local Service',
    uptimeSeconds: Math.floor((Date.now() - startedAtDate.getTime()) / 1000),
  }));

  app.get('/api/service/status', async () => buildServiceStatus());

  app.post('/api/service/backup', async (req, reply) => {
    const token = req.headers['x-rpgdesk-host-token'];
    const headerVal = Array.isArray(token) ? token[0] : token;
    if (!isLocalOrAuthorizedHost(req.ip, headerVal)) {
      return reply
        .code(403)
        .send({ error: 'Apenas o computador Host (Mestre) pode disparar backups.' });
    }
    const info = await createHotBackupZip(db);
    lastBackup = info;
    pushLog(
      'info',
      'backup',
      `Backup criado com sucesso: ${info.fileName} (${Math.round(info.sizeBytes / 1024)} KB)`
    );
    io.emit('service:status', buildServiceStatus());
    return info;
  });

  app.get('/api/dice/recent', async () => recentRolls);

  app.post('/api/dice/roll', async (req, reply) => {
    const parsed = rollRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply
        .code(400)
        .send({ error: 'Parâmetros de rolagem inválidos.', details: parsed.error.flatten() });
    }
    try {
      const event = resolveHybridRoll(parsed.data);
      recentRolls.unshift(event);
      if (recentRolls.length > 30) recentRolls.pop();
      pushLog(
        'info',
        'ws',
        `${event.actorName} rolou ${event.die} (${event.rollSource === 'physical' ? 'Dado Físico' : 'Digital'}): ${event.rawDieValue} -> Total ${event.finalTotal}`
      );
      io.emit('dice:rolled', event);
      io.emit('service:status', buildServiceStatus());
      return event;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Erro na rolagem';
      return reply.code(400).send({ error: msg });
    }
  });

  // --- Stage 1, Stage 2 & Stage 3 Domain Modules ---
  registerIamRoutes(app, db, pushLog);
  registerCampaignRoutes(app, db, io);
  registerAdventureAndCreatureRoutes(app, db, io);
  registerInventoryAndMediaRoutes(app, db, io);
  registerClockWeatherMemoriesRoutes(app, db, io);
  registerSessionMuralInteractionsDiceRoutes(app, db, io);
  registerMapsAndCombatRoutes(app, db, io);

  // --- Serve Compiled Frontend SPA ---
  const clientDistDir = path.join(rootDir, 'dist', 'client');
  if (fs.existsSync(clientDistDir)) {
    await app.register(fastifyStatic, {
      root: clientDistDir,
      prefix: '/',
      wildcard: false,
      setHeaders(res, filePath) {
        if (filePath.endsWith('index.html') || filePath.endsWith('sw.js')) {
          res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
        }
      },
    });

    app.setNotFoundHandler(async (req, reply) => {
      if (req.url.startsWith('/api/')) {
        return reply.code(404).send({ error: 'Rota de API não encontrada.' });
      }
      reply.header('Cache-Control', 'no-cache, no-store, must-revalidate');
      return reply.sendFile('index.html');
    });
  }

  // --- Socket.IO Real-Time Hub (Presence + Pings + Safe Drag Preview + Adventure Rooms) ---
  function broadcastAdventurePresence(adventureId: string) {
    const bySocket = adventureRoomSockets.get(adventureId);
    const byUser = new Map<string, AdventurePresenceMember>();

    if (bySocket) {
      for (const entry of bySocket.values()) {
        const existing = byUser.get(entry.userId);
        if (!existing) {
          byUser.set(entry.userId, {
            userId: entry.userId,
            displayName: entry.displayName,
            username: entry.username,
            role: entry.role,
            deviceTypes: [entry.deviceType],
            connectedAt: entry.connectedAt,
          });
        } else {
          if (!existing.deviceTypes.includes(entry.deviceType)) {
            existing.deviceTypes.push(entry.deviceType);
          }
        }
      }
    }

    const roleOrder: Record<CampaignRole, number> = { gm: 0, co_gm: 1, player: 2 };
    const members = [...byUser.values()].sort(
      (a, b) =>
        (roleOrder[a.role] ?? 9) - (roleOrder[b.role] ?? 9) ||
        a.displayName.localeCompare(b.displayName)
    );

    const payload: AdventurePresencePayload = { adventureId, members };
    io.to(`adventure:${adventureId}`).emit('adventure:presence', payload);
  }

  const mapPingSchema = z.object({
    adventureId: z.string().uuid(),
    mapId: z.string().uuid(),
    xPct: z.number().min(0).max(100),
    yPct: z.number().min(0).max(100),
    focusCamera: z.boolean().optional(),
  });

  const tokenDragSchema = z.object({
    adventureId: z.string().uuid(),
    mapId: z.string().uuid(),
    tokenId: z.string().uuid(),
    xCell: z.number().min(-10).max(350),
    yCell: z.number().min(-10).max(350),
    active: z.boolean(),
  });

  io.on('connection', (socket) => {
    const ua = String(socket.handshake.headers['user-agent'] ?? '');
    const clientKind = String(socket.handshake.query.client ?? '');
    const isMobile = /android|iphone|ipad|mobile/i.test(ua);
    const deviceType: ConnectedDevice['deviceType'] =
      clientKind === 'console' ? 'console' : isMobile ? 'mobile' : 'desktop';
    const rawIp = socket.handshake.address.replace('::ffff:', '');

    // Resolve authenticated user from cookie or auth token if present
    const cookies = parseCookieHeader(socket.handshake.headers.cookie);
    const rawToken =
      cookies[SESSION_COOKIE_NAME] ||
      (typeof socket.handshake.auth?.token === 'string' ? socket.handshake.auth.token : '');

    let authUser: { id: string; display_name: string; username: string } | undefined;
    if (rawToken) {
      authUser = db.sqlite
        .prepare(
          `SELECT p.id, p.display_name, p.username
           FROM auth_sessions s
           JOIN profiles p ON p.id = s.user_id
           WHERE s.token_hash = ? AND s.expires_at > ? AND p.status = 'active'`
        )
        .get(hashSessionToken(rawToken), new Date().toISOString()) as
        | { id: string; display_name: string; username: string }
        | undefined;
    }

    const device: ConnectedDevice = {
      socketId: socket.id,
      label:
        deviceType === 'console'
          ? 'Mini Console (Host)'
          : authUser
            ? `${authUser.display_name} (${isMobile ? 'Mobile' : 'Desktop'})`
            : isMobile
              ? `Celular na Mesa (${rawIp})`
              : `Navegador Desktop (${rawIp})`,
      deviceType,
      ip: rawIp,
      connectedAt: new Date().toISOString(),
    };

    connectedDevices.set(socket.id, device);
    if (deviceType !== 'console') {
      pushLog('info', 'ws', `Conectado: ${device.label}`);
    }

    socket.emit('service:status', buildServiceStatus());
    socket.emit('dice:history', recentRolls);
    io.emit('service:status', buildServiceStatus());

    socket.on('adventure:join', (payload: { adventureId?: string }) => {
      if (!authUser || !payload?.adventureId) return;
      const adv = db.sqlite
        .prepare('SELECT campaign_id FROM adventures WHERE id = ?')
        .get(payload.adventureId) as { campaign_id: string } | undefined;
      if (!adv) return;
      const role = getCampaignMemberRole(db, adv.campaign_id, authUser.id);
      if (role) {
        void socket.join(`adventure:${payload.adventureId}`);
        let roomMap = adventureRoomSockets.get(payload.adventureId);
        if (!roomMap) {
          roomMap = new Map();
          adventureRoomSockets.set(payload.adventureId, roomMap);
        }
        roomMap.set(socket.id, {
          socketId: socket.id,
          userId: authUser.id,
          displayName: authUser.display_name,
          username: authUser.username,
          role,
          deviceType: isMobile ? 'mobile' : 'desktop',
          connectedAt: device.connectedAt,
        });
        broadcastAdventurePresence(payload.adventureId);
      }
    });

    socket.on('adventure:leave', (payload: { adventureId?: string }) => {
      if (payload?.adventureId) {
        void socket.leave(`adventure:${payload.adventureId}`);
        const roomMap = adventureRoomSockets.get(payload.adventureId);
        if (roomMap?.delete(socket.id)) {
          if (roomMap.size === 0) adventureRoomSockets.delete(payload.adventureId);
          broadcastAdventurePresence(payload.adventureId);
        }
      }
    });

    // Ephemeral Real-Time Map Beacon Ping (Macro & Tactical Maps)
    socket.on('map:ping', (rawPayload: unknown) => {
      if (!authUser) return;
      const parsed = mapPingSchema.safeParse(rawPayload);
      if (!parsed.success) return;
      const d = parsed.data;

      const adv = db.sqlite
        .prepare('SELECT campaign_id FROM adventures WHERE id = ?')
        .get(d.adventureId) as { campaign_id: string } | undefined;
      if (!adv) return;

      const role = getCampaignMemberRole(db, adv.campaign_id, authUser.id);
      if (!role) return;

      const mapExists = db.sqlite
        .prepare('SELECT id FROM maps WHERE id = ? AND adventure_id = ?')
        .get(d.mapId, d.adventureId);
      if (!mapExists) return;

      const isGm = isCampaignGm(db, adv.campaign_id, authUser.id);
      const pingMsg: MapPingBroadcastPayload = {
        pingId: crypto.randomUUID(),
        adventureId: d.adventureId,
        mapId: d.mapId,
        senderUserId: authUser.id,
        senderName: authUser.display_name,
        senderRole: role,
        color: isGm ? '#f59e0b' : '#34d399',
        xPct: Number(d.xPct.toFixed(4)),
        yPct: Number(d.yPct.toFixed(4)),
        focusCamera: isGm && Boolean(d.focusCamera),
        createdAt: new Date().toISOString(),
      };

      io.to(`adventure:${d.adventureId}`).emit('map:pinged', pingMsg);
    });

    // Ephemeral Real-Time Token Drag Preview (Anti-Cheat Sanitized: NEVER leaks hidden or occluded GM tokens!)
    socket.on('token:drag-preview', (rawPayload: unknown) => {
      if (!authUser) return;
      const parsed = tokenDragSchema.safeParse(rawPayload);
      if (!parsed.success) return;
      const d = parsed.data;

      const adv = db.sqlite
        .prepare('SELECT campaign_id FROM adventures WHERE id = ?')
        .get(d.adventureId) as { campaign_id: string } | undefined;
      if (!adv) return;

      const role = getCampaignMemberRole(db, adv.campaign_id, authUser.id);
      if (!role) return;
      const isGm = isCampaignGm(db, adv.campaign_id, authUser.id);

      const tok = db.sqlite
        .prepare(
          `SELECT t.id, t.x_cell, t.y_cell, t.is_hidden,
                  c.owner_user_id, c.controller_user_id, c.kind,
                  m.grid_cols, m.grid_rows
           FROM map_tokens t
           JOIN creatures c ON c.id = t.creature_id
           JOIN maps m ON m.id = t.map_id
           WHERE t.id = ? AND t.map_id = ? AND m.adventure_id = ?`
        )
        .get(d.tokenId, d.mapId, d.adventureId) as
        | {
            id: string;
            x_cell: number;
            y_cell: number;
            is_hidden: number;
            owner_user_id: string | null;
            controller_user_id: string | null;
            kind: string;
            grid_cols: number;
            grid_rows: number;
          }
        | undefined;
      if (!tok) return;

      if (!isGm && tok.owner_user_id !== authUser.id && tok.controller_user_id !== authUser.id) {
        return;
      }

      const roomMap = adventureRoomSockets.get(d.adventureId);
      if (!roomMap) return;

      const msg: TokenDragPreviewBroadcastPayload = {
        adventureId: d.adventureId,
        mapId: d.mapId,
        tokenId: d.tokenId,
        senderUserId: authUser.id,
        senderName: authUser.display_name,
        xCell: d.xCell,
        yCell: d.yCell,
        active: d.active,
      };

      const isHiddenToken = Boolean(tok.is_hidden);
      const isPlayerControlledAlly =
        tok.kind === 'pc' || Boolean(tok.owner_user_id) || Boolean(tok.controller_user_id);

      // Prepare lightweight LoS blockers only if dragging a non-hidden GM monster/NPC
      let lightBlockingCells: Uint8Array | null = null;
      let opaqueWalls: MinimalWall[] | null = null;

      for (const [targetSocketId, member] of roomMap.entries()) {
        if (targetSocketId === socket.id) continue;

        const recipientIsGm = member.role === 'gm' || member.role === 'co_gm';
        if (recipientIsGm) {
          io.to(targetSocketId).emit('token:drag-previewed', msg);
          continue;
        }

        // Anti-Cheat 1: Hidden tokens NEVER broadcast drag previews to players!
        if (isHiddenToken) continue;

        // Anti-Cheat 2: Party PCs/allies are visible to party; GM monsters require LoS from player's tokens!
        if (!isPlayerControlledAlly) {
          if (!lightBlockingCells || !opaqueWalls) {
            const cols = Math.max(1, Number(tok.grid_cols ?? 24));
            const rows = Math.max(1, Number(tok.grid_rows ?? 16));
            lightBlockingCells = new Uint8Array(cols * rows);
            const cellRows = db.sqlite
              .prepare(
                'SELECT cell_x, cell_y FROM map_cell_overrides WHERE map_id = ? AND blocks_light = 1'
              )
              .all(d.mapId) as Array<{ cell_x: number; cell_y: number }>;
            for (const c of cellRows) {
              if (c.cell_x >= 0 && c.cell_x < cols && c.cell_y >= 0 && c.cell_y < rows) {
                lightBlockingCells[c.cell_y * cols + c.cell_x] = 1;
              }
            }
            const wallRows = db.sqlite
              .prepare('SELECT * FROM map_walls WHERE map_id = ?')
              .all(d.mapId) as Array<Record<string, unknown>>;
            opaqueWalls = wallRows
              .map((w) => ({
                wallKind: (w.wall_kind ? String(w.wall_kind) : 'wall') as MinimalWall['wallKind'],
                x1: Number(w.x1),
                y1: Number(w.y1),
                x2: Number(w.x2),
                y2: Number(w.y2),
                blocksLight: Boolean(w.blocks_light),
                blocksMovement: Boolean(w.blocks_movement),
                isDoor: Boolean(w.is_door),
                isOpen: Boolean(w.is_open),
              }))
              .filter(
                (w) =>
                  w.blocksLight &&
                  !((w.isDoor || w.wallKind === 'door' || w.wallKind === 'window') && w.isOpen)
              );
          }

          const cols = Math.max(1, Number(tok.grid_cols ?? 24));
          const rows = Math.max(1, Number(tok.grid_rows ?? 16));
          const obsRows = db.sqlite
            .prepare(
              `SELECT t.x_cell, t.y_cell
               FROM map_tokens t
               JOIN creatures c ON c.id = t.creature_id
               WHERE t.map_id = ? AND (c.owner_user_id = ? OR c.controller_user_id = ?)`
            )
            .all(d.mapId, member.userId, member.userId) as Array<{
            x_cell: number;
            y_cell: number;
          }>;

          const canSeeDrag = obsRows.some((obs) =>
            hasUnobstructedLineOfSight(
              obs.x_cell + 0.5,
              obs.y_cell + 0.5,
              d.xCell + 0.5,
              d.yCell + 0.5,
              cols,
              rows,
              lightBlockingCells!,
              opaqueWalls!
            )
          );
          if (!canSeeDrag) continue;
        }

        io.to(targetSocketId).emit('token:drag-previewed', msg);
      }
    });

    socket.on('disconnect', () => {
      connectedDevices.delete(socket.id);
      for (const [advId, roomMap] of adventureRoomSockets.entries()) {
        if (roomMap.delete(socket.id)) {
          if (roomMap.size === 0) adventureRoomSockets.delete(advId);
          broadcastAdventurePresence(advId);
        }
      }
      if (deviceType !== 'console') {
        pushLog('info', 'ws', `Desconectado: ${device.label}`);
      }
      io.emit('service:status', buildServiceStatus());
    });
  });

  await app.listen({ port, host: '0.0.0.0' });
  pushLog('info', 'server', `Serviço RPG Desk escutando na rede Wi-Fi em ${primaryLanUrl}`);

  if (hostToken && typeof process.send === 'function') {
    process.send({ type: 'server-ready', payload: buildServiceStatus() });
  }

  let shuttingDown = false;
  async function shutdown() {
    if (shuttingDown) return;
    shuttingDown = true;
    pushLog('info', 'server', 'Encerrando servidor RPG Desk com segurança...');
    io.close();
    await app.close();
    db.close();
  }

  process.on('SIGINT', () => {
    void shutdown().then(() => process.exit(0));
  });
  process.on('SIGTERM', () => {
    void shutdown().then(() => process.exit(0));
  });
  if (typeof process.send === 'function') {
    process.on('disconnect', () => {
      void shutdown().then(() => process.exit(0));
    });
  }
  process.on('message', (msg: unknown) => {
    if (typeof msg === 'object' && msg !== null && (msg as { cmd?: string }).cmd === 'shutdown') {
      void shutdown().then(() => process.exit(0));
    }
    if (typeof msg === 'object' && msg !== null && (msg as { cmd?: string }).cmd === 'backup') {
      void createHotBackupZip(db).then((info) => {
        lastBackup = info;
        pushLog('info', 'backup', `Backup criado pelo Console: ${info.fileName}`);
        io.emit('service:status', buildServiceStatus());
        if (hostToken && typeof process.send === 'function') {
          process.send({ type: 'backup-complete', payload: info });
        }
      });
    }
  });

  return { app, io, db, shutdown, getStatus: buildServiceStatus };
}

const isMainModule =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMainModule) {
  startRpgDeskServer().catch((err) => {
    console.error('Falha ao iniciar o servidor RPG Desk:', err);
    process.exit(1);
  });
}
