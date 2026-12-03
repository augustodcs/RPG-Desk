import React, { useMemo, useState } from 'react';
import {
  Archive,
  ArrowRightLeft,
  BookmarkPlus,
  Camera,
  CheckCircle2,
  CopyPlus,
  Edit3,
  Eye,
  EyeOff,
  Flame,
  History,
  Link2,
  Lock,
  Plus,
  RefreshCw,
  RotateCcw,
  Share2,
  Shield,
  Sliders,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { evaluateFormula } from '@shared/engine/formula.ts';
import { formatRemainingDuration } from '@shared/engine/memory.ts';
import type {
  AdventureSheetField,
  AdventureWorkspacePayload,
  CreatureRecord,
  ItemHistoryRecord,
  ItemRecord,
  SheetFieldType,
  SheetFieldValueJson,
} from '@shared/etapa1-types.ts';
import type {
  ActiveEffectRecord,
  MemoryViewRecord,
  Stage2SupplementPayload,
} from '@shared/etapa2-types.ts';
import type { ActionCategory, VisibilityScope } from '@shared/types.ts';
import { apiFetch, uploadMediaFile } from '../../lib/api.ts';
import { LightDismissDialog } from '../LightDismissDialog.tsx';

interface CreatureSheetPanelProps {
  workspace: AdventureWorkspacePayload;
  stage2?: Stage2SupplementPayload | null;
  creature: CreatureRecord;
  currentRoomName?: string | null;
  currentUserId: string;
  onRefresh: () => Promise<void>;
  onSelectCreature: (creatureId: string) => void;
  onOpenNewItemModal: (defaultCreatureId: string) => void;
  onOpenTransferModal: (item: ItemRecord) => void;
  onOpenHistoryModal: (item: ItemRecord) => void;
}

export function CreatureSheetPanel({
  workspace,
  stage2,
  creature,
  currentRoomName,
  currentUserId,
  onRefresh,
  onSelectCreature,
  onOpenNewItemModal,
  onOpenTransferModal,
  onOpenHistoryModal,
}: CreatureSheetPanelProps) {
  const isGm = workspace.campaign.isGm;
  const canEditCreature =
    isGm ||
    creature.ownerUserId === currentUserId ||
    creature.controllerUserId === currentUserId;
  const canDeleteCreature = isGm || creature.ownerUserId === currentUserId;

  const [subTab, setSubTab] = useState<'sheet' | 'inventory' | 'memories' | 'links'>('sheet');
  const [liveTemplateMode, setLiveTemplateMode] = useState(false);
  const [confirmDeleteSheetOpen, setConfirmDeleteSheetOpen] = useState(false);

  // GM Dual-Vision Toggle per memory card (stores memory IDs currently previewing player view)
  const [playerVisionMemIds, setPlayerVisionMemIds] = useState<Record<string, boolean>>({});

  // Add Field Modal
  const [addFieldOpen, setAddFieldOpen] = useState(false);
  const [newFieldSection, setNewFieldSection] = useState('Customizado');
  const [newFieldKey, setNewFieldKey] = useState('');
  const [newFieldLabel, setNewFieldLabel] = useState('');
  const [newFieldType, setNewFieldType] = useState<SheetFieldType>('number');
  const [newFieldBoolWidget, setNewFieldBoolWidget] = useState(false);
  const [newFieldItemSlot, setNewFieldItemSlot] = useState<
    '' | 'weapon' | 'armor' | 'shield' | 'luggage'
  >('');
  const [newFieldIsHp, setNewFieldIsHp] = useState(false);
  const [newFieldIsMov, setNewFieldIsMov] = useState(false);
  const [newFieldIsInit, setNewFieldIsInit] = useState(false);
  const [newFieldIsDef, setNewFieldIsDef] = useState(false);
  const [newFieldFormula, setNewFieldFormula] = useState('10 + mod(sab)');
  const [newFieldScope, setNewFieldScope] = useState<'public' | 'gm_only'>('public');
  const [fieldError, setFieldError] = useState<string | null>(null);

  // Save as Template Modal
  const [saveTplOpen, setSaveTplOpen] = useState(false);
  const [tplName, setTplName] = useState('');
  const [tplFamily, setTplFamily] = useState('Personalizado');
  const [tplVersion, setTplVersion] = useState('v1.0');
  const [tplDesc, setTplDesc] = useState('');

  // Link Companion Modal
  const [linkModalOpen, setLinkModalOpen] = useState(false);
  const [linkChildId, setLinkChildId] = useState('');
  const [linkType, setLinkType] = useState<'permanent' | 'temporary'>('permanent');
  const [linkMounted, setLinkMounted] = useState(false);
  const [linkDurMin, setLinkDurMin] = useState('30');
  const [linkNotes, setLinkNotes] = useState('');

  // Edit Creature Settings Modal
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [editName, setEditName] = useState(creature.name);
  const [editBio, setEditBio] = useState(creature.biography);
  const [editSize, setEditSize] = useState(creature.sizeCategory);
  const [editNormalM, setEditNormalM] = useState(creature.senses.normalMeters);
  const [editInfraM, setEditInfraM] = useState(creature.senses.infravisionMeters);
  const [editControllerId, setEditControllerId] = useState(creature.controllerUserId ?? '');
  const [editVisibility, setEditVisibility] = useState<VisibilityScope>(creature.visibilityScope);
  const [editGrants, setEditGrants] = useState<string[]>(creature.grantedUserIds);

  // Individual Creature Effect Customization Modal
  const [editingEffect, setEditingEffect] = useState<ActiveEffectRecord | null>(null);
  const [effMovDelta, setEffMovDelta] = useState('0');
  const [effCombatMod, setEffCombatMod] = useState('0');
  const [effMovementMod, setEffMovementMod] = useState('0');
  const [effInvestMod, setEffInvestMod] = useState('0');
  const [effInteractMod, setEffInteractMod] = useState('0');
  const [effPercepMod, setEffPercepMod] = useState('0');

  // Add Individual Effect Modal
  const [newEffOpen, setNewEffOpen] = useState(false);
  const [newEffName, setNewEffName] = useState('');
  const [newEffCat, setNewEffCat] = useState<'buff' | 'debuff' | 'condition'>('buff');
  const [newEffDurMin, setNewEffDurMin] = useState('60');
  const [newEffCombat, setNewEffCombat] = useState('1');

  // Share Item Without Ownership Modal
  const [shareItem, setShareItem] = useState<ItemRecord | null>(null);
  const [shareTargetCids, setShareTargetCids] = useState<string[]>([]);
  const [shareHalfLifeHours, setShareHalfLifeHours] = useState('72');

  // Manual Memory & Edit Memory Modals (GM)
  const [newMemOpen, setNewMemOpen] = useState(false);
  const [memTitle, setMemTitle] = useState('');
  const [memOriginal, setMemOriginal] = useState('');
  const [memSummary, setMemSummary] = useState('');
  const [memHalfLifeH, setMemHalfLifeH] = useState('72');

  const [editMemTarget, setEditMemTarget] = useState<MemoryViewRecord | null>(null);
  const [editMemSummary, setEditMemSummary] = useState('');
  const [editMemOverride, setEditMemOverride] = useState('');

  const [listDrafts, setListDrafts] = useState<Record<string, string>>({});

  const groupedSections = useMemo(() => {
    const map = new Map<string, AdventureSheetField[]>();
    for (const f of workspace.sheetFields) {
      const list = map.get(f.section) ?? [];
      list.push(f);
      map.set(f.section, list);
    }
    return [...map.entries()];
  }, [workspace.sheetFields]);

  const creatureItems = useMemo(
    () =>
      workspace.items.filter(
        (it) => it.containerType === 'creature' && it.containerCreatureId === creature.id
      ),
    [workspace.items, creature.id]
  );

  const creatureEffects = useMemo(
    () =>
      (stage2?.activeEffects ?? []).filter(
        (e) => e.targetType === 'creature' && e.targetId === creature.id
      ),
    [stage2?.activeEffects, creature.id]
  );

  const creatureMemories = useMemo(
    () => (stage2?.memories ?? []).filter((m) => m.creatureId === creature.id),
    [stage2?.memories, creature.id]
  );

  const creatureLocks = useMemo(
    () => (stage2?.turnLocks ?? []).filter((l) => l.creatureId === creature.id),
    [stage2?.turnLocks, creature.id]
  );

  const childLinks = useMemo(
    () => workspace.links.filter((l) => l.parentCreatureId === creature.id),
    [workspace.links, creature.id]
  );

  const parentLinks = useMemo(
    () => workspace.links.filter((l) => l.childCreatureId === creature.id),
    [workspace.links, creature.id]
  );

  function computeEffectiveFieldDelta(fieldKey: string): {
    delta: number;
    sources: string[];
  } {
    let delta = 0;
    const sources: string[] = [];
    for (const eff of creatureEffects) {
      for (const rule of eff.statModifiers) {
        if (rule.fieldKey.toLowerCase() === fieldKey.toLowerCase() && rule.op === 'add' && rule.value !== 0) {
          delta += rule.value;
          sources.push(`${rule.value > 0 ? `+${rule.value}` : rule.value} ${eff.name}`);
        }
      }
    }
    return { delta, sources };
  }

  async function updateFieldValue(fieldId: string, valueJson: SheetFieldValueJson) {
    await apiFetch(`/api/creatures/${creature.id}/fields/${fieldId}`, {
      method: 'PATCH',
      json: { valueJson },
    });
    await onRefresh();
  }

  async function handleAvatarUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    const url = await uploadMediaFile(file, workspace.campaign.id, 'avatar');
    await apiFetch(`/api/creatures/${creature.id}`, {
      method: 'PATCH',
      json: { avatarUrl: url },
    });
    await onRefresh();
  }

  async function handleInstantiateMonster(count: number) {
    const res = await apiFetch<{ createdIds: string[] }>(
      `/api/creatures/${creature.id}/instantiate`,
      {
        method: 'POST',
        json: { count, visibilityScope: 'gm_only' },
      }
    );
    await onRefresh();
    if (res.createdIds[0]) {
      onSelectCreature(res.createdIds[0]);
    }
  }

  async function handleCreateField(e: React.FormEvent) {
    e.preventDefault();
    setFieldError(null);
    const cfg: Record<string, unknown> = {};
    if (newFieldType === 'number' && newFieldBoolWidget) cfg.widget = 'boolean';
    if (newFieldItemSlot) cfg.itemSlotCategory = newFieldItemSlot;

    try {
      await apiFetch(`/api/adventures/${workspace.adventure.id}/fields`, {
        method: 'POST',
        json: {
          section: newFieldSection,
          fieldKey: newFieldKey,
          label: newFieldLabel,
          fieldType: newFieldType,
          formulaExpr: newFieldType === 'formula' ? newFieldFormula : null,
          config: cfg,
          isHpStat: newFieldIsHp,
          isMovementStat: newFieldIsMov,
          isInitiativeStat: newFieldIsInit,
          isDefenseStat: newFieldIsDef,
          visibilityScope: newFieldScope,
        },
      });
      setAddFieldOpen(false);
      setNewFieldKey('');
      setNewFieldLabel('');
      setNewFieldBoolWidget(false);
      setNewFieldItemSlot('');
      setNewFieldIsHp(false);
      setNewFieldIsMov(false);
      setNewFieldIsInit(false);
      setNewFieldIsDef(false);
      await onRefresh();
    } catch (err) {
      setFieldError(err instanceof Error ? err.message : 'Erro ao criar campo.');
    }
  }

  async function handleToggleFieldVisibility(field: AdventureSheetField) {
    const next = field.visibilityScope === 'public' ? 'gm_only' : 'public';
    await apiFetch(`/api/adventures/${workspace.adventure.id}/fields/${field.id}`, {
      method: 'PATCH',
      json: { visibilityScope: next },
    });
    await onRefresh();
  }

  async function handleDeleteField(fieldId: string) {
    await apiFetch(`/api/adventures/${workspace.adventure.id}/fields/${fieldId}`, {
      method: 'DELETE',
    });
    await onRefresh();
  }

  async function handleSaveTemplate(e: React.FormEvent) {
    e.preventDefault();
    await apiFetch(`/api/adventures/${workspace.adventure.id}/save-as-template`, {
      method: 'POST',
      json: {
        name: tplName,
        systemFamily: tplFamily || 'Personalizado',
        versionLabel: tplVersion || 'v1.0',
        description: tplDesc,
      },
    });
    setSaveTplOpen(false);
    setTplName('');
    setTplDesc('');
  }

  async function handleSaveCreatureSettings(e: React.FormEvent) {
    e.preventDefault();
    await apiFetch(`/api/creatures/${creature.id}`, {
      method: 'PATCH',
      json: {
        name: editName,
        biography: editBio,
        sizeCategory: editSize,
        senses: { normalMeters: Number(editNormalM), infravisionMeters: Number(editInfraM) },
        controllerUserId: editControllerId || null,
        ownerUserId: creature.kind === 'pc' ? editControllerId || null : creature.ownerUserId,
        visibilityScope: editVisibility,
        grantedUserIds: editGrants,
      },
    });
    setSettingsOpen(false);
    await onRefresh();
  }

  async function handleArchiveCreature() {
    await apiFetch(`/api/creatures/${creature.id}`, {
      method: 'PATCH',
      json: { isArchived: true },
    });
    setSettingsOpen(false);
    await onRefresh();
  }

  async function handleDeleteCreature() {
    await apiFetch(`/api/creatures/${creature.id}`, {
      method: 'DELETE',
    });
    setConfirmDeleteSheetOpen(false);
    setSettingsOpen(false);
    await onRefresh();
  }

  async function handleDeleteItemDirect(itemId: string) {
    await apiFetch(`/api/items/${itemId}`, {
      method: 'DELETE',
    });
    await onRefresh();
  }

  async function handleDeleteMemoryDirect(memId: string) {
    await apiFetch(`/api/memories/${memId}`, {
      method: 'DELETE',
    });
    await onRefresh();
  }

  async function handleCreateLink(e: React.FormEvent) {
    e.preventDefault();
    const durSec =
      linkType === 'temporary' && Number(linkDurMin) > 0
        ? Math.round(Number(linkDurMin) * 60)
        : null;

    await apiFetch(`/api/adventures/${workspace.adventure.id}/links`, {
      method: 'POST',
      json: {
        parentCreatureId: creature.id,
        childCreatureId: linkChildId,
        linkType,
        isMounted: linkMounted,
        durationSeconds: durSec,
        notes: linkNotes,
      },
    });
    setLinkModalOpen(false);
    setLinkNotes('');
    await onRefresh();
  }

  async function handleReclaimLink(linkId: string) {
    await apiFetch(`/api/links/${linkId}/reclaim`, { method: 'POST' });
    await onRefresh();
  }

  async function handleToggleMounted(linkId: string, isMounted: boolean) {
    await apiFetch(`/api/links/${linkId}`, {
      method: 'PATCH',
      json: { isMounted },
    });
    await onRefresh();
  }

  async function handleToggleItemFlag(
    item: ItemRecord,
    patch: { isEquipped?: boolean; lightLit?: boolean }
  ) {
    await apiFetch(`/api/items/${item.id}`, {
      method: 'PATCH',
      json: patch,
    });
    await onRefresh();
  }

  function openEditEffectModal(eff: ActiveEffectRecord) {
    setEditingEffect(eff);
    const movRule = eff.statModifiers.find((r) => r.fieldKey.toLowerCase() === 'mov');
    setEffMovDelta(String(movRule?.value ?? 0));
    setEffCombatMod(String(eff.actionModifiers.combat ?? 0));
    setEffMovementMod(String(eff.actionModifiers.movement ?? 0));
    setEffInvestMod(String(eff.actionModifiers.investigation ?? 0));
    setEffInteractMod(String(eff.actionModifiers.interaction ?? 0));
    setEffPercepMod(String(eff.actionModifiers.perception ?? 0));
  }

  async function handleSaveEditedEffect(e: React.FormEvent) {
    e.preventDefault();
    if (!editingEffect) return;
    const movVal = Number(effMovDelta) || 0;
    const otherStats = editingEffect.statModifiers.filter(
      (r) => r.fieldKey.toLowerCase() !== 'mov'
    );
    const nextStats =
      movVal !== 0
        ? [...otherStats, { fieldKey: 'mov', op: 'add' as const, value: movVal }]
        : otherStats;

    const nextActions: Partial<Record<ActionCategory, number>> = {};
    if (Number(effCombatMod)) nextActions.combat = Number(effCombatMod);
    if (Number(effMovementMod)) nextActions.movement = Number(effMovementMod);
    if (Number(effInvestMod)) nextActions.investigation = Number(effInvestMod);
    if (Number(effInteractMod)) nextActions.interaction = Number(effInteractMod);
    if (Number(effPercepMod)) nextActions.perception = Number(effPercepMod);

    await apiFetch(`/api/effects/${editingEffect.id}`, {
      method: 'PATCH',
      json: {
        statModifiers: nextStats,
        actionModifiers: nextActions,
      },
    });
    setEditingEffect(null);
    await onRefresh();
  }

  async function handleCreateIndividualEffect(e: React.FormEvent) {
    e.preventDefault();
    const durMin = Number(newEffDurMin);
    await apiFetch(`/api/adventures/${workspace.adventure.id}/effects`, {
      method: 'POST',
      json: {
        targetCreatureId: creature.id,
        name: newEffName,
        category: newEffCat,
        actionModifiers: Number(newEffCombat) ? { combat: Number(newEffCombat) } : {},
        durationType: durMin > 0 ? 'finite' : 'unlimited',
        durationSeconds: durMin > 0 ? Math.round(durMin * 60) : null,
      },
    });
    setNewEffOpen(false);
    setNewEffName('');
    await onRefresh();
  }

  async function handleShareItemMemory(e: React.FormEvent) {
    e.preventDefault();
    if (!shareItem || shareTargetCids.length === 0) return;
    await apiFetch(`/api/items/${shareItem.id}/share-memory`, {
      method: 'POST',
      json: {
        targetCreatureIds: shareTargetCids,
        decayHalfLifeHours: Number(shareHalfLifeHours) || 72,
      },
    });
    setShareItem(null);
    await onRefresh();
  }

  async function handleCreateManualMemory(e: React.FormEvent) {
    e.preventDefault();
    await apiFetch(`/api/adventures/${workspace.adventure.id}/memories`, {
      method: 'POST',
      json: {
        creatureId: creature.id,
        title: memTitle,
        originalContent: memOriginal,
        degradedSummary: memSummary || null,
        decayHalfLifeHours: Number(memHalfLifeH) || null,
      },
    });
    setNewMemOpen(false);
    setMemTitle('');
    setMemOriginal('');
    setMemSummary('');
    await onRefresh();
  }

  async function handleRechargeMemory(memId: string) {
    await apiFetch(`/api/memories/${memId}`, {
      method: 'PATCH',
      json: { rechargeNow: true },
    });
    await onRefresh();
  }

  async function handleSaveEditedMemory(e: React.FormEvent) {
    e.preventDefault();
    if (!editMemTarget) return;
    await apiFetch(`/api/memories/${editMemTarget.id}`, {
      method: 'PATCH',
      json: {
        degradedSummary: editMemSummary || null,
        manualFidelityOverride:
          editMemOverride.trim() === '' ? null : Number(editMemOverride),
      },
    });
    setEditMemTarget(null);
    await onRefresh();
  }

  const kindLabel: Record<CreatureRecord['kind'], string> = {
    pc: 'PC (Jogador)',
    npc: 'NPC',
    monster_template: 'Molde do Bestiário',
    monster_instance: 'Criatura Instanciada',
    companion: 'Companheiro / Montaria',
  };

  const sizeLabel: Record<CreatureRecord['sizeCategory'], string> = {
    tiny: 'Minúsculo (0.5)',
    small: 'Pequeno (0.5)',
    medium: 'Médio (1×1)',
    large: 'Grande (2×2)',
    huge: 'Enorme (3×3)',
    gargantuan: 'Colossal (4×4)',
  };

  const totalWeightKg = creatureItems.reduce(
    (sum, it) => sum + (it.properties.weightKg ?? 0) * it.quantity,
    0
  );

  const linkableCandidates = workspace.creatures.filter(
    (c) => c.id !== creature.id && c.kind !== 'monster_template'
  );

  const activeLocks = creatureLocks.filter((l) => l.status === 'active' || l.status === 'ready_to_reveal');
  const revealedLocks = creatureLocks.filter(
    (l) => l.status === 'completed' && l.outcomeRevealed && l.revealedOutcomeText
  );

  return (
    <div
      className="cq-panel rounded-2xl border p-4 sm:p-6 flex flex-col gap-5"
      style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
    >
      {/* Active Turn Lock Banner on Sheet */}
      {activeLocks.map((lk) => (
        <div
          key={lk.id}
          className="rounded-xl border p-3.5 flex flex-wrap items-center justify-between gap-2 text-xs"
          style={{
            background: 'var(--accent-amber-soft)',
            borderColor: 'var(--accent-amber)',
          }}
        >
          <div className="flex items-center gap-2 font-bold">
            <Lock size={15} style={{ color: 'var(--accent-amber)' }} aria-hidden="true" />
            <span>
              Ocupado ({lk.completedTurns}/{lk.totalTurns} turnos): {lk.playerVisibleStatus}
            </span>
          </div>
          <span style={{ color: 'var(--fg-secondary)' }}>
            Retorno liberado ao concluir os turnos
          </span>
        </div>
      ))}

      {revealedLocks.slice(0, 1).map((lk) => (
        <div
          key={lk.id}
          className="rounded-xl border p-3.5 flex items-start gap-2.5 text-xs"
          style={{
            background: 'var(--bg-elevated)',
            borderColor: 'var(--status-ok)',
          }}
        >
          <CheckCircle2
            size={16}
            className="shrink-0 mt-0.5"
            style={{ color: 'var(--status-ok)' }}
            aria-hidden="true"
          />
          <div>
            <strong style={{ color: 'var(--status-ok)' }}>
              Ação Concluída ({lk.title}):
            </strong>{' '}
            <span>{lk.revealedOutcomeText}</span>
          </div>
        </div>
      ))}

      {/* Sheet Header */}
      <div
        className="flex flex-col md:flex-row md:items-center justify-between gap-4 pb-4 border-b"
        style={{ borderColor: 'var(--border-subtle)' }}
      >
        <div className="flex items-center gap-3.5 min-w-0">
          <div className="relative shrink-0">
            {creature.avatarUrl ? (
              <img
                src={creature.avatarUrl}
                alt={creature.name}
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
                {creature.name.slice(0, 2).toUpperCase()}
              </div>
            )}
            {canEditCreature && (
              <label
                title="Enviar retrato (WebP otimizado)"
                className="absolute -bottom-1.5 -right-1.5 p-1.5 rounded-lg border cursor-pointer"
                style={{
                  background: 'var(--accent-amber)',
                  borderColor: 'var(--accent-amber)',
                  color: 'var(--accent-amber-fg)',
                }}
              >
                <Camera size={12} aria-hidden="true" />
                <span className="sr-only">Enviar avatar da criatura</span>
                <input
                  type="file"
                  accept="image/*"
                  onChange={(e) => void handleAvatarUpload(e)}
                  className="hidden"
                />
              </label>
            )}
          </div>

          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-display text-lg sm:text-xl font-bold m-0">{creature.name}</h2>
              <span
                className="px-2.5 py-0.5 rounded-full text-[11px] font-bold border"
                style={{
                  background: 'var(--accent-amber-soft)',
                  borderColor: 'var(--accent-amber)',
                  color: 'var(--accent-amber)',
                }}
              >
                {kindLabel[creature.kind]}
              </span>
              {isGm && (
                <span
                  className="px-2 py-0.5 rounded-full text-[11px] font-semibold border"
                  style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                >
                  {creature.visibilityScope === 'gm_only'
                    ? '🔒 Oculto (Mestre)'
                    : creature.visibilityScope === 'restricted'
                      ? '👁️ Restrito'
                      : '🌐 Público'}
                </span>
              )}
              {currentRoomName && (
                <span
                  className="px-2.5 py-0.5 rounded-full text-[11px] font-bold border"
                  style={{
                    background: 'var(--bg-elevated)',
                    borderColor: 'var(--accent-amber)',
                    color: 'var(--accent-amber)',
                  }}
                >
                  🏛️ {currentRoomName}
                </span>
              )}
            </div>

            <div
              className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs mt-1"
              style={{ color: 'var(--fg-muted)' }}
            >
              <span>{sizeLabel[creature.sizeCategory]}</span>
              <span>•</span>
              <span>
                Sentidos: {creature.senses.normalMeters}m
                {creature.senses.infravisionMeters > 0
                  ? ` / Infravisão ${creature.senses.infravisionMeters}m`
                  : ''}
              </span>
              <span>•</span>
              <span>
                Controle: <strong>{creature.controllerDisplayName ?? 'Mestre (GM)'}</strong>
              </span>
            </div>

            {/* Bound System Role Badges (HP, Defense/AC, Movement, Initiative) */}
            {(() => {
              const hpF = workspace.sheetFields.find((f) => f.isHpStat);
              const defF = workspace.sheetFields.find((f) => f.isDefenseStat);
              const movF = workspace.sheetFields.find((f) => f.isMovementStat);
              const iniF = workspace.sheetFields.find((f) => f.isInitiativeStat);

              const readScalar = (f?: AdventureSheetField) => {
                if (!f) return null;
                const rv = creature.fieldValues[f.id] ?? f.defaultValue;
                if ('current' in rv && 'max' in rv) return `${rv.current}/${rv.max}`;
                if ('cached_value' in rv) return String(rv.cached_value);
                if ('value' in rv) {
                  const { delta } = computeEffectiveFieldDelta(f.fieldKey);
                  return String(Number(rv.value) + delta);
                }
                return null;
              };

              const hpVal = readScalar(hpF);
              const defVal = readScalar(defF);
              const movVal = readScalar(movF);
              const iniVal = readScalar(iniF);

              if (!hpVal && !defVal && !movVal && !iniVal) return null;
              return (
                <div className="flex flex-wrap items-center gap-1.5 mt-2 text-[11px] font-mono-tabular">
                  {hpVal && (
                    <span
                      className="px-2 py-0.5 rounded-lg border font-bold"
                      style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                    >
                      ❤️ {hpF?.label}: {hpVal}
                    </span>
                  )}
                  {defVal && (
                    <span
                      className="px-2 py-0.5 rounded-lg border font-bold"
                      style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                    >
                      🛡️ {defF?.label}: {defVal}
                    </span>
                  )}
                  {movVal && (
                    <span
                      className="px-2 py-0.5 rounded-lg border font-bold"
                      style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                    >
                      🦶 {movVal}m
                    </span>
                  )}
                  {iniVal && (
                    <span
                      className="px-2 py-0.5 rounded-lg border font-bold"
                      style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                    >
                      ⚡ Inic.: {Number(iniVal) >= 0 ? `+${iniVal}` : iniVal}
                    </span>
                  )}
                </div>
              );
            })()}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {isGm && creature.kind === 'monster_template' && (
            <button
              type="button"
              onClick={() => void handleInstantiateMonster(1)}
              className="px-3 py-2 rounded-xl text-xs font-bold flex items-center gap-1.5 cursor-pointer"
              style={{ background: 'var(--accent-amber)', color: 'var(--accent-amber-fg)' }}
            >
              <CopyPlus size={14} aria-hidden="true" />
              <span>Instanciar +1</span>
            </button>
          )}

          {isGm && (
            <button
              type="button"
              onClick={() => setLiveTemplateMode((m) => !m)}
              className="px-3 py-2 rounded-xl border text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
              style={{
                background: liveTemplateMode ? 'var(--accent-amber-soft)' : 'var(--bg-elevated)',
                borderColor: liveTemplateMode ? 'var(--accent-amber)' : 'var(--border-subtle)',
                color: liveTemplateMode ? 'var(--accent-amber)' : 'var(--fg-primary)',
              }}
            >
              <Sparkles size={14} aria-hidden="true" />
              <span>{liveTemplateMode ? 'Sair Edição Template' : 'Editar Template'}</span>
            </button>
          )}

          {canEditCreature && (
            <button
              type="button"
              onClick={() => {
                setEditName(creature.name);
                setEditBio(creature.biography);
                setEditSize(creature.sizeCategory);
                setEditNormalM(creature.senses.normalMeters);
                setEditInfraM(creature.senses.infravisionMeters);
                setEditControllerId(creature.controllerUserId ?? '');
                setEditVisibility(creature.visibilityScope);
                setEditGrants(creature.grantedUserIds);
                setSettingsOpen(true);
              }}
              className="px-3 py-2 rounded-xl border text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
              style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
            >
              <Edit3 size={14} aria-hidden="true" />
              <span>Sigilo &amp; Dados</span>
            </button>
          )}

          {canDeleteCreature && (
            <button
              type="button"
              onClick={() => setConfirmDeleteSheetOpen(true)}
              className="px-3 py-2 rounded-xl border text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
              style={{
                background: 'var(--bg-elevated)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--status-err)',
              }}
            >
              <Trash2 size={14} aria-hidden="true" />
              <span>Excluir Ficha</span>
            </button>
          )}
        </div>
      </div>

      {/* Live Template Toolbar */}
      {isGm && liveTemplateMode && (
        <div
          className="rounded-xl border p-3.5 flex flex-wrap items-center justify-between gap-3 text-xs"
          style={{
            background: 'var(--accent-amber-soft)',
            borderColor: 'var(--accent-amber)',
          }}
        >
          <div>
            <strong>Modo Estrutura da Aventura Ativo:</strong> campos adicionados ou alterados
            aparecem imediatamente em todas as fichas.
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => setAddFieldOpen(true)}
              className="px-3 py-1.5 rounded-lg font-bold flex items-center gap-1 cursor-pointer"
              style={{ background: 'var(--accent-amber)', color: 'var(--accent-amber-fg)' }}
            >
              <Plus size={14} aria-hidden="true" />
              <span>Novo Campo / Fórmula</span>
            </button>
            <button
              type="button"
              onClick={() => setSaveTplOpen(true)}
              className="px-3 py-1.5 rounded-lg border font-semibold flex items-center gap-1 cursor-pointer"
              style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-strong)' }}
            >
              <BookmarkPlus size={14} aria-hidden="true" />
              <span>Salvar como Novo Molde</span>
            </button>
          </div>
        </div>
      )}

      {/* Sub-Tabs (4 Tabs including Stage 2 Memories!) */}
      <div className="rpg-tablist" role="tablist" aria-label="Abas da ficha da criatura">
        <button
          type="button"
          role="tab"
          aria-selected={subTab === 'sheet'}
          onClick={() => setSubTab('sheet')}
          className="rpg-tab"
        >
          <span>Atributos &amp; Condições</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={subTab === 'inventory'}
          onClick={() => setSubTab('inventory')}
          className="rpg-tab"
        >
          <span>Inventário ({creatureItems.length})</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={subTab === 'memories'}
          onClick={() => setSubTab('memories')}
          className="rpg-tab"
        >
          <span>Lembranças ({creatureMemories.length})</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={subTab === 'links'}
          onClick={() => setSubTab('links')}
          className="rpg-tab"
        >
          <span>Companheiros ({childLinks.length + parentLinks.length})</span>
        </button>
      </div>

      {/* ====================================================================
          SUB-TAB 1: ATTRIBUTES, EFFECTIVE MODIFIERS & INDIVIDUAL EFFECTS
         ==================================================================== */}
      {subTab === 'sheet' && (
        <div className="flex flex-col gap-5">
          {groupedSections.map(([sectionName, fields]) => {
            const isAttributesGrid = sectionName.toLowerCase().includes('atributo');

            return (
              <div key={sectionName} className="flex flex-col gap-2.5">
                <h3
                  className="font-display text-xs sm:text-sm font-bold uppercase tracking-wider m-0"
                  style={{ color: 'var(--fg-secondary)' }}
                >
                  {sectionName}
                </h3>

                <div className={isAttributesGrid ? 'cq-stat-grid' : 'cq-cards-grid'}>
                  {fields.map((field) => {
                    const rawVal = creature.fieldValues[field.id] ?? field.defaultValue;

                    return (
                      <div
                        key={field.id}
                        className="rounded-xl border p-3 flex flex-col gap-2 text-xs relative"
                        style={{
                          background: 'var(--bg-elevated)',
                          borderColor:
                            field.visibilityScope === 'gm_only'
                              ? 'var(--accent-amber)'
                              : 'var(--border-subtle)',
                        }}
                      >
                        <div className="flex items-center justify-between gap-1.5">
                          <span className="font-semibold" style={{ color: 'var(--fg-secondary)' }}>
                            {field.label}
                          </span>

                          {liveTemplateMode && isGm ? (
                            <div className="flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => void handleToggleFieldVisibility(field)}
                                aria-label="Alternar visibilidade do campo"
                                className="p-1 rounded border cursor-pointer"
                                style={{
                                  background: 'var(--bg-surface)',
                                  borderColor: 'var(--border-subtle)',
                                }}
                              >
                                {field.visibilityScope === 'gm_only' ? (
                                  <EyeOff size={12} aria-hidden="true" />
                                ) : (
                                  <Eye size={12} aria-hidden="true" />
                                )}
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleDeleteField(field.id)}
                                aria-label="Remover campo"
                                className="p-1 rounded border cursor-pointer"
                                style={{
                                  background: 'var(--bg-surface)',
                                  borderColor: 'var(--border-subtle)',
                                  color: 'var(--status-err)',
                                }}
                              >
                                <Trash2 size={12} aria-hidden="true" />
                              </button>
                            </div>
                          ) : field.visibilityScope === 'gm_only' ? (
                            <span
                              className="text-[10px] font-bold px-1.5 py-0.5 rounded"
                              style={{
                                background: 'var(--accent-amber-soft)',
                                color: 'var(--accent-amber)',
                              }}
                            >
                              GM
                            </span>
                          ) : null}
                        </div>

                        {field.fieldType === 'number' && (() => {
                          const num = 'value' in rawVal ? Number(rawVal.value) : 0;

                          if (field.config.widget === 'boolean') {
                            const checked = Boolean(num);
                            const chkId = `chk-${creature.id}-${field.id}`;
                            return (
                              <div className="flex items-center justify-between gap-2 pt-1">
                                <div className="flex items-center gap-2">
                                  <input
                                    id={chkId}
                                    type="checkbox"
                                    disabled={!canEditCreature}
                                    checked={checked}
                                    onChange={(e) =>
                                      void updateFieldValue(field.id, {
                                        value: e.target.checked ? 1 : 0,
                                      })
                                    }
                                    className="w-4 h-4 cursor-pointer"
                                  />
                                  <label htmlFor={chkId} className="font-bold cursor-pointer">
                                    {checked ? 'Sim / Ativo' : 'Não / Inativo'}
                                  </label>
                                </div>
                                <span className="text-[11px] font-mono-tabular" style={{ color: 'var(--fg-muted)' }}>
                                  @{field.fieldKey}
                                </span>
                              </div>
                            );
                          }

                          const { delta, sources } = computeEffectiveFieldDelta(field.fieldKey);
                          const effectiveNum = num + delta;
                          const showOdMod = isAttributesGrid;
                          const odMod = showOdMod
                            ? evaluateFormula('mod(x)', { x: effectiveNum })
                            : 0;

                          return (
                            <div className="flex flex-col gap-1.5">
                              <div className="flex items-center justify-between gap-1.5">
                                {canEditCreature && (
                                  <button
                                    type="button"
                                    aria-label={`Diminuir ${field.label}`}
                                    onClick={() =>
                                      void updateFieldValue(field.id, { value: num - 1 })
                                    }
                                    className="w-8 h-8 rounded-lg border font-bold cursor-pointer"
                                    style={{
                                      background: 'var(--bg-surface)',
                                      borderColor: 'var(--border-strong)',
                                    }}
                                  >
                                    -
                                  </button>
                                )}

                                <input
                                  type="number"
                                  disabled={!canEditCreature}
                                  aria-label={field.label}
                                  value={num}
                                  onChange={(e) =>
                                    void updateFieldValue(field.id, {
                                      value: Number(e.target.value) || 0,
                                    })
                                  }
                                  className="w-full text-center font-mono-tabular text-base font-extrabold px-2 py-1 rounded-lg border"
                                  style={{
                                    background: 'var(--bg-inset)',
                                    borderColor: 'var(--border-subtle)',
                                  }}
                                />

                                {canEditCreature && (
                                  <button
                                    type="button"
                                    aria-label={`Aumentar ${field.label}`}
                                    onClick={() =>
                                      void updateFieldValue(field.id, { value: num + 1 })
                                    }
                                    className="w-8 h-8 rounded-lg border font-bold cursor-pointer"
                                    style={{
                                      background: 'var(--bg-surface)',
                                      borderColor: 'var(--border-strong)',
                                    }}
                                  >
                                    +
                                  </button>
                                )}
                              </div>

                              {delta !== 0 && (
                                <div
                                  className="text-[11px] font-mono-tabular font-bold px-2 py-1 rounded"
                                  style={{
                                    background: 'var(--bg-surface)',
                                    color: delta < 0 ? 'var(--status-warn)' : 'var(--status-ok)',
                                  }}
                                >
                                  Efetivo: {Math.max(0, effectiveNum)}
                                  {field.config.unit ?? ''} ({sources.join(', ')})
                                </div>
                              )}

                              <div className="flex items-center justify-between text-[11px] font-mono-tabular">
                                <span style={{ color: 'var(--fg-muted)' }}>@{field.fieldKey}</span>
                                {showOdMod ? (
                                  <strong style={{ color: 'var(--accent-amber)' }}>
                                    mod {odMod >= 0 ? `+${odMod}` : odMod}
                                  </strong>
                                ) : field.config.unit ? (
                                  <span style={{ color: 'var(--fg-secondary)' }}>
                                    {field.config.unit}
                                  </span>
                                ) : null}
                              </div>
                            </div>
                          );
                        })()}

                        {field.fieldType === 'resource_bar' && (() => {
                          const cur = 'current' in rawVal ? Number(rawVal.current) : 10;
                          const max = 'max' in rawVal ? Math.max(1, Number(rawVal.max)) : 10;
                          const pct = Math.max(0, Math.min(100, Math.round((cur / max) * 100)));

                          return (
                            <div className="flex flex-col gap-2">
                              <div
                                className="h-2.5 rounded-full overflow-hidden"
                                style={{ background: 'var(--bg-inset)' }}
                              >
                                <div
                                  className="h-full rounded-full transition-[width]"
                                  style={{
                                    width: `${pct}%`,
                                    background:
                                      pct > 50
                                        ? 'var(--status-ok)'
                                        : pct > 20
                                          ? 'var(--status-warn)'
                                          : 'var(--status-err)',
                                  }}
                                />
                              </div>

                              <div className="flex items-center gap-1.5 font-mono-tabular">
                                <input
                                  type="number"
                                  disabled={!canEditCreature}
                                  aria-label={`${field.label} atual`}
                                  value={cur}
                                  onChange={(e) =>
                                    void updateFieldValue(field.id, {
                                      current: Number(e.target.value) || 0,
                                      max,
                                    })
                                  }
                                  className="w-16 px-2 py-1 rounded-lg border text-center font-bold"
                                  style={{
                                    background: 'var(--bg-inset)',
                                    borderColor: 'var(--border-subtle)',
                                  }}
                                />
                                <span>/</span>
                                <input
                                  type="number"
                                  disabled={!canEditCreature}
                                  aria-label={`${field.label} máximo`}
                                  value={max}
                                  onChange={(e) =>
                                    void updateFieldValue(field.id, {
                                      current: cur,
                                      max: Math.max(1, Number(e.target.value) || 1),
                                    })
                                  }
                                  className="w-16 px-2 py-1 rounded-lg border text-center font-bold"
                                  style={{
                                    background: 'var(--bg-inset)',
                                    borderColor: 'var(--border-subtle)',
                                  }}
                                />

                                {canEditCreature && (
                                  <div className="ml-auto flex gap-1">
                                    <button
                                      type="button"
                                      onClick={() =>
                                        void updateFieldValue(field.id, {
                                          current: cur - 1,
                                          max,
                                        })
                                      }
                                      className="px-2 py-1 rounded border font-bold cursor-pointer"
                                      style={{
                                        background: 'var(--bg-surface)',
                                        borderColor: 'var(--border-strong)',
                                        color: 'var(--status-err)',
                                      }}
                                    >
                                      -1
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        void updateFieldValue(field.id, {
                                          current: Math.min(max, cur + 1),
                                          max,
                                        })
                                      }
                                      className="px-2 py-1 rounded border font-bold cursor-pointer"
                                      style={{
                                        background: 'var(--bg-surface)',
                                        borderColor: 'var(--border-strong)',
                                        color: 'var(--status-ok)',
                                      }}
                                    >
                                      +1
                                    </button>
                                  </div>
                                )}
                              </div>
                            </div>
                          );
                        })()}

                        {field.fieldType === 'formula' && (() => {
                          const cached =
                            'cached_value' in rawVal ? Number(rawVal.cached_value) : 0;
                          return (
                            <div className="flex items-center justify-between gap-2 pt-1">
                              <code
                                className="font-mono-tabular text-[11px] px-2 py-1 rounded"
                                style={{ background: 'var(--bg-inset)', color: 'var(--fg-muted)' }}
                              >
                                {field.formulaExpr}
                              </code>
                              <div
                                className="font-mono-tabular text-xl font-extrabold flex items-center gap-1"
                                style={{ color: 'var(--accent-amber)' }}
                              >
                                <Shield size={15} aria-hidden="true" />
                                <span>{cached}</span>
                              </div>
                            </div>
                          );
                        })()}

                        {field.fieldType === 'text' && (() => {
                          const txt = 'text' in rawVal ? rawVal.text : '';
                          const slotCat = field.config.itemSlotCategory;
                          const isClassField =
                            /classe|class|arquetipo|arquétipo|ocupac|role/i.test(
                              `${field.fieldKey} ${field.label}`
                            );
                          const classCats = (stage2?.customCategories ?? []).filter(
                            (c) => c.domain === 'class'
                          );
                          const listId = isClassField && classCats.length > 0
                            ? `class-cat-${creature.id}-${field.id}`
                            : undefined;

                          return (
                            <div className="flex flex-col gap-1.5">
                              <input
                                disabled={!canEditCreature}
                                aria-label={field.label}
                                list={listId}
                                defaultValue={txt}
                                key={`${creature.id}-${field.id}-${txt}`}
                                onBlur={(e) => {
                                  if (e.target.value !== txt) {
                                    void updateFieldValue(field.id, { text: e.target.value });
                                  }
                                }}
                                className="px-2.5 py-1.5 rounded-lg border font-semibold"
                                style={{
                                  background: 'var(--bg-inset)',
                                  borderColor: 'var(--border-subtle)',
                                }}
                              />
                              {listId && (
                                <datalist id={listId}>
                                  {classCats.map((cc) => (
                                    <option key={cc.id} value={cc.name} />
                                  ))}
                                </datalist>
                              )}

                              {slotCat && canEditCreature && (
                                <div className="flex items-center gap-1.5">
                                  <select
                                    aria-label={`Vincular item do inventário em ${field.label}`}
                                    value=""
                                    onChange={(e) => {
                                      const picked = creatureItems.find(
                                        (it) => it.id === e.target.value
                                      );
                                      if (!picked) return;
                                      const bonus =
                                        picked.properties.armorBonus
                                          ? ` (+${picked.properties.armorBonus} Defesa)`
                                          : picked.properties.damageFormula
                                            ? ` (${picked.properties.damageFormula})`
                                            : '';
                                      void updateFieldValue(field.id, {
                                        text: `${picked.name}${bonus}`,
                                      });
                                      if (!picked.isEquipped) {
                                        void handleToggleItemFlag(picked, { isEquipped: true });
                                      }
                                    }}
                                    className="flex-1 px-2 py-1 rounded-lg border text-[11px]"
                                    style={{
                                      background: 'var(--bg-surface)',
                                      borderColor: 'var(--border-subtle)',
                                    }}
                                  >
                                    <option value="">
                                      🎒 Puxar do Inventário ({creatureItems.length})...
                                    </option>
                                    {creatureItems.map((it) => (
                                      <option key={it.id} value={it.id}>
                                        {it.name}
                                        {it.isEquipped ? ' [Equipado]' : ''}
                                      </option>
                                    ))}
                                  </select>
                                  <button
                                    type="button"
                                    onClick={() => onOpenNewItemModal(creature.id)}
                                    className="px-2 py-1 rounded-lg border text-[11px] font-semibold cursor-pointer shrink-0"
                                    style={{
                                      background: 'var(--bg-surface)',
                                      borderColor: 'var(--border-subtle)',
                                    }}
                                  >
                                    + Item
                                  </button>
                                </div>
                              )}
                            </div>
                          );
                        })()}

                        {field.fieldType === 'list' && (() => {
                          const items = 'items' in rawVal ? rawVal.items : [];
                          const draft = listDrafts[field.id] ?? '';
                          const isLuggageSlot = field.config.itemSlotCategory === 'luggage';

                          return (
                            <div className="flex flex-col gap-2">
                              {isLuggageSlot && creatureItems.length > 0 && (
                                <div
                                  className="rounded-lg border p-2 flex flex-col gap-1 text-[11px]"
                                  style={{
                                    background: 'var(--bg-inset)',
                                    borderColor: 'var(--border-subtle)',
                                  }}
                                >
                                  <div className="flex items-center justify-between">
                                    <strong style={{ color: 'var(--accent-amber)' }}>
                                      🎒 Itens no Inventário ({creatureItems.length})
                                    </strong>
                                    <span className="font-mono-tabular">
                                      {totalWeightKg.toFixed(1)} kg
                                    </span>
                                  </div>
                                  <div className="flex flex-wrap gap-1">
                                    {creatureItems.map((ci) => (
                                      <span
                                        key={ci.id}
                                        className="px-2 py-0.5 rounded border"
                                        style={{
                                          background: 'var(--bg-surface)',
                                          borderColor: 'var(--border-subtle)',
                                        }}
                                      >
                                        {ci.quantity > 1 ? `${ci.quantity}× ` : ''}
                                        {ci.name}
                                      </span>
                                    ))}
                                  </div>
                                </div>
                              )}

                              <div className="flex flex-wrap gap-1.5">
                                {items.length === 0 ? (
                                  <span style={{ color: 'var(--fg-muted)' }}>
                                    {isLuggageSlot ? 'Sem anotações extras de bagagem' : 'Nenhum item'}
                                  </span>
                                ) : (
                                  items.map((entry, idx) => (
                                    <span
                                      key={`${entry}-${idx}`}
                                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border"
                                      style={{
                                        background: 'var(--bg-surface)',
                                        borderColor: 'var(--border-strong)',
                                      }}
                                    >
                                      <span>{entry}</span>
                                      {canEditCreature && (
                                        <button
                                          type="button"
                                          aria-label={`Remover ${entry}`}
                                          onClick={() =>
                                            void updateFieldValue(field.id, {
                                              items: items.filter((_, i) => i !== idx),
                                            })
                                          }
                                          className="cursor-pointer font-bold"
                                          style={{ color: 'var(--fg-muted)' }}
                                        >
                                          ×
                                        </button>
                                      )}
                                    </span>
                                  ))
                                )}
                              </div>

                              {canEditCreature && (
                                <div className="flex gap-1.5">
                                  <input
                                    placeholder={
                                      isLuggageSlot
                                        ? 'Adicionar anotação de bagagem...'
                                        : 'Adicionar talento/habilidade...'
                                    }
                                    value={draft}
                                    onChange={(e) =>
                                      setListDrafts((p) => ({ ...p, [field.id]: e.target.value }))
                                    }
                                    className="flex-1 px-2.5 py-1.5 rounded-lg border"
                                    style={{
                                      background: 'var(--bg-inset)',
                                      borderColor: 'var(--border-subtle)',
                                    }}
                                  />
                                  <button
                                    type="button"
                                    onClick={() => {
                                      if (!draft.trim()) return;
                                      setListDrafts((p) => ({ ...p, [field.id]: '' }));
                                      void updateFieldValue(field.id, {
                                        items: [...items, draft.trim()],
                                      });
                                    }}
                                    className="px-3 py-1.5 rounded-lg border font-bold cursor-pointer"
                                    style={{
                                      background: 'var(--bg-surface)',
                                      borderColor: 'var(--border-strong)',
                                    }}
                                  >
                                    +
                                  </button>
                                  {isLuggageSlot && (
                                    <button
                                      type="button"
                                      onClick={() => onOpenNewItemModal(creature.id)}
                                      className="px-2.5 py-1.5 rounded-lg border font-semibold cursor-pointer"
                                      style={{
                                        background: 'var(--bg-surface)',
                                        borderColor: 'var(--border-subtle)',
                                      }}
                                    >
                                      + Item Real
                                    </button>
                                  )}
                                </div>
                              )}
                            </div>
                          );
                        })()}
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}

          {/* Stage 2 Subsection: Buffs, Debuffs & Weather Effects on this Creature */}
          <div
            className="pt-4 border-t flex flex-col gap-3 text-xs"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <strong className="font-display text-xs sm:text-sm uppercase tracking-wider" style={{ color: 'var(--fg-secondary)' }}>
                Buffs, Debuffs &amp; Clima nesta Criatura ({creatureEffects.length})
              </strong>
              {isGm && (
                <button
                  type="button"
                  onClick={() => setNewEffOpen(true)}
                  className="px-3 py-1 rounded-lg border font-semibold cursor-pointer"
                  style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                >
                  + Adicionar Condição Individual
                </button>
              )}
            </div>

            {creatureEffects.length === 0 ? (
              <div style={{ color: 'var(--fg-muted)' }}>
                Nenhuma condição ou penalidade climática ativa em {creature.name}.
              </div>
            ) : (
              <div className="cq-cards-grid">
                {creatureEffects.map((eff) => (
                  <div
                    key={eff.id}
                    className="rounded-xl border p-3.5 flex flex-col gap-2"
                    style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <strong>{eff.name}</strong>
                      <span className="font-mono-tabular text-[11px]" style={{ color: 'var(--fg-muted)' }}>
                        {formatRemainingDuration(eff.remainingSeconds)}
                      </span>
                    </div>

                    <div className="flex flex-wrap gap-1.5 font-mono-tabular text-[11px]" style={{ color: 'var(--accent-amber)' }}>
                      {eff.statModifiers.map((sm, idx) => (
                        <span key={idx} className="px-2 py-0.5 rounded" style={{ background: 'var(--bg-inset)' }}>
                          @{sm.fieldKey}: {sm.value >= 0 ? `+${sm.value}` : sm.value}
                        </span>
                      ))}
                      {Object.entries(eff.actionModifiers).map(([cat, val]) =>
                        val ? (
                          <span key={cat} className="px-2 py-0.5 rounded" style={{ background: 'var(--bg-inset)' }}>
                            {cat}: {val >= 0 ? `+${val}` : val}
                          </span>
                        ) : null
                      )}
                      {eff.statModifiers.length === 0 &&
                        Object.values(eff.actionModifiers).every((v) => !v) && (
                          <span style={{ color: 'var(--fg-muted)' }}>
                            Sem penalidade (resistente/adaptado)
                          </span>
                        )}
                    </div>

                    {isGm && (
                      <button
                        type="button"
                        onClick={() => openEditEffectModal(eff)}
                        className="mt-auto py-1.5 px-2.5 rounded-lg border font-semibold flex items-center justify-center gap-1 cursor-pointer"
                        style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-strong)' }}
                      >
                        <Sliders size={12} aria-hidden="true" />
                        <span>Editar Impacto p/ {creature.name}</span>
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* ====================================================================
          SUB-TAB 2: INVENTORY + SHARE WITHOUT OWNERSHIP
         ==================================================================== */}
      {subTab === 'inventory' && (
        <div className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span style={{ color: 'var(--fg-secondary)' }}>
              Carga acumulada estimada:{' '}
              <strong className="font-mono-tabular">{totalWeightKg.toFixed(1)} kg</strong>
            </span>

            {canEditCreature && (
              <button
                type="button"
                onClick={() => onOpenNewItemModal(creature.id)}
                className="px-3.5 py-2 rounded-xl font-bold flex items-center gap-1.5 cursor-pointer"
                style={{ background: 'var(--accent-amber)', color: 'var(--accent-amber-fg)' }}
              >
                <Plus size={14} aria-hidden="true" />
                <span>Adicionar Item a {creature.name}</span>
              </button>
            )}
          </div>

          {creatureItems.length === 0 ? (
            <div
              className="rounded-xl border p-8 text-center text-xs"
              style={{
                background: 'var(--bg-elevated)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--fg-muted)',
              }}
            >
              Nenhum item neste contêiner no momento.
            </div>
          ) : (
            <div className="cq-cards-grid text-xs">
              {creatureItems.map((item) => (
                <div
                  key={item.id}
                  className="rounded-xl border p-3.5 flex flex-col gap-2.5"
                  style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                >
                  <div className="flex items-start gap-3">
                    {item.imageUrl && (
                      <img
                        src={item.imageUrl}
                        alt={item.name}
                        className="w-12 h-12 rounded-xl object-cover border shrink-0"
                        style={{ borderColor: 'var(--border-strong)' }}
                      />
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <strong className="text-sm truncate">
                          {item.name} {item.quantity > 1 ? `×${item.quantity}` : ''}
                        </strong>
                        {item.visibilityScope === 'gm_only' && (
                          <span style={{ color: 'var(--accent-amber)' }}>GM</span>
                        )}
                      </div>
                      {item.description && (
                        <p className="m-0 mt-0.5 line-clamp-2" style={{ color: 'var(--fg-secondary)' }}>
                          {item.description}
                        </p>
                      )}
                    </div>
                  </div>

                  <div
                    className="mt-auto pt-2 border-t flex flex-wrap items-center gap-1.5"
                    style={{ borderColor: 'var(--border-subtle)' }}
                  >
                    {canEditCreature && (
                      <button
                        type="button"
                        onClick={() =>
                          void handleToggleItemFlag(item, { isEquipped: !item.isEquipped })
                        }
                        className="px-2 py-1 rounded-lg border font-semibold cursor-pointer"
                        style={{
                          background: item.isEquipped
                            ? 'var(--accent-amber-soft)'
                            : 'var(--bg-surface)',
                          borderColor: item.isEquipped
                            ? 'var(--accent-amber)'
                            : 'var(--border-subtle)',
                          color: item.isEquipped ? 'var(--accent-amber)' : 'var(--fg-secondary)',
                        }}
                      >
                        {item.isEquipped ? 'Equipado' : 'Equipar'}
                      </button>
                    )}

                    {canEditCreature && item.isLightSource && (
                      <button
                        type="button"
                        onClick={() =>
                          void handleToggleItemFlag(item, {
                            lightLit: !item.lightConfig?.isLit,
                          })
                        }
                        className="px-2 py-1 rounded-lg border font-semibold flex items-center gap-1 cursor-pointer"
                        style={{
                          background: item.lightConfig?.isLit
                            ? 'var(--accent-amber)'
                            : 'var(--bg-surface)',
                          borderColor: item.lightConfig?.isLit
                            ? 'var(--accent-amber)'
                            : 'var(--border-subtle)',
                          color: item.lightConfig?.isLit
                            ? 'var(--accent-amber-fg)'
                            : 'var(--fg-secondary)',
                        }}
                      >
                        <Flame size={12} aria-hidden="true" />
                        <span>{item.lightConfig?.isLit ? 'Acesa' : 'Acender'}</span>
                      </button>
                    )}

                    {canEditCreature && (
                      <button
                        type="button"
                        title="Mostrar item sem transferir posse (gera ou recarrega Lembrança)"
                        onClick={() => {
                          const others = workspace.creatures
                            .filter((c) => c.id !== creature.id && c.kind === 'pc')
                            .map((c) => c.id);
                          setShareTargetCids(others);
                          setShareItem(item);
                        }}
                        className="px-2 py-1 rounded-lg border font-semibold flex items-center gap-1 cursor-pointer"
                        style={{
                          background: 'var(--bg-surface)',
                          borderColor: 'var(--border-subtle)',
                        }}
                      >
                        <Share2 size={12} aria-hidden="true" />
                        <span>Mostrar</span>
                      </button>
                    )}

                    {canEditCreature && (
                      <button
                        type="button"
                        onClick={() => onOpenTransferModal(item)}
                        className="px-2 py-1 rounded-lg border font-semibold flex items-center gap-1 cursor-pointer ml-auto"
                        style={{
                          background: 'var(--bg-surface)',
                          borderColor: 'var(--border-subtle)',
                        }}
                      >
                        <ArrowRightLeft size={12} aria-hidden="true" />
                        <span>Mover</span>
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => onOpenHistoryModal(item)}
                      aria-label="Ver histórico do item"
                      className="p-1.5 rounded-lg border cursor-pointer"
                      style={{
                        background: 'var(--bg-surface)',
                        borderColor: 'var(--border-subtle)',
                      }}
                    >
                      <History size={13} aria-hidden="true" />
                    </button>

                    {canEditCreature && (
                      <button
                        type="button"
                        onClick={() => void handleDeleteItemDirect(item.id)}
                        aria-label={`Excluir item ${item.name}`}
                        className="p-1.5 rounded-lg border cursor-pointer"
                        style={{
                          background: 'var(--bg-surface)',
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
      )}

      {/* ====================================================================
          SUB-TAB 3: MEMORIES WITH DECAY & GM DUAL-VISION EYE TOGGLE
         ==================================================================== */}
      {subTab === 'memories' && (
        <div className="flex flex-col gap-4 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span style={{ color: 'var(--fg-secondary)' }}>
              Itens mostrados sem posse, itens perdidos e pistas de diálogos com decaimento temporal.
            </span>

            {isGm && (
              <button
                type="button"
                onClick={() => setNewMemOpen(true)}
                className="px-3.5 py-2 rounded-xl font-bold flex items-center gap-1.5 cursor-pointer"
                style={{ background: 'var(--accent-amber)', color: 'var(--accent-amber-fg)' }}
              >
                <Plus size={14} aria-hidden="true" />
                <span>Nova Lembrança</span>
              </button>
            )}
          </div>

          {creatureMemories.length === 0 ? (
            <div
              className="rounded-xl border p-8 text-center"
              style={{
                background: 'var(--bg-elevated)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--fg-muted)',
              }}
            >
              Nenhuma lembrança registrada ainda para {creature.name}.
            </div>
          ) : (
            <div className="cq-cards-grid">
              {creatureMemories.map((mem) => {
                const gmPreviewingPlayer = Boolean(playerVisionMemIds[mem.id]);
                const showingPlayerView = !isGm || gmPreviewingPlayer;
                const displayText = showingPlayerView
                  ? mem.playerRenderedContent
                  : (mem.originalContent ?? mem.playerRenderedContent);
                const displayImg = showingPlayerView
                  ? mem.playerImageUrl
                  : (mem.originalImageUrl ?? mem.playerImageUrl);

                return (
                  <div
                    key={mem.id}
                    className="rounded-xl border p-4 flex flex-col gap-3"
                    style={{
                      background: 'var(--bg-elevated)',
                      borderColor: gmPreviewingPlayer
                        ? 'var(--accent-amber)'
                        : 'var(--border-subtle)',
                    }}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <strong className="font-display text-sm">{mem.title}</strong>
                        <div className="font-mono-tabular text-[11px]" style={{
                          color:
                            mem.fidelityPct >= 80
                              ? 'var(--status-ok)'
                              : mem.fidelityPct >= 40
                                ? 'var(--status-warn)'
                                : 'var(--status-err)',
                        }}>
                          Nitidez da memória: {mem.fidelityPct}%
                        </div>
                      </div>

                      {isGm && (
                        <button
                          type="button"
                          title="Alternar entre o texto original íntegro (Mestre) e a visão degradada atual do Jogador"
                          onClick={() =>
                            setPlayerVisionMemIds((p) => ({
                              ...p,
                              [mem.id]: !p[mem.id],
                            }))
                          }
                          className="px-2.5 py-1 rounded-lg border font-semibold flex items-center gap-1 cursor-pointer shrink-0"
                          style={{
                            background: gmPreviewingPlayer
                              ? 'var(--accent-amber)'
                              : 'var(--bg-surface)',
                            borderColor: gmPreviewingPlayer
                              ? 'var(--accent-amber)'
                              : 'var(--border-strong)',
                            color: gmPreviewingPlayer
                              ? 'var(--accent-amber-fg)'
                              : 'var(--fg-primary)',
                          }}
                        >
                          {gmPreviewingPlayer ? (
                            <EyeOff size={13} aria-hidden="true" />
                          ) : (
                            <Eye size={13} aria-hidden="true" />
                          )}
                          <span>
                            {gmPreviewingPlayer ? 'Visão Jogador' : 'Ver c/ Jogador'}
                          </span>
                        </button>
                      )}
                    </div>

                    {displayImg && (
                      <div className="rounded-lg overflow-hidden border" style={{ borderColor: 'var(--border-subtle)' }}>
                        <img
                          src={displayImg}
                          alt={mem.title}
                          className="w-full h-32 object-cover"
                          style={{
                            filter:
                              showingPlayerView && mem.imageBlurLevel === 'heavy'
                                ? 'blur(12px) grayscale(0.6)'
                                : showingPlayerView && mem.imageBlurLevel === 'medium'
                                  ? 'blur(4px)'
                                  : 'none',
                          }}
                        />
                      </div>
                    )}

                    <blockquote
                      className="m-0 p-3 rounded-lg border leading-relaxed whitespace-pre-line"
                      style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
                    >
                      {displayText}
                    </blockquote>

                    {canEditCreature && (
                      <div className="mt-auto flex flex-wrap gap-1.5 pt-1">
                        {isGm && (
                          <>
                            <button
                              type="button"
                              onClick={() => void handleRechargeMemory(mem.id)}
                              className="px-2.5 py-1 rounded-lg border font-semibold flex items-center gap-1 cursor-pointer"
                              style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
                            >
                              <RefreshCw size={12} aria-hidden="true" />
                              <span>Recarregar 100%</span>
                            </button>

                            <button
                              type="button"
                              onClick={() => {
                                setEditMemTarget(mem);
                                setEditMemSummary(mem.degradedSummary ?? '');
                                setEditMemOverride(
                                  mem.manualFidelityOverride !== null &&
                                    mem.manualFidelityOverride !== undefined
                                    ? String(mem.manualFidelityOverride)
                                    : ''
                                );
                              }}
                              className="px-2.5 py-1 rounded-lg border font-semibold cursor-pointer"
                              style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
                            >
                              Ajustar Nitidez / Resumo
                            </button>
                          </>
                        )}

                        <button
                          type="button"
                          onClick={() => void handleDeleteMemoryDirect(mem.id)}
                          aria-label={`Excluir lembrança ${mem.title}`}
                          className="px-2 py-1 rounded-lg border font-semibold flex items-center gap-1 cursor-pointer ml-auto"
                          style={{
                            background: 'var(--bg-surface)',
                            borderColor: 'var(--border-subtle)',
                            color: 'var(--status-err)',
                          }}
                        >
                          <Trash2 size={12} aria-hidden="true" />
                          <span>Excluir</span>
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* ====================================================================
          SUB-TAB 4: COMPANIONS, MOUNTS & TEMPORARY LINKS
         ==================================================================== */}
      {subTab === 'links' && (
        <div className="flex flex-col gap-4 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span style={{ color: 'var(--fg-secondary)' }}>
              Montarias, pets leais (com alforje próprio) e criaturas sob domínio temporário.
            </span>

            {isGm && linkableCandidates.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setLinkChildId(linkableCandidates[0]?.id ?? '');
                  setLinkModalOpen(true);
                }}
                className="px-3.5 py-2 rounded-xl font-bold flex items-center gap-1.5 cursor-pointer"
                style={{ background: 'var(--accent-amber)', color: 'var(--accent-amber-fg)' }}
              >
                <Link2 size={14} aria-hidden="true" />
                <span>Vincular Companheiro / Domínio</span>
              </button>
            )}
          </div>

          {parentLinks.map((pl) => (
            <div
              key={pl.id}
              className="rounded-xl border p-3.5 flex flex-wrap items-center justify-between gap-2"
              style={{ background: 'var(--bg-elevated)', borderColor: 'var(--accent-amber)' }}
            >
              <div>
                Vinculado atualmente a <strong>{pl.parentCreatureName}</strong> (
                {pl.linkType === 'temporary' ? 'Temporário / Condicional' : 'Permanente / Leal'})
              </div>
              <button
                type="button"
                onClick={() => onSelectCreature(pl.parentCreatureId)}
                className="px-3 py-1.5 rounded-lg border font-semibold cursor-pointer"
                style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
              >
                Abrir {pl.parentCreatureName}
              </button>
            </div>
          ))}

          {childLinks.length === 0 ? (
            <div
              className="rounded-xl border p-8 text-center"
              style={{
                background: 'var(--bg-elevated)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--fg-muted)',
              }}
            >
              Nenhum companheiro ou montaria vinculado a {creature.name}.
            </div>
          ) : (
            <div className="cq-cards-grid">
              {childLinks.map((lk) => (
                <div
                  key={lk.id}
                  className="rounded-xl border p-4 flex flex-col gap-3"
                  style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <strong className="text-sm">{lk.childCreatureName}</strong>
                    <span
                      className="px-2 py-0.5 rounded-full text-[10px] font-bold border"
                      style={{
                        background:
                          lk.linkType === 'temporary'
                            ? 'var(--accent-amber-soft)'
                            : 'var(--bg-surface)',
                        borderColor:
                          lk.linkType === 'temporary'
                            ? 'var(--accent-amber)'
                            : 'var(--border-subtle)',
                        color:
                          lk.linkType === 'temporary'
                            ? 'var(--accent-amber)'
                            : 'var(--fg-secondary)',
                      }}
                    >
                      {lk.linkType === 'temporary' ? 'Temporário' : 'Permanente'}
                    </span>
                  </div>

                  {lk.notes && <div style={{ color: 'var(--fg-secondary)' }}>{lk.notes}</div>}

                  <div className="flex flex-wrap gap-2 mt-auto">
                    <button
                      type="button"
                      onClick={() => onSelectCreature(lk.childCreatureId)}
                      className="px-3 py-1.5 rounded-lg border font-semibold cursor-pointer"
                      style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-strong)' }}
                    >
                      Abrir Ficha / Alforje
                    </button>

                    {canEditCreature && (
                      <button
                        type="button"
                        onClick={() => void handleToggleMounted(lk.id, !lk.isMounted)}
                        className="px-3 py-1.5 rounded-lg border font-semibold cursor-pointer"
                        style={{
                          background: lk.isMounted
                            ? 'var(--accent-amber-soft)'
                            : 'var(--bg-surface)',
                          borderColor: lk.isMounted
                            ? 'var(--accent-amber)'
                            : 'var(--border-subtle)',
                        }}
                      >
                        {lk.isMounted ? '🏇 Montado' : 'Montar'}
                      </button>
                    )}

                    {isGm && (
                      <button
                        type="button"
                        onClick={() => void handleReclaimLink(lk.id)}
                        className="px-3 py-1.5 rounded-lg font-bold flex items-center gap-1 cursor-pointer ml-auto"
                        style={{
                          background: 'var(--accent-amber)',
                          color: 'var(--accent-amber-fg)',
                        }}
                      >
                        <RotateCcw size={13} aria-hidden="true" />
                        <span>Retomar Controle</span>
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Dialog: Edit Individual Creature Effect Modifiers */}
      <LightDismissDialog
        open={Boolean(editingEffect)}
        onClose={() => setEditingEffect(null)}
        title={`Personalizar Efeito em ${creature.name}`}
        subtitle={`Ajuste ou zere penalidades de "${editingEffect?.name ?? ''}" especificamente para este personagem.`}
      >
        <form onSubmit={(e) => void handleSaveEditedEffect(e)} className="flex flex-col gap-3 text-xs">
          <label className="flex flex-col gap-1">
            <span className="font-semibold">Modificador de Movimento (@mov em metros)</span>
            <input
              type="number"
              value={effMovDelta}
              onChange={(e) => setEffMovDelta(e.target.value)}
              className="px-3 py-2 rounded-xl border font-mono-tabular"
              style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
            />
          </label>

          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
            <label className="flex flex-col gap-1">
              <span>Combate</span>
              <input
                type="number"
                value={effCombatMod}
                onChange={(e) => setEffCombatMod(e.target.value)}
                className="px-2.5 py-1.5 rounded-lg border font-mono-tabular"
                style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
              />
            </label>
            <label className="flex flex-col gap-1">
              <span>Movimento (teste)</span>
              <input
                type="number"
                value={effMovementMod}
                onChange={(e) => setEffMovementMod(e.target.value)}
                className="px-2.5 py-1.5 rounded-lg border font-mono-tabular"
                style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
              />
            </label>
            <label className="flex flex-col gap-1">
              <span>Investigação</span>
              <input
                type="number"
                value={effInvestMod}
                onChange={(e) => setEffInvestMod(e.target.value)}
                className="px-2.5 py-1.5 rounded-lg border font-mono-tabular"
                style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
              />
            </label>
            <label className="flex flex-col gap-1">
              <span>Interação</span>
              <input
                type="number"
                value={effInteractMod}
                onChange={(e) => setEffInteractMod(e.target.value)}
                className="px-2.5 py-1.5 rounded-lg border font-mono-tabular"
                style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
              />
            </label>
            <label className="flex flex-col gap-1">
              <span>Percepção</span>
              <input
                type="number"
                value={effPercepMod}
                onChange={(e) => setEffPercepMod(e.target.value)}
                className="px-2.5 py-1.5 rounded-lg border font-mono-tabular"
                style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
              />
            </label>
          </div>

          <button
            type="submit"
            className="py-2.5 px-4 rounded-xl font-bold cursor-pointer"
            style={{ background: 'var(--accent-amber)', color: 'var(--accent-amber-fg)' }}
          >
            Salvar Modificadores Individuais
          </button>
        </form>
      </LightDismissDialog>

      {/* Dialog: Create Individual Condition */}
      <LightDismissDialog
        open={newEffOpen}
        onClose={() => setNewEffOpen(false)}
        title={`Nova Condição em ${creature.name}`}
      >
        <form onSubmit={(e) => void handleCreateIndividualEffect(e)} className="flex flex-col gap-3 text-xs">
          <label className="flex flex-col gap-1">
            <span className="font-semibold">Nome</span>
            <input
              required
              placeholder="Ex: Bênção Élfica ou Envenenado"
              value={newEffName}
              onChange={(e) => setNewEffName(e.target.value)}
              className="px-3 py-2 rounded-xl border"
              style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
            />
          </label>
          <div className="grid grid-cols-3 gap-2.5">
            <label className="flex flex-col gap-1">
              <span>Tipo</span>
              <select
                value={newEffCat}
                onChange={(e) => setNewEffCat(e.target.value as typeof newEffCat)}
                className="px-2.5 py-2 rounded-xl border"
                style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
              >
                <option value="buff">Buff</option>
                <option value="debuff">Debuff</option>
                <option value="condition">Condição</option>
              </select>
            </label>
            <label className="flex flex-col gap-1">
              <span>Mod. Combate</span>
              <input
                type="number"
                value={newEffCombat}
                onChange={(e) => setNewEffCombat(e.target.value)}
                className="px-2.5 py-2 rounded-xl border font-mono-tabular"
                style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
              />
            </label>
            <label className="flex flex-col gap-1">
              <span>Duração (min, 0=ilim.)</span>
              <input
                type="number"
                min={0}
                value={newEffDurMin}
                onChange={(e) => setNewEffDurMin(e.target.value)}
                className="px-2.5 py-2 rounded-xl border font-mono-tabular"
                style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
              />
            </label>
          </div>
          <button
            type="submit"
            className="py-2.5 px-4 rounded-xl font-bold cursor-pointer"
            style={{ background: 'var(--accent-amber)', color: 'var(--accent-amber-fg)' }}
          >
            Aplicar Condição
          </button>
        </form>
      </LightDismissDialog>

      {/* Dialog: Share Item Without Ownership */}
      <LightDismissDialog
        open={Boolean(shareItem)}
        onClose={() => setShareItem(null)}
        title={`Mostrar Item: ${shareItem?.name ?? ''}`}
        subtitle="O item permanece no inventário atual; quem visualizar recebe (ou recarrega a 100%) uma Lembrança."
      >
        <form onSubmit={(e) => void handleShareItemMemory(e)} className="flex flex-col gap-3 text-xs">
          <div className="flex flex-wrap gap-2">
            {workspace.creatures
              .filter((c) => c.id !== creature.id)
              .map((c) => {
                const checked = shareTargetCids.includes(c.id);
                return (
                  <label key={c.id} className="px-2.5 py-1.5 rounded-lg border flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={(e) =>
                        setShareTargetCids((prev) =>
                          e.target.checked
                            ? [...prev, c.id]
                            : prev.filter((id) => id !== c.id)
                        )
                      }
                    />
                    <span>{c.name}</span>
                  </label>
                );
              })}
          </div>

          <label className="flex flex-col gap-1">
            <span className="font-semibold">Meia-vida do Esquecimento (em horas de jogo, 0 = nunca esquece)</span>
            <input
              type="number"
              min={0}
              value={shareHalfLifeHours}
              onChange={(e) => setShareHalfLifeHours(e.target.value)}
              className="px-3 py-2 rounded-xl border font-mono-tabular"
              style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
            />
          </label>

          <button
            type="submit"
            className="py-2.5 px-4 rounded-xl font-bold cursor-pointer"
            style={{ background: 'var(--accent-amber)', color: 'var(--accent-amber-fg)' }}
          >
            Compartilhar Visualização
          </button>
        </form>
      </LightDismissDialog>

      {/* Dialog: Create Manual Memory (GM) */}
      <LightDismissDialog
        open={newMemOpen}
        onClose={() => setNewMemOpen(false)}
        size="md"
        title={`Registrar Lembrança em ${creature.name}`}
      >
        <form onSubmit={(e) => void handleCreateManualMemory(e)} className="flex flex-col gap-3 text-xs">
          <label className="flex flex-col gap-1">
            <span className="font-semibold">Título</span>
            <input
              required
              placeholder="Ex: Carta do Conde ou Inscrição Rúnica"
              value={memTitle}
              onChange={(e) => setMemTitle(e.target.value)}
              className="px-3 py-2 rounded-xl border"
              style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="font-semibold">Conteúdo Original Completo (100% nítido)</span>
            <textarea
              required
              rows={3}
              value={memOriginal}
              onChange={(e) => setMemOriginal(e.target.value)}
              className="px-3 py-2 rounded-xl border"
              style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="font-semibold">Resumo Vago (&lt; 40% de nitidez)</span>
            <input
              placeholder="Ex: Você lembra que a carta falava de um encontro à meia-noite..."
              value={memSummary}
              onChange={(e) => setMemSummary(e.target.value)}
              className="px-3 py-2 rounded-xl border"
              style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="font-semibold">Meia-vida (horas de jogo; 0 = nunca esquece)</span>
            <input
              type="number"
              min={0}
              value={memHalfLifeH}
              onChange={(e) => setMemHalfLifeH(e.target.value)}
              className="px-3 py-2 rounded-xl border font-mono-tabular"
              style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
            />
          </label>
          <button
            type="submit"
            className="py-2.5 px-4 rounded-xl font-bold cursor-pointer"
            style={{ background: 'var(--accent-amber)', color: 'var(--accent-amber-fg)' }}
          >
            Salvar Lembrança
          </button>
        </form>
      </LightDismissDialog>

      {/* Dialog: Edit Memory Override / Vague Summary (GM) */}
      <LightDismissDialog
        open={Boolean(editMemTarget)}
        onClose={() => setEditMemTarget(null)}
        title={`Ajustar Lembrança: ${editMemTarget?.title ?? ''}`}
      >
        <form onSubmit={(e) => void handleSaveEditedMemory(e)} className="flex flex-col gap-3 text-xs">
          <label className="flex flex-col gap-1">
            <span className="font-semibold">Forçar Nitidez Manual (0..100, ou vazio p/ automático no relógio)</span>
            <input
              type="number"
              min={0}
              max={100}
              placeholder="Automático pelo relógio"
              value={editMemOverride}
              onChange={(e) => setEditMemOverride(e.target.value)}
              className="px-3 py-2 rounded-xl border font-mono-tabular"
              style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="font-semibold">Resumo Vago (&lt; 40%)</span>
            <textarea
              rows={2}
              value={editMemSummary}
              onChange={(e) => setEditMemSummary(e.target.value)}
              className="px-3 py-2 rounded-xl border"
              style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
            />
          </label>
          <button
            type="submit"
            className="py-2.5 px-4 rounded-xl font-bold cursor-pointer"
            style={{ background: 'var(--accent-amber)', color: 'var(--accent-amber-fg)' }}
          >
            Salvar Ajustes
          </button>
        </form>
      </LightDismissDialog>

      {/* Dialog: Add Live Template Field */}
      <LightDismissDialog
        open={addFieldOpen}
        onClose={() => setAddFieldOpen(false)}
        size="md"
        title="Adicionar Campo ao Molde da Aventura"
      >
        <form onSubmit={(e) => void handleCreateField(e)} className="flex flex-col gap-3 text-xs">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="flex flex-col gap-1">
              <span className="font-semibold">Rótulo Exibido</span>
              <input
                required
                placeholder="Ex: Sanidade ou JPC"
                value={newFieldLabel}
                onChange={(e) => setNewFieldLabel(e.target.value)}
                className="px-3 py-2 rounded-xl border"
                style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="font-semibold">Chave (@variável)</span>
              <input
                required
                placeholder="ex: sanidade"
                value={newFieldKey}
                onChange={(e) => setNewFieldKey(e.target.value)}
                className="px-3 py-2 rounded-xl border font-mono-tabular"
                style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
              />
            </label>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <label className="flex flex-col gap-1">
              <span className="font-semibold">Seção</span>
              <input
                required
                value={newFieldSection}
                onChange={(e) => setNewFieldSection(e.target.value)}
                className="px-3 py-2 rounded-xl border"
                style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="font-semibold">Tipo</span>
              <select
                value={newFieldType}
                onChange={(e) => setNewFieldType(e.target.value as SheetFieldType)}
                className="px-3 py-2 rounded-xl border"
                style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
              >
                <option value="number">Número</option>
                <option value="resource_bar">Barra (Atual/Máx)</option>
                <option value="formula">Fórmula</option>
                <option value="text">Texto</option>
                <option value="list">Lista</option>
              </select>
            </label>
            <label className="flex flex-col gap-1">
              <span className="font-semibold">Visibilidade</span>
              <select
                value={newFieldScope}
                onChange={(e) => setNewFieldScope(e.target.value as 'public' | 'gm_only')}
                className="px-3 py-2 rounded-xl border"
                style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
              >
                <option value="public">Público</option>
                <option value="gm_only">GM (Secreto)</option>
              </select>
            </label>
          </div>

          {newFieldType === 'number' && (
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={newFieldBoolWidget}
                onChange={(e) => setNewFieldBoolWidget(e.target.checked)}
              />
              <span>Exibir como caixa booleana (Sim / Não)</span>
            </label>
          )}

          {(newFieldType === 'text' || newFieldType === 'list') && (
            <label className="flex flex-col gap-1">
              <span className="font-semibold">Vincular a Slot de Equipamento / Inventário (opcional)</span>
              <select
                value={newFieldItemSlot}
                onChange={(e) =>
                  setNewFieldItemSlot(
                    e.target.value as '' | 'weapon' | 'armor' | 'shield' | 'luggage'
                  )
                }
                className="px-3 py-2 rounded-xl border"
                style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
              >
                <option value="">Sem vínculo de equipamento</option>
                <option value="weapon">Slot de Arma</option>
                <option value="armor">Slot de Armadura</option>
                <option value="shield">Slot de Escudo</option>
                <option value="luggage">Slot de Bagagem / Mochila</option>
              </select>
            </label>
          )}

          {newFieldType === 'formula' && (
            <label className="flex flex-col gap-1">
              <span className="font-semibold">Expressão da Fórmula</span>
              <input
                required
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                value={newFieldFormula}
                onChange={(e) => setNewFieldFormula(e.target.value)}
                className="px-3 py-2 rounded-xl border font-mono-tabular"
                style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
              />
            </label>
          )}

          <fieldset
            className="rounded-xl border p-2.5 flex flex-wrap gap-3"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            <legend className="px-1 font-semibold">Papel no Motor (opcional)</legend>
            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={newFieldIsHp}
                onChange={(e) => setNewFieldIsHp(e.target.checked)}
              />
              <span>❤️ HP Token</span>
            </label>
            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={newFieldIsMov}
                onChange={(e) => setNewFieldIsMov(e.target.checked)}
              />
              <span>🦶 Movimento</span>
            </label>
            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={newFieldIsInit}
                onChange={(e) => setNewFieldIsInit(e.target.checked)}
              />
              <span>⚡ Iniciativa</span>
            </label>
            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={newFieldIsDef}
                onChange={(e) => setNewFieldIsDef(e.target.checked)}
              />
              <span>🛡️ Defesa/CA</span>
            </label>
          </fieldset>

          {fieldError && <div style={{ color: 'var(--status-err)' }}>{fieldError}</div>}
          <button
            type="submit"
            className="py-2.5 px-4 rounded-xl font-bold cursor-pointer"
            style={{ background: 'var(--accent-amber)', color: 'var(--accent-amber-fg)' }}
          >
            Criar Campo ao Vivo
          </button>
        </form>
      </LightDismissDialog>

      {/* Dialog: Save Customized Template */}
      <LightDismissDialog
        open={saveTplOpen}
        onClose={() => setSaveTplOpen(false)}
        title="Salvar Molde na Biblioteca"
      >
        <form onSubmit={(e) => void handleSaveTemplate(e)} className="flex flex-col gap-3 text-xs">
          <label className="flex flex-col gap-1">
            <span className="font-semibold">Nome do Sistema / Molde</span>
            <input
              required
              value={tplName}
              onChange={(e) => setTplName(e.target.value)}
              className="px-3 py-2 rounded-xl border"
              style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
            />
          </label>
          <div className="grid grid-cols-2 gap-3">
            <label className="flex flex-col gap-1">
              <span className="font-semibold">Família / Universo</span>
              <input
                required
                value={tplFamily}
                onChange={(e) => setTplFamily(e.target.value)}
                className="px-3 py-2 rounded-xl border"
                style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="font-semibold">Versão / Edição</span>
              <input
                required
                value={tplVersion}
                onChange={(e) => setTplVersion(e.target.value)}
                className="px-3 py-2 rounded-xl border font-mono-tabular"
                style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
              />
            </label>
          </div>
          <label className="flex flex-col gap-1">
            <span className="font-semibold">Descrição</span>
            <textarea
              rows={2}
              value={tplDesc}
              onChange={(e) => setTplDesc(e.target.value)}
              className="px-3 py-2 rounded-xl border"
              style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
            />
          </label>
          <button
            type="submit"
            className="py-2.5 px-4 rounded-xl font-bold cursor-pointer"
            style={{ background: 'var(--accent-amber)', color: 'var(--accent-amber-fg)' }}
          >
            Salvar na Biblioteca
          </button>
        </form>
      </LightDismissDialog>

      {/* Dialog: Link Companion */}
      <LightDismissDialog
        open={linkModalOpen}
        onClose={() => setLinkModalOpen(false)}
        title={`Vincular Criatura a ${creature.name}`}
      >
        <form onSubmit={(e) => void handleCreateLink(e)} className="flex flex-col gap-3 text-xs">
          <label className="flex flex-col gap-1">
            <span className="font-semibold">Criatura Vinculada</span>
            <select
              value={linkChildId}
              onChange={(e) => setLinkChildId(e.target.value)}
              className="px-3 py-2 rounded-xl border"
              style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
            >
              {linkableCandidates.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} ({kindLabel[c.kind]})
                </option>
              ))}
            </select>
          </label>

          <label className="flex flex-col gap-1">
            <span className="font-semibold">Tipo de Vínculo</span>
            <select
              value={linkType}
              onChange={(e) => setLinkType(e.target.value as 'permanent' | 'temporary')}
              className="px-3 py-2 rounded-xl border"
              style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
            >
              <option value="permanent">Permanente / Leal</option>
              <option value="temporary">Temporário / Condicional (conectado ao relógio)</option>
            </select>
          </label>

          {linkType === 'temporary' && (
            <label className="flex flex-col gap-1">
              <span className="font-semibold">Duração no Relógio (em minutos, 0 = manual)</span>
              <input
                type="number"
                min={0}
                value={linkDurMin}
                onChange={(e) => setLinkDurMin(e.target.value)}
                className="px-3 py-2 rounded-xl border font-mono-tabular"
                style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
              />
            </label>
          )}

          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={linkMounted}
              onChange={(e) => setLinkMounted(e.target.checked)}
            />
            <span>Iniciar montado</span>
          </label>

          <input
            placeholder="Nota / Condição..."
            value={linkNotes}
            onChange={(e) => setLinkNotes(e.target.value)}
            className="px-3 py-2 rounded-xl border"
            style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
          />

          <button
            type="submit"
            className="py-2.5 px-4 rounded-xl font-bold cursor-pointer"
            style={{ background: 'var(--accent-amber)', color: 'var(--accent-amber-fg)' }}
          >
            Criar Vínculo
          </button>
        </form>
      </LightDismissDialog>

      {/* Dialog: Edit Creature Settings */}
      <LightDismissDialog
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        size="md"
        title={`Configurar Ficha: ${creature.name}`}
      >
        <form onSubmit={(e) => void handleSaveCreatureSettings(e)} className="flex flex-col gap-3 text-xs">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="flex flex-col gap-1">
              <span className="font-semibold">Nome</span>
              <input
                required
                value={editName}
                onChange={(e) => setEditName(e.target.value)}
                className="px-3 py-2 rounded-xl border"
                style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="font-semibold">Tamanho</span>
              <select
                value={editSize}
                onChange={(e) => setEditSize(e.target.value as CreatureRecord['sizeCategory'])}
                className="px-3 py-2 rounded-xl border"
                style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
              >
                <option value="tiny">Minúsculo (0.5)</option>
                <option value="small">Pequeno (0.5)</option>
                <option value="medium">Médio (1×1)</option>
                <option value="large">Grande (2×2)</option>
                <option value="huge">Enorme (3×3)</option>
                <option value="gargantuan">Colossal (4×4)</option>
              </select>
            </label>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <label className="flex flex-col gap-1">
              <span className="font-semibold">Visão Normal (m)</span>
              <input
                type="number"
                value={editNormalM}
                onChange={(e) => setEditNormalM(Number(e.target.value))}
                className="px-3 py-2 rounded-xl border font-mono-tabular"
                style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="font-semibold">Infravisão (m)</span>
              <input
                type="number"
                value={editInfraM}
                onChange={(e) => setEditInfraM(Number(e.target.value))}
                className="px-3 py-2 rounded-xl border font-mono-tabular"
                style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
              />
            </label>
          </div>

          {isGm && (
            <>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="flex flex-col gap-1">
                  <span className="font-semibold">Controlador Atual</span>
                  <select
                    value={editControllerId}
                    onChange={(e) => setEditControllerId(e.target.value)}
                    className="px-3 py-2 rounded-xl border"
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

                <label className="flex flex-col gap-1">
                  <span className="font-semibold">Visibilidade</span>
                  <select
                    value={editVisibility}
                    onChange={(e) => setEditVisibility(e.target.value as VisibilityScope)}
                    className="px-3 py-2 rounded-xl border"
                    style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
                  >
                    <option value="public">Público</option>
                    <option value="gm_only">Privado do Mestre</option>
                    <option value="restricted">Restrito</option>
                  </select>
                </label>
              </div>

              {editVisibility === 'restricted' && (
                <div className="flex flex-wrap gap-2">
                  {workspace.campaign.members
                    .filter((m) => m.role === 'player')
                    .map((m) => {
                      const checked = editGrants.includes(m.userId);
                      return (
                        <label key={m.userId} className="px-2.5 py-1 rounded-lg border flex items-center gap-1.5 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={(e) =>
                              setEditGrants((prev) =>
                                e.target.checked
                                  ? [...prev, m.userId]
                                  : prev.filter((id) => id !== m.userId)
                              )
                            }
                          />
                          <span>{m.displayName}</span>
                        </label>
                      );
                    })}
                </div>
              )}
            </>
          )}

          <label className="flex flex-col gap-1">
            <span className="font-semibold">Biografia / Anotações</span>
            <textarea
              rows={2}
              value={editBio}
              onChange={(e) => setEditBio(e.target.value)}
              className="px-3 py-2 rounded-xl border"
              style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
            />
          </label>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
            <div className="flex flex-wrap items-center gap-2">
              {isGm && (
                <button
                  type="button"
                  onClick={() => void handleArchiveCreature()}
                  className="px-3 py-2 rounded-xl border font-semibold flex items-center gap-1.5 cursor-pointer"
                  style={{
                    background: 'transparent',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--fg-secondary)',
                  }}
                >
                  <Archive size={14} aria-hidden="true" />
                  <span>Arquivar</span>
                </button>
              )}
              {canDeleteCreature && (
                <button
                  type="button"
                  onClick={() => setConfirmDeleteSheetOpen(true)}
                  className="px-3 py-2 rounded-xl border font-semibold flex items-center gap-1.5 cursor-pointer"
                  style={{
                    background: 'transparent',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--status-err)',
                  }}
                >
                  <Trash2 size={14} aria-hidden="true" />
                  <span>Excluir Permanentemente</span>
                </button>
              )}
            </div>
            <button
              type="submit"
              className="py-2.5 px-5 rounded-xl font-bold cursor-pointer ml-auto"
              style={{ background: 'var(--accent-amber)', color: 'var(--accent-amber-fg)' }}
            >
              Salvar Alterações
            </button>
          </div>
        </form>
      </LightDismissDialog>

      {/* Dialog: Confirm Permanent Creature Sheet Deletion */}
      <LightDismissDialog
        open={confirmDeleteSheetOpen}
        onClose={() => setConfirmDeleteSheetOpen(false)}
        size="sm"
        title={`Excluir Ficha: ${creature.name}`}
        subtitle="Esta ação é irreversível e remove a ficha, seus tokens no mapa, lembranças e itens carregados."
      >
        <div className="flex flex-col gap-4 text-xs">
          <p className="m-0" style={{ color: 'var(--fg-secondary)' }}>
            Deseja realmente excluir permanentemente a ficha de{' '}
            <strong>{creature.name}</strong>? Se quiser apenas ocultá-la temporariamente, use a
            opção de arquivar em <em>Sigilo &amp; Dados</em>.
          </p>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              autoFocus
              onClick={() => setConfirmDeleteSheetOpen(false)}
              className="px-4 py-2 rounded-xl border font-semibold cursor-pointer"
              style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
            >
              Cancelar
            </button>
            <button
              type="button"
              onClick={() => void handleDeleteCreature()}
              className="px-4 py-2 rounded-xl font-bold cursor-pointer"
              style={{ background: 'var(--status-err)', color: '#fff' }}
            >
              Confirmar Exclusão
            </button>
          </div>
        </div>
      </LightDismissDialog>
    </div>
  );
}

export type { ItemHistoryRecord };
