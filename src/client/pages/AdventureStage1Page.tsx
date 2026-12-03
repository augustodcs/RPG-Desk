import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  ArrowLeft,
  ArrowRightLeft,
  Clock,
  CloudSnow,
  Eye,
  EyeOff,
  FastForward,
  History,
  PackagePlus,
  Plus,
  Smartphone,
  Swords,
  Trash2,
  Users,
} from 'lucide-react';
import {
  CLOCK_SCALE_LABELS,
  formatClockStepDuration,
  formatInGameTick,
} from '@shared/engine/memory.ts';
import type {
  AdventureWorkspacePayload,
  CreatureKind,
  ItemContainerType,
  ItemHistoryRecord,
  ItemRecord,
} from '@shared/etapa1-types.ts';
import type { Stage2SupplementPayload } from '@shared/etapa2-types.ts';
import type { Stage3SupplementPayload } from '@shared/etapa3-types.ts';
import type {
  AdventurePresenceMember,
  AdventurePresencePayload,
  AdventureSyncEventPayload,
  AdventureSyncScope,
} from '@shared/etapa4-types.ts';
import type { ClockScale, VisibilityScope } from '@shared/types.ts';
import { AppShell } from '../components/AppShell.tsx';
import { CreatureSheetPanel } from '../components/adventure/CreatureSheetPanel.tsx';
import { LiveSidePanel } from '../components/adventure/LiveSidePanel.tsx';
import { MapWorkspacePanel } from '../components/adventure/MapWorkspacePanel.tsx';
import { MuralAndChroniclePanel } from '../components/adventure/MuralAndChroniclePanel.tsx';
import { TurnConferenceModal } from '../components/adventure/TurnConferenceModal.tsx';
import { VehiclesPanel } from '../components/adventure/VehiclesPanel.tsx';
import { LightDismissDialog } from '../components/LightDismissDialog.tsx';
import { useAuth } from '../context/AuthContext.tsx';
import { apiFetch, uploadMediaFile } from '../lib/api.ts';

type CenterMode = 'map' | 'sheets' | 'vehicles' | 'mural' | 'chronicle' | 'containers';
type MobileMode =
  | 'map'
  | 'sheet'
  | 'vehicles'
  | 'dice'
  | 'interactions'
  | 'turns_weather'
  | 'mural'
  | 'chronicle'
  | 'roster'
  | 'containers';

