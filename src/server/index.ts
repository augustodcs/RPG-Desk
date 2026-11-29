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
import type {
  BackupInfo,
  ConnectedDevice,
  HybridRollEvent,
  LogEntry,
  ServiceStatus,
} from '../shared/types.js';
import { getCampaignMemberRole, hashSessionToken, SESSION_COOKIE_NAME } from './auth.js';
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
    });

    app.setNotFoundHandler(async (req, reply) => {
      if (req.url.startsWith('/api/')) {
        return reply.code(404).send({ error: 'Rota de API não encontrada.' });
      }
      return reply.sendFile('index.html');
    });
  }

  // --- Socket.IO Real-Time Hub (Presence + Adventure Rooms) ---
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
      if (getCampaignMemberRole(db, adv.campaign_id, authUser.id)) {
        void socket.join(`adventure:${payload.adventureId}`);
      }
    });

    socket.on('adventure:leave', (payload: { adventureId?: string }) => {
      if (payload?.adventureId) {
        void socket.leave(`adventure:${payload.adventureId}`);
      }
    });

    socket.on('disconnect', () => {
      connectedDevices.delete(socket.id);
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
