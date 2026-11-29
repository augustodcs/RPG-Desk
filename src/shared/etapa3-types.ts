import type { CreatureKind, CreatureSenses, CreatureSizeCategory } from './etapa1-types.js';
import type { VisibilityScope } from './types.js';

export type MapType = 'macro' | 'tactical';
export type OccupationMode = 'blocked' | 'free';
export type AmbientLightLevel = 'bright' | 'dim' | 'dark';
export type MapPinType = 'location' | 'loot_container' | 'note' | 'portal';
export type MapWallKind = 'wall' | 'passable_wall' | 'door' | 'window';

export interface GridStyleConfig {
  color: string;
  opacity: number;
  visible: boolean;
}

export interface MapRecord {
  id: string;
  adventureId: string;
  name: string;
  mapType: MapType;
  imageUrl: string | null;
  widthPx: number;
  heightPx: number;
  gridSizePx: number;
  gridOffsetXPx: number;
  gridOffsetYPx: number;
  gridCols: number;
  gridRows: number;
  gridStyle: GridStyleConfig;
  metersPerCell: number;
  occupationMode: OccupationMode;
  ambientLight: AmbientLightLevel;
  isActiveScene: boolean;
  visibilityScope: VisibilityScope;
  grantedUserIds: string[];
  createdAt: string;
}

export interface MapCellOverrideRecord {
  id: string;
  mapId: string;
  cellX: number;
  cellY: number;
  isBlocked: boolean;
  blocksLight: boolean;
  environmentStateId: string | null;
  environmentName: string | null;
  notes: string | null;
}

export interface MapPinViewRecord {
  id: string;
  adventureId: string;
  mapId: string | null;
  title: string;
  description: string;
  pinType: MapPinType;
  xPct: number;
  yPct: number;
  icon: string;
  color: string;
  linkedMapId: string | null;
  linkedMapName: string | null;
  visibilityScope: VisibilityScope;
  grantedUserIds: string[];
  createdAt: string;
}

export interface MacroRevealShape {
  id: string;
  kind: 'circle' | 'rect';
  xPct: number;
  yPct: number;
  radiusPct?: number;
  widthPct?: number;
  heightPct?: number;
}

export interface MapTokenRecord {
  id: string;
  mapId: string;
  creatureId: string;
  creatureName: string;
  creatureKind: CreatureKind;
  avatarUrl: string | null;
  ownerUserId: string | null;
  controllerUserId: string | null;
  sizeCategory: CreatureSizeCategory;
  senses: CreatureSenses;
  effectiveMovementMeters: number;
  hpCurrent: number | null;
  hpMax: number | null;
  isMovementLocked: boolean;
  movementLockTitle: string | null;
  carryingLitTorch: boolean;
  torchBrightMeters: number;
  torchDimMeters: number;
  xCell: number;
  yCell: number;
  sizeFootprint: number; // 0.5 (tiny/small), 1 (medium), 2 (large), 3 (huge/gargantuan)
  mountedOnTokenId: string | null;
  riderTokenIds: string[];
  isHidden: boolean;
  elevation: number;
}

export interface MapWallRecord {
  id: string;
  mapId: string;
  wallKind: MapWallKind;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  blocksLight: boolean;
  blocksMovement: boolean;
  isDoor: boolean;
  isOpen: boolean;
}

export interface MapLightSourceRecord {
  id: string;
  mapId: string;
  attachedTokenId: string | null;
  attachedItemId: string | null;
  label: string;
  xCell: number | null;
  yCell: number | null;
  brightRadiusCells: number;
  dimRadiusCells: number;
  color: string;
  effectId: string | null;
  isActive: boolean;
}

export interface TurnParticipantRecord {
  id: string;
  trackerId: string;
  creatureId: string;
  creatureName: string;
  creatureKind: CreatureKind;
  avatarUrl: string | null;
  initiativeScore: number;
  sortOrder: number;
  hasActed: boolean;
}

export interface TurnTrackerRecord {
  id: string;
  adventureId: string;
  sessionId: string | null;
  mapId: string | null;
  roundNumber: number;
  currentTurnIndex: number;
  isActive: boolean;
  participants: TurnParticipantRecord[];
}

export interface Stage3SupplementPayload {
  maps: MapRecord[];
  activeSceneMapId: string | null;
  pins: MapPinViewRecord[];
  cellOverridesByMap: Record<string, MapCellOverrideRecord[]>;
  wallsByMap: Record<string, MapWallRecord[]>;
  tokensByMap: Record<string, MapTokenRecord[]>;
  lightsByMap: Record<string, MapLightSourceRecord[]>;
  /** For player: only `[currentUserId]`. For GM: all players in the campaign! */
  macroKnowledgeByMapAndUser: Record<string, Record<string, MacroRevealShape[]>>;
  /** Compact array of explored linear cell indices (`y * gridCols + x`) per map & user */
  exploredCellsByMapAndUser: Record<string, Record<string, number[]>>;
  activeTurnTracker: TurnTrackerRecord | null;
}

/** Cell visibility state codes used by Raycasting & WebGL2 overlay */
export const VISION_UNKNOWN = 0;
export const VISION_EXPLORED = 1;
export const VISION_DIM = 2;
export const VISION_BRIGHT = 3;
export type CellVisionCode = 0 | 1 | 2 | 3;
