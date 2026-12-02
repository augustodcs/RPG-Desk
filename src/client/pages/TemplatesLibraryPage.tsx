import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  BookOpen,
  Copy,
  Edit3,
  Layers,
  Plus,
  Search,
  Sparkles,
  Trash2,
} from 'lucide-react';
import type {
  RuleTemplateSummary,
  SheetFieldConfig,
  SheetFieldType,
  TemplateFieldDef,
} from '@shared/etapa1-types.ts';
import { AppShell } from '../components/AppShell.tsx';
import { apiFetch } from '../lib/api.ts';

type BuilderWidgetKind =
  | 'number'
  | 'resource_bar'
  | 'boolean'
  | 'formula'
  | 'text'
  | 'list'
  | 'slot_weapon'
  | 'slot_armor'
  | 'slot_shield'
  | 'slot_luggage';

interface DraftTemplateField {
  uid: string;
  section: string;
  fieldKey: string;
  label: string;
  widget: BuilderWidgetKind;
  formulaExpr: string;
  unit: string;
  defaultNum: number;
  defaultMax: number;
  defaultText: string;
  isHpStat: boolean;
  isMovementStat: boolean;
  isInitiativeStat: boolean;
  isDefenseStat: boolean;
}

const WIDGET_LABELS: Record<BuilderWidgetKind, string> = {
  number: 'Número (Atributo / Perícia)',
  resource_bar: 'Barra Atual/Máx (HP, Mana, Munição)',
  boolean: 'Caixa Sim/Não (Booleano)',
  formula: 'Fórmula Automática (@var / mod)',
  text: 'Texto Curto (Classe, Raça, Notas)',
  list: 'Lista de Tags (Talentos, Magias)',
  slot_weapon: 'Slot de Item: Arma',
  slot_armor: 'Slot de Item: Armadura',
  slot_shield: 'Slot de Item: Escudo',
  slot_luggage: 'Slot de Item: Bagagens',
};

function slugifyKey(input: string): string {
  const clean = input
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (!clean) return 'campo_custom';
  return /^[a-z_]/.test(clean) ? clean.slice(0, 36) : `c_${clean.slice(0, 34)}`;
}

function templateFieldToDraft(f: TemplateFieldDef): DraftTemplateField {
  let widget: BuilderWidgetKind = f.fieldType;
  if (f.fieldType === 'number' && f.config?.widget === 'boolean') {
    widget = 'boolean';
  } else if (f.config?.itemSlotCategory === 'weapon') {
    widget = 'slot_weapon';
  } else if (f.config?.itemSlotCategory === 'armor') {
    widget = 'slot_armor';
  } else if (f.config?.itemSlotCategory === 'shield') {
    widget = 'slot_shield';
  } else if (f.config?.itemSlotCategory === 'luggage') {
    widget = 'slot_luggage';
  }

  const defNum =
    'value' in f.defaultValue
      ? Number(f.defaultValue.value)
      : 'current' in f.defaultValue
        ? Number(f.defaultValue.current)
        : 10;
  const defMax = 'max' in f.defaultValue ? Number(f.defaultValue.max) : 10;
  const defTxt = 'text' in f.defaultValue ? f.defaultValue.text : '';

  return {
    uid: f.id || `df_${Math.random().toString(36).slice(2, 9)}`,
    section: f.section,
    fieldKey: f.fieldKey,
    label: f.label,
    widget,
    formulaExpr: f.formulaExpr ?? '10 + mod(des)',
    unit: f.config?.unit ?? '',
    defaultNum: defNum,
    defaultMax: defMax,
    defaultText: defTxt,
    isHpStat: Boolean(f.isHpStat),
    isMovementStat: Boolean(f.isMovementStat),
    isInitiativeStat: Boolean(f.isInitiativeStat),
    isDefenseStat: Boolean(f.isDefenseStat),
  };
}

function draftToApiField(d: DraftTemplateField) {
  let fieldType: SheetFieldType = 'number';
  const config: SheetFieldConfig = {};
  if (d.unit.trim()) config.unit = d.unit.trim();

  let defaultValue: Record<string, unknown> = { value: d.defaultNum };

  switch (d.widget) {
    case 'number':
      fieldType = 'number';
      defaultValue = { value: Number(d.defaultNum) || 0 };
      break;
    case 'boolean':
      fieldType = 'number';
      config.widget = 'boolean';
      defaultValue = { value: d.defaultNum ? 1 : 0 };
      break;
    case 'resource_bar':
      fieldType = 'resource_bar';
      defaultValue = {
        current: Number(d.defaultNum) || 10,
        max: Math.max(1, Number(d.defaultMax) || 10),
      };
      break;
    case 'formula':
      fieldType = 'formula';
      defaultValue = { cached_value: 0 };
      break;
    case 'text':
      fieldType = 'text';
      defaultValue = { text: d.defaultText };
      break;
    case 'list':
      fieldType = 'list';
      defaultValue = { items: [] };
      break;
    case 'slot_weapon':
      fieldType = 'text';
      config.itemSlotCategory = 'weapon';
      defaultValue = { text: d.defaultText };
      break;
    case 'slot_armor':
      fieldType = 'text';
      config.itemSlotCategory = 'armor';
      defaultValue = { text: d.defaultText };
      break;
    case 'slot_shield':
      fieldType = 'text';
      config.itemSlotCategory = 'shield';
      defaultValue = { text: d.defaultText };
      break;
    case 'slot_luggage':
      fieldType = 'list';
      config.itemSlotCategory = 'luggage';
      defaultValue = { items: [] };
      break;
  }

  return {
    section: d.section.trim() || 'Ficha do Jogador',
    fieldKey: d.fieldKey.trim().toLowerCase(),
    label: d.label.trim(),
    fieldType,
    formulaExpr: fieldType === 'formula' ? d.formulaExpr.trim() : null,
    defaultValue,
    config,
    isHpStat: d.isHpStat,
    isMovementStat: d.isMovementStat,
    isInitiativeStat: d.isInitiativeStat,
    isDefenseStat: d.isDefenseStat,
  };
}