export function AdventureStage1Page() {
  const { id: adventureId } = useParams<{ id: string }>();
  const { user, socket } = useAuth();

  const [workspace, setWorkspace] = useState<AdventureWorkspacePayload | null>(null);
  const [stage2, setStage2] = useState<Stage2SupplementPayload | null>(null);
  const [stage3, setStage3] = useState<Stage3SupplementPayload | null>(null);
  const [presenceMembers, setPresenceMembers] = useState<AdventurePresenceMember[]>([]);
  const [selectedCreatureId, setSelectedCreatureId] = useState<string | null>(null);
  const [selectedPinId, setSelectedPinId] = useState<string | null>(null);

  // Desktop Center Switcher vs Mobile Ergonomic Switcher
  const [centerMode, setCenterMode] = useState<CenterMode>('map');
  const [mobileMode, setMobileMode] = useState<MobileMode>('map');
  const [rosterFilter, setRosterFilter] = useState<'all' | CreatureKind>('all');
  const [isDesktopViewport, setIsDesktopViewport] = useState<boolean>(() =>
    typeof window !== 'undefined'
      ? window.matchMedia('(min-width: 1024px)').matches
      : true
  );

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(min-width: 1024px)');
    const onChange = (ev: MediaQueryListEvent) => setIsDesktopViewport(ev.matches);
    setIsDesktopViewport(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  // Turn Conference Modal & Custom Clock Step Editor
  const [turnConfOpen, setTurnConfOpen] = useState(false);
  const [turnConfSteps, setTurnConfSteps] = useState(1);
  const [customClockAmount, setCustomClockAmount] = useState<number>(5);
  const [customClockUnit, setCustomClockUnit] = useState<'s' | 'm' | 'h' | 'd'>('m');
  const [confirmDeletePin, setConfirmDeletePin] = useState<{ id: string; title: string } | null>(
    null
  );

  // Create Creature Modal
  const [newCreatureOpen, setNewCreatureOpen] = useState(false);
  const [cKind, setCKind] = useState<CreatureKind>('pc');
  const [cName, setCName] = useState('');
  const [cSize, setCSize] = useState<'small' | 'medium' | 'large' | 'huge'>('medium');
  const [cControllerId, setCControllerId] = useState('');
  const [cVisibility, setCVisibility] = useState<VisibilityScope>('public');

  // Create Loot Container Modal
  const [newPinOpen, setNewPinOpen] = useState(false);
  const [pinTitle, setPinTitle] = useState('');
  const [pinDesc, setPinDesc] = useState('');
  const [pinVisibility, setPinVisibility] = useState<VisibilityScope>('gm_only');

  // Create Item Modal
  const [newItemOpen, setNewItemOpen] = useState(false);
  const [itemName, setItemName] = useState('');
  const [itemDesc, setItemDesc] = useState('');
  const [itemQty, setItemQty] = useState(1);
  const [itemWeight, setItemWeight] = useState('1');
  const [itemDmg, setItemDmg] = useState('');
  const [itemArmor, setItemArmor] = useState('');
  const [itemImageUrl, setItemImageUrl] = useState<string | null>(null);
  const [itemIsLight, setItemIsLight] = useState(false);
  const [itemContainerType, setItemContainerType] = useState<ItemContainerType>('creature');
  const [itemCreatureId, setItemCreatureId] = useState('');
  const [itemPinId, setItemPinId] = useState('');
  const [itemVisibility, setItemVisibility] = useState<VisibilityScope>('public');
  const [itemError, setItemError] = useState<string | null>(null);

  // Transfer & History Modals
  const [transferItem, setTransferItem] = useState<ItemRecord | null>(null);
  const [toType, setToType] = useState<ItemContainerType>('creature');
  const [toCreatureId, setToCreatureId] = useState('');
  const [toPinId, setToPinId] = useState('');
  const [transferNotes, setTransferNotes] = useState('');
  const [transferError, setTransferError] = useState<string | null>(null);

  const [historyItem, setHistoryItem] = useState<ItemRecord | null>(null);
  const [historyRecords, setHistoryRecords] = useState<ItemHistoryRecord[]>([]);

  const loadScopes = useCallback(
    async (scopes?: AdventureSyncScope[]) => {
      if (!adventureId) return;
      const all = !scopes || scopes.length === 0;
      const needWs = all || scopes.includes('workspace');
      const needS2 = all || scopes.includes('stage2');
      const needS3 = all || scopes.includes('stage3');

      const [wsData, s2Data, s3Data] = await Promise.all([
        needWs
          ? apiFetch<AdventureWorkspacePayload>(`/api/adventures/${adventureId}/workspace`)
          : Promise.resolve(null),
        needS2
          ? apiFetch<Stage2SupplementPayload>(`/api/adventures/${adventureId}/stage2`)
          : Promise.resolve(null),
        needS3
          ? apiFetch<Stage3SupplementPayload>(`/api/adventures/${adventureId}/stage3`)
          : Promise.resolve(null),
      ]);

      if (wsData) {
        setWorkspace(wsData);
        setSelectedCreatureId((prev) => {
          if (prev && wsData.creatures.some((c) => c.id === prev)) return prev;
          const myPc = wsData.creatures.find(
            (c) =>
              c.kind === 'pc' &&
              (c.ownerUserId === user?.id || c.controllerUserId === user?.id)
          );
          return myPc?.id ?? wsData.creatures[0]?.id ?? null;
        });

        setSelectedPinId((prev) => {
          if (prev && wsData.lootContainers.some((p) => p.id === prev)) return prev;
          return wsData.lootContainers[0]?.id ?? null;
        });
      }
      if (s2Data) setStage2(s2Data);
      if (s3Data) setStage3(s3Data);
    },
    [adventureId, user?.id]
  );

  const loadAll = useCallback(async () => {
    await loadScopes();
  }, [loadScopes]);

  const refreshStage3Only = useCallback(async () => {
    await loadScopes(['stage3']);
  }, [loadScopes]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useEffect(() => {
    if (!socket || !adventureId) return;
    socket.emit('adventure:join', { adventureId });

    const onSync = (payload: AdventureSyncEventPayload) => {
      if (!payload?.adventureId || payload.adventureId === adventureId) {
        void loadScopes(payload?.scopes);
      }
    };
    const onPresence = (payload: AdventurePresencePayload) => {
      if (payload?.adventureId === adventureId) {
        setPresenceMembers(payload.members ?? []);
      }
    };

    socket.on('adventure:sync', onSync);
    socket.on('adventure:presence', onPresence);

    return () => {
      socket.emit('adventure:leave', { adventureId });
      socket.off('adventure:sync', onSync);
      socket.off('adventure:presence', onPresence);
    };
  }, [socket, adventureId, loadScopes]);

  const isGm = workspace?.campaign.isGm ?? false;

  const filteredCreatures = useMemo(() => {
    if (!workspace) return [];
    if (rosterFilter === 'all') return workspace.creatures;
    return workspace.creatures.filter((c) => c.kind === rosterFilter);
  }, [workspace, rosterFilter]);

  const activeCreature = useMemo(
    () => workspace?.creatures.find((c) => c.id === selectedCreatureId) ?? null,
    [workspace, selectedCreatureId]
  );

  const currentRoomByCreatureId = useMemo(() => {
    const map = new Map<string, { name: string; color: string }>();
    if (!stage3) return map;
    const mapOrder = [
      ...(stage3.activeSceneMapId ? [stage3.activeSceneMapId] : []),
      ...stage3.maps.map((m) => m.id).filter((id) => id !== stage3.activeSceneMapId),
    ];
    for (const mid of mapOrder) {
      for (const tok of stage3.tokensByMap[mid] ?? []) {
        if (tok.currentRoomName && !map.has(tok.creatureId)) {
          map.set(tok.creatureId, {
            name: tok.currentRoomName,
            color: tok.currentRoomColor ?? '#d97706',
          });
        }
      }
    }
    return map;
  }, [stage3]);

  function unitMultiplierSeconds(unit: 's' | 'm' | 'h' | 'd'): number {
    if (unit === 'd') return 86400;
    if (unit === 'h') return 3600;
    if (unit === 'm') return 60;
    return 1;
  }

  useEffect(() => {
    if (!workspace) return;
    const secs = workspace.adventure.secondsPerStep;
    if (secs >= 86400 && secs % 86400 === 0) {
      setCustomClockAmount(secs / 86400);
      setCustomClockUnit('d');
    } else if (secs >= 3600 && secs % 3600 === 0) {
      setCustomClockAmount(secs / 3600);
      setCustomClockUnit('h');
    } else if (secs >= 60 && secs % 60 === 0) {
      setCustomClockAmount(secs / 60);
      setCustomClockUnit('m');
    } else {
      setCustomClockAmount(Math.max(1, secs));
      setCustomClockUnit('s');
    }
  }, [workspace?.adventure.secondsPerStep]);

  async function handleChangeClockScale(nextScale: ClockScale) {
    if (!adventureId) return;
    const customSecs = Math.max(
      1,
      Math.round(customClockAmount * unitMultiplierSeconds(customClockUnit))
    );
    await apiFetch(`/api/adventures/${adventureId}/clock-scale`, {
      method: 'PATCH',
      json:
        nextScale === 'custom'
          ? { clockScale: 'custom', secondsPerStep: customSecs }
          : { clockScale: nextScale },
    });
    await loadAll();
  }

  async function handleSaveCustomClockDuration(
    amount: number,
    unit: 's' | 'm' | 'h' | 'd'
  ) {
    if (!adventureId) return;
    const secs = Math.max(1, Math.min(31536000, Math.round(amount * unitMultiplierSeconds(unit))));
    await apiFetch(`/api/adventures/${adventureId}/clock-scale`, {
      method: 'PATCH',
      json: { clockScale: 'custom', secondsPerStep: secs },
    });
    await loadAll();
  }

  async function handleDeleteItemDirect(itemId: string) {
    await apiFetch(`/api/items/${itemId}`, { method: 'DELETE' });
    await loadAll();
  }

  async function handleCreateCreature(e: React.FormEvent) {
    e.preventDefault();
    if (!adventureId) return;
    const res = await apiFetch<{ id: string }>(
      `/api/adventures/${adventureId}/creatures`,
      {
        method: 'POST',
        json: {
          kind: cKind,
          name: cName,
          sizeCategory: cSize,
          ownerUserId: cKind === 'pc' ? (cControllerId || user?.id) : null,
          controllerUserId: cControllerId || (cKind === 'pc' ? user?.id : null),
          visibilityScope: isGm ? cVisibility : 'public',
        },
      }
    );
    setNewCreatureOpen(false);
    setCName('');
    await loadAll();
    setSelectedCreatureId(res.id);
    setCenterMode('sheets');
    setMobileMode('sheet');
  }

  async function handleCreatePin(e: React.FormEvent) {
    e.preventDefault();
    if (!adventureId) return;
    const res = await apiFetch<{ id: string }>(
      `/api/adventures/${adventureId}/containers`,
      {
        method: 'POST',
        json: {
          title: pinTitle,
          description: pinDesc,
          visibilityScope: pinVisibility,
        },
      }
    );
    setNewPinOpen(false);
    setPinTitle('');
    setPinDesc('');
    await loadAll();
    setSelectedPinId(res.id);
    setCenterMode('containers');
    setMobileMode('containers');
  }

  async function handleTogglePinVisibility(pinId: string, current: VisibilityScope) {
    const next = current === 'public' ? 'gm_only' : 'public';
    await apiFetch(`/api/containers/${pinId}`, {
      method: 'PATCH',
      json: { visibilityScope: next },
    });
    await loadAll();
  }

  function openNewItemModal(
    defaultContainerType: ItemContainerType,
    defaultEntityId?: string
  ) {
    setItemError(null);
    const eligibleCreatures =
      workspace?.creatures.filter(
        (c) =>
          c.kind !== 'monster_template' &&
          (isGm || c.ownerUserId === user?.id || c.controllerUserId === user?.id)
      ) ?? [];
    const hasChests = (workspace?.lootContainers.length ?? 0) > 0;
    const effectiveType =
      defaultContainerType === 'map_pin' && !hasChests ? 'creature' : defaultContainerType;

    setItemContainerType(effectiveType);
    setItemCreatureId(
      defaultContainerType === 'creature' && defaultEntityId
        ? defaultEntityId
        : (eligibleCreatures[0]?.id ?? '')
    );
    setItemPinId(
      defaultContainerType === 'map_pin' && defaultEntityId
        ? defaultEntityId
        : (selectedPinId ?? workspace?.lootContainers[0]?.id ?? '')
    );
    setItemName('');
    setItemDesc('');
    setItemQty(1);
    setItemImageUrl(null);
    setItemIsLight(false);
    setNewItemOpen(true);
  }

  async function handleUploadItemImage(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file || !workspace) return;
    const url = await uploadMediaFile(file, workspace.campaign.id, 'item');
    setItemImageUrl(url);
  }

  async function handleCreateItem(e: React.FormEvent) {
    e.preventDefault();
    if (!adventureId) return;
    setItemError(null);
    try {
      await apiFetch(`/api/adventures/${adventureId}/items`, {
        method: 'POST',
        json: {
          name: itemName,
          description: itemDesc,
          imageUrl: itemImageUrl,
          quantity: Number(itemQty) || 1,
          properties: {
            weightKg: itemWeight ? Number(itemWeight) : undefined,
            damageFormula: itemDmg || undefined,
            armorBonus: itemArmor ? Number(itemArmor) : undefined,
          },
          isLightSource: itemIsLight,
          lightConfig: itemIsLight
            ? { brightMeters: 6, dimMeters: 9, durationSeconds: 3600, isLit: true }
            : null,
          containerType: itemContainerType,
          containerCreatureId: itemContainerType === 'creature' ? itemCreatureId : null,
          containerPinId: itemContainerType === 'map_pin' ? itemPinId : null,
          visibilityScope: isGm ? itemVisibility : 'public',
        },
      });
      setNewItemOpen(false);
      await loadAll();
    } catch (err) {
      setItemError(err instanceof Error ? err.message : 'Erro ao criar item.');
    }
  }

  function openTransferModal(item: ItemRecord) {
    setTransferError(null);
    setTransferItem(item);
    setToType('creature');
    setToCreatureId(
      workspace?.creatures.find((c) => c.id !== item.containerCreatureId)?.id ??
        workspace?.creatures[0]?.id ??
        ''
    );
    setToPinId(workspace?.lootContainers[0]?.id ?? '');
    setTransferNotes('');
  }

  async function handleConfirmTransfer(e: React.FormEvent) {
    e.preventDefault();
    if (!transferItem) return;
    setTransferError(null);
    try {
      await apiFetch(`/api/items/${transferItem.id}/transfer`, {
        method: 'POST',
        json: {
          toContainerType: toType,
          toCreatureId: toType === 'creature' ? toCreatureId : null,
          toPinId: toType === 'map_pin' ? toPinId : null,
          notes: transferNotes || undefined,
        },
      });
      setTransferItem(null);
      await loadAll();
    } catch (err) {
      setTransferError(
        err instanceof Error ? err.message : 'Erro ao mover item (verifique capacidade de carga).'
      );
    }
  }

  async function openHistoryModal(item: ItemRecord) {
    setHistoryItem(item);
    const list = await apiFetch<ItemHistoryRecord[]>(`/api/items/${item.id}/history`);
    setHistoryRecords(list);
  }

  if (!workspace || !stage2 || !stage3) {
    return (
      <AppShell title="Carregando Mesa ao Vivo..." subtitle="Sincronizando mapas, relógio, fichas e sessão">
        <div className="text-xs" style={{ color: 'var(--fg-muted)' }}>
          Carregando...
        </div>
      </AppShell>
    );
  }

  const activeEnvironments = stage2.environmentStates.filter((e) => e.isActive);
  const lostItems = workspace.items.filter((it) => it.containerType === 'lost_destroyed');
  const activeTracker = stage3.activeTurnTracker;
  const currentTurnParticipant = activeTracker
    ? (activeTracker.participants[activeTracker.currentTurnIndex] ?? null)
    : null;

  const renderContainersSection = () => (
    <section
      className="cq-panel rounded-2xl border p-5 flex flex-col gap-5 text-xs"
      style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
    >
      <div
        className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b"
        style={{ borderColor: 'var(--border-subtle)' }}
      >
        <div>
          <h2 className="font-display text-lg font-bold m-0">
            Baús da Cena &amp; Histórico de Perdidos
          </h2>
          <p className="m-0 mt-0.5" style={{ color: 'var(--fg-muted)' }}>
            Revele baús secretos com 1 clique ou recupere itens perdidos/destruídos.
          </p>
        </div>

        {isGm && (
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => setNewPinOpen(true)}
              className="px-3 py-2 rounded-xl border font-semibold cursor-pointer"
              style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
            >
              + Novo Baú
            </button>
            <button
              type="button"
              onClick={() => openNewItemModal('map_pin', selectedPinId ?? undefined)}
              className="px-3.5 py-2 rounded-xl font-bold flex items-center gap-1.5 cursor-pointer"
              style={{ background: 'var(--accent-amber)', color: 'var(--accent-amber-fg)' }}
            >
              <PackagePlus size={14} aria-hidden="true" />
              <span>Criar Item em Baú</span>
            </button>
          </div>
        )}
      </div>

      <div className="flex flex-col gap-4">
        {workspace.lootContainers.map((pin) => {
          const pinItems = workspace.items.filter(
            (it) => it.containerType === 'map_pin' && it.containerPinId === pin.id
          );
          return (
            <div
              key={pin.id}
              className="rounded-xl border p-4 flex flex-col gap-3"
              style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <strong className="font-display text-sm">{pin.title}</strong>
                  {pin.description && (
                    <div style={{ color: 'var(--fg-muted)' }}>{pin.description}</div>
                  )}
                </div>

                {isGm && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedPinId(pin.id);
                        openNewItemModal('map_pin', pin.id);
                      }}
                      className="px-2.5 py-1 rounded-lg border font-bold flex items-center gap-1 cursor-pointer"
                      style={{
                        background: 'var(--accent-amber-soft)',
                        borderColor: 'var(--accent-amber)',
                        color: 'var(--accent-amber)',
                      }}
                    >
                      <Plus size={12} aria-hidden="true" />
                      <span>Item neste Baú</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => void handleTogglePinVisibility(pin.id, pin.visibilityScope)}
                      className="px-2.5 py-1 rounded-lg border font-semibold flex items-center gap-1 cursor-pointer"
                      style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
                    >
                      {pin.visibilityScope === 'gm_only' ? (
                        <>
                          <Eye size={13} aria-hidden="true" />
                          <span>Revelar aos Jogadores</span>
                        </>
                      ) : (
                        <>
                          <EyeOff size={13} aria-hidden="true" />
                          <span>Ocultar (GM)</span>
                        </>
                      )}
                    </button>

                    <button
                      type="button"
                      onClick={() => setConfirmDeletePin({ id: pin.id, title: pin.title })}
                      aria-label={`Excluir baú ${pin.title}`}
                      className="px-2 py-1 rounded-lg border font-semibold flex items-center gap-1 cursor-pointer"
                      style={{
                        background: 'var(--bg-surface)',
                        borderColor: 'var(--border-subtle)',
                        color: 'var(--status-err)',
                      }}
                    >
                      <Trash2 size={12} aria-hidden="true" />
                      <span>Excluir Baú</span>
                    </button>
                  </div>
                )}
              </div>

              {pinItems.length === 0 ? (
                <div style={{ color: 'var(--fg-muted)' }}>Contêiner vazio.</div>
              ) : (
                <div className="cq-cards-grid">
                  {pinItems.map((it) => (
                    <div
                      key={it.id}
                      className="rounded-xl border p-3 flex items-center justify-between gap-2"
                      style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
                    >
                      <div className="min-w-0">
                        <strong className="truncate block">
                          {it.name} {it.quantity > 1 ? `×${it.quantity}` : ''}
                        </strong>
                        {it.description && (
                          <span className="text-[11px] truncate block" style={{ color: 'var(--fg-muted)' }}>
                            {it.description}
                          </span>
                        )}
                      </div>
                      <div className="flex gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => openTransferModal(it)}
                          className="px-2.5 py-1 rounded-lg border font-semibold flex items-center gap-1 cursor-pointer"
                          style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                        >
                          <ArrowRightLeft size={12} aria-hidden="true" />
                          <span>Pegar / Mover</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => void openHistoryModal(it)}
                          aria-label="Histórico do item"
                          className="p-1.5 rounded-lg border cursor-pointer"
                          style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                        >
                          <History size={13} aria-hidden="true" />
                        </button>
                        {(isGm || it.createdBy === user?.id) && (
                          <button
                            type="button"
                            onClick={() => void handleDeleteItemDirect(it.id)}
                            aria-label={`Excluir item ${it.name}`}
                            title="Excluir item diretamente sem precisar transferir"
                            className="p-1.5 rounded-lg border cursor-pointer"
                            style={{
                              background: 'var(--bg-elevated)',
                              borderColor: 'var(--border-subtle)',
                              color: 'var(--status-err)',
                            }}
                          >
                            <Trash2 size={13} aria-hidden="true" />
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          );
        })}

        {lostItems.length > 0 && (
          <div
            className="rounded-xl border p-4 flex flex-col gap-2.5"
            style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
          >
            <strong className="font-display text-sm" style={{ color: 'var(--fg-secondary)' }}>
              Itens Perdidos ou Destruídos ({lostItems.length})
            </strong>
            <div className="cq-cards-grid">
              {lostItems.map((it) => (
                <div
                  key={it.id}
                  className="rounded-xl border p-3 flex items-center justify-between gap-2"
                  style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
                >
                  <div>
                    <strong>{it.name}</strong>
                    <div className="text-[11px]" style={{ color: 'var(--fg-muted)' }}>
                      {it.lostReason ?? 'Perdido/Destruído'}
                    </div>
                  </div>
                  <div className="flex gap-1.5">
                    {isGm && (
                      <button
                        type="button"
                        onClick={() => openTransferModal(it)}
                        className="px-2 py-1 rounded border font-semibold cursor-pointer"
                        style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                      >
                        Recuperar
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => void openHistoryModal(it)}
                      aria-label="Histórico do item"
                      className="p-1.5 rounded border cursor-pointer"
                      style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                    >
                      <History size={13} aria-hidden="true" />
                    </button>
                    {isGm && (
                      <button
                        type="button"
                        onClick={() => void handleDeleteItemDirect(it.id)}
                        aria-label={`Excluir permanentemente ${it.name}`}
                        title="Excluir item permanentemente"
                        className="p-1.5 rounded border cursor-pointer"
                        style={{
                          background: 'var(--bg-elevated)',
                          borderColor: 'var(--border-subtle)',
                          color: 'var(--status-err)',
                        }}
                      >
                        <Trash2 size={13} aria-hidden="true" />
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </section>
  );

  return (
    <AppShell
      title={workspace.adventure.name}
      subtitle={`Campanha: ${workspace.campaign.name} • ${
        stage2.activeSession
          ? `Sessão #${stage2.activeSession.sessionNumber} AO VIVO`
          : 'Modo Preparação / Mesa'
      }`}
      actions={
        <>
          {/* Live Adventure Room Presence Chips */}
          {presenceMembers.length > 0 && (
            <div
              className="hidden sm:flex items-center gap-1.5 px-2.5 py-1 rounded-xl border text-xs"
              style={{
                background: 'var(--bg-elevated)',
                borderColor: 'var(--border-subtle)',
              }}
              title={presenceMembers
                .map(
                  (m) =>
                    `${m.displayName} (${m.role === 'gm' ? 'Mestre' : m.role === 'co_gm' ? 'Co-Mestre' : 'Jogador'} • ${m.deviceTypes.includes('mobile') ? 'Celular' : 'Desktop'})`
                )
                .join(' | ')}
            >
              <Users size={13} style={{ color: 'var(--status-ok)' }} aria-hidden="true" />
              <span className="font-semibold" style={{ color: 'var(--fg-secondary)' }}>
                {presenceMembers.length} na mesa:
              </span>
              <div className="flex items-center gap-1">
                {presenceMembers.slice(0, 5).map((m) => (
                  <span
                    key={m.userId}
                    className="px-1.5 py-0.5 rounded-md font-bold text-[10px] inline-flex items-center gap-1"
                    style={{
                      background:
                        m.role === 'gm' || m.role === 'co_gm'
                          ? 'var(--accent-amber-soft)'
                          : 'var(--bg-surface)',
                      color:
                        m.role === 'gm' || m.role === 'co_gm'
                          ? 'var(--accent-amber)'
                          : 'var(--fg-primary)',
                      border: '1px solid var(--border-subtle)',
                    }}
                  >
                    <span>{m.displayName.split(' ')[0]}</span>
                    {m.deviceTypes.includes('mobile') && (
                      <Smartphone size={10} aria-hidden="true" />
                    )}
                  </span>
                ))}
              </div>
            </div>
          )}

          <Link
            to={`/campaigns/${workspace.campaign.id}`}
            className="px-3 py-1.5 rounded-xl border text-xs font-semibold flex items-center gap-1.5 no-underline"
            style={{
              background: 'var(--bg-elevated)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--fg-secondary)',
            }}
          >
            <ArrowLeft size={14} aria-hidden="true" />
            <span className="hidden sm:inline">Campanha</span>
          </Link>

          <button
            type="button"
            onClick={() => {
              setCKind('pc');
              setCControllerId(isGm ? '' : (user?.id ?? ''));
              setCVisibility('public');
              setNewCreatureOpen(true);
            }}
            className="px-3.5 py-1.5 rounded-xl text-xs font-bold flex items-center gap-1.5 cursor-pointer"
            style={{ background: 'var(--accent-amber)', color: 'var(--accent-amber-fg)' }}
          >
            <Plus size={15} aria-hidden="true" />
            <span>Nova Ficha</span>
          </button>
        </>
      }
    >
      {/* ====================================================================
          LIVE TABLETOP CLOCK & WEATHER STATUS BAR (Responsive Monitor & Mobile)
         ==================================================================== */}
      <section
        className="rounded-2xl border p-3 sm:p-4 flex flex-wrap items-center justify-between gap-3 text-xs"
        style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-strong)' }}
      >
        <div className="flex flex-wrap items-center gap-2.5">
          {/* Canonical Clock */}
          <div
            className="px-3 py-1.5 rounded-xl border flex items-center gap-2"
            style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
          >
            <Clock size={15} style={{ color: 'var(--accent-amber)' }} aria-hidden="true" />
            <strong className="font-mono-tabular text-sm">
              {formatInGameTick(workspace.adventure.currentTick)}
            </strong>

            {isGm ? (
              <div className="flex flex-wrap items-center gap-1.5">
                <select
                  value={workspace.adventure.clockScale}
                  onChange={(e) => void handleChangeClockScale(e.target.value as ClockScale)}
                  aria-label="Escala do relógio"
                  className="px-2 py-0.5 rounded-lg border text-[11px] font-semibold"
                  style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
                >
                  {Object.entries(CLOCK_SCALE_LABELS).map(([k, lbl]) => (
                    <option key={k} value={k}>
                      {k === 'custom'
                        ? `Personalizado (${formatClockStepDuration(workspace.adventure.secondsPerStep)})`
                        : lbl}
                    </option>
                  ))}
                </select>

                {workspace.adventure.clockScale === 'custom' && (
                  <div className="inline-flex items-center gap-1">
                    <input
                      type="number"
                      min={1}
                      max={9999}
                      aria-label="Valor customizado de tempo do turno"
                      value={customClockAmount}
                      onChange={(e) => {
                        const v = Math.max(1, Number(e.target.value) || 1);
                        setCustomClockAmount(v);
                      }}
                      onBlur={() =>
                        void handleSaveCustomClockDuration(customClockAmount, customClockUnit)
                      }
                      className="w-14 px-2 py-0.5 rounded-lg border font-mono-tabular font-bold text-[11px]"
                      style={{ background: 'var(--bg-inset)', borderColor: 'var(--accent-amber)' }}
                    />
                    <select
                      aria-label="Unidade de tempo do turno customizado"
                      value={customClockUnit}
                      onChange={(e) => {
                        const u = e.target.value as 's' | 'm' | 'h' | 'd';
                        setCustomClockUnit(u);
                        void handleSaveCustomClockDuration(customClockAmount, u);
                      }}
                      className="px-1.5 py-0.5 rounded-lg border text-[11px] font-semibold"
                      style={{ background: 'var(--bg-inset)', borderColor: 'var(--accent-amber)' }}
                    >
                      <option value="s">seg</option>
                      <option value="m">min</option>
                      <option value="h">horas</option>
                      <option value="d">dias</option>
                    </select>
                  </div>
                )}
              </div>
            ) : (
              <span style={{ color: 'var(--fg-muted)' }}>
                (
                {workspace.adventure.clockScale === 'custom'
                  ? `Turno: ${formatClockStepDuration(workspace.adventure.secondsPerStep)}`
                  : CLOCK_SCALE_LABELS[workspace.adventure.clockScale]}
                )
              </span>
            )}
          </div>

          {isGm && (
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  setTurnConfSteps(1);
                  setTurnConfOpen(true);
                }}
                className="px-3 py-1.5 rounded-xl font-bold flex items-center gap-1 cursor-pointer"
                style={{ background: 'var(--accent-amber)', color: 'var(--accent-amber-fg)' }}
              >
                <span>+1 Turno</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setTurnConfSteps(3);
                  setTurnConfOpen(true);
                }}
                title="Avançar múltiplos turnos com conferência"
                className="px-2.5 py-1.5 rounded-xl border font-semibold flex items-center gap-1 cursor-pointer"
                style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
              >
                <FastForward size={13} aria-hidden="true" />
                <span>+N</span>
              </button>
            </div>
          )}
        </div>

        {/* Active Initiative Turn + Weather Badges */}
        <div className="flex flex-wrap items-center gap-2">
          {activeTracker && currentTurnParticipant && (
            <span
              className="px-3 py-1.5 rounded-xl border font-bold flex items-center gap-1.5"
              style={{
                background: 'var(--bg-elevated)',
                borderColor: 'var(--accent-amber)',
                color: 'var(--accent-amber)',
              }}
            >
              <Swords size={14} aria-hidden="true" />
              <span>
                Turno: {currentTurnParticipant.creatureName} (R{activeTracker.roundNumber})
              </span>
            </span>
          )}

          {activeEnvironments.length === 0 ? (
            <span className="px-2.5 py-1 rounded-lg border" style={{ borderColor: 'var(--border-subtle)', color: 'var(--fg-muted)' }}>
              Clima Estável
            </span>
          ) : (
            activeEnvironments.map((env) => (
              <span
                key={env.id}
                className="px-3 py-1.5 rounded-xl border font-bold flex items-center gap-1.5"
                style={{
                  background: 'var(--accent-amber-soft)',
                  borderColor: 'var(--accent-amber)',
                  color: 'var(--accent-amber)',
                }}
              >
                <CloudSnow size={14} aria-hidden="true" />
                <span>{env.name}</span>
              </span>
            ))
          )}
        </div>
      </section>

      {!isDesktopViewport ? (
        <>
          {/* ================================================================
              MOBILE / COMPACT WINDOW MODE BAR (`< 1024px` ONLY)
             ================================================================ */}
          <div className="rpg-tablist" role="tablist" aria-label="Abas da mesa compacta">
            {(
              [
                { id: 'map', label: `Mapa (${stage3.maps.length})` },
                { id: 'sheet', label: 'Ficha' },
                { id: 'vehicles', label: `Veículos (${(workspace.vehicles ?? []).length})` },
                { id: 'dice', label: `Dados (${stage2.rollRequests.length})` },
                { id: 'interactions', label: 'NPCs & Troca' },
                { id: 'turns_weather', label: 'Turnos/Clima' },
                { id: 'mural', label: 'Mural' },
                { id: 'chronicle', label: 'Crônica' },
                { id: 'roster', label: `Elenco (${workspace.creatures.length})` },
                { id: 'containers', label: 'Baús' },
              ] as Array<{ id: MobileMode; label: string }>
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={mobileMode === tab.id}
                onClick={(e) => {
                  setMobileMode(tab.id);
                  e.currentTarget.scrollIntoView({
                    block: 'nearest',
                    inline: 'nearest',
                    container: 'nearest',
                  } as ScrollIntoViewOptions);
                }}
                className="rpg-tab"
              >
                <span>{tab.label}</span>
              </button>
            ))}
          </div>

          <div>
            {mobileMode === 'map' && (
              <MapWorkspacePanel
                workspace={workspace}
                stage2={stage2}
                stage3={stage3}
                currentUserId={user?.id ?? ''}
                socket={socket}
                onRefresh={loadAll}
                onOpenCreatureSheet={(cid) => {
                  setSelectedCreatureId(cid);
                  setMobileMode('sheet');
                }}
              />
            )}

            {mobileMode === 'sheet' &&
              (activeCreature ? (
                <CreatureSheetPanel
                  workspace={workspace}
                  stage2={stage2}
                  creature={activeCreature}
                  currentRoomName={currentRoomByCreatureId.get(activeCreature.id)?.name ?? null}
                  currentUserId={user?.id ?? ''}
                  onRefresh={loadAll}
                  onSelectCreature={(cid) => {
                    setSelectedCreatureId(cid);
                    setMobileMode('sheet');
                  }}
                  onOpenNewItemModal={(cid) => openNewItemModal('creature', cid)}
                  onOpenTransferModal={openTransferModal}
                  onOpenHistoryModal={(it) => void openHistoryModal(it)}
                />
              ) : (
                <div className="p-6 text-center text-xs" style={{ color: 'var(--fg-muted)' }}>
                  Crie uma ficha para começar.
                </div>
              ))}

            {mobileMode === 'vehicles' && (
              <VehiclesPanel
                workspace={workspace}
                currentUserId={user?.id ?? ''}
                onRefresh={loadAll}
                onOpenNewItemInCargo={(pinId) => openNewItemModal('map_pin', pinId)}
                onOpenTransferModal={openTransferModal}
                onOpenHistoryModal={(it) => void openHistoryModal(it)}
              />
            )}

            {(mobileMode === 'dice' ||
              mobileMode === 'interactions' ||
              mobileMode === 'turns_weather') && (
              <LiveSidePanel
                workspace={workspace}
                stage2={stage2}
                stage3={stage3}
                currentUserId={user?.id ?? ''}
                selectedCreatureId={selectedCreatureId}
                forcedTab={mobileMode}
                onRefresh={loadAll}
              />
            )}

            {mobileMode === 'mural' && (
              <MuralAndChroniclePanel
                mode="mural"
                workspace={workspace}
                stage2={stage2}
                currentUserId={user?.id ?? ''}
                onRefresh={loadAll}
              />
            )}

            {mobileMode === 'chronicle' && (
              <MuralAndChroniclePanel
                mode="chronicle"
                workspace={workspace}
                stage2={stage2}
                currentUserId={user?.id ?? ''}
                onRefresh={loadAll}
              />
            )}

            {mobileMode === 'containers' && renderContainersSection()}

            {mobileMode === 'roster' && (
              <section
                className="rounded-2xl border p-4 flex flex-col gap-3 text-xs"
                style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
              >
                {workspace.creatures.map((c) => {
                  const rm = currentRoomByCreatureId.get(c.id);
                  return (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => {
                        setSelectedCreatureId(c.id);
                        setMobileMode('sheet');
                      }}
                      className="p-3 rounded-xl border text-left flex items-center justify-between gap-2 cursor-pointer"
                      style={{
                        background:
                          c.id === selectedCreatureId
                            ? 'var(--accent-amber-soft)'
                            : 'var(--bg-elevated)',
                        borderColor:
                          c.id === selectedCreatureId
                            ? 'var(--accent-amber)'
                            : 'var(--border-subtle)',
                      }}
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <strong>{c.name}</strong>
                        {rm && (
                          <span
                            className="px-2 py-0.5 rounded-full text-[10px] font-bold"
                            style={{
                              background: 'var(--bg-surface)',
                              border: `1px solid ${rm.color}`,
                            }}
                          >
                            🏛️ {rm.name}
                          </span>
                        )}
                      </div>
                      <span style={{ color: 'var(--fg-muted)' }}>{c.kind}</span>
                    </button>
                  );
                })}
              </section>
            )}
          </div>
        </>
      ) : (
        /* ====================================================================
            DESKTOP MONITOR FLUID 3-ZONE TABLETOP WORKSPACE (`>= 1024px` ONLY)
           ==================================================================== */
        <div className="grid grid-cols-12 gap-5 items-start">
        {/* Left/Center Main Interactive Area (8 cols) */}
        <div className="lg:col-span-8 flex flex-col gap-4 min-w-0">
          <div className="rpg-tablist" role="tablist" aria-label="Área central da mesa">
            <button
              type="button"
              role="tab"
              aria-selected={centerMode === 'map'}
              onClick={() => setCenterMode('map')}
              className="rpg-tab"
            >
              <span>Mapa Macro &amp; Tático ({stage3.maps.length})</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={centerMode === 'sheets'}
              onClick={() => setCenterMode('sheets')}
              className="rpg-tab"
            >
              <span>Fichas, Bestiário &amp; Lembranças</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={centerMode === 'vehicles'}
              onClick={() => setCenterMode('vehicles')}
              className="rpg-tab"
            >
              <span>Veículos ({(workspace.vehicles ?? []).length})</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={centerMode === 'mural'}
              onClick={() => setCenterMode('mural')}
              className="rpg-tab"
            >
              <span>Mural &amp; Regras ({stage2.muralPosts.length})</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={centerMode === 'chronicle'}
              onClick={() => setCenterMode('chronicle')}
              className="rpg-tab"
            >
              <span>Crônica / Momento ({stage2.narrativeLogs.length})</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={centerMode === 'containers'}
              onClick={() => setCenterMode('containers')}
              className="rpg-tab"
            >
              <span>Baús &amp; Espólio ({workspace.lootContainers.length})</span>
            </button>
          </div>

          {centerMode === 'map' && (
            <MapWorkspacePanel
              workspace={workspace}
              stage2={stage2}
              stage3={stage3}
              currentUserId={user?.id ?? ''}
              socket={socket}
              onRefresh={loadAll}
              onOpenCreatureSheet={(cid) => {
                setSelectedCreatureId(cid);
                setCenterMode('sheets');
              }}
            />
          )}

          {centerMode === 'sheets' && (
            <div className="flex flex-col gap-4">
              {/* Compact Horizontal Creature Selector Bar for Wide Monitor Space */}
              <div
                className="rounded-2xl border p-3 flex flex-wrap items-center justify-between gap-2 text-xs"
                style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
              >
                <div className="flex flex-wrap items-center gap-1.5">
                  {(
                    [
                      { id: 'all', label: 'Todos' },
                      { id: 'pc', label: 'PCs' },
                      { id: 'companion', label: 'Pets/Mont.' },
                      ...(isGm
                        ? [
                            { id: 'npc', label: 'NPCs' },
                            { id: 'monster_template', label: 'Bestiário' },
                            { id: 'monster_instance', label: 'Combate' },
                          ]
                        : []),
                    ] as Array<{ id: 'all' | CreatureKind; label: string }>
                  ).map((chip) => {
                    const active = rosterFilter === chip.id;
                    return (
                      <button
                        key={chip.id}
                        type="button"
                        onClick={() => setRosterFilter(chip.id)}
                        className="px-2.5 py-1 rounded-full text-[11px] font-semibold border cursor-pointer"
                        style={{
                          background: active ? 'var(--accent-amber)' : 'var(--bg-elevated)',
                          borderColor: active ? 'var(--accent-amber)' : 'var(--border-subtle)',
                          color: active ? 'var(--accent-amber-fg)' : 'var(--fg-secondary)',
                        }}
                      >
                        {chip.label}
                      </button>
                    );
                  })}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {activeCreature && currentRoomByCreatureId.get(activeCreature.id) && (
                    <span
                      className="px-2.5 py-1 rounded-full font-bold"
                      style={{
                        background: 'var(--accent-amber-soft)',
                        border: `1px solid ${currentRoomByCreatureId.get(activeCreature.id)!.color}`,
                      }}
                    >
                      🏛️ {currentRoomByCreatureId.get(activeCreature.id)!.name}
                    </span>
                  )}
                  <select
                    value={activeCreature?.id ?? ''}
                    onChange={(e) => setSelectedCreatureId(e.target.value)}
                    aria-label="Selecionar criatura ativa"
                    className="px-3 py-1.5 rounded-xl border font-bold min-w-56"
                    style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-strong)' }}
                  >
                    {filteredCreatures.length === 0 ? (
                      <option value="">Nenhuma ficha neste filtro</option>
                    ) : (
                      filteredCreatures.map((c) => {
                        const rm = currentRoomByCreatureId.get(c.id);
                        return (
                          <option key={c.id} value={c.id}>
                            {c.name} ({c.kind.toUpperCase()}
                            {rm ? ` • 🏛️ ${rm.name}` : ''}
                            {c.visibilityScope === 'gm_only' ? ' • GM' : ''})
                          </option>
                        );
                      })
                    )}
                  </select>
                </div>
              </div>

              {activeCreature ? (
                <CreatureSheetPanel
                  workspace={workspace}
                  stage2={stage2}
                  creature={activeCreature}
                  currentRoomName={currentRoomByCreatureId.get(activeCreature.id)?.name ?? null}
                  currentUserId={user?.id ?? ''}
                  onRefresh={loadAll}
                  onSelectCreature={(cid) => setSelectedCreatureId(cid)}
                  onOpenNewItemModal={(cid) => openNewItemModal('creature', cid)}
                  onOpenTransferModal={openTransferModal}
                  onOpenHistoryModal={(it) => void openHistoryModal(it)}
                />
              ) : (
                <div
                  className="rounded-2xl border p-10 text-center text-xs"
                  style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
                >
                  Nenhuma ficha selecionada. Clique em <strong>+ Nova Ficha</strong> no canto
                  superior direito.
                </div>
              )}
            </div>
          )}

          {centerMode === 'vehicles' && (
            <VehiclesPanel
              workspace={workspace}
              currentUserId={user?.id ?? ''}
              onRefresh={loadAll}
              onOpenNewItemInCargo={(pinId) => openNewItemModal('map_pin', pinId)}
              onOpenTransferModal={openTransferModal}
              onOpenHistoryModal={(it) => void openHistoryModal(it)}
            />
          )}

          {centerMode === 'mural' && (
            <MuralAndChroniclePanel
              mode="mural"
              workspace={workspace}
              stage2={stage2}
              currentUserId={user?.id ?? ''}
              onRefresh={loadAll}
            />
          )}

          {centerMode === 'chronicle' && (
            <MuralAndChroniclePanel
              mode="chronicle"
              workspace={workspace}
              stage2={stage2}
              currentUserId={user?.id ?? ''}
              onRefresh={loadAll}
            />
          )}

          {centerMode === 'containers' && renderContainersSection()}
        </div>

        {/* Right Persistent Live Side Panel (4 cols) */}
        <div className="lg:col-span-4 min-w-0 sticky top-20">
          <LiveSidePanel
            workspace={workspace}
            stage2={stage2}
            stage3={stage3}
            currentUserId={user?.id ?? ''}
            selectedCreatureId={selectedCreatureId}
            onRefresh={loadAll}
          />
        </div>
      </div>
      )}

      {/* Turn Conference Modal (2-Step Clock Advance) */}
      <TurnConferenceModal
        adventureId={workspace.adventure.id}
        open={turnConfOpen}
        initialSteps={turnConfSteps}
        onClose={() => setTurnConfOpen(false)}
        onConfirmed={loadAll}
      />

      {/* Shared Modals: Create Creature, Create Pin, Create Item, Transfer, History */}
      <LightDismissDialog
        open={newCreatureOpen}
        onClose={() => setNewCreatureOpen(false)}
        size="md"
        title="Criar Nova Criatura"
      >
        <form onSubmit={(e) => void handleCreateCreature(e)} className="flex flex-col gap-3 text-xs">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="flex flex-col gap-1">
              <span className="font-semibold">Nome</span>
              <input
                required
                value={cName}
                onChange={(e) => setCName(e.target.value)}
                className="px-3 py-2.5 rounded-xl border"
                style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="font-semibold">Categoria</span>
              <select
                value={cKind}
                onChange={(e) => {
                  const k = e.target.value as CreatureKind;
                  setCKind(k);
                  setCVisibility(k === 'pc' ? 'public' : 'gm_only');
                }}
                className="px-3 py-2.5 rounded-xl border"
                style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
              >
                <option value="pc">Personagem Jogador (PC)</option>
                <option value="companion">Companheiro / Montaria</option>
                {isGm && (
                  <>
                    <option value="npc">NPC</option>
                    <option value="monster_template">Molde do Bestiário</option>
                    <option value="monster_instance">Criatura de Combate</option>
                  </>
                )}
              </select>
            </label>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="flex flex-col gap-1">
              <span className="font-semibold">Tamanho</span>
              <select
                value={cSize}
                onChange={(e) => setCSize(e.target.value as typeof cSize)}
                className="px-3 py-2.5 rounded-xl border"
                style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
              >
                <option value="small">Pequeno (0.5)</option>
                <option value="medium">Médio (1×1)</option>
                <option value="large">Grande (2×2)</option>
                <option value="huge">Enorme (3×3)</option>
              </select>
            </label>

            {isGm && (
              <label className="flex flex-col gap-1">
                <span className="font-semibold">Controlador</span>
                <select
                  value={cControllerId}
                  onChange={(e) => setCControllerId(e.target.value)}
                  className="px-3 py-2.5 rounded-xl border"
                  style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
                >
                  <option value="">Mestre (GM)</option>
                  {workspace.campaign.members.map((m) => (
                    <option key={m.userId} value={m.userId}>
                      {m.displayName} (@{m.username})
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>

          <button
            type="submit"
            className="py-3 px-4 rounded-xl text-sm font-bold cursor-pointer"
            style={{ background: 'var(--accent-amber)', color: 'var(--accent-amber-fg)' }}
          >
            Criar Ficha
          </button>
        </form>
      </LightDismissDialog>

      <LightDismissDialog
        open={newPinOpen}
        onClose={() => setNewPinOpen(false)}
        title="Novo Baú / Local de Item"
      >
        <form onSubmit={(e) => void handleCreatePin(e)} className="flex flex-col gap-3 text-xs">
          <label className="flex flex-col gap-1">
            <span className="font-semibold">Título</span>
            <input
              required
              value={pinTitle}
              onChange={(e) => setPinTitle(e.target.value)}
              className="px-3 py-2 rounded-xl border"
              style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="font-semibold">Descrição</span>
            <input
              value={pinDesc}
              onChange={(e) => setPinDesc(e.target.value)}
              className="px-3 py-2 rounded-xl border"
              style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="font-semibold">Visibilidade</span>
            <select
              value={pinVisibility}
              onChange={(e) => setPinVisibility(e.target.value as VisibilityScope)}
              className="px-3 py-2 rounded-xl border"
              style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
            >
              <option value="gm_only">Oculto do Mestre</option>
              <option value="public">Público</option>
            </select>
          </label>
          <button
            type="submit"
            className="py-2.5 px-4 rounded-xl font-bold cursor-pointer"
            style={{ background: 'var(--accent-amber)', color: 'var(--accent-amber-fg)' }}
          >
            Criar Baú
          </button>
        </form>
      </LightDismissDialog>

      <LightDismissDialog
        open={newItemOpen}
        onClose={() => setNewItemOpen(false)}
        size="md"
        title="Registrar Novo Item"
      >
        <form onSubmit={(e) => void handleCreateItem(e)} className="flex flex-col gap-3 text-xs">
          {/* Explicit Destination Picker: Choose Which Chest or Character Inventory! */}
          <div
            className="rounded-xl border p-3 flex flex-col gap-2.5"
            style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
          >
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {isGm ? (
                <label className="flex flex-col gap-1">
                  <span className="font-semibold">Onde Guardar o Item</span>
                  <select
                    value={itemContainerType}
                    onChange={(e) => {
                      const nextType = e.target.value as ItemContainerType;
                      setItemContainerType(nextType);
                      if (nextType === 'map_pin' && !itemPinId && workspace.lootContainers[0]) {
                        setItemPinId(workspace.lootContainers[0].id);
                      }
                      if (nextType === 'creature' && !itemCreatureId && workspace.creatures[0]) {
                        const firstEligible = workspace.creatures.find(
                          (c) => c.kind !== 'monster_template'
                        );
                        if (firstEligible) setItemCreatureId(firstEligible.id);
                      }
                    }}
                    className="px-3 py-2 rounded-xl border font-semibold"
                    style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
                  >
                    <option value="map_pin">📦 Baú / Contêiner / Bagageiro</option>
                    <option value="creature">🎒 Inventário de Personagem / NPC</option>
                  </select>
                </label>
              ) : (
                <div className="flex flex-col justify-center">
                  <span className="font-semibold">Destino do Item</span>
                  <span style={{ color: 'var(--fg-muted)' }}>Inventário da sua Ficha / Montaria</span>
                </div>
              )}

              {itemContainerType === 'map_pin' && isGm ? (
                workspace.lootContainers.length === 0 ? (
                  <div className="flex flex-col justify-between gap-1">
                    <span className="font-semibold" style={{ color: 'var(--status-warn)' }}>
                      Nenhum baú criado ainda
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setNewItemOpen(false);
                        setNewPinOpen(true);
                      }}
                      className="px-3 py-2 rounded-xl border font-bold cursor-pointer"
                      style={{
                        background: 'var(--bg-surface)',
                        borderColor: 'var(--accent-amber)',
                        color: 'var(--accent-amber)',
                      }}
                    >
                      + Criar Primeiro Baú Agora
                    </button>
                  </div>
                ) : (
                  <label className="flex flex-col gap-1">
                    <span className="font-semibold">Escolher Baú / Contêiner</span>
                    <select
                      required
                      value={itemPinId}
                      onChange={(e) => setItemPinId(e.target.value)}
                      className="px-3 py-2 rounded-xl border font-semibold"
                      style={{ background: 'var(--bg-inset)', borderColor: 'var(--accent-amber)' }}
                    >
                      {workspace.lootContainers.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.title} ({p.visibilityScope === 'gm_only' ? 'Oculto GM' : 'Público'})
                        </option>
                      ))}
                    </select>
                  </label>
                )
              ) : (
                <label className="flex flex-col gap-1">
                  <span className="font-semibold">Escolher Ficha / Inventário</span>
                  <select
                    required
                    value={itemCreatureId}
                    onChange={(e) => setItemCreatureId(e.target.value)}
                    className="px-3 py-2 rounded-xl border font-semibold"
                    style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
                  >
                    {workspace.creatures
                      .filter(
                        (c) =>
                          c.kind !== 'monster_template' &&
                          (isGm || c.ownerUserId === user?.id || c.controllerUserId === user?.id)
                      )
                      .map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name} ({c.kind.toUpperCase()})
                        </option>
                      ))}
                  </select>
                </label>
              )}
            </div>

            {isGm && (
              <label className="flex items-center justify-between gap-2">
                <span style={{ color: 'var(--fg-muted)' }}>Visibilidade do Item:</span>
                <select
                  value={itemVisibility}
                  onChange={(e) => setItemVisibility(e.target.value as VisibilityScope)}
                  className="px-2.5 py-1 rounded-lg border font-semibold"
                  style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
                >
                  <option value="public">Público (Visível quando o baú/ficha é visível)</option>
                  <option value="gm_only">Apenas Mestre (Item Secreto)</option>
                </select>
              </label>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <label className="sm:col-span-2 flex flex-col gap-1">
              <span className="font-semibold">Nome do Item</span>
              <input
                required
                value={itemName}
                onChange={(e) => setItemName(e.target.value)}
                className="px-3 py-2 rounded-xl border"
                style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="font-semibold">Quantidade</span>
              <input
                type="number"
                min={1}
                value={itemQty}
                onChange={(e) => setItemQty(Number(e.target.value))}
                className="px-3 py-2 rounded-xl border font-mono-tabular"
                style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
              />
            </label>
          </div>

          <label className="flex flex-col gap-1">
            <span className="font-semibold">Descrição / Conteúdo</span>
            <textarea
              rows={2}
              value={itemDesc}
              onChange={(e) => setItemDesc(e.target.value)}
              className="px-3 py-2 rounded-xl border"
              style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
            />
          </label>

          <div className="grid grid-cols-3 gap-2.5">
            <label className="flex flex-col gap-1">
              <span className="font-semibold">Peso (kg)</span>
              <input
                type="number"
                step="0.1"
                value={itemWeight}
                onChange={(e) => setItemWeight(e.target.value)}
                className="px-2.5 py-1.5 rounded-xl border font-mono-tabular"
                style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="font-semibold">Dano</span>
              <input
                value={itemDmg}
                onChange={(e) => setItemDmg(e.target.value)}
                className="px-2.5 py-1.5 rounded-xl border font-mono-tabular"
                style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="font-semibold">Bônus CA</span>
              <input
                type="number"
                value={itemArmor}
                onChange={(e) => setItemArmor(e.target.value)}
                className="px-2.5 py-1.5 rounded-xl border font-mono-tabular"
                style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
              />
            </label>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={itemIsLight}
                onChange={(e) => setItemIsLight(e.target.checked)}
              />
              <span>É Fonte de Luz (Tocha — 1h ligada ao relógio)</span>
            </label>

            <label
              className="px-3 py-1.5 rounded-xl border font-semibold cursor-pointer"
              style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
            >
              <span>{itemImageUrl ? '✓ Arte Anexada' : '📷 Subir Imagem'}</span>
              <input
                type="file"
                accept="image/*"
                onChange={(e) => void handleUploadItemImage(e)}
                className="hidden"
              />
            </label>
          </div>

          {itemError && (
            <div role="alert" className="font-semibold" style={{ color: 'var(--status-err)' }}>
              {itemError}
            </div>
          )}

          <button
            type="submit"
            disabled={itemContainerType === 'map_pin' && workspace.lootContainers.length === 0}
            className="py-2.5 px-4 rounded-xl font-bold cursor-pointer disabled:opacity-45"
            style={{ background: 'var(--accent-amber)', color: 'var(--accent-amber-fg)' }}
          >
            Salvar Item
          </button>
        </form>
      </LightDismissDialog>

      <LightDismissDialog
        open={Boolean(transferItem)}
        onClose={() => setTransferItem(null)}
        title={`Mover Item: ${transferItem?.name ?? ''}`}
      >
        <form onSubmit={(e) => void handleConfirmTransfer(e)} className="flex flex-col gap-3 text-xs">
          <label className="flex flex-col gap-1">
            <span className="font-semibold">Destino</span>
            <select
              value={toType}
              onChange={(e) => setToType(e.target.value as ItemContainerType)}
              className="px-3 py-2.5 rounded-xl border"
              style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
            >
              <option value="creature">Inventário de Criatura / Montaria</option>
              <option value="map_pin">Largar em Baú / Bagageiro de Veículo</option>
              <option value="lost_destroyed">Perdido / Destruído</option>
            </select>
          </label>

          {toType === 'creature' && (
            <select
              value={toCreatureId}
              onChange={(e) => setToCreatureId(e.target.value)}
              className="px-3 py-2.5 rounded-xl border"
              style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
            >
              {workspace.creatures
                .filter((c) => c.kind !== 'monster_template')
                .map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
            </select>
          )}

          {toType === 'map_pin' && (
            <select
              value={toPinId}
              onChange={(e) => setToPinId(e.target.value)}
              className="px-3 py-2.5 rounded-xl border"
              style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
            >
              {workspace.lootContainers.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.title}
                </option>
              ))}
            </select>
          )}

          <input
            placeholder="Observação / Motivo..."
            value={transferNotes}
            onChange={(e) => setTransferNotes(e.target.value)}
            className="px-3 py-2 rounded-xl border"
            style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
          />

          {transferError && (
            <div role="alert" className="font-semibold" style={{ color: 'var(--status-err)' }}>
              {transferError}
            </div>
          )}

          <button
            type="submit"
            className="py-2.5 px-4 rounded-xl font-bold cursor-pointer"
            style={{ background: 'var(--accent-amber)', color: 'var(--accent-amber-fg)' }}
          >
            Confirmar Movimentação
          </button>
        </form>
      </LightDismissDialog>

      <LightDismissDialog
        open={Boolean(historyItem)}
        onClose={() => setHistoryItem(null)}
        title={`Histórico: ${historyItem?.name ?? ''}`}
      >
        <div className="flex flex-col gap-2.5 text-xs">
          {historyRecords.map((h) => (
            <div
              key={h.id}
              className="p-3 rounded-xl border flex flex-col gap-1"
              style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
            >
              <div className="flex items-center justify-between">
                <strong className="uppercase" style={{ color: 'var(--accent-amber)' }}>
                  {h.eventType}
                </strong>
                <span className="font-mono-tabular text-[11px]" style={{ color: 'var(--fg-muted)' }}>
                  {formatInGameTick(h.inGameTick)}
                </span>
              </div>
              <div>
                {h.fromLabel ? `${h.fromLabel} → ` : ''}
                <strong>{h.toLabel}</strong>
              </div>
              <div style={{ color: 'var(--fg-muted)' }}>
                Por {h.actorDisplayName}
                {h.notes ? ` • "${h.notes}"` : ''}
              </div>
            </div>
          ))}
        </div>
      </LightDismissDialog>
      <LightDismissDialog
        open={Boolean(confirmDeletePin)}
        onClose={() => setConfirmDeletePin(null)}
        size="sm"
        title="Excluir Baú / Contêiner?"
        subtitle={
          confirmDeletePin
            ? `Tem certeza que deseja remover "${confirmDeletePin.title}" e excluir os itens guardados dentro dele?`
            : undefined
        }
      >
        <div className="flex justify-end gap-2 pt-2 text-xs">
          <button
            type="button"
            autoFocus
            onClick={() => setConfirmDeletePin(null)}
            className="px-4 py-2 rounded-xl border font-semibold cursor-pointer"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            Cancelar
          </button>
          <button
            type="button"
            onClick={() => {
              if (!confirmDeletePin) return;
              const targetId = confirmDeletePin.id;
              setConfirmDeletePin(null);
              void apiFetch(`/api/containers/${targetId}`, { method: 'DELETE' }).then(() =>
                loadAll()
              );
            }}
            className="px-4 py-2 rounded-xl font-bold cursor-pointer"
            style={{ background: 'var(--status-err)', color: '#ffffff' }}
          >
            Excluir Baú
          </button>
        </div>
      </LightDismissDialog>
    </AppShell>
  );
}
