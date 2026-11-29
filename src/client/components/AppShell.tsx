import React, { useId, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import {
  BookOpen,
  Check,
  Compass,
  Copy,
  LogOut,
  Menu,
  Palette,
  PanelLeftClose,
  PanelLeftOpen,
  QrCode,
  ShieldCheck,
  UserCircle,
  Users,
} from 'lucide-react';
import type { GraphicsProfile } from '@shared/types.ts';
import { useAuth } from '../context/AuthContext.tsx';
import { useColorSchemePreference, type ColorSchemePreference } from '../lib/theme.ts';
import { RpgDeskLogo } from './icons/RpgIcons.tsx';
import { LightDismissDialog } from './LightDismissDialog.tsx';
import { MobileNavDrawer } from './MobileNavDrawer.tsx';

interface AppShellProps {
  title: string;
  subtitle?: string;
  actions?: React.ReactNode;
  children: React.ReactNode;
}

export function AppShell({ title, subtitle, actions, children }: AppShellProps) {
  const { user, pendingInvitesCount, serviceStatus, logout } = useAuth();
  const location = useLocation();
  const { preference, setPreference, systemIsDark } = useColorSchemePreference();

  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);
  const [qrModalOpen, setQrModalOpen] = useState(false);
  const [appearanceOpen, setAppearanceOpen] = useState(false);
  const [graphicsProfile, setGraphicsProfile] = useState<GraphicsProfile>('ultra_gpu');
  const [copiedUrl, setCopiedUrl] = useState(false);

  const drawerId = useId();

  const isAdmin =
    user?.platformRole === 'admin' || user?.platformRole === 'super_admin';

  const navItems = [
    {
      to: '/campaigns',
      label: 'Campanhas',
      icon: Compass,
      badge: pendingInvitesCount > 0 ? pendingInvitesCount : undefined,
      matchPrefix: ['/campaigns', '/adventures'],
    },
    {
      to: '/templates',
      label: 'Moldes & Regras',
      icon: BookOpen,
      matchPrefix: ['/templates'],
    },
    ...(isAdmin
      ? [
          {
            to: '/admin/iam',
            label: 'Painel IAM',
            icon: ShieldCheck,
            matchPrefix: ['/admin/iam'],
          },
        ]
      : []),
    {
      to: '/perfil',
      label: 'Meu Perfil',
      icon: UserCircle,
      badge: user?.mustChangePassword ? '!' : undefined,
      matchPrefix: ['/perfil'],
    },
  ];

  const isActiveRoute = (prefixes: string[]) =>
    prefixes.some((p) => location.pathname === p || location.pathname.startsWith(`${p}/`));

  const activeTableCount = (serviceStatus?.connectedDevices ?? []).filter(
    (d) => d.deviceType !== 'console'
  ).length;

  return (
    <div className="min-h-dvh w-full flex flex-col lg:flex-row">
      {/* Desktop Adaptive Left Sidebar (Hidden on Mobile) */}
      <aside
        className="hidden lg:flex flex-col shrink-0 border-r sticky top-0 h-dvh transition-[width] duration-200"
        style={{
          width: sidebarCollapsed ? '72px' : '248px',
          background: 'var(--bg-surface)',
          borderColor: 'var(--border-subtle)',
        }}
      >
        <div
          className="p-3.5 border-b flex items-center justify-between gap-2"
          style={{ borderColor: 'var(--border-subtle)' }}
        >
          <Link
            to="/campaigns"
            className="flex items-center gap-2.5 no-underline min-w-0"
            style={{ color: 'var(--fg-primary)' }}
          >
            <RpgDeskLogo size={36} className="shrink-0" />
            {!sidebarCollapsed && (
              <div className="min-w-0">
                <div className="font-display font-bold text-sm tracking-wider truncate">
                  RPG DESK
                </div>
                <div className="text-[11px] truncate" style={{ color: 'var(--fg-muted)' }}>
                  @{user?.username}
                </div>
              </div>
            )}
          </Link>

          <button
            type="button"
            onClick={() => setSidebarCollapsed((c) => !c)}
            aria-label={sidebarCollapsed ? 'Expandir barra lateral' : 'Recolher barra lateral'}
            title={sidebarCollapsed ? 'Expandir menu' : 'Recolher menu para ampliar a tela'}
            className="p-1.5 rounded-lg border cursor-pointer hover:opacity-85 shrink-0"
            style={{
              background: 'var(--bg-elevated)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--fg-secondary)',
            }}
          >
            {sidebarCollapsed ? (
              <PanelLeftOpen size={15} aria-hidden="true" />
            ) : (
              <PanelLeftClose size={15} aria-hidden="true" />
            )}
          </button>
        </div>

        <nav aria-label="Navegação principal" className="flex-1 p-2.5 flex flex-col gap-1.5 overflow-y-auto">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = isActiveRoute(item.matchPrefix);
            return (
              <Link
                key={item.to}
                to={item.to}
                aria-current={active ? 'page' : undefined}
                title={sidebarCollapsed ? item.label : undefined}
                className="px-3 py-2.5 rounded-xl flex items-center justify-between gap-2.5 text-xs font-semibold no-underline transition-colors"
                style={{
                  background: active ? 'var(--accent-amber-soft)' : 'transparent',
                  color: active ? 'var(--accent-amber)' : 'var(--fg-secondary)',
                  border: active ? '1px solid var(--accent-amber)' : '1px solid transparent',
                }}
              >
                <span className="flex items-center gap-2.5 min-w-0">
                  <Icon size={17} aria-hidden="true" className="shrink-0" />
                  {!sidebarCollapsed && <span className="truncate">{item.label}</span>}
                </span>
                {!sidebarCollapsed && item.badge !== undefined && (
                  <span
                    className="px-1.5 py-0.5 rounded-full text-[10px] font-bold font-mono-tabular"
                    style={{
                      background: 'var(--accent-amber)',
                      color: 'var(--accent-amber-fg)',
                    }}
                  >
                    {item.badge}
                  </span>
                )}
              </Link>
            );
          })}
        </nav>

        <div
          className="p-2.5 border-t flex flex-col gap-1.5"
          style={{ borderColor: 'var(--border-subtle)' }}
        >
          <button
            type="button"
            onClick={() => setQrModalOpen(true)}
            title="Conectar celulares na mesma Wi-Fi"
            className="px-3 py-2 rounded-xl border text-xs font-semibold flex items-center gap-2.5 cursor-pointer hover:opacity-85 w-full"
            style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
          >
            <QrCode size={16} style={{ color: 'var(--accent-amber)' }} aria-hidden="true" />
            {!sidebarCollapsed && <span>Wi-Fi &amp; QR Code</span>}
          </button>

          <button
            type="button"
            onClick={() => setAppearanceOpen(true)}
            title="Aparência e perfil gráfico"
            className="px-3 py-2 rounded-xl border text-xs font-semibold flex items-center gap-2.5 cursor-pointer hover:opacity-85 w-full"
            style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
          >
            <Palette size={16} style={{ color: 'var(--accent-amber)' }} aria-hidden="true" />
            {!sidebarCollapsed && <span>Aparência &amp; GPU</span>}
          </button>

          <button
            type="button"
            onClick={() => void logout()}
            title="Sair da conta"
            className="px-3 py-2 rounded-xl border text-xs font-semibold flex items-center gap-2.5 cursor-pointer hover:opacity-85 w-full"
            style={{
              background: 'transparent',
              borderColor: 'var(--border-subtle)',
              color: 'var(--fg-muted)',
            }}
          >
            <LogOut size={16} aria-hidden="true" />
            {!sidebarCollapsed && <span>Sair ({user?.displayName})</span>}
          </button>
        </div>
      </aside>

      {/* Main Fluid Monitor / Mobile Area */}
      <div className="flex-1 min-w-0 flex flex-col pb-20 lg:pb-0">
        {/* Adaptive Top Header */}
        <header
          className="sticky top-0 z-20 border-b px-3.5 sm:px-6 py-3 flex flex-wrap items-center justify-between gap-3 backdrop-blur-md"
          style={{
            background: 'color-mix(in srgb, var(--bg-surface) 92%, transparent)',
            borderColor: 'var(--border-subtle)',
            paddingTop: 'max(0.75rem, env(safe-area-inset-top, 0px))',
          }}
        >
          <div className="flex items-center gap-2.5 min-w-0">
            {/* Mobile Drawer Trigger */}
            <button
              type="button"
              onClick={() => setMobileDrawerOpen(true)}
              aria-label="Abrir menu lateral"
              aria-expanded={mobileDrawerOpen}
              aria-controls={drawerId}
              className="lg:hidden p-2 rounded-xl border cursor-pointer shrink-0"
              style={{
                background: 'var(--bg-elevated)',
                borderColor: 'var(--border-subtle)',
              }}
            >
              <Menu size={18} aria-hidden="true" />
            </button>

            <div className="min-w-0">
              <h1 className="font-display text-base sm:text-xl font-bold m-0 leading-snug">
                {title}
              </h1>
              {subtitle && (
                <p className="text-xs m-0 mt-0.5 hidden sm:block" style={{ color: 'var(--fg-muted)' }}>
                  {subtitle}
                </p>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {actions}

            <button
              type="button"
              onClick={() => setQrModalOpen(true)}
              className="px-2.5 py-1.5 rounded-xl border text-xs font-semibold flex items-center gap-1.5 cursor-pointer hover:opacity-85"
              style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
            >
              <Users size={14} style={{ color: 'var(--accent-amber)' }} aria-hidden="true" />
              <span className="font-mono-tabular">{activeTableCount}</span>
              <span className="hidden sm:inline">online</span>
            </button>
          </div>
        </header>

        {/* Fluid Workspace Container (Expands gracefully to monitor size!) */}
        <main className="cq-panel flex-1 w-full px-3.5 sm:px-6 py-4 sm:py-6 flex flex-col gap-5">
          {children}
        </main>
      </div>

      {/* Mobile Fixed Bottom Navigation Bar (Ergonomic Thumb Navigation) */}
      <nav aria-label="Navegação inferior mobile" className="rpg-mobile-bottom-nav lg:hidden">
        <div
          className="grid gap-1"
          style={{ gridTemplateColumns: `repeat(${navItems.length}, minmax(0, 1fr))` }}
        >
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = isActiveRoute(item.matchPrefix);
            return (
              <Link
                key={item.to}
                to={item.to}
                aria-current={active ? 'page' : undefined}
                className="py-1.5 px-1 rounded-xl flex flex-col items-center justify-center gap-0.5 no-underline text-[11px] font-semibold relative"
                style={{
                  color: active ? 'var(--accent-amber)' : 'var(--fg-secondary)',
                  background: active ? 'var(--accent-amber-soft)' : 'transparent',
                }}
              >
                <Icon size={18} aria-hidden="true" />
                <span className="truncate max-w-full">{item.label}</span>
                {item.badge !== undefined && (
                  <span
                    className="absolute top-1 right-3 px-1.5 rounded-full text-[10px] font-bold"
                    style={{
                      background: 'var(--accent-amber)',
                      color: 'var(--accent-amber-fg)',
                    }}
                  >
                    {item.badge}
                  </span>
                )}
              </Link>
            );
          })}
        </div>
      </nav>

      {/* Mobile Swipeable Drawer (Secondary Controls & Profile Info) */}
      <MobileNavDrawer
        id={drawerId}
        open={mobileDrawerOpen}
        onClose={() => setMobileDrawerOpen(false)}
      >
        <div
          className="rounded-xl border p-3 flex items-center gap-3"
          style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
        >
          <RpgDeskLogo size={38} />
          <div className="min-w-0">
            <div className="font-bold text-sm truncate">{user?.displayName}</div>
            <div className="text-xs truncate" style={{ color: 'var(--fg-muted)' }}>
              @{user?.username} • {user?.platformRole}
            </div>
          </div>
        </div>

        <div className="flex flex-col gap-1.5 mt-2">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = isActiveRoute(item.matchPrefix);
            return (
              <Link
                key={item.to}
                to={item.to}
                className="px-3.5 py-3 rounded-xl flex items-center justify-between text-sm font-semibold no-underline"
                style={{
                  background: active ? 'var(--accent-amber-soft)' : 'transparent',
                  color: active ? 'var(--accent-amber)' : 'var(--fg-primary)',
                }}
              >
                <span className="flex items-center gap-3">
                  <Icon size={18} aria-hidden="true" />
                  <span>{item.label}</span>
                </span>
                {item.badge !== undefined && (
                  <span
                    className="px-2 py-0.5 rounded-full text-xs font-bold"
                    style={{
                      background: 'var(--accent-amber)',
                      color: 'var(--accent-amber-fg)',
                    }}
                  >
                    {item.badge}
                  </span>
                )}
              </Link>
            );
          })}
        </div>

        <div
          className="mt-auto pt-3 border-t flex flex-col gap-2"
          style={{ borderColor: 'var(--border-subtle)' }}
        >
          <button
            type="button"
            data-close-drawer="true"
            onClick={() => setQrModalOpen(true)}
            className="px-3.5 py-2.5 rounded-xl border text-sm font-semibold flex items-center gap-2.5 cursor-pointer"
            style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
          >
            <QrCode size={17} style={{ color: 'var(--accent-amber)' }} aria-hidden="true" />
            <span>QR Code da Rede Wi-Fi</span>
          </button>

          <button
            type="button"
            data-close-drawer="true"
            onClick={() => setAppearanceOpen(true)}
            className="px-3.5 py-2.5 rounded-xl border text-sm font-semibold flex items-center gap-2.5 cursor-pointer"
            style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
          >
            <Palette size={17} style={{ color: 'var(--accent-amber)' }} aria-hidden="true" />
            <span>Aparência &amp; Perfil GPU</span>
          </button>

          <button
            type="button"
            data-close-drawer="true"
            onClick={() => void logout()}
            className="px-3.5 py-2.5 rounded-xl border text-sm font-semibold flex items-center gap-2.5 cursor-pointer"
            style={{
              background: 'transparent',
              borderColor: 'var(--border-subtle)',
              color: 'var(--status-err)',
            }}
          >
            <LogOut size={17} aria-hidden="true" />
            <span>Sair da Conta</span>
          </button>
        </div>
      </MobileNavDrawer>

      {/* Dialog: Wi-Fi QR Code */}
      <LightDismissDialog
        open={qrModalOpen}
        onClose={() => setQrModalOpen(false)}
        title="Conectar Jogadores no Wi-Fi"
        subtitle="Qualquer celular ou notebook na mesma rede Wi-Fi acessa pelo QR Code ou link abaixo."
      >
        <div className="flex flex-col items-center gap-4">
          {serviceStatus?.qrCodeDataUrl && (
            <div
              className="p-3 rounded-2xl border"
              style={{ background: '#F6F3EC', borderColor: 'var(--border-strong)' }}
            >
              <img
                src={serviceStatus.qrCodeDataUrl}
                alt="QR Code Wi-Fi da Mesa"
                width={208}
                height={208}
                className="w-52 h-52 block"
              />
            </div>
          )}
          <div className="w-full flex items-center gap-2">
            <input
              readOnly
              value={serviceStatus?.primaryLanUrl ?? window.location.origin}
              aria-label="Endereço da mesa na rede Wi-Fi"
              className="flex-1 px-3 py-2 rounded-lg border font-mono-tabular text-xs font-bold"
              style={{
                background: 'var(--bg-inset)',
                borderColor: 'var(--border-strong)',
                color: 'var(--accent-amber)',
              }}
            />
            <button
              type="button"
              onClick={() => {
                void navigator.clipboard.writeText(
                  serviceStatus?.primaryLanUrl ?? window.location.origin
                );
                setCopiedUrl(true);
                setTimeout(() => setCopiedUrl(false), 2000);
              }}
              className="px-3.5 py-2 rounded-lg text-xs font-bold flex items-center gap-1.5 cursor-pointer"
              style={{
                background: 'var(--accent-amber)',
                color: 'var(--accent-amber-fg)',
              }}
            >
              {copiedUrl ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
              <span>{copiedUrl ? 'Copiado' : 'Copiar'}</span>
            </button>
          </div>
        </div>
      </LightDismissDialog>

      {/* Dialog: Appearance & GPU */}
      <LightDismissDialog
        open={appearanceOpen}
        onClose={() => setAppearanceOpen(false)}
        title="Aparência &amp; Perfil Gráfico"
        subtitle="Alterne entre Obsidiana e Pergaminho ou ajuste o perfil gráfico deste dispositivo."
      >
        <div className="flex flex-col gap-4 text-xs">
          <div className="flex flex-col gap-2">
            <span className="font-semibold">Esquema de Cores</span>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              {(
                [
                  {
                    id: 'system',
                    title: 'Sistema',
                    hint: systemIsDark ? 'Atual: Escuro' : 'Atual: Claro',
                  },
                  { id: 'dark', title: 'Obsidiana', hint: 'Luz de Tocha' },
                  { id: 'light', title: 'Pergaminho', hint: 'Modo Claro' },
                ] as { id: ColorSchemePreference; title: string; hint: string }[]
              ).map((opt) => {
                const active = preference === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setPreference(opt.id)}
                    className="p-3 rounded-xl border text-left cursor-pointer flex flex-col gap-0.5"
                    style={{
                      background: active ? 'var(--accent-amber-soft)' : 'var(--bg-elevated)',
                      borderColor: active ? 'var(--accent-amber)' : 'var(--border-subtle)',
                    }}
                  >
                    <strong style={{ color: active ? 'var(--accent-amber)' : 'var(--fg-primary)' }}>
                      {opt.title}
                    </strong>
                    <span className="text-[11px]" style={{ color: 'var(--fg-muted)' }}>
                      {opt.hint}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex flex-col gap-2">
            <span className="font-semibold">Perfil Gráfico (Mapas &amp; Efeitos)</span>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              {(
                [
                  { id: 'ultra_gpu', title: 'Ultra (GPU)', hint: 'RTX / Desktop Mestre' },
                  { id: 'balanced', title: 'Equilibrado', hint: 'Notebooks' },
                  { id: 'eco_mobile', title: 'Econômico', hint: 'Celulares na Mesa' },
                ] as { id: GraphicsProfile; title: string; hint: string }[]
              ).map((prof) => {
                const active = graphicsProfile === prof.id;
                return (
                  <button
                    key={prof.id}
                    type="button"
                    onClick={() => setGraphicsProfile(prof.id)}
                    className="p-3 rounded-xl border text-left cursor-pointer flex flex-col gap-0.5"
                    style={{
                      background: active ? 'var(--accent-amber-soft)' : 'var(--bg-elevated)',
                      borderColor: active ? 'var(--accent-amber)' : 'var(--border-subtle)',
                    }}
                  >
                    <strong style={{ color: active ? 'var(--accent-amber)' : 'var(--fg-primary)' }}>
                      {prof.title}
                    </strong>
                    <span className="text-[11px]" style={{ color: 'var(--fg-muted)' }}>
                      {prof.hint}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </LightDismissDialog>
    </div>
  );
}
