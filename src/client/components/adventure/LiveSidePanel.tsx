import React, { useState } from 'react';
import {
  ArrowRightLeft,
  BookmarkPlus,
  CloudSnow,
  Flame,
  Lock,
  MessageSquare,
  Pencil,
  Plus,
  Send,
  SlidersHorizontal,
  Sparkles,
  Swords,
  Trash2,
  Unlock,
  XCircle,
} from 'lucide-react';
import { formatInGameTick, formatRemainingDuration } from '@shared/engine/memory.ts';
import type { AdventureWorkspacePayload } from '@shared/etapa1-types.ts';
import type {
  ActionModifiersMap,
  BundledEffectRule,
  ModifierPresetRecord,
  RandomTableEntry,
  ResolvedTableRollPayload,
  Stage2SupplementPayload,
  StatModifierRule,
} from '@shared/etapa2-types.ts';
import type { Stage3SupplementPayload } from '@shared/etapa3-types.ts';
import type { ActionCategory, DieType, VisibilityScope } from '@shared/types.ts';
import { apiFetch } from '../../lib/api.ts';
import { DiceIcon } from '../icons/RpgIcons.tsx';
import { LightDismissDialog } from '../LightDismissDialog.tsx';

const QUICK_DICE: DieType[] = ['d4', 'd6', 'd8', 'd10', 'd12', 'd20', 'd100'];

const CATEGORY_LABELS: Record<ActionCategory, string> = {
  combat: 'Combate',
  movement: 'Movimento',
  investigation: 'Investigação',
  interaction: 'Interação',
  perception: 'Percepção',
  general: 'Geral',
};

interface LiveSidePanelProps {
  workspace: AdventureWorkspacePayload;
  stage2: Stage2SupplementPayload;
  stage3?: Stage3SupplementPayload | null;
  currentUserId: string;
  selectedCreatureId: string | null;
  forcedTab?: 'dice' | 'interactions' | 'turns_weather';
  onRefresh: () => Promise<void>;
}

