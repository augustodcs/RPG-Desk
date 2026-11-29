import React, { useState } from 'react';
import { ShieldCheck, Sparkles, Wifi } from 'lucide-react';
import type { UserProfile } from '@shared/etapa1-types.ts';
import { RpgDeskLogo } from '../components/icons/RpgIcons.tsx';
import { useAuth } from '../context/AuthContext.tsx';
import { apiFetch } from '../lib/api.ts';

export function AuthPage() {
  const { needsBootstrap, serviceStatus, setSessionUser, refreshAuth } = useAuth();
  const [mode, setMode] = useState<'login' | 'register'>('login');

  const [identifier, setIdentifier] = useState('');
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);

    try {
      if (needsBootstrap) {
        const res = await apiFetch<{ user: UserProfile; token: string }>(
          '/api/auth/bootstrap',
          {
            method: 'POST',
            json: { username, email, displayName, password },
          }
        );
        setSessionUser(res.user, res.token);
        await refreshAuth();
        return;
      }

      if (mode === 'login') {
        const res = await apiFetch<{ user: UserProfile; token: string }>(
          '/api/auth/login',
          {
            method: 'POST',
            json: { identifier, password },
          }
        );
        setSessionUser(res.user, res.token);
        await refreshAuth();
      } else {
        const res = await apiFetch<{ user: UserProfile; token: string }>(
          '/api/auth/register',
          {
            method: 'POST',
            json: { username, email, displayName, password },
          }
        );
        setSessionUser(res.user, res.token);
        await refreshAuth();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha na autenticação.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="min-h-dvh w-full grid grid-cols-1 lg:grid-cols-12">
      {/* Left Hero Panel (Visible on Desktop Monitors, Compact Header on Mobile) */}
      <section
        className="lg:col-span-7 p-6 sm:p-10 lg:p-14 flex flex-col justify-between gap-6 border-b lg:border-b-0 lg:border-r"
        style={{
          background:
            'radial-gradient(circle at 15% 20%, var(--accent-amber-soft), transparent 60%), var(--bg-surface)',
          borderColor: 'var(--border-subtle)',
        }}
      >
        <div className="flex items-center gap-3.5">
          <RpgDeskLogo size={52} />
          <div>
            <div className="font-display text-xl sm:text-2xl font-bold tracking-wider">
              RPG DESK
            </div>
            <div className="text-xs" style={{ color: 'var(--fg-muted)' }}>
              Plataforma Local Multiusuário • Rede Wi-Fi LAN
            </div>
          </div>
        </div>

        <div className="my-auto max-w-2xl flex flex-col gap-4">
          <div
            className="inline-flex items-center gap-2 text-xs font-bold uppercase tracking-widest w-fit px-3 py-1 rounded-full border"
            style={{
              background: 'var(--accent-amber-soft)',
              borderColor: 'var(--accent-amber)',
              color: 'var(--accent-amber)',
            }}
          >
            <Sparkles size={13} aria-hidden="true" />
            <span>Identidade 100% Local &amp; Anti-Trapaça</span>
          </div>

          <h1 className="font-display text-2xl sm:text-4xl font-bold m-0 leading-tight">
            {needsBootstrap
              ? 'Configure sua Conta Inicial (Super Admin) deste Servidor'
              : 'Entre na Mesa pela Rede Wi-Fi'}
          </h1>

          <p className="text-sm sm:text-base m-0 leading-relaxed" style={{ color: 'var(--fg-secondary)' }}>
            {needsBootstrap
              ? 'Como este é o primeiro acesso ao banco local no seu Windows 11, crie abaixo a conta principal de administração da plataforma (super_admin). Todos os próximos cadastros feitos pelos jogadores na Wi-Fi nascerão automaticamente como usuários comuns (user).'
              : 'Sem login externo e sem depender de internet: suas campanhas, fichas dinâmicas Old Dragon e inventários rodam diretamente no servidor local da mesa.'}
          </p>
        </div>

        <div className="hidden sm:flex flex-wrap items-center gap-3 text-xs" style={{ color: 'var(--fg-muted)' }}>
          <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border" style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-elevated)' }}>
            <Wifi size={14} style={{ color: 'var(--status-ok)' }} aria-hidden="true" />
            <span>{serviceStatus?.primaryLanUrl ?? window.location.origin}</span>
          </span>
          <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border" style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-elevated)' }}>
            <ShieldCheck size={14} style={{ color: 'var(--accent-amber)' }} aria-hidden="true" />
            <span>Sessões Criptografadas Locais</span>
          </span>
        </div>
      </section>

      {/* Right Form Panel */}
      <section className="lg:col-span-5 p-5 sm:p-10 flex items-center justify-center">
        <div
          className="w-full max-w-md rounded-2xl border p-6 sm:p-8 flex flex-col gap-5"
          style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-strong)' }}
        >
          {needsBootstrap ? (
            <div>
              <h2 className="font-display text-lg font-bold m-0">
                Primeiro Acesso — Super Admin
              </h2>
              <p className="text-xs m-0 mt-1" style={{ color: 'var(--fg-muted)' }}>
                Esta conta poderá aprovar administradores no Painel IAM e criar campanhas.
              </p>
            </div>
          ) : (
            <div className="rpg-tablist" role="tablist" aria-label="Modo de acesso">
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'login'}
                onClick={() => {
                  setMode('login');
                  setError(null);
                }}
                className="rpg-tab flex-1 justify-center"
              >
                Entrar
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'register'}
                onClick={() => {
                  setMode('register');
                  setError(null);
                }}
                className="rpg-tab flex-1 justify-center"
              >
                Criar Conta Local
              </button>
            </div>
          )}

          <form onSubmit={(e) => void handleSubmit(e)} className="flex flex-col gap-3.5 text-xs">
            {!needsBootstrap && mode === 'login' ? (
              <label className="flex flex-col gap-1.5">
                <span className="font-semibold" style={{ color: 'var(--fg-secondary)' }}>
                  Usuário ou E-mail
                </span>
                <input
                  required
                  autoComplete="username"
                  placeholder="ex: daniel_mestre ou elrond@mesa.local"
                  value={identifier}
                  onChange={(e) => setIdentifier(e.target.value)}
                  className="px-3.5 py-2.5 rounded-xl border"
                  style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
                />
              </label>
            ) : (
              <>
                <label className="flex flex-col gap-1.5">
                  <span className="font-semibold" style={{ color: 'var(--fg-secondary)' }}>
                    Nome de Exibição na Mesa
                  </span>
                  <input
                    required
                    placeholder="ex: Daniel (Mestre) ou Lucas"
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    className="px-3.5 py-2.5 rounded-xl border"
                    style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
                  />
                </label>

                <label className="flex flex-col gap-1.5">
                  <span className="font-semibold" style={{ color: 'var(--fg-secondary)' }}>
                    Nome de Usuário (@username)
                  </span>
                  <input
                    required
                    autoComplete="username"
                    placeholder="ex: daniel_mestre"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    className="px-3.5 py-2.5 rounded-xl border font-mono-tabular"
                    style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
                  />
                </label>

                <label className="flex flex-col gap-1.5">
                  <span className="font-semibold" style={{ color: 'var(--fg-secondary)' }}>
                    E-mail Local
                  </span>
                  <input
                    required
                    type="email"
                    autoComplete="email"
                    placeholder="ex: daniel@rpgdesk.local"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    className="px-3.5 py-2.5 rounded-xl border"
                    style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
                  />
                </label>
              </>
            )}

            <label className="flex flex-col gap-1.5">
              <span className="font-semibold" style={{ color: 'var(--fg-secondary)' }}>
                Senha
              </span>
              <input
                required
                type="password"
                minLength={6}
                autoComplete={mode === 'login' && !needsBootstrap ? 'current-password' : 'new-password'}
                placeholder="Mínimo de 6 caracteres"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="px-3.5 py-2.5 rounded-xl border"
                style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
              />
            </label>

            {error && (
              <div
                role="alert"
                className="p-3 rounded-xl border text-xs font-semibold"
                style={{
                  background: 'rgba(239, 68, 68, 0.12)',
                  borderColor: 'var(--status-err)',
                  color: 'var(--status-err)',
                }}
              >
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="mt-1 py-3 px-4 rounded-xl text-sm font-bold cursor-pointer hover:opacity-90 disabled:opacity-50"
              style={{
                background: 'var(--accent-amber)',
                color: 'var(--accent-amber-fg)',
              }}
            >
              {submitting
                ? 'Processando...'
                : needsBootstrap
                  ? 'Criar Super Admin e Iniciar'
                  : mode === 'login'
                    ? 'Entrar no RPG Desk'
                    : 'Criar Conta Local (user)'}
            </button>
          </form>
        </div>
      </section>
    </div>
  );
}
