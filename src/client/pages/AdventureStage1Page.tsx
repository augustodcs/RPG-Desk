import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  ArrowLeft,
  ArrowRightLeft,
  Box,
  Eye,
  EyeOff,
  History,
  PackagePlus,
  Plus,
  Users,
} from 'lucide-react';
import type {
  AdventureWorkspacePayload,
  CreatureKind,
  ItemContainerType,
  ItemHistoryRecord,
  ItemRecord,
} from '@shared/etapa1-types.ts';
import type { VisibilityScope } from '@shared/types.ts';
import { AppShell } from '../components/AppShell.tsx';
import { CreatureSheetPanel } from '../components/adventure/CreatureSheetPanel.tsx';
import { LightDismissDialog } from '../components/LightDismissDialog.tsx';
import { useAuth } from '../context/AuthContext.tsx';
import { apiFetch, uploadMediaFile } from '../lib/api.ts';

export function AdventureStage1Page() {
  const { id: adventureId } = useParams<{ id: string }>();
  const { user, socket } = useAuth();

  const [workspace, setWorkspace] = useState<AdventureWorkspacePayload | null>(null);
  const [selectedCreatureId, setSelectedCreatureId] = useState<string | null>(null);
  const [selectedPinId, setSelectedPinId] = useState<string | null>(null);
  const [viewTarget, setViewTarget] = useState<'creature' | 'containers'>('creature');

  // Mobile Ergonomic Mode Switcher (`< lg` screens)
  const [mobileSection, setMobileSection] = useState<'sheet' | 'roster' | 'containers'>('sheet');
  const [rosterFilter, setRosterFilter] = useState<'all' | CreatureKind>('all');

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

  // Transfer Item Modal
  const [transferItem, setTransferItem] = useState<ItemRecord | null>(null);
  const [toType, setToType] = useState<ItemContainerType>('creature');
  const [toCreatureId, setToCreatureId] = useState('');
  const [toPinId, setToPinId] = useState('');
  const [transferNotes, setTransferNotes] = useState('');

  // History Modal
  const [historyItem, setHistoryItem] = useState<ItemRecord | null>(null);
  const [historyRecords, setHistoryRecords] = useState<ItemHistoryRecord[]>([]);

  const loadWorkspace = useCallback(async () => {
    if (!adventureId) return;
    const data = await apiFetch<AdventureWorkspacePayload>(
      `/api/adventures/${adventureId}/workspace`
    );
    setWorkspace(data);

    setSelectedCreatureId((prev) => {
      if (prev && data.creatures.some((c) => c.id === prev)) return prev;
      // Default to logged-in player's own PC if available!
      const myPc = data.creatures.find(
        (c) =>
          c.kind === 'pc' &&
          (c.ownerUserId === user?.id || c.controllerUserId === user?.id)
      );
      return myPc?.id ?? data.creatures[0]?.id ?? null;
    });

    setSelectedPinId((prev) => {
      if (prev && data.lootContainers.some((p) => p.id === prev)) return prev;
      return data.lootContainers[0]?.id ?? null;
    });
  }, [adventureId, user?.id]);

  useEffect(() => {
    void loadWorkspace();
  }, [loadWorkspace]);

  // Real-time Socket.IO Room Subscription
  useEffect(() => {
    if (!socket || !adventureId) return;
    socket.emit('adventure:join', { adventureId });

    const onSync = (payload: { adventureId?: string }) => {
      if (!payload?.adventureId || payload.adventureId === adventureId) {
        void loadWorkspace();
      }
    };
    socket.on('adventure:sync', onSync);

    return () => {
      socket.emit('adventure:leave', { adventureId });
      socket.off('adventure:sync', onSync);
    };
  }, [socket, adventureId, loadWorkspace]);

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
    await loadWorkspace();
    setSelectedCreatureId(res.id);
    setViewTarget('creature');
    setMobileSection('sheet');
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
    await loadWorkspace();
    setSelectedPinId(res.id);
    setViewTarget('containers');
    setMobileSection('containers');
  }

  async function handleTogglePinVisibility(pinId: string, current: VisibilityScope) {
    const next = current === 'public' ? 'gm_only' : 'public';
    await apiFetch(`/api/containers/${pinId}`, {
      method: 'PATCH',
      json: { visibilityScope: next },
    });
    await loadWorkspace();
  }

  function openNewItemModal(
    defaultContainerType: ItemContainerType,
    defaultEntityId?: string
  ) {
    setItemContainerType(defaultContainerType);
    setItemCreatureId(
      defaultContainerType === 'creature'
        ? (defaultEntityId ?? workspace?.creatures[0]?.id ?? '')
        : (workspace?.creatures[0]?.id ?? '')
    );
    setItemPinId(
      defaultContainerType === 'map_pin'
        ? (defaultEntityId ?? workspace?.lootContainers[0]?.id ?? '')
        : (workspace?.lootContainers[0]?.id ?? '')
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
    await loadWorkspace();
  }

  function openTransferModal(item: ItemRecord) {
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
    await loadWorkspace();
  }

  async function openHistoryModal(item: ItemRecord) {
    setHistoryItem(item);
    const list = await apiFetch<ItemHistoryRecord[]>(`/api/items/${item.id}/history`);
    setHistoryRecords(list);
  }

  if (!workspace) {
    return (
      <AppShell title="Carregando Aventura..." subtitle="Sincronizando fichas e contêineres">
        <div className="text-xs" style={{ color: 'var(--fg-muted)' }}>
          Carregando...
        </div>
      </AppShell>
    );
  }

  const lostItems = workspace.items.filter((it) => it.containerType === 'lost_destroyed');

  return (
    <AppShell
      title={workspace.adventure.name}
      subtitle={`Campanha: ${workspace.campaign.name} • Papel: ${isGm ? 'Mestre (GM)' : 'Jogador'}`}
      actions={
        <>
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
      {/* Mobile-Only Ergonomic Mode Switcher (`< lg`) */}
      <div className="lg:hidden rpg-tablist" role="tablist" aria-label="Modo de visualização mobile">
        <button
          type="button"
          role="tab"
          aria-selected={mobileSection === 'sheet'}
          onClick={() => {
            setMobileSection('sheet');
            setViewTarget('creature');
          }}
          className="rpg-tab flex-1 justify-center"
        >
          <span>Ficha Ativa</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mobileSection === 'roster'}
          onClick={() => setMobileSection('roster')}
          className="rpg-tab flex-1 justify-center"
        >
          <Users size={14} aria-hidden="true" />
          <span>Elenco ({workspace.creatures.length})</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mobileSection === 'containers'}
          onClick={() => {
            setMobileSection('containers');
            setViewTarget('containers');
          }}
          className="rpg-tab flex-1 justify-center"
        >
          <Box size={14} aria-hidden="true" />
          <span>Baús ({workspace.lootContainers.length})</span>
        </button>
      </div>

      {/* Fluid Monitor Split-Pane (`lg:grid-cols-12`) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* Left Roster & Containers Rail (4 cols on lg, 3 cols on xl/ultrawide) */}
        <aside
          className={`${
            mobileSection === 'roster' ? 'flex' : 'hidden'
          } lg:flex lg:col-span-4 xl:col-span-3 flex-col gap-4`}
        >
          {/* Creature Roster */}
          <section
            className="rounded-2xl border p-4 flex flex-col gap-3 text-xs"
            style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
          >
            <div className="flex items-center justify-between">
              <strong className="font-display text-sm">Elenco &amp; Bestiário</strong>
              <button
                type="button"
                onClick={() => setNewCreatureOpen(true)}
                className="px-2.5 py-1 rounded-lg border font-semibold cursor-pointer"
                style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
              >
                + Criar
              </button>
            </div>

            {/* Filter Chips */}
            <div className="flex flex-wrap gap-1">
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

            <div className="flex flex-col gap-1.5 max-h-[48dvh] overflow-y-auto">
              {filteredCreatures.length === 0 ? (
                <div className="p-3 text-center" style={{ color: 'var(--fg-muted)' }}>
                  Nenhuma ficha nesta categoria.
                </div>
              ) : (
                filteredCreatures.map((c) => {
                  const selected =
                    viewTarget === 'creature' && c.id === activeCreature?.id;

                  return (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => {
                        setSelectedCreatureId(c.id);
                        setViewTarget('creature');
                        setMobileSection('sheet');
                      }}
                      className="p-2.5 rounded-xl border text-left flex items-center justify-between gap-2 cursor-pointer"
                      style={{
                        background: selected ? 'var(--accent-amber-soft)' : 'var(--bg-elevated)',
                        borderColor: selected ? 'var(--accent-amber)' : 'var(--border-subtle)',
                      }}
                    >
                      <div className="min-w-0">
                        <div className="font-bold truncate">{c.name}</div>
                        <div className="text-[11px] truncate" style={{ color: 'var(--fg-muted)' }}>
                          {c.kind.toUpperCase()} • {c.controllerDisplayName ?? 'GM'}
                        </div>
                      </div>
                      {c.visibilityScope === 'gm_only' && (
                        <span className="text-[10px] font-bold" style={{ color: 'var(--accent-amber)' }}>
                          GM
                        </span>
                      )}
                    </button>
                  );
                })
              )}
            </div>
          </section>

          {/* Loot / Scene Containers Quick Box (Desktop Rail) */}
          <section
            className="rounded-2xl border p-4 flex flex-col gap-2.5 text-xs"
            style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
          >
            <div className="flex items-center justify-between">
              <strong className="font-display text-sm">Baús &amp; Locais de Item</strong>
              {isGm && (
                <button
                  type="button"
                  onClick={() => setNewPinOpen(true)}
                  className="px-2 py-1 rounded-lg border font-semibold cursor-pointer"
                  style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                >
                  + Baú
                </button>
              )}
            </div>

            {workspace.lootContainers.map((pin) => {
              const active = viewTarget === 'containers' && selectedPinId === pin.id;
              return (
                <button
                  key={pin.id}
                  type="button"
                  onClick={() => {
                    setSelectedPinId(pin.id);
                    setViewTarget('containers');
                    setMobileSection('containers');
                  }}
                  className="p-2.5 rounded-xl border text-left flex items-center justify-between gap-2 cursor-pointer"
                  style={{
                    background: active ? 'var(--accent-amber-soft)' : 'var(--bg-elevated)',
                    borderColor: active ? 'var(--accent-amber)' : 'var(--border-subtle)',
                  }}
                >
                  <span className="font-semibold truncate">{pin.title}</span>
                  <span className="text-[10px] uppercase font-bold" style={{ color: 'var(--fg-muted)' }}>
                    {pin.visibilityScope === 'gm_only' ? 'GM' : 'Público'}
                  </span>
                </button>
              );
            })}
          </section>
        </aside>

        {/* Right Main Detail Pane (8 cols on lg, 9 cols on xl/ultrawide) */}
        <div
          className={`${
            mobileSection === 'roster' ? 'hidden lg:block' : 'block'
          } lg:col-span-8 xl:col-span-9 min-w-0`}
        >
          {viewTarget === 'containers' || mobileSection === 'containers' ? (
            /* Scene / Chest Containers & Lost Archive View */
            <section
              className="cq-panel rounded-2xl border p-5 flex flex-col gap-5 text-xs"
              style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
            >
              <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b" style={{ borderColor: 'var(--border-subtle)' }}>
                <div>
                  <h2 className="font-display text-lg font-bold m-0">
                    Contêineres de Mapa, Baús &amp; Itens Perdidos
                  </h2>
                  <p className="m-0 mt-0.5" style={{ color: 'var(--fg-muted)' }}>
                    Gerencie espólios da cena, revele baús secretos aos jogadores e consulte itens perdidos/destruídos.
                  </p>
                </div>

                <div className="flex flex-wrap gap-2">
                  {isGm && (
                    <button
                      type="button"
                      onClick={() => setNewPinOpen(true)}
                      className="px-3 py-2 rounded-xl border font-semibold cursor-pointer"
                      style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                    >
                      + Novo Baú / Local
                    </button>
                  )}
                  {isGm && (
                    <button
                      type="button"
                      onClick={() => openNewItemModal('map_pin', selectedPinId ?? undefined)}
                      className="px-3.5 py-2 rounded-xl font-bold flex items-center gap-1.5 cursor-pointer"
                      style={{ background: 'var(--accent-amber)', color: 'var(--accent-amber-fg)' }}
                    >
                      <PackagePlus size={14} aria-hidden="true" />
                      <span>Criar Item em Baú</span>
                    </button>
                  )}
                </div>
              </div>

              {/* Containers Grid */}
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
                          <button
                            type="button"
                            onClick={() =>
                              void handleTogglePinVisibility(pin.id, pin.visibilityScope)
                            }
                            className="px-2.5 py-1 rounded-lg border font-semibold flex items-center gap-1 cursor-pointer"
                            style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
                          >
                            {pin.visibilityScope === 'gm_only' ? (
                              <>
                                <Eye size={13} aria-hidden="true" />
                                <span>Revelar Baú aos Jogadores</span>
                              </>
                            ) : (
                              <>
                                <EyeOff size={13} aria-hidden="true" />
                                <span>Ocultar Baú (GM)</span>
                              </>
                            )}
                          </button>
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
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}

                {/* Lost / Destroyed Historical Archive */}
                {lostItems.length > 0 && (
                  <div
                    className="rounded-xl border p-4 flex flex-col gap-2.5"
                    style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
                  >
                    <strong className="font-display text-sm" style={{ color: 'var(--fg-secondary)' }}>
                      Arquivo Histórico: Itens Perdidos ou Destruídos ({lostItems.length})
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
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </section>
          ) : activeCreature ? (
            <CreatureSheetPanel
              workspace={workspace}
              creature={activeCreature}
              currentUserId={user?.id ?? ''}
              onRefresh={loadWorkspace}
              onSelectCreature={(cid) => {
                setSelectedCreatureId(cid);
                setViewTarget('creature');
                setMobileSection('sheet');
              }}
              onOpenNewItemModal={(cid) => openNewItemModal('creature', cid)}
              onOpenTransferModal={openTransferModal}
              onOpenHistoryModal={(it) => void openHistoryModal(it)}
            />
          ) : (
            <section
              className="rounded-2xl border p-10 text-center flex flex-col items-center gap-3"
              style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
            >
              <h2 className="font-display text-lg font-bold m-0">
                Nenhuma ficha criada ainda nesta aventura
              </h2>
              <p className="text-xs max-w-md m-0" style={{ color: 'var(--fg-secondary)' }}>
                Crie seu Personagem (PC), NPCs, moldes do Bestiário ou Companheiros/Montarias para
                preencher atributos Old Dragon e gerenciar o inventário.
              </p>
              <button
                type="button"
                onClick={() => setNewCreatureOpen(true)}
                className="px-5 py-2.5 rounded-xl text-xs font-bold cursor-pointer"
                style={{ background: 'var(--accent-amber)', color: 'var(--accent-amber-fg)' }}
              >
                + Criar Primeira Ficha
              </button>
            </section>
          )}
        </div>
      </div>

      {/* Modal 1: Create Creature */}
      <LightDismissDialog
        open={newCreatureOpen}
        onClose={() => setNewCreatureOpen(false)}
        size="md"
        title="Criar Nova Criatura"
        subtitle="PCs, NPCs, Bestiário e Montarias usam o mesmo motor dinâmico de ficha."
      >
        <form onSubmit={(e) => void handleCreateCreature(e)} className="flex flex-col gap-3 text-xs">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="flex flex-col gap-1">
              <span className="font-semibold">Nome da Criatura</span>
              <input
                required
                placeholder="Ex: Elrond, Cavalo Alazão ou Goblin Batedor"
                value={cName}
                onChange={(e) => setCName(e.target.value)}
                className="px-3 py-2.5 rounded-xl border"
                style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
              />
            </label>

            <label className="flex flex-col gap-1">
              <span className="font-semibold">Categoria da Entidade</span>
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
                    <option value="monster_template">Molde do Bestiário (Instanciável)</option>
                    <option value="monster_instance">Criatura de Combate Avulsa</option>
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
                <option value="large">Grande (2×2 — ex: Cavalo)</option>
                <option value="huge">Enorme (3×3)</option>
              </select>
            </label>

            {isGm && (
              <label className="flex flex-col gap-1">
                <span className="font-semibold">Jogador Controlador</span>
                <select
                  value={cControllerId}
                  onChange={(e) => setCControllerId(e.target.value)}
                  className="px-3 py-2.5 rounded-xl border"
                  style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
                >
                  <option value="">Controlado pelo Mestre (GM)</option>
                  {workspace.campaign.members.map((m) => (
                    <option key={m.userId} value={m.userId}>
                      {m.displayName} (@{m.username})
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>

          {isGm && (
            <label className="flex flex-col gap-1">
              <span className="font-semibold">Visibilidade Inicial</span>
              <select
                value={cVisibility}
                onChange={(e) => setCVisibility(e.target.value as VisibilityScope)}
                className="px-3 py-2.5 rounded-xl border"
                style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
              >
                <option value="public">Público para a Mesa</option>
                <option value="gm_only">Secreto do Mestre (gm_only)</option>
              </select>
            </label>
          )}

          <button
            type="submit"
            className="py-3 px-4 rounded-xl text-sm font-bold cursor-pointer mt-1"
            style={{ background: 'var(--accent-amber)', color: 'var(--accent-amber-fg)' }}
          >
            Criar Ficha
          </button>
        </form>
      </LightDismissDialog>

      {/* Modal 2: Create Loot Container */}
      <LightDismissDialog
        open={newPinOpen}
        onClose={() => setNewPinOpen(false)}
        title="Novo Baú / Contêiner de Mapa"
        subtitle="Crie locais de espólio ocultos ou públicos para guardar e transferir itens."
      >
        <form onSubmit={(e) => void handleCreatePin(e)} className="flex flex-col gap-3 text-xs">
          <label className="flex flex-col gap-1">
            <span className="font-semibold">Título do Contêiner</span>
            <input
              required
              placeholder="Ex: Baú de Ferro da Cripta"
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
              <option value="gm_only">Oculto do Mestre (revelar depois)</option>
              <option value="public">Público para os Jogadores</option>
            </select>
          </label>
          <button
            type="submit"
            className="py-2.5 px-4 rounded-xl font-bold cursor-pointer"
            style={{ background: 'var(--accent-amber)', color: 'var(--accent-amber-fg)' }}
          >
            Criar Contêiner
          </button>
        </form>
      </LightDismissDialog>

      {/* Modal 3: Create Rich Item */}
      <LightDismissDialog
        open={newItemOpen}
        onClose={() => setNewItemOpen(false)}
        size="md"
        title="Registrar Novo Item"
        subtitle="Com imagem otimizada em WebP, propriedades mecânicas e configuração de luz."
      >
        <form onSubmit={(e) => void handleCreateItem(e)} className="flex flex-col gap-3 text-xs">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <label className="sm:col-span-2 flex flex-col gap-1">
              <span className="font-semibold">Nome do Item</span>
              <input
                required
                placeholder="Ex: Espada Longa +1, Tocha ou Carta do Conde"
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
            <span className="font-semibold">Descrição / Texto do Documento</span>
            <textarea
              rows={2}
              placeholder="Detalhes visuais, runas ou conteúdo..."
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
              <span className="font-semibold">Dano (opc.)</span>
              <input
                placeholder="1d8"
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
                placeholder="0"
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
              <span>É Fonte de Luz (Tocha / Lanterna — raio 6m/9m)</span>
            </label>

            <label className="px-3 py-1.5 rounded-xl border font-semibold cursor-pointer" style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}>
              <span>{itemImageUrl ? '✓ Arte Anexada' : '📷 Subir Imagem do Item'}</span>
              <input
                type="file"
                accept="image/*"
                onChange={(e) => void handleUploadItemImage(e)}
                className="hidden"
              />
            </label>
          </div>

          {isGm && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
              <label className="flex flex-col gap-1">
                <span className="font-semibold">Contêiner Inicial</span>
                <select
                  value={itemContainerType}
                  onChange={(e) => setItemContainerType(e.target.value as ItemContainerType)}
                  className="px-3 py-2 rounded-xl border"
                  style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
                >
                  <option value="creature">Inventário de Criatura / Montaria</option>
                  <option value="map_pin">Baú / Local da Cena</option>
                </select>
              </label>

              {itemContainerType === 'creature' ? (
                <label className="flex flex-col gap-1">
                  <span className="font-semibold">Criatura</span>
                  <select
                    value={itemCreatureId}
                    onChange={(e) => setItemCreatureId(e.target.value)}
                    className="px-3 py-2 rounded-xl border"
                    style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
                  >
                    {workspace.creatures.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </label>
              ) : (
                <label className="flex flex-col gap-1">
                  <span className="font-semibold">Baú / Local</span>
                  <select
                    value={itemPinId}
                    onChange={(e) => setItemPinId(e.target.value)}
                    className="px-3 py-2 rounded-xl border"
                    style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
                  >
                    {workspace.lootContainers.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.title}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </div>
          )}

          <button
            type="submit"
            className="py-2.5 px-4 rounded-xl font-bold cursor-pointer"
            style={{ background: 'var(--accent-amber)', color: 'var(--accent-amber-fg)' }}
          >
            Salvar Item no Contêiner
          </button>
        </form>
      </LightDismissDialog>

      {/* Modal 4: Atomic Item Transfer */}
      <LightDismissDialog
        open={Boolean(transferItem)}
        onClose={() => setTransferItem(null)}
        title={`Mover Item: ${transferItem?.name ?? ''}`}
        subtitle="A transferência atualiza os contêineres atomicamente e grava no histórico imutável."
      >
        <form onSubmit={(e) => void handleConfirmTransfer(e)} className="flex flex-col gap-3 text-xs">
          <label className="flex flex-col gap-1">
            <span className="font-semibold">Tipo de Destino</span>
            <select
              value={toType}
              onChange={(e) => setToType(e.target.value as ItemContainerType)}
              className="px-3 py-2.5 rounded-xl border"
              style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
            >
              <option value="creature">Inventário de Personagem / Alforje de Montaria</option>
              <option value="map_pin">Largar em Baú / Chão da Cena</option>
              <option value="lost_destroyed">Marcar como Perdido / Destruído</option>
            </select>
          </label>

          {toType === 'creature' && (
            <label className="flex flex-col gap-1">
              <span className="font-semibold">Criatura de Destino</span>
              <select
                value={toCreatureId}
                onChange={(e) => setToCreatureId(e.target.value)}
                className="px-3 py-2.5 rounded-xl border"
                style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
              >
                {workspace.creatures.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} ({c.kind})
                  </option>
                ))}
              </select>
            </label>
          )}

          {toType === 'map_pin' && (
            <label className="flex flex-col gap-1">
              <span className="font-semibold">Baú / Local</span>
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
            </label>
          )}

          <label className="flex flex-col gap-1">
            <span className="font-semibold">Observação / Motivo (opcional)</span>
            <input
              placeholder={
                toType === 'lost_destroyed'
                  ? 'Ex: Queimou na lava ou caiu no abismo'
                  : 'Ex: Guardado no alforje do cavalo'
              }
              value={transferNotes}
              onChange={(e) => setTransferNotes(e.target.value)}
              className="px-3 py-2 rounded-xl border"
              style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
            />
          </label>

          <button
            type="submit"
            className="py-2.5 px-4 rounded-xl font-bold cursor-pointer"
            style={{ background: 'var(--accent-amber)', color: 'var(--accent-amber-fg)' }}
          >
            Confirmar Movimentação
          </button>
        </form>
      </LightDismissDialog>

      {/* Modal 5: Item History Timeline */}
      <LightDismissDialog
        open={Boolean(historyItem)}
        onClose={() => setHistoryItem(null)}
        title={`Histórico de Posse: ${historyItem?.name ?? ''}`}
        subtitle="Registro cronológico de criação, transferências, quedas e perdas."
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
                  {new Date(h.createdAt).toLocaleString('pt-BR')}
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
    </AppShell>
  );
}
