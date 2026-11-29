import React, { useMemo, useState } from 'react';
import {
  Archive,
  ArrowRightLeft,
  BookmarkPlus,
  Camera,
  CopyPlus,
  Edit3,
  Eye,
  EyeOff,
  Flame,
  History,
  Link2,
  Plus,
  RotateCcw,
  Shield,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { evaluateFormula } from '@shared/engine/formula.ts';
import type {
  AdventureSheetField,
  AdventureWorkspacePayload,
  CreatureRecord,
  ItemHistoryRecord,
  ItemRecord,
  SheetFieldType,
  SheetFieldValueJson,
} from '@shared/etapa1-types.ts';
import type { VisibilityScope } from '@shared/types.ts';
import { apiFetch, uploadMediaFile } from '../../lib/api.ts';
import { LightDismissDialog } from '../LightDismissDialog.tsx';

interface CreatureSheetPanelProps {
  workspace: AdventureWorkspacePayload;
  creature: CreatureRecord;
  currentUserId: string;
  onRefresh: () => Promise<void>;
  onSelectCreature: (creatureId: string) => void;
  onOpenNewItemModal: (defaultCreatureId: string) => void;
  onOpenTransferModal: (item: ItemRecord) => void;
  onOpenHistoryModal: (item: ItemRecord) => void;
}

export function CreatureSheetPanel({
  workspace,
  creature,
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

  const [subTab, setSubTab] = useState<'sheet' | 'inventory' | 'links'>('sheet');
  const [liveTemplateMode, setLiveTemplateMode] = useState(false);

  // Add Field Modal (Live Template Customization)
  const [addFieldOpen, setAddFieldOpen] = useState(false);
  const [newFieldSection, setNewFieldSection] = useState('Customizado');
  const [newFieldKey, setNewFieldKey] = useState('');
  const [newFieldLabel, setNewFieldLabel] = useState('');
  const [newFieldType, setNewFieldType] = useState<SheetFieldType>('number');
  const [newFieldFormula, setNewFieldFormula] = useState('10 + mod(sab)');
  const [newFieldScope, setNewFieldScope] = useState<'public' | 'gm_only'>('public');
  const [fieldError, setFieldError] = useState<string | null>(null);

  // Save as Template Modal
  const [saveTplOpen, setSaveTplOpen] = useState(false);
  const [tplName, setTplName] = useState('');
  const [tplDesc, setTplDesc] = useState('');

  // Link Companion Modal
  const [linkModalOpen, setLinkModalOpen] = useState(false);
  const [linkChildId, setLinkChildId] = useState('');
  const [linkType, setLinkType] = useState<'permanent' | 'temporary'>('permanent');
  const [linkMounted, setLinkMounted] = useState(false);
  const [linkNotes, setLinkNotes] = useState('');

  // Edit Creature Settings Modal (GM / Owner)
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [editName, setEditName] = useState(creature.name);
  const [editBio, setEditBio] = useState(creature.biography);
  const [editSize, setEditSize] = useState(creature.sizeCategory);
  const [editNormalM, setEditNormalM] = useState(creature.senses.normalMeters);
  const [editInfraM, setEditInfraM] = useState(creature.senses.infravisionMeters);
  const [editControllerId, setEditControllerId] = useState(creature.controllerUserId ?? '');
  const [editVisibility, setEditVisibility] = useState<VisibilityScope>(creature.visibilityScope);
  const [editGrants, setEditGrants] = useState<string[]>(creature.grantedUserIds);

  // New list item text keyed by field.id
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

  const childLinks = useMemo(
    () => workspace.links.filter((l) => l.parentCreatureId === creature.id),
    [workspace.links, creature.id]
  );

  const parentLinks = useMemo(
    () => workspace.links.filter((l) => l.childCreatureId === creature.id),
    [workspace.links, creature.id]
  );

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
    try {
      await apiFetch(`/api/adventures/${workspace.adventure.id}/fields`, {
        method: 'POST',
        json: {
          section: newFieldSection,
          fieldKey: newFieldKey,
          label: newFieldLabel,
          fieldType: newFieldType,
          formulaExpr: newFieldType === 'formula' ? newFieldFormula : null,
          visibilityScope: newFieldScope,
        },
      });
      setAddFieldOpen(false);
      setNewFieldKey('');
      setNewFieldLabel('');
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
      json: { name: tplName, description: tplDesc },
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

  async function handleCreateLink(e: React.FormEvent) {
    e.preventDefault();
    await apiFetch(`/api/adventures/${workspace.adventure.id}/links`, {
      method: 'POST',
      json: {
        parentCreatureId: creature.id,
        childCreatureId: linkChildId,
        linkType,
        isMounted: linkMounted,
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

  return (
    <div
      className="cq-panel rounded-2xl border p-4 sm:p-6 flex flex-col gap-5"
      style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
    >
      {/* 4.1 Sheet Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 pb-4 border-b" style={{ borderColor: 'var(--border-subtle)' }}>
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
            </div>

            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs mt-1" style={{ color: 'var(--fg-muted)' }}>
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
          </div>
        </div>

        {/* Header Actions */}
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
              <span>{liveTemplateMode ? 'Sair Edição Template' : 'Editar Template ao Vivo'}</span>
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
              <span>Ficha &amp; Sigilo</span>
            </button>
          )}
        </div>
      </div>

      {/* Live Template Toolbar (GM Only when toggled) */}
      {isGm && liveTemplateMode && (
        <div
          className="rounded-xl border p-3.5 flex flex-wrap items-center justify-between gap-3 text-xs"
          style={{
            background: 'var(--accent-amber-soft)',
            borderColor: 'var(--accent-amber)',
          }}
        >
          <div>
            <strong>Modo Estrutura da Aventura Ativo:</strong> alterações nos campos refletem
            imediatamente em todas as fichas desta aventura sem afetar o preset global.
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

      {/* Sub-Tabs */}
      <div className="rpg-tablist" role="tablist" aria-label="Abas da ficha da criatura">
        <button
          type="button"
          role="tab"
          aria-selected={subTab === 'sheet'}
          onClick={() => setSubTab('sheet')}
          className="rpg-tab"
        >
          <span>Atributos &amp; Combate</span>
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
          aria-selected={subTab === 'links'}
          onClick={() => setSubTab('links')}
          className="rpg-tab"
        >
          <span>Companheiros &amp; Vínculos ({childLinks.length + parentLinks.length})</span>
        </button>
      </div>

      {/* SUB-TAB 1: DYNAMIC ATTRIBUTES & COMBAT */}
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
                                title="Alternar visibilidade Público vs Apenas Mestre"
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
                                title="Remover campo da aventura"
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

                        {/* Field Type Renderers */}
                        {field.fieldType === 'number' && (() => {
                          const num = 'value' in rawVal ? Number(rawVal.value) : 0;
                          const showOdMod = isAttributesGrid;
                          const odMod = showOdMod ? evaluateFormula('mod(x)', { x: num }) : 0;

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
                          return (
                            <input
                              disabled={!canEditCreature}
                              aria-label={field.label}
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
                          );
                        })()}

                        {field.fieldType === 'list' && (() => {
                          const items = 'items' in rawVal ? rawVal.items : [];
                          const draft = listDrafts[field.id] ?? '';

                          return (
                            <div className="flex flex-col gap-2">
                              <div className="flex flex-wrap gap-1.5">
                                {items.length === 0 ? (
                                  <span style={{ color: 'var(--fg-muted)' }}>Nenhum item</span>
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
                                    placeholder="Adicionar talento/habilidade..."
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

          {creature.biography && (
            <div
              className="rounded-xl border p-4 text-xs"
              style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
            >
              <strong className="block mb-1">Biografia &amp; Notas</strong>
              <p className="m-0 whitespace-pre-line" style={{ color: 'var(--fg-secondary)' }}>
                {creature.biography}
              </p>
            </div>
          )}
        </div>
      )}

      {/* SUB-TAB 2: CREATURE / SADDLEBAG INVENTORY */}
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
              style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)', color: 'var(--fg-muted)' }}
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

                  {/* Item Mechanical Tags */}
                  <div className="flex flex-wrap gap-1.5 text-[11px] font-mono-tabular" style={{ color: 'var(--fg-muted)' }}>
                    {item.properties.weightKg !== undefined && (
                      <span>{item.properties.weightKg}kg</span>
                    )}
                    {item.properties.damageFormula && (
                      <span>Dano: {item.properties.damageFormula}</span>
                    )}
                    {item.properties.armorBonus !== undefined && (
                      <span>CA: +{item.properties.armorBonus}</span>
                    )}
                  </div>

                  {/* Item Actions */}
                  <div className="mt-auto pt-2 border-t flex flex-wrap items-center gap-1.5" style={{ borderColor: 'var(--border-subtle)' }}>
                    {canEditCreature && (
                      <button
                        type="button"
                        onClick={() =>
                          void handleToggleItemFlag(item, { isEquipped: !item.isEquipped })
                        }
                        className="px-2.5 py-1 rounded-lg border font-semibold cursor-pointer"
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
                        className="px-2.5 py-1 rounded-lg border font-semibold flex items-center gap-1 cursor-pointer"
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
                        onClick={() => onOpenTransferModal(item)}
                        className="px-2.5 py-1 rounded-lg border font-semibold flex items-center gap-1 cursor-pointer ml-auto"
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
                      title="Histórico de posse"
                      className="p-1.5 rounded-lg border cursor-pointer"
                      style={{
                        background: 'var(--bg-surface)',
                        borderColor: 'var(--border-subtle)',
                      }}
                    >
                      <History size={13} aria-hidden="true" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* SUB-TAB 3: COMPANIONS, MOUNTS & TEMPORARY CONTROL LINKS */}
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
              style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)', color: 'var(--fg-muted)' }}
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

      {/* Dialog: Add Live Template Field */}
      <LightDismissDialog
        open={addFieldOpen}
        onClose={() => setAddFieldOpen(false)}
        size="md"
        title="Adicionar Campo ao Molde da Aventura"
        subtitle="O novo campo aparece imediatamente em todas as fichas desta aventura."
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
              <span className="font-semibold">Chave (@variável para fórmulas)</span>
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
              <span className="font-semibold">Tipo de Campo</span>
              <select
                value={newFieldType}
                onChange={(e) => setNewFieldType(e.target.value as SheetFieldType)}
                className="px-3 py-2 rounded-xl border"
                style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
              >
                <option value="number">Número / Atributo</option>
                <option value="resource_bar">Barra (Atual / Máximo)</option>
                <option value="formula">Fórmula Automática</option>
                <option value="text">Texto Curto</option>
                <option value="list">Lista de Itens/Talentos</option>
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
                <option value="public">Público na Ficha</option>
                <option value="gm_only">Secreto do Mestre (gm_only)</option>
              </select>
            </label>
          </div>

          {newFieldType === 'formula' && (
            <label className="flex flex-col gap-1">
              <span className="font-semibold">Expressão da Fórmula (sem eval)</span>
              <input
                required
                value={newFieldFormula}
                onChange={(e) => setNewFieldFormula(e.target.value)}
                placeholder="Ex: 10 + mod(sab) + nivel"
                className="px-3 py-2 rounded-xl border font-mono-tabular"
                style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
              />
            </label>
          )}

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
        subtitle="Salve a configuração atual de campos para reutilizar em futuras aventuras."
      >
        <form onSubmit={(e) => void handleSaveTemplate(e)} className="flex flex-col gap-3 text-xs">
          <label className="flex flex-col gap-1">
            <span className="font-semibold">Nome do Molde</span>
            <input
              required
              placeholder="Ex: Old Dragon — Regras da Casa"
              value={tplName}
              onChange={(e) => setTplName(e.target.value)}
              className="px-3 py-2 rounded-xl border"
              style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
            />
          </label>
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

      {/* Dialog: Link Companion / Dominated Creature */}
      <LightDismissDialog
        open={linkModalOpen}
        onClose={() => setLinkModalOpen(false)}
        title={`Vincular Criatura a ${creature.name}`}
        subtitle="Vínculos temporários permitem ao Mestre retomar o controle com 1 clique."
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
              <option value="permanent">Permanente / Leal (ex: Cavalo, Lobo Companheiro)</option>
              <option value="temporary">Temporário / Condicional (ex: Zumbi Dominado)</option>
            </select>
          </label>

          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={linkMounted}
              onChange={(e) => setLinkMounted(e.target.checked)}
            />
            <span>Iniciar já montado / acoplado</span>
          </label>

          <label className="flex flex-col gap-1">
            <span className="font-semibold">Observação / Condição</span>
            <input
              placeholder="Ex: Cavalo de alforje ou Controle mental por magia"
              value={linkNotes}
              onChange={(e) => setLinkNotes(e.target.value)}
              className="px-3 py-2 rounded-xl border"
              style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
            />
          </label>

          <button
            type="submit"
            className="py-2.5 px-4 rounded-xl font-bold cursor-pointer"
            style={{ background: 'var(--accent-amber)', color: 'var(--accent-amber-fg)' }}
          >
            Criar Vínculo
          </button>
        </form>
      </LightDismissDialog>

      {/* Dialog: Edit Creature Metadata & Visibility */}
      <LightDismissDialog
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        size="md"
        title={`Configurar Ficha: ${creature.name}`}
        subtitle="Ajuste sentidos, tamanho, controlador e sigilo da criatura."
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
              <span className="font-semibold">Tamanho Tático</span>
              <select
                value={editSize}
                onChange={(e) => setEditSize(e.target.value as CreatureRecord['sizeCategory'])}
                className="px-3 py-2 rounded-xl border"
                style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
              >
                <option value="tiny">Minúsculo (0.5 sub-quadrante)</option>
                <option value="small">Pequeno (0.5 sub-quadrante)</option>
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
                  <span className="font-semibold">Visibilidade na Aventura</span>
                  <select
                    value={editVisibility}
                    onChange={(e) => setEditVisibility(e.target.value as VisibilityScope)}
                    className="px-3 py-2 rounded-xl border"
                    style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
                  >
                    <option value="public">Público para a Mesa</option>
                    <option value="gm_only">Privado do Mestre (gm_only)</option>
                    <option value="restricted">Restrito a Jogadores Específicos</option>
                  </select>
                </label>
              </div>

              {editVisibility === 'restricted' && (
                <div className="flex flex-col gap-1.5">
                  <span className="font-semibold">Jogadores com Permissão de Visualização</span>
                  <div className="flex flex-wrap gap-2">
                    {workspace.campaign.members
                      .filter((m) => m.role === 'player')
                      .map((m) => {
                        const checked = editGrants.includes(m.userId);
                        return (
                          <label
                            key={m.userId}
                            className="px-2.5 py-1.5 rounded-lg border flex items-center gap-1.5 cursor-pointer"
                            style={{
                              background: checked
                                ? 'var(--accent-amber-soft)'
                                : 'var(--bg-elevated)',
                              borderColor: checked
                                ? 'var(--accent-amber)'
                                : 'var(--border-subtle)',
                            }}
                          >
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
                </div>
              )}
            </>
          )}

          <label className="flex flex-col gap-1">
            <span className="font-semibold">Biografia / Anotações</span>
            <textarea
              rows={3}
              value={editBio}
              onChange={(e) => setEditBio(e.target.value)}
              className="px-3 py-2 rounded-xl border"
              style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
            />
          </label>

          <div className="flex items-center justify-between gap-2 pt-2">
            {isGm && (
              <button
                type="button"
                onClick={() => void handleArchiveCreature()}
                className="px-3 py-2 rounded-xl border font-semibold flex items-center gap-1.5 cursor-pointer"
                style={{
                  background: 'transparent',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--status-err)',
                }}
              >
                <Archive size={14} aria-hidden="true" />
                <span>Arquivar</span>
              </button>
            )}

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
    </div>
  );
}

export type { ItemHistoryRecord };
