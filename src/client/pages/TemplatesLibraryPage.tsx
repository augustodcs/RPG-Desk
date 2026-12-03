import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  BookOpen,
  Copy,
  Edit3,
  FolderKanban,
  Layers,
  Plus,
  Search,
  Shield,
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
import { LightDismissDialog } from '../components/LightDismissDialog.tsx';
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

type LibraryViewMode = 'catalog' | 'detail' | 'builder';

interface DraftTemplateField {
  uid: string;
  section: string;
  fieldKey: string;
  label: string;
  helperText: string;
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

const FAMILY_DESCRIPTIONS: Record<string, string> = {
  'Old Dragon':
    ' fantasia clássica OSR brasileira com progressão letal, exploração de masmorras e regras enxutas.',
  'Dungeons & Dragons':
    ' fantasia heroica d20 com atributos clássicos, perícias, talentos, classes e combate tático.',
  'Investigação d100':
    ' horror investigativo e mistério percentual (d100) com foco em sanidade, pistas e perícias.',
  Cyberpunk:
    ' ação futurista urbana com implantes cibernéticos, humanidade, blindagem e tiroteios táticos.',
  Personalizado:
    ' sistemas autorais, adaptações da mesa e universos customizados criados pelo grupo.',
};

const KNOWN_FIELD_DESCRIPTIONS: Record<string, string> = {
  raca: 'Define a ancestralidade biológica ou cultural do personagem e seus traços raciais.',
  especie: 'Define a espécie do personagem na edição revisada e suas características inatas.',
  origem: 'Histórico pregresso e talento inicial que moldam a formação do aventureiro.',
  antecedente: 'Histórico social e ocupação anterior do personagem antes da vida de aventuras.',
  ocupacao: 'Profissão ou formação principal do investigador, definindo suas perícias de carreira.',
  papel: 'Arquétipo urbano ou função tática do personagem na equipe (ex: Solo, Netrunner, Tech).',
  classe: 'Vocação principal do personagem, determinando dado de vida, combate e habilidades.',
  nivel: 'Grau de experiência acumulada do personagem, escalando poder e capacidades.',
  bonus_prof: 'Bônus somado automaticamente em ataques, perícias e testes nos quais é proficiente.',
  inspiracao: 'Recurso narrativo que concede vantagem ou repetição em momentos decisivos.',
  inspiracao_heroica: 'Recurso heroico recarregável para refazer rolagens importantes na sessão.',
  for: 'Mede potência muscular, ataques corpo a corpo e capacidade física de carga.',
  des: 'Mede agilidade, reflexos, pontaria à distância, equilíbrio e iniciativa.',
  con: 'Mede vigor físico, fôlego, resistência a venenos/fadiga e pontos de vida.',
  int: 'Mede raciocínio lógico, memória, conhecimento arcano/técnico e investigação.',
  sab: 'Mede percepção ao redor, intuição, força de vontade e sintonia espiritual.',
  car: 'Mede presença pessoal, liderança, lábia, persuasão e magnetismo social.',
  pv: 'Vitalidade física atual e máxima. Ao chegar a 0, o personagem cai incapacitado ou morrendo.',
  hp: 'Vitalidade física atual e máxima sincronizada com a barra de vida dos tokens no mapa.',
  pv_temp: 'Camada extra temporária de vitalidade absorvida antes dos Pontos de Vida reais.',
  san: 'Estabilidade mental atual e máxima diante de horrores, traumas e revelações.',
  sanidade: 'Estabilidade mental atual e máxima diante de horrores e tensão psicológica.',
  sorte: 'Pontos percentuais gastos para alterar testes estreitos ou testar destino favorável.',
  magia_pts: 'Reserva de energia mística usada para conjurar feitiços ou rituais.',
  humanidade: 'Equilíbrio psicológico frente à instalação de implantes cibernéticos pesados.',
  ca: 'Dificuldade que inimigos precisam igualar ou superar para acertar ataques contra a criatura.',
  blindagem_sp: 'Poder de parada balístico/físico que absorve dano recebido em combate.',
  armadura_bonus: 'Bônus numérico fornecido pela armadura vestida na Classe de Armadura.',
  escudo_bonus: 'Bônus defensivo adicional concedido enquanto empunha um escudo.',
  ba: 'Bônus base somado às jogadas de ataque físico do personagem.',
  ba_base: 'Base numérica da classe usada para calcular ataques corpo a corpo (BAC) e à distância (BAD).',
  bac: 'Bônus total aplicado em ataques corpo a corpo (soma Base de Ataque + mod. de Força).',
  bad: 'Bônus total aplicado em ataques à distância (soma Base de Ataque + mod. de Destreza).',
  bba: 'Bônus Base de Ataque do sistema d20 somado a investidas marciais e manobras.',
  jp: 'Valor-alvo ou bônus para resistir a armadilhas, venenos, magias e perigos súbitos.',
  jp_base: 'Valor base da classe para derivar as Jogadas de Proteção de Destreza, Constituição e Sabedoria.',
  jpd: 'Jogada de Proteção focada em esquiva, reflexos rápidos e explosões de área.',
  jpc: 'Jogada de Proteção focada em vigor físico, venenos, doenças e paralisia.',
  jps: 'Jogada de Proteção focada em mente, ilusões, medo e encantamentos.',
  fortitude: 'Teste de resistência física contra venenos, doenças, exaustão e efeitos corporais.',
  reflexos: 'Teste de resistência ágil para escapar de armadilhas, explosões e perigos súbitos.',
  vontade: 'Teste de resistência mental contra encantamentos, medo, compulsões e ilusões.',
  iniciativa: 'Modificador usado para ordenar quem age primeiro nos turnos de combate.',
  iniciativa_mod: 'Modificador somado ao dado de iniciativa no início de encontros táticos.',
  percepcao_passiva: 'Valor constante usado pelo Mestre para notar perigos ocultos sem rolar dados.',
  cd_magia: 'Dificuldade base contra a qual alvos resistem às magias conjuradas pelo personagem.',
  mov: 'Distância em metros que a criatura percorre por turno no grid tático do mapa.',
  carga_max: 'Capacidade máxima de carga antes que o personagem sofra penalidades de sobrepeso.',
  moedas: 'Reserva monetária carregada para comércio, subornos, estadias e suprimentos.',
  eurobucks: 'Créditos e dinheiro corrente disponíveis para compras, contratos e implantes.',
  habilidades: 'Lista livre de talentos de classe, poderes especiais, magias preparadas e proezas.',
  pericias_caracteristicas: 'Lista das perícias treinadas, características de classe e magias conhecidas.',
  maestrias_arma: 'Propriedades táticas especiais dominadas pelo personagem com suas armas favoritas.',
  cibernetica: 'Implantes, próteses neurais e melhorias tecnológicas instaladas no corpo.',
};

export function describeTemplateField(f: TemplateFieldDef): string {
  const customHelper = f.config?.helperText?.trim();
  const key = f.fieldKey.toLowerCase();
  const known = KNOWN_FIELD_DESCRIPTIONS[key];

  const engineNotes: string[] = [];
  if (f.isHpStat) {
    engineNotes.push('Sincroniza a barra de vida nos tokens do mapa.');
  }
  if (f.isDefenseStat) {
    engineNotes.push('Exibido como Defesa/CA principal nos resumos táticos.');
  }
  if (f.isMovementStat) {
    engineNotes.push('Define o alcance de caminhada no grid tático.');
  }
  if (f.isInitiativeStat) {
    engineNotes.push('Usado como bônus no Rastreador de Iniciativa.');
  }

  if (customHelper && known && !known.includes(customHelper)) {
    return [known, `Regra: ${customHelper}.`, ...engineNotes].join(' ');
  }
  if (customHelper) {
    return [customHelper, ...engineNotes].join(' ');
  }
  if (known) {
    return [known, ...engineNotes].join(' ');
  }

  if (f.config?.itemSlotCategory === 'weapon') {
    return 'Espaço rápido de equipamento dedicado à arma principal empunhada pelo personagem.';
  }
  if (f.config?.itemSlotCategory === 'armor') {
    return 'Espaço rápido de equipamento dedicado à armadura ou traje protetor vestido.';
  }
  if (f.config?.itemSlotCategory === 'shield') {
    return 'Espaço rápido dedicado ao escudo ou equipamento defensivo secundário.';
  }
  if (f.config?.itemSlotCategory === 'luggage') {
    return 'Lista rápida de bagagens, mochilas e suprimentos levados em viagem.';
  }
  if (f.fieldType === 'formula') {
    return [
      `Campo calculado automaticamente pela expressão "${f.formulaExpr ?? ''}" a partir de outros atributos da ficha.`,
      ...engineNotes,
    ].join(' ');
  }
  if (f.fieldType === 'resource_bar') {
    return [
      `Recurso consumível com valor atual e máximo (ex: pontos gastos e recuperados ao longo da aventura).`,
      ...engineNotes,
    ].join(' ');
  }
  if (f.fieldType === 'number' && f.config?.widget === 'boolean') {
    return 'Indicador binário (Sim/Não) que marca se esta condição ou recurso está ativo na ficha.';
  }
  if (f.fieldType === 'list') {
    return 'Coleção editável de entradas, características, talentos ou anotações desta seção.';
  }
  if (f.fieldType === 'text') {
    return 'Campo descritivo em texto livre para registrar informações narrativas ou de regras.';
  }
  return [
    `Valor numérico referenciável em rolagens e fórmulas usando @${f.fieldKey} ou mod(${f.fieldKey}).`,
    ...engineNotes,
  ].join(' ');
}

function formatDefaultValueLabel(f: TemplateFieldDef): string {
  const dv = f.defaultValue;
  const unitSuffix = f.config?.unit ? ` ${f.config.unit}` : '';
  if (f.fieldType === 'formula') {
    return `Fórmula: ${f.formulaExpr ?? '0'}`;
  }
  if (f.config?.widget === 'boolean') {
    const v = 'value' in dv ? Number(dv.value) : 0;
    return `Padrão: ${v ? 'Ativo (Sim)' : 'Inativo (Não)'}`;
  }
  if ('current' in dv && 'max' in dv) {
    return `Inicial: ${dv.current}/${dv.max}${unitSuffix}`;
  }
  if ('value' in dv) {
    const range =
      f.config?.min !== undefined && f.config?.max !== undefined
        ? ` (faixa ${f.config.min}–${f.config.max})`
        : '';
    return `Padrão: ${dv.value}${unitSuffix}${range}`;
  }
  if ('text' in dv) {
    return dv.text ? `Exemplo: "${dv.text}"` : 'Texto livre';
  }
  if ('items' in dv) {
    return dv.items.length > 0 ? `Iniciais: ${dv.items.join(', ')}` : 'Lista inicialmente vazia';
  }
  return 'Automático';
}

function formatFieldTypeBadge(f: TemplateFieldDef): string {
  if (f.config?.widget === 'boolean') return 'Sim / Não';
  if (f.config?.itemSlotCategory === 'weapon') return 'Slot: Arma';
  if (f.config?.itemSlotCategory === 'armor') return 'Slot: Armadura';
  if (f.config?.itemSlotCategory === 'shield') return 'Slot: Escudo';
  if (f.config?.itemSlotCategory === 'luggage') return 'Slot: Bagagem';
  switch (f.fieldType) {
    case 'number':
      return 'Número';
    case 'resource_bar':
      return 'Barra Atual/Máx';
    case 'formula':
      return 'Fórmula';
    case 'text':
      return 'Texto';
    case 'list':
      return 'Lista';
  }
}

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
    helperText: f.config?.helperText ?? '',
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
  if (d.helperText.trim()) config.helperText = d.helperText.trim();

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
      helperText: 'Vocação ou papel principal do personagem no grupo.',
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
      helperText: 'Vitalidade física atual e máxima conectada aos tokens.',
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
      helperText: 'Potência física para combate corpo a corpo e carga.',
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
      helperText: 'Agilidade, reflexos, pontaria e iniciativa.',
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
      helperText: 'Dificuldade para atingir o personagem em combate.',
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
      helperText: 'Modificador somado na ordem de turnos do combate.',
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
      helperText: 'Metros que o personagem pode andar por turno no mapa.',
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
      helperText: 'Slot rápido da arma principal empunhada.',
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
      helperText: 'Slot rápido da armadura ou proteção vestida.',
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
      helperText: 'Itens e suprimentos carregados na mochila.',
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
  const [viewMode, setViewMode] = useState<LibraryViewMode>('catalog');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [familyFilter, setFamilyFilter] = useState<string>('ALL');
  const [sectionFilter, setSectionFilter] = useState<string>('ALL');

