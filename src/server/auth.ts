import crypto from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { UserProfile } from '../shared/etapa1-types.js';
import type { CampaignRole, PlatformRole, VisibilityScope } from '../shared/types.js';
import type { RpgDeskDatabase } from './db.js';

export const SESSION_COOKIE_NAME = 'rpgdesk_session';
const SESSION_TTL_DAYS = 30;

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt:${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, hexKey] = parts;
  if (!salt || !hexKey) return false;
  const derived = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(hexKey, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

export function hashSessionToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

export interface DbProfileRow {
  [key: string]: unknown;
  id: string;
  username: string;
  email: string;
  password_hash: string;
  display_name: string;
  avatar_url: string | null;
  platform_role: PlatformRole;
  status: 'active' | 'suspended' | 'pending';
  must_change_password: number;
  created_at: string;
  updated_at: string;
}

export function mapProfileRow(row: DbProfileRow): UserProfile {
  return {
    id: row.id,
    username: row.username,
    email: row.email,
    displayName: row.display_name,
    avatarUrl: row.avatar_url,
    platformRole: row.platform_role,
    status: row.status,
    mustChangePassword: Boolean(row.must_change_password),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function createSession(
  db: RpgDeskDatabase,
  userId: string,
  userAgent?: string,
  ipAddress?: string
): { rawToken: string; expiresAt: Date } {
  const rawToken = crypto.randomBytes(32).toString('hex');
  const tokenHash = hashSessionToken(rawToken);
  const expiresAt = new Date(Date.now() + SESSION_TTL_DAYS * 24 * 60 * 60 * 1000);

  db.sqlite
    .prepare(
      `INSERT INTO auth_sessions (token_hash, user_id, user_agent, ip_address, expires_at)
       VALUES (?, ?, ?, ?, ?)`
    )
    .run(tokenHash, userId, userAgent ?? null, ipAddress ?? null, expiresAt.toISOString());

  return { rawToken, expiresAt };
}

export function extractRawToken(req: FastifyRequest): string | null {
  const cookieVal = req.cookies?.[SESSION_COOKIE_NAME];
  if (cookieVal) return cookieVal;

  const authHeader = req.headers.authorization;
  if (authHeader?.startsWith('Bearer ')) {
    return authHeader.slice(7).trim();
  }
  return null;
}

export function getAuthenticatedUser(
  db: RpgDeskDatabase,
  req: FastifyRequest
): UserProfile | null {
  const rawToken = extractRawToken(req);
  if (!rawToken) return null;

  const tokenHash = hashSessionToken(rawToken);
  const row = db.sqlite
    .prepare(
      `SELECT p.*
       FROM auth_sessions s
       JOIN profiles p ON p.id = s.user_id
       WHERE s.token_hash = ? AND s.expires_at > ?`
    )
    .get(tokenHash, new Date().toISOString()) as DbProfileRow | undefined;

  if (!row) return null;
  if (row.status !== 'active') return null; // Immediately block suspended accounts!
  return mapProfileRow(row);
}

export function requireAuth(
  db: RpgDeskDatabase,
  req: FastifyRequest,
  reply: FastifyReply
): UserProfile | null {
  const user = getAuthenticatedUser(db, req);
  if (!user) {
    reply.code(401).send({ error: 'Sessão inválida ou expirada. Faça login novamente.' });
    return null;
  }
  return user;
}

export function requirePlatformAdmin(
  db: RpgDeskDatabase,
  req: FastifyRequest,
  reply: FastifyReply
): UserProfile | null {
  const user = requireAuth(db, req, reply);
  if (!user) return null;
  if (user.platformRole !== 'admin' && user.platformRole !== 'super_admin') {
    reply.code(403).send({ error: 'Acesso restrito a administradores da plataforma (Painel IAM).' });
    return null;
  }
  return user;
}

export function requireSuperAdmin(
  db: RpgDeskDatabase,
  req: FastifyRequest,
  reply: FastifyReply
): UserProfile | null {
  const user = requireAuth(db, req, reply);
  if (!user) return null;
  if (user.platformRole !== 'super_admin') {
    reply.code(403).send({ error: 'Ação exclusiva de super_admin.' });
    return null;
  }
  return user;
}

// ============================================================================
// Domain Authorization Guards (Strict Anti-Cheating per 02-modelo-dados.md)
// ============================================================================

export function getCampaignMemberRole(
  db: RpgDeskDatabase,
  campaignId: string,
  userId: string
): CampaignRole | null {
  const row = db.sqlite
    .prepare(
      `SELECT role FROM campaign_members
       WHERE campaign_id = ? AND user_id = ? AND status = 'active'`
    )
    .get(campaignId, userId) as { role: CampaignRole } | undefined;
  return row?.role ?? null;
}

/**
 * INVARIANT: NEVER checks `campaigns.owner_id`.
 * An owner playing as `player` has ZERO access to `gm_only` secrets!
 */
export function isCampaignGm(
  db: RpgDeskDatabase,
  campaignId: string,
  userId: string
): boolean {
  const role = getCampaignMemberRole(db, campaignId, userId);
  return role === 'gm' || role === 'co_gm';
}

export function isCampaignMember(
  db: RpgDeskDatabase,
  campaignId: string,
  userId: string
): boolean {
  return getCampaignMemberRole(db, campaignId, userId) !== null;
}

export function canViewEntity(
  db: RpgDeskDatabase,
  campaignId: string,
  entityType: 'creature' | 'item' | 'map_pin' | 'interaction' | 'mural_post' | 'session_log',
  entityId: string,
  scope: VisibilityScope,
  userId: string
): boolean {
  if (isCampaignGm(db, campaignId, userId)) return true;
  if (!isCampaignMember(db, campaignId, userId)) return false;
  if (scope === 'public') return true;
  if (scope === 'gm_only') return false;

  // scope === 'restricted'
  const grant = db.sqlite
    .prepare(
      `SELECT 1 FROM entity_visibility_grants
       WHERE entity_type = ? AND entity_id = ? AND user_id = ?`
    )
    .get(entityType, entityId, userId);
  return Boolean(grant);
}

export function recordIamAudit(
  db: RpgDeskDatabase,
  actorId: string,
  action: string,
  targetUserId: string | null,
  metadata: Record<string, unknown> = {}
) {
  db.sqlite
    .prepare(
      `INSERT INTO iam_audit_logs (id, actor_id, action, target_user_id, metadata)
       VALUES (?, ?, ?, ?, ?)`
    )
    .run(crypto.randomUUID(), actorId, action, targetUserId, JSON.stringify(metadata));
}
