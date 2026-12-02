import type {
  ActionCategory,
  ClockScale,
  DieType,
  RollSource,
  VisibilityScope,
} from './types.ts';

// --- 1. Modifiers, Weather & Active Effects ---
export interface StatModifierRule {
  fieldKey: string;
  op: 'add' | 'set';
  value: number;
}

export type ActionModifiersMap = Partial<Record<ActionCategory, number>>;

export interface BundledEffectRule {
  id: string;
  name: string;
  effectCategory: 'weather' | 'terrain' | 'buff' | 'debuff' | 'condition';
  customCategoryLabel?: string | null;
  description: string;
  /** 0 = applied immediately when climate/environment activates; > 0 = applied after N seconds of clock exposure! */
  triggerAfterSeconds: number;
  statModifiers: StatModifierRule[];
  actionModifiers: ActionModifiersMap;
}

export interface CustomCategoryRecord {
  id: string;
  adventureId: string | null;
  domain: 'environment' | 'preset' | 'class';
  name: string;
  color: string;
  description: string;
}

export interface ModifierPresetRecord {
  id: string;
  adventureId: string | null;
  name: string;
  category: 'weather' | 'terrain' | 'buff' | 'debuff' | 'status';
  customCategoryLabel: string | null;
  description: string;
  defaultStatModifiers: StatModifierRule[];
  defaultActionModifiers: ActionModifiersMap;
  bundledEffects: BundledEffectRule[];
  isSystemPreset: boolean;
}

export interface EnvironmentStateRecord {
  id: string;
  adventureId: string;
  mapId: string | null;
  presetId: string | null;
  name: string;
  category: 'weather' | 'terrain' | 'ambient';
  customCategoryLabel: string | null;
  description: string;
  defaultStatModifiers: StatModifierRule[];
  defaultActionModifiers: ActionModifiersMap;
  bundledEffects: BundledEffectRule[];
  activatedAtTick: number;
  isMandatory: boolean;
  isActive: boolean;
  visibilityScope: VisibilityScope;
  createdAt: string;
}

export interface ActiveEffectRecord {
  id: string;
  adventureId: string;
  name: string;
  description: string;
  category: 'weather' | 'terrain' | 'buff' | 'debuff' | 'condition' | 'light' | 'control';
  customCategoryLabel?: string | null;
  targetType: 'creature' | 'creature_link' | 'map_light' | 'item';
  targetId: string;
  targetName: string | null;
  sourceEnvironmentId: string | null;
  sourceRuleId?: string | null;
  presetId: string | null;
  statModifiers: StatModifierRule[];
  actionModifiers: ActionModifiersMap;
  durationType: 'finite' | 'unlimited';
  durationTicks: number | null;
  startedAtTick: number;
  expiresAtTick: number | null;
  remainingSeconds: number | null;
  status: 'active' | 'expired' | 'removed_manually';
  endedReason: string | null;
  visibilityScope: VisibilityScope;
  createdAt: string;
}

// --- 2. Sessions, Chronicle ("Descrição do Momento") & Mural ---
export interface SessionRecord {
  id: string;
  adventureId: string;
  sessionNumber: number;
  title: string;
  status: 'planned' | 'live' | 'ended';
  inGameStartTick: number;
  inGameEndTick: number | null;
  chronicleSummary: string;
  startedAt: string | null;
  endedAt: string | null;
  createdAt: string;
}

export interface SessionLogRecord {
  id: string;
  adventureId: string;
  sessionId: string | null;
  channel: 'narrative' | 'dice_log' | 'system';
  authorUserId: string;
  authorDisplayName: string;
  creatureId: string | null;
  creatureName: string | null;
  content: string;
  payload: Record<string, unknown> | null;
  inGameTick: number;
  visibilityScope: VisibilityScope;
  createdAt: string;
}

export interface MuralPostRecord {
  id: string;
  adventureId: string;
  postType: 'scene_image' | 'shared_item' | 'house_rule' | 'announcement';
  title: string;
  content: string;
  imageUrl: string | null;
  linkedItemId: string | null;
  isPinned: boolean;
  visibilityScope: VisibilityScope;
  grantedUserIds: string[];
  authorUserId: string;
  authorDisplayName: string;
  createdAt: string;
}

// --- 3. Memories with Decay & GM Dual Vision ---
export type MemorySourceType = 'item_shared' | 'item_lost' | 'interaction' | 'manual';
export type ImageBlurLevel = 'none' | 'medium' | 'heavy';

export interface MemoryViewRecord {
  id: string;
  adventureId: string;
  creatureId: string;
  creatureName: string;
  sourceType: MemorySourceType;
  sourceId: string | null;
  title: string;
  fidelityPct: number;
  playerRenderedContent: string;
  playerImageUrl: string | null;
  imageBlurLevel: ImageBlurLevel;
  createdAtTick: number;
  lastRefreshedTick: number;
  decayHalfLifeTicks: number | null;
  createdAt: string;
  // Populated ONLY when `isCampaignGm === true` (Anti-Metagaming Server Masking!)
  originalContent?: string;
  originalImageUrl?: string | null;
  degradedSummary?: string | null;
  manualFidelityOverride?: number | null;
}

