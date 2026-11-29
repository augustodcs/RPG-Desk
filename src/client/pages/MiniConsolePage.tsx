import React, { useEffect, useState } from 'react';
import {
  Check,
  Copy,
  Database,
  ExternalLink,
  FolderOpen,
  HardDriveDownload,
  Pause,
  Play,
  Power,
  QrCode,
  RefreshCw,
  Smartphone,
  Terminal,
  Wifi,
  Monitor,
} from 'lucide-react';
import { io } from 'socket.io-client';
import type { ServiceStatus } from '@shared/types.ts';
import { RpgDeskLogo } from '../components/icons/RpgIcons.tsx';
import { LightDismissDialog } from '../components/LightDismissDialog.tsx';

function formatUptime(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  if (h > 0) return `${h}h ${String(m).padStart(2, '0')}m`;
  if (m > 0) return `${m}m ${String(s).padStart(2, '0')}s`;
  return `${s}s`;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function MiniConsolePage() {
  const host = window.rpgDeskHost;
  const [status, setStatus] = useState<ServiceStatus | null>(null);
  const [copied, setCopied] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [qrZoomOpen, setQrZoomOpen] = useState(false);

  useEffect(() => {
    if (host) {
      void host.getStatus().then(setStatus);
      const unsubscribe = host.onStatusUpdate((next) => setStatus(next));
      return unsubscribe;
    }

    // Fallback when viewing #/console in a standard web browser
    let active = true;
    const fetchStatus = async () => {
      try {
        const res = await fetch('/api/service/status');
        if (res.ok && active) {
          setStatus((await res.json()) as ServiceStatus);
        }
      } catch {
        // Ignore if server offline
      }
    };
    void fetchStatus();

    const socket = io({ query: { client: 'console' } });
    socket.on('service:status', (next: ServiceStatus) => {
      if (active) setStatus(next);
    });
    const timer = setInterval(() => void fetchStatus(), 3000);

    return () => {
      active = false;
      clearInterval(timer);
      socket.disconnect();
    };
  }, [host]);

  async function handleCopyUrl(url: string) {
    if (host) {
      await host.copyToClipboard(url);
    } else {
      await navigator.clipboard.writeText(url);
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  async function runHostAction(label: string, fn: () => Promise<void>) {
    setBusyAction(label);
    setFeedback(null);
    try {
      await fn();
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Falha ao executar ação.');
    } finally {
      setBusyAction(null);
    }
  }

  const state = status?.state ?? 'starting';
  const isRunning = state === 'running';
  const tablePlayers = (status?.connectedDevices ?? []).filter((d) => d.deviceType !== 'console');

  const statusColor =
    state === 'running'
      ? 'var(--status-ok)'
      : state === 'paused'
        ? 'var(--status-warn)'
        : state === 'starting'
          ? 'var(--accent-amber)'
          : 'var(--status-err)';

  const statusText =
    state === 'running'
      ? `Serviço Ativo • Porta ${status?.port ?? 3000}`
      : state === 'paused'
        ? 'Serviço Pausado'
        : state === 'starting'
          ? 'Iniciando Motor...'
          : 'Erro no Serviço';

  return (
    <div className="min-h-dvh w-full max-w-6xl mx-auto flex flex-col p-3.5 sm:p-5 gap-3.5 select-none">
      {/* Header Bar */}
      <header
        className="rounded-xl border p-3.5 flex items-center justify-between gap-3"
        style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
      >
        <div className="flex items-center gap-3">
          <RpgDeskLogo size={44} />
          <div>
            <div className="flex items-center gap-2">
              <h1 className="font-display text-base font-bold tracking-wide m-0">RPG Desk</h1>
              <span
                className="text-[11px] font-semibold px-2 py-0.5 rounded-full border"
                style={{
                  borderColor: 'var(--border-strong)',
                  background: 'var(--bg-elevated)',
                  color: 'var(--fg-secondary)',
                }}
              >
                Host Console
              </span>
            </div>
            <div className="flex items-center gap-2 text-xs mt-1">
              <span
                className="inline-block w-2 h-2 rounded-full"
                style={{ backgroundColor: statusColor }}
              />
              <span className="font-semibold" style={{ color: statusColor }}>
                {statusText}
              </span>
              {isRunning && status && (
                <span className="font-mono-tabular" style={{ color: 'var(--fg-muted)' }}>
                  • {formatUptime(status.uptimeSeconds)}
                </span>
              )}
            </div>
          </div>
        </div>

        <button
          type="button"
          disabled={!isRunning}
          onClick={() => {
            const target = status?.localUrl ?? 'http://localhost:3000';
            if (host) void host.openWebApp(target);
            else window.open('/#/', '_blank');
          }}
          className="px-3.5 py-2 rounded-lg text-xs font-bold flex items-center gap-1.5 cursor-pointer transition-opacity hover:opacity-90 disabled:opacity-40"
          style={{
            background: 'var(--accent-amber)',
            color: 'var(--accent-amber-fg)',
          }}
        >
          <span>Abrir Mesa</span>
          <ExternalLink size={14} />
        </button>
      </header>

      {/* Wi-Fi Connection & QR Card */}
      <section
        className="rounded-xl border p-3.5 flex items-center justify-between gap-4"
        style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
      >
        <div className="flex-1 min-w-0 flex flex-col gap-2">
          <div className="flex items-center gap-1.5 text-xs font-semibold">
            <Wifi size={14} style={{ color: 'var(--accent-amber)' }} />
            <span>Acesso na Rede Wi-Fi (Jogadores &amp; Mestre)</span>
          </div>
          <div
            className="rounded-lg border px-3 py-2 font-mono-tabular text-sm font-semibold truncate select-all"
            style={{
              background: 'var(--bg-inset)',
              borderColor: 'var(--border-strong)',
              color: 'var(--accent-amber)',
            }}
          >
            {status?.primaryLanUrl ?? 'http://localhost:3000'}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void handleCopyUrl(status?.primaryLanUrl ?? 'http://localhost:3000')}
              className="px-2.5 py-1.5 rounded-lg border text-xs font-semibold flex items-center gap-1.5 cursor-pointer hover:opacity-85"
              style={{
                background: 'var(--bg-elevated)',
                borderColor: 'var(--border-subtle)',
              }}
            >
              {copied ? <Check size={13} style={{ color: 'var(--status-ok)' }} /> : <Copy size={13} />}
              <span>{copied ? 'Link Copiado!' : 'Copiar Link Wi-Fi'}</span>
            </button>

            {status?.qrCodeDataUrl && (
              <button
                type="button"
                onClick={() => setQrZoomOpen(true)}
                className="px-2.5 py-1.5 rounded-lg border text-xs font-semibold flex items-center gap-1.5 cursor-pointer hover:opacity-85"
                style={{
                  background: 'var(--bg-elevated)',
                  borderColor: 'var(--border-subtle)',
                }}
              >
                <QrCode size={13} />
                <span>Ampliar QR</span>
              </button>
            )}
          </div>
        </div>

        {status?.qrCodeDataUrl ? (
          <button
            type="button"
            onClick={() => setQrZoomOpen(true)}
            title="Clique para ampliar o QR Code para os celulares da mesa"
            className="shrink-0 p-1.5 rounded-xl border cursor-pointer transition-transform hover:scale-[1.02]"
            style={{ background: '#F6F3EC', borderColor: 'var(--border-strong)' }}
          >
            <img
              src={status.qrCodeDataUrl}
              alt="QR Code da rede Wi-Fi para conectar celulares"
              className="w-24 h-24 block rounded-lg"
            />
          </button>
        ) : (
          <div
            className="w-24 h-24 rounded-xl border flex items-center justify-center text-xs"
            style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)', color: 'var(--fg-muted)' }}
          >
            Sem QR
          </div>
        )}
      </section>

      {/* Service Controls & Backup */}
      <section
        className="rounded-xl border p-3 flex flex-col gap-2.5"
        style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
      >
        <div className="grid grid-cols-4 gap-2">
          {isRunning ? (
            <button
              type="button"
              disabled={!host || busyAction !== null}
              onClick={() =>
                void runHostAction('pause', async () => {
                  if (host) setStatus(await host.pauseService());
                })
              }
              className="py-2 px-2 rounded-lg border text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer hover:opacity-85 disabled:opacity-45"
              style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
            >
              <Pause size={13} />
              <span>Pausar</span>
            </button>
          ) : (
            <button
              type="button"
              disabled={!host || busyAction !== null}
              onClick={() =>
                void runHostAction('start', async () => {
                  if (host) setStatus(await host.startService());
                })
              }
              className="py-2 px-2 rounded-lg border text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer hover:opacity-85 disabled:opacity-45"
              style={{
                background: 'var(--accent-amber)',
                borderColor: 'var(--accent-amber)',
                color: 'var(--accent-amber-fg)',
              }}
            >
              <Play size={13} />
              <span>Iniciar</span>
            </button>
          )}

          <button
            type="button"
            disabled={!host || busyAction !== null}
            onClick={() =>
              void runHostAction('restart', async () => {
                if (host) setStatus(await host.restartService());
              })
            }
            className="py-2 px-2 rounded-lg border text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer hover:opacity-85 disabled:opacity-45"
            style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
          >
            <RefreshCw size={13} />
            <span>Reiniciar</span>
          </button>

          <button
            type="button"
            disabled={!isRunning || busyAction !== null}
            onClick={() =>
              void runHostAction('backup', async () => {
                if (host) {
                  const info = await host.triggerBackup();
                  setFeedback(`Backup salvo: ${info.fileName}`);
                } else {
                  const res = await fetch('/api/service/backup', { method: 'POST' });
                  const data = (await res.json()) as { fileName?: string; error?: string };
                  if (!res.ok) throw new Error(data.error ?? 'Erro no backup');
                  setFeedback(`Backup salvo: ${data.fileName}`);
                }
              })
            }
            className="py-2 px-2 rounded-lg border text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer hover:opacity-85 disabled:opacity-45"
            style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
          >
            <HardDriveDownload size={13} />
            <span>Backup .zip</span>
          </button>

          <button
            type="button"
            disabled={!host}
            onClick={() => {
              if (host) void host.openDataFolder();
            }}
            className="py-2 px-2 rounded-lg border text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer hover:opacity-85 disabled:opacity-45"
            style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
          >
            <FolderOpen size={13} />
            <span>Dados</span>
          </button>
        </div>

        <div
          className="flex items-center justify-between pt-2 border-t text-xs"
          style={{ borderColor: 'var(--border-subtle)' }}
        >
          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={Boolean(status?.autoStartWindows)}
              disabled={!host}
              onChange={(e) => {
                if (host) void host.setAutoStartWindows(e.target.checked);
              }}
            />
            <span style={{ color: 'var(--fg-secondary)' }}>
              Iniciar em segundo plano junto com o Windows 11
            </span>
          </label>
          {feedback && (
            <span className="font-semibold" style={{ color: 'var(--status-ok)' }}>
              {feedback}
            </span>
          )}
        </div>
      </section>

      {/* Connected Players & SQLite/Hardware Telemetry */}
      <div className="grid grid-cols-2 gap-3">
        <section
          className="rounded-xl border p-3 flex flex-col gap-2"
          style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
        >
          <div className="flex items-center justify-between text-xs font-semibold">
            <span className="flex items-center gap-1.5">
              <Smartphone size={13} style={{ color: 'var(--accent-amber)' }} />
              Na Mesa Agora
            </span>
            <span
              className="px-2 py-0.5 rounded-full font-mono-tabular"
              style={{ background: 'var(--accent-amber-soft)', color: 'var(--accent-amber)' }}
            >
              {tablePlayers.length}
            </span>
          </div>

          <div className="flex flex-col gap-1.5 max-h-24 overflow-y-auto text-xs">
            {tablePlayers.length === 0 ? (
              <div style={{ color: 'var(--fg-muted)' }}>
                Nenhum navegador conectado ainda. Clique em &ldquo;Abrir Mesa&rdquo; ou escaneie o QR.
              </div>
            ) : (
              tablePlayers.map((dev) => (
                <div
                  key={dev.socketId}
                  className="flex items-center gap-1.5 px-2 py-1 rounded-md"
                  style={{ background: 'var(--bg-elevated)' }}
                >
                  {dev.deviceType === 'mobile' ? <Smartphone size={12} /> : <Monitor size={12} />}
                  <span className="truncate">{dev.label}</span>
                </div>
              ))
            )}
          </div>
        </section>

        <section
          className="rounded-xl border p-3 flex flex-col gap-1.5 text-xs"
          style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
        >
          <div className="flex items-center gap-1.5 font-semibold">
            <Database size={13} style={{ color: 'var(--accent-amber)' }} />
            <span>Banco &amp; Recursos</span>
          </div>
          <div className="flex justify-between" style={{ color: 'var(--fg-secondary)' }}>
            <span>SQLite ({status?.db.journalMode ?? 'WAL'})</span>
            <span className="font-mono-tabular">{formatBytes(status?.db.sizeBytes ?? 0)}</span>
          </div>
          <div className="flex justify-between" style={{ color: 'var(--fg-secondary)' }}>
            <span>RAM Serviço</span>
            <span className="font-mono-tabular">{status?.hardware.processRssMb ?? 0} MB</span>
          </div>
          <div className="flex justify-between" style={{ color: 'var(--fg-secondary)' }}>
            <span>CPU Host</span>
            <span className="font-mono-tabular">{status?.hardware.cpuCores ?? '—'} núcleos</span>
          </div>
        </section>
      </div>

      {/* Real-Time Server Logs */}
      <section
        className="flex-1 min-h-36 rounded-xl border p-3 flex flex-col gap-2"
        style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
      >
        <div className="flex items-center justify-between text-xs font-semibold">
          <span className="flex items-center gap-1.5">
            <Terminal size={13} style={{ color: 'var(--accent-amber)' }} />
            Eventos do Serviço em Tempo Real
          </span>
          <span className="font-mono-tabular text-[11px]" style={{ color: 'var(--fg-muted)' }}>
            {(status?.recentLogs ?? []).length} registros
          </span>
        </div>

        <div
          className="flex-1 rounded-lg border p-2.5 overflow-y-auto font-mono-tabular text-[11px] flex flex-col gap-1.5 select-text"
          style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
        >
          {(status?.recentLogs ?? []).map((log) => (
            <div key={log.id} className="leading-relaxed">
              <span style={{ color: 'var(--fg-muted)' }}>
                [{new Date(log.timestamp).toLocaleTimeString('pt-BR')}]
              </span>{' '}
              <span
                className="uppercase font-semibold"
                style={{
                  color:
                    log.level === 'error'
                      ? 'var(--status-err)'
                      : log.level === 'warn'
                        ? 'var(--status-warn)'
                        : 'var(--accent-amber)',
                }}
              >
                {log.source}
              </span>{' '}
              <span style={{ color: 'var(--fg-primary)' }}>{log.message}</span>
            </div>
          ))}
        </div>
      </section>

      {/* Footer: Tray explanation + Full Quit */}
      <footer className="flex items-center justify-between gap-3 text-[11px] pt-0.5">
        <span style={{ color: 'var(--fg-muted)' }}>
          Fechar no <strong>X</strong> mantém o serviço ativo na bandeja do Windows 11.
        </span>
        {host && (
          <button
            type="button"
            onClick={() => void host.quitServiceCompletely()}
            className="px-2.5 py-1 rounded-md border flex items-center gap-1 cursor-pointer hover:opacity-85 shrink-0"
            style={{
              borderColor: 'var(--border-subtle)',
              background: 'var(--bg-surface)',
              color: 'var(--status-err)',
            }}
          >
            <Power size={12} />
            <span>Encerrar Serviço</span>
          </button>
        )}
      </footer>

      {/* Enlarged QR Code Modal */}
      <LightDismissDialog
        open={qrZoomOpen}
        onClose={() => setQrZoomOpen(false)}
        title="Conectar Jogadores no Wi-Fi"
        subtitle="Aponte a câmera do celular (na mesma rede Wi-Fi) para abrir a mesa."
      >
        <div className="flex flex-col items-center gap-3 py-2">
          {status?.qrCodeDataUrl && (
            <div
              className="p-3 rounded-2xl border"
              style={{ background: '#F6F3EC', borderColor: 'var(--border-strong)' }}
            >
              <img src={status.qrCodeDataUrl} alt="QR Code da Mesa" className="w-56 h-56 block" />
            </div>
          )}
          <code
            className="font-mono-tabular text-sm px-3 py-1.5 rounded-lg border"
            style={{
              background: 'var(--bg-inset)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--accent-amber)',
            }}
          >
            {status?.primaryLanUrl}
          </code>
        </div>
      </LightDismissDialog>
    </div>
  );
}
