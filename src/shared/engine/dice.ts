import { evaluateFormula } from './formula.js';
import type { RandomTableEntry, ResolvedTableRollPayload } from '../etapa2-types.js';
import type {
  ActionCategory,
  DieType,
  HybridRollEvent,
  ModifierBreakdownItem,
  RollSource,
} from '../types.js';

export const DIE_SIDES: Record<DieType, number> = {
  d4: 4,
  d6: 6,
  d8: 8,
  d10: 10,
  d12: 12,
  d20: 20,
  d100: 100,
};

export function rollUniformDie(die: DieType): number {
  const sides = DIE_SIDES[die];
  const maxUnbiased = Math.floor(0x1_0000_0000 / sides) * sides;
  const buf = new Uint32Array(1);
  let rand = 0;
  do {
    globalThis.crypto.getRandomValues(buf);
    rand = buf[0]!;
  } while (rand >= maxUnbiased);
  return (rand % sides) + 1;
}

export interface ResolveHybridRollParams {
  actorName: string;
  actionTitle: string;
  actionCategory: ActionCategory;
  die: DieType;
  rollSource: RollSource;
  physicalValue?: number;
  modifiers?: ModifierBreakdownItem[];
}

export function resolveHybridRoll(params: ResolveHybridRollParams): HybridRollEvent {
  const sides = DIE_SIDES[params.die];
  let rawDieValue: number;

  if (params.rollSource === 'physical') {
    const v = Math.trunc(Number(params.physicalValue));
    if (!Number.isFinite(v) || v < 1 || v > sides) {
      throw new Error(`O valor do dado físico (${params.die}) deve estar entre 1 e ${sides}.`);
    }
    rawDieValue = v;
  } else {
    rawDieValue = rollUniformDie(params.die);
  }

  const modifiers = params.modifiers ?? [];
  const totalModifier = modifiers.reduce((sum, item) => sum + item.value, 0);
  const finalTotal = rawDieValue + totalModifier;

  return {
    id: globalThis.crypto.randomUUID(),
    actorName: params.actorName.trim() || 'Aventureiro',
    actionTitle: params.actionTitle.trim() || `Rolagem ${params.die}`,
    actionCategory: params.actionCategory,
    die: params.die,
    rollSource: params.rollSource,
    rawDieValue,
    modifiers,
    totalModifier,
    finalTotal,
    timestamp: new Date().toISOString(),
  };
}

/**
 * Parses tabletop dice formulas such as `1d20 + mod(des)`, `2d6 + @for`, `d100`, or `1d8 + 2`
 * and resolves either Physical or Digital rolls with creature stats, active effect modifiers,
 * and optional random table lookup.
 */
export function resolveTableFormulaRoll(params: {
  diceFormula: string;
  rollSource: RollSource;
  physicalRolls?: number[];
  statContext?: Record<string, number>;
  effectModifiers?: Array<{ label: string; value: number; source: string }>;
  actionCategory: ActionCategory;
  randomTable?: RandomTableEntry[];
}): ResolvedTableRollPayload {
  const trimmed = params.diceFormula.trim() || '1d20';
  const diceMatch = /^(\d+)?d(4|6|8|10|12|20|100)\b(.*)$/i.exec(trimmed);

  let diceCount = 1;
  let die: DieType = 'd20';
  let remainderExpr = '';

  if (diceMatch) {
    diceCount = Math.max(1, Math.min(20, Number(diceMatch[1] ?? 1)));
    die = `d${diceMatch[2]}` as DieType;
    remainderExpr = (diceMatch[3] ?? '').trim();
  } else {
    remainderExpr = trimmed;
  }

  const sides = DIE_SIDES[die];
  const rawRolls: number[] = [];

  if (params.rollSource === 'physical') {
    const provided = params.physicalRolls ?? [];
    if (provided.length === 0) {
      throw new Error(`Informe o resultado obtido no dado físico (${die}).`);
    }
    for (let i = 0; i < diceCount; i++) {
      const val = Math.trunc(Number(provided[i] ?? provided[0]));
      if (!Number.isFinite(val) || val < 1 || val > sides) {
        throw new Error(`Cada dado ${die} físico deve estar entre 1 e ${sides}.`);
      }
      rawRolls.push(val);
    }
  } else {
    for (let i = 0; i < diceCount; i++) {
      rawRolls.push(rollUniformDie(die));
    }
  }

  const rawDiceSum = rawRolls.reduce((a, b) => a + b, 0);

  let formulaBonus = 0;
  if (remainderExpr) {
    const exprWithZero = /^[+-]/.test(remainderExpr) ? `0 ${remainderExpr}` : remainderExpr;
    formulaBonus = Math.round(evaluateFormula(exprWithZero, params.statContext ?? {}));
  }

  const modifiers: Array<{ label: string; value: number; source: string }> = [];
  if (formulaBonus !== 0) {
    modifiers.push({
      label: remainderExpr || 'Fórmula da Ficha',
      value: formulaBonus,
      source: 'attribute',
    });
  }
  for (const eff of params.effectModifiers ?? []) {
    if (eff.value !== 0) {
      modifiers.push(eff);
    }
  }

  const effectSum = (params.effectModifiers ?? []).reduce((s, e) => s + e.value, 0);
  const finalTotal = rawDiceSum + formulaBonus + effectSum;

  let randomTableHit: string | null = null;
  if (params.randomTable && params.randomTable.length > 0) {
    const hit =
      params.randomTable.find((row) => finalTotal >= row.min && finalTotal <= row.max) ??
      params.randomTable.find((row) => rawDiceSum >= row.min && rawDiceSum <= row.max);
    if (hit) {
      randomTableHit = hit.result;
    }
  }

  return {
    rollSource: params.rollSource,
    die,
    diceCount,
    rawRolls,
    rawDiceSum,
    formulaBonus,
    actionCategory: params.actionCategory,
    modifiers,
    finalTotal,
    randomTableHit,
  };
}
