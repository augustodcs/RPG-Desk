import React, { useState } from 'react';
import {
  ArrowRightLeft,
  Caravan,
  History,
  PackagePlus,
  Plus,
  Shield,
  Trash2,
  UserPlus,
} from 'lucide-react';
import type {
  AdventureWorkspacePayload,
  ItemRecord,
  VehicleKind,
  VehicleMemberRole,
  VehiclePropulsionType,
  VehicleRecord,
} from '@shared/etapa1-types.ts';
import type { VisibilityScope } from '@shared/types.ts';
import { apiFetch } from '../../lib/api.ts';
import { LightDismissDialog } from '../LightDismissDialog.tsx';

interface VehiclesPanelProps {
  workspace: AdventureWorkspacePayload;
  currentUserId: string;
  onRefresh: () => Promise<void>;
  onOpenNewItemInCargo: (cargoPinId: string) => void;
  onOpenTransferModal: (item: ItemRecord) => void;
  onOpenHistoryModal: (item: ItemRecord) => void;
}

const VEHICLE_KIND_LABELS: Record<VehicleKind, string> = {
  wagon: '🪵 Carroça',
  carriage: '🚋 Carruagem',
  boat: '⛵ Barco / Canoa',
  ship: '🚢 Navio / Embarcação',
  train: '🚂 Trem / Locomotiva',
  siege_other: '🛞 Máquina / Outro Veículo',
};

const PROPULSION_LABELS: Record<VehiclePropulsionType, string> = {
  draft: '🐎 Tração Animal (puxado por criaturas)',
  sail_row: '⛵ Vela / Remo',
  steam_engine: '🚂 Motor a Vapor / Trilhos',
  mechanical_magic: '⚙️ Mecânico / Propulsão Arcana',
};

