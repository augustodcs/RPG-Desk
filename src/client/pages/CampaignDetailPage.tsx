import React, { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  ArrowRight,
  Check,
  Crown,
  History,
  Plus,
  Shield,
  ShieldAlert,
  Swords,
  Trash2,
  UserPlus,
  X,
} from 'lucide-react';
import type { CampaignDetail, RuleTemplateSummary } from '@shared/etapa1-types.ts';
import type { CampaignRole } from '@shared/types.ts';
import { AppShell } from '../components/AppShell.tsx';
import { LightDismissDialog } from '../components/LightDismissDialog.tsx';
import { useAuth } from '../context/AuthContext.tsx';
import { apiFetch } from '../lib/api.ts';

interface DirectoryUser {
  id: string;
  username: string;
  displayName: string;
}

export function CampaignDetailPage() {
  const { id: campaignId } = useParams<{ id: string }>();
  const { user, socket } = useAuth();
  const navigate = useNavigate();

  const [detail, setDetail] = useState<CampaignDetail | null>(null);
  const [templates, setTemplates] = useState<RuleTemplateSummary[]>([]);
  const [directory, setDirectory] = useState<DirectoryUser[]>([]);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Modals
  const [newAdvOpen, setNewAdvOpen] = useState(false);
  const [advName, setAdvName] = useState('');
  const [advDesc, setAdvDesc] = useState('');
  const [advTemplateId, setAdvTemplateId] = useState('preset_old_dragon');

  const [inviteOpen, setInviteOpen] = useState(false);
  const [inviteTarget, setInviteTarget] = useState('');
  const [inviteRole, setInviteRole] = useState<CampaignRole>('player');

  const [roleModalOpen, setRoleModalOpen] = useState(false);
  const [roleTargetUserId, setRoleTargetUserId] = useState('');
  const [requestedRole, setRequestedRole] = useState<CampaignRole>('co_gm');
  const [roleReason, setRoleReason] = useState('');

  const [confirmDeleteCampaignOpen, setConfirmDeleteCampaignOpen] = useState(false);
  const [confirmDeleteAdv, setConfirmDeleteAdv] = useState<{ id: string; name: string } | null>(
    null
  );

  const loadCampaign = useCallback(async () => {
    if (!campaignId) return;
    try {
      const data = await apiFetch<CampaignDetail>(`/api/campaigns/${campaignId}`);
      setDetail(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao carregar campanha.');
    }
  }, [campaignId]);

  useEffect(() => {
    void loadCampaign();
    void apiFetch<RuleTemplateSummary[]>('/api/templates')
      .then((list) => {
        setTemplates(list);
        if (list[0]) setAdvTemplateId(list[0].id);
      })
      .catch(() => {});
  }, [loadCampaign]);

  useEffect(() => {
    if (!socket) return;
    const onChanged = (payload: { campaignId?: string }) => {
      if (!payload?.campaignId || payload.campaignId === campaignId) {
        void loadCampaign();
      }
    };
    socket.on('campaigns:changed', onChanged);
    return () => {
      socket.off('campaigns:changed', onChanged);
    };
  }, [socket, campaignId, loadCampaign]);

  const isGm = detail?.myRole === 'gm' || detail?.myRole === 'co_gm';
  const isOwner = detail?.ownerId === user?.id;

  async function openInviteDialog() {
    const users = await apiFetch<DirectoryUser[]>('/api/users/directory');
    const existingIds = new Set(detail?.members.map((m) => m.userId) ?? []);
    const available = users.filter((u) => !existingIds.has(u.id));
    setDirectory(available);
    setInviteTarget(available[0]?.username ?? '');
    setInviteOpen(true);
  }

  async function handleSendInvite(e: React.FormEvent) {
    e.preventDefault();
    if (!campaignId) return;
    setError(null);
    try {
      const res = await apiFetch<{ status: string }>(`/api/campaigns/${campaignId}/invites`, {
        method: 'POST',
        json: { targetUsernameOrId: inviteTarget, proposedRole: inviteRole },
      });
      setInviteOpen(false);
      setFeedback(
        res.status === 'pending_gm_approval'
          ? 'Convite registrado! Por segurança anti-trapaça, aguarda aprovação do Mestre ativo.'
          : 'Convite enviado ao participante!'
      );
      await loadCampaign();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao enviar convite.');
    }
  }

  async function handleGmReviewInvite(inviteId: string, decision: 'approve' | 'reject') {
    if (!campaignId) return;
    await apiFetch(`/api/campaigns/${campaignId}/invites/${inviteId}/gm-review`, {
      method: 'POST',
      json: { decision },
    });
    await loadCampaign();
  }

  async function handleCreateRoleRequest(e: React.FormEvent) {
    e.preventDefault();
    if (!campaignId) return;
    setError(null);
    try {
      const res = await apiFetch<{ status: string }>(
        `/api/campaigns/${campaignId}/role-requests`,
        {
          method: 'POST',
          json: { targetUserId: roleTargetUserId, requestedRole, reason: roleReason },
        }
      );
      setRoleModalOpen(false);
      setRoleReason('');
      setFeedback(
        res.status === 'approved'
          ? 'Papel atualizado na campanha!'
          : 'Solicitação criada! Aguardando consentimento obrigatório na caixa de pendências.'
      );
      await loadCampaign();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro na solicitação de papel.');
    }
  }

  async function handleRespondRoleRequest(reqId: string, decision: 'approve' | 'reject') {
    if (!campaignId) return;
    await apiFetch(`/api/campaigns/${campaignId}/role-requests/${reqId}/respond`, {
      method: 'POST',
      json: { decision },
    });
    await loadCampaign();
  }

  async function handleCreateAdventure(e: React.FormEvent) {
    e.preventDefault();
    if (!campaignId) return;
    setError(null);
    try {
      const created = await apiFetch<{ id: string }>(
        `/api/campaigns/${campaignId}/adventures`,
        {
          method: 'POST',
          json: {
            name: advName,
            description: advDesc,
            templateId: advTemplateId,
          },
        }
      );
      setNewAdvOpen(false);
      navigate(`/adventures/${created.id}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao criar aventura.');
    }
  }

  async function handleDeleteCampaign() {
    if (!campaignId) return;
    setError(null);
    try {
      await apiFetch(`/api/campaigns/${campaignId}`, { method: 'DELETE' });
      setConfirmDeleteCampaignOpen(false);
      navigate('/');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao excluir campanha.');
    }
  }

  async function handleDeleteAdventure() {
    if (!confirmDeleteAdv) return;
    setError(null);
    try {
      await apiFetch(`/api/adventures/${confirmDeleteAdv.id}`, { method: 'DELETE' });
      const removedName = confirmDeleteAdv.name;
      setConfirmDeleteAdv(null);
      setFeedback(`Aventura "${removedName}" excluída.`);
      await loadCampaign();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao excluir aventura.');
    }
  }

  if (!detail) {
    return (
      <AppShell title="Carregando Campanha..." subtitle="Buscando membros e aventuras">
        {error ? (
          <div style={{ color: 'var(--status-err)' }}>{error}</div>
        ) : (
          <div className="text-xs" style={{ color: 'var(--fg-muted)' }}>
            Carregando...
          </div>
        )}
      </AppShell>
    );
  }

  return (
    <AppShell
      title={detail.name}
      subtitle={`Sistema: ${detail.systemName} • Governança Anti-Trapaça Ativa`}
      actions={
        <>
          {(isOwner || isGm) && (
            <button
              type="button"
              onClick={() => void openInviteDialog()}
              className="px-3 py-1.5 rounded-xl border text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
              style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
            >
              <UserPlus size={14} aria-hidden="true" />
              <span>Convidar</span>
            </button>
          )}

          {isGm && (
            <button
              type="button"
              onClick={() => setNewAdvOpen(true)}
              className="px-3.5 py-1.5 rounded-xl text-xs font-bold flex items-center gap-1.5 cursor-pointer"
              style={{ background: 'var(--accent-amber)', color: 'var(--accent-amber-fg)' }}
            >
              <Plus size={15} aria-hidden="true" />
              <span>Nova Aventura</span>
            </button>
          )}

          {isOwner && (
            <button
              type="button"
              onClick={() => setConfirmDeleteCampaignOpen(true)}
              className="px-3 py-1.5 rounded-xl border text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
              style={{
                background: 'var(--bg-elevated)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--status-err)',
              }}
            >
              <Trash2 size={14} aria-hidden="true" />
              <span>Excluir Campanha</span>
            </button>
          )}
        </>
      }
    >
      {feedback && (
        <div
          className="px-4 py-2.5 rounded-xl border text-xs font-semibold"
          style={{
            background: 'var(--bg-surface)',
            borderColor: 'var(--status-ok)',
            color: 'var(--status-ok)',
          }}
        >
          {feedback}
        </div>
      )}

      {error && (
        <div
          className="px-4 py-2.5 rounded-xl border text-xs font-semibold"
          style={{
            background: 'rgba(239,68,68,0.1)',
            borderColor: 'var(--status-err)',
            color: 'var(--status-err)',
          }}
        >
          {error}
        </div>
      )}

      {/* Owner-as-Player Anti-Cheat Notice */}
      {isOwner && !isGm && (
        <div
          className="rounded-2xl border p-4 flex items-start gap-3 text-xs"
          style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-strong)' }}
        >
          <ShieldAlert
            size={18}
            className="shrink-0 mt-0.5"
            style={{ color: 'var(--accent-amber)' }}
            aria-hidden="true"
          />
          <div>
            <strong>Modo Anti-Trapaça Ativo (Você é Dono atuando como Jogador):</strong> você pode
            convidar jogadores, mas não tem acesso a nenhum dado <code>gm_only</code> das aventuras
            e qualquer promoção para Mestre exige consentimento explícito na mesa.
          </div>
        </div>
      )}

      {/* Fluid 12-Col Monitor Layout (Stacks cleanly on Mobile) */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
        {/* Left/Main 7 cols: Adventures */}
        <section
          className="xl:col-span-7 rounded-2xl border p-5 flex flex-col gap-4"
          style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Swords size={18} style={{ color: 'var(--accent-amber)' }} aria-hidden="true" />
              <h2 className="font-display text-base sm:text-lg font-bold m-0">
                Aventuras da Campanha ({detail.adventures.length})
              </h2>
            </div>
            {!isGm && (
              <span className="text-xs" style={{ color: 'var(--fg-muted)' }}>
                Apenas o Mestre ativo cria novas aventuras
              </span>
            )}
          </div>

          {detail.adventures.length === 0 ? (
            <div
              className="rounded-xl border p-8 text-center flex flex-col items-center gap-3 text-xs"
              style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
            >
              <p className="m-0" style={{ color: 'var(--fg-secondary)' }}>
                {isGm
                  ? 'Crie a primeira aventura desta campanha escolhendo um molde de sistema (ex: Old Dragon).'
                  : 'Aguardando o Mestre criar ou iniciar a primeira aventura da campanha.'}
              </p>
              {isGm && (
                <button
                  type="button"
                  onClick={() => setNewAdvOpen(true)}
                  className="px-4 py-2 rounded-xl font-bold cursor-pointer"
                  style={{ background: 'var(--accent-amber)', color: 'var(--accent-amber-fg)' }}
                >
                  + Criar Aventura
                </button>
              )}
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
              {detail.adventures.map((adv) => (
                <div
                  key={adv.id}
                  className="rounded-xl border p-4 flex flex-col gap-3"
                  style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-strong)' }}
                >
                  <div className="flex items-start justify-between gap-2">
                    <strong className="font-display text-base">{adv.name}</strong>
                    <span
                      className="text-[11px] font-bold uppercase"
                      style={{ color: 'var(--status-ok)' }}
                    >
                      ● {adv.status}
                    </span>
                  </div>
                  {adv.description && (
                    <p className="text-xs m-0" style={{ color: 'var(--fg-secondary)' }}>
                      {adv.description}
                    </p>
                  )}
                  <div className="text-xs font-mono-tabular" style={{ color: 'var(--fg-muted)' }}>
                    {adv.creaturesCount} fichas • {adv.itemsCount} itens registrados
                  </div>

                  <div className="mt-auto flex items-center gap-2">
                    <Link
                      to={`/adventures/${adv.id}`}
                      className="flex-1 py-2.5 px-3.5 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 no-underline"
                      style={{
                        background: 'var(--accent-amber)',
                        color: 'var(--accent-amber-fg)',
                      }}
                    >
                      <span>Abrir Fichas, Bestiário &amp; Inventário</span>
                      <ArrowRight size={14} aria-hidden="true" />
                    </Link>

                    {(isGm || isOwner) && (
                      <button
                        type="button"
                        aria-label={`Excluir aventura ${adv.name}`}
                        onClick={() => setConfirmDeleteAdv({ id: adv.id, name: adv.name })}
                        className="p-2.5 rounded-xl border cursor-pointer shrink-0"
                        style={{
                          background: 'var(--bg-surface)',
                          borderColor: 'var(--border-subtle)',
                          color: 'var(--status-err)',
                        }}
                      >
                        <Trash2 size={15} aria-hidden="true" />
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* Right 5 cols: Members, Consents & Transparent Audit */}
        <div className="xl:col-span-5 flex flex-col gap-5">
          {/* Members & Role Governance */}
          <section
            className="rounded-2xl border p-5 flex flex-col gap-3.5 text-xs"
            style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Shield size={17} style={{ color: 'var(--accent-amber)' }} aria-hidden="true" />
                <h2 className="font-display text-base font-bold m-0">Membros &amp; Papéis</h2>
              </div>
              <button
                type="button"
                onClick={() => {
                  setRoleTargetUserId(detail.members[0]?.userId ?? '');
                  setRoleModalOpen(true);
                }}
                className="px-2.5 py-1 rounded-lg border font-semibold cursor-pointer"
                style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
              >
                Propor Troca de Papel
              </button>
            </div>

            <div className="flex flex-col gap-2">
              {detail.members.map((m) => (
                <div
                  key={m.id}
                  className="p-3 rounded-xl border flex items-center justify-between gap-2"
                  style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <strong className="truncate">{m.displayName}</strong>
                      {m.isOwner && (
                        <span
                          title="Dono administrativo da campanha"
                          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-bold"
                          style={{ background: 'var(--bg-inset)', color: 'var(--accent-amber)' }}
                        >
                          <Crown size={10} aria-hidden="true" />
                          Dono
                        </span>
                      )}
                    </div>
                    <div className="font-mono-tabular text-[11px]" style={{ color: 'var(--fg-muted)' }}>
                      @{m.username}
                    </div>
                  </div>

                  <span
                    className="px-2.5 py-1 rounded-full font-bold border shrink-0"
                    style={{
                      background:
                        m.role === 'gm' || m.role === 'co_gm'
                          ? 'var(--accent-amber-soft)'
                          : 'var(--bg-surface)',
                      borderColor:
                        m.role === 'gm' || m.role === 'co_gm'
                          ? 'var(--accent-amber)'
                          : 'var(--border-subtle)',
                      color:
                        m.role === 'gm' || m.role === 'co_gm'
                          ? 'var(--accent-amber)'
                          : 'var(--fg-secondary)',
                    }}
                  >
                    {m.role === 'gm' ? 'Mestre' : m.role === 'co_gm' ? 'Co-Mestre' : 'Jogador'}
                  </span>
                </div>
              ))}
            </div>
          </section>

          {/* Pending Consents Box */}
          {(detail.invites.length > 0 || detail.roleRequests.length > 0) && (
            <section
              className="rounded-2xl border p-5 flex flex-col gap-3 text-xs"
              style={{
                background: 'var(--bg-surface)',
                borderColor: 'var(--accent-amber)',
              }}
            >
              <h2 className="font-display text-base font-bold m-0" style={{ color: 'var(--accent-amber)' }}>
                Pendências de Consentimento
              </h2>

              {detail.invites.map((inv) => (
                <div
                  key={inv.id}
                  className="p-3 rounded-xl border flex flex-col gap-2"
                  style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                >
                  <div>
                    Convite para <strong>{inv.invitedDisplayName ?? inv.invitedUsername}</strong>{' '}
                    como <strong>{inv.proposedRole}</strong>
                  </div>
                  <div style={{ color: 'var(--fg-muted)' }}>
                    Status:{' '}
                    {inv.status === 'pending_gm_approval'
                      ? 'Aguardando aprovação do Mestre ativo'
                      : 'Aguardando aceite do convidado'}
                  </div>

                  {inv.status === 'pending_gm_approval' && isGm && (
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={() => void handleGmReviewInvite(inv.id, 'approve')}
                        className="flex-1 py-1.5 px-2.5 rounded-lg font-bold cursor-pointer"
                        style={{ background: 'var(--accent-amber)', color: 'var(--accent-amber-fg)' }}
                      >
                        Aprovar Entrada GM
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleGmReviewInvite(inv.id, 'reject')}
                        className="py-1.5 px-2.5 rounded-lg border font-semibold cursor-pointer"
                        style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
                      >
                        Recusar
                      </button>
                    </div>
                  )}
                </div>
              ))}

              {detail.roleRequests.map((r) => {
                const canApprove =
                  isGm ||
                  r.targetUserId === user?.id ||
                  (detail.activeGmNames.length === 0 && user?.id !== r.targetUserId);

                return (
                  <div
                    key={r.id}
                    className="p-3 rounded-xl border flex flex-col gap-2"
                    style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                  >
                    <div>
                      Mudança de papel: <strong>{r.targetDisplayName}</strong> →{' '}
                      <strong style={{ color: 'var(--accent-amber)' }}>{r.requestedRole}</strong>
                    </div>
                    <div className="flex flex-wrap gap-2 text-[11px]" style={{ color: 'var(--fg-muted)' }}>
                      {r.requiresGmApproval && (
                        <span>
                          Aprovação Mesa/GM: {r.gmApprovedBy ? '✓ Confirmado' : '⏳ Pendente'}
                        </span>
                      )}
                      <span>
                        Aceite do Alvo: {r.targetAccepted ? '✓ Confirmado' : '⏳ Pendente'}
                      </span>
                    </div>

                    {canApprove && (
                      <div className="flex gap-2">
                        <button
                          type="button"
                          onClick={() => void handleRespondRoleRequest(r.id, 'approve')}
                          className="flex-1 py-1.5 px-2.5 rounded-lg font-bold flex items-center justify-center gap-1 cursor-pointer"
                          style={{ background: 'var(--accent-amber)', color: 'var(--accent-amber-fg)' }}
                        >
                          <Check size={13} aria-hidden="true" />
                          <span>Confirmar Consentimento</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleRespondRoleRequest(r.id, 'reject')}
                          className="py-1.5 px-2.5 rounded-lg border font-semibold flex items-center justify-center gap-1 cursor-pointer"
                          style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
                        >
                          <X size={13} aria-hidden="true" />
                          <span>Recusar</span>
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </section>
          )}

          {/* Transparent Audit Log */}
          <section
            className="rounded-2xl border p-5 flex flex-col gap-3 text-xs"
            style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
          >
            <div className="flex items-center gap-2">
              <History size={16} style={{ color: 'var(--accent-amber)' }} aria-hidden="true" />
              <h2 className="font-display text-sm font-bold m-0">
                Log Transparente da Mesa
              </h2>
            </div>

            <div className="flex flex-col gap-2 max-h-60 overflow-y-auto">
              {detail.auditTrail.map((a) => (
                <div
                  key={a.id}
                  className="p-2.5 rounded-xl border"
                  style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                >
                  <div>
                    <strong>{a.actorDisplayName}</strong> → <strong>{a.targetDisplayName}</strong>{' '}
                    {a.newRole && (
                      <span style={{ color: 'var(--accent-amber)' }}>({a.newRole})</span>
                    )}
                  </div>
                  {a.notes && <div style={{ color: 'var(--fg-secondary)' }}>{a.notes}</div>}
                  <div className="font-mono-tabular text-[10px] mt-0.5" style={{ color: 'var(--fg-muted)' }}>
                    {new Date(a.createdAt).toLocaleString('pt-BR')}
                  </div>
                </div>
              ))}
            </div>
          </section>
        </div>
      </div>

      {/* Modal 1: Create Adventure */}
      <LightDismissDialog
        open={newAdvOpen}
        onClose={() => setNewAdvOpen(false)}
        size="md"
        title="Nova Aventura"
        subtitle="O molde selecionado será copiado para esta aventura e poderá ser editado ao vivo."
      >
        <form onSubmit={(e) => void handleCreateAdventure(e)} className="flex flex-col gap-3.5 text-xs">
          <label className="flex flex-col gap-1">
            <span className="font-semibold">Nome da Aventura</span>
            <input
              required
              placeholder="Ex: A Fortaleza Congelada"
              value={advName}
              onChange={(e) => setAdvName(e.target.value)}
              className="px-3 py-2.5 rounded-xl border"
              style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
            />
          </label>

          <label className="flex flex-col gap-1">
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold">Molde Inicial de Sistema / Universo</span>
              <Link
                to="/templates"
                className="text-[11px] font-semibold"
                style={{ color: 'var(--accent-amber)' }}
              >
                + Criar / Editar Sistemas
              </Link>
            </div>
            <select
              value={advTemplateId}
              onChange={(e) => setAdvTemplateId(e.target.value)}
              className="px-3 py-2.5 rounded-xl border"
              style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
            >
              {Array.from(new Set(templates.map((t) => t.systemFamily || 'Personalizado'))).map(
                (family) => (
                  <optgroup key={family} label={family}>
                    {templates
                      .filter((t) => (t.systemFamily || 'Personalizado') === family)
                      .map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.name} [{t.versionLabel || 'v1.0'}] ({t.fieldsCount} campos)
                        </option>
                      ))}
                  </optgroup>
                )
              )}
            </select>
          </label>

          <label className="flex flex-col gap-1">
            <span className="font-semibold">Sinopse / Contexto</span>
            <textarea
              rows={3}
              placeholder="Objetivo inicial do arco..."
              value={advDesc}
              onChange={(e) => setAdvDesc(e.target.value)}
              className="px-3 py-2 rounded-xl border"
              style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
            />
          </label>

          <button
            type="submit"
            className="py-3 px-4 rounded-xl text-sm font-bold cursor-pointer"
            style={{ background: 'var(--accent-amber)', color: 'var(--accent-amber-fg)' }}
          >
            Criar Aventura e Copiar Molde
          </button>
        </form>
      </LightDismissDialog>

      {/* Modal 2: Invite Member */}
      <LightDismissDialog
        open={inviteOpen}
        onClose={() => setInviteOpen(false)}
        title="Convidar Participante"
        subtitle="Selecione um usuário cadastrado no servidor local ou informe o @username."
      >
        <form onSubmit={(e) => void handleSendInvite(e)} className="flex flex-col gap-3.5 text-xs">
          {directory.length > 0 ? (
            <label className="flex flex-col gap-1">
              <span className="font-semibold">Usuário Cadastrado</span>
              <select
                value={inviteTarget}
                onChange={(e) => setInviteTarget(e.target.value)}
                className="px-3 py-2.5 rounded-xl border"
                style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
              >
                {directory.map((u) => (
                  <option key={u.id} value={u.username}>
                    {u.displayName} (@{u.username})
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <label className="flex flex-col gap-1">
              <span className="font-semibold">@username do Convidado</span>
              <input
                required
                placeholder="ex: lucas_player"
                value={inviteTarget}
                onChange={(e) => setInviteTarget(e.target.value)}
                className="px-3 py-2.5 rounded-xl border"
                style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
              />
            </label>
          )}

          <label className="flex flex-col gap-1">
            <span className="font-semibold">Papel Proposto</span>
            <select
              value={inviteRole}
              onChange={(e) => setInviteRole(e.target.value as CampaignRole)}
              className="px-3 py-2.5 rounded-xl border"
              style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
            >
              <option value="player">Jogador (player)</option>
              <option value="co_gm">Co-Mestre (co_gm — requer consentimento)</option>
              <option value="gm">Mestre (gm — requer consentimento)</option>
            </select>
          </label>

          <button
            type="submit"
            className="py-2.5 px-4 rounded-xl font-bold cursor-pointer"
            style={{ background: 'var(--accent-amber)', color: 'var(--accent-amber-fg)' }}
          >
            Enviar Convite
          </button>
        </form>
      </LightDismissDialog>

      {/* Modal 3: Role Change Request */}
      <LightDismissDialog
        open={roleModalOpen}
        onClose={() => setRoleModalOpen(false)}
        title="Propor Mudança de Papel na Mesa"
        subtitle="Promoções para Mestre/Co-Mestre exigem consentimento ativo e ficam registradas no log."
      >
        <form onSubmit={(e) => void handleCreateRoleRequest(e)} className="flex flex-col gap-3.5 text-xs">
          <label className="flex flex-col gap-1">
            <span className="font-semibold">Participante</span>
            <select
              value={roleTargetUserId}
              onChange={(e) => setRoleTargetUserId(e.target.value)}
              className="px-3 py-2.5 rounded-xl border"
              style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
            >
              {detail.members.map((m) => (
                <option key={m.userId} value={m.userId}>
                  {m.displayName} (atual: {m.role})
                </option>
              ))}
            </select>
          </label>

          <label className="flex flex-col gap-1">
            <span className="font-semibold">Novo Papel Desejado</span>
            <select
              value={requestedRole}
              onChange={(e) => setRequestedRole(e.target.value as CampaignRole)}
              className="px-3 py-2.5 rounded-xl border"
              style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
            >
              <option value="player">Jogador (player)</option>
              <option value="co_gm">Co-Mestre (co_gm)</option>
              <option value="gm">Mestre (gm)</option>
            </select>
          </label>

          <label className="flex flex-col gap-1">
            <span className="font-semibold">Motivo (visível para a mesa)</span>
            <input
              placeholder="Ex: Revezamento de mestre no próximo arco"
              value={roleReason}
              onChange={(e) => setRoleReason(e.target.value)}
              className="px-3 py-2.5 rounded-xl border"
              style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
            />
          </label>

          <button
            type="submit"
            className="py-2.5 px-4 rounded-xl font-bold cursor-pointer"
            style={{ background: 'var(--accent-amber)', color: 'var(--accent-amber-fg)' }}
          >
            Enviar Proposta
          </button>
        </form>
      </LightDismissDialog>

      {/* Modal 4: Confirm Delete Adventure */}
      <LightDismissDialog
        open={Boolean(confirmDeleteAdv)}
        onClose={() => setConfirmDeleteAdv(null)}
        size="sm"
        title={`Excluir Aventura: ${confirmDeleteAdv?.name ?? ''}`}
        subtitle="Remove permanentemente mapas, fichas, itens, baús, veículos e registros desta aventura."
      >
        <div className="flex flex-col gap-4 text-xs">
          <p className="m-0" style={{ color: 'var(--fg-secondary)' }}>
            Confirma a exclusão permanente da aventura{' '}
            <strong>{confirmDeleteAdv?.name}</strong>? Esta ação não pode ser desfeita.
          </p>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              autoFocus
              onClick={() => setConfirmDeleteAdv(null)}
              className="px-4 py-2 rounded-xl border font-semibold cursor-pointer"
              style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
            >
              Cancelar
            </button>
            <button
              type="button"
              onClick={() => void handleDeleteAdventure()}
              className="px-4 py-2 rounded-xl font-bold cursor-pointer"
              style={{ background: 'var(--status-err)', color: '#fff' }}
            >
              Excluir Aventura
            </button>
          </div>
        </div>
      </LightDismissDialog>

      {/* Modal 5: Confirm Delete Campaign */}
      <LightDismissDialog
        open={confirmDeleteCampaignOpen}
        onClose={() => setConfirmDeleteCampaignOpen(false)}
        size="sm"
        title={`Excluir Campanha: ${detail.name}`}
        subtitle="Esta ação remove toda a campanha, membros, aventuras, mapas, fichas e itens."
      >
        <div className="flex flex-col gap-4 text-xs">
          <p className="m-0" style={{ color: 'var(--fg-secondary)' }}>
            Confirma a exclusão permanente da campanha <strong>{detail.name}</strong> e de todas
            as suas aventuras?
          </p>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              autoFocus
              onClick={() => setConfirmDeleteCampaignOpen(false)}
              className="px-4 py-2 rounded-xl border font-semibold cursor-pointer"
              style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
            >
              Cancelar
            </button>
            <button
              type="button"
              onClick={() => void handleDeleteCampaign()}
              className="px-4 py-2 rounded-xl font-bold cursor-pointer"
              style={{ background: 'var(--status-err)', color: '#fff' }}
            >
              Excluir Campanha
            </button>
          </div>
        </div>
      </LightDismissDialog>
    </AppShell>
  );
}