function createStarterCustomDraft(): DraftTemplateField[] {
  return [
    {
      uid: 'st_classe',
      section: 'Ficha do Jogador',
      fieldKey: 'classe',
      label: 'Classe / Arquétipo',
      widget: 'text',
      formulaExpr: '',
      unit: '',
      defaultNum: 0,
      defaultMax: 0,
      defaultText: 'Aventureiro',
      isHpStat: false,
      isMovementStat: false,
      isInitiativeStat: false,
      isDefenseStat: false,
    },
    {
      uid: 'st_hp',
      section: 'Ficha do Jogador',
      fieldKey: 'hp',
      label: 'Pontos de Vida (HP)',
      widget: 'resource_bar',
      formulaExpr: '',
      unit: 'PV',
      defaultNum: 12,
      defaultMax: 12,
      defaultText: '',
      isHpStat: true,
      isMovementStat: false,
      isInitiativeStat: false,
      isDefenseStat: false,
    },
    {
      uid: 'st_for',
      section: 'Ficha do Jogador',
      fieldKey: 'for',
      label: 'Força',
      widget: 'number',
      formulaExpr: '',
      unit: '',
      defaultNum: 10,
      defaultMax: 20,
      defaultText: '',
      isHpStat: false,
      isMovementStat: false,
      isInitiativeStat: false,
      isDefenseStat: false,
    },
    {
      uid: 'st_des',
      section: 'Ficha do Jogador',
      fieldKey: 'des',
      label: 'Destreza',
      widget: 'number',
      formulaExpr: '',
      unit: '',
      defaultNum: 10,
      defaultMax: 20,
      defaultText: '',
      isHpStat: false,
      isMovementStat: false,
      isInitiativeStat: false,
      isDefenseStat: false,
    },
    {
      uid: 'st_def',
      section: 'Combate & Movimento',
      fieldKey: 'ca',
      label: 'Defesa / Armadura (CA)',
      widget: 'formula',
      formulaExpr: '10 + mod(des)',
      unit: '',
      defaultNum: 10,
      defaultMax: 20,
      defaultText: '',
      isHpStat: false,
      isMovementStat: false,
      isInitiativeStat: false,
      isDefenseStat: true,
    },
    {
      uid: 'st_inic',
      section: 'Combate & Movimento',
      fieldKey: 'iniciativa',
      label: 'Iniciativa',
      widget: 'formula',
      formulaExpr: 'mod(des)',
      unit: '',
      defaultNum: 0,
      defaultMax: 20,
      defaultText: '',
      isHpStat: false,
      isMovementStat: false,
      isInitiativeStat: true,
      isDefenseStat: false,
    },
    {
      uid: 'st_mov',
      section: 'Combate & Movimento',
      fieldKey: 'mov',
      label: 'Deslocamento',
      widget: 'number',
      formulaExpr: '',
      unit: 'm',
      defaultNum: 9,
      defaultMax: 30,
      defaultText: '',
      isHpStat: false,
      isMovementStat: true,
      isInitiativeStat: false,
      isDefenseStat: false,
    },
    {
      uid: 'st_arma',
      section: 'Itens & Equipamentos',
      fieldKey: 'arma_principal',
      label: 'Arma Equipada',
      widget: 'slot_weapon',
      formulaExpr: '',
      unit: '',
      defaultNum: 0,
      defaultMax: 0,
      defaultText: '',
      isHpStat: false,
      isMovementStat: false,
      isInitiativeStat: false,
      isDefenseStat: false,
    },
    {
      uid: 'st_armadura',
      section: 'Itens & Equipamentos',
      fieldKey: 'armadura_corporal',
      label: 'Armadura',
      widget: 'slot_armor',
      formulaExpr: '',
      unit: '',
      defaultNum: 0,
      defaultMax: 0,
      defaultText: '',
      isHpStat: false,
      isMovementStat: false,
      isInitiativeStat: false,
      isDefenseStat: false,
    },
    {
      uid: 'st_bagagem',
      section: 'Itens & Equipamentos',
      fieldKey: 'bagagens',
      label: 'Bagagens & Mochila',
      widget: 'slot_luggage',
      formulaExpr: '',
      unit: '',
      defaultNum: 0,
      defaultMax: 0,
      defaultText: '',
      isHpStat: false,
      isMovementStat: false,
      isInitiativeStat: false,
      isDefenseStat: false,
    },
  ];
}