export function VehiclesPanel({
  workspace,
  currentUserId,
  onRefresh,
  onOpenNewItemInCargo,
  onOpenTransferModal,
  onOpenHistoryModal,
}: VehiclesPanelProps) {
  const isGm = workspace.campaign.isGm;
  const adventureId = workspace.adventure.id;
  const vehicles = workspace.vehicles ?? [];

  const [createOpen, setCreateOpen] = useState(false);
  const [vName, setVName] = useState('');
  const [vKind, setVKind] = useState<VehicleKind>('wagon');
  const [vDesc, setVDesc] = useState('');
  const [vPropulsion, setVPropulsion] = useState<VehiclePropulsionType>('draft');
  const [vSize, setVSize] = useState<'medium' | 'large' | 'huge' | 'gargantuan'>('large');
  const [vMinPullers, setVMinPullers] = useState(1);
  const [vMaxPassengers, setVMaxPassengers] = useState(4);
  const [vBaseMov, setVBaseMov] = useState(12);
  const [vHullMax, setVHullMax] = useState(40);
  const [vArmor, setVArmor] = useState(12);
  const [vMaxCargoKg, setVMaxCargoKg] = useState(300);
  const [vVisibility, setVVisibility] = useState<VisibilityScope>('public');

  const [memberCreaturePick, setMemberCreaturePick] = useState<Record<string, string>>({});
  const [memberRolePick, setMemberRolePick] = useState<Record<string, VehicleMemberRole>>({});
  const [actionError, setActionError] = useState<string | null>(null);

  function applyKindDefaults(nextKind: VehicleKind) {
    setVKind(nextKind);
    if (nextKind === 'wagon') {
      setVPropulsion('draft');
      setVSize('large');
      setVMinPullers(1);
      setVMaxPassengers(4);
      setVBaseMov(12);
      setVHullMax(40);
      setVMaxCargoKg(400);
    } else if (nextKind === 'carriage') {
      setVPropulsion('draft');
      setVSize('large');
      setVMinPullers(2);
      setVMaxPassengers(6);
      setVBaseMov(15);
      setVHullMax(50);
      setVMaxCargoKg(250);
    } else if (nextKind === 'boat') {
      setVPropulsion('sail_row');
      setVSize('large');
      setVMinPullers(0);
      setVMaxPassengers(6);
      setVBaseMov(12);
      setVHullMax(45);
      setVMaxCargoKg(500);
    } else if (nextKind === 'ship') {
      setVPropulsion('sail_row');
      setVSize('gargantuan');
      setVMinPullers(0);
      setVMaxPassengers(40);
      setVBaseMov(18);
      setVHullMax(250);
      setVMaxCargoKg(15000);
    } else if (nextKind === 'train') {
      setVPropulsion('steam_engine');
      setVSize('gargantuan');
      setVMinPullers(0);
      setVMaxPassengers(80);
      setVBaseMov(30);
      setVHullMax(400);
      setVMaxCargoKg(50000);
    }
  }

  async function handleCreateVehicle(e: React.FormEvent) {
    e.preventDefault();
    if (!vName.trim()) return;
    setActionError(null);
    try {
      await apiFetch(`/api/adventures/${adventureId}/vehicles`, {
        method: 'POST',
        json: {
          name: vName.trim(),
          vehicleKind: vKind,
          description: vDesc.trim(),
          sizeCategory: vSize,
          propulsionType: vPropulsion,
          minPullers: vPropulsion === 'draft' ? Math.max(1, vMinPullers) : 0,
          maxPassengers: vMaxPassengers,
          baseMovementMeters: vBaseMov,
          hullHpMax: vHullMax,
          armorClass: vArmor,
          maxCargoKg: vMaxCargoKg,
          visibilityScope: vVisibility,
        },
      });
      setCreateOpen(false);
      setVName('');
      setVDesc('');
      await onRefresh();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Falha ao cadastrar veículo.');
    }
  }

  async function handleAdjustHullHp(veh: VehicleRecord, delta: number) {
    const nextHp = Math.max(0, Math.min(veh.hullHpMax, veh.hullHpCurrent + delta));
    await apiFetch(`/api/vehicles/${veh.id}`, {
      method: 'PATCH',
      json: { hullHpCurrent: nextHp },
    });
    await onRefresh();
  }

  async function handleAddMember(veh: VehicleRecord) {
    setActionError(null);
    const eligible = workspace.creatures.filter((c) => c.kind !== 'monster_template');
    const cid = memberCreaturePick[veh.id] ?? eligible[0]?.id;
    if (!cid) return;
    const role: VehicleMemberRole =
      memberRolePick[veh.id] ?? (veh.propulsionType === 'draft' ? 'puller' : 'passenger');

    try {
      await apiFetch(`/api/vehicles/${veh.id}/members`, {
        method: 'POST',
        json: { creatureId: cid, memberRole: role },
      });
      await onRefresh();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Não foi possível vincular ao veículo.');
    }
  }

  return (
    <section
      className="cq-panel rounded-2xl border p-5 flex flex-col gap-5 text-xs"
      style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
    >
      <div
        className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b"
        style={{ borderColor: 'var(--border-subtle)' }}
      >
        <div>
          <h2 className="font-display text-lg font-bold m-0 flex items-center gap-2">
            <Caravan size={19} style={{ color: 'var(--accent-amber)' }} aria-hidden="true" />
            <span>Veículos &amp; Transporte Material</span>
          </h2>
          <p className="m-0 mt-0.5" style={{ color: 'var(--fg-muted)' }}>
            Entidades materiais sem consciência (carroças, carruagens, navios, trens), separadas de
            NPCs e criaturas vivas. Atrele cavalos/criaturas de tração, embarque passageiros e
            gerencie o bagageiro.
          </p>
        </div>

        {isGm && (
          <button
            type="button"
            onClick={() => setCreateOpen(true)}
            className="px-3.5 py-2 rounded-xl font-bold flex items-center gap-1.5 cursor-pointer"
            style={{ background: 'var(--accent-amber)', color: 'var(--accent-amber-fg)' }}
          >
            <Plus size={14} aria-hidden="true" />
            <span>Novo Veículo</span>
          </button>
        )}
      </div>

      {actionError && (
        <div
          className="px-3.5 py-2 rounded-xl border font-semibold"
          style={{
            background: 'rgba(239,68,68,0.12)',
            borderColor: 'var(--status-err)',
            color: 'var(--status-err)',
          }}
        >
          {actionError}
        </div>
      )}

      {vehicles.length === 0 ? (
        <div
          className="rounded-xl border p-8 text-center flex flex-col items-center gap-2"
          style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
        >
          <Caravan size={28} style={{ color: 'var(--accent-amber)' }} aria-hidden="true" />
          <strong className="font-display text-sm">Nenhum veículo registrado na aventura</strong>
          <p className="m-0 max-w-md" style={{ color: 'var(--fg-muted)' }}>
            {isGm
              ? 'Cadastre uma carroça puxada por cavalos, carruagem, barco, navio ou trem para transporte de grupo e carga.'
              : 'Nenhum veículo visível na cena no momento.'}
          </p>
        </div>
      ) : (
        <div className="flex flex-col gap-4">
          {vehicles.map((veh) => {
            const pullers = veh.members.filter((m) => m.memberRole === 'puller');
            const aboard = veh.members.filter((m) => m.memberRole !== 'puller');
            const cargoItems = veh.cargoPinId
              ? workspace.items.filter(
                  (it) => it.containerType === 'map_pin' && it.containerPinId === veh.cargoPinId
                )
              : [];
            const eligibleCreatures = workspace.creatures.filter(
              (c) =>
                c.kind !== 'monster_template' &&
                (isGm || c.ownerUserId === currentUserId || c.controllerUserId === currentUserId)
            );
            const hullPct =
              veh.hullHpMax > 0
                ? Math.max(0, Math.min(100, Math.round((veh.hullHpCurrent / veh.hullHpMax) * 100)))
                : 100;
            const cargoPct =
              veh.maxCargoKg > 0
                ? Math.max(0, Math.min(100, Math.round((veh.currentCargoKg / veh.maxCargoKg) * 100)))
                : 0;
            const lacksDraft =
              veh.propulsionType === 'draft' && pullers.length < veh.minPullers;

            return (
              <article
                key={veh.id}
                className="rounded-2xl border p-4 flex flex-col gap-3.5"
                style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
              >
                {/* Header */}
                <div className="flex flex-wrap items-start justify-between gap-2.5">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <strong className="font-display text-base">{veh.name}</strong>
                      <span
                        className="px-2 py-0.5 rounded-full border font-semibold"
                        style={{
                          background: 'var(--bg-surface)',
                          borderColor: 'var(--border-subtle)',
                        }}
                      >
                        {VEHICLE_KIND_LABELS[veh.vehicleKind]}
                      </span>
                      <span
                        className="px-2 py-0.5 rounded-full font-semibold"
                        style={{
                          background: lacksDraft
                            ? 'rgba(239,68,68,0.14)'
                            : 'var(--accent-amber-soft)',
                          color: lacksDraft ? 'var(--status-err)' : 'var(--accent-amber)',
                        }}
                      >
                        {lacksDraft
                          ? `⚠️ Sem tração (${pullers.length}/${veh.minPullers}) • 0m`
                          : `Deslocamento: ${veh.effectiveMovementMeters}m`}
                      </span>
                      <span
                        className="px-2 py-0.5 rounded-full border inline-flex items-center gap-1 font-mono-tabular"
                        style={{ borderColor: 'var(--border-subtle)' }}
                      >
                        <Shield size={11} aria-hidden="true" />
                        <span>CA/Blindagem {veh.armorClass}</span>
                      </span>
                    </div>
                    {veh.description && (
                      <p className="m-0 mt-1" style={{ color: 'var(--fg-secondary)' }}>
                        {veh.description}
                      </p>
                    )}
                    <div className="mt-1 text-[11px]" style={{ color: 'var(--fg-muted)' }}>
                      {PROPULSION_LABELS[veh.propulsionType]} • Porte: {veh.sizeCategory.toUpperCase()}
                    </div>
                  </div>

                  {isGm && (
                    <button
                      type="button"
                      onClick={() =>
                        void apiFetch(`/api/vehicles/${veh.id}`, { method: 'DELETE' }).then(() =>
                          onRefresh()
                        )
                      }
                      className="px-2.5 py-1 rounded-lg border flex items-center gap-1 cursor-pointer"
                      style={{ borderColor: 'var(--border-subtle)', color: 'var(--status-err)' }}
                    >
                      <Trash2 size={12} aria-hidden="true" />
                      <span>Remover</span>
                    </button>
                  )}
                </div>

                {/* Structural Integrity (Hull HP) & Cargo Capacity Meters */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div
                    className="rounded-xl border p-3 flex flex-col gap-1.5"
                    style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold">Integridade Estrutural (Casco)</span>
                      <strong className="font-mono-tabular">
                        {veh.hullHpCurrent} / {veh.hullHpMax} PV
                      </strong>
                    </div>
                    <div
                      className="h-2 rounded-full overflow-hidden"
                      style={{ background: 'var(--bg-inset)' }}
                    >
                      <div
                        style={{
                          width: `${hullPct}%`,
                          height: '100%',
                          background: hullPct > 40 ? 'var(--status-ok)' : 'var(--status-err)',
                        }}
                      />
                    </div>
                    {(isGm || veh.helmUserId === currentUserId) && (
                      <div className="flex items-center gap-1.5 pt-1">
                        {[-5, -1, 1, 5].map((d) => (
                          <button
                            key={d}
                            type="button"
                            onClick={() => void handleAdjustHullHp(veh, d)}
                            className="px-2 py-0.5 rounded border font-mono-tabular font-semibold cursor-pointer"
                            style={{
                              background: 'var(--bg-elevated)',
                              borderColor: 'var(--border-subtle)',
                            }}
                          >
                            {d > 0 ? `+${d}` : d}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>

                  <div
                    className="rounded-xl border p-3 flex flex-col gap-1.5"
                    style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold">Carga no Bagageiro</span>
                      <strong className="font-mono-tabular">
                        {veh.currentCargoKg} / {veh.maxCargoKg} kg
                      </strong>
                    </div>
                    <div
                      className="h-2 rounded-full overflow-hidden"
                      style={{ background: 'var(--bg-inset)' }}
                    >
                      <div
                        style={{
                          width: `${cargoPct}%`,
                          height: '100%',
                          background:
                            veh.currentCargoKg > veh.maxCargoKg
                              ? 'var(--status-err)'
                              : 'var(--accent-amber)',
                        }}
                      />
                    </div>
                    <span className="text-[11px]" style={{ color: 'var(--fg-muted)' }}>
                      Passageiros embarcados: {aboard.length} / {veh.maxPassengers}
                    </span>
                  </div>
                </div>

                {/* Draft Pullers & Boarded Crew/Passengers */}
                <div
                  className="rounded-xl border p-3 flex flex-col gap-2.5"
                  style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <strong className="font-display text-xs">
                      Tração Animal &amp; Tripulação / Passageiros
                    </strong>

                    {eligibleCreatures.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1.5">
                        <select
                          aria-label={`Selecionar criatura para ${veh.name}`}
                          value={memberCreaturePick[veh.id] ?? eligibleCreatures[0]!.id}
                          onChange={(e) =>
                            setMemberCreaturePick((prev) => ({
                              ...prev,
                              [veh.id]: e.target.value,
                            }))
                          }
                          className="px-2 py-1 rounded-lg border"
                          style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
                        >
                          {eligibleCreatures.map((c) => (
                            <option key={c.id} value={c.id}>
                              {c.name} ({c.kind.toUpperCase()})
                            </option>
                          ))}
                        </select>

                        <select
                          aria-label="Papel no veículo"
                          value={
                            memberRolePick[veh.id] ??
                            (veh.propulsionType === 'draft' ? 'puller' : 'passenger')
                          }
                          onChange={(e) =>
                            setMemberRolePick((prev) => ({
                              ...prev,
                              [veh.id]: e.target.value as VehicleMemberRole,
                            }))
                          }
                          className="px-2 py-1 rounded-lg border font-semibold"
                          style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
                        >
                          {veh.propulsionType === 'draft' && (
                            <option value="puller">🐎 Tração (Puxando)</option>
                          )}
                          <option value="driver">🛞 Condutor / Timoneiro</option>
                          <option value="passenger">👥 Passageiro</option>
                        </select>

                        <button
                          type="button"
                          onClick={() => void handleAddMember(veh)}
                          className="px-2.5 py-1 rounded-lg font-bold flex items-center gap-1 cursor-pointer"
                          style={{
                            background: 'var(--accent-amber)',
                            color: 'var(--accent-amber-fg)',
                          }}
                        >
                          <UserPlus size={12} aria-hidden="true" />
                          <span>Vincular</span>
                        </button>
                      </div>
                    )}
                  </div>

                  {veh.members.length === 0 ? (
                    <div style={{ color: 'var(--fg-muted)' }}>
                      Nenhuma criatura atrelada ou passageiro embarcado.
                    </div>
                  ) : (
                    <div className="flex flex-wrap gap-1.5">
                      {veh.members.map((m) => (
                        <span
                          key={m.id}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border font-semibold"
                          style={{
                            background: 'var(--bg-elevated)',
                            borderColor:
                              m.memberRole === 'puller'
                                ? 'var(--accent-amber)'
                                : 'var(--border-subtle)',
                          }}
                        >
                          <span>
                            {m.memberRole === 'puller'
                              ? '🐎 Tração:'
                              : m.memberRole === 'driver'
                                ? '🛞 Condutor:'
                                : '👥 Passageiro:'}{' '}
                            {m.creatureName}
                          </span>
                          <button
                            type="button"
                            aria-label={`Remover ${m.creatureName} do veículo`}
                            onClick={() =>
                              void apiFetch(
                                `/api/vehicles/${veh.id}/members/${m.creatureId}`,
                                { method: 'DELETE' }
                              ).then(() => onRefresh())
                            }
                            className="cursor-pointer"
                            style={{ color: 'var(--status-err)' }}
                          >
                            ×
                          </button>
                        </span>
                      ))}
                    </div>
                  )}
                </div>

                {/* Integrated Cargo Hold Items */}
                {veh.cargoPinId && (
                  <div
                    className="rounded-xl border p-3 flex flex-col gap-2.5"
                    style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <strong className="font-display text-xs">
                        📦 Bagageiro de {veh.name} ({cargoItems.length} itens)
                      </strong>
                      {isGm && (
                        <button
                          type="button"
                          onClick={() => onOpenNewItemInCargo(veh.cargoPinId!)}
                          className="px-2.5 py-1 rounded-lg border font-semibold flex items-center gap-1 cursor-pointer"
                          style={{
                            background: 'var(--bg-elevated)',
                            borderColor: 'var(--border-strong)',
                          }}
                        >
                          <PackagePlus size={12} aria-hidden="true" />
                          <span>+ Criar Item no Bagageiro</span>
                        </button>
                      )}
                    </div>

                    {cargoItems.length === 0 ? (
                      <div style={{ color: 'var(--fg-muted)' }}>
                        Bagageiro vazio. Transfira suprimentos de qualquer ficha para "Bagageiro:{' '}
                        {veh.name}".
                      </div>
                    ) : (
                      <div className="cq-cards-grid">
                        {cargoItems.map((it) => (
                          <div
                            key={it.id}
                            className="rounded-xl border p-2.5 flex items-center justify-between gap-2"
                            style={{
                              background: 'var(--bg-elevated)',
                              borderColor: 'var(--border-subtle)',
                            }}
                          >
                            <div className="min-w-0">
                              <strong className="truncate block">
                                {it.name} {it.quantity > 1 ? `×${it.quantity}` : ''}
                              </strong>
                              <span className="text-[11px]" style={{ color: 'var(--fg-muted)' }}>
                                {it.properties.weightKg
                                  ? `${(it.properties.weightKg * it.quantity).toFixed(1)} kg`
                                  : 'Sem peso'}
                              </span>
                            </div>
                            <div className="flex gap-1 shrink-0">
                              <button
                                type="button"
                                onClick={() => onOpenTransferModal(it)}
                                className="px-2 py-1 rounded border font-semibold flex items-center gap-1 cursor-pointer"
                                style={{
                                  background: 'var(--bg-surface)',
                                  borderColor: 'var(--border-subtle)',
                                }}
                              >
                                <ArrowRightLeft size={11} aria-hidden="true" />
                                <span>Mover</span>
                              </button>
                              <button
                                type="button"
                                aria-label="Histórico do item"
                                onClick={() => onOpenHistoryModal(it)}
                                className="p-1 rounded border cursor-pointer"
                                style={{
                                  background: 'var(--bg-surface)',
                                  borderColor: 'var(--border-subtle)',
                                }}
                              >
                                <History size={12} aria-hidden="true" />
                              </button>
                              {isGm && (
                                <button
                                  type="button"
                                  aria-label={`Excluir item ${it.name}`}
                                  onClick={() =>
                                    void apiFetch(`/api/items/${it.id}`, {
                                      method: 'DELETE',
                                    }).then(() => onRefresh())
                                  }
                                  className="p-1 rounded border cursor-pointer"
                                  style={{
                                    background: 'var(--bg-surface)',
                                    borderColor: 'var(--border-subtle)',
                                    color: 'var(--status-err)',
                                  }}
                                >
                                  <Trash2 size={12} aria-hidden="true" />
                                </button>
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}

      <LightDismissDialog
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        size="md"
        title="Cadastrar Veículo / Transporte"
        subtitle="Entidade material sem consciência (separada de NPCs e criaturas)."
      >
        <form onSubmit={(e) => void handleCreateVehicle(e)} className="flex flex-col gap-3 text-xs">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <label className="flex flex-col gap-1">
              <span className="font-semibold">Nome do Veículo</span>
              <input
                required
                placeholder="Ex: Carroça Mercante, Caravela Alvorada..."
                value={vName}
                onChange={(e) => setVName(e.target.value)}
                className="px-3 py-2 rounded-xl border"
                style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
              />
            </label>

            <label className="flex flex-col gap-1">
              <span className="font-semibold">Categoria</span>
              <select
                value={vKind}
                onChange={(e) => applyKindDefaults(e.target.value as VehicleKind)}
                className="px-3 py-2 rounded-xl border"
                style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
              >
                {Object.entries(VEHICLE_KIND_LABELS).map(([k, lbl]) => (
                  <option key={k} value={k}>
                    {lbl}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <label className="flex flex-col gap-1">
              <span className="font-semibold">Tipo de Propulsão</span>
              <select
                value={vPropulsion}
                onChange={(e) => setVPropulsion(e.target.value as VehiclePropulsionType)}
                className="px-3 py-2 rounded-xl border"
                style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
              >
                {Object.entries(PROPULSION_LABELS).map(([k, lbl]) => (
                  <option key={k} value={k}>
                    {lbl}
                  </option>
                ))}
              </select>
            </label>

            <label className="flex flex-col gap-1">
              <span className="font-semibold">Porte no Mapa</span>
              <select
                value={vSize}
                onChange={(e) =>
                  setVSize(e.target.value as 'medium' | 'large' | 'huge' | 'gargantuan')
                }
                className="px-3 py-2 rounded-xl border"
                style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
              >
                <option value="medium">Médio (1×1)</option>
                <option value="large">Grande (2×2)</option>
                <option value="huge">Enorme (3×3)</option>
                <option value="gargantuan">Colossal (3×3+)</option>
              </select>
            </label>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
            {vPropulsion === 'draft' && (
              <label className="flex flex-col gap-1">
                <span className="font-semibold">Mín. Tração</span>
                <input
                  type="number"
                  min={1}
                  max={20}
                  value={vMinPullers}
                  onChange={(e) => setVMinPullers(Number(e.target.value) || 1)}
                  className="px-3 py-2 rounded-xl border font-mono-tabular"
                  style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
                />
              </label>
            )}

            <label className="flex flex-col gap-1">
              <span className="font-semibold">Velocidade (m)</span>
              <input
                type="number"
                min={1}
                max={300}
                value={vBaseMov}
                onChange={(e) => setVBaseMov(Number(e.target.value) || 12)}
                className="px-3 py-2 rounded-xl border font-mono-tabular"
                style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
              />
            </label>

            <label className="flex flex-col gap-1">
              <span className="font-semibold">PV Casco</span>
              <input
                type="number"
                min={1}
                max={10000}
                value={vHullMax}
                onChange={(e) => setVHullMax(Number(e.target.value) || 40)}
                className="px-3 py-2 rounded-xl border font-mono-tabular"
                style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
              />
            </label>

            <label className="flex flex-col gap-1">
              <span className="font-semibold">CA / Blindagem</span>
              <input
                type="number"
                min={0}
                max={60}
                value={vArmor}
                onChange={(e) => setVArmor(Number(e.target.value) || 12)}
                className="px-3 py-2 rounded-xl border font-mono-tabular"
                style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
              />
            </label>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <label className="flex flex-col gap-1">
              <span className="font-semibold">Máx. Passageiros</span>
              <input
                type="number"
                min={0}
                max={500}
                value={vMaxPassengers}
                onChange={(e) => setVMaxPassengers(Number(e.target.value) || 0)}
                className="px-3 py-2 rounded-xl border font-mono-tabular"
                style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
              />
            </label>

            <label className="flex flex-col gap-1">
              <span className="font-semibold">Carga Máx. (kg)</span>
              <input
                type="number"
                min={0}
                max={500000}
                value={vMaxCargoKg}
                onChange={(e) => setVMaxCargoKg(Number(e.target.value) || 0)}
                className="px-3 py-2 rounded-xl border font-mono-tabular"
                style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
              />
            </label>

            <label className="flex flex-col gap-1">
              <span className="font-semibold">Visibilidade</span>
              <select
                value={vVisibility}
                onChange={(e) => setVVisibility(e.target.value as VisibilityScope)}
                className="px-3 py-2 rounded-xl border"
                style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
              >
                <option value="public">Público na Cena</option>
                <option value="gm_only">Apenas Mestre</option>
              </select>
            </label>
          </div>

          <label className="flex flex-col gap-1">
            <span className="font-semibold">Descrição / Detalhes (Opcional)</span>
            <textarea
              rows={2}
              value={vDesc}
              onChange={(e) => setVDesc(e.target.value)}
              className="px-3 py-2 rounded-xl border"
              style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
            />
          </label>

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setCreateOpen(false)}
              className="px-4 py-2 rounded-xl border cursor-pointer"
              style={{ borderColor: 'var(--border-subtle)' }}
            >
              Cancelar
            </button>
            <button
              type="submit"
              className="px-4 py-2 rounded-xl font-bold cursor-pointer"
              style={{ background: 'var(--accent-amber)', color: 'var(--accent-amber-fg)' }}
            >
              Criar Veículo
            </button>
          </div>
        </form>
      </LightDismissDialog>
    </section>
  );
}
