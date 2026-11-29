import React, { useCallback, useEffect, useState } from 'react';
import { Check, KeyRound, Search, ShieldCheck, UserCheck, UserX } from 'lucide-react';
import type { IamAuditLog, IamRoleRequest, UserProfile } from '@shared/etapa1-types.ts';
import { AppShell } from '../components/AppShell.tsx';
import { LightDismissDialog } from '../components/LightDismissDialog.tsx';
import { useAuth } from '../context/AuthContext.tsx';
import { apiFetch } from '../lib/api.ts';

export function IamPanelPage() {
  const { user } = useAuth();
  const isSuperAdmin = user?.platformRole === 'super_admin';

  const [tab, setTab] = useState<'users' | 'requests' | 'audit'>('users');
  const [search, setSearch] = useState('');
  const [users, setUsers] = useState<UserProfile[]>([]);
  const [requests, setRequests] = useState<IamRoleRequest[]>([]);
  const [audits, setAudits] = useState<IamAuditLog[]>([]);
  const [feedback, setFeedback] = useState<string | null>(null);

  // Reset Password Modal
  const [resetTarget, setResetTarget] = useState<UserProfile | null>(null);
  const [tempPassword, setTempPassword] = useState('');

  const loadData = useCallback(async () => {
    try {
      const [uList, aList] = await Promise.all([
        apiFetch<UserProfile[]>(`/api/iam/users?q=${encodeURIComponent(search)}`),
        apiFetch<IamAuditLog[]>('/api/iam/audit-logs'),
      ]);
      setUsers(uList);
      setAudits(aList);

      if (isSuperAdmin) {
        const rList = await apiFetch<IamRoleRequest[]>('/api/iam/role-requests');
        setRequests(rList);
      }
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Erro ao carregar Painel IAM.');
    }
  }, [search, isSuperAdmin]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  async function handleToggleStatus(target: UserProfile) {
    const nextStatus = target.status === 'active' ? 'suspended' : 'active';
    await apiFetch(`/api/iam/users/${target.id}/status`, {
      method: 'POST',
      json: { status: nextStatus },
    });
    setFeedback(`Conta @${target.username} alterada para ${nextStatus}.`);
    await loadData();
  }

  async function handleChangeRole(target: UserProfile, role: 'user' | 'admin') {
    await apiFetch(`/api/iam/users/${target.id}/role`, {
      method: 'POST',
      json: { role },
    });
    setFeedback(`Papel de @${target.username} atualizado para ${role}.`);
    await loadData();
  }

  async function handleReviewRequest(reqId: string, decision: 'approved' | 'rejected') {
    await apiFetch(`/api/iam/role-requests/${reqId}/review`, {
      method: 'POST',
      json: { decision },
    });
    setFeedback(
      decision === 'approved'
        ? 'Solicitação aprovada! Usuário promovido a admin.'
        : 'Solicitação recusada.'
    );
    await loadData();
  }

  async function handleConfirmResetPassword(e: React.FormEvent) {
    e.preventDefault();
    if (!resetTarget) return;
    await apiFetch(`/api/iam/users/${resetTarget.id}/reset-password`, {
      method: 'POST',
      json: { temporaryPassword: tempPassword },
    });
    setFeedback(`Senha temporária definida para @${resetTarget.username}.`);
    setResetTarget(null);
    setTempPassword('');
    await loadData();
  }

  const pendingRequestsCount = requests.filter((r) => r.status === 'pending').length;

  return (
    <AppShell
      title="Painel Administrativo IAM"
      subtitle="Gestão local de contas, aprovações de privilégio e trilha de auditoria"
      actions={
        <span
          className="px-3 py-1 rounded-full text-xs font-bold border"
          style={{
            background: 'var(--accent-amber-soft)',
            borderColor: 'var(--accent-amber)',
            color: 'var(--accent-amber)',
          }}
        >
          {user?.platformRole}
        </span>
      }
    >
      {feedback && (
        <div
          className="px-4 py-2.5 rounded-xl border text-xs font-semibold flex items-center gap-2"
          style={{
            background: 'var(--bg-surface)',
            borderColor: 'var(--status-ok)',
            color: 'var(--status-ok)',
          }}
        >
          <Check size={14} aria-hidden="true" />
          <span>{feedback}</span>
        </div>
      )}

      {/* Accessible Single-Row Scrollable Tabs */}
      <div className="rpg-tablist" role="tablist" aria-label="Abas do Painel IAM">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'users'}
          onClick={() => setTab('users')}
          className="rpg-tab"
        >
          <span>Usuários ({users.length})</span>
        </button>

        {isSuperAdmin && (
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'requests'}
            onClick={() => setTab('requests')}
            className="rpg-tab"
          >
            <span>Solicitações para Admin ({pendingRequestsCount})</span>
          </button>
        )}

        <button
          type="button"
          role="tab"
          aria-selected={tab === 'audit'}
          onClick={() => setTab('audit')}
          className="rpg-tab"
        >
          <span>Auditoria IAM ({audits.length})</span>
        </button>
      </div>

      {/* Tab 1: Users */}
      {tab === 'users' && (
        <section className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="relative flex-1 min-w-60 max-w-md">
              <Search
                size={15}
                aria-hidden="true"
                className="absolute left-3.5 top-1/2 -translate-y-1/2"
                style={{ color: 'var(--fg-muted)' }}
              />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Buscar por nome, @usuário ou e-mail..."
                className="w-full pl-9 pr-3.5 py-2 rounded-xl border text-xs"
                style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
              />
            </div>
          </div>

          {/* Responsive Cards on Mobile / Full Table-Grid on Wide Monitors */}
          <div className="flex flex-col gap-2.5">
            {users.map((u) => {
              const canManageTarget =
                u.id !== user?.id &&
                u.platformRole !== 'super_admin' &&
                (isSuperAdmin || u.platformRole === 'user');

              return (
                <div
                  key={u.id}
                  className="rounded-2xl border p-4 flex flex-col md:flex-row md:items-center justify-between gap-3 text-xs"
                  style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
                >
                  <div className="flex flex-wrap items-center gap-3 min-w-0">
                    <div
                      className="w-10 h-10 rounded-xl border flex items-center justify-center font-display font-bold shrink-0"
                      style={{
                        background: 'var(--bg-elevated)',
                        borderColor: 'var(--border-strong)',
                        color: 'var(--accent-amber)',
                      }}
                    >
                      {u.displayName.slice(0, 2).toUpperCase()}
                    </div>

                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <strong className="text-sm">{u.displayName}</strong>
                        <span className="font-mono-tabular" style={{ color: 'var(--fg-muted)' }}>
                          @{u.username}
                        </span>
                        <span
                          className="px-2 py-0.5 rounded-full font-semibold border"
                          style={{
                            background: 'var(--bg-elevated)',
                            borderColor: 'var(--border-strong)',
                          }}
                        >
                          {u.platformRole}
                        </span>
                        <span
                          className="px-2 py-0.5 rounded-full font-bold"
                          style={{
                            color:
                              u.status === 'active' ? 'var(--status-ok)' : 'var(--status-err)',
                          }}
                        >
                          ● {u.status}
                        </span>
                      </div>
                      <div style={{ color: 'var(--fg-muted)' }}>{u.email}</div>
                    </div>
                  </div>

                  {canManageTarget && (
                    <div className="flex flex-wrap items-center gap-2">
                      {isSuperAdmin && (
                        <button
                          type="button"
                          onClick={() =>
                            void handleChangeRole(
                              u,
                              u.platformRole === 'admin' ? 'user' : 'admin'
                            )
                          }
                          className="px-3 py-1.5 rounded-xl border font-semibold flex items-center gap-1.5 cursor-pointer"
                          style={{
                            background: 'var(--bg-elevated)',
                            borderColor: 'var(--border-subtle)',
                          }}
                        >
                          <ShieldCheck size={14} aria-hidden="true" />
                          <span>
                            {u.platformRole === 'admin' ? 'Rebaixar p/ user' : 'Promover a Admin'}
                          </span>
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() => {
                          setResetTarget(u);
                          setTempPassword('');
                        }}
                        className="px-3 py-1.5 rounded-xl border font-semibold flex items-center gap-1.5 cursor-pointer"
                        style={{
                          background: 'var(--bg-elevated)',
                          borderColor: 'var(--border-subtle)',
                        }}
                      >
                        <KeyRound size={14} aria-hidden="true" />
                        <span>Resetar Senha</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => void handleToggleStatus(u)}
                        className="px-3 py-1.5 rounded-xl border font-semibold flex items-center gap-1.5 cursor-pointer"
                        style={{
                          background: 'var(--bg-elevated)',
                          borderColor: 'var(--border-subtle)',
                          color:
                            u.status === 'active' ? 'var(--status-err)' : 'var(--status-ok)',
                        }}
                      >
                        {u.status === 'active' ? (
                          <>
                            <UserX size={14} aria-hidden="true" />
                            <span>Suspender</span>
                          </>
                        ) : (
                          <>
                            <UserCheck size={14} aria-hidden="true" />
                            <span>Reativar</span>
                          </>
                        )}
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Tab 2: Role Requests (super_admin) */}
      {tab === 'requests' && isSuperAdmin && (
        <section className="cq-cards-grid">
          {requests.length === 0 ? (
            <p className="text-xs" style={{ color: 'var(--fg-muted)' }}>
              Nenhuma solicitação de papel registrada até o momento.
            </p>
          ) : (
            requests.map((r) => (
              <div
                key={r.id}
                className="rounded-2xl border p-4 flex flex-col gap-3 text-xs"
                style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
              >
                <div className="flex items-center justify-between">
                  <div>
                    <strong className="text-sm">{r.requesterDisplayName}</strong>
                    <div className="font-mono-tabular" style={{ color: 'var(--fg-muted)' }}>
                      @{r.requesterUsername} → admin
                    </div>
                  </div>
                  <span className="uppercase font-bold" style={{
                    color:
                      r.status === 'approved'
                        ? 'var(--status-ok)'
                        : r.status === 'rejected'
                          ? 'var(--status-err)'
                          : 'var(--status-warn)',
                  }}>
                    {r.status}
                  </span>
                </div>

                <p
                  className="m-0 p-3 rounded-xl border"
                  style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                >
                  &ldquo;{r.justification}&rdquo;
                </p>

                {r.status === 'pending' && (
                  <div className="flex gap-2 mt-auto">
                    <button
                      type="button"
                      onClick={() => void handleReviewRequest(r.id, 'approved')}
                      className="flex-1 py-2 px-3 rounded-xl font-bold cursor-pointer"
                      style={{
                        background: 'var(--accent-amber)',
                        color: 'var(--accent-amber-fg)',
                      }}
                    >
                      Aprovar Admin
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleReviewRequest(r.id, 'rejected')}
                      className="flex-1 py-2 px-3 rounded-xl border font-semibold cursor-pointer"
                      style={{
                        background: 'var(--bg-elevated)',
                        borderColor: 'var(--border-subtle)',
                      }}
                    >
                      Recusar
                    </button>
                  </div>
                )}
              </div>
            ))
          )}
        </section>
      )}

      {/* Tab 3: Audit Logs */}
      {tab === 'audit' && (
        <section
          className="rounded-2xl border p-4 flex flex-col gap-2 text-xs"
          style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
        >
          {audits.map((log) => (
            <div
              key={log.id}
              className="p-3 rounded-xl border flex flex-wrap items-center justify-between gap-2"
              style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
            >
              <div>
                <strong>@{log.actorUsername ?? 'sistema'}</strong> executou{' '}
                <code className="font-mono-tabular" style={{ color: 'var(--accent-amber)' }}>
                  {log.action}
                </code>
                {log.targetUsername && (
                  <>
                    {' '}
                    sobre <strong>@{log.targetUsername}</strong>
                  </>
                )}
              </div>
              <span className="font-mono-tabular" style={{ color: 'var(--fg-muted)' }}>
                {new Date(log.createdAt).toLocaleString('pt-BR')}
              </span>
            </div>
          ))}
        </section>
      )}

      {/* Dialog: Temporary Password Reset */}
      <LightDismissDialog
        open={Boolean(resetTarget)}
        onClose={() => setResetTarget(null)}
        title={`Redefinir Senha: @${resetTarget?.username ?? ''}`}
        subtitle="O usuário será solicitado a cadastrar uma nova senha pessoal no próximo acesso."
      >
        <form onSubmit={(e) => void handleConfirmResetPassword(e)} className="flex flex-col gap-3 text-xs">
          <label className="flex flex-col gap-1">
            <span>Nova Senha Temporária</span>
            <input
              required
              minLength={6}
              placeholder="Ex: mesa2026"
              value={tempPassword}
              onChange={(e) => setTempPassword(e.target.value)}
              className="px-3 py-2.5 rounded-xl border font-mono-tabular"
              style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
            />
          </label>
          <button
            type="submit"
            className="py-2.5 px-4 rounded-xl font-bold cursor-pointer"
            style={{ background: 'var(--accent-amber)', color: 'var(--accent-amber-fg)' }}
          >
            Definir Senha Temporária
          </button>
        </form>
      </LightDismissDialog>
    </AppShell>
  );
}