export function LiveSidePanel({
  workspace,
  stage2,
  stage3,
  currentUserId,
  selectedCreatureId,
  forcedTab,
  onRefresh,
}: LiveSidePanelProps) {
  const isGm = workspace.campaign.isGm;
  const [internalTab, setInternalTab] = useState<'dice' | 'interactions' | 'turns_weather'>('dice');
  const activeTab = forcedTab ?? internalTab;

  // --- Quick Hybrid Roller State ---
  const [quickDie, setQuickDie] = useState<DieType>('d20');
  const [quickFormulaExtra, setQuickFormulaExtra] = useState('');
  const [quickCategory, setQuickCategory] = useState<ActionCategory>('general');
  const [quickPhysical, setQuickPhysical] = useState('15');
  const [rollErr, setRollErr] = useState<string | null>(null);

  // Per-request physical input keyed by rollRequest.id
  const [reqPhysicalMap, setReqPhysicalMap] = useState<Record<string, string>>({});

  // --- GM Roll Request Modal ---
  const [rollPromptOpen, setRollPromptOpen] = useState(false);
  const [rpTargetUserId, setRpTargetUserId] = useState('');
  const [rpCreatureId, setRpCreatureId] = useState('');
  const [rpCategory, setRpCategory] = useState<ActionCategory>('investigation');
  const [rpText, setRpText] = useState('');
  const [rpFormula, setRpFormula] = useState('1d20 + mod(int)');
  const [rpTableText, setRpTableText] = useState('');
  const [rpSaveRecurring, setRpSaveRecurring] = useState(false);

  // --- Interactions & Trade State ---
  const [activeInteractionId, setActiveInteractionId] = useState<string | null>(null);
  const [newIntOpen, setNewIntOpen] = useState(false);
  const [newIntTitle, setNewIntTitle] = useState('');
  const [newIntScope, setNewIntScope] = useState<VisibilityScope>('public');
  const [newIntGrants, setNewIntGrants] = useState<string[]>([]);

  const [speakerCreatureId, setSpeakerCreatureId] = useState<string>('');
  const [chatMessage, setChatMessage] = useState('');

  const [tradeOpen, setTradeOpen] = useState(false);
  const [tradeFromId, setTradeFromId] = useState('');
  const [tradeToId, setTradeToId] = useState('');
  const [tradeItemId, setTradeItemId] = useState('');
  const [tradeCoins, setTradeCoins] = useState(0);
  const [tradeSaveMemory, setTradeSaveMemory] = useState(true);
  const [tradeNotes, setTradeNotes] = useState('');
  const [tradeErr, setTradeErr] = useState<string | null>(null);

  const [saveMemOpen, setSaveMemOpen] = useState(false);
  const [memExcerptTitle, setMemExcerptTitle] = useState('');
  const [memExcerptBody, setMemExcerptBody] = useState('');
  const [memTargetCids, setMemTargetCids] = useState<string[]>([]);

  // --- Turn Lock & Weather Modals ---
  const [newLockOpen, setNewLockOpen] = useState(false);
  const [lkCreatureId, setLkCreatureId] = useState('');
  const [lkTitle, setLkTitle] = useState('');
  const [lkPublicStatus, setLkPublicStatus] = useState('Explorando os arredores...');
  const [lkTurns, setLkTurns] = useState(3);
  const [lkGmNotes, setLkGmNotes] = useState('');
  const [lkOutcome, setLkOutcome] = useState('');

  const [newEnvOpen, setNewEnvOpen] = useState(false);
  const [envPresetId, setEnvPresetId] = useState(stage2.modifierPresets[0]?.id ?? '');
  const [envMandatory, setEnvMandatory] = useState(true);

  // --- Presets, Multi-Effect Climates & Custom Categories Modal ---
  const [presetsModalOpen, setPresetsModalOpen] = useState(false);
  const [editingPresetId, setEditingPresetId] = useState<string | null>(null);
  const [prName, setPrName] = useState('');
  const [prCategory, setPrCategory] = useState<ModifierPresetRecord['category']>('weather');
  const [prCustomCatLabel, setPrCustomCatLabel] = useState('');
  const [prDescription, setPrDescription] = useState('');
  const [prBaseStats, setPrBaseStats] = useState<StatModifierRule[]>([]);
  const [prBaseActions, setPrBaseActions] = useState<ActionModifiersMap>({});
  const [prBundled, setPrBundled] = useState<BundledEffectRule[]>([]);
  const [prGlobal, setPrGlobal] = useState(false);
  const [prSaving, setPrSaving] = useState(false);

  const [catDomain, setCatDomain] = useState<'environment' | 'preset' | 'class'>('environment');
  const [catName, setCatName] = useState('');
  const [catColor, setCatColor] = useState('#ea580c');
  const [catDesc, setCatDesc] = useState('');
  const [catGlobal, setCatGlobal] = useState(true);

  const [initAddCreatureId, setInitAddCreatureId] = useState('');
  const [initAddScore, setInitAddScore] = useState('12');

  function startNewPresetDraft() {
    setEditingPresetId(null);
    setPrName('');
    setPrCategory('weather');
    setPrCustomCatLabel('');
    setPrDescription('');
    setPrBaseStats([]);
    setPrBaseActions({});
    setPrBundled([
      {
        id: `rule_${Date.now()}`,
        name: 'Efeito Inicial',
        effectCategory: 'weather',
        customCategoryLabel: null,
        description: '',
        triggerAfterSeconds: 0,
        statModifiers: [],
        actionModifiers: {},
      },
    ]);
    setPrGlobal(false);
  }

  function loadPresetIntoEditor(p: ModifierPresetRecord) {
    setEditingPresetId(p.id);
    setPrName(p.name);
    setPrCategory(p.category);
    setPrCustomCatLabel(p.customCategoryLabel ?? '');
    setPrDescription(p.description);
    setPrBaseStats([...p.defaultStatModifiers]);
    setPrBaseActions({ ...p.defaultActionModifiers });
    setPrBundled(
      p.bundledEffects.map((r) => ({
        ...r,
        statModifiers: [...r.statModifiers],
        actionModifiers: { ...r.actionModifiers },
      }))
    );
    setPrGlobal(p.adventureId === null);
  }

  async function handleSavePreset(e: React.FormEvent) {
    e.preventDefault();
    if (!prName.trim()) return;
    setPrSaving(true);
    try {
      const payload = {
        adventureId: workspace.adventure.id,
        name: prName.trim(),
        category: prCategory,
        customCategoryLabel: prCustomCatLabel.trim() || null,
        description: prDescription.trim(),
        defaultStatModifiers: prBaseStats,
        defaultActionModifiers: prBaseActions,
        bundledEffects: prBundled,
        isGlobal: prGlobal,
      };
      if (editingPresetId) {
        await apiFetch(`/api/modifier-presets/${editingPresetId}`, {
          method: 'PATCH',
          json: payload,
        });
      } else {
        await apiFetch(`/api/adventures/${workspace.adventure.id}/modifier-presets`, {
          method: 'POST',
          json: payload,
        });
      }
      await onRefresh();
      startNewPresetDraft();
    } finally {
      setPrSaving(false);
    }
  }

  async function handleDeletePreset(presetId: string) {
    await apiFetch(`/api/modifier-presets/${presetId}`, { method: 'DELETE' });
    if (editingPresetId === presetId) startNewPresetDraft();
    await onRefresh();
  }

  async function handleCreateCategory(e: React.FormEvent) {
    e.preventDefault();
    if (!catName.trim()) return;
    await apiFetch(`/api/adventures/${workspace.adventure.id}/categories`, {
      method: 'POST',
      json: {
        domain: catDomain,
        name: catName.trim(),
        color: catColor,
        description: catDesc.trim(),
        isGlobal: catGlobal,
      },
    });
    setCatName('');
    setCatDesc('');
    await onRefresh();
  }

  async function handleDeleteCategory(categoryId: string) {
    await apiFetch(`/api/categories/${categoryId}`, { method: 'DELETE' });
    await onRefresh();
  }

  const currentInteraction =
    stage2.interactions.find((i) => i.id === activeInteractionId) ??
    stage2.interactions[0] ??
    null;

  function parseRandomTableLines(raw: string): RandomTableEntry[] {
    // Format: `1-10: Truta comum` per line
    const entries: RandomTableEntry[] = [];
    for (const line of raw.split('\n')) {
      const m = /^\s*(-?\d+)\s*(?:-\s*(-?\d+))?\s*:\s*(.+)$/.exec(line);
      if (m) {
        const min = Number(m[1]);
        const max = m[2] !== undefined ? Number(m[2]) : min;
        entries.push({ min, max, result: m[3]!.trim() });
      }
    }
    return entries;
  }

  async function executeQuickRoll(rollSource: 'physical' | 'digital', customFormula?: string, customTitle?: string, customCat?: ActionCategory, customTable?: RandomTableEntry[]) {
    setRollErr(null);
    const formula =
      customFormula ??
      `${quickDie}${quickFormulaExtra.trim() ? ` ${quickFormulaExtra.trim()}` : ''}`;

    try {
      await apiFetch(`/api/adventures/${workspace.adventure.id}/rolls/execute`, {
        method: 'POST',
        json: {
          creatureId: selectedCreatureId,
          title: customTitle ?? `Rolagem (${CATEGORY_LABELS[customCat ?? quickCategory]})`,
          actionCategory: customCat ?? quickCategory,
          diceFormula: formula,
          rollSource,
          physicalRolls: rollSource === 'physical' ? [Number(quickPhysical)] : undefined,
          randomTable: customTable,
        },
      });
      await onRefresh();
    } catch (err) {
      setRollErr(err instanceof Error ? err.message : 'Erro na rolagem.');
    }
  }

  async function respondRollRequest(
    reqId: string,
    rollSource: 'physical' | 'digital'
  ) {
    setRollErr(null);
    const physVal = Number(reqPhysicalMap[reqId] ?? '14');
    try {
      await apiFetch(`/api/adventures/${workspace.adventure.id}/rolls/execute`, {
        method: 'POST',
        json: {
          rollRequestId: reqId,
          rollSource,
          physicalRolls: rollSource === 'physical' ? [physVal] : undefined,
        },
      });
      await onRefresh();
    } catch (err) {
      setRollErr(err instanceof Error ? err.message : 'Erro ao responder rolagem.');
    }
  }

  async function handleSendRollPrompt(e: React.FormEvent) {
    e.preventDefault();
    await apiFetch(`/api/adventures/${workspace.adventure.id}/roll-requests`, {
      method: 'POST',
      json: {
        targetUserId: rpTargetUserId,
        targetCreatureId: rpCreatureId || null,
        actionCategory: rpCategory,
        promptText: rpText,
        diceFormula: rpFormula,
        randomTable: parseRandomTableLines(rpTableText),
        saveAsRecurringAction: rpSaveRecurring,
      },
    });
    setRollPromptOpen(false);
    setRpText('');
    setRpTableText('');
    await onRefresh();
  }

  async function handleCreateInteraction(e: React.FormEvent) {
    e.preventDefault();
    const res = await apiFetch<{ id: string }>(
      `/api/adventures/${workspace.adventure.id}/interactions`,
      {
        method: 'POST',
        json: {
          title: newIntTitle,
          visibilityScope: isGm ? newIntScope : 'public',
          grantedUserIds: newIntGrants,
        },
      }
    );
    setNewIntOpen(false);
    setNewIntTitle('');
    await onRefresh();
    setActiveInteractionId(res.id);
  }

  async function handleSendDialogue(e: React.FormEvent) {
    e.preventDefault();
    if (!currentInteraction || !chatMessage.trim()) return;
    await apiFetch(`/api/interactions/${currentInteraction.id}/messages`, {
      method: 'POST',
      json: {
        content: chatMessage,
        impersonatedCreatureId: speakerCreatureId || null,
      },
    });
    setChatMessage('');
    await onRefresh();
  }

  async function handleExecuteTrade(e: React.FormEvent) {
    e.preventDefault();
    if (!currentInteraction) return;
    setTradeErr(null);
    try {
      await apiFetch(`/api/interactions/${currentInteraction.id}/trade`, {
        method: 'POST',
        json: {
          fromCreatureId: tradeFromId,
          toCreatureId: tradeToId,
          itemId: tradeItemId || null,
          coinsAmount: Number(tradeCoins) || 0,
          createMemoryForGiver: tradeSaveMemory,
          notes: tradeNotes,
        },
      });
      setTradeOpen(false);
      setTradeNotes('');
      setTradeCoins(0);
      await onRefresh();
    } catch (err) {
      setTradeErr(err instanceof Error ? err.message : 'Erro ao executar troca.');
    }
  }

  async function handleSaveInteractionMemory(e: React.FormEvent) {
    e.preventDefault();
    if (!currentInteraction) return;
    await apiFetch(`/api/interactions/${currentInteraction.id}/save-memory`, {
      method: 'POST',
      json: {
        targetCreatureIds: memTargetCids,
        title: memExcerptTitle,
        excerpt: memExcerptBody,
      },
    });
    setSaveMemOpen(false);
    setMemExcerptTitle('');
    setMemExcerptBody('');
    await onRefresh();
  }

  async function handleCreateTurnLock(e: React.FormEvent) {
    e.preventDefault();
    await apiFetch(`/api/adventures/${workspace.adventure.id}/turn-locks`, {
      method: 'POST',
      json: {
        creatureId: lkCreatureId,
        title: lkTitle,
        playerVisibleStatus: lkPublicStatus,
        totalTurns: Number(lkTurns) || 3,
        gmNotes: lkGmNotes || undefined,
        pendingOutcomeText: lkOutcome || undefined,
      },
    });
    setNewLockOpen(false);
    setLkTitle('');
    setLkGmNotes('');
    setLkOutcome('');
    await onRefresh();
  }

  async function handleLockAction(lockId: string, action: 'reveal_now' | 'cancel') {
    await apiFetch(`/api/turn-locks/${lockId}`, {
      method: 'PATCH',
      json: { action },
    });
    await onRefresh();
  }

  async function handleActivateEnvironment(e: React.FormEvent) {
    e.preventDefault();
    await apiFetch(`/api/adventures/${workspace.adventure.id}/environments`, {
      method: 'POST',
      json: {
        presetId: envPresetId || null,
        isMandatory: envMandatory,
      },
    });
    setNewEnvOpen(false);
    await onRefresh();
  }

  async function handleToggleEnvironment(envId: string, isActive: boolean) {
    await apiFetch(`/api/environments/${envId}`, {
      method: 'PATCH',
      json: { isActive },
    });
    await onRefresh();
  }

  async function handleRemoveEffectManually(effectId: string) {
    await apiFetch(`/api/effects/${effectId}`, {
      method: 'PATCH',
      json: { removeManually: true, endedReason: 'Encerrado manualmente na mesa' },
    });
    await onRefresh();
  }

  const availableTradeItems = workspace.items.filter(
    (it) => it.containerType === 'creature' && it.containerCreatureId === tradeFromId
  );

  return (
    <aside
      className="rounded-2xl border p-4 flex flex-col gap-4 text-xs"
      style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
    >
      {/* Side Panel Tabs (Hidden when Mobile passes forcedTab) */}
      {!forcedTab && (
        <div className="rpg-tablist" role="tablist" aria-label="Painel ao vivo da mesa">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'dice'}
            onClick={() => setInternalTab('dice')}
            className="rpg-tab flex-1 justify-center"
          >
            <span>Dados ({stage2.rollRequests.length})</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'interactions'}
            onClick={() => setInternalTab('interactions')}
            className="rpg-tab flex-1 justify-center"
          >
            <span>NPCs &amp; Troca</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'turns_weather'}
            onClick={() => setInternalTab('turns_weather')}
            className="rpg-tab flex-1 justify-center"
          >
            <span>Turnos &amp; Clima</span>
          </button>
        </div>
      )}

      {/* ====================================================================
          TAB 1: HYBRID DICE ROLLER, IMPROVISED PROMPTS & LOG
         ==================================================================== */}
      {activeTab === 'dice' && (
        <div className="flex flex-col gap-3.5">
          {isGm && (
            <button
              type="button"
              onClick={() => {
                const firstMember =
                  workspace.campaign.members.find((m) => m.role === 'player') ??
                  workspace.campaign.members[0];
                setRpTargetUserId(firstMember?.userId ?? currentUserId);
                setRpCreatureId(workspace.creatures.find((c) => c.kind === 'pc')?.id ?? '');
                setRollPromptOpen(true);
              }}
              className="py-2 px-3 rounded-xl font-bold flex items-center justify-center gap-1.5 cursor-pointer"
              style={{ background: 'var(--accent-amber)', color: 'var(--accent-amber-fg)' }}
            >
              <Sparkles size={14} aria-hidden="true" />
              <span>Pedir Rolagem (Improviso / Tabela)</span>
            </button>
          )}

          {/* Pending Roll Requests */}
          {stage2.rollRequests.map((rr) => (
            <div
              key={rr.id}
              className="rounded-xl border p-3.5 flex flex-col gap-2.5"
              style={{
                background: 'var(--accent-amber-soft)',
                borderColor: 'var(--accent-amber)',
              }}
            >
              <div className="flex items-start justify-between gap-2">
                <div>
                  <strong className="text-sm">{rr.promptText}</strong>
                  <div style={{ color: 'var(--fg-secondary)' }}>
                    Para: {rr.targetCreatureName ?? rr.targetUserDisplayName} •{' '}
                    <code className="font-mono-tabular font-bold">{rr.diceFormula}</code>
                  </div>
                </div>
                <span
                  className="px-2 py-0.5 rounded-full text-[10px] font-bold border"
                  style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-strong)' }}
                >
                  {CATEGORY_LABELS[rr.actionCategory]}
                </span>
              </div>

              {(rr.targetUserId === currentUserId || isGm) && (
                <div className="flex flex-col gap-2">
                  <div className="flex gap-1.5">
                    <input
                      type="number"
                      min={1}
                      max={100}
                      aria-label="Valor do dado físico"
                      value={reqPhysicalMap[rr.id] ?? '14'}
                      onChange={(e) =>
                        setReqPhysicalMap((p) => ({ ...p, [rr.id]: e.target.value }))
                      }
                      className="w-16 px-2 py-1.5 rounded-lg border text-center font-mono-tabular font-bold"
                      style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-strong)' }}
                    />
                    <button
                      type="button"
                      onClick={() => void respondRollRequest(rr.id, 'physical')}
                      className="flex-1 py-1.5 px-2.5 rounded-lg border font-bold cursor-pointer"
                      style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-strong)' }}
                    >
                      Enviar Dado Físico
                    </button>
                  </div>
                  <button
                    type="button"
                    onClick={() => void respondRollRequest(rr.id, 'digital')}
                    className="py-2 px-3 rounded-lg font-bold flex items-center justify-center gap-1.5 cursor-pointer"
                    style={{ background: 'var(--accent-amber)', color: 'var(--accent-amber-fg)' }}
                  >
                    <DiceIcon die="d20" size={15} />
                    <span>Rolar Digital Aleatório</span>
                  </button>
                </div>
              )}
            </div>
          ))}

          {/* Quick Hybrid Roller Box */}
          <div
            className="rounded-xl border p-3 flex flex-col gap-2.5"
            style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
          >
            <div className="flex items-center justify-between">
              <strong className="font-semibold">Rolador Híbrido Rápido</strong>
              <select
                value={quickCategory}
                onChange={(e) => setQuickCategory(e.target.value as ActionCategory)}
                aria-label="Categoria da ação"
                className="px-2 py-1 rounded-lg border text-[11px]"
                style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
              >
                {Object.entries(CATEGORY_LABELS).map(([k, lbl]) => (
                  <option key={k} value={k}>
                    {lbl}
                  </option>
                ))}
              </select>
            </div>

            <div className="grid grid-cols-7 gap-1">
              {QUICK_DICE.map((d) => {
                const active = quickDie === d;
                return (
                  <button
                    key={d}
                    type="button"
                    onClick={() => setQuickDie(d)}
                    className="py-1.5 rounded-lg border flex flex-col items-center gap-0.5 cursor-pointer"
                    style={{
                      background: active ? 'var(--accent-amber)' : 'var(--bg-surface)',
                      borderColor: active ? 'var(--accent-amber)' : 'var(--border-subtle)',
                      color: active ? 'var(--accent-amber-fg)' : 'var(--fg-primary)',
                    }}
                  >
                    <DiceIcon die={d} size={16} />
                    <span className="font-mono-tabular text-[10px] font-bold">{d}</span>
                  </button>
                );
              })}
            </div>

            <input
              placeholder="Modificador opcional (ex: + mod(for) ou + 2)"
              value={quickFormulaExtra}
              onChange={(e) => setQuickFormulaExtra(e.target.value)}
              className="px-2.5 py-1.5 rounded-lg border font-mono-tabular"
              style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
            />

            <div className="flex gap-1.5">
              <input
                type="number"
                min={1}
                max={100}
                aria-label="Valor obtido no dado físico"
                value={quickPhysical}
                onChange={(e) => setQuickPhysical(e.target.value)}
                className="w-16 px-2 py-1.5 rounded-lg border text-center font-mono-tabular font-bold"
                style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-strong)' }}
              />
              <button
                type="button"
                onClick={() => void executeQuickRoll('physical')}
                className="flex-1 py-1.5 px-2.5 rounded-lg border font-bold cursor-pointer"
                style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-strong)' }}
              >
                Dado Físico
              </button>
              <button
                type="button"
                onClick={() => void executeQuickRoll('digital')}
                className="flex-1 py-1.5 px-2.5 rounded-lg font-bold cursor-pointer"
                style={{ background: 'var(--accent-amber)', color: 'var(--accent-amber-fg)' }}
              >
                Rolar Digital
              </button>
            </div>

            {rollErr && <div style={{ color: 'var(--status-err)' }}>{rollErr}</div>}
          </div>

          {/* Saved Recurring Actions */}
          {stage2.customActions.length > 0 && (
            <div className="flex flex-col gap-1.5">
              <strong style={{ color: 'var(--fg-secondary)' }}>Ações Salvas</strong>
              {stage2.customActions.map((ca) => (
                <div
                  key={ca.id}
                  className="p-2.5 rounded-xl border flex items-center justify-between gap-2"
                  style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                >
                  <div className="min-w-0">
                    <strong className="truncate block">{ca.name}</strong>
                    <span className="font-mono-tabular text-[11px]" style={{ color: 'var(--fg-muted)' }}>
                      {ca.diceFormula} • {CATEGORY_LABELS[ca.actionCategory]}
                    </span>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() =>
                        void executeQuickRoll(
                          'digital',
                          ca.diceFormula,
                          ca.name,
                          ca.actionCategory,
                          ca.randomTable
                        )
                      }
                      className="px-2.5 py-1 rounded-lg font-bold cursor-pointer"
                      style={{ background: 'var(--accent-amber)', color: 'var(--accent-amber-fg)' }}
                    >
                      Rolar
                    </button>
                    {(isGm || ca.createdBy === currentUserId) && (
                      <button
                        type="button"
                        aria-label={`Excluir ação salva ${ca.name}`}
                        onClick={() =>
                          void apiFetch(`/api/actions/${ca.id}`, { method: 'DELETE' }).then(() =>
                            onRefresh()
                          )
                        }
                        className="p-1.5 rounded-lg border cursor-pointer"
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

          {/* Live Dice Log */}
          <div className="flex flex-col gap-1.5">
            <strong style={{ color: 'var(--fg-secondary)' }}>Log Técnico de Rolagens</strong>
            <div className="flex flex-col gap-2 max-h-72 overflow-y-auto">
              {stage2.diceLogs.length === 0 ? (
                <span style={{ color: 'var(--fg-muted)' }}>Nenhuma rolagem registrada ainda.</span>
              ) : (
                stage2.diceLogs.map((log) => {
                  const p = log.payload as unknown as ResolvedTableRollPayload | null;
                  return (
                    <div
                      key={log.id}
                      className="rounded-xl border p-2.5 flex items-center justify-between gap-2"
                      style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <strong>{log.creatureName ?? log.authorDisplayName}</strong>
                          <span className="text-[10px] px-1.5 py-0.5 rounded uppercase font-bold" style={{ background: 'var(--bg-surface)' }}>
                            {p?.rollSource === 'physical' ? 'Físico' : `Digital ${p?.die ?? ''}`}
                          </span>
                        </div>
                        <div style={{ color: 'var(--fg-secondary)' }}>{log.content}</div>
                        {p && (
                          <div className="font-mono-tabular text-[11px]" style={{ color: 'var(--fg-muted)' }}>
                            Dados [{p.rawRolls.join(', ')}]
                            {p.modifiers.map((m) => ` ${m.value >= 0 ? '+' : ''}${m.value} (${m.label})`).join('')}
                          </div>
                        )}
                        {p?.randomTableHit && (
                          <div className="font-bold mt-0.5" style={{ color: 'var(--status-ok)' }}>
                            🎲 Tabela: {p.randomTableHit}
                          </div>
                        )}
                      </div>

                      <div
                        className="font-mono-tabular text-base font-extrabold px-2.5 py-1 rounded-lg shrink-0"
                        style={{
                          background: 'var(--accent-amber-soft)',
                          color: 'var(--accent-amber)',
                        }}
                      >
                        {p?.finalTotal ?? '—'}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}

      {/* ====================================================================
          TAB 2: NPC INTERACTIONS, IMPERSONATION & ATOMIC TRADES
         ==================================================================== */}
      {activeTab === 'interactions' && (
        <div className="flex flex-col gap-3">
          <div className="flex items-center justify-between gap-2">
            <select
              value={currentInteraction?.id ?? ''}
              onChange={(e) => setActiveInteractionId(e.target.value)}
              aria-label="Selecionar conversa ativa"
              className="flex-1 px-2.5 py-1.5 rounded-xl border font-semibold"
              style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
            >
              {stage2.interactions.length === 0 ? (
                <option value="">Nenhuma conversa ativa</option>
              ) : (
                stage2.interactions.map((inter) => (
                  <option key={inter.id} value={inter.id}>
                    {inter.title} ({inter.visibilityScope === 'gm_only' ? 'GM' : 'Ativa'})
                  </option>
                ))
              )}
            </select>

            <button
              type="button"
              onClick={() => setNewIntOpen(true)}
              className="px-2.5 py-1.5 rounded-xl font-bold flex items-center gap-1 cursor-pointer shrink-0"
              style={{ background: 'var(--accent-amber)', color: 'var(--accent-amber-fg)' }}
            >
              <Plus size={14} aria-hidden="true" />
              <span>Nova</span>
            </button>

            {isGm && currentInteraction && (
              <button
                type="button"
                aria-label={`Excluir conversa ${currentInteraction.title}`}
                onClick={() =>
                  void apiFetch(`/api/interactions/${currentInteraction.id}`, {
                    method: 'DELETE',
                  }).then(() => {
                    setActiveInteractionId(null);
                    return onRefresh();
                  })
                }
                className="p-1.5 rounded-xl border cursor-pointer shrink-0"
                style={{
                  background: 'var(--bg-elevated)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--status-err)',
                }}
              >
                <Trash2 size={14} aria-hidden="true" />
              </button>
            )}
          </div>

          {currentInteraction ? (
            <>
              {/* Action Triggers inside Interaction */}
              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    const c0 = workspace.creatures[0]?.id ?? '';
                    const c1 = workspace.creatures[1]?.id ?? c0;
                    setTradeFromId(selectedCreatureId ?? c0);
                    setTradeToId(c1);
                    setTradeItemId('');
                    setTradeOpen(true);
                  }}
                  className="flex-1 py-1.5 px-2.5 rounded-lg border font-semibold flex items-center justify-center gap-1 cursor-pointer"
                  style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                >
                  <ArrowRightLeft size={13} aria-hidden="true" />
                  <span>Propor / Executar Troca</span>
                </button>

                {isGm && (
                  <button
                    type="button"
                    onClick={() => {
                      const pcs = workspace.creatures
                        .filter((c) => c.kind === 'pc')
                        .map((c) => c.id);
                      setMemTargetCids(pcs);
                      setSaveMemOpen(true);
                    }}
                    className="py-1.5 px-2.5 rounded-lg border font-semibold flex items-center gap-1 cursor-pointer"
                    style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                  >
                    <BookmarkPlus size={13} aria-hidden="true" />
                    <span>Lembrança</span>
                  </button>
                )}
              </div>

              {/* Messages Feed */}
              <div
                className="rounded-xl border p-3 max-h-72 overflow-y-auto flex flex-col gap-2.5"
                style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
              >
                {currentInteraction.messages.length === 0 ? (
                  <span style={{ color: 'var(--fg-muted)' }}>
                    Inicie o diálogo abaixo (o Mestre pode falar como qualquer NPC).
                  </span>
                ) : (
                  currentInteraction.messages.map((m) => (
                    <div
                      key={m.id}
                      className="rounded-xl border p-2.5 flex flex-col gap-1"
                      style={{
                        background:
                          m.messageType === 'trade'
                            ? 'var(--accent-amber-soft)'
                            : 'var(--bg-surface)',
                        borderColor:
                          m.messageType === 'trade'
                            ? 'var(--accent-amber)'
                            : 'var(--border-subtle)',
                      }}
                    >
                      <div className="flex items-center justify-between text-[11px]">
                        <strong style={{ color: 'var(--accent-amber)' }}>
                          {m.impersonatedCreatureName ?? m.senderDisplayName}
                        </strong>
                        <span className="font-mono-tabular" style={{ color: 'var(--fg-muted)' }}>
                          {formatInGameTick(m.inGameTick)}
                        </span>
                      </div>
                      <div className="whitespace-pre-line">{m.content}</div>
                    </div>
                  ))
                )}
              </div>

              {/* Impersonation + Send Form */}
              <form onSubmit={(e) => void handleSendDialogue(e)} className="flex flex-col gap-2">
                <select
                  value={speakerCreatureId}
                  onChange={(e) => setSpeakerCreatureId(e.target.value)}
                  aria-label="Falar como personagem ou NPC"
                  className="px-2.5 py-1.5 rounded-lg border text-[11px]"
                  style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                >
                  <option value="">
                    Falar como: {isGm ? 'Narrador / Mestre' : 'Jogador'}
                  </option>
                  {workspace.creatures
                    .filter(
                      (c) =>
                        isGm ||
                        c.ownerUserId === currentUserId ||
                        c.controllerUserId === currentUserId
                    )
                    .map((c) => (
                      <option key={c.id} value={c.id}>
                        Falar como: {c.name} ({c.kind.toUpperCase()})
                      </option>
                    ))}
                </select>

                <div className="flex gap-1.5">
                  <input
                    required
                    placeholder="Escreva a fala..."
                    value={chatMessage}
                    onChange={(e) => setChatMessage(e.target.value)}
                    className="flex-1 px-3 py-2 rounded-xl border"
                    style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
                  />
                  <button
                    type="submit"
                    aria-label="Enviar fala"
                    className="px-3 py-2 rounded-xl font-bold flex items-center justify-center cursor-pointer"
                    style={{ background: 'var(--accent-amber)', color: 'var(--accent-amber-fg)' }}
                  >
                    <Send size={15} aria-hidden="true" />
                  </button>
                </div>
              </form>
            </>
          ) : (
            <div
              className="rounded-xl border p-6 text-center flex flex-col items-center gap-2"
              style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)', color: 'var(--fg-muted)' }}
            >
              <MessageSquare size={22} aria-hidden="true" />
              <span>Crie uma interação para dialogar com NPCs e realizar trocas atômicas.</span>
            </div>
          )}
        </div>
      )}

      {/* ====================================================================
          TAB 3: INITIATIVE, TURN LOCKS, WEATHER/ENVIRONMENTS & ACTIVE EFFECTS
         ==================================================================== */}
      {activeTab === 'turns_weather' && (
        <div className="flex flex-col gap-4">
          {/* Combat Initiative Tracker */}
          <div className="flex flex-col gap-2 pb-3 border-b" style={{ borderColor: 'var(--border-subtle)' }}>
            <div className="flex items-center justify-between gap-2">
              <strong className="flex items-center gap-1.5">
                <Swords size={14} style={{ color: 'var(--accent-amber)' }} aria-hidden="true" />
                <span>
                  Rastreador de Iniciativa
                  {stage3?.activeTurnTracker ? ` (Rodada #${stage3.activeTurnTracker.roundNumber})` : ''}
                </span>
              </strong>

              {isGm && !stage3?.activeTurnTracker && (
                <button
                  type="button"
                  onClick={() =>
                    void apiFetch(`/api/adventures/${workspace.adventure.id}/initiative/start`, {
                      method: 'POST',
                      json: { mapId: stage3?.activeSceneMapId ?? null },
                    }).then(() => onRefresh())
                  }
                  className="px-2.5 py-1 rounded-lg font-bold cursor-pointer"
                  style={{ background: 'var(--accent-amber)', color: 'var(--accent-amber-fg)' }}
                >
                  Iniciar Combate
                </button>
              )}

              {isGm && stage3?.activeTurnTracker && (
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() =>
                      void apiFetch(`/api/adventures/${workspace.adventure.id}/initiative/next`, {
                        method: 'POST',
                        json: {},
                      }).then(() => onRefresh())
                    }
                    className="px-2.5 py-1 rounded-lg font-bold cursor-pointer"
                    style={{ background: 'var(--accent-amber)', color: 'var(--accent-amber-fg)' }}
                  >
                    Próximo Turno
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      void apiFetch(`/api/adventures/${workspace.adventure.id}/initiative/end`, {
                        method: 'POST',
                        json: {},
                      }).then(() => onRefresh())
                    }
                    className="px-2 py-1 rounded-lg border cursor-pointer"
                    style={{ borderColor: 'var(--border-subtle)', color: 'var(--status-err)' }}
                  >
                    Encerrar
                  </button>
                </div>
              )}
            </div>

            {!stage3?.activeTurnTracker ? (
              <span style={{ color: 'var(--fg-muted)' }}>
                Fora de combate em turnos (exploração livre).
              </span>
            ) : (
              <div className="flex flex-col gap-1.5">
                {stage3.activeTurnTracker.participants.map((p, idx) => {
                  const isCurrent = idx === stage3.activeTurnTracker!.currentTurnIndex;
                  return (
                    <div
                      key={p.id}
                      className="px-3 py-2 rounded-xl border flex items-center justify-between gap-2"
                      style={{
                        background: isCurrent ? 'var(--accent-amber-soft)' : 'var(--bg-elevated)',
                        borderColor: isCurrent ? 'var(--accent-amber)' : 'var(--border-subtle)',
                      }}
                    >
                      <span className="font-semibold flex items-center gap-1.5">
                        {isCurrent && <span style={{ color: 'var(--accent-amber)' }}>▶</span>}
                        <span>{p.creatureName}</span>
                        {p.hasActed && !isCurrent && (
                          <span className="text-[10px]" style={{ color: 'var(--fg-muted)' }}>
                            (agiu)
                          </span>
                        )}
                      </span>
                      <span className="font-mono-tabular font-bold" style={{ color: 'var(--accent-amber)' }}>
                        Inic. {p.initiativeScore}
                      </span>
                    </div>
                  );
                })}

                {isGm && workspace.creatures.length > 0 && (
                  <div className="flex items-center gap-1.5 pt-1">
                    <select
                      aria-label="Criatura para adicionar ou ajustar iniciativa"
                      value={initAddCreatureId || workspace.creatures[0]!.id}
                      onChange={(e) => setInitAddCreatureId(e.target.value)}
                      className="flex-1 px-2 py-1 rounded-lg border"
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
                    <input
                      type="number"
                      aria-label="Valor de iniciativa"
                      value={initAddScore}
                      onChange={(e) => setInitAddScore(e.target.value)}
                      className="w-14 px-2 py-1 rounded-lg border font-mono-tabular text-center"
                      style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
                    />
                    <button
                      type="button"
                      onClick={() => {
                        const cid = initAddCreatureId || workspace.creatures[0]?.id;
                        if (!cid) return;
                        void apiFetch(
                          `/api/adventures/${workspace.adventure.id}/initiative/participants`,
                          {
                            method: 'POST',
                            json: {
                              creatureId: cid,
                              initiativeScore: Number(initAddScore) || 10,
                            },
                          }
                        ).then(() => onRefresh());
                      }}
                      className="px-2.5 py-1 rounded-lg border font-semibold cursor-pointer"
                      style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-strong)' }}
                    >
                      Definir
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Prolonged Turn Locks */}
          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between">
              <strong className="flex items-center gap-1.5">
                <Lock size={14} style={{ color: 'var(--status-warn)' }} aria-hidden="true" />
                <span>Bloqueios de Turno ({stage2.turnLocks.length})</span>
              </strong>
              {isGm && workspace.creatures.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setLkCreatureId(selectedCreatureId ?? workspace.creatures[0]!.id);
                    setNewLockOpen(true);
                  }}
                  className="px-2.5 py-1 rounded-lg border font-semibold cursor-pointer"
                  style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                >
                  + Bloqueio
                </button>
              )}
            </div>

            {stage2.turnLocks.length === 0 ? (
              <span style={{ color: 'var(--fg-muted)' }}>
                Nenhuma criatura em ação prolongada no momento.
              </span>
            ) : (
              stage2.turnLocks.map((lk) => (
                <div
                  key={lk.id}
                  className="rounded-xl border p-3 flex flex-col gap-1.5"
                  style={{
                    background: 'var(--bg-elevated)',
                    borderColor:
                      lk.status === 'completed'
                        ? 'var(--status-ok)'
                        : 'var(--border-strong)',
                  }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <strong>
                      {lk.status === 'completed' ? '✓' : '🔒'} {lk.creatureName} — {lk.title}
                    </strong>
                    <span className="font-mono-tabular font-bold" style={{ color: 'var(--accent-amber)' }}>
                      {lk.completedTurns}/{lk.totalTurns}t
                    </span>
                  </div>
                  <div style={{ color: 'var(--fg-secondary)' }}>{lk.playerVisibleStatus}</div>

                  {lk.outcomeRevealed && lk.revealedOutcomeText && (
                    <div
                      className="p-2 rounded-lg border font-semibold"
                      style={{
                        background: 'var(--bg-surface)',
                        borderColor: 'var(--status-ok)',
                        color: 'var(--status-ok)',
                      }}
                    >
                      Descoberta: {lk.revealedOutcomeText}
                    </div>
                  )}

                  {isGm && !lk.outcomeRevealed && (
                    <div className="pt-1 border-t flex flex-col gap-1.5" style={{ borderColor: 'var(--border-subtle)' }}>
                      {lk.gmNotes && (
                        <div style={{ color: 'var(--fg-muted)' }}>Nota GM: {lk.gmNotes}</div>
                      )}
                      {lk.pendingOutcomeText && (
                        <div style={{ color: 'var(--accent-amber)' }}>
                          Retorno oculto: {lk.pendingOutcomeText}
                        </div>
                      )}
                      <div className="flex gap-1.5">
                        <button
                          type="button"
                          onClick={() => void handleLockAction(lk.id, 'reveal_now')}
                          className="flex-1 py-1 px-2 rounded border font-semibold flex items-center justify-center gap-1 cursor-pointer"
                          style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-strong)' }}
                        >
                          <Unlock size={12} aria-hidden="true" />
                          <span>Revelar Agora</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleLockAction(lk.id, 'cancel')}
                          className="py-1 px-2 rounded border font-semibold cursor-pointer"
                          style={{
                            background: 'var(--bg-surface)',
                            borderColor: 'var(--border-subtle)',
                            color: 'var(--status-err)',
                          }}
                        >
                          Cancelar
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              ))
            )}
          </div>

          {/* Environments & Weather */}
          <div className="flex flex-col gap-2 pt-2 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
            <div className="flex items-center justify-between gap-1.5 flex-wrap">
              <strong className="flex items-center gap-1.5">
                <CloudSnow size={14} style={{ color: 'var(--accent-amber)' }} aria-hidden="true" />
                <span>Clima &amp; Estados Ambientais</span>
              </strong>
              {isGm && (
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      startNewPresetDraft();
                      setPresetsModalOpen(true);
                    }}
                    className="px-2 py-1 rounded-lg border font-semibold flex items-center gap-1 cursor-pointer"
                    style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
                  >
                    <SlidersHorizontal size={12} aria-hidden="true" />
                    <span>Presets &amp; Categorias</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (!envPresetId && stage2.modifierPresets[0]) {
                        setEnvPresetId(stage2.modifierPresets[0].id);
                      }
                      setNewEnvOpen(true);
                    }}
                    className="px-2.5 py-1 rounded-lg border font-semibold cursor-pointer"
                    style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                  >
                    + Ativar Clima
                  </button>
                </div>
              )}
            </div>

            {stage2.environmentStates.filter((e) => e.isActive).length === 0 ? (
              <span style={{ color: 'var(--fg-muted)' }}>Clima normal / sem penalidades globais.</span>
            ) : (
              stage2.environmentStates
                .filter((e) => e.isActive)
                .map((env) => (
                  <div
                    key={env.id}
                    className="rounded-xl border p-3 flex flex-col gap-1.5"
                    style={{
                      background: 'var(--accent-amber-soft)',
                      borderColor: 'var(--accent-amber)',
                    }}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <strong>{env.name}</strong>
                          {env.customCategoryLabel && (
                            <span
                              className="px-1.5 py-0.5 rounded text-[10px] font-bold border"
                              style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
                            >
                              {env.customCategoryLabel}
                            </span>
                          )}
                        </div>
                        <div className="text-[11px]" style={{ color: 'var(--fg-secondary)' }}>
                          {env.description}
                        </div>
                      </div>
                      {isGm && (
                        <button
                          type="button"
                          onClick={() => void handleToggleEnvironment(env.id, false)}
                          className="px-2.5 py-1 rounded-lg border font-semibold cursor-pointer shrink-0"
                          style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-strong)' }}
                        >
                          Encerrar
                        </button>
                      )}
                    </div>

                    {env.bundledEffects && env.bundledEffects.length > 0 && (
                      <div className="flex flex-wrap gap-1 pt-1">
                        {env.bundledEffects.map((rule) => (
                          <span
                            key={rule.id}
                            className="px-2 py-0.5 rounded-full text-[10px] font-semibold border"
                            style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
                          >
                            {rule.triggerAfterSeconds <= 0
                              ? `⚡ Imediato: ${rule.name}`
                              : `⏱️ +${Math.round((rule.triggerAfterSeconds / 3600) * 10) / 10}h: ${rule.name}`}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                ))
            )}
          </div>

          {/* Active Effects & Lit Torches */}
          <div className="flex flex-col gap-2 pt-2 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
            <strong className="flex items-center gap-1.5">
              <Flame size={14} style={{ color: 'var(--accent-amber)' }} aria-hidden="true" />
              <span>Efeitos &amp; Luzes Ativos ({stage2.activeEffects.length})</span>
            </strong>

            <div className="flex flex-col gap-1.5 max-h-56 overflow-y-auto">
              {stage2.activeEffects.map((eff) => (
                <div
                  key={eff.id}
                  className="p-2.5 rounded-xl border flex items-center justify-between gap-2"
                  style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                >
                  <div className="min-w-0">
                    <div className="font-semibold truncate flex items-center gap-1.5">
                      <span className="truncate">
                        {eff.name} {eff.targetName ? `• ${eff.targetName}` : ''}
                      </span>
                      {eff.customCategoryLabel && (
                        <span
                          className="px-1.5 py-0.5 rounded text-[9px] font-bold shrink-0"
                          style={{ background: 'var(--bg-surface)', color: 'var(--accent-amber)' }}
                        >
                          {eff.customCategoryLabel}
                        </span>
                      )}
                    </div>
                    <div className="font-mono-tabular text-[11px]" style={{ color: 'var(--fg-muted)' }}>
                      {formatRemainingDuration(eff.remainingSeconds)}
                      {eff.statModifiers.length > 0 &&
                        ` • ${eff.statModifiers
                          .map((m) => `${m.fieldKey} ${m.op === 'set' ? '=' : m.value >= 0 ? '+' : ''}${m.value}`)
                          .join(', ')}`}
                    </div>
                  </div>
                  {isGm && (
                    <button
                      type="button"
                      aria-label={`Encerrar ${eff.name}`}
                      title="Encerrar efeito manualmente"
                      onClick={() => void handleRemoveEffectManually(eff.id)}
                      className="p-1 rounded cursor-pointer shrink-0"
                      style={{ color: 'var(--status-err)' }}
                    >
                      <XCircle size={15} aria-hidden="true" />
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Modal: GM Improvised Roll Prompt */}
      <LightDismissDialog
        open={rollPromptOpen}
        onClose={() => setRollPromptOpen(false)}
        size="md"
        title="Pedir Rolagem ao Vivo (Improviso)"
        subtitle="O jogador receberá o pedido com os modificadores de ficha + clima já calculados."
      >
        <form onSubmit={(e) => void handleSendRollPrompt(e)} className="flex flex-col gap-3 text-xs">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="flex flex-col gap-1">
              <span className="font-semibold">Jogador Alvo</span>
              <select
                value={rpTargetUserId}
                onChange={(e) => setRpTargetUserId(e.target.value)}
                className="px-3 py-2 rounded-xl border"
                style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
              >
                {workspace.campaign.members.map((m) => (
                  <option key={m.userId} value={m.userId}>
                    {m.displayName} (@{m.username})
                  </option>
                ))}
              </select>
            </label>

            <label className="flex flex-col gap-1">
              <span className="font-semibold">Personagem (p/ ler atributos e clima)</span>
              <select
                value={rpCreatureId}
                onChange={(e) => setRpCreatureId(e.target.value)}
                className="px-3 py-2 rounded-xl border"
                style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
              >
                <option value="">Sem ficha vinculada</option>
                {workspace.creatures.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="flex flex-col gap-1">
              <span className="font-semibold">Descrição do Pedido</span>
              <input
                required
                placeholder="Ex: Pescar no rio gelado ou Investigar fechadura"
                value={rpText}
                onChange={(e) => setRpText(e.target.value)}
                className="px-3 py-2 rounded-xl border"
                style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
              />
            </label>

            <label className="flex flex-col gap-1">
              <span className="font-semibold">Categoria da Ação</span>
              <select
                value={rpCategory}
                onChange={(e) => setRpCategory(e.target.value as ActionCategory)}
                className="px-3 py-2 rounded-xl border"
                style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
              >
                {Object.entries(CATEGORY_LABELS).map(([k, lbl]) => (
                  <option key={k} value={k}>
                    {lbl}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <label className="flex flex-col gap-1">
            <span className="font-semibold">Fórmula de Dados</span>
            <input
              required
              value={rpFormula}
              onChange={(e) => setRpFormula(e.target.value)}
              placeholder="Ex: 1d20 + mod(des)"
              className="px-3 py-2 rounded-xl border font-mono-tabular"
              style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
            />
          </label>

          <label className="flex flex-col gap-1">
            <span className="font-semibold">Mini-Tabela Aleatória Opcional (1 faixa por linha)</span>
            <textarea
              rows={3}
              placeholder={'1-9: Nada fisgado\n10-17: Truta prateada\n18-30: Enguia luminosa rara'}
              value={rpTableText}
              onChange={(e) => setRpTableText(e.target.value)}
              className="px-3 py-2 rounded-xl border font-mono-tabular"
              style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
            />
          </label>

          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={rpSaveRecurring}
              onChange={(e) => setRpSaveRecurring(e.target.checked)}
            />
            <span>Salvar também na lista de Ações Recorrentes da aventura</span>
          </label>

          <button
            type="submit"
            className="py-2.5 px-4 rounded-xl font-bold cursor-pointer"
            style={{ background: 'var(--accent-amber)', color: 'var(--accent-amber-fg)' }}
          >
            Enviar Pedido de Rolagem
          </button>
        </form>
      </LightDismissDialog>

      {/* Modal: New Interaction */}
      <LightDismissDialog
        open={newIntOpen}
        onClose={() => setNewIntOpen(false)}
        title="Nova Interação / Diálogo"
        subtitle="Abra um canal com o grupo, restrito a um jogador ou privado entre NPCs."
      >
        <form onSubmit={(e) => void handleCreateInteraction(e)} className="flex flex-col gap-3 text-xs">
          <label className="flex flex-col gap-1">
            <span className="font-semibold">Título da Cena / Conversa</span>
            <input
              required
              placeholder="Ex: Estalajadeiro de Porto Cinza"
              value={newIntTitle}
              onChange={(e) => setNewIntTitle(e.target.value)}
              className="px-3 py-2 rounded-xl border"
              style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
            />
          </label>

          {isGm && (
            <label className="flex flex-col gap-1">
              <span className="font-semibold">Visibilidade</span>
              <select
                value={newIntScope}
                onChange={(e) => setNewIntScope(e.target.value as VisibilityScope)}
                className="px-3 py-2 rounded-xl border"
                style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
              >
                <option value="public">Público para o Grupo</option>
                <option value="restricted">Restrito (1-on-1 com Jogador)</option>
                <option value="gm_only">Privado do Mestre (NPCs)</option>
              </select>
            </label>
          )}

          {isGm && newIntScope === 'restricted' && (
            <div className="flex flex-wrap gap-2">
              {workspace.campaign.members
                .filter((m) => m.role === 'player')
                .map((m) => {
                  const checked = newIntGrants.includes(m.userId);
                  return (
                    <label key={m.userId} className="px-2.5 py-1 rounded-lg border flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={(e) =>
                          setNewIntGrants((prev) =>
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

          <button
            type="submit"
            className="py-2.5 px-4 rounded-xl font-bold cursor-pointer"
            style={{ background: 'var(--accent-amber)', color: 'var(--accent-amber-fg)' }}
          >
            Criar Interação
          </button>
        </form>
      </LightDismissDialog>

      {/* Modal: Atomic Trade */}
      <LightDismissDialog
        open={tradeOpen}
        onClose={() => setTradeOpen(false)}
        title="Executar Troca / Comércio Atômico"
        subtitle="Atualiza inventários, moedas (PO), histórico e opcionalmente gera Lembrança."
      >
        <form onSubmit={(e) => void handleExecuteTrade(e)} className="flex flex-col gap-3 text-xs">
          <div className="grid grid-cols-2 gap-3">
            <label className="flex flex-col gap-1">
              <span className="font-semibold">De (Remetente)</span>
              <select
                value={tradeFromId}
                onChange={(e) => {
                  setTradeFromId(e.target.value);
                  setTradeItemId('');
                }}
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

            <label className="flex flex-col gap-1">
              <span className="font-semibold">Para (Destinatário)</span>
              <select
                value={tradeToId}
                onChange={(e) => setTradeToId(e.target.value)}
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
          </div>

          <label className="flex flex-col gap-1">
            <span className="font-semibold">Item a Entregar (opcional)</span>
            <select
              value={tradeItemId}
              onChange={(e) => setTradeItemId(e.target.value)}
              className="px-3 py-2 rounded-xl border"
              style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
            >
              <option value="">Nenhum item (apenas moedas)</option>
              {availableTradeItems.map((it) => (
                <option key={it.id} value={it.id}>
                  {it.name}
                </option>
              ))}
            </select>
          </label>

          <label className="flex flex-col gap-1">
            <span className="font-semibold">Moedas de Ouro (PO) Transferidas</span>
            <input
              type="number"
              min={0}
              value={tradeCoins}
              onChange={(e) => setTradeCoins(Number(e.target.value))}
              className="px-3 py-2 rounded-xl border font-mono-tabular"
              style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
            />
          </label>

          {tradeItemId && (
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={tradeSaveMemory}
                onChange={(e) => setTradeSaveMemory(e.target.checked)}
              />
              <span>Manter registro na aba Lembranças de quem entregou o item</span>
            </label>
          )}

          <input
            placeholder="Nota da transação (opcional)..."
            value={tradeNotes}
            onChange={(e) => setTradeNotes(e.target.value)}
            className="px-3 py-2 rounded-xl border"
            style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
          />

          {tradeErr && <div style={{ color: 'var(--status-err)' }}>{tradeErr}</div>}

          <button
            type="submit"
            className="py-2.5 px-4 rounded-xl font-bold cursor-pointer"
            style={{ background: 'var(--accent-amber)', color: 'var(--accent-amber-fg)' }}
          >
            Confirmar Troca
          </button>
        </form>
      </LightDismissDialog>

      {/* Modal: Save Interaction Excerpt to Memory */}
      <LightDismissDialog
        open={saveMemOpen}
        onClose={() => setSaveMemOpen(false)}
        title="Registrar Conversa nas Lembranças"
        subtitle="Salva uma pista ou promessa sujeita ao decaimento temporal na ficha dos personagens."
      >
        <form onSubmit={(e) => void handleSaveInteractionMemory(e)} className="flex flex-col gap-3 text-xs">
          <label className="flex flex-col gap-1">
            <span className="font-semibold">Título da Lembrança</span>
            <input
              required
              placeholder="Ex: Pista do Ferreiro sobre a Cripta"
              value={memExcerptTitle}
              onChange={(e) => setMemExcerptTitle(e.target.value)}
              className="px-3 py-2 rounded-xl border"
              style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="font-semibold">Conteúdo Íntegro</span>
            <textarea
              required
              rows={3}
              value={memExcerptBody}
              onChange={(e) => setMemExcerptBody(e.target.value)}
              className="px-3 py-2 rounded-xl border"
              style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
            />
          </label>
          <div className="flex flex-wrap gap-2">
            {workspace.creatures
              .filter((c) => c.kind === 'pc')
              .map((c) => {
                const checked = memTargetCids.includes(c.id);
                return (
                  <label key={c.id} className="px-2.5 py-1 rounded-lg border flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={(e) =>
                        setMemTargetCids((prev) =>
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
          <button
            type="submit"
            className="py-2.5 px-4 rounded-xl font-bold cursor-pointer"
            style={{ background: 'var(--accent-amber)', color: 'var(--accent-amber-fg)' }}
          >
            Salvar nas Lembranças
          </button>
        </form>
      </LightDismissDialog>

      {/* Modal: New Turn Lock */}
      <LightDismissDialog
        open={newLockOpen}
        onClose={() => setNewLockOpen(false)}
        title="Criar Bloqueio de Turno (Ação Prolongada)"
        subtitle="O jogador vê apenas que está ocupado; o retorno permanece sigiloso até a conclusão."
      >
        <form onSubmit={(e) => void handleCreateTurnLock(e)} className="flex flex-col gap-3 text-xs">
          <div className="grid grid-cols-2 gap-3">
            <label className="flex flex-col gap-1">
              <span className="font-semibold">Criatura</span>
              <select
                value={lkCreatureId}
                onChange={(e) => setLkCreatureId(e.target.value)}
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

            <label className="flex flex-col gap-1">
              <span className="font-semibold">Duração (Turnos)</span>
              <input
                type="number"
                min={1}
                max={50}
                value={lkTurns}
                onChange={(e) => setLkTurns(Number(e.target.value))}
                className="px-3 py-2 rounded-xl border font-mono-tabular"
                style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
              />
            </label>
          </div>

          <label className="flex flex-col gap-1">
            <span className="font-semibold">Tarefa</span>
            <input
              required
              placeholder="Ex: Vasculhar biblioteca secreta"
              value={lkTitle}
              onChange={(e) => setLkTitle(e.target.value)}
              className="px-3 py-2 rounded-xl border"
              style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
            />
          </label>

          <label className="flex flex-col gap-1">
            <span className="font-semibold">Status Público Visível ao Jogador</span>
            <input
              required
              value={lkPublicStatus}
              onChange={(e) => setLkPublicStatus(e.target.value)}
              className="px-3 py-2 rounded-xl border"
              style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
            />
          </label>

          <label className="flex flex-col gap-1">
            <span className="font-semibold">Retorno Preparado (oculto até concluir)</span>
            <textarea
              rows={2}
              placeholder="Ex: Você encontra um compartimento falso atrás da estante norte..."
              value={lkOutcome}
              onChange={(e) => setLkOutcome(e.target.value)}
              className="px-3 py-2 rounded-xl border"
              style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
            />
          </label>

          <label className="flex flex-col gap-1">
            <span className="font-semibold">Nota Privada do Mestre</span>
            <input
              value={lkGmNotes}
              onChange={(e) => setLkGmNotes(e.target.value)}
              className="px-3 py-2 rounded-xl border"
              style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
            />
          </label>

          <button
            type="submit"
            className="py-2.5 px-4 rounded-xl font-bold cursor-pointer"
            style={{ background: 'var(--accent-amber)', color: 'var(--accent-amber-fg)' }}
          >
            Ativar Bloqueio
          </button>
        </form>
      </LightDismissDialog>

      {/* Modal: Activate Weather / Environment */}
      <LightDismissDialog
        open={newEnvOpen}
        onClose={() => setNewEnvOpen(false)}
        title="Ativar Clima ou Estado Ambiental"
        subtitle="Propaga efeitos imediatos e agenda condições progressivas de exposição (ex: Desidratação, Insolação)."
      >
        <form onSubmit={(e) => void handleActivateEnvironment(e)} className="flex flex-col gap-3 text-xs">
          <label className="flex flex-col gap-1">
            <span className="font-semibold">Preset Ambiental</span>
            <select
              name="presetId"
              value={envPresetId}
              onChange={(e) => setEnvPresetId(e.target.value)}
              className="px-3 py-2 rounded-xl border"
              style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
            >
              {stage2.modifierPresets.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} ({p.customCategoryLabel ?? p.category})
                </option>
              ))}
            </select>
          </label>

          {(() => {
            const selectedPreset = stage2.modifierPresets.find((p) => p.id === envPresetId);
            if (!selectedPreset) return null;
            return (
              <div
                className="rounded-xl border p-3 flex flex-col gap-1.5"
                style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
              >
                <div style={{ color: 'var(--fg-secondary)' }}>
                  {selectedPreset.description || 'Sem descrição detalhada.'}
                </div>
                {selectedPreset.bundledEffects.length > 0 && (
                  <div className="flex flex-col gap-1 pt-1">
                    <strong className="text-[11px]">Cadeia de Efeitos (Imediatos &amp; Exposição):</strong>
                    {selectedPreset.bundledEffects.map((rule) => (
                      <div key={rule.id} className="text-[11px]" style={{ color: 'var(--fg-secondary)' }}>
                        •{' '}
                        <strong>
                          {rule.triggerAfterSeconds <= 0
                            ? 'Ao ativar'
                            : `Após ${Math.round((rule.triggerAfterSeconds / 3600) * 10) / 10}h`}
                          :
                        </strong>{' '}
                        {rule.name}
                        {rule.description ? ` — ${rule.description}` : ''}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })()}

          <div className="flex items-center gap-2">
            <input
              id="env-mandatory-check"
              name="isMandatory"
              type="checkbox"
              checked={envMandatory}
              onChange={(e) => setEnvMandatory(e.target.checked)}
            />
            <label htmlFor="env-mandatory-check" className="cursor-pointer">
              Ambiente obrigatório (aplica cópia editável automaticamente nos personagens expostos)
            </label>
          </div>

          <div className="flex items-center justify-between gap-2 pt-1">
            <button
              type="button"
              onClick={() => {
                setNewEnvOpen(false);
                const selectedPreset = stage2.modifierPresets.find((p) => p.id === envPresetId);
                if (selectedPreset) loadPresetIntoEditor(selectedPreset);
                else startNewPresetDraft();
                setPresetsModalOpen(true);
              }}
              className="py-2 px-3 rounded-xl border font-semibold cursor-pointer"
              style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
            >
              Criar / Editar Presets
            </button>
            <button
              type="submit"
              className="py-2.5 px-4 rounded-xl font-bold cursor-pointer"
              style={{ background: 'var(--accent-amber)', color: 'var(--accent-amber-fg)' }}
            >
              Ativar na Cena
            </button>
          </div>
        </form>
      </LightDismissDialog>

      {/* Modal: Custom Categories & Multi-Effect Climate/Condition Presets */}
      <LightDismissDialog
        open={presetsModalOpen}
        onClose={() => setPresetsModalOpen(false)}
        size="lg"
        title="Editor de Climas, Condições & Categorias"
        subtitle="Crie ou edite climas com múltiplos atributos imediatos e efeitos por tempo de exposição (ex: Calor -> Desidratação -> Insolação)."
      >
        <div className="flex flex-col gap-4 text-xs">
          {/* Existing Presets Strip */}
          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between">
              <strong className="font-semibold">Presets Disponíveis ({stage2.modifierPresets.length})</strong>
              <button
                type="button"
                onClick={startNewPresetDraft}
                className="px-2.5 py-1 rounded-lg border font-semibold cursor-pointer"
                style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
              >
                + Novo Preset em Branco
              </button>
            </div>
            <div className="flex flex-wrap gap-1.5 max-h-32 overflow-y-auto p-2 rounded-xl border" style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}>
              {stage2.modifierPresets.map((p) => {
                const isEditing = editingPresetId === p.id;
                return (
                  <div
                    key={p.id}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border"
                    style={{
                      background: isEditing ? 'var(--accent-amber-soft)' : 'var(--bg-surface)',
                      borderColor: isEditing ? 'var(--accent-amber)' : 'var(--border-subtle)',
                    }}
                  >
                    <button
                      type="button"
                      onClick={() => loadPresetIntoEditor(p)}
                      className="font-semibold flex items-center gap-1 cursor-pointer"
                    >
                      <Pencil size={11} aria-hidden="true" />
                      <span>{p.name}</span>
                      {p.bundledEffects.length > 0 && (
                        <span className="opacity-75">({p.bundledEffects.length} ef.)</span>
                      )}
                    </button>
                    {!p.isSystemPreset && (
                      <button
                        type="button"
                        aria-label={`Excluir preset ${p.name}`}
                        onClick={() => void handleDeletePreset(p.id)}
                        className="p-0.5 rounded cursor-pointer"
                        style={{ color: 'var(--status-err)' }}
                      >
                        <Trash2 size={11} aria-hidden="true" />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {/* Preset Form */}
          <form
            onSubmit={(e) => void handleSavePreset(e)}
            className="rounded-xl border p-3.5 flex flex-col gap-3"
            style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
          >
            <div className="font-bold text-sm" style={{ color: 'var(--accent-amber)' }}>
              {editingPresetId ? `Editando Preset: ${prName}` : 'Novo Preset Ambiental / Condição'}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <div className="flex flex-col gap-1">
                <label htmlFor="pr-name-input" className="font-semibold">
                  Nome do Clima / Preset *
                </label>
                <input
                  id="pr-name-input"
                  name="presetName"
                  required
                  placeholder="Ex: Clima Árido ou Tempestade de Areia"
                  value={prName}
                  onChange={(e) => setPrName(e.target.value)}
                  className="px-2.5 py-1.5 rounded-lg border"
                  style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
                />
              </div>

              <div className="flex flex-col gap-1">
                <label htmlFor="pr-cat-select" className="font-semibold">
                  Tipo Base
                </label>
                <select
                  id="pr-cat-select"
                  name="presetCategory"
                  value={prCategory}
                  onChange={(e) => setPrCategory(e.target.value as ModifierPresetRecord['category'])}
                  className="px-2.5 py-1.5 rounded-lg border"
                  style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
                >
                  <option value="weather">Clima (Weather)</option>
                  <option value="terrain">Terreno / Bioma</option>
                  <option value="debuff">Penalidade / Debuff</option>
                  <option value="buff">Bônus / Buff</option>
                  <option value="status">Condição / Status</option>
                </select>
              </div>

              <div className="flex flex-col gap-1">
                <label htmlFor="pr-custom-cat" className="font-semibold">
                  Categoria Customizada
                </label>
                <input
                  id="pr-custom-cat"
                  name="customCategoryLabel"
                  list="custom-env-categories-list"
                  placeholder="Ex: Clima Árido, Radiação..."
                  value={prCustomCatLabel}
                  onChange={(e) => setPrCustomCatLabel(e.target.value)}
                  className="px-2.5 py-1.5 rounded-lg border"
                  style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
                />
                <datalist id="custom-env-categories-list">
                  {(stage2.customCategories ?? [])
                    .filter((c) => c.domain === 'environment' || c.domain === 'preset')
                    .map((c) => (
                      <option key={c.id} value={c.name} />
                    ))}
                </datalist>
              </div>
            </div>

            <div className="flex flex-col gap-1">
              <label htmlFor="pr-desc-input" className="font-semibold">
                Descrição Geral
              </label>
              <input
                id="pr-desc-input"
                name="description"
                placeholder="Descreva os impactos narrativos e mecânicos deste clima..."
                value={prDescription}
                onChange={(e) => setPrDescription(e.target.value)}
                className="px-2.5 py-1.5 rounded-lg border"
                style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
              />
            </div>

            {/* Multi-Effect & Progressive Exposure Rules */}
            <fieldset
              className="rounded-xl border p-3 flex flex-col gap-2.5"
              style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
            >
              <legend className="px-1.5 font-bold">
                Efeitos Vinculados (Imediatos &amp; Por Tempo de Exposição)
              </legend>

              {prBundled.length === 0 ? (
                <div style={{ color: 'var(--fg-muted)' }}>
                  Nenhum sub-efeito configurado. Adicione efeitos imediatos (0h) ou progressivos (ex: Desidratação após 2h, Insolação após 4h).
                </div>
              ) : (
                prBundled.map((rule, rIdx) => (
                  <div
                    key={rule.id}
                    className="rounded-xl border p-2.5 flex flex-col gap-2"
                    style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                  >
                    <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-end">
                      <div className="sm:col-span-5 flex flex-col gap-1">
                        <label className="font-semibold text-[11px]">
                          Nome do Efeito #{rIdx + 1}
                        </label>
                        <input
                          required
                          placeholder="Ex: Insolação ou Desidratação"
                          value={rule.name}
                          onChange={(e) =>
                            setPrBundled((prev) =>
                              prev.map((item, i) =>
                                i === rIdx ? { ...item, name: e.target.value } : item
                              )
                            )
                          }
                          className="px-2 py-1.5 rounded-lg border"
                          style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
                        />
                      </div>

                      <div className="sm:col-span-3 flex flex-col gap-1">
                        <label className="font-semibold text-[11px]">
                          Quando Ativa (Horas)
                        </label>
                        <input
                          type="number"
                          min={0}
                          step={0.5}
                          value={+(rule.triggerAfterSeconds / 3600).toFixed(2)}
                          onChange={(e) => {
                            const hours = Math.max(0, Number(e.target.value) || 0);
                            setPrBundled((prev) =>
                              prev.map((item, i) =>
                                i === rIdx
                                  ? { ...item, triggerAfterSeconds: Math.round(hours * 3600) }
                                  : item
                              )
                            );
                          }}
                          className="px-2 py-1.5 rounded-lg border font-mono-tabular"
                          style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
                        />
                      </div>

                      <div className="sm:col-span-3 flex flex-col gap-1">
                        <label className="font-semibold text-[11px]">
                          Natureza
                        </label>
                        <select
                          value={rule.effectCategory}
                          onChange={(e) =>
                            setPrBundled((prev) =>
                              prev.map((item, i) =>
                                i === rIdx
                                  ? {
                                      ...item,
                                      effectCategory:
                                        e.target.value as BundledEffectRule['effectCategory'],
                                    }
                                  : item
                              )
                            )
                          }
                          className="px-2 py-1.5 rounded-lg border"
                          style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
                        >
                          <option value="weather">Clima</option>
                          <option value="condition">Condição</option>
                          <option value="debuff">Debuff</option>
                          <option value="buff">Buff</option>
                          <option value="terrain">Terreno</option>
                        </select>
                      </div>

                      <div className="sm:col-span-1 flex justify-end">
                        <button
                          type="button"
                          aria-label={`Remover efeito ${rule.name}`}
                          onClick={() =>
                            setPrBundled((prev) => prev.filter((_, i) => i !== rIdx))
                          }
                          className="p-1.5 rounded-lg border cursor-pointer"
                          style={{ borderColor: 'var(--border-subtle)', color: 'var(--status-err)' }}
                        >
                          <Trash2 size={13} aria-hidden="true" />
                        </button>
                      </div>
                    </div>

                    <input
                      placeholder="Descrição curta deste efeito (ex: Sede severa reduz vigor e percepção)"
                      value={rule.description}
                      onChange={(e) =>
                        setPrBundled((prev) =>
                          prev.map((item, i) =>
                            i === rIdx ? { ...item, description: e.target.value } : item
                          )
                        )
                      }
                      className="px-2 py-1 rounded-lg border text-[11px]"
                      style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
                    />

                    {/* Multiple Stat Modifiers per Effect */}
                    <div className="flex flex-col gap-1.5">
                      <div className="flex items-center justify-between">
                        <span className="font-semibold text-[11px]" style={{ color: 'var(--fg-secondary)' }}>
                          Atributos Modificados ({rule.statModifiers.length})
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            const defaultKey = workspace.sheetFields[0]?.fieldKey ?? 'con';
                            setPrBundled((prev) =>
                              prev.map((item, i) =>
                                i === rIdx
                                  ? {
                                      ...item,
                                      statModifiers: [
                                        ...item.statModifiers,
                                        { fieldKey: defaultKey, op: 'add', value: -2 },
                                      ],
                                    }
                                  : item
                              )
                            );
                          }}
                          className="px-2 py-0.5 rounded border text-[11px] font-semibold cursor-pointer"
                          style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
                        >
                          + Atributo
                        </button>
                      </div>

                      {rule.statModifiers.map((sm, smIdx) => (
                        <div key={smIdx} className="flex items-center gap-1.5">
                          <input
                            list="adventure-sheet-field-keys"
                            value={sm.fieldKey}
                            autoCorrect="off"
                            autoCapitalize="none"
                            spellCheck={false}
                            placeholder="Atributo (ex: con, for, mov)"
                            onChange={(e) =>
                              setPrBundled((prev) =>
                                prev.map((item, i) =>
                                  i === rIdx
                                    ? {
                                        ...item,
                                        statModifiers: item.statModifiers.map((m, j) =>
                                          j === smIdx ? { ...m, fieldKey: e.target.value } : m
                                        ),
                                      }
                                    : item
                                )
                              )
                            }
                            className="flex-1 px-2 py-1 rounded border font-mono-tabular"
                            style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
                          />
                          <select
                            aria-label="Operação do modificador"
                            value={sm.op}
                            onChange={(e) =>
                              setPrBundled((prev) =>
                                prev.map((item, i) =>
                                  i === rIdx
                                    ? {
                                        ...item,
                                        statModifiers: item.statModifiers.map((m, j) =>
                                          j === smIdx
                                            ? { ...m, op: e.target.value as 'add' | 'set' }
                                            : m
                                        ),
                                      }
                                    : item
                                )
                              )
                            }
                            className="px-2 py-1 rounded border"
                            style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
                          >
                            <option value="add">Somar (+/-)</option>
                            <option value="set">Fixar (=)</option>
                          </select>
                          <input
                            type="number"
                            step={0.5}
                            aria-label="Valor do modificador"
                            value={sm.value}
                            onChange={(e) =>
                              setPrBundled((prev) =>
                                prev.map((item, i) =>
                                  i === rIdx
                                    ? {
                                        ...item,
                                        statModifiers: item.statModifiers.map((m, j) =>
                                          j === smIdx
                                            ? { ...m, value: Number(e.target.value) || 0 }
                                            : m
                                        ),
                                      }
                                    : item
                                )
                              )
                            }
                            className="w-20 px-2 py-1 rounded border font-mono-tabular text-center"
                            style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
                          />
                          <button
                            type="button"
                            aria-label="Remover modificador de atributo"
                            onClick={() =>
                              setPrBundled((prev) =>
                                prev.map((item, i) =>
                                  i === rIdx
                                    ? {
                                        ...item,
                                        statModifiers: item.statModifiers.filter(
                                          (_, j) => j !== smIdx
                                        ),
                                      }
                                    : item
                                )
                              )
                            }
                            className="p-1 rounded cursor-pointer"
                            style={{ color: 'var(--status-err)' }}
                          >
                            <XCircle size={13} aria-hidden="true" />
                          </button>
                        </div>
                      ))}

                      {/* Action Modifiers Quick Inputs */}
                      <div className="grid grid-cols-3 sm:grid-cols-6 gap-1.5 pt-1">
                        {(Object.keys(CATEGORY_LABELS) as ActionCategory[]).map((catKey) => (
                          <label key={catKey} className="flex flex-col gap-0.5 text-[10px]">
                            <span className="truncate" style={{ color: 'var(--fg-muted)' }}>
                              {CATEGORY_LABELS[catKey]}
                            </span>
                            <input
                              type="number"
                              value={rule.actionModifiers[catKey] ?? 0}
                              onChange={(e) => {
                                const val = Number(e.target.value) || 0;
                                setPrBundled((prev) =>
                                  prev.map((item, i) => {
                                    if (i !== rIdx) return item;
                                    const nextActs = { ...item.actionModifiers };
                                    if (val === 0) delete nextActs[catKey];
                                    else nextActs[catKey] = val;
                                    return { ...item, actionModifiers: nextActs };
                                  })
                                );
                              }}
                              className="px-1.5 py-0.5 rounded border font-mono-tabular text-center"
                              style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
                            />
                          </label>
                        ))}
                      </div>
                    </div>
                  </div>
                ))
              )}

              <datalist id="adventure-sheet-field-keys">
                {workspace.sheetFields.map((f) => (
                  <option key={f.id} value={f.fieldKey}>
                    {f.label}
                  </option>
                ))}
              </datalist>

              <button
                type="button"
                onClick={() =>
                  setPrBundled((prev) => [
                    ...prev,
                    {
                      id: `rule_${Date.now()}_${prev.length}`,
                      name: prev.length === 0 ? 'Efeito Imediato' : 'Efeito de Exposição',
                      effectCategory: 'condition',
                      customCategoryLabel: prCustomCatLabel.trim() || null,
                      description: '',
                      triggerAfterSeconds: prev.length === 0 ? 0 : 7200,
                      statModifiers: [],
                      actionModifiers: {},
                    },
                  ])
                }
                className="py-1.5 px-3 rounded-lg border font-bold flex items-center justify-center gap-1 cursor-pointer"
                style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-strong)' }}
              >
                <Plus size={13} aria-hidden="true" />
                <span>Adicionar Sub-Efeito (Imediato ou Após X Horas)</span>
              </button>
            </fieldset>

            {!editingPresetId && (
              <div className="flex items-center gap-2">
                <input
                  id="pr-global-check"
                  type="checkbox"
                  checked={prGlobal}
                  onChange={(e) => setPrGlobal(e.target.checked)}
                />
                <label htmlFor="pr-global-check" className="cursor-pointer">
                  Disponibilizar este preset em todas as campanhas/aventuras
                </label>
              </div>
            )}

            <div className="flex justify-end gap-2">
              <button
                type="submit"
                disabled={prSaving}
                className="py-2 px-4 rounded-xl font-bold cursor-pointer"
                style={{ background: 'var(--accent-amber)', color: 'var(--accent-amber-fg)' }}
              >
                {prSaving
                  ? 'Salvando...'
                  : editingPresetId
                    ? 'Salvar Alterações no Preset'
                    : 'Criar Novo Preset'}
              </button>
            </div>
          </form>

          {/* Custom Categories Disclosure */}
          <details
            className="rounded-xl border p-3"
            style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
          >
            <summary className="font-bold cursor-pointer">
              Gerenciar Categorias Livres (Climas, Condições e Classes •{' '}
              {(stage2.customCategories ?? []).length})
            </summary>

            <div className="pt-3 flex flex-col gap-3">
              <div className="flex flex-wrap gap-1.5">
                {(stage2.customCategories ?? []).map((cat) => (
                  <span
                    key={cat.id}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border font-semibold"
                    style={{
                      background: 'var(--bg-surface)',
                      borderColor: cat.color || 'var(--border-subtle)',
                    }}
                  >
                    <span
                      className="w-2 h-2 rounded-full inline-block"
                      style={{ background: cat.color }}
                      aria-hidden="true"
                    />
                    <span>
                      {cat.name}{' '}
                      <span className="opacity-60 text-[10px]">
                        ({cat.domain === 'class' ? 'Classe' : cat.domain === 'environment' ? 'Ambiente' : 'Condição'})
                      </span>
                    </span>
                    <button
                      type="button"
                      aria-label={`Remover categoria ${cat.name}`}
                      onClick={() => void handleDeleteCategory(cat.id)}
                      className="cursor-pointer"
                      style={{ color: 'var(--status-err)' }}
                    >
                      <XCircle size={12} aria-hidden="true" />
                    </button>
                  </span>
                ))}
              </div>

              <form onSubmit={(e) => void handleCreateCategory(e)} className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-end">
                <div className="sm:col-span-3 flex flex-col gap-1">
                  <label htmlFor="cat-domain-sel" className="font-semibold">
                    Domínio
                  </label>
                  <select
                    id="cat-domain-sel"
                    value={catDomain}
                    onChange={(e) =>
                      setCatDomain(e.target.value as 'environment' | 'preset' | 'class')
                    }
                    className="px-2 py-1.5 rounded-lg border"
                    style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
                  >
                    <option value="environment">Clima / Ambiente</option>
                    <option value="preset">Condição / Efeito</option>
                    <option value="class">Classe / Arquétipo</option>
                  </select>
                </div>

                <div className="sm:col-span-4 flex flex-col gap-1">
                  <label htmlFor="cat-name-in" className="font-semibold">
                    Nome da Categoria *
                  </label>
                  <input
                    id="cat-name-in"
                    required
                    placeholder="Ex: Psíquico, Radiação, Artífice..."
                    value={catName}
                    onChange={(e) => setCatName(e.target.value)}
                    className="px-2 py-1.5 rounded-lg border"
                    style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
                  />
                </div>

                <div className="sm:col-span-2 flex flex-col gap-1">
                  <label htmlFor="cat-color-in" className="font-semibold">
                    Cor
                  </label>
                  <input
                    id="cat-color-in"
                    type="color"
                    value={catColor}
                    onChange={(e) => setCatColor(e.target.value)}
                    className="h-8 w-full rounded-lg border cursor-pointer"
                    style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
                  />
                </div>

                <div className="sm:col-span-3">
                  <button
                    type="submit"
                    className="w-full py-1.5 px-3 rounded-lg font-bold cursor-pointer"
                    style={{ background: 'var(--accent-amber)', color: 'var(--accent-amber-fg)' }}
                  >
                    + Criar Categoria
                  </button>
                </div>
              </form>
            </div>
          </details>
        </div>
      </LightDismissDialog>
    </aside>
  );
}