// --- 4. NPC Interactions & Atomic Trades ---
export interface InteractionParticipantInfo {
  id: string;
  creatureId: string | null;
  creatureName: string | null;
  userId: string | null;
  userDisplayName: string | null;
}

export interface InteractionMessageRecord {
  id: string;
  interactionId: string;
  senderUserId: string;
  senderDisplayName: string;
  impersonatedCreatureId: string | null;
  impersonatedCreatureName: string | null;
  impersonatedAvatarUrl: string | null;
  messageType: 'dialogue' | 'trade' | 'memory_saved' | 'system';
  content: string;
  tradePayload: Record<string, unknown> | null;
  inGameTick: number;
  createdAt: string;
}

export interface InteractionRecord {
  id: string;
  adventureId: string;
  sessionId: string | null;
  title: string;
  status: 'active' | 'closed';
  visibilityScope: VisibilityScope;
  grantedUserIds: string[];
  participants: InteractionParticipantInfo[];
  messages: InteractionMessageRecord[];
  createdAt: string;
}

// --- 5. Turn Locks & Two-Step Clock Conference ---
export interface TurnLockViewRecord {
  id: string;
  adventureId: string;
  creatureId: string;
  creatureName: string;
  title: string;
  playerVisibleStatus: string;
  totalTurns: number;
  completedTurns: number;
  boundClockScale: ClockScale | null;
  locksMapMovement: boolean;
  locksActions: boolean;
  status: 'active' | 'ready_to_reveal' | 'completed' | 'cancelled';
  outcomeRevealed: boolean;
  revealedOutcomeText: string | null; // Only populated for players once `outcomeRevealed = true`
  // GM-only fields (omitted from player JSON!)
  gmNotes?: string | null;
  pendingOutcomeText?: string | null;
  createdAt: string;
}

export interface ClockAdvancePreviewPayload {
  stepsAdvanced: number;
  clockScale: ClockScale;
  secondsPerStep: number;
  fromTick: number;
  toTick: number;
  recentTurnEvents: Array<{ label: string; timestamp: string }>;
  expiringEffects: Array<{
    id: string;
    name: string;
    targetName: string | null;
    category: string;
    expiresAtTick: number;
  }>;
  decayingMemories: Array<{
    id: string;
    creatureName: string;
    title: string;
    fromFidelity: number;
    toFidelity: number;
  }>;
  turnLocksProgress: Array<{
    id: string;
    creatureId: string;
    creatureName: string;
    title: string;
    fromCompleted: number;
    toCompleted: number;
    totalTurns: number;
    willCompleteNow: boolean;
    pendingOutcomeText: string | null;
  }>;
  triggeredExposureEffects?: Array<{
    environmentId: string;
    environmentName: string;
    effectRuleId: string;
    effectName: string;
    exposedHoursLabel: string;
    affectedCount: number;
  }>;
}

export interface TurnSummaryRecord {
  id: string;
  adventureId: string;
  sessionId: string | null;
  stepsAdvanced: number;
  fromTick: number;
  toTick: number;
  clockScale: ClockScale;
  summaryPayload: Record<string, unknown>;
  gmNarrativeNote: string | null;
  confirmedByDisplayName: string;
  createdAt: string;
}

// --- 6. Custom Actions, Roll Requests & Random Mini-Tables ---
export interface RandomTableEntry {
  min: number;
  max: number;
  result: string;
}

export interface CustomActionRecord {
  id: string;
  adventureId: string;
  creatureId: string | null;
  creatureName: string | null;
  name: string;
  actionCategory: ActionCategory;
  promptDescription: string;
  diceFormula: string;
  randomTable: RandomTableEntry[];
  createdBy: string;
}

export interface RollRequestRecord {
  id: string;
  adventureId: string;
  sessionId: string | null;
  targetUserId: string;
  targetUserDisplayName: string;
  targetCreatureId: string | null;
  targetCreatureName: string | null;
  actionId: string | null;
  actionCategory: ActionCategory;
  promptText: string;
  diceFormula: string;
  randomTable: RandomTableEntry[];
  status: 'pending' | 'completed' | 'cancelled';
  createdAt: string;
}

export interface ResolvedTableRollPayload {
  rollSource: RollSource;
  die: DieType;
  diceCount: number;
  rawRolls: number[];
  rawDiceSum: number;
  formulaBonus: number;
  actionCategory: ActionCategory;
  modifiers: Array<{ label: string; value: number; source: string }>;
  finalTotal: number;
  randomTableHit: string | null;
}

export interface Stage2SupplementPayload {
  activeSession: SessionRecord | null;
  sessions: SessionRecord[];
  narrativeLogs: SessionLogRecord[];
  diceLogs: SessionLogRecord[];
  systemLogs: SessionLogRecord[];
  muralPosts: MuralPostRecord[];
  modifierPresets: ModifierPresetRecord[];
  customCategories?: CustomCategoryRecord[];
  environmentStates: EnvironmentStateRecord[];
  activeEffects: ActiveEffectRecord[];
  turnLocks: TurnLockViewRecord[];
  turnSummaries: TurnSummaryRecord[];
  memories: MemoryViewRecord[];
  interactions: InteractionRecord[];
  customActions: CustomActionRecord[];
  rollRequests: RollRequestRecord[];
}