export function TemplatesLibraryPage() {
  const [templates, setTemplates] = useState<RuleTemplateSummary[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [familyFilter, setFamilyFilter] = useState<string>('ALL');

  // Builder state
  const [builderMode, setBuilderMode] = useState<'closed' | 'create' | 'edit'>('closed');
  const [editingTemplateId, setEditingTemplateId] = useState<string | null>(null);
  const [sysName, setSysName] = useState('');
  const [sysFamily, setSysFamily] = useState('Personalizado');
  const [sysVersion, setSysVersion] = useState('v1.0');
  const [sysDesc, setSysDesc] = useState('');
  const [draftSections, setDraftSections] = useState<string[]>([
    'Ficha do Jogador',
    'Combate & Movimento',
    'Itens & Equipamentos',
  ]);
  const [newSectionInput, setNewSectionInput] = useState('');
  const [draftFields, setDraftFields] = useState<DraftTemplateField[]>([]);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadTemplates = useCallback(async (preferSelectId?: string) => {
    const list = await apiFetch<RuleTemplateSummary[]>('/api/templates');
    setTemplates(list);
    if (preferSelectId) {
      setSelectedId(preferSelectId);
    } else {
      setSelectedId((prev) =>
        prev && list.some((t) => t.id === prev) ? prev : (list[0]?.id ?? null)
      );
    }
  }, []);

  useEffect(() => {
    void loadTemplates();
  }, [loadTemplates]);

  const families = useMemo(() => {
    const set = new Set<string>();
    for (const t of templates) {
      set.add(t.systemFamily || 'Personalizado');
    }
    return ['ALL', ...Array.from(set)];
  }, [templates]);

  const filteredTemplates = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return templates.filter((t) => {
      if (familyFilter !== 'ALL' && (t.systemFamily || 'Personalizado') !== familyFilter) {
        return false;
      }
      if (!q) return true;
      return (
        t.name.toLowerCase().includes(q) ||
        (t.systemFamily || '').toLowerCase().includes(q) ||
        (t.versionLabel || '').toLowerCase().includes(q) ||
        t.description.toLowerCase().includes(q)
      );
    });
  }, [templates, familyFilter, searchQuery]);

  const selected =
    templates.find((t) => t.id === selectedId) ?? filteredTemplates[0] ?? templates[0] ?? null;

  const selectedGroupedSections = useMemo(() => {
    const map = new Map<string, TemplateFieldDef[]>();
    for (const f of selected?.fields ?? []) {
      const list = map.get(f.section) ?? [];
      list.push(f);
      map.set(f.section, list);
    }
    return [...map.entries()];
  }, [selected]);

  function openNewSystemBuilder() {
    setError(null);
    setFeedback(null);
    setBuilderMode('create');
    setEditingTemplateId(null);
    setSysName('');
    setSysFamily('Personalizado');
    setSysVersion('v1.0');
    setSysDesc('');
    const starter = createStarterCustomDraft();
    setDraftSections(['Ficha do Jogador', 'Combate & Movimento', 'Itens & Equipamentos']);
    setDraftFields(starter);
  }

  function openDuplicateOrEdit(tpl: RuleTemplateSummary, mode: 'duplicate' | 'edit') {
    setError(null);
    setFeedback(null);
    const mapped = (tpl.fields ?? []).map(templateFieldToDraft);
    const secs = Array.from(new Set(mapped.map((m) => m.section)));
    setDraftSections(secs.length > 0 ? secs : ['Ficha do Jogador']);
    setDraftFields(mapped);

    if (mode === 'edit' && !tpl.isSystemPreset) {
      setBuilderMode('edit');
      setEditingTemplateId(tpl.id);
      setSysName(tpl.name);
      setSysFamily(tpl.systemFamily || 'Personalizado');
      setSysVersion(tpl.versionLabel || 'v1.0');
      setSysDesc(tpl.description);
    } else {
      setBuilderMode('create');
      setEditingTemplateId(null);
      setSysName(`${tpl.name} (Customizado)`);
      setSysFamily(tpl.systemFamily || 'Personalizado');
      setSysVersion(`${tpl.versionLabel || 'v1.0'}-custom`);
      setSysDesc(tpl.description);
    }
  }

  function addSection(sectionTitle: string) {
    const clean = sectionTitle.trim();
    if (!clean) return;
    if (!draftSections.includes(clean)) {
      setDraftSections((prev) => [...prev, clean]);
    }
    setNewSectionInput('');
  }

  function renameSection(oldName: string, nextName: string) {
    setDraftSections((prev) => prev.map((s) => (s === oldName ? nextName : s)));
    setDraftFields((prev) =>
      prev.map((f) => (f.section === oldName ? { ...f, section: nextName } : f))
    );
  }

  function removeSection(secName: string) {
    setDraftSections((prev) => prev.filter((s) => s !== secName));
    setDraftFields((prev) => prev.filter((f) => f.section !== secName));
  }

  function addFieldToSection(
    section: string,
    preset?: Partial<DraftTemplateField>
  ) {
    const baseLabel = preset?.label ?? 'Novo Campo';
    const baseKey = preset?.fieldKey ?? slugifyKey(`${baseLabel}_${draftFields.length + 1}`);
    const existingKeys = new Set(draftFields.map((f) => f.fieldKey.toLowerCase()));
    let uniqueKey = baseKey;
    let suffix = 2;
    while (existingKeys.has(uniqueKey.toLowerCase())) {
      uniqueKey = `${baseKey}_${suffix}`;
      suffix++;
    }

    const item: DraftTemplateField = {
      uid: `df_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      section,
      fieldKey: uniqueKey,
      label: baseLabel,
      widget: preset?.widget ?? 'number',
      formulaExpr: preset?.formulaExpr ?? '10 + mod(for)',
      unit: preset?.unit ?? '',
      defaultNum: preset?.defaultNum ?? 10,
      defaultMax: preset?.defaultMax ?? 10,
      defaultText: preset?.defaultText ?? '',
      isHpStat: Boolean(preset?.isHpStat),
      isMovementStat: Boolean(preset?.isMovementStat),
      isInitiativeStat: Boolean(preset?.isInitiativeStat),
      isDefenseStat: Boolean(preset?.isDefenseStat),
    };
    setDraftFields((prev) => [...prev, item]);
  }

  function moveField(uid: string, direction: -1 | 1) {
    setDraftFields((prev) => {
      const idx = prev.findIndex((f) => f.uid === uid);
      if (idx < 0) return prev;
      const target = idx + direction;
      if (target < 0 || target >= prev.length) return prev;
      const copy = [...prev];
      const [item] = copy.splice(idx, 1);
      copy.splice(target, 0, item!);
      return copy;
    });
  }

  async function handleSaveBuilder(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setFeedback(null);
    if (draftFields.length === 0) {
      setError('Adicione pelo menos 1 campo em alguma seção antes de salvar.');
      return;
    }

    setSaving(true);
    try {
      const payload = {
        name: sysName.trim(),
        systemFamily: sysFamily.trim() || 'Personalizado',
        versionLabel: sysVersion.trim() || 'v1.0',
        description: sysDesc.trim(),
        fields: draftFields.map(draftToApiField),
      };

      if (builderMode === 'edit' && editingTemplateId) {
        await apiFetch(`/api/templates/${editingTemplateId}`, {
          method: 'PATCH',
          json: payload,
        });
        setBuilderMode('closed');
        setFeedback(`Sistema "${payload.name}" atualizado com sucesso!`);
        await loadTemplates(editingTemplateId);
      } else {
        const created = await apiFetch<{ id: string; name: string }>('/api/templates', {
          method: 'POST',
          json: payload,
        });
        setBuilderMode('closed');
        setFeedback(`Novo sistema "${created.name}" criado e pronto para uso nas aventuras!`);
        await loadTemplates(created.id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao salvar sistema personalizado.');
    } finally {
      setSaving(false);
    }
  }

  async function handleDeleteTemplate(tpl: RuleTemplateSummary) {
    setError(null);
    try {
      await apiFetch(`/api/templates/${tpl.id}`, { method: 'DELETE' });
      setFeedback(`Molde "${tpl.name}" removido.`);
      await loadTemplates();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao excluir molde.');
    }
  }

  return (
    <AppShell
      title="Moldes & Universos de Sistema"
      subtitle="Presets oficiais com edições (Old Dragon 1e/2e, D&D 3.5e/5e/2024, d100, Cyberpunk) e Construtor Visual de Sistemas"
      actions={
        <button
          type="button"
          onClick={openNewSystemBuilder}
          className="px-3.5 py-2 rounded-xl text-xs font-bold flex items-center gap-1.5 cursor-pointer"
          style={{ background: 'var(--accent-amber)', color: 'var(--accent-amber-fg)' }}
        >
          <Plus size={15} aria-hidden="true" />
          <span>Criar Novo Sistema / Universo</span>
        </button>
      }
    >
      {feedback && (
        <div
          role="status"
          className="px-4 py-2.5 rounded-xl border text-xs font-semibold"
          style={{
            background: 'var(--bg-surface)',
            borderColor: 'var(--status-ok)',
            color: 'var(--status-ok)',
          }}
        >
          {feedback}
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="px-4 py-2.5 rounded-xl border text-xs font-semibold"
          style={{
            background: 'rgba(239,68,68,0.1)',
            borderColor: 'var(--status-err)',
            color: 'var(--status-err)',
          }}
        >
          {error}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Left List + Search & System Family Filter */}
        <div className="lg:col-span-4 flex flex-col gap-3">
          <search
            className="rounded-2xl border p-3.5 flex flex-col gap-2.5 text-xs"
            style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
          >
            <label htmlFor="tpl-search-input" className="font-semibold">
              Buscar Sistema ou Edição
            </label>
            <div className="relative flex items-center">
              <Search
                size={14}
                className="absolute left-3 pointer-events-none"
                style={{ color: 'var(--fg-muted)' }}
                aria-hidden="true"
              />
              <input
                id="tpl-search-input"
                name="q"
                type="search"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                placeholder="Ex: Old Dragon 2e, D&D 5e, Cyberpunk..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full pl-8 pr-3 py-2 rounded-xl border"
                style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
              />
            </div>

            <div className="flex flex-wrap gap-1.5">
              {families.map((fam) => {
                const active = familyFilter === fam;
                return (
                  <button
                    key={fam}
                    type="button"
                    onClick={() => setFamilyFilter(fam)}
                    className="px-2.5 py-1 rounded-full border text-[11px] font-semibold cursor-pointer"
                    style={{
                      background: active ? 'var(--accent-amber)' : 'var(--bg-elevated)',
                      borderColor: active ? 'var(--accent-amber)' : 'var(--border-subtle)',
                      color: active ? 'var(--accent-amber-fg)' : 'var(--fg-secondary)',
                    }}
                  >
                    {fam === 'ALL' ? 'Todos' : fam}
                  </button>
                );
              })}
            </div>
          </search>

          <div className="flex flex-col gap-2.5 max-h-[68vh] overflow-y-auto pr-0.5">
            {filteredTemplates.map((tpl) => {
              const active = builderMode === 'closed' && tpl.id === selected?.id;
              return (
                <button
                  key={tpl.id}
                  type="button"
                  onClick={() => {
                    setBuilderMode('closed');
                    setSelectedId(tpl.id);
                  }}
                  className="p-3.5 rounded-2xl border text-left flex flex-col gap-1.5 cursor-pointer"
                  style={{
                    background: active ? 'var(--accent-amber-soft)' : 'var(--bg-surface)',
                    borderColor: active ? 'var(--accent-amber)' : 'var(--border-subtle)',
                  }}
                >
                  <div className="flex items-start justify-between gap-2">
                    <strong className="font-display text-sm">{tpl.name}</strong>
                    {tpl.isSystemPreset ? (
                      <span
                        className="px-2 py-0.5 rounded-full text-[10px] font-bold flex items-center gap-1 shrink-0"
                        style={{
                          background: 'var(--accent-amber)',
                          color: 'var(--accent-amber-fg)',
                        }}
                      >
                        <Sparkles size={10} aria-hidden="true" />
                        <span>Oficial</span>
                      </span>
                    ) : (
                      <span
                        className="px-2 py-0.5 rounded-full text-[10px] font-bold border shrink-0"
                        style={{
                          background: 'var(--bg-elevated)',
                          borderColor: 'var(--border-strong)',
                        }}
                      >
                        Customizado
                      </span>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                    <span
                      className="px-2 py-0.5 rounded font-semibold"
                      style={{ background: 'var(--bg-elevated)', color: 'var(--accent-amber)' }}
                    >
                      {tpl.systemFamily || 'Personalizado'}
                    </span>
                    <span
                      className="px-2 py-0.5 rounded font-mono-tabular font-semibold"
                      style={{ background: 'var(--bg-inset)', color: 'var(--fg-secondary)' }}
                    >
                      {tpl.versionLabel || 'v1.0'}
                    </span>
                    <span className="font-mono-tabular ml-auto" style={{ color: 'var(--fg-muted)' }}>
                      {tpl.fieldsCount} campos
                    </span>
                  </div>

                  {tpl.description && (
                    <p className="text-xs m-0 line-clamp-2" style={{ color: 'var(--fg-secondary)' }}>
                      {tpl.description}
                    </p>
                  )}
                </button>
              );
            })}
          </div>
        </div>

        {/* Right Area: Visual System Builder OR Selected Template Inspector */}
        <section
          className="lg:col-span-8 rounded-2xl border p-5 flex flex-col gap-4"
          style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
        >
          {builderMode !== 'closed' ? (
            <form onSubmit={(e) => void handleSaveBuilder(e)} className="flex flex-col gap-4 text-xs">
              <div
                className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b"
                style={{ borderColor: 'var(--border-subtle)' }}
              >
                <div className="flex items-center gap-2">
                  <Layers size={18} style={{ color: 'var(--accent-amber)' }} aria-hidden="true" />
                  <h2 className="font-display text-base sm:text-lg font-bold m-0">
                    {builderMode === 'edit'
                      ? `Editar Sistema: ${sysName}`
                      : 'Construtor Visual de Sistema / Universo'}
                  </h2>
                </div>
                <button
                  type="button"
                  onClick={() => setBuilderMode('closed')}
                  className="px-3 py-1.5 rounded-xl border font-semibold cursor-pointer"
                  style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                >
                  Cancelar
                </button>
              </div>

              {/* System Identity Fields */}
              <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
                <div className="sm:col-span-5 flex flex-col gap-1">
                  <label htmlFor="sys-name-in" className="font-semibold">
                    Nome do Sistema / Molde *
                  </label>
                  <input
                    id="sys-name-in"
                    name="systemName"
                    required
                    placeholder="Ex: Crônicas Steampunk ou D&D 5e Casa"
                    value={sysName}
                    onChange={(e) => setSysName(e.target.value)}
                    className="px-3 py-2 rounded-xl border"
                    style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
                  />
                </div>

                <div className="sm:col-span-4 flex flex-col gap-1">
                  <label htmlFor="sys-fam-in" className="font-semibold">
                    Família / Universo *
                  </label>
                  <input
                    id="sys-fam-in"
                    name="systemFamily"
                    list="system-family-suggestions"
                    required
                    value={sysFamily}
                    onChange={(e) => setSysFamily(e.target.value)}
                    className="px-3 py-2 rounded-xl border"
                    style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
                  />
                  <datalist id="system-family-suggestions">
                    <option value="Personalizado" />
                    <option value="Old Dragon" />
                    <option value="Dungeons & Dragons" />
                    <option value="Investigação d100" />
                    <option value="Cyberpunk" />
                    <option value="Fantasia Sombria" />
                    <option value="Ficção Científica" />
                  </datalist>
                </div>

                <div className="sm:col-span-3 flex flex-col gap-1">
                  <label htmlFor="sys-ver-in" className="font-semibold">
                    Versão / Edição *
                  </label>
                  <input
                    id="sys-ver-in"
                    name="versionLabel"
                    required
                    placeholder="Ex: v1.0, 5e, 2ª Ed."
                    value={sysVersion}
                    onChange={(e) => setSysVersion(e.target.value)}
                    className="px-3 py-2 rounded-xl border font-mono-tabular"
                    style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
                  />
                </div>
              </div>

              <div className="flex flex-col gap-1">
                <label htmlFor="sys-desc-in" className="font-semibold">
                  Descrição e Regras-Base
                </label>
                <input
                  id="sys-desc-in"
                  name="description"
                  placeholder="Explique como este sistema funciona (dados usados, atributos, equipamentos)..."
                  value={sysDesc}
                  onChange={(e) => setSysDesc(e.target.value)}
                  className="px-3 py-2 rounded-xl border"
                  style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
                />
              </div>

              {/* Add Section Bar */}
              <div
                className="rounded-xl border p-3 flex flex-col gap-2"
                style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <strong className="font-semibold">
                    Seções da Ficha ({draftSections.length}) — organize como desejar
                  </strong>
                  <div className="flex flex-wrap gap-1.5">
                    {['Ficha do Jogador', 'Itens & Equipamentos', 'Perícias & Talentos', 'Magias & Poderes'].map(
                      (quickSec) =>
                        !draftSections.includes(quickSec) && (
                          <button
                            key={quickSec}
                            type="button"
                            onClick={() => addSection(quickSec)}
                            className="px-2 py-1 rounded-lg border text-[11px] font-semibold cursor-pointer"
                            style={{
                              background: 'var(--bg-surface)',
                              borderColor: 'var(--border-subtle)',
                            }}
                          >
                            + {quickSec}
                          </button>
                        )
                    )}
                  </div>
                </div>

                <div className="flex gap-2">
                  <input
                    placeholder="Nome de nova seção (ex: Cibernética, Sanidade, Montaria)..."
                    value={newSectionInput}
                    onChange={(e) => setNewSectionInput(e.target.value)}
                    className="flex-1 px-3 py-1.5 rounded-xl border"
                    style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
                  />
                  <button
                    type="button"
                    onClick={() => addSection(newSectionInput)}
                    className="px-3 py-1.5 rounded-xl border font-bold cursor-pointer"
                    style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-strong)' }}
                  >
                    + Criar Seção
                  </button>
                </div>
              </div>

              {/* Sections & Fields Editor */}
              <div className="flex flex-col gap-4">
                {draftSections.map((secName) => {
                  const secFields = draftFields.filter((f) => f.section === secName);
                  return (
                    <fieldset
                      key={secName}
                      className="rounded-2xl border p-3.5 flex flex-col gap-3"
                      style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-strong)' }}
                    >
                      <legend className="px-2 font-display font-bold text-sm" style={{ color: 'var(--accent-amber)' }}>
                        Seção: {secName} ({secFields.length})
                      </legend>

                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5">
                          <label className="text-[11px] font-semibold" style={{ color: 'var(--fg-secondary)' }}>
                            Renomear seção:
                          </label>
                          <input
                            value={secName}
                            onChange={(e) => renameSection(secName, e.target.value)}
                            className="px-2.5 py-1 rounded-lg border font-semibold"
                            style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
                          />
                        </div>

                        {/* Quick Field Inserters for this Section */}
                        <div className="flex flex-wrap items-center gap-1">
                          <button
                            type="button"
                            onClick={() =>
                              addFieldToSection(secName, {
                                label: 'Atributo',
                                widget: 'number',
                                defaultNum: 10,
                              })
                            }
                            className="px-2 py-1 rounded-lg font-bold cursor-pointer"
                            style={{ background: 'var(--accent-amber)', color: 'var(--accent-amber-fg)' }}
                          >
                            + Campo
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              addFieldToSection(secName, {
                                label: 'Pontos de Vida',
                                fieldKey: 'hp',
                                widget: 'resource_bar',
                                defaultNum: 12,
                                defaultMax: 12,
                                isHpStat: true,
                              })
                            }
                            className="px-2 py-1 rounded-lg border font-semibold cursor-pointer"
                            style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
                          >
                            + HP
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              addFieldToSection(secName, {
                                label: 'Arma',
                                fieldKey: 'arma',
                                widget: 'slot_weapon',
                              })
                            }
                            className="px-2 py-1 rounded-lg border font-semibold cursor-pointer"
                            style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
                          >
                            + Arma
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              addFieldToSection(secName, {
                                label: 'Armadura',
                                fieldKey: 'armadura',
                                widget: 'slot_armor',
                              })
                            }
                            className="px-2 py-1 rounded-lg border font-semibold cursor-pointer"
                            style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
                          >
                            + Armadura
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              addFieldToSection(secName, {
                                label: 'Bagagens',
                                fieldKey: 'bagagens',
                                widget: 'slot_luggage',
                              })
                            }
                            className="px-2 py-1 rounded-lg border font-semibold cursor-pointer"
                            style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
                          >
                            + Bagagem
                          </button>
                          {draftSections.length > 1 && (
                            <button
                              type="button"
                              aria-label={`Remover seção ${secName}`}
                              onClick={() => removeSection(secName)}
                              className="p-1 rounded-lg border cursor-pointer"
                              style={{ borderColor: 'var(--border-subtle)', color: 'var(--status-err)' }}
                            >
                              <Trash2 size={13} aria-hidden="true" />
                            </button>
                          )}
                        </div>
                      </div>

                      {secFields.length === 0 ? (
                        <div className="p-3 rounded-xl border text-center" style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)', color: 'var(--fg-muted)' }}>
                          Nenhum campo nesta seção ainda. Use os botões acima para adicionar atributos, HP, armas, armaduras ou bagagens.
                        </div>
                      ) : (
                        <div className="flex flex-col gap-2.5">
                          {secFields.map((field) => (
                            <div
                              key={field.uid}
                              className="rounded-xl border p-3 flex flex-col gap-2"
                              style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
                            >
                              <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-end">
                                <div className="sm:col-span-4 flex flex-col gap-1">
                                  <label className="font-semibold text-[11px]">Rótulo do Campo *</label>
                                  <input
                                    required
                                    value={field.label}
                                    onChange={(e) => {
                                      const nextLbl = e.target.value;
                                      setDraftFields((prev) =>
                                        prev.map((item) =>
                                          item.uid === field.uid
                                            ? {
                                                ...item,
                                                label: nextLbl,
                                                fieldKey:
                                                  item.fieldKey.startsWith('novo_campo') ||
                                                  item.fieldKey.startsWith('atributo_')
                                                    ? slugifyKey(nextLbl)
                                                    : item.fieldKey,
                                              }
                                            : item
                                        )
                                      );
                                    }}
                                    className="px-2.5 py-1.5 rounded-lg border"
                                    style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
                                  />
                                </div>

                                <div className="sm:col-span-3 flex flex-col gap-1">
                                  <label className="font-semibold text-[11px]">Chave (@variável) *</label>
                                  <input
                                    required
                                    autoCorrect="off"
                                    autoCapitalize="none"
                                    spellCheck={false}
                                    value={field.fieldKey}
                                    onChange={(e) =>
                                      setDraftFields((prev) =>
                                        prev.map((item) =>
                                          item.uid === field.uid
                                            ? { ...item, fieldKey: slugifyKey(e.target.value) }
                                            : item
                                        )
                                      )
                                    }
                                    className="px-2.5 py-1.5 rounded-lg border font-mono-tabular"
                                    style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
                                  />
                                </div>

                                <div className="sm:col-span-4 flex flex-col gap-1">
                                  <label className="font-semibold text-[11px]">Formato / Componente</label>
                                  <select
                                    value={field.widget}
                                    onChange={(e) =>
                                      setDraftFields((prev) =>
                                        prev.map((item) =>
                                          item.uid === field.uid
                                            ? { ...item, widget: e.target.value as BuilderWidgetKind }
                                            : item
                                        )
                                      )
                                    }
                                    className="px-2 py-1.5 rounded-lg border"
                                    style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
                                  >
                                    {Object.entries(WIDGET_LABELS).map(([wk, wlbl]) => (
                                      <option key={wk} value={wk}>
                                        {wlbl}
                                      </option>
                                    ))}
                                  </select>
                                </div>

                                <div className="sm:col-span-1 flex items-center justify-end gap-1">
                                  <button
                                    type="button"
                                    aria-label="Mover campo para cima"
                                    onClick={() => moveField(field.uid, -1)}
                                    className="p-1 rounded border cursor-pointer"
                                    style={{ borderColor: 'var(--border-subtle)' }}
                                  >
                                    <ArrowUp size={12} aria-hidden="true" />
                                  </button>
                                  <button
                                    type="button"
                                    aria-label="Mover campo para baixo"
                                    onClick={() => moveField(field.uid, 1)}
                                    className="p-1 rounded border cursor-pointer"
                                    style={{ borderColor: 'var(--border-subtle)' }}
                                  >
                                    <ArrowDown size={12} aria-hidden="true" />
                                  </button>
                                  <button
                                    type="button"
                                    aria-label={`Remover campo ${field.label}`}
                                    onClick={() =>
                                      setDraftFields((prev) =>
                                        prev.filter((item) => item.uid !== field.uid)
                                      )
                                    }
                                    className="p-1 rounded border cursor-pointer"
                                    style={{ borderColor: 'var(--border-subtle)', color: 'var(--status-err)' }}
                                  >
                                    <Trash2 size={12} aria-hidden="true" />
                                  </button>
                                </div>
                              </div>

                              {/* Widget-specific configuration */}
                              {field.widget === 'formula' && (
                                <div className="flex flex-col gap-1">
                                  <label className="font-semibold text-[11px]">
                                    Expressão da Fórmula (use chaves de outros campos ou <code>mod(chave)</code>)
                                  </label>
                                  <input
                                    required
                                    autoCorrect="off"
                                    autoCapitalize="none"
                                    spellCheck={false}
                                    placeholder="Ex: 10 + mod(des) ou floor((for - 10) / 2)"
                                    value={field.formulaExpr}
                                    onChange={(e) =>
                                      setDraftFields((prev) =>
                                        prev.map((item) =>
                                          item.uid === field.uid
                                            ? { ...item, formulaExpr: e.target.value }
                                            : item
                                        )
                                      )
                                    }
                                    className="px-2.5 py-1.5 rounded-lg border font-mono-tabular"
                                    style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
                                  />
                                </div>
                              )}

                              {(field.widget === 'number' || field.widget === 'resource_bar') && (
                                <div className="flex flex-wrap items-center gap-3">
                                  <label className="flex items-center gap-1.5">
                                    <span style={{ color: 'var(--fg-secondary)' }}>Valor Inicial:</span>
                                    <input
                                      type="number"
                                      value={field.defaultNum}
                                      onChange={(e) =>
                                        setDraftFields((prev) =>
                                          prev.map((item) =>
                                            item.uid === field.uid
                                              ? { ...item, defaultNum: Number(e.target.value) || 0 }
                                              : item
                                          )
                                        )
                                      }
                                      className="w-20 px-2 py-1 rounded border font-mono-tabular text-center"
                                      style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
                                    />
                                  </label>

                                  {field.widget === 'resource_bar' && (
                                    <label className="flex items-center gap-1.5">
                                      <span style={{ color: 'var(--fg-secondary)' }}>Máximo Inicial:</span>
                                      <input
                                        type="number"
                                        min={1}
                                        value={field.defaultMax}
                                        onChange={(e) =>
                                          setDraftFields((prev) =>
                                            prev.map((item) =>
                                              item.uid === field.uid
                                                ? {
                                                    ...item,
                                                    defaultMax: Math.max(1, Number(e.target.value) || 1),
                                                  }
                                                : item
                                            )
                                          )
                                        }
                                        className="w-20 px-2 py-1 rounded border font-mono-tabular text-center"
                                        style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
                                      />
                                    </label>
                                  )}

                                  <label className="flex items-center gap-1.5">
                                    <span style={{ color: 'var(--fg-secondary)' }}>Unidade (opcional):</span>
                                    <input
                                      placeholder="ex: m, PV, kg"
                                      value={field.unit}
                                      onChange={(e) =>
                                        setDraftFields((prev) =>
                                          prev.map((item) =>
                                            item.uid === field.uid
                                              ? { ...item, unit: e.target.value }
                                              : item
                                          )
                                        )
                                      }
                                      className="w-20 px-2 py-1 rounded border"
                                      style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
                                    />
                                  </label>
                                </div>
                              )}

                              {/* Engine Role Bindings */}
                              <div className="flex flex-wrap items-center gap-3 pt-1 border-t text-[11px]" style={{ borderColor: 'var(--border-subtle)' }}>
                                <span className="font-semibold" style={{ color: 'var(--fg-muted)' }}>
                                  Conectar ao Motor:
                                </span>
                                <label className="inline-flex items-center gap-1 cursor-pointer">
                                  <input
                                    type="checkbox"
                                    checked={field.isHpStat}
                                    onChange={(e) =>
                                      setDraftFields((prev) =>
                                        prev.map((item) =>
                                          item.uid === field.uid
                                            ? { ...item, isHpStat: e.target.checked }
                                            : item.isHpStat && e.target.checked
                                              ? { ...item, isHpStat: false }
                                              : item
                                        )
                                      )
                                    }
                                  />
                                  <span>❤️ HP nos Tokens</span>
                                </label>

                                <label className="inline-flex items-center gap-1 cursor-pointer">
                                  <input
                                    type="checkbox"
                                    checked={field.isMovementStat}
                                    onChange={(e) =>
                                      setDraftFields((prev) =>
                                        prev.map((item) =>
                                          item.uid === field.uid
                                            ? { ...item, isMovementStat: e.target.checked }
                                            : item.isMovementStat && e.target.checked
                                              ? { ...item, isMovementStat: false }
                                              : item
                                        )
                                      )
                                    }
                                  />
                                  <span>🦶 Alcance no Mapa (m)</span>
                                </label>

                                <label className="inline-flex items-center gap-1 cursor-pointer">
                                  <input
                                    type="checkbox"
                                    checked={field.isInitiativeStat}
                                    onChange={(e) =>
                                      setDraftFields((prev) =>
                                        prev.map((item) =>
                                          item.uid === field.uid
                                            ? { ...item, isInitiativeStat: e.target.checked }
                                            : item.isInitiativeStat && e.target.checked
                                              ? { ...item, isInitiativeStat: false }
                                              : item
                                        )
                                      )
                                    }
                                  />
                                  <span>⚡ Bônus de Iniciativa</span>
                                </label>

                                <label className="inline-flex items-center gap-1 cursor-pointer">
                                  <input
                                    type="checkbox"
                                    checked={field.isDefenseStat}
                                    onChange={(e) =>
                                      setDraftFields((prev) =>
                                        prev.map((item) =>
                                          item.uid === field.uid
                                            ? { ...item, isDefenseStat: e.target.checked }
                                            : item.isDefenseStat && e.target.checked
                                              ? { ...item, isDefenseStat: false }
                                              : item
                                        )
                                      )
                                    }
                                  />
                                  <span>🛡️ Defesa / CA Principal</span>
                                </label>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </fieldset>
                  );
                })}
              </div>

              <div className="flex justify-end gap-2 pt-2 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
                <button
                  type="button"
                  onClick={() => setBuilderMode('closed')}
                  className="px-4 py-2.5 rounded-xl border font-semibold cursor-pointer"
                  style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-5 py-2.5 rounded-xl font-bold cursor-pointer"
                  style={{ background: 'var(--accent-amber)', color: 'var(--accent-amber-fg)' }}
                >
                  {saving
                    ? 'Salvando Sistema...'
                    : builderMode === 'edit'
                      ? 'Salvar Alterações do Sistema'
                      : 'Salvar Novo Sistema na Biblioteca'}
                </button>
              </div>
            </form>
          ) : selected ? (
            <>
              <div
                className="flex flex-wrap items-start justify-between gap-3 pb-3 border-b"
                style={{ borderColor: 'var(--border-subtle)' }}
              >
                <div className="flex flex-col gap-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <BookOpen size={18} style={{ color: 'var(--accent-amber)' }} aria-hidden="true" />
                    <h2 className="font-display text-base sm:text-lg font-bold m-0">
                      {selected.name}
                    </h2>
                    <span
                      className="px-2 py-0.5 rounded text-[11px] font-bold"
                      style={{ background: 'var(--bg-elevated)', color: 'var(--accent-amber)' }}
                    >
                      {selected.systemFamily} • {selected.versionLabel}
                    </span>
                  </div>
                  <p className="text-xs m-0" style={{ color: 'var(--fg-secondary)' }}>
                    {selected.description}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => openDuplicateOrEdit(selected, 'duplicate')}
                    className="px-3 py-1.5 rounded-xl border text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                    style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-strong)' }}
                  >
                    <Copy size={13} aria-hidden="true" />
                    <span>Duplicar / Criar Versão</span>
                  </button>

                  {!selected.isSystemPreset && (
                    <>
                      <button
                        type="button"
                        onClick={() => openDuplicateOrEdit(selected, 'edit')}
                        className="px-3 py-1.5 rounded-xl text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                        style={{ background: 'var(--accent-amber)', color: 'var(--accent-amber-fg)' }}
                      >
                        <Edit3 size={13} aria-hidden="true" />
                        <span>Editar Sistema</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDeleteTemplate(selected)}
                        className="px-2.5 py-1.5 rounded-xl border text-xs font-semibold flex items-center gap-1 cursor-pointer"
                        style={{ borderColor: 'var(--border-subtle)', color: 'var(--status-err)' }}
                      >
                        <Trash2 size={13} aria-hidden="true" />
                        <span>Excluir</span>
                      </button>
                    </>
                  )}
                </div>
              </div>

              <div className="flex flex-col gap-3 text-xs">
                {selectedGroupedSections.map(([secName, fields]) => (
                  <details
                    key={secName}
                    open
                    className="rounded-xl border p-3.5"
                    style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                  >
                    <summary className="font-display font-bold text-sm cursor-pointer">
                      {secName} ({fields.length} campos)
                    </summary>

                    <div className="cq-cards-grid pt-3">
                      {fields.map((f) => (
                        <div
                          key={f.id}
                          className="rounded-xl border p-3 flex flex-col gap-1.5"
                          style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <strong>{f.label}</strong>
                            <code
                              className="font-mono-tabular text-[11px] px-1.5 py-0.5 rounded"
                              style={{ background: 'var(--bg-inset)', color: 'var(--accent-amber)' }}
                            >
                              @{f.fieldKey}
                            </code>
                          </div>

                          <div className="flex flex-wrap gap-1 text-[10px]" style={{ color: 'var(--fg-muted)' }}>
                            <span className="px-1.5 py-0.5 rounded border" style={{ borderColor: 'var(--border-subtle)' }}>
                              {f.config?.widget === 'boolean'
                                ? 'Booleano (Sim/Não)'
                                : f.config?.itemSlotCategory
                                  ? `Slot: ${f.config.itemSlotCategory}`
                                  : f.fieldType}
                            </span>
                            {f.isHpStat && (
                              <span className="px-1.5 py-0.5 rounded font-bold" style={{ background: 'var(--accent-amber-soft)', color: 'var(--accent-amber)' }}>
                                ❤️ HP Token
                              </span>
                            )}
                            {f.isMovementStat && (
                              <span className="px-1.5 py-0.5 rounded font-bold" style={{ background: 'var(--accent-amber-soft)', color: 'var(--accent-amber)' }}>
                                🦶 Movimento
                              </span>
                            )}
                            {f.isInitiativeStat && (
                              <span className="px-1.5 py-0.5 rounded font-bold" style={{ background: 'var(--accent-amber-soft)', color: 'var(--accent-amber)' }}>
                                ⚡ Iniciativa
                              </span>
                            )}
                            {f.isDefenseStat && (
                              <span className="px-1.5 py-0.5 rounded font-bold" style={{ background: 'var(--accent-amber-soft)', color: 'var(--accent-amber)' }}>
                                🛡️ Defesa/CA
                              </span>
                            )}
                          </div>

                          {f.formulaExpr && (
                            <div
                              className="px-2 py-1 rounded font-mono-tabular text-[11px]"
                              style={{ background: 'var(--bg-inset)', color: 'var(--fg-secondary)' }}
                            >
                              = {f.formulaExpr}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  </details>
                ))}
              </div>
            </>
          ) : (
            <p className="text-xs" style={{ color: 'var(--fg-muted)' }}>
              Carregando moldes de sistema...
            </p>
          )}
        </section>
      </div>
    </AppShell>
  );
}
