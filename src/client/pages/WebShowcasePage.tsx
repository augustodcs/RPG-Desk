import React, { useEffect, useState } from 'react';
import {
  Check,
  Copy,
  Eye,
  EyeOff,
  Flame,
  Lock,
  Palette,
  QrCode,
  Shield,
  Snowflake,
  Sparkles,
  Users,
  Wifi,
} from 'lucide-react';
import { io } from 'socket.io-client';
import { evaluateFormula } from '@shared/engine/formula.ts';
import type {
  DieType,
  GraphicsProfile,
  HybridRollEvent,
  ServiceStatus,
} from '@shared/types.ts';
import { DiceIcon, RpgDeskLogo } from '../components/icons/RpgIcons.tsx';
import { LightDismissDialog } from '../components/LightDismissDialog.tsx';
import { useColorSchemePreference, type ColorSchemePreference } from '../lib/theme.ts';

const ALL_DICE: DieType[] = ['d4', 'd6', 'd8', 'd10', 'd12', 'd20', 'd100'];

export function WebShowcasePage() {
  const { preference, setPreference, systemIsDark } = useColorSchemePreference();
  const [status, setStatus] = useState<ServiceStatus | null>(null);
  const [rolls, setRolls] = useState<HybridRollEvent[]>([]);
  const [connected, setConnected] = useState(false);

  // Interactive Sandbox State
  const [actorName, setActorName] = useState('Elrond');
  const [selectedDie, setSelectedDie] = useState<DieType>('d20');
  const [physicalInput, setPhysicalInput] = useState('15');
  const [desAttr, setDesAttr] = useState(16);
  const [coldActive, setColdActive] = useState(true);
  const [rollError, setRollError] = useState<string | null>(null);

  // Preview States (GM Dual-Vision Memory + Modals)
  const [viewAsPlayerMemory, setViewAsPlayerMemory] = useState(false);
  const [qrModalOpen, setQrModalOpen] = useState(false);
  const [appearanceOpen, setAppearanceOpen] = useState(false);
  const [graphicsProfile, setGraphicsProfile] = useState<GraphicsProfile>('ultra_gpu');
  const [copiedUrl, setCopiedUrl] = useState(false);

  useEffect(() => {
    const fetchInitial = async () => {
      try {
        const [stRes, rollRes] = await Promise.all([
          fetch('/api/service/status'),
          fetch('/api/dice/recent'),
        ]);
        if (stRes.ok) setStatus((await stRes.json()) as ServiceStatus);
        if (rollRes.ok) setRolls((await rollRes.json()) as HybridRollEvent[]);
      } catch {
        // Ignore transient offline error
      }
    };
    void fetchInitial();

    const socket = io();
    socket.on('connect', () => setConnected(true));
    socket.on('disconnect', () => setConnected(false));
    socket.on('service:status', (next: ServiceStatus) => setStatus(next));
    socket.on('dice:history', (history: HybridRollEvent[]) => setRolls(history));
    socket.on('dice:rolled', (ev: HybridRollEvent) => {
      setRolls((prev) => [ev, ...prev.filter((r) => r.id !== ev.id)].slice(0, 25));
    });

    return () => {
      socket.disconnect();
    };
  }, []);

  // Live AST Formula Evaluation (Old Dragon DES modifier & Armor Class)
  const desMod = evaluateFormula('mod(des)', { des: desAttr });
  const armorClass = evaluateFormula('10 + mod(des) + armadura_bonus', {
    des: desAttr,
    armadura_bonus: 2,
  });
  const effectiveMove = evaluateFormula('mov_base + clima_mov', {
    mov_base: 9,
    clima_mov: coldActive ? -3 : 0,
  });

  async function submitRoll(rollSource: 'physical' | 'digital') {
    setRollError(null);
    const modifiers = [
      { label: `DES (${desAttr})`, value: desMod, source: 'attribute' as const },
      ...(coldActive
        ? [{ label: 'Frio Intenso', value: -2, source: 'environment' as const }]
        : []),
    ];

    try {
      const res = await fetch('/api/dice/roll', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          actorName,
          actionTitle: 'Investigar Fechadura Antiga',
          actionCategory: 'investigation',
          die: selectedDie,
          rollSource,
          physicalValue: rollSource === 'physical' ? Number(physicalInput) : undefined,
          modifiers,
        }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setRollError(data.error ?? 'Erro ao registrar rolagem.');
      }
    } catch {
      setRollError('Sem comunicação com o serviço local.');
    }
  }

  const activeTableCount = (status?.connectedDevices ?? []).filter(
    (d) => d.deviceType !== 'console'
  ).length;

  return (
    <div className="min-h-screen flex flex-col">
      {/* Top Tabletop Bar */}
      <header
        className="sticky top-0 z-20 border-b px-4 md:px-6 py-3 flex flex-wrap items-center justify-between gap-3 backdrop-blur-md"
        style={{
          background: 'color-mix(in srgb, var(--bg-surface) 92%, transparent)',
          borderColor: 'var(--border-subtle)',
        }}
      >
        <div className="flex items-center gap-3">
          <RpgDeskLogo size={42} />
          <div>
            <div className="flex items-center gap-2">
              <span className="font-display text-lg font-bold tracking-wider">RPG DESK</span>
              <span
                className="text-[11px] font-semibold px-2 py-0.5 rounded-full border"
                style={{
                  background: 'var(--accent-amber-soft)',
                  borderColor: 'var(--accent-amber)',
                  color: 'var(--accent-amber)',
                }}
              >
                Etapa 0.5 • Base &amp; Identidade Visual
              </span>
            </div>
            <p className="text-xs m-0" style={{ color: 'var(--fg-muted)' }}>
              Serviço Local Windows 11 • Rede Wi-Fi LAN • Sistema Base: Old Dragon
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div
            className="px-3 py-1.5 rounded-lg border text-xs font-semibold flex items-center gap-2"
            style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
          >
            <span
              className="w-2 h-2 rounded-full"
              style={{ background: connected ? 'var(--status-ok)' : 'var(--status-err)' }}
            />
            <Users size={14} style={{ color: 'var(--accent-amber)' }} />
            <span className="font-mono-tabular">{activeTableCount} na mesa</span>
          </div>

          <button
            type="button"
            onClick={() => setQrModalOpen(true)}
            className="px-3 py-1.5 rounded-lg border text-xs font-semibold flex items-center gap-1.5 cursor-pointer hover:opacity-85"
            style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
          >
            <QrCode size={14} style={{ color: 'var(--accent-amber)' }} />
            <span>Conectar Wi-Fi</span>
          </button>

          <button
            type="button"
            onClick={() => setAppearanceOpen(true)}
            className="px-3 py-1.5 rounded-lg border text-xs font-semibold flex items-center gap-1.5 cursor-pointer hover:opacity-85"
            style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
          >
            <Palette size={14} style={{ color: 'var(--accent-amber)' }} />
            <span>Aparência &amp; GPU</span>
          </button>
        </div>
      </header>

      {/* Main Content Container */}
      <main className="max-w-7xl w-full mx-auto px-4 md:px-6 py-6 flex flex-col gap-6 flex-1">
        {/* Hero Banner — Visual Identity Validation */}
        <section
          className="rounded-2xl border p-5 md:p-6 flex flex-col md:flex-row md:items-center justify-between gap-5"
          style={{
            background:
              'radial-gradient(circle at top left, var(--accent-amber-soft), transparent 55%), var(--bg-surface)',
            borderColor: 'var(--border-strong)',
          }}
        >
          <div className="flex flex-col gap-2 max-w-2xl">
            <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-widest" style={{ color: 'var(--accent-amber)' }}>
              <Sparkles size={14} />
              <span>Direção Visual: Mesa Tática &amp; Grimório Moderno</span>
            </div>
            <h1 className="font-display text-2xl md:text-3xl font-bold m-0 leading-tight">
              Sua mesa conectada na mesma Wi-Fi, com dados físicos na mão e sigilo real no servidor.
            </h1>
            <p className="text-sm m-0 leading-relaxed" style={{ color: 'var(--fg-secondary)' }}>
              Esta tela já está sendo servida ao vivo pelo serviço local do seu Windows 11. Teste
              abaixo o <strong>Rolador Híbrido em Tempo Real</strong> (abra o QR Code no celular para
              ver os dados sincronizando na hora!), os <strong>ícones geométricos de dados</strong> e
              a <strong>Visão Dupla do Mestre</strong> nas Lembranças.
            </p>
          </div>

          <div
            className="rounded-xl border p-4 shrink-0 flex flex-col gap-2 min-w-64"
            style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
          >
            <div className="text-xs font-semibold flex items-center gap-1.5">
              <Wifi size={14} style={{ color: 'var(--status-ok)' }} />
              <span>Endereço na sua Wi-Fi</span>
            </div>
            <div
              className="font-mono-tabular text-sm font-bold px-2.5 py-1.5 rounded-lg border select-all"
              style={{
                background: 'var(--bg-inset)',
                borderColor: 'var(--border-strong)',
                color: 'var(--accent-amber)',
              }}
            >
              {status?.primaryLanUrl ?? window.location.origin}
            </div>
            <span className="text-[11px]" style={{ color: 'var(--fg-muted)' }}>
              SQLite {status?.db.journalMode ?? 'WAL'} • 512 MB RAM mmap ativo
            </span>
          </div>
        </section>

        {/* Three-Column Interactive Showcase */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
          {/* Column 1: Live Multi-User Hybrid Dice & Iconography */}
          <section
            className="rounded-2xl border p-5 flex flex-col gap-4"
            style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
          >
            <div className="flex items-center justify-between">
              <div>
                <h2 className="font-display text-base font-bold m-0">
                  1. Rolador Híbrido ao Vivo
                </h2>
                <p className="text-xs m-0 mt-0.5" style={{ color: 'var(--fg-muted)' }}>
                  Sincroniza via WebSocket com todos os celulares/PCs na Wi-Fi
                </p>
              </div>
              <span
                className="text-[11px] font-semibold px-2.5 py-1 rounded-full border"
                style={{ borderColor: 'var(--border-strong)', background: 'var(--bg-elevated)' }}
              >
                Investigação
              </span>
            </div>

            {/* Polyhedral Vector Dice Selector */}
            <div>
              <div className="text-xs font-semibold mb-2" style={{ color: 'var(--fg-secondary)' }}>
                Iconografia Vetorial de Dados (d4–d100)
              </div>
              <div className="grid grid-cols-7 gap-1.5">
                {ALL_DICE.map((die) => {
                  const active = selectedDie === die;
                  return (
                    <button
                      key={die}
                      type="button"
                      onClick={() => setSelectedDie(die)}
                      className="py-2 px-1 rounded-xl border flex flex-col items-center gap-1 cursor-pointer transition-transform hover:-translate-y-0.5"
                      style={{
                        background: active ? 'var(--accent-amber)' : 'var(--bg-elevated)',
                        borderColor: active ? 'var(--accent-amber)' : 'var(--border-subtle)',
                        color: active ? 'var(--accent-amber-fg)' : 'var(--fg-primary)',
                      }}
                    >
                      <DiceIcon die={die} size={20} />
                      <span className="font-mono-tabular text-[11px] font-bold">{die}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Actor + Modifier Breakdown */}
            <div className="grid grid-cols-2 gap-2.5 text-xs">
              <label className="flex flex-col gap-1">
                <span style={{ color: 'var(--fg-muted)' }}>Personagem</span>
                <input
                  value={actorName}
                  onChange={(e) => setActorName(e.target.value)}
                  className="px-2.5 py-1.5 rounded-lg border text-xs font-semibold"
                  style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
                />
              </label>

              <div className="flex flex-col gap-1">
                <span style={{ color: 'var(--fg-muted)' }}>Modificadores Ativos</span>
                <div
                  className="px-2.5 py-1.5 rounded-lg border font-mono-tabular font-semibold flex items-center justify-between"
                  style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
                >
                  <span>
                    {desMod >= 0 ? `+${desMod}` : desMod} DES {coldActive ? ' - 2 Frio' : ''}
                  </span>
                  <strong style={{ color: 'var(--accent-amber)' }}>
                    Total: {desMod + (coldActive ? -2 : 0) >= 0 ? `+${desMod + (coldActive ? -2 : 0)}` : desMod + (coldActive ? -2 : 0)}
                  </strong>
                </div>
              </div>
            </div>

            {/* Side-by-Side Physical vs Digital Roll */}
            <div
              className="rounded-xl border p-3 flex flex-col gap-2.5"
              style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
            >
              <div className="flex gap-2">
                <input
                  type="number"
                  min={1}
                  max={100}
                  value={physicalInput}
                  onChange={(e) => setPhysicalInput(e.target.value)}
                  aria-label="Valor obtido no dado físico"
                  className="w-20 px-2.5 py-2 rounded-lg border text-center font-mono-tabular text-sm font-bold"
                  style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-strong)' }}
                />
                <button
                  type="button"
                  onClick={() => void submitRoll('physical')}
                  className="flex-1 py-2 px-3 rounded-lg border text-xs font-bold cursor-pointer hover:opacity-90"
                  style={{
                    background: 'var(--bg-surface)',
                    borderColor: 'var(--border-strong)',
                  }}
                >
                  Informar Dado Físico
                </button>
              </div>

              <button
                type="button"
                onClick={() => void submitRoll('digital')}
                className="w-full py-2.5 px-3 rounded-lg text-xs font-bold flex items-center justify-center gap-2 cursor-pointer hover:opacity-90"
                style={{
                  background: 'var(--accent-amber)',
                  color: 'var(--accent-amber-fg)',
                }}
              >
                <DiceIcon die={selectedDie} size={17} />
                <span>Rolar {selectedDie} Digital Aleatório</span>
              </button>

              {rollError && (
                <div className="text-xs font-semibold" style={{ color: 'var(--status-err)' }}>
                  {rollError}
                </div>
              )}
            </div>

            {/* Live Feed */}
            <div className="flex flex-col gap-1.5">
              <div className="text-xs font-semibold" style={{ color: 'var(--fg-secondary)' }}>
                Log Técnico da Mesa (Tempo Real)
              </div>
              <div
                className="rounded-xl border p-2.5 max-h-44 overflow-y-auto flex flex-col gap-2 text-xs"
                style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
              >
                {rolls.length === 0 ? (
                  <span style={{ color: 'var(--fg-muted)' }}>
                    Faça uma rolagem física ou digital acima para testar a sincronização.
                  </span>
                ) : (
                  rolls.map((r) => (
                    <div
                      key={r.id}
                      className="rounded-lg border px-2.5 py-2 flex items-center justify-between gap-2"
                      style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <strong>{r.actorName}</strong>
                          <span
                            className="text-[10px] px-1.5 py-0.5 rounded font-semibold uppercase"
                            style={{
                              background: 'var(--bg-elevated)',
                              color: 'var(--fg-secondary)',
                            }}
                          >
                            {r.rollSource === 'physical' ? 'Físico' : `Digital ${r.die}`}
                          </span>
                        </div>
                        <div className="font-mono-tabular text-[11px] mt-0.5" style={{ color: 'var(--fg-muted)' }}>
                          Dado {r.rawDieValue}{' '}
                          {r.modifiers.map((m) => `${m.value >= 0 ? '+' : ''}${m.value} (${m.label})`).join(' ')}
                        </div>
                      </div>
                      <div
                        className="font-mono-tabular text-base font-extrabold px-2.5 py-1 rounded-lg"
                        style={{
                          background: 'var(--accent-amber-soft)',
                          color: 'var(--accent-amber)',
                        }}
                      >
                        {r.finalTotal}
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          </section>

          {/* Column 2: Old Dragon Dynamic Formula & Weather Preview */}
          <section
            className="rounded-2xl border p-5 flex flex-col gap-4"
            style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
          >
            <div className="flex items-center justify-between">
              <div>
                <h2 className="font-display text-base font-bold m-0">
                  2. Ficha Dinâmica &amp; Clima
                </h2>
                <p className="text-xs m-0 mt-0.5" style={{ color: 'var(--fg-muted)' }}>
                  Motor AST sem eval • Preset Old Dragon
                </p>
              </div>
              <Shield size={18} style={{ color: 'var(--accent-amber)' }} />
            </div>

            {/* Sample Attributes */}
            <div className="grid grid-cols-3 gap-2 text-center">
              {[
                { key: 'FOR', val: 14, editable: false },
                { key: 'DES', val: desAttr, editable: true },
                { key: 'CON', val: 12, editable: false },
              ].map((stat) => (
                <div
                  key={stat.key}
                  className="rounded-xl border p-2.5 flex flex-col items-center gap-1"
                  style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                >
                  <span className="text-[11px] font-bold tracking-wider" style={{ color: 'var(--fg-muted)' }}>
                    {stat.key}
                  </span>
                  {stat.editable ? (
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => setDesAttr((v) => Math.max(3, v - 1))}
                        className="w-6 h-6 rounded border text-xs font-bold cursor-pointer"
                        style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-strong)' }}
                      >
                        -
                      </button>
                      <span className="font-mono-tabular text-lg font-extrabold">{stat.val}</span>
                      <button
                        type="button"
                        onClick={() => setDesAttr((v) => Math.min(20, v + 1))}
                        className="w-6 h-6 rounded border text-xs font-bold cursor-pointer"
                        style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-strong)' }}
                      >
                        +
                      </button>
                    </div>
                  ) : (
                    <span className="font-mono-tabular text-lg font-extrabold">{stat.val}</span>
                  )}
                  <span className="font-mono-tabular text-[11px]" style={{ color: 'var(--accent-amber)' }}>
                    mod { evaluateFormula('mod(x)', { x: stat.val }) >= 0 ? `+${evaluateFormula('mod(x)', { x: stat.val })}` : evaluateFormula('mod(x)', { x: stat.val }) }
                  </span>
                </div>
              ))}
            </div>

            {/* Calculated Combat & Movement Stats */}
            <div
              className="rounded-xl border p-3.5 flex flex-col gap-2.5 text-xs"
              style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
            >
              <div>
                <div className="flex justify-between mb-1">
                  <span className="font-semibold">Pontos de Vida (PV)</span>
                  <span className="font-mono-tabular font-bold">14 / 18</span>
                </div>
                <div
                  className="h-2 rounded-full overflow-hidden"
                  style={{ background: 'var(--bg-inset)' }}
                >
                  <div
                    className="h-full rounded-full"
                    style={{ width: '78%', background: 'var(--status-ok)' }}
                  />
                </div>
              </div>

              <div className="flex justify-between items-center pt-1 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
                <span>CA = <code className="font-mono-tabular">10 + mod(des) + 2</code></span>
                <strong className="font-mono-tabular text-sm">{armorClass}</strong>
              </div>

              <div className="flex justify-between items-center">
                <span>Movimento Efetivo</span>
                <strong
                  className="font-mono-tabular text-sm"
                  style={{ color: coldActive ? 'var(--status-warn)' : 'var(--fg-primary)' }}
                >
                  {effectiveMove}m {coldActive ? '(base 9m, -3m Frio)' : '(base 9m)'}
                </strong>
              </div>
            </div>

            {/* Active Environment Toggle */}
            <div
              className="rounded-xl border p-3.5 flex flex-col gap-2 text-xs"
              style={{
                background: coldActive ? 'var(--accent-amber-soft)' : 'var(--bg-elevated)',
                borderColor: coldActive ? 'var(--accent-amber)' : 'var(--border-subtle)',
              }}
            >
              <div className="flex items-center justify-between">
                <span className="font-bold flex items-center gap-1.5">
                  <Snowflake size={14} style={{ color: 'var(--accent-amber)' }} />
                  Ambiente: Caminho Gelado
                </span>
                <label className="flex items-center gap-1.5 cursor-pointer font-semibold">
                  <input
                    type="checkbox"
                    checked={coldActive}
                    onChange={(e) => setColdActive(e.target.checked)}
                  />
                  <span>Ativo</span>
                </label>
              </div>
              <p className="m-0 leading-relaxed" style={{ color: 'var(--fg-secondary)' }}>
                Aplica <strong>-3m em Movimento</strong> e <strong>-2 em Investigação</strong>,
                editável individualmente por personagem ou NPC na ficha.
              </p>
            </div>

            {/* Active Torch & Turn Lock Badges */}
            <div className="grid grid-cols-2 gap-2 text-xs mt-auto">
              <div
                className="rounded-xl border p-2.5 flex items-center gap-2"
                style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
              >
                <Flame size={15} style={{ color: 'var(--accent-amber)' }} />
                <div>
                  <div className="font-semibold">Tocha Acesa</div>
                  <div className="font-mono-tabular text-[11px]" style={{ color: 'var(--fg-muted)' }}>
                    Restam 40 min
                  </div>
                </div>
              </div>
              <div
                className="rounded-xl border p-2.5 flex items-center gap-2"
                style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
              >
                <Lock size={15} style={{ color: 'var(--status-warn)' }} />
                <div>
                  <div className="font-semibold">Lira: Ocupada</div>
                  <div className="font-mono-tabular text-[11px]" style={{ color: 'var(--fg-muted)' }}>
                    Bloqueio 2/3 turnos
                  </div>
                </div>
              </div>
            </div>
          </section>

          {/* Column 3: GM Dual-Vision Memory Card & Next Step */}
          <section
            className="rounded-2xl border p-5 flex flex-col gap-4"
            style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
          >
            <div className="flex items-center justify-between gap-2">
              <div>
                <h2 className="font-display text-base font-bold m-0">
                  3. Lembranças &amp; Visão Dupla
                </h2>
                <p className="text-xs m-0 mt-0.5" style={{ color: 'var(--fg-muted)' }}>
                  Decaimento temporal com alternância do Mestre
                </p>
              </div>

              <button
                type="button"
                onClick={() => setViewAsPlayerMemory((v) => !v)}
                className="px-2.5 py-1.5 rounded-lg border text-xs font-semibold flex items-center gap-1.5 cursor-pointer hover:opacity-85 shrink-0"
                style={{
                  background: viewAsPlayerMemory ? 'var(--accent-amber)' : 'var(--bg-elevated)',
                  borderColor: viewAsPlayerMemory ? 'var(--accent-amber)' : 'var(--border-strong)',
                  color: viewAsPlayerMemory ? 'var(--accent-amber-fg)' : 'var(--fg-primary)',
                }}
              >
                {viewAsPlayerMemory ? <EyeOff size={14} /> : <Eye size={14} />}
                <span>{viewAsPlayerMemory ? 'Visão Jogador (62%)' : 'Ver como Jogador'}</span>
              </button>
            </div>

            {/* Parchment / Chronicle Letter Card */}
            <div
              className="rounded-xl border p-4 flex flex-col gap-3"
              style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-strong)' }}
            >
              <div className="flex items-center justify-between text-xs">
                <strong className="font-display tracking-wide">
                  Carta Selada do Conde Valen
                </strong>
                <span
                  className="font-mono-tabular font-bold"
                  style={{ color: 'var(--status-warn)' }}
                >
                  Nitidez: 62%
                </span>
              </div>

              <blockquote
                className="m-0 p-3.5 rounded-lg border text-sm leading-relaxed italic"
                style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
              >
                {viewAsPlayerMemory ? (
                  <>
                    &ldquo;Encontre o emissário na{' '}
                    <span className="memory-blur-fragment">cripta sob a torre norte</span> antes da{' '}
                    <span className="memory-blur-fragment">terceira badalada</span> e entregue o
                    anel de prata.&rdquo;
                  </>
                ) : (
                  <>
                    &ldquo;Encontre o emissário na{' '}
                    <strong style={{ color: 'var(--accent-amber)' }}>
                      cripta sob a torre norte
                    </strong>{' '}
                    antes da{' '}
                    <strong style={{ color: 'var(--accent-amber)' }}>terceira badalada</strong> e
                    entregue o anel de prata.&rdquo;
                  </>
                )}
              </blockquote>

              <p className="text-[11px] m-0" style={{ color: 'var(--fg-muted)' }}>
                {viewAsPlayerMemory
                  ? 'Acima está exatamente o payload sanitizado que o servidor envia ao navegador do jogador.'
                  : 'Visão íntegra exclusiva do Mestre. Clique no botão de olho acima para inspecionar o esquecimento do jogador.'}
              </p>
            </div>

            {/* Etapa 1 Readiness Box */}
            <div
              className="mt-auto rounded-xl border p-4 flex flex-col gap-2 text-xs"
              style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
            >
              <div className="font-display font-bold text-sm" style={{ color: 'var(--accent-amber)' }}>
                Próximo Passo: Etapa 1 Completa
              </div>
              <p className="m-0 leading-relaxed" style={{ color: 'var(--fg-secondary)' }}>
                Com a identidade visual aprovada e o serviço rodando na bandeja do Windows 11,
                implementaremos o Setup <code className="font-mono-tabular">super_admin</code>, IAM
                local, Campanhas com consentimento anti-trapaça, Fichas editáveis ao vivo e
                Inventário por contêineres.
              </p>
            </div>
          </section>
        </div>
      </main>

      {/* Dialog 1: Wi-Fi QR Code Modal */}
      <LightDismissDialog
        open={qrModalOpen}
        onClose={() => setQrModalOpen(false)}
        title="Conectar Dispositivos na Mesma Wi-Fi"
        subtitle="Qualquer jogador na mesma rede Wi-Fi pode escanear o QR Code ou digitar o endereço abaixo."
      >
        <div className="flex flex-col items-center gap-4 py-1">
          {status?.qrCodeDataUrl && (
            <div
              className="p-3 rounded-2xl border"
              style={{ background: '#F6F3EC', borderColor: 'var(--border-strong)' }}
            >
              <img
                src={status.qrCodeDataUrl}
                alt="QR Code Wi-Fi da Mesa"
                className="w-52 h-52 block"
              />
            </div>
          )}

          <div className="w-full flex items-center gap-2">
            <input
              readOnly
              value={status?.primaryLanUrl ?? window.location.origin}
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
                  status?.primaryLanUrl ?? window.location.origin
                );
                setCopiedUrl(true);
                setTimeout(() => setCopiedUrl(false), 2000);
              }}
              className="px-3 py-2 rounded-lg text-xs font-bold flex items-center gap-1.5 cursor-pointer"
              style={{
                background: 'var(--accent-amber)',
                color: 'var(--accent-amber-fg)',
              }}
            >
              {copiedUrl ? <Check size={14} /> : <Copy size={14} />}
              <span>{copiedUrl ? 'Copiado' : 'Copiar'}</span>
            </button>
          </div>
        </div>
      </LightDismissDialog>

      {/* Dialog 2: Appearance & Adaptive GPU Settings */}
      <LightDismissDialog
        open={appearanceOpen}
        onClose={() => setAppearanceOpen(false)}
        title="Aparência &amp; Perfil Gráfico"
        subtitle="Valide os dois temas da identidade visual e o perfil gráfico adaptativo deste dispositivo."
      >
        <div className="flex flex-col gap-4 text-xs">
          <div className="flex flex-col gap-2">
            <span className="font-semibold">Tema de Cores</span>
            <div className="grid grid-cols-3 gap-2">
              {(
                [
                  {
                    id: 'system',
                    title: 'Sistema',
                    hint: systemIsDark ? 'Atual: Escuro' : 'Atual: Claro',
                  },
                  {
                    id: 'dark',
                    title: 'Obsidiana',
                    hint: 'Luz de Tocha',
                  },
                  {
                    id: 'light',
                    title: 'Pergaminho',
                    hint: 'Modo Claro',
                  },
                ] as { id: ColorSchemePreference; title: string; hint: string }[]
              ).map((opt) => {
                const active = preference === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setPreference(opt.id)}
                    className="p-2.5 rounded-xl border text-left cursor-pointer flex flex-col gap-0.5"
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
            <span className="font-semibold">Perfil de Renderização (Mapas &amp; Dados)</span>
            <div className="grid grid-cols-3 gap-2">
              {(
                [
                  {
                    id: 'ultra_gpu',
                    title: 'Ultra (GPU)',
                    hint: 'RTX / Desktop Mestre',
                  },
                  {
                    id: 'balanced',
                    title: 'Equilibrado',
                    hint: 'Notebooks',
                  },
                  {
                    id: 'eco_mobile',
                    title: 'Econômico',
                    hint: 'Celulares na Mesa',
                  },
                ] as { id: GraphicsProfile; title: string; hint: string }[]
              ).map((prof) => {
                const active = graphicsProfile === prof.id;
                return (
                  <button
                    key={prof.id}
                    type="button"
                    onClick={() => setGraphicsProfile(prof.id)}
                    className="p-2.5 rounded-xl border text-left cursor-pointer flex flex-col gap-0.5"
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
