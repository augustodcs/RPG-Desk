import crypto from 'node:crypto';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import type { IamAuditLog, IamRoleRequest, UserProfile } from '../../shared/etapa1-types.js';
import {
  createSession,
  extractRawToken,
  getAuthenticatedUser,
  hashPassword,
  hashSessionToken,
  mapProfileRow,
  recordIamAudit,
  requireAuth,
  requirePlatformAdmin,
  requireSuperAdmin,
  SESSION_COOKIE_NAME,
  verifyPassword,
  type DbProfileRow,
} from '../auth.js';
import type { RpgDeskDatabase } from '../db.js';

const registerSchema = z.object({
  username: z
    .string()
    .trim()
    .min(3, 'O nome de usuário deve ter pelo menos 3 caracteres.')
    .max(32)
    .regex(/^[a-zA-Z0-9_.-]+$/, 'Use apenas letras, números, ponto, hífen ou sublinhado.'),
  email: z.string().trim().email('Informe um e-mail válido (ex.: voce@mesa.local).'),
  displayName: z.string().trim().min(2, 'Informe o nome de exibição.').max(60),
  password: z.string().min(6, 'A senha deve ter no mínimo 6 caracteres.').max(128),
});

const loginSchema = z.object({
  identifier: z.string().trim().min(1, 'Informe seu usuário ou e-mail.'),
  password: z.string().min(1, 'Informe sua senha.'),
});

function setSessionCookie(reply: FastifyReply, rawToken: string, expiresAt: Date) {
  reply.setCookie(SESSION_COOKIE_NAME, rawToken, {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    expires: expiresAt,
  });
}

