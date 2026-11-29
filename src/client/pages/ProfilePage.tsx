import React, { useEffect, useState } from 'react';
import { Camera, KeyRound, ShieldAlert, ShieldCheck } from 'lucide-react';
import type { IamRoleRequest, UserProfile } from '@shared/etapa1-types.js';
import { AppShell } from '../components/AppShell.tsx';
import { useAuth } from '../context/AuthContext.tsx';
import { apiFetch, uploadMediaFile } from '../lib/api.ts';

export function ProfilePage() {
  const { user, setSessionUser, refreshAuth } = useAuth();

  const [displayName, setDisplayName] = useState(user?.displayName ?? '');
  const [avatarUrl, setAvatarUrl] = useState<string | null>(user?.avatarUrl ?? null);
  const [profileMsg, setProfileMsg] = useState<string | null>(null);

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [pwdMsg, setPwdMsg] = useState<string | null>(null);
  const [pwdErr, setPwdErr] = useState<string | null>(null);

  const [justification, setJustification] = useState('');
  const [myRequests, setMyRequests] = useState<IamRoleRequest[]>([]);
  const [reqMsg, setReqMsg] = useState<string | null>(null);

  useEffect(() => {
    setDisplayName(user?.displayName ?? '');
    setAvatarUrl(user?.avatarUrl ?? null);
    void apiFetch<IamRoleRequest[]>('/api/iam/my-role-requests')
      .then(setMyRequests)
      .catch(() => {});
  }, [user]);

  async function handleSaveProfile(e: React.FormEvent) {
    e.preventDefault();
    setProfileMsg(null);
    const res = await apiFetch<{ user: UserProfile }>('/api/auth/profile', {
      method: 'PATCH',
      json: { displayName, avatarUrl },
    });
    setSessionUser(res.user);
    setProfileMsg('Perfil atualizado com sucesso!');
  }

  async function handleAvatarUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const url = await uploadMediaFile(file, 'global', 'avatar');
      setAvatarUrl(url);
      const res = await apiFetch<{ user: UserProfile }>('/api/auth/profile', {
        method: 'PATCH',
        json: { avatarUrl: url },
      });
      setSessionUser(res.user);
      setProfileMsg('Avatar otimizado em WebP e salvo!');
    } catch (err) {
      setProfileMsg(err instanceof Error ? err.message : 'Erro no upload.');
    }
  }

  async function handleChangePassword(e: React.FormEvent) {
    e.preventDefault();
    setPwdMsg(null);
    setPwdErr(null);
    try {
      await apiFetch('/api/auth/change-password', {
        method: 'POST',
        json: { currentPassword, newPassword },
      });
      setCurrentPassword('');
      setNewPassword('');
      setPwdMsg('Senha atualizada com sucesso!');
      await refreshAuth();
    } catch (err) {
      setPwdErr(err instanceof Error ? err.message : 'Erro ao alterar senha.');
    }
  }

  async function handleRequestAdmin(e: React.FormEvent) {
    e.preventDefault();
    setReqMsg(null);
    try {
      await apiFetch('/api/iam/role-requests', {
        method: 'POST',
        json: { justification },
      });
      setJustification('');
      setReqMsg('Solicitação enviada para aprovação do super_admin!');
      const list = await apiFetch<IamRoleRequest[]>('/api/iam/my-role-requests');
      setMyRequests(list);
    } catch (err) {
      setReqMsg(err instanceof Error ? err.message : 'Erro ao solicitar papel.');
    }
  }

  return (
    <AppShell
      title="Meu Perfil &amp; Credenciais"
      subtitle="Gerencie sua identidade na mesa, senha local e permissões da plataforma"
    >
      {user?.mustChangePassword && (
        <div
          role="alert"
          className="rounded-2xl border p-4 flex items-center gap-3 text-xs font-semibold"
          style={{
            background: 'var(--accent-amber-soft)',
            borderColor: 'var(--accent-amber)',
            color: 'var(--accent-amber)',
          }}
        >
          <ShieldAlert size={18} aria-hidden="true" />
          <span>
            Sua senha foi redefinida temporariamente por um administrador. Defina uma nova senha
            pessoal abaixo.
          </span>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        {/* Identity Card */}
        <section
          className="rounded-2xl border p-5 flex flex-col gap-4"
          style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
        >
          <div className="flex items-center gap-4">
            <div className="relative shrink-0">
              {avatarUrl ? (
                <img
                  src={avatarUrl}
                  alt={user?.displayName}
                  className="w-16 h-16 rounded-2xl object-cover border"
                  style={{ borderColor: 'var(--border-strong)' }}
                />
              ) : (
                <div
                  className="w-16 h-16 rounded-2xl border flex items-center justify-center font-display font-bold text-xl"
                  style={{
                    background: 'var(--bg-elevated)',
                    borderColor: 'var(--border-strong)',
                    color: 'var(--accent-amber)',
                  }}
                >
                  {user?.displayName.slice(0, 2).toUpperCase()}
                </div>
              )}
              <label
                title="Enviar imagem de avatar"
                className="absolute -bottom-1.5 -right-1.5 p-1.5 rounded-lg border cursor-pointer"
                style={{
                  background: 'var(--accent-amber)',
                  borderColor: 'var(--accent-amber)',
                  color: 'var(--accent-amber-fg)',
                }}
              >
                <Camera size={13} aria-hidden="true" />
                <span className="sr-only">Alterar foto de avatar</span>
                <input
                  type="file"
                  accept="image/*"
                  onChange={(e) => void handleAvatarUpload(e)}
                  className="hidden"
                />
              </label>
            </div>

            <div className="min-w-0">
              <div className="font-display font-bold text-base truncate">{user?.displayName}</div>
              <div className="font-mono-tabular text-xs" style={{ color: 'var(--fg-muted)' }}>
                @{user?.username}
              </div>
              <span
                className="inline-block mt-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-bold border"
                style={{
                  background: 'var(--accent-amber-soft)',
                  borderColor: 'var(--accent-amber)',
                  color: 'var(--accent-amber)',
                }}
              >
                Papel na Plataforma: {user?.platformRole}
              </span>
            </div>
          </div>

          <form onSubmit={(e) => void handleSaveProfile(e)} className="flex flex-col gap-3 text-xs">
            <label className="flex flex-col gap-1">
              <span style={{ color: 'var(--fg-secondary)' }}>Nome de Exibição</span>
              <input
                required
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                className="px-3 py-2 rounded-xl border"
                style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
              />
            </label>

            {profileMsg && (
              <div className="font-semibold" style={{ color: 'var(--status-ok)' }}>
                {profileMsg}
              </div>
            )}

            <button
              type="submit"
              className="py-2.5 px-4 rounded-xl font-bold cursor-pointer"
              style={{ background: 'var(--accent-amber)', color: 'var(--accent-amber-fg)' }}
            >
              Salvar Perfil
            </button>
          </form>
        </section>

        {/* Change Password */}
        <section
          className="rounded-2xl border p-5 flex flex-col gap-4"
          style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
        >
          <div className="flex items-center gap-2">
            <KeyRound size={17} style={{ color: 'var(--accent-amber)' }} aria-hidden="true" />
            <h2 className="font-display text-base font-bold m-0">Alterar Senha Local</h2>
          </div>

          <form onSubmit={(e) => void handleChangePassword(e)} className="flex flex-col gap-3 text-xs">
            <label className="flex flex-col gap-1">
              <span style={{ color: 'var(--fg-secondary)' }}>Senha Atual</span>
              <input
                required
                type="password"
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                className="px-3 py-2 rounded-xl border"
                style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
              />
            </label>

            <label className="flex flex-col gap-1">
              <span style={{ color: 'var(--fg-secondary)' }}>Nova Senha (mín. 6 caracteres)</span>
              <input
                required
                minLength={6}
                type="password"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                className="px-3 py-2 rounded-xl border"
                style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
              />
            </label>

            {pwdErr && <div style={{ color: 'var(--status-err)' }}>{pwdErr}</div>}
            {pwdMsg && <div style={{ color: 'var(--status-ok)' }}>{pwdMsg}</div>}

            <button
              type="submit"
              className="py-2.5 px-4 rounded-xl border font-bold cursor-pointer mt-auto"
              style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-strong)' }}
            >
              Atualizar Senha
            </button>
          </form>
        </section>

        {/* IAM Admin Role Request (`user` -> `admin`) */}
        <section
          className="rounded-2xl border p-5 flex flex-col gap-4"
          style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
        >
          <div className="flex items-center gap-2">
            <ShieldCheck size={17} style={{ color: 'var(--accent-amber)' }} aria-hidden="true" />
            <h2 className="font-display text-base font-bold m-0">Acesso Administrativo (IAM)</h2>
          </div>

          {user?.platformRole !== 'user' ? (
            <p className="text-xs m-0 leading-relaxed" style={{ color: 'var(--fg-secondary)' }}>
              Sua conta já possui papel administrativo (<strong>{user?.platformRole}</strong>) com
              acesso ao Painel IAM na barra de navegação.
            </p>
          ) : (
            <form onSubmit={(e) => void handleRequestAdmin(e)} className="flex flex-col gap-3 text-xs">
              <p className="m-0 leading-relaxed" style={{ color: 'var(--fg-secondary)' }}>
                Como usuário comum (<code>user</code>), você já pode criar campanhas, mestrar e
                jogar livremente. Solicite o papel <code>admin</code> apenas se precisar auxiliar na
                gestão de contas da plataforma.
              </p>

              <label className="flex flex-col gap-1">
                <span style={{ color: 'var(--fg-secondary)' }}>Justificativa para o Super Admin</span>
                <textarea
                  required
                  rows={3}
                  placeholder="Ex: Ajudo a gerenciar contas e redefinir senhas do grupo de sábado."
                  value={justification}
                  onChange={(e) => setJustification(e.target.value)}
                  className="px-3 py-2 rounded-xl border"
                  style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
                />
              </label>

              {reqMsg && <div className="font-semibold" style={{ color: 'var(--accent-amber)' }}>{reqMsg}</div>}

              <button
                type="submit"
                className="py-2.5 px-4 rounded-xl border font-bold cursor-pointer"
                style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-strong)' }}
              >
                Solicitar Acesso Admin
              </button>
            </form>
          )}

          {myRequests.length > 0 && (
            <div className="flex flex-col gap-2 pt-2 border-t text-xs" style={{ borderColor: 'var(--border-subtle)' }}>
              <span className="font-semibold">Histórico de Solicitações</span>
              {myRequests.map((r) => (
                <div
                  key={r.id}
                  className="p-2.5 rounded-xl border flex flex-col gap-1"
                  style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                >
                  <div className="flex justify-between">
                    <strong>Pedido para {r.requestedRole}</strong>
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
                  <div style={{ color: 'var(--fg-muted)' }}>{r.justification}</div>
                  {r.reviewNotes && (
                    <div style={{ color: 'var(--fg-secondary)' }}>Nota: {r.reviewNotes}</div>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </AppShell>
  );
}
