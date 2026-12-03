import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { Server as SocketIOServer } from 'socket.io';
import { z } from 'zod';
import type {
  AdventureSummary,
  CampaignDetail,
  CampaignInvite,
  CampaignMemberDetail,
  CampaignMembershipAuditEntry,
  CampaignRoleChangeRequest,
  CampaignSummary,
} from '../../shared/etapa1-types.js';
import type { CampaignRole } from '../../shared/types.js';
import { getCampaignMemberRole, isCampaignGm, requireAuth } from '../auth.js';
import type { RpgDeskDatabase } from '../db.js';

function addAuditEntry(
  db: RpgDeskDatabase,
  params: {
    campaignId: string;
    actorId: string;
    targetUserId: string;
    eventType: CampaignMembershipAuditEntry['eventType'];
    oldRole?: string | null;
    newRole?: string | null;
    notes?: string | null;
  }
) {
  db.sqlite
    .prepare(
      `INSERT INTO campaign_membership_audit (
        id, campaign_id, actor_id, target_user_id, event_type, old_role, new_role, notes
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      crypto.randomUUID(),
      params.campaignId,
      params.actorId,
      params.targetUserId,
      params.eventType,
      params.oldRole ?? null,
      params.newRole ?? null,
      params.notes ?? null
    );
}

export function registerCampaignRoutes(
  app: FastifyInstance,
  db: RpgDeskDatabase,
  io: SocketIOServer
) {
  function getActiveGmsCount(campaignId: string): number {
    const row = db.sqlite
      .prepare(
        `SELECT COUNT(*) AS count FROM campaign_members
         WHERE campaign_id = ? AND role IN ('gm', 'co_gm') AND status = 'active'`
      )
      .get(campaignId) as { count: number };
    return Number(row.count);
  }

  function buildCampaignSummary(campaignId: string, viewerId: string): CampaignSummary | null {
    const row = db.sqlite
      .prepare(
        `SELECT c.*, p.display_name AS owner_name
         FROM campaigns c
         JOIN profiles p ON p.id = c.owner_id
         WHERE c.id = ?`
      )
      .get(campaignId) as Record<string, unknown> | undefined;
    if (!row) return null;

    const myRole = getCampaignMemberRole(db, campaignId, viewerId);
    const gmRows = db.sqlite
      .prepare(
        `SELECT p.display_name
         FROM campaign_members m
         JOIN profiles p ON p.id = m.user_id
         WHERE m.campaign_id = ? AND m.role IN ('gm', 'co_gm') AND m.status = 'active'
         ORDER BY m.joined_at ASC`
      )
      .all(campaignId) as Array<{ display_name: string }>;

    const membersCountRow = db.sqlite
      .prepare(
        "SELECT COUNT(*) AS count FROM campaign_members WHERE campaign_id = ? AND status = 'active'"
      )
      .get(campaignId) as { count: number };

    const advCountRow = db.sqlite
      .prepare('SELECT COUNT(*) AS count FROM adventures WHERE campaign_id = ?')
      .get(campaignId) as { count: number };

    const pendingInvRow = db.sqlite
      .prepare(
        "SELECT COUNT(*) AS count FROM campaign_invites WHERE campaign_id = ? AND status IN ('pending_gm_approval', 'pending_invitee')"
      )
      .get(campaignId) as { count: number };

    const pendingRoleRow = db.sqlite
      .prepare(
        "SELECT COUNT(*) AS count FROM campaign_role_requests WHERE campaign_id = ? AND status = 'pending'"
      )
      .get(campaignId) as { count: number };

    return {
      id: String(row.id),
      name: String(row.name),
      description: String(row.description ?? ''),
      systemName: String(row.system_name ?? 'Old Dragon'),
      loreNotes: String(row.lore_notes ?? ''),
      coverImageUrl: row.cover_image_url ? String(row.cover_image_url) : null,
      ownerId: String(row.owner_id),
      ownerDisplayName: String(row.owner_name),
      myRole,
      activeGmNames: gmRows.map((g) => g.display_name),
      membersCount: Number(membersCountRow.count),
      adventuresCount: Number(advCountRow.count),
      pendingConsentsCount: Number(pendingInvRow.count) + Number(pendingRoleRow.count),
      createdAt: String(row.created_at),
    };
  }

  // 1. List user's campaigns + pending personal invites
  app.get('/api/campaigns', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const campIds = db.sqlite
      .prepare(
        `SELECT DISTINCT c.id, c.created_at
         FROM campaigns c
         LEFT JOIN campaign_members m ON m.campaign_id = c.id AND m.status = 'active'
         WHERE c.owner_id = ? OR m.user_id = ?
         ORDER BY c.created_at DESC`
      )
      .all(user.id, user.id) as Array<{ id: string }>;

    const campaigns = campIds
      .map((c) => buildCampaignSummary(c.id, user.id))
      .filter((c): c is CampaignSummary => Boolean(c));

    const myInvitesRows = db.sqlite
      .prepare(
        `SELECT i.*, c.name AS campaign_name, creator.display_name AS creator_name,
                u.username AS inv_username, u.display_name AS inv_name,
                gm.display_name AS gm_name
         FROM campaign_invites i
         JOIN campaigns c ON c.id = i.campaign_id
         JOIN profiles creator ON creator.id = i.created_by
         LEFT JOIN profiles u ON u.id = i.invited_user_id
         LEFT JOIN profiles gm ON gm.id = i.approved_by_gm_id
         WHERE i.invited_user_id = ? AND i.status = 'pending_invitee'
         ORDER BY i.created_at DESC`
      )
      .all(user.id) as Array<Record<string, unknown>>;

    const myPendingInvites: CampaignInvite[] = myInvitesRows.map((r) => ({
      id: String(r.id),
      campaignId: String(r.campaign_id),
      campaignName: String(r.campaign_name),
      token: String(r.token),
      invitedUserId: r.invited_user_id ? String(r.invited_user_id) : null,
      invitedUsername: r.inv_username ? String(r.inv_username) : null,
      invitedDisplayName: r.inv_name ? String(r.inv_name) : null,
      proposedRole: r.proposed_role as CampaignRole,
      createdBy: String(r.created_by),
      createdByDisplayName: String(r.creator_name),
      approvedByGmId: r.approved_by_gm_id ? String(r.approved_by_gm_id) : null,
      approvedByGmDisplayName: r.gm_name ? String(r.gm_name) : null,
      status: r.status as CampaignInvite['status'],
      expiresAt: r.expires_at ? String(r.expires_at) : null,
      createdAt: String(r.created_at),
    }));

    return { campaigns, myPendingInvites };
  });

  // 2. Create Campaign (Creator chooses whether to play as `gm` or `player`!)
  app.post('/api/campaigns', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const schema = z.object({
      name: z.string().trim().min(2, 'Informe o nome da campanha.').max(90),
      description: z.string().trim().max(1000).default(''),
      systemName: z.string().trim().min(1).max(60).default('Old Dragon'),
      loreNotes: z.string().trim().max(4000).default(''),
      creatorRole: z.enum(['gm', 'player']).default('gm'),
      nominatedGmUserId: z.string().uuid().optional().nullable(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? 'Dados inválidos.' });
    }

    const { name, description, systemName, loreNotes, creatorRole, nominatedGmUserId } = parsed.data;
    const campaignId = crypto.randomUUID();

    db.runTransaction(() => {
      db.sqlite
        .prepare(
          `INSERT INTO campaigns (id, name, description, system_name, lore_notes, owner_id)
           VALUES (?, ?, ?, ?, ?, ?)`
        )
        .run(campaignId, name, description, systemName, loreNotes, user.id);

      db.sqlite
        .prepare(
          `INSERT INTO campaign_members (id, campaign_id, user_id, role, status)
           VALUES (?, ?, ?, ?, 'active')`
        )
        .run(crypto.randomUUID(), campaignId, user.id, creatorRole);

      addAuditEntry(db, {
        campaignId,
        actorId: user.id,
        targetUserId: user.id,
        eventType: 'created',
        newRole: creatorRole,
        notes:
          creatorRole === 'player'
            ? 'Criou a campanha atuando como Jogador (sem acesso a segredos GM).'
            : 'Criou a campanha assumindo o papel de Mestre (GM).',
      });

      if (creatorRole === 'player' && nominatedGmUserId && nominatedGmUserId !== user.id) {
        const targetExists = db.sqlite
          .prepare("SELECT id FROM profiles WHERE id = ? AND status = 'active'")
          .get(nominatedGmUserId);
        if (targetExists) {
          const token = crypto.randomBytes(12).toString('hex');
          db.sqlite
            .prepare(
              `INSERT INTO campaign_invites (
                id, campaign_id, token, invited_user_id, proposed_role, created_by, status
              ) VALUES (?, ?, ?, ?, 'gm', ?, 'pending_invitee')`
            )
            .run(crypto.randomUUID(), campaignId, token, nominatedGmUserId, user.id);

          addAuditEntry(db, {
            campaignId,
            actorId: user.id,
            targetUserId: nominatedGmUserId,
            eventType: 'invited',
            newRole: 'gm',
            notes: 'Indicado como Mestre inicial pelo Dono da campanha.',
          });
        }
      }
    });

    io.emit('campaigns:changed', { campaignId });
    return buildCampaignSummary(campaignId, user.id);
  });

  // 3. Get Campaign Full Detail & Governance State
  app.get('/api/campaigns/:id', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const campaignId = String((req.params as { id: string }).id);
    const campRow = db.sqlite
      .prepare('SELECT owner_id FROM campaigns WHERE id = ?')
      .get(campaignId) as { owner_id: string } | undefined;
    if (!campRow) return reply.code(404).send({ error: 'Campanha não encontrada.' });

    const myRole = getCampaignMemberRole(db, campaignId, user.id);
    if (!myRole && campRow.owner_id !== user.id) {
      return reply.code(403).send({ error: 'Você não faz parte desta campanha.' });
    }

    const summary = buildCampaignSummary(campaignId, user.id)!;

    const memberRows = db.sqlite
      .prepare(
        `SELECT m.*, p.username, p.display_name, p.avatar_url
         FROM campaign_members m
         JOIN profiles p ON p.id = m.user_id
         WHERE m.campaign_id = ? AND m.status = 'active'
         ORDER BY CASE m.role WHEN 'gm' THEN 1 WHEN 'co_gm' THEN 2 ELSE 3 END, m.joined_at ASC`
      )
      .all(campaignId) as Array<Record<string, unknown>>;

    const members: CampaignMemberDetail[] = memberRows.map((m) => ({
      id: String(m.id),
      campaignId,
      userId: String(m.user_id),
      username: String(m.username),
      displayName: String(m.display_name),
      avatarUrl: m.avatar_url ? String(m.avatar_url) : null,
      role: m.role as CampaignRole,
      status: m.status as CampaignMemberDetail['status'],
      isOwner: String(m.user_id) === campRow.owner_id,
      joinedAt: String(m.joined_at),
    }));

    const inviteRows = db.sqlite
      .prepare(
        `SELECT i.*, c.name AS campaign_name, creator.display_name AS creator_name,
                u.username AS inv_username, u.display_name AS inv_name,
                gm.display_name AS gm_name
         FROM campaign_invites i
         JOIN campaigns c ON c.id = i.campaign_id
         JOIN profiles creator ON creator.id = i.created_by
         LEFT JOIN profiles u ON u.id = i.invited_user_id
         LEFT JOIN profiles gm ON gm.id = i.approved_by_gm_id
         WHERE i.campaign_id = ? AND i.status IN ('pending_gm_approval', 'pending_invitee')
         ORDER BY i.created_at DESC`
      )
      .all(campaignId) as Array<Record<string, unknown>>;

    const invites: CampaignInvite[] = inviteRows.map((r) => ({
      id: String(r.id),
      campaignId,
      campaignName: String(r.campaign_name),
      token: String(r.token),
      invitedUserId: r.invited_user_id ? String(r.invited_user_id) : null,
      invitedUsername: r.inv_username ? String(r.inv_username) : null,
      invitedDisplayName: r.inv_name ? String(r.inv_name) : null,
      proposedRole: r.proposed_role as CampaignRole,
      createdBy: String(r.created_by),
      createdByDisplayName: String(r.creator_name),
      approvedByGmId: r.approved_by_gm_id ? String(r.approved_by_gm_id) : null,
      approvedByGmDisplayName: r.gm_name ? String(r.gm_name) : null,
      status: r.status as CampaignInvite['status'],
      expiresAt: r.expires_at ? String(r.expires_at) : null,
      createdAt: String(r.created_at),
    }));

    const roleReqRows = db.sqlite
      .prepare(
        `SELECT r.*, t.username AS target_username, t.display_name AS target_name,
                req.display_name AS req_name
         FROM campaign_role_requests r
         JOIN profiles t ON t.id = r.target_user_id
         JOIN profiles req ON req.id = r.requested_by
         WHERE r.campaign_id = ? AND r.status = 'pending'
         ORDER BY r.created_at DESC`
      )
      .all(campaignId) as Array<Record<string, unknown>>;

    const roleRequests: CampaignRoleChangeRequest[] = roleReqRows.map((r) => ({
      id: String(r.id),
      campaignId,
      targetUserId: String(r.target_user_id),
      targetUsername: String(r.target_username),
      targetDisplayName: String(r.target_name),
      requestedRole: r.requested_role as CampaignRole,
      requestedBy: String(r.requested_by),
      requestedByDisplayName: String(r.req_name),
      requiresGmApproval: Boolean(r.requires_gm_approval),
      requiresOwnerApproval: Boolean(r.requires_owner_approval),
      gmApprovedBy: r.gm_approved_by ? String(r.gm_approved_by) : null,
      ownerApprovedBy: r.owner_approved_by ? String(r.owner_approved_by) : null,
      targetAccepted: Boolean(r.target_accepted),
      status: r.status as CampaignRoleChangeRequest['status'],
      reason: String(r.reason ?? ''),
      createdAt: String(r.created_at),
    }));

    const auditRows = db.sqlite
      .prepare(
        `SELECT a.*, act.display_name AS actor_name, tgt.display_name AS target_name
         FROM campaign_membership_audit a
         JOIN profiles act ON act.id = a.actor_id
         JOIN profiles tgt ON tgt.id = a.target_user_id
         WHERE a.campaign_id = ?
         ORDER BY a.created_at DESC, a.rowid DESC
         LIMIT 50`
      )
      .all(campaignId) as Array<Record<string, unknown>>;

    const auditTrail: CampaignMembershipAuditEntry[] = auditRows.map((a) => ({
      id: String(a.id),
      campaignId,
      actorId: String(a.actor_id),
      actorDisplayName: String(a.actor_name),
      targetUserId: String(a.target_user_id),
      targetDisplayName: String(a.target_name),
      eventType: a.event_type as CampaignMembershipAuditEntry['eventType'],
      oldRole: a.old_role ? String(a.old_role) : null,
      newRole: a.new_role ? String(a.new_role) : null,
      notes: a.notes ? String(a.notes) : null,
      createdAt: String(a.created_at),
    }));

    const advRows = db.sqlite
      .prepare(
        `SELECT a.*,
                (SELECT COUNT(*) FROM creatures c WHERE c.adventure_id = a.id AND c.is_archived = 0) AS creatures_count,
                (SELECT COUNT(*) FROM items i WHERE i.adventure_id = a.id) AS items_count
         FROM adventures a
         WHERE a.campaign_id = ?
         ORDER BY a.created_at DESC`
      )
      .all(campaignId) as Array<Record<string, unknown>>;

    const adventures: AdventureSummary[] = advRows.map((a) => ({
      id: String(a.id),
      campaignId,
      name: String(a.name),
      description: String(a.description ?? ''),
      status: a.status as AdventureSummary['status'],
      sourceTemplateId: a.source_template_id ? String(a.source_template_id) : null,
      currentTick: Number(a.current_tick ?? 0),
      clockScale: Number(a.is_custom_clock_step ?? 0)
        ? 'custom'
        : (a.clock_scale as AdventureSummary['clockScale']),
      secondsPerStep: Number(a.seconds_per_step ?? 600),
      creaturesCount: Number(a.creatures_count ?? 0),
      itemsCount: Number(a.items_count ?? 0),
      createdAt: String(a.created_at),
    }));

    const detail: CampaignDetail = {
      ...summary,
      members,
      invites,
      roleRequests,
      auditTrail,
      adventures,
    };
    return detail;
  });

  // 4. Create Campaign Invite (Strict Anti-Cheating Consent Rules)
  app.post('/api/campaigns/:id/invites', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const campaignId = String((req.params as { id: string }).id);
    const camp = db.sqlite
      .prepare('SELECT id, owner_id FROM campaigns WHERE id = ?')
      .get(campaignId) as { id: string; owner_id: string } | undefined;
    if (!camp) return reply.code(404).send({ error: 'Campanha não encontrada.' });

    const isOwner = camp.owner_id === user.id;
    const isGm = isCampaignGm(db, campaignId, user.id);
    if (!isOwner && !isGm) {
      return reply
        .code(403)
        .send({ error: 'Apenas o Mestre ativo ou o Dono da campanha pode enviar convites.' });
    }

    const schema = z.object({
      targetUsernameOrId: z.string().trim().min(1),
      proposedRole: z.enum(['player', 'co_gm', 'gm']).default('player'),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Dados do convite inválidos.' });

    const target = db.sqlite
      .prepare(
        "SELECT id, username, display_name FROM profiles WHERE (id = ? OR username = ?) AND status = 'active'"
      )
      .get(parsed.data.targetUsernameOrId, parsed.data.targetUsernameOrId) as
      | { id: string; username: string; display_name: string }
      | undefined;

    if (!target) {
      return reply
        .code(404)
        .send({ error: 'Usuário não encontrado na plataforma. Peça para ele criar conta primeiro.' });
    }

    const alreadyActive = getCampaignMemberRole(db, campaignId, target.id);
    if (alreadyActive) {
      return reply
        .code(409)
        .send({ error: 'Este usuário já participa da campanha. Use a troca de papel com consentimento.' });
    }

    const activeGmsCount = getActiveGmsCount(campaignId);
    const isGmProposal = parsed.data.proposedRole === 'gm' || parsed.data.proposedRole === 'co_gm';

    // ANTI-CHEAT: If an active GM exists and the inviter is NOT a GM (e.g. Owner playing as Player),
    // the invite MUST wait for active GM approval BEFORE the invitee can accept!
    const initialStatus: CampaignInvite['status'] =
      isGmProposal && !isGm && activeGmsCount > 0 ? 'pending_gm_approval' : 'pending_invitee';

    const inviteId = crypto.randomUUID();
    const token = crypto.randomBytes(12).toString('hex');

    db.runTransaction(() => {
      db.sqlite
        .prepare(
          `INSERT INTO campaign_invites (
            id, campaign_id, token, invited_user_id, proposed_role, created_by, approved_by_gm_id, status
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          inviteId,
          campaignId,
          token,
          target.id,
          parsed.data.proposedRole,
          user.id,
          isGm && isGmProposal ? user.id : null,
          initialStatus
        );

      addAuditEntry(db, {
        campaignId,
        actorId: user.id,
        targetUserId: target.id,
        eventType: 'invited',
        newRole: parsed.data.proposedRole,
        notes:
          initialStatus === 'pending_gm_approval'
            ? 'Convite para Mestre aguardando aprovação obrigatória do Mestre ativo.'
            : `Convidado para atuar como ${parsed.data.proposedRole}.`,
      });
    });

    io.emit('campaigns:changed', { campaignId });
    return { id: inviteId, token, status: initialStatus };
  });

  // 5. Active GM Approves/Rejects a `pending_gm_approval` Invite
  app.post('/api/campaigns/:id/invites/:inviteId/gm-review', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const { id: campaignId, inviteId } = req.params as { id: string; inviteId: string };
    if (!isCampaignGm(db, campaignId, user.id)) {
      return reply
        .code(403)
        .send({ error: 'Somente um Mestre ativo da campanha pode aprovar entrada de novos Mestres.' });
    }

    const schema = z.object({ decision: z.enum(['approve', 'reject']) });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Decisão inválida.' });

    const invite = db.sqlite
      .prepare('SELECT * FROM campaign_invites WHERE id = ? AND campaign_id = ?')
      .get(inviteId, campaignId) as Record<string, unknown> | undefined;

    if (!invite || invite.status !== 'pending_gm_approval') {
      return reply.code(404).send({ error: 'Convite pendente de aprovação GM não encontrado.' });
    }

    const nextStatus = parsed.data.decision === 'approve' ? 'pending_invitee' : 'rejected';
    db.runTransaction(() => {
      db.sqlite
        .prepare('UPDATE campaign_invites SET status = ?, approved_by_gm_id = ? WHERE id = ?')
        .run(nextStatus, user.id, inviteId);

      if (invite.invited_user_id) {
        addAuditEntry(db, {
          campaignId,
          actorId: user.id,
          targetUserId: String(invite.invited_user_id),
          eventType: 'consent_approved',
          newRole: String(invite.proposed_role),
          notes:
            parsed.data.decision === 'approve'
              ? 'Mestre ativo aprovou o convite para papel de Mestre/Co-Mestre.'
              : 'Mestre ativo recusou o convite para papel de Mestre/Co-Mestre.',
        });
      }
    });

    io.emit('campaigns:changed', { campaignId });
    return { ok: true, status: nextStatus };
  });

  // 6. Invitee Responds (Accept / Reject) to Invite
  app.post('/api/invites/:inviteId/respond', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const inviteId = String((req.params as { inviteId: string }).inviteId);
    const schema = z.object({ decision: z.enum(['accept', 'reject']) });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Decisão inválida.' });

    const invite = db.sqlite
      .prepare(
        "SELECT * FROM campaign_invites WHERE (id = ? OR token = ?) AND status = 'pending_invitee'"
      )
      .get(inviteId, inviteId) as Record<string, unknown> | undefined;

    if (!invite) {
      return reply.code(404).send({ error: 'Convite válido não encontrado ou ainda aguarda aprovação do Mestre.' });
    }

    if (invite.invited_user_id && String(invite.invited_user_id) !== user.id) {
      return reply.code(403).send({ error: 'Este convite foi destinado a outro usuário.' });
    }

    const campaignId = String(invite.campaign_id);
    const proposedRole = invite.proposed_role as CampaignRole;

    db.runTransaction(() => {
      if (parsed.data.decision === 'reject') {
        db.sqlite
          .prepare("UPDATE campaign_invites SET status = 'rejected' WHERE id = ?")
          .run(String(invite.id));
        return;
      }

      db.sqlite
        .prepare("UPDATE campaign_invites SET status = 'accepted', invited_user_id = ? WHERE id = ?")
        .run(user.id, String(invite.id));

      const existingMember = db.sqlite
        .prepare('SELECT id FROM campaign_members WHERE campaign_id = ? AND user_id = ?')
        .get(campaignId, user.id) as { id: string } | undefined;

      if (existingMember) {
        db.sqlite
          .prepare(
            "UPDATE campaign_members SET role = ?, status = 'active', joined_at = datetime('now'), left_at = NULL WHERE id = ?"
          )
          .run(proposedRole, existingMember.id);
      } else {
        db.sqlite
          .prepare(
            "INSERT INTO campaign_members (id, campaign_id, user_id, role, status) VALUES (?, ?, ?, ?, 'active')"
          )
          .run(crypto.randomUUID(), campaignId, user.id, proposedRole);
      }

      addAuditEntry(db, {
        campaignId,
        actorId: user.id,
        targetUserId: user.id,
        eventType: 'joined',
        newRole: proposedRole,
        notes: `Entrou na mesa com o papel de ${proposedRole}.`,
      });
    });

    io.emit('campaigns:changed', { campaignId });
    return { ok: true, campaignId };
  });

  // 7. Request Role Change Inside Campaign (Strict Anti-Self-Promotion Guard!)
  app.post('/api/campaigns/:id/role-requests', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const campaignId = String((req.params as { id: string }).id);
    const camp = db.sqlite
      .prepare('SELECT id, owner_id FROM campaigns WHERE id = ?')
      .get(campaignId) as { id: string; owner_id: string } | undefined;
    if (!camp) return reply.code(404).send({ error: 'Campanha não encontrada.' });

    const myRole = getCampaignMemberRole(db, campaignId, user.id);
    if (!myRole && camp.owner_id !== user.id) {
      return reply.code(403).send({ error: 'Sem permissão nesta campanha.' });
    }

    const schema = z.object({
      targetUserId: z.string().uuid(),
      requestedRole: z.enum(['gm', 'co_gm', 'player']),
      reason: z.string().trim().max(300).default(''),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Solicitação inválida.' });

    const targetCurrentRole = getCampaignMemberRole(db, campaignId, parsed.data.targetUserId);
    if (!targetCurrentRole) {
      return reply.code(404).send({ error: 'O participante alvo não é membro ativo da campanha.' });
    }
    if (targetCurrentRole === parsed.data.requestedRole) {
      return reply.code(400).send({ error: 'O participante já possui esse papel.' });
    }

    const activeGmsCount = getActiveGmsCount(campaignId);
    const requesterIsGm = myRole === 'gm' || myRole === 'co_gm';
    const isPromotingToGm =
      parsed.data.requestedRole === 'gm' || parsed.data.requestedRole === 'co_gm';

    // Determine required consents:
    // - Promoting someone to GM/Co-GM ALWAYS requires active GM approval when any active GM exists!
    //   Even `owner_id` playing as `player` CANNOT bypass `requiresGmApproval`!
    const requiresGmApproval = isPromotingToGm && activeGmsCount > 0;

    // If zero active GMs exist and someone wants to become GM while other players exist,
    // require owner approval (and if owner themselves is asking while other players exist, require another member's approval via gm_approved_by slot or owner check)
    const otherMembersCountRow = db.sqlite
      .prepare(
        "SELECT COUNT(*) AS count FROM campaign_members WHERE campaign_id = ? AND status = 'active' AND user_id != ?"
      )
      .get(campaignId, parsed.data.targetUserId) as { count: number };
    const hasOtherMembers = Number(otherMembersCountRow.count) > 0;

    const requiresOwnerApproval =
      isPromotingToGm && activeGmsCount === 0 && camp.owner_id !== user.id;

    // Anti-cheat: if 0 active GMs exist, and the Owner (currently a `player`) asks to promote THEMSELVES to GM
    // while other players exist at the table, require at least one table peer's confirmation (`requiresGmApproval = true` acted by any active peer when 0 GMs exist)!
    const requiresTablePeerConsentWhenNoGm =
      isPromotingToGm &&
      activeGmsCount === 0 &&
      parsed.data.targetUserId === user.id &&
      hasOtherMembers;

    const gmApprovedBy = requesterIsGm && requiresGmApproval ? user.id : null;
    const ownerApprovedBy = camp.owner_id === user.id ? user.id : null;
    const targetAccepted = parsed.data.targetUserId === user.id;

    const reqId = crypto.randomUUID();
    const allSatisfiedImmediately =
      (!requiresGmApproval || Boolean(gmApprovedBy)) &&
      !requiresTablePeerConsentWhenNoGm &&
      (!requiresOwnerApproval || Boolean(ownerApprovedBy)) &&
      targetAccepted;

    db.runTransaction(() => {
      db.sqlite
        .prepare(
          `INSERT INTO campaign_role_requests (
            id, campaign_id, target_user_id, requested_role, requested_by,
            requires_gm_approval, requires_owner_approval, gm_approved_by, owner_approved_by,
            target_accepted, status, reason
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          reqId,
          campaignId,
          parsed.data.targetUserId,
          parsed.data.requestedRole,
          user.id,
          requiresGmApproval || requiresTablePeerConsentWhenNoGm ? 1 : 0,
          requiresOwnerApproval ? 1 : 0,
          gmApprovedBy,
          ownerApprovedBy,
          targetAccepted ? 1 : 0,
          allSatisfiedImmediately ? 'approved' : 'pending',
          parsed.data.reason
        );

      if (allSatisfiedImmediately) {
        db.sqlite
          .prepare(
            "UPDATE campaign_members SET role = ? WHERE campaign_id = ? AND user_id = ? AND status = 'active'"
          )
          .run(parsed.data.requestedRole, campaignId, parsed.data.targetUserId);

        addAuditEntry(db, {
          campaignId,
          actorId: user.id,
          targetUserId: parsed.data.targetUserId,
          eventType: 'role_changed',
          oldRole: targetCurrentRole,
          newRole: parsed.data.requestedRole,
          notes: parsed.data.reason || 'Mudança de papel aplicada.',
        });
      }
    });

    io.emit('campaigns:changed', { campaignId });
    return {
      id: reqId,
      status: allSatisfiedImmediately ? 'approved' : 'pending',
    };
  });

  // 8. Act on Pending Campaign Role Request (Approve / Accept / Reject)
  app.post('/api/campaigns/:id/role-requests/:reqId/respond', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const { id: campaignId, reqId } = req.params as { id: string; reqId: string };
    const schema = z.object({ decision: z.enum(['approve', 'reject']) });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Decisão inválida.' });

    const camp = db.sqlite
      .prepare('SELECT id, owner_id FROM campaigns WHERE id = ?')
      .get(campaignId) as { id: string; owner_id: string } | undefined;
    if (!camp) return reply.code(404).send({ error: 'Campanha não encontrada.' });

    const roleReq = db.sqlite
      .prepare("SELECT * FROM campaign_role_requests WHERE id = ? AND campaign_id = ? AND status = 'pending'")
      .get(reqId, campaignId) as Record<string, unknown> | undefined;
    if (!roleReq) return reply.code(404).send({ error: 'Solicitação pendente não encontrada.' });

    const myRole = getCampaignMemberRole(db, campaignId, user.id);
    const activeGmsCount = getActiveGmsCount(campaignId);
    const isGm = myRole === 'gm' || myRole === 'co_gm';
    const isOwner = camp.owner_id === user.id;
    const isTarget = String(roleReq.target_user_id) === user.id;
    const isPeerWitnessWhenNoGm =
      activeGmsCount === 0 && Boolean(myRole) && user.id !== String(roleReq.target_user_id);

    if (!isGm && !isOwner && !isTarget && !isPeerWitnessWhenNoGm) {
      return reply.code(403).send({ error: 'Você não tem permissão para deliberar sobre este pedido.' });
    }

    if (parsed.data.decision === 'reject') {
      db.sqlite
        .prepare("UPDATE campaign_role_requests SET status = 'rejected' WHERE id = ?")
        .run(reqId);
      io.emit('campaigns:changed', { campaignId });
      return { ok: true, status: 'rejected' };
    }

    let gmApprovedBy = roleReq.gm_approved_by ? String(roleReq.gm_approved_by) : null;
    let ownerApprovedBy = roleReq.owner_approved_by ? String(roleReq.owner_approved_by) : null;
    let targetAccepted = Boolean(roleReq.target_accepted);

    if (isGm || isPeerWitnessWhenNoGm) gmApprovedBy = user.id;
    if (isOwner) ownerApprovedBy = user.id;
    if (isTarget) targetAccepted = true;

    const reqGm = Boolean(roleReq.requires_gm_approval);
    const reqOwner = Boolean(roleReq.requires_owner_approval);
    const readyToComplete =
      (!reqGm || Boolean(gmApprovedBy)) &&
      (!reqOwner || Boolean(ownerApprovedBy)) &&
      targetAccepted;

    const oldRole = getCampaignMemberRole(db, campaignId, String(roleReq.target_user_id));

    db.runTransaction(() => {
      db.sqlite
        .prepare(
          `UPDATE campaign_role_requests
           SET gm_approved_by = ?, owner_approved_by = ?, target_accepted = ?, status = ?
           WHERE id = ?`
        )
        .run(
          gmApprovedBy,
          ownerApprovedBy,
          targetAccepted ? 1 : 0,
          readyToComplete ? 'approved' : 'pending',
          reqId
        );

      if (readyToComplete) {
        db.sqlite
          .prepare(
            "UPDATE campaign_members SET role = ? WHERE campaign_id = ? AND user_id = ? AND status = 'active'"
          )
          .run(
            String(roleReq.requested_role),
            campaignId,
            String(roleReq.target_user_id)
          );

        addAuditEntry(db, {
          campaignId,
          actorId: user.id,
          targetUserId: String(roleReq.target_user_id),
          eventType: 'role_changed',
          oldRole,
          newRole: String(roleReq.requested_role),
          notes: 'Consentimento de mesa concluído.',
        });
      }
    });

    io.emit('campaigns:changed', { campaignId });
    return { ok: true, status: readyToComplete ? 'approved' : 'pending' };
  });

  // Delete Campaign Completely
  app.delete('/api/campaigns/:id', async (req, reply) => {
    const user = requireAuth(db, req, reply);
    if (!user) return;

    const campaignId = String((req.params as { id: string }).id);
    const camp = db.sqlite
      .prepare('SELECT id, owner_id FROM campaigns WHERE id = ?')
      .get(campaignId) as { id: string; owner_id: string } | undefined;
    if (!camp) return reply.code(404).send({ error: 'Campanha não encontrada.' });

    if (camp.owner_id !== user.id && user.platformRole === 'user') {
      return reply
        .code(403)
        .send({ error: 'Apenas o Dono da campanha pode excluí-la permanentemente.' });
    }

    db.runTransaction(() => {
      db.sqlite
        .prepare(
          'DELETE FROM items WHERE adventure_id IN (SELECT id FROM adventures WHERE campaign_id = ?)'
        )
        .run(campaignId);
      db.sqlite.prepare('DELETE FROM campaigns WHERE id = ?').run(campaignId);
    });

    io.emit('campaigns:changed', { campaignId });
    return { ok: true };
  });
}