export function registerIamRoutes(
  app: FastifyInstance,
  db: RpgDeskDatabase,
  pushLog: (level: 'info' | 'warn' | 'error', source: 'server' | 'db', message: string) => void
) {
  function hasAnySuperAdmin(): boolean {
    const row = db.sqlite
      .prepare("SELECT COUNT(*) AS count FROM profiles WHERE platform_role = 'super_admin'")
      .get() as { count: number };
    return Number(row.count) > 0;
  }

  // 1. Check whether initial super_admin bootstrap is needed
  app.get('/api/auth/bootstrap-status', async (req) => {
    const user = getAuthenticatedUser(db, req);
    let pendingInvitesCount = 0;
    if (user) {
      const invRow = db.sqlite
        .prepare(
          `SELECT COUNT(*) AS count FROM campaign_invites
           WHERE invited_user_id = ? AND status = 'pending_invitee'`
        )
        .get(user.id) as { count: number };
      pendingInvitesCount = Number(invRow.count);
    }
    return {
      needsBootstrap: !hasAnySuperAdmin(),
      currentUser: user,
      pendingInvitesCount,
    };
  });

  // 2. Bootstrap Initial super_admin (ONLY when zero super_admin exists!)
  app.post('/api/auth/bootstrap', async (req, reply) => {
    if (hasAnySuperAdmin()) {
      return reply
        .code(409)
        .send({ error: 'A conta inicial super_admin já foi configurada nesta plataforma.' });
    }

    const parsed = registerSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? 'Dados inválidos.' });
    }

    const { username, email, displayName, password } = parsed.data;
    const id = crypto.randomUUID();
    const passwordHash = hashPassword(password);

    try {
      db.runTransaction(() => {
        db.sqlite
          .prepare(
            `INSERT INTO profiles (id, username, email, password_hash, display_name, platform_role, status)
             VALUES (?, ?, ?, ?, ?, 'super_admin', 'active')`
          )
          .run(id, username, email, passwordHash, displayName);

        recordIamAudit(db, id, 'bootstrap_super_admin', id, { username, email });
      });
    } catch {
      return reply.code(409).send({ error: 'Usuário ou e-mail já está em uso.' });
    }

    const { rawToken, expiresAt } = createSession(
      db,
      id,
      String(req.headers['user-agent'] ?? ''),
      req.ip
    );
    setSessionCookie(reply, rawToken, expiresAt);

    const created = db.sqlite.prepare('SELECT * FROM profiles WHERE id = ?').get(id) as DbProfileRow;
    pushLog('info', 'server', `Conta inicial super_admin criada: @${username}`);
    return { user: mapProfileRow(created), token: rawToken };
  });

  // 3. Open Local Registration -> ALWAYS creates `platform_role = 'user'`
  app.post('/api/auth/register', async (req, reply) => {
    if (!hasAnySuperAdmin()) {
      return reply.code(400).send({
        error: 'Configure primeiro a conta inicial super_admin do computador Host.',
      });
    }

    const parsed = registerSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? 'Dados inválidos.' });
    }

    const { username, email, displayName, password } = parsed.data;
    const id = crypto.randomUUID();
    const passwordHash = hashPassword(password);

    try {
      // INVARIANT: Hardcoded `'user'` and `'active'`, ignoring any client payload role!
      db.sqlite
        .prepare(
          `INSERT INTO profiles (id, username, email, password_hash, display_name, platform_role, status)
           VALUES (?, ?, ?, ?, ?, 'user', 'active')`
        )
        .run(id, username, email, passwordHash, displayName);
    } catch {
      return reply.code(409).send({ error: 'Nome de usuário ou e-mail já cadastrado.' });
    }

    const { rawToken, expiresAt } = createSession(
      db,
      id,
      String(req.headers['user-agent'] ?? ''),
      req.ip
    );
    setSessionCookie(reply, rawToken, expiresAt);

    const created = db.sqlite.prepare('SELECT * FROM profiles WHERE id = ?').get(id) as DbProfileRow;
    pushLog('info', 'server', `Novo usuário registrado na mesa: @${username} (user)`);
    return { user: mapProfileRow(created), token: rawToken };
  });

  // 4. Local Login (Email or Username)
  app.post('/api/auth/login', async (req, reply) => {
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? 'Dados inválidos.' });
    }

    const { identifier, password } = parsed.data;
    const row = db.sqlite
      .prepare('SELECT * FROM profiles WHERE username = ? OR email = ?')
      .get(identifier, identifier) as DbProfileRow | undefined;

    if (!row || !verifyPassword(password, row.password_hash)) {
      return reply.code(401).send({ error: 'Credenciais inválidas.' });
    }

    if (row.status === 'suspended') {
      return reply
        .code(403)
        .send({ error: 'Sua conta está suspensa. Procure um administrador da plataforma.' });
    }

    const { rawToken, expiresAt } = createSession(
      db,
      row.id,
      String(req.headers['user-agent'] ?? ''),
      req.ip
    );
    setSessionCookie(reply, rawToken, expiresAt);
    pushLog('info', 'server', `Login realizado: @${row.username}`);
    return { user: mapProfileRow(row), token: rawToken };
  });

  // 5. Logout
  app.post('/api/auth/logout', async (req, reply) => {
    const rawToken = extractRawToken(req);
    if (rawToken) {
      db.sqlite
        .prepare('DELETE FROM auth_sessions WHERE token_hash = ?')
        .run(hashSessionToken(rawToken));
    }
    reply.clearCookie(SESSION_COOKIE_NAME, { path: '/' });
    return { ok: true };
  });

  // 6. Current User Profile & Self-Update
  app.get('/api/auth/me', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;
    return { user };
  });

  app.patch('/api/auth/profile', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const schema = z.object({
      displayName: z.string().trim().min(2).max(60).optional(),
      avatarUrl: z.string().trim().max(500).nullable().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Dados de perfil inválidos.' });
    }

    const nextName = parsed.data.displayName ?? user.displayName;
    const nextAvatar =
      parsed.data.avatarUrl === undefined ? user.avatarUrl : parsed.data.avatarUrl;

    db.sqlite
      .prepare(
        `UPDATE profiles
         SET display_name = ?, avatar_url = ?, updated_at = datetime('now')
         WHERE id = ?`
      )
      .run(nextName, nextAvatar, user.id);

    const updated = db.sqlite
      .prepare('SELECT * FROM profiles WHERE id = ?')
      .get(user.id) as DbProfileRow;
    return { user: mapProfileRow(updated) };
  });

  app.post('/api/auth/change-password', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const schema = z.object({
      currentPassword: z.string().min(1),
      newPassword: z.string().min(6).max(128),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'A nova senha deve ter no mínimo 6 caracteres.' });
    }

    const row = db.sqlite.prepare('SELECT * FROM profiles WHERE id = ?').get(user.id) as DbProfileRow;
    if (!verifyPassword(parsed.data.currentPassword, row.password_hash)) {
      return reply.code(400).send({ error: 'A senha atual informada está incorreta.' });
    }

    db.sqlite
      .prepare(
        `UPDATE profiles
         SET password_hash = ?, must_change_password = 0, updated_at = datetime('now')
         WHERE id = ?`
      )
      .run(hashPassword(parsed.data.newPassword), user.id);

    return { ok: true };
  });

  // 7. User Directory for LAN Campaign Invites
  app.get('/api/users/directory', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const q = String((req.query as { q?: string })?.q ?? '').trim();
    const rows = q
      ? (db.sqlite
          .prepare(
            `SELECT id, username, display_name, avatar_url
             FROM profiles
             WHERE status = 'active' AND (username LIKE ? OR display_name LIKE ?)
             ORDER BY display_name ASC LIMIT 30`
          )
          .all(`%${q}%`, `%${q}%`) as Array<{
          id: string;
          username: string;
          display_name: string;
          avatar_url: string | null;
        }>)
      : (db.sqlite
          .prepare(
            `SELECT id, username, display_name, avatar_url
             FROM profiles
             WHERE status = 'active'
             ORDER BY display_name ASC LIMIT 50`
          )
          .all() as Array<{
          id: string;
          username: string;
          display_name: string;
          avatar_url: string | null;
        }>);

    return rows.map((r) => ({
      id: r.id,
      username: r.username,
      displayName: r.display_name,
      avatarUrl: r.avatar_url,
    }));
  });

  // 8. Role Requests (Common user requests promotion to `admin`)
  app.get('/api/iam/my-role-requests', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const rows = db.sqlite
      .prepare(
        `SELECT r.*, u.username AS req_user, u.display_name AS req_name, rev.username AS rev_user
         FROM iam_role_requests r
         JOIN profiles u ON u.id = r.requester_id
         LEFT JOIN profiles rev ON rev.id = r.reviewed_by
         WHERE r.requester_id = ?
         ORDER BY r.created_at DESC`
      )
      .all(user.id) as Array<Record<string, unknown>>;

    return rows.map(
      (r): IamRoleRequest => ({
        id: String(r.id),
        requesterId: String(r.requester_id),
        requesterUsername: String(r.req_user),
        requesterDisplayName: String(r.req_name),
        requestedRole: 'admin',
        justification: String(r.justification),
        status: r.status as IamRoleRequest['status'],
        reviewedBy: r.reviewed_by ? String(r.reviewed_by) : null,
        reviewerUsername: r.rev_user ? String(r.rev_user) : null,
        reviewNotes: r.review_notes ? String(r.review_notes) : null,
        createdAt: String(r.created_at),
        reviewedAt: r.reviewed_at ? String(r.reviewed_at) : null,
      })
    );
  });

  app.post('/api/iam/role-requests', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    if (user.platformRole !== 'user') {
      return reply.code(400).send({ error: 'Você já possui privilégios administrativos.' });
    }

    const existingPending = db.sqlite
      .prepare(
        "SELECT id FROM iam_role_requests WHERE requester_id = ? AND status = 'pending'"
      )
      .get(user.id);
    if (existingPending) {
      return reply
        .code(409)
        .send({ error: 'Você já possui uma solicitação pendente de análise.' });
    }

    const schema = z.object({
      justification: z
        .string()
        .trim()
        .min(5, 'Descreva brevemente o motivo da solicitação.')
        .max(500),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? 'Dados inválidos.' });
    }

    const id = crypto.randomUUID();
    db.sqlite
      .prepare(
        `INSERT INTO iam_role_requests (id, requester_id, requested_role, justification, status)
         VALUES (?, ?, 'admin', ?, 'pending')`
      )
      .run(id, user.id, parsed.data.justification);

    pushLog('info', 'server', `@${user.username} solicitou acesso administrativo (IAM).`);
    return { id, status: 'pending' };
  });

  // ==========================================================================
  // IAM Admin Panel Endpoints (`admin` and `super_admin`)
  // ==========================================================================

  app.get('/api/iam/users', async (req, reply) => {
    const admin = requirePlatformAdmin(db, req, reply);
    if (!admin) return;

    const q = String((req.query as { q?: string })?.q ?? '').trim();
    const rows = q
      ? (db.sqlite
          .prepare(
            `SELECT * FROM profiles
             WHERE username LIKE ? OR email LIKE ? OR display_name LIKE ?
             ORDER BY CASE platform_role WHEN 'super_admin' THEN 1 WHEN 'admin' THEN 2 ELSE 3 END, created_at ASC`
          )
          .all(`%${q}%`, `%${q}%`, `%${q}%`) as DbProfileRow[])
      : (db.sqlite
          .prepare(
            `SELECT * FROM profiles
             ORDER BY CASE platform_role WHEN 'super_admin' THEN 1 WHEN 'admin' THEN 2 ELSE 3 END, created_at ASC`
          )
          .all() as DbProfileRow[]);

    return rows.map(mapProfileRow);
  });

  app.post('/api/iam/users/:id/status', async (req, reply) => {
    const admin = requirePlatformAdmin(db, req, reply);
    if (!admin) return;

    const targetId = String((req.params as { id: string }).id);
    if (targetId === admin.id) {
      return reply.code(400).send({ error: 'Você não pode suspender a própria conta.' });
    }

    const schema = z.object({ status: z.enum(['active', 'suspended']) });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Status inválido.' });

    const target = db.sqlite
      .prepare('SELECT * FROM profiles WHERE id = ?')
      .get(targetId) as DbProfileRow | undefined;
    if (!target) return reply.code(404).send({ error: 'Usuário não encontrado.' });

    // Only super_admin can suspend/reactivate an admin; nobody suspends the last super_admin
    if (target.platform_role !== 'user' && admin.platformRole !== 'super_admin') {
      return reply
        .code(403)
        .send({ error: 'Apenas um super_admin pode alterar o status de outro administrador.' });
    }
    if (target.platform_role === 'super_admin') {
      return reply.code(403).send({ error: 'Contas super_admin não podem ser suspensas.' });
    }

    db.runTransaction(() => {
      db.sqlite
        .prepare("UPDATE profiles SET status = ?, updated_at = datetime('now') WHERE id = ?")
        .run(parsed.data.status, targetId);

      if (parsed.data.status === 'suspended') {
        db.sqlite.prepare('DELETE FROM auth_sessions WHERE user_id = ?').run(targetId);
      }

      recordIamAudit(
        db,
        admin.id,
        parsed.data.status === 'suspended' ? 'suspend_user' : 'reactivate_user',
        targetId,
        { targetUsername: target.username }
      );
    });

    const updated = db.sqlite
      .prepare('SELECT * FROM profiles WHERE id = ?')
      .get(targetId) as DbProfileRow;
    return { user: mapProfileRow(updated) };
  });

  app.post('/api/iam/users/:id/reset-password', async (req, reply) => {
    const admin = requirePlatformAdmin(db, req, reply);
    if (!admin) return;

    const targetId = String((req.params as { id: string }).id);
    const schema = z.object({ temporaryPassword: z.string().min(6).max(128) });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return reply
        .code(400)
        .send({ error: 'A senha temporária deve ter no mínimo 6 caracteres.' });
    }

    const target = db.sqlite
      .prepare('SELECT * FROM profiles WHERE id = ?')
      .get(targetId) as DbProfileRow | undefined;
    if (!target) return reply.code(404).send({ error: 'Usuário não encontrado.' });

    if (target.platform_role !== 'user' && admin.platformRole !== 'super_admin') {
      return reply
        .code(403)
        .send({ error: 'Apenas um super_admin pode redefinir senha de administradores.' });
    }

    db.runTransaction(() => {
      db.sqlite
        .prepare(
          `UPDATE profiles
           SET password_hash = ?, must_change_password = 1, updated_at = datetime('now')
           WHERE id = ?`
        )
        .run(hashPassword(parsed.data.temporaryPassword), targetId);

      recordIamAudit(db, admin.id, 'reset_password', targetId, {
        targetUsername: target.username,
      });
    });

    return { ok: true };
  });

  // Exclusive super_admin: Promote / Demote `admin`
  app.post('/api/iam/users/:id/role', async (req, reply) => {
    const superAdmin = requireSuperAdmin(db, req, reply);
    if (!superAdmin) return;

    const targetId = String((req.params as { id: string }).id);
    const schema = z.object({ role: z.enum(['user', 'admin']) });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Papel inválido.' });

    const target = db.sqlite
      .prepare('SELECT * FROM profiles WHERE id = ?')
      .get(targetId) as DbProfileRow | undefined;
    if (!target) return reply.code(404).send({ error: 'Usuário não encontrado.' });
    if (target.platform_role === 'super_admin') {
      return reply.code(400).send({ error: 'Não é permitido rebaixar o super_admin.' });
    }

    db.runTransaction(() => {
      db.sqlite
        .prepare("UPDATE profiles SET platform_role = ?, updated_at = datetime('now') WHERE id = ?")
        .run(parsed.data.role, targetId);

      recordIamAudit(db, superAdmin.id, 'change_platform_role', targetId, {
        oldRole: target.platform_role,
        newRole: parsed.data.role,
        targetUsername: target.username,
      });
    });

    const updated = db.sqlite
      .prepare('SELECT * FROM profiles WHERE id = ?')
      .get(targetId) as DbProfileRow;
    return { user: mapProfileRow(updated) };
  });

  // Exclusive super_admin: List & Review Role Requests
  app.get('/api/iam/role-requests', async (req, reply) => {
    const superAdmin = requireSuperAdmin(db, req, reply);
    if (!superAdmin) return;

    const rows = db.sqlite
      .prepare(
        `SELECT r.*, u.username AS req_user, u.display_name AS req_name, rev.username AS rev_user
         FROM iam_role_requests r
         JOIN profiles u ON u.id = r.requester_id
         LEFT JOIN profiles rev ON rev.id = r.reviewed_by
         ORDER BY CASE r.status WHEN 'pending' THEN 0 ELSE 1 END, r.created_at DESC`
      )
      .all() as Array<Record<string, unknown>>;

    return rows.map(
      (r): IamRoleRequest => ({
        id: String(r.id),
        requesterId: String(r.requester_id),
        requesterUsername: String(r.req_user),
        requesterDisplayName: String(r.req_name),
        requestedRole: 'admin',
        justification: String(r.justification),
        status: r.status as IamRoleRequest['status'],
        reviewedBy: r.reviewed_by ? String(r.reviewed_by) : null,
        reviewerUsername: r.rev_user ? String(r.rev_user) : null,
        reviewNotes: r.review_notes ? String(r.review_notes) : null,
        createdAt: String(r.created_at),
        reviewedAt: r.reviewed_at ? String(r.reviewed_at) : null,
      })
    );
  });

  app.post('/api/iam/role-requests/:id/review', async (req, reply) => {
    const superAdmin = requireSuperAdmin(db, req, reply);
    if (!superAdmin) return;

    const requestId = String((req.params as { id: string }).id);
    const schema = z.object({
      decision: z.enum(['approved', 'rejected']),
      reviewNotes: z.string().trim().max(300).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Decisão inválida.' });

    const reqRow = db.sqlite
      .prepare('SELECT * FROM iam_role_requests WHERE id = ?')
      .get(requestId) as
      | { id: string; requester_id: string; status: string }
      | undefined;

    if (!reqRow) return reply.code(404).send({ error: 'Solicitação não encontrada.' });
    if (reqRow.status !== 'pending') {
      return reply.code(409).send({ error: 'Esta solicitação já foi revisada.' });
    }

    db.runTransaction(() => {
      db.sqlite
        .prepare(
          `UPDATE iam_role_requests
           SET status = ?, reviewed_by = ?, review_notes = ?, reviewed_at = datetime('now')
           WHERE id = ?`
        )
        .run(
          parsed.data.decision,
          superAdmin.id,
          parsed.data.reviewNotes ?? null,
          requestId
        );

      if (parsed.data.decision === 'approved') {
        db.sqlite
          .prepare(
            "UPDATE profiles SET platform_role = 'admin', updated_at = datetime('now') WHERE id = ? AND platform_role = 'user'"
          )
          .run(reqRow.requester_id);
      }

      recordIamAudit(
        db,
        superAdmin.id,
        parsed.data.decision === 'approved' ? 'approve_admin_request' : 'reject_admin_request',
        reqRow.requester_id,
        { requestId, reviewNotes: parsed.data.reviewNotes ?? '' }
      );
    });

    return { ok: true, status: parsed.data.decision };
  });

  app.get('/api/iam/audit-logs', async (req, reply) => {
    const admin = requirePlatformAdmin(db, req, reply);
    if (!admin) return;

    const rows = db.sqlite
      .prepare(
        `SELECT l.*, a.username AS actor_user, t.username AS target_user
         FROM iam_audit_logs l
         LEFT JOIN profiles a ON a.id = l.actor_id
         LEFT JOIN profiles t ON t.id = l.target_user_id
         ORDER BY l.created_at DESC, l.rowid DESC
         LIMIT 100`
      )
      .all() as Array<Record<string, unknown>>;

    return rows.map(
      (r): IamAuditLog => ({
        id: String(r.id),
        actorId: r.actor_id ? String(r.actor_id) : null,
        actorUsername: r.actor_user ? String(r.actor_user) : null,
        action: String(r.action),
        targetUserId: r.target_user_id ? String(r.target_user_id) : null,
        targetUsername: r.target_user ? String(r.target_user) : null,
        metadata: JSON.parse(String(r.metadata ?? '{}')) as Record<string, unknown>,
        createdAt: String(r.created_at),
      })
    );
  });
}
