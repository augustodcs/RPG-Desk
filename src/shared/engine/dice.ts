import type {
  ActionCategory,
  DieType,
  HybridRollEvent,
  ModifierBreakdownItem,
  RollSource,
} from '../types.ts';

export const DIE_SIDES: Record<DieType, number> = {
  d4: 4,
  d6: 6,
  d8: 8,
  d10: 10,
  d12: 12,
  d20: 20,
  d100: 100,
};

/**
 * Unbiased cryptographic uniform integer in [1, sides] using Web Crypto API
 * (works identically in Browser and Node 22+).
 */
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