  // Builder state
  const [builderAction, setBuilderAction] = useState<'create' | 'edit'>('create');
  const [returnToDetailAfterCancel, setReturnToDetailAfterCancel] = useState(false);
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
  const [confirmDeleteTpl, setConfirmDeleteTpl] = useState<RuleTemplateSummary | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const detailHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const builderHeadingRef = useRef<HTMLHeadingElement | null>(null);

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

  useEffect(() => {
    if (viewMode === 'detail') {
      detailHeadingRef.current?.focus();
    } else if (viewMode === 'builder') {
      builderHeadingRef.current?.focus();
    }
  }, [viewMode, selectedId]);

  const familyStats = useMemo(() => {
    const counts = new Map<string, number>();
    for (const t of templates) {
      const fam = t.systemFamily || 'Personalizado';
      counts.set(fam, (counts.get(fam) ?? 0) + 1);
    }
    return [...counts.entries()];
  }, [templates]);

  const filteredTemplates = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return templates.filter((t) => {
      const fam = t.systemFamily || 'Personalizado';
      if (familyFilter !== 'ALL' && fam !== familyFilter) {
        return false;
      }
      if (!q) return true;
      const matchesField = (t.fields ?? []).some(
        (f) =>
          f.label.toLowerCase().includes(q) ||
          f.fieldKey.toLowerCase().includes(q) ||
          f.section.toLowerCase().includes(q)
      );
      return (
        t.name.toLowerCase().includes(q) ||
        fam.toLowerCase().includes(q) ||
        (t.versionLabel || '').toLowerCase().includes(q) ||
        t.description.toLowerCase().includes(q) ||
        matchesField
      );
    });
  }, [templates, familyFilter, searchQuery]);

  const groupedByCategory = useMemo(() => {
    const map = new Map<string, RuleTemplateSummary[]>();
    for (const tpl of filteredTemplates) {
      const fam = tpl.systemFamily || 'Personalizado';
      const list = map.get(fam) ?? [];
      list.push(tpl);
      map.set(fam, list);
    }
    return [...map.entries()];
  }, [filteredTemplates]);

  const selected = useMemo(
    () => templates.find((t) => t.id === selectedId) ?? templates[0] ?? null,
    [templates, selectedId]
  );

  const selectedGroupedSections = useMemo(() => {
    const map = new Map<string, TemplateFieldDef[]>();
    for (const f of selected?.fields ?? []) {
      const list = map.get(f.section) ?? [];
      list.push(f);
      map.set(f.section, list);
    }
    return [...map.entries()];
  }, [selected]);

  function openSystemDetail(templateId: string) {
    setError(null);
    setFeedback(null);
    setSelectedId(templateId);
    setSectionFilter('ALL');
    setViewMode('detail');
  }

  function openNewSystemBuilder(defaultFamily = 'Personalizado') {
    setError(null);
    setFeedback(null);
    setReturnToDetailAfterCancel(viewMode === 'detail');
    setBuilderAction('create');
    setEditingTemplateId(null);
    setSysName('');
    setSysFamily(defaultFamily);
    setSysVersion('v1.0');
    setSysDesc('');
    const starter = createStarterCustomDraft();
    setDraftSections(['Ficha do Jogador', 'Combate & Movimento', 'Itens & Equipamentos']);
    setDraftFields(starter);
    setViewMode('builder');
  }

  function openDuplicateOrEdit(tpl: RuleTemplateSummary, mode: 'duplicate' | 'edit') {
    setError(null);
    setFeedback(null);
    setReturnToDetailAfterCancel(viewMode === 'detail');
    setSelectedId(tpl.id);
    const mapped = (tpl.fields ?? []).map(templateFieldToDraft);
    const secs = Array.from(new Set(mapped.map((m) => m.section)));
    setDraftSections(secs.length > 0 ? secs : ['Ficha do Jogador']);
    setDraftFields(mapped);

    if (mode === 'edit' && !tpl.isSystemPreset) {
      setBuilderAction('edit');
      setEditingTemplateId(tpl.id);
      setSysName(tpl.name);
      setSysFamily(tpl.systemFamily || 'Personalizado');
      setSysVersion(tpl.versionLabel || 'v1.0');
      setSysDesc(tpl.description);
    } else {
      setBuilderAction('create');
      setEditingTemplateId(null);
      setSysName(`${tpl.name} (Customizado)`);
      setSysFamily(tpl.systemFamily || 'Personalizado');
      setSysVersion(`${tpl.versionLabel || 'v1.0'}-custom`);
      setSysDesc(tpl.description);
    }
    setViewMode('builder');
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

  function addFieldToSection(section: string, preset?: Partial<DraftTemplateField>) {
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
      helperText: preset?.helperText ?? '',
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

      if (builderAction === 'edit' && editingTemplateId) {
        await apiFetch(`/api/templates/${editingTemplateId}`, {
          method: 'PATCH',
          json: payload,
        });
        await loadTemplates(editingTemplateId);
        setSectionFilter('ALL');
        setViewMode('detail');
        setFeedback(`Sistema "${payload.name}" atualizado com sucesso!`);
      } else {
        const created = await apiFetch<{ id: string; name: string }>('/api/templates', {
          method: 'POST',
          json: payload,
        });
        await loadTemplates(created.id);
        setSectionFilter('ALL');
        setViewMode('detail');
        setFeedback(`Novo sistema "${created.name}" criado e pronto para uso nas aventuras!`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao salvar sistema personalizado.');
    } finally {
      setSaving(false);
    }
  }

  async function handleConfirmDeleteTemplate() {
    if (!confirmDeleteTpl) return;
    setError(null);
    try {
      const removedName = confirmDeleteTpl.name;
      await apiFetch(`/api/templates/${confirmDeleteTpl.id}`, { method: 'DELETE' });
      setConfirmDeleteTpl(null);
      setViewMode('catalog');
      setFeedback(`Molde "${removedName}" excluído da biblioteca.`);
      await loadTemplates();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao excluir molde.');
    }
  }

  return (
    <AppShell
      title="Moldes & Regras de Sistema"
      subtitle="Navegue pelos sistemas agrupados por categoria e abra cada molde para inspecionar todos os campos e descrições"
      actions={
        <div className="flex flex-wrap items-center gap-2">
          {viewMode !== 'catalog' && (
            <button
              type="button"
              onClick={() => setViewMode('catalog')}
              className="px-3 py-2 rounded-xl border text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
              style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
            >
              <ArrowLeft size={14} aria-hidden="true" />
              <span>Categorias de Sistemas</span>
            </button>
          )}
          <button
            type="button"
            onClick={() =>
              openNewSystemBuilder(familyFilter !== 'ALL' ? familyFilter : 'Personalizado')
            }
            className="px-3.5 py-2 rounded-xl text-xs font-bold flex items-center gap-1.5 cursor-pointer"
            style={{ background: 'var(--accent-amber)', color: 'var(--accent-amber-fg)' }}
          >
            <Plus size={15} aria-hidden="true" />
            <span>Criar Novo Sistema / Universo</span>
          </button>
        </div>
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

      {/* ====================================================================
          VIEW 1: CATEGORIZED CATALOG GALLERY
         ==================================================================== */}
      {viewMode === 'catalog' && (
        <div className="flex flex-col gap-5">
          {/* Search + Category Filter Bar */}
          <search
            className="rounded-2xl border p-4 flex flex-col gap-3 text-xs"
            style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
          >
            <div className="flex flex-col md:flex-row md:items-end justify-between gap-3">
              <div className="flex-1 flex flex-col gap-1">
                <label htmlFor="tpl-search-input" className="font-semibold">
                  Buscar Sistema, Categoria, Edição ou Campo
                </label>
                <div className="relative flex items-center">
                  <Search
                    size={15}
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
                    placeholder="Ex: Old Dragon 2e, D&D 5e, Sanidade, Cyberpunk, @ca..."
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    className="w-full pl-9 pr-3 py-2.5 rounded-xl border"
                    style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
                  />
                </div>
              </div>

              <div className="flex items-center gap-2 font-mono-tabular text-[11px]" style={{ color: 'var(--fg-muted)' }}>
                <span>{familyStats.length} categorias</span>
                <span>•</span>
                <span>{templates.length} sistemas cadastrados</span>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => setFamilyFilter('ALL')}
                className="px-3 py-1.5 rounded-full border text-xs font-semibold cursor-pointer"
                style={{
                  background: familyFilter === 'ALL' ? 'var(--accent-amber)' : 'var(--bg-elevated)',
                  borderColor: familyFilter === 'ALL' ? 'var(--accent-amber)' : 'var(--border-subtle)',
                  color: familyFilter === 'ALL' ? 'var(--accent-amber-fg)' : 'var(--fg-secondary)',
                }}
              >
                Todas as Categorias ({templates.length})
              </button>

              {familyStats.map(([fam, count]) => {
                const active = familyFilter === fam;
                return (
                  <button
                    key={fam}
                    type="button"
                    onClick={() => setFamilyFilter(fam)}
                    className="px-3 py-1.5 rounded-full border text-xs font-semibold cursor-pointer"
                    style={{
                      background: active ? 'var(--accent-amber)' : 'var(--bg-elevated)',
                      borderColor: active ? 'var(--accent-amber)' : 'var(--border-subtle)',
                      color: active ? 'var(--accent-amber-fg)' : 'var(--fg-secondary)',
                    }}
                  >
                    {fam} ({count})
                  </button>
                );
              })}
            </div>
          </search>

          {/* Grouped Category Blocks */}
          {groupedByCategory.length === 0 ? (
            <div
              className="rounded-2xl border p-10 text-center flex flex-col items-center gap-3 text-xs"
              style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
            >
              <p className="m-0" style={{ color: 'var(--fg-secondary)' }}>
                Nenhum sistema encontrado para o filtro informado.
              </p>
              <button
                type="button"
                onClick={() => {
                  setSearchQuery('');
                  setFamilyFilter('ALL');
                }}
                className="px-3.5 py-2 rounded-xl border font-semibold cursor-pointer"
                style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-strong)' }}
              >
                Limpar Filtros
              </button>
            </div>
          ) : (
            <div className="flex flex-col gap-6">
              {groupedByCategory.map(([categoryName, categoryTemplates]) => {
                const catDesc =
                  FAMILY_DESCRIPTIONS[categoryName] ??
                  'Categoria personalizada de sistemas e regras cadastrada na biblioteca.';

                return (
                  <section
                    key={categoryName}
                    className="rounded-2xl border p-4 sm:p-5 flex flex-col gap-4"
                    style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
                  >
                    <div
                      className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b"
                      style={{ borderColor: 'var(--border-subtle)' }}
                    >
                      <div className="flex flex-col gap-0.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <FolderKanban
                            size={18}
                            style={{ color: 'var(--accent-amber)' }}
                            aria-hidden="true"
                          />
                          <h2 className="font-display text-base sm:text-lg font-bold m-0">
                            {categoryName}
                          </h2>
                          <span
                            className="px-2.5 py-0.5 rounded-full text-[11px] font-bold font-mono-tabular"
                            style={{
                              background: 'var(--accent-amber-soft)',
                              color: 'var(--accent-amber)',
                            }}
                          >
                            {categoryTemplates.length}{' '}
                            {categoryTemplates.length === 1 ? 'sistema' : 'sistemas'}
                          </span>
                        </div>
                        <p className="text-xs m-0" style={{ color: 'var(--fg-muted)' }}>
                          Universo / Família:{catDesc}
                        </p>
                      </div>

                      <button
                        type="button"
                        onClick={() => openNewSystemBuilder(categoryName)}
                        className="px-3 py-1.5 rounded-xl border text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                        style={{
                          background: 'var(--bg-elevated)',
                          borderColor: 'var(--border-subtle)',
                        }}
                      >
                        <Plus size={13} aria-hidden="true" />
                        <span>Novo em {categoryName}</span>
                      </button>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
                      {categoryTemplates.map((tpl) => {
                        const secsCount = new Set((tpl.fields ?? []).map((f) => f.section)).size;
                        const hpField = (tpl.fields ?? []).find((f) => f.isHpStat);
                        const defField = (tpl.fields ?? []).find((f) => f.isDefenseStat);
                        const movField = (tpl.fields ?? []).find((f) => f.isMovementStat);

                        return (
                          <article
                            key={tpl.id}
                            className="rounded-2xl border p-4 flex flex-col gap-3 transition-colors"
                            style={{
                              background: 'var(--bg-elevated)',
                              borderColor: 'var(--border-strong)',
                            }}
                          >
                            <div className="flex items-start justify-between gap-2">
                              <h3 className="font-display text-sm sm:text-base font-bold m-0 leading-snug">
                                {tpl.name}
                              </h3>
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
                                    background: 'var(--bg-surface)',
                                    borderColor: 'var(--border-strong)',
                                  }}
                                >
                                  Personalizado
                                </span>
                              )}
                            </div>

                            <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-mono-tabular">
                              <span
                                className="px-2 py-0.5 rounded font-semibold"
                                style={{
                                  background: 'var(--bg-inset)',
                                  color: 'var(--accent-amber)',
                                }}
                              >
                                {tpl.versionLabel || 'v1.0'}
                              </span>
                              <span
                                className="px-2 py-0.5 rounded border"
                                style={{
                                  background: 'var(--bg-surface)',
                                  borderColor: 'var(--border-subtle)',
                                  color: 'var(--fg-secondary)',
                                }}
                              >
                                {secsCount} {secsCount === 1 ? 'seção' : 'seções'}
                              </span>
                              <span
                                className="px-2 py-0.5 rounded border"
                                style={{
                                  background: 'var(--bg-surface)',
                                  borderColor: 'var(--border-subtle)',
                                  color: 'var(--fg-secondary)',
                                }}
                              >
                                {tpl.fieldsCount} campos
                              </span>
                            </div>

                            {tpl.description && (
                              <p
                                className="text-xs m-0 line-clamp-3 leading-relaxed"
                                style={{ color: 'var(--fg-secondary)' }}
                              >
                                {tpl.description}
                              </p>
                            )}

                            {(hpField || defField || movField) && (
                              <div className="flex flex-wrap gap-1.5 text-[10px] font-mono-tabular">
                                {hpField && (
                                  <span
                                    className="px-2 py-0.5 rounded border"
                                    style={{
                                      background: 'var(--bg-surface)',
                                      borderColor: 'var(--border-subtle)',
                                    }}
                                  >
                                    ❤️ @{hpField.fieldKey}
                                  </span>
                                )}
                                {defField && (
                                  <span
                                    className="px-2 py-0.5 rounded border"
                                    style={{
                                      background: 'var(--bg-surface)',
                                      borderColor: 'var(--border-subtle)',
                                    }}
                                  >
                                    🛡️ @{defField.fieldKey}
                                  </span>
                                )}
                                {movField && (
                                  <span
                                    className="px-2 py-0.5 rounded border"
                                    style={{
                                      background: 'var(--bg-surface)',
                                      borderColor: 'var(--border-subtle)',
                                    }}
                                  >
                                    🦶 @{movField.fieldKey}
                                  </span>
                                )}
                              </div>
                            )}

                            <div
                              className="mt-auto pt-2.5 border-t flex items-center gap-2"
                              style={{ borderColor: 'var(--border-subtle)' }}
                            >
                              <button
                                type="button"
                                onClick={() => openSystemDetail(tpl.id)}
                                className="flex-1 py-2 px-3 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer"
                                style={{
                                  background: 'var(--accent-amber)',
                                  color: 'var(--accent-amber-fg)',
                                }}
                              >
                                <span>Abrir Sistema &amp; Campos</span>
                                <ArrowRight size={13} aria-hidden="true" />
                              </button>

                              <button
                                type="button"
                                aria-label={`Duplicar molde ${tpl.name}`}
                                onClick={() => openDuplicateOrEdit(tpl, 'duplicate')}
                                className="p-2 rounded-xl border cursor-pointer shrink-0"
                                style={{
                                  background: 'var(--bg-surface)',
                                  borderColor: 'var(--border-subtle)',
                                }}
                              >
                                <Copy size={13} aria-hidden="true" />
                              </button>

                              {!tpl.isSystemPreset && (
                                <button
                                  type="button"
                                  aria-label={`Excluir molde ${tpl.name}`}
                                  onClick={() => setConfirmDeleteTpl(tpl)}
                                  className="p-2 rounded-xl border cursor-pointer shrink-0"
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
                          </article>
                        );
                      })}
                    </div>
                  </section>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* ====================================================================
          VIEW 2: DEDICATED SYSTEM SCREEN WITH FIELDS & DESCRIPTIONS
         ==================================================================== */}
      {viewMode === 'detail' && selected && (
        <div className="flex flex-col gap-5 text-xs">
          {/* System Header Card */}
          <section
            className="rounded-2xl border p-5 flex flex-col gap-4"
            style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => setViewMode('catalog')}
                className="px-3 py-1.5 rounded-xl border font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
              >
                <ArrowLeft size={14} aria-hidden="true" />
                <span>Voltar aos Sistemas por Categoria</span>
              </button>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => openDuplicateOrEdit(selected, 'duplicate')}
                  className="px-3 py-1.5 rounded-xl border font-bold flex items-center gap-1.5 cursor-pointer"
                  style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-strong)' }}
                >
                  <Copy size={13} aria-hidden="true" />
                  <span>Criar Versão Baseada Neste</span>
                </button>

                {!selected.isSystemPreset && (
                  <>
                    <button
                      type="button"
                      onClick={() => openDuplicateOrEdit(selected, 'edit')}
                      className="px-3.5 py-1.5 rounded-xl font-bold flex items-center gap-1.5 cursor-pointer"
                      style={{ background: 'var(--accent-amber)', color: 'var(--accent-amber-fg)' }}
                    >
                      <Edit3 size={13} aria-hidden="true" />
                      <span>Editar Campos do Sistema</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteTpl(selected)}
                      className="px-3 py-1.5 rounded-xl border font-semibold flex items-center gap-1.5 cursor-pointer"
                      style={{ borderColor: 'var(--border-subtle)', color: 'var(--status-err)' }}
                    >
                      <Trash2 size={13} aria-hidden="true" />
                      <span>Excluir Sistema</span>
                    </button>
                  </>
                )}
              </div>
            </div>

            <div className="flex flex-col gap-2 pt-1">
              <div className="flex flex-wrap items-center gap-2">
                <BookOpen size={20} style={{ color: 'var(--accent-amber)' }} aria-hidden="true" />
                <h2
                  ref={detailHeadingRef}
                  tabIndex={-1}
                  className="font-display text-lg sm:text-xl font-bold m-0 outline-none"
                >
                  {selected.name}
                </h2>
                <span
                  className="px-2.5 py-0.5 rounded-full font-bold"
                  style={{ background: 'var(--accent-amber-soft)', color: 'var(--accent-amber)' }}
                >
                  Categoria: {selected.systemFamily || 'Personalizado'}
                </span>
                <span
                  className="px-2.5 py-0.5 rounded-full font-mono-tabular font-semibold border"
                  style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                >
                  Edição: {selected.versionLabel || 'v1.0'}
                </span>
                <span
                  className="px-2.5 py-0.5 rounded-full font-mono-tabular"
                  style={{ background: 'var(--bg-inset)', color: 'var(--fg-secondary)' }}
                >
                  {selectedGroupedSections.length} seções • {(selected.fields ?? []).length} campos
                </span>
              </div>

              {selected.description && (
                <p className="m-0 text-xs sm:text-sm leading-relaxed" style={{ color: 'var(--fg-secondary)' }}>
                  {selected.description}
                </p>
              )}
            </div>

            {/* Engine Bindings Overview Strip */}
            {(() => {
              const fields = selected.fields ?? [];
              const hpF = fields.find((f) => f.isHpStat);
              const defF = fields.find((f) => f.isDefenseStat);
              const movF = fields.find((f) => f.isMovementStat);
              const iniF = fields.find((f) => f.isInitiativeStat);

              return (
                <div
                  className="rounded-xl border p-3.5 grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-2.5"
                  style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
                >
                  <div className="flex flex-col gap-0.5">
                    <span className="text-[11px] font-semibold" style={{ color: 'var(--fg-muted)' }}>
                      ❤️ Vida nos Tokens do Mapa
                    </span>
                    <strong className="font-mono-tabular">
                      {hpF ? `${hpF.label} (@${hpF.fieldKey})` : 'Não vinculado'}
                    </strong>
                  </div>
                  <div className="flex flex-col gap-0.5">
                    <span className="text-[11px] font-semibold" style={{ color: 'var(--fg-muted)' }}>
                      🛡️ Defesa / Classe de Armadura
                    </span>
                    <strong className="font-mono-tabular">
                      {defF ? `${defF.label} (@${defF.fieldKey})` : 'Não vinculado'}
                    </strong>
                  </div>
                  <div className="flex flex-col gap-0.5">
                    <span className="text-[11px] font-semibold" style={{ color: 'var(--fg-muted)' }}>
                      🦶 Deslocamento no Grid Tático
                    </span>
                    <strong className="font-mono-tabular">
                      {movF ? `${movF.label} (@${movF.fieldKey})` : 'Padrão (9m)'}
                    </strong>
                  </div>
                  <div className="flex flex-col gap-0.5">
                    <span className="text-[11px] font-semibold" style={{ color: 'var(--fg-muted)' }}>
                      ⚡ Ordem de Iniciativa
                    </span>
                    <strong className="font-mono-tabular">
                      {iniF ? `${iniF.label} (@${iniF.fieldKey})` : 'Rolagem simples'}
                    </strong>
                  </div>
                </div>
              );
            })()}

            {/* Section Filter Pills */}
            {selectedGroupedSections.length > 1 && (
              <div className="flex flex-wrap items-center gap-1.5 pt-1">
                <span className="font-semibold mr-1" style={{ color: 'var(--fg-muted)' }}>
                  Filtrar seção:
                </span>
                <button
                  type="button"
                  onClick={() => setSectionFilter('ALL')}
                  className="px-2.5 py-1 rounded-full border font-semibold cursor-pointer"
                  style={{
                    background: sectionFilter === 'ALL' ? 'var(--accent-amber)' : 'var(--bg-elevated)',
                    borderColor:
                      sectionFilter === 'ALL' ? 'var(--accent-amber)' : 'var(--border-subtle)',
                    color:
                      sectionFilter === 'ALL' ? 'var(--accent-amber-fg)' : 'var(--fg-secondary)',
                  }}
                >
                  Todas ({selectedGroupedSections.length})
                </button>
                {selectedGroupedSections.map(([secName, fields]) => {
                  const active = sectionFilter === secName;
                  return (
                    <button
                      key={secName}
                      type="button"
                      onClick={() => setSectionFilter(secName)}
                      className="px-2.5 py-1 rounded-full border font-semibold cursor-pointer"
                      style={{
                        background: active ? 'var(--accent-amber)' : 'var(--bg-elevated)',
                        borderColor: active ? 'var(--accent-amber)' : 'var(--border-subtle)',
                        color: active ? 'var(--accent-amber-fg)' : 'var(--fg-secondary)',
                      }}
                    >
                      {secName} ({fields.length})
                    </button>
                  );
                })}
              </div>
            )}
          </section>

          {/* Detailed Sections & Field Cards with Descriptions */}
          <div className="flex flex-col gap-4">
            {selectedGroupedSections
              .filter(([secName]) => sectionFilter === 'ALL' || secName === sectionFilter)
              .map(([secName, fields]) => (
                <section
                  key={secName}
                  className="rounded-2xl border p-4 sm:p-5 flex flex-col gap-3.5"
                  style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
                >
                  <div
                    className="flex items-center justify-between gap-2 pb-2.5 border-b"
                    style={{ borderColor: 'var(--border-subtle)' }}
                  >
                    <h3 className="font-display text-sm sm:text-base font-bold m-0 flex items-center gap-2">
                      <Shield size={15} style={{ color: 'var(--accent-amber)' }} aria-hidden="true" />
                      <span>{secName}</span>
                    </h3>
                    <span className="font-mono-tabular text-[11px]" style={{ color: 'var(--fg-muted)' }}>
                      {fields.length} {fields.length === 1 ? 'campo' : 'campos'}
                    </span>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3.5">
                    {fields.map((f) => (
                      <article
                        key={f.id}
                        className="rounded-xl border p-3.5 flex flex-col gap-2"
                        style={{
                          background: 'var(--bg-elevated)',
                          borderColor: 'var(--border-subtle)',
                        }}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <strong className="text-xs sm:text-sm">{f.label}</strong>
                          <code
                            className="font-mono-tabular text-[11px] px-2 py-0.5 rounded shrink-0"
                            style={{
                              background: 'var(--bg-inset)',
                              color: 'var(--accent-amber)',
                            }}
                          >
                            @{f.fieldKey}
                          </code>
                        </div>

                        <p
                          className="m-0 leading-relaxed text-xs"
                          style={{ color: 'var(--fg-secondary)' }}
                        >
                          {describeTemplateField(f)}
                        </p>

                        <div
                          className="mt-auto pt-2 border-t flex flex-wrap items-center gap-1.5 text-[10px]"
                          style={{ borderColor: 'var(--border-subtle)' }}
                        >
                          <span
                            className="px-2 py-0.5 rounded border font-semibold"
                            style={{
                              background: 'var(--bg-surface)',
                              borderColor: 'var(--border-subtle)',
                              color: 'var(--fg-primary)',
                            }}
                          >
                            {formatFieldTypeBadge(f)}
                          </span>

                          <span
                            className="px-2 py-0.5 rounded font-mono-tabular"
                            style={{
                              background: 'var(--bg-inset)',
                              color: 'var(--fg-muted)',
                            }}
                          >
                            {formatDefaultValueLabel(f)}
                          </span>

                          {f.isHpStat && (
                            <span
                              className="px-1.5 py-0.5 rounded font-bold"
                              style={{
                                background: 'var(--accent-amber-soft)',
                                color: 'var(--accent-amber)',
                              }}
                            >
                              ❤️ HP Token
                            </span>
                          )}
                          {f.isDefenseStat && (
                            <span
                              className="px-1.5 py-0.5 rounded font-bold"
                              style={{
                                background: 'var(--accent-amber-soft)',
                                color: 'var(--accent-amber)',
                              }}
                            >
                              🛡️ Defesa/CA
                            </span>
                          )}
                          {f.isMovementStat && (
                            <span
                              className="px-1.5 py-0.5 rounded font-bold"
                              style={{
                                background: 'var(--accent-amber-soft)',
                                color: 'var(--accent-amber)',
                              }}
                            >
                              🦶 Movimento
                            </span>
                          )}
                          {f.isInitiativeStat && (
                            <span
                              className="px-1.5 py-0.5 rounded font-bold"
                              style={{
                                background: 'var(--accent-amber-soft)',
                                color: 'var(--accent-amber)',
                              }}
                            >
                              ⚡ Iniciativa
                            </span>
                          )}
                        </div>
                      </article>
                    ))}
                  </div>
                </section>
              ))}
          </div>
        </div>
      )}

      {/* ====================================================================
          VIEW 3: VISUAL SYSTEM BUILDER (CREATE OR EDIT)
         ==================================================================== */}
      {viewMode === 'builder' && (
        <section
          className="rounded-2xl border p-5 flex flex-col gap-4"
          style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
        >
          <form onSubmit={(e) => void handleSaveBuilder(e)} className="flex flex-col gap-4 text-xs">
            <div
              className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b"
              style={{ borderColor: 'var(--border-subtle)' }}
            >
              <div className="flex items-center gap-2">
                <Layers size={18} style={{ color: 'var(--accent-amber)' }} aria-hidden="true" />
                <h2
                  ref={builderHeadingRef}
                  tabIndex={-1}
                  className="font-display text-base sm:text-lg font-bold m-0 outline-none"
                >
                  {builderAction === 'edit'
                    ? `Editar Sistema: ${sysName}`
                    : 'Construtor Visual de Sistema / Universo'}
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setViewMode(returnToDetailAfterCancel ? 'detail' : 'catalog')}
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
                  Categoria / Família *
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
                Descrição Geral do Sistema e Regras-Base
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
                  {[
                    'Ficha do Jogador',
                    'Itens & Equipamentos',
                    'Perícias & Talentos',
                    'Magias & Poderes',
                  ].map(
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
                    <legend
                      className="px-2 font-display font-bold text-sm"
                      style={{ color: 'var(--accent-amber)' }}
                    >
                      Seção: {secName} ({secFields.length})
                    </legend>

                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5">
                        <label
                          className="text-[11px] font-semibold"
                          style={{ color: 'var(--fg-secondary)' }}
                        >
                          Renomear seção:
                        </label>
                        <input
                          value={secName}
                          onChange={(e) => renameSection(secName, e.target.value)}
                          className="px-2.5 py-1 rounded-lg border font-semibold"
                          style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
                        />
                      </div>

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
                          style={{
                            background: 'var(--accent-amber)',
                            color: 'var(--accent-amber-fg)',
                          }}
                        >
                          + Campo
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            addFieldToSection(secName, {
                              label: 'Pontos de Vida',
                              fieldKey: 'hp',
                              helperText: 'Vitalidade atual e máxima do personagem.',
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
                              helperText: 'Slot rápido de arma principal.',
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
                              helperText: 'Slot rápido de proteção ou traje.',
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
                              helperText: 'Itens e suprimentos carregados.',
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
                      <div
                        className="p-3 rounded-xl border text-center"
                        style={{
                          background: 'var(--bg-surface)',
                          borderColor: 'var(--border-subtle)',
                          color: 'var(--fg-muted)',
                        }}
                      >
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
                                  style={{
                                    borderColor: 'var(--border-subtle)',
                                    color: 'var(--status-err)',
                                  }}
                                >
                                  <Trash2 size={12} aria-hidden="true" />
                                </button>
                              </div>
                            </div>

                            {/* Field Description Input */}
                            <div className="flex flex-col gap-1">
                              <label className="font-semibold text-[11px]" style={{ color: 'var(--fg-secondary)' }}>
                                Descrição / Explicação do Campo (exibida ao visualizar o sistema)
                              </label>
                              <input
                                placeholder="Explique para que serve este campo ou como calculá-lo na mesa..."
                                value={field.helperText}
                                onChange={(e) =>
                                  setDraftFields((prev) =>
                                    prev.map((item) =>
                                      item.uid === field.uid
                                        ? { ...item, helperText: e.target.value }
                                        : item
                                    )
                                  )
                                }
                                className="px-2.5 py-1.5 rounded-lg border"
                                style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
                              />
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
                            <div
                              className="flex flex-wrap items-center gap-3 pt-1 border-t text-[11px]"
                              style={{ borderColor: 'var(--border-subtle)' }}
                            >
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

            <div
              className="flex justify-end gap-2 pt-2 border-t"
              style={{ borderColor: 'var(--border-subtle)' }}
            >
              <button
                type="button"
                onClick={() => setViewMode(returnToDetailAfterCancel ? 'detail' : 'catalog')}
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
                  : builderAction === 'edit'
                    ? 'Salvar Alterações do Sistema'
                    : 'Salvar Novo Sistema na Biblioteca'}
              </button>
            </div>
          </form>
        </section>
      )}

      {/* Confirm Delete Custom Template Dialog */}
      <LightDismissDialog
        open={Boolean(confirmDeleteTpl)}
        onClose={() => setConfirmDeleteTpl(null)}
        size="sm"
        title={`Excluir Sistema: ${confirmDeleteTpl?.name ?? ''}`}
        subtitle="Aventuras já criadas com este molde mantêm seus campos próprios intactos."
      >
        <div className="flex flex-col gap-4 text-xs">
          <p className="m-0" style={{ color: 'var(--fg-secondary)' }}>
            Confirma a exclusão do sistema personalizado{' '}
            <strong>{confirmDeleteTpl?.name}</strong> da biblioteca?
          </p>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              autoFocus
              onClick={() => setConfirmDeleteTpl(null)}
              className="px-4 py-2 rounded-xl border font-semibold cursor-pointer"
              style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
            >
              Cancelar
            </button>
            <button
              type="button"
              onClick={() => void handleConfirmDeleteTemplate()}
              className="px-4 py-2 rounded-xl font-bold cursor-pointer"
              style={{ background: 'var(--status-err)', color: '#fff' }}
            >
              Confirmar Exclusão
            </button>
          </div>
        </div>
      </LightDismissDialog>
    </AppShell>
  );
}
