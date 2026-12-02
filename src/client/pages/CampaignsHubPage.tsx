import React, { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Check, Compass, Crown, Plus, Shield, Sparkles, Users, X } from 'lucide-react';
import type { CampaignInvite, CampaignSummary, RuleTemplateSummary } from '@shared/etapa1-types.ts';
import { AppShell } from '../components/AppShell.tsx';
import { LightDismissDialog } from '../components/LightDismissDialog.tsx';
import { useAuth } from '../context/AuthContext.tsx';
import { apiFetch } from '../lib/api.ts';

interface DirectoryUser {
  id: string;
  username: string;
  displayName: string;
}

export function CampaignsHubPage() {
  const { user, socket, refreshAuth } = useAuth();
  const navigate = useNavigate();

  const [campaigns, setCampaigns] = useState<CampaignSummary[]>([]);
  const [invites, setInvites] = useState<CampaignInvite[]>([]);
  const [directory, setDirectory] = useState<DirectoryUser[]>([]);
  const [templates, setTemplates] = useState<RuleTemplateSummary[]>([]);

  const [createOpen, setCreateOpen] = useState(false);
  const [name, setName] = useState('');
  const [systemName, setSystemName] = useState('Old Dragon');
  const [description, setDescription] = useState('');
  const [creatorRole, setCreatorRole] = useState<'gm' | 'player'>('gm');
  const [nominatedGmUserId, setNominatedGmUserId] = useState('');
  const [errMsg, setErrMsg] = useState<string | null>(null);

  const loadHub = useCallback(async () => {
    const res = await apiFetch<{
      campaigns: CampaignSummary[];
      myPendingInvites: CampaignInvite[];
    }>('/api/campaigns');
    setCampaigns(res.campaigns);
    setInvites(res.myPendingInvites);
  }, []);

  useEffect(() => {
    void loadHub();
  }, [loadHub]);

  useEffect(() => {
    if (!socket) return;
    const onChanged = () => void loadHub();
    socket.on('campaigns:changed', onChanged);
    return () => {
      socket.off('campaigns:changed', onChanged);
    };
  }, [socket, loadHub]);

  async function openCreateModal() {
    setErrMsg(null);
    setCreateOpen(true);
    const [list, tpls] = await Promise.all([
      apiFetch<DirectoryUser[]>('/api/users/directory'),
      apiFetch<RuleTemplateSummary[]>('/api/templates').catch(() => [] as RuleTemplateSummary[]),
    ]);
    setDirectory(list.filter((u) => u.id !== user?.id));
    setTemplates(tpls);
  }

  async function handleCreateCampaign(e: React.FormEvent) {
    e.preventDefault();
    setErrMsg(null);
    try {
      const created = await apiFetch<CampaignSummary>('/api/campaigns', {
        method: 'POST',
        json: {
          name,
          systemName,
          description,
          creatorRole,
          nominatedGmUserId: creatorRole === 'player' && nominatedGmUserId ? nominatedGmUserId : null,
        },
      });
      setCreateOpen(false);
      setName('');
      setDescription('');
      await refreshAuth();
      navigate(`/campaigns/${created.id}`);
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : 'Erro ao criar campanha.');
    }
  }

  async function handleRespondInvite(inviteId: string, decision: 'accept' | 'reject') {
    const res = await apiFetch<{ ok: boolean; campaignId?: string }>(
      `/api/invites/${inviteId}/respond`,
      {
        method: 'POST',
        json: { decision },
      }
    );
    await refreshAuth();
    await loadHub();
    if (decision === 'accept' && res.campaignId) {
      navigate(`/campaigns/${res.campaignId}`);
    }
  }

  return (
    <AppShell
      title="Hub de Campanhas"
      subtitle="Universos de jogo, governança Dono vs. Mestre e convites na mesa"
      actions={
        <button
          type="button"
          onClick={() => void openCreateModal()}
          className="px-3.5 py-2 rounded-xl text-xs font-bold flex items-center gap-1.5 cursor-pointer hover:opacity-90"
          style={{ background: 'var(--accent-amber)', color: 'var(--accent-amber-fg)' }}
        >
          <Plus size={15} aria-hidden="true" />
          <span>Nova Campanha</span>
        </button>
      }
    >
      {/* Personal Pending Invites Banner */}
      {invites.length > 0 && (
        <section
          className="rounded-2xl border p-4 flex flex-col gap-3"
          style={{
            background: 'var(--accent-amber-soft)',
            borderColor: 'var(--accent-amber)',
          }}
        >
          <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider" style={{ color: 'var(--accent-amber)' }}>
            <Sparkles size={15} aria-hidden="true" />
            <span>Convites Pendentes para Você ({invites.length})</span>
          </div>

          <div className="cq-cards-grid text-xs">
            {invites.map((inv) => (
              <div
                key={inv.id}
                className="rounded-xl border p-3.5 flex flex-col gap-2.5"
                style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-strong)' }}
              >
                <div>
                  <strong className="font-display text-sm">{inv.campaignName}</strong>
                  <div style={{ color: 'var(--fg-secondary)' }}>
                    Convidado por <strong>{inv.createdByDisplayName}</strong> para atuar como{' '}
                    <strong style={{ color: 'var(--accent-amber)' }}>
                      {inv.proposedRole === 'gm'
                        ? 'Mestre (GM)'
                        : inv.proposedRole === 'co_gm'
                          ? 'Co-Mestre'
                          : 'Jogador'}
                    </strong>
                  </div>
                </div>
                <div className="flex gap-2 mt-auto">
                  <button
                    type="button"
                    onClick={() => void handleRespondInvite(inv.id, 'accept')}
                    className="flex-1 py-2 px-3 rounded-xl font-bold flex items-center justify-center gap-1 cursor-pointer"
                    style={{ background: 'var(--accent-amber)', color: 'var(--accent-amber-fg)' }}
                  >
                    <Check size={14} aria-hidden="true" />
                    <span>Aceitar</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleRespondInvite(inv.id, 'reject')}
                    className="py-2 px-3 rounded-xl border font-semibold flex items-center justify-center gap-1 cursor-pointer"
                    style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                  >
                    <X size={14} aria-hidden="true" />
                    <span>Recusar</span>
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Campaigns Fluid Monitor Grid */}
      {campaigns.length === 0 ? (
        <section
          className="rounded-2xl border p-8 sm:p-12 text-center flex flex-col items-center gap-4 my-auto"
          style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
        >
          <Compass size={40} style={{ color: 'var(--accent-amber)' }} aria-hidden="true" />
          <div className="max-w-md flex flex-col gap-1.5">
            <h2 className="font-display text-lg font-bold m-0">Nenhuma campanha criada ainda</h2>
            <p className="text-xs sm:text-sm m-0" style={{ color: 'var(--fg-secondary)' }}>
              Crie sua primeira campanha (você pode ser o Mestre ou criar como Dono administrativo
              jogando como Jogador sem acesso aos segredos da aventura).
            </p>
          </div>
          <button
            type="button"
            onClick={() => void openCreateModal()}
            className="px-5 py-2.5 rounded-xl text-xs font-bold flex items-center gap-2 cursor-pointer"
            style={{ background: 'var(--accent-amber)', color: 'var(--accent-amber-fg)' }}
          >
            <Plus size={15} aria-hidden="true" />
            <span>Criar Primeira Campanha</span>
          </button>
        </section>
      ) : (
        <section className="cq-cards-grid">
          {campaigns.map((c) => (
            <Link
              key={c.id}
              to={`/campaigns/${c.id}`}
              className="rounded-2xl border p-5 flex flex-col gap-3.5 no-underline transition-transform hover:-translate-y-0.5"
              style={{
                background: 'var(--bg-surface)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--fg-primary)',
              }}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="font-display text-base font-bold leading-snug">{c.name}</div>
                  <div className="text-xs mt-0.5" style={{ color: 'var(--fg-muted)' }}>
                    Sistema: {c.systemName}
                  </div>
                </div>
                <span
                  className="px-2.5 py-0.5 rounded-full text-[11px] font-bold border shrink-0"
                  style={{
                    background:
                      c.myRole === 'gm' || c.myRole === 'co_gm'
                        ? 'var(--accent-amber-soft)'
                        : 'var(--bg-elevated)',
                    borderColor:
                      c.myRole === 'gm' || c.myRole === 'co_gm'
                        ? 'var(--accent-amber)'
                        : 'var(--border-strong)',
                    color:
                      c.myRole === 'gm' || c.myRole === 'co_gm'
                        ? 'var(--accent-amber)'
                        : 'var(--fg-secondary)',
                  }}
                >
                  {c.myRole === 'gm'
                    ? 'Mestre'
                    : c.myRole === 'co_gm'
                      ? 'Co-Mestre'
                      : 'Jogador'}
                </span>
              </div>

              {c.description && (
                <p className="text-xs m-0 line-clamp-2" style={{ color: 'var(--fg-secondary)' }}>
                  {c.description}
                </p>
              )}

              <div
                className="mt-auto pt-3 border-t flex flex-wrap items-center justify-between gap-2 text-xs"
                style={{ borderColor: 'var(--border-subtle)', color: 'var(--fg-muted)' }}
              >
                <span className="flex items-center gap-1">
                  <Shield size={13} style={{ color: 'var(--accent-amber)' }} aria-hidden="true" />
                  <span>
                    GM: {c.activeGmNames.length > 0 ? c.activeGmNames.join(', ') : 'Pendente'}
                  </span>
                </span>

                <span className="flex items-center gap-2 font-mono-tabular">
                  <span className="flex items-center gap-1">
                    <Users size={13} aria-hidden="true" />
                    {c.membersCount}
                  </span>
                  <span>• {c.adventuresCount} avent.</span>
                </span>
              </div>

              {c.ownerId === user?.id && c.myRole === 'player' && (
                <div
                  className="text-[11px] px-2.5 py-1 rounded-lg border flex items-center gap-1.5"
                  style={{
                    background: 'var(--bg-elevated)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--fg-secondary)',
                  }}
                >
                  <Crown size={12} style={{ color: 'var(--accent-amber)' }} aria-hidden="true" />
                  <span>Você é Dono administrativo (atuando como Jogador sem acesso GM)</span>
                </div>
              )}
            </Link>
          ))}
        </section>
      )}

      {/* Modal: Create Campaign */}
      <LightDismissDialog
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        size="md"
        title="Nova Campanha"
        subtitle="Defina o universo e escolha seu papel inicial na mesa (governança anti-trapaça)"
      >
        <form onSubmit={(e) => void handleCreateCampaign(e)} className="flex flex-col gap-3.5 text-xs">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="flex flex-col gap-1">
              <span className="font-semibold">Nome da Campanha</span>
              <input
                required
                placeholder="Ex: Crônicas de Valen"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="px-3 py-2.5 rounded-xl border"
                style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
              />
            </label>

            <label className="flex flex-col gap-1">
              <span className="font-semibold">Sistema / Universo de Referência</span>
              <input
                required
                list="campaign-system-presets"
                value={systemName}
                onChange={(e) => setSystemName(e.target.value)}
                className="px-3 py-2.5 rounded-xl border"
                style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
              />
              <datalist id="campaign-system-presets">
                {templates.map((t) => (
                  <option key={t.id} value={`${t.name} (${t.versionLabel})`} />
                ))}
              </datalist>
            </label>
          </div>

          <label className="flex flex-col gap-1">
            <span className="font-semibold">Descrição / Premissa do Mundo</span>
            <textarea
              rows={3}
              placeholder="Resumo do cenário, tom da campanha e combinados iniciais..."
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className="px-3 py-2 rounded-xl border"
              style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
            />
          </label>

          {/* Anti-Cheating Governance Selector */}
          <div className="flex flex-col gap-2">
            <span className="font-semibold">Seu Papel Inicial na Mesa</span>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => setCreatorRole('gm')}
                className="p-3 rounded-xl border text-left cursor-pointer flex flex-col gap-1"
                style={{
                  background: creatorRole === 'gm' ? 'var(--accent-amber-soft)' : 'var(--bg-elevated)',
                  borderColor: creatorRole === 'gm' ? 'var(--accent-amber)' : 'var(--border-subtle)',
                }}
              >
                <strong style={{ color: creatorRole === 'gm' ? 'var(--accent-amber)' : 'var(--fg-primary)' }}>
                  Vou Mestrar (GM)
                </strong>
                <span className="text-[11px]" style={{ color: 'var(--fg-muted)' }}>
                  Controle total de segredos, bestiário, mapas e aventuras.
                </span>
              </button>

              <button
                type="button"
                onClick={() => setCreatorRole('player')}
                className="p-3 rounded-xl border text-left cursor-pointer flex flex-col gap-1"
                style={{
                  background: creatorRole === 'player' ? 'var(--accent-amber-soft)' : 'var(--bg-elevated)',
                  borderColor: creatorRole === 'player' ? 'var(--accent-amber)' : 'var(--border-subtle)',
                }}
              >
                <strong style={{ color: creatorRole === 'player' ? 'var(--accent-amber)' : 'var(--fg-primary)' }}>
                  Vou Jogar (Apenas Jogador)
                </strong>
                <span className="text-[11px]" style={{ color: 'var(--fg-muted)' }}>
                  Você será Dono administrativo, mas bloqueado contra segredos GM e autopromoção.
                </span>
              </button>
            </div>
          </div>

          {creatorRole === 'player' && (
            <label className="flex flex-col gap-1">
              <span className="font-semibold">Indicar quem será o Mestre (opcional agora)</span>
              <select
                value={nominatedGmUserId}
                onChange={(e) => setNominatedGmUserId(e.target.value)}
                className="px-3 py-2.5 rounded-xl border"
                style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
              >
                <option value="">Convidar Mestre depois no painel da campanha</option>
                {directory.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.displayName} (@{u.username})
                  </option>
                ))}
              </select>
            </label>
          )}

          {errMsg && <div style={{ color: 'var(--status-err)' }}>{errMsg}</div>}

          <button
            type="submit"
            className="py-3 px-4 rounded-xl text-sm font-bold cursor-pointer mt-1"
            style={{ background: 'var(--accent-amber)', color: 'var(--accent-amber-fg)' }}
          >
            Criar Campanha
          </button>
        </form>
      </LightDismissDialog>
    </AppShell>
  );
}
