import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Caravan,
  Compass,
  Crosshair,
  DoorClosed,
  DoorOpen,
  Eraser,
  Eye,
  EyeOff,
  Flame,
  Footprints,
  Gamepad2,
  Grid,
  GripHorizontal,
  Home,
  Layers,
  Link2,
  Lock,
  Magnet,
  MapPin,
  Maximize,
  Maximize2,
  Minimize,
  MousePointer,
  Package,
  Paintbrush,
  Plus,
  Radio,
  RotateCcw,
  RotateCw,
  ScrollText,
  ShieldAlert,
  Sparkles,
  Square,
  Sun,
  Trash2,
  Undo2,
  Unlock,
  Wrench,
  Zap,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type { Socket } from 'socket.io-client';
import {
  carveOpeningInCollinearWalls,
  computeReachableCells,
  computeVisibilityGrid,
  defaultWallMaxHp,
  defaultWallMovementPenaltyMeters,
  isMacroPointRevealed,
  isTokenCurrentlyVisible,
  isWallDestroyed,
  sizeCategoryToFootprint,
  terrainLevelToMultiplier,
  type MinimalCellOverride,
  type MinimalTokenPlacement,
  type MinimalWall,
  type VisibilityLightInput,
  type VisibilityObserverInput,
} from '@shared/engine/tactical-map.ts';
import type { AdventureWorkspacePayload, VehicleKind } from '@shared/etapa1-types.ts';
import type { Stage2SupplementPayload } from '@shared/etapa2-types.ts';
import {
  VISION_EXPLORED,
  type AmbientLightLevel,
  type MapLightShape,
  type MapLightSourceRecord,
  type MapLightType,
  type MapPinType,
  type MapPinViewRecord,
  type MapRecord,
  type MapRoomPoint,
  type MapRoomRecord,
  type MapTokenRecord,
  type MapType,
  type MapVehicleTokenRecord,
  type MapWallKind,
  type MapWallRecord,
  type Stage3SupplementPayload,
  type TerrainDifficultyLevel,
} from '@shared/etapa3-types.ts';
import type {
  MapPingBroadcastPayload,
  TokenDragPreviewBroadcastPayload,
} from '@shared/etapa4-types.ts';
import type { VisibilityScope } from '@shared/types.js';
import { apiFetch, uploadMediaFile } from '../../lib/api.ts';
import type {
  VisionWorkerRequest,
  VisionWorkerResponse,
} from '../../workers/vision.worker.ts';
import { LightDismissDialog } from '../LightDismissDialog.tsx';
import { WebGlLightingOverlay, type GpuLightPoint } from './WebGlLightingOverlay.tsx';

type MapWorkspaceMode = 'play' | 'edit';

type GmMapTool =
  | 'select'
  | 'calibrate'
  | 'paint_block'
  | 'paint_terrain'
  | 'paint_env'
  | 'erase_cell'
  | 'define_room'
  | 'draw_wall'
  | 'draw_passable_wall'
  | 'draw_door'
  | 'draw_window'
  | 'add_light'
  | 'macro_reveal'
  | 'add_pin';

function vehicleKindBadge(kind: VehicleKind): string {
  switch (kind) {
    case 'wagon':
      return '🪵 Carroça';
    case 'carriage':
      return '🚋 Carruagem';
    case 'boat':
      return '⛵ Barco';
    case 'ship':
      return '🚢 Navio';
    case 'train':
      return '🚂 Trem';
    case 'siege_other':
    default:
      return '🛞 Veículo';
  }
}

type EdgeBuildShapeMode = 'chain' | 'single' | 'rect';
type EdgeAngleLockStep = 0 | 90 | 45 | 30 | 15;
type EdgeGridSnapMode = 'pixel' | 'corner' | 'half';
type AnchorSnapKind = 'none' | 'vertex' | 'midpoint' | 'edge' | 'close_loop' | 'grid';

interface SmartGuideLine {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

interface PixelAnchorPoint {
  pxX: number;
  pxY: number;
  exactCellX: number;
  exactCellY: number;
  xPct: number;
  yPct: number;
  snappedToWall: boolean;
  snapKind: AnchorSnapKind;
  smartGuides: SmartGuideLine[];
}

function isSegmentDrawTool(
  tool: GmMapTool
): tool is 'draw_wall' | 'draw_passable_wall' | 'draw_door' | 'draw_window' {
  return (
    tool === 'draw_wall' ||
    tool === 'draw_passable_wall' ||
    tool === 'draw_door' ||
    tool === 'draw_window'
  );
}

function toolToWallKind(
  tool: 'draw_wall' | 'draw_passable_wall' | 'draw_door' | 'draw_window'
): MapWallKind {
  switch (tool) {
    case 'draw_passable_wall':
      return 'passable_wall';
    case 'draw_door':
      return 'door';
    case 'draw_window':
      return 'window';
    case 'draw_wall':
    default:
      return 'wall';
  }
}

function WallSolidGlyph() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
      <rect x="1.5" y="2.5" width="13" height="11" rx="1.5" />
      <line x1="1.5" y1="6.2" x2="14.5" y2="6.2" />
      <line x1="1.5" y1="9.8" x2="14.5" y2="9.8" />
      <line x1="6" y1="2.5" x2="6" y2="6.2" />
      <line x1="10" y1="6.2" x2="10" y2="9.8" />
      <line x1="6" y1="9.8" x2="6" y2="13.5" />
    </svg>
  );
}

function FencePassableGlyph() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
      <line x1="3.5" y1="3" x2="3.5" y2="13.5" />
      <line x1="8" y1="3" x2="8" y2="13.5" />
      <line x1="12.5" y1="3" x2="12.5" y2="13.5" />
      <line x1="1.5" y1="6.5" x2="14.5" y2="6.5" />
      <line x1="1.5" y1="10.5" x2="14.5" y2="10.5" />
    </svg>
  );
}

function WindowPaneGlyph({ isOpen = false }: { isOpen?: boolean }) {
  if (isOpen) {
    return (
      <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" aria-hidden="true">
        <rect x="2" y="2.5" width="12" height="11" rx="1.2" strokeOpacity="0.45" />
        <polygon points="2,2.5 5.5,4.2 5.5,11.8 2,13.5" fill="currentColor" fillOpacity="0.22" />
        <polygon points="14,2.5 10.5,4.2 10.5,11.8 14,13.5" fill="currentColor" fillOpacity="0.22" />
      </svg>
    );
  }
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
      <rect x="2" y="2.5" width="12" height="11" rx="1.2" />
      <line x1="8" y1="2.5" x2="8" y2="13.5" />
      <line x1="2" y1="8" x2="14" y2="8" />
    </svg>
  );
}

interface MapWorkspacePanelProps {
  workspace: AdventureWorkspacePayload;
  stage2: Stage2SupplementPayload;
  stage3: Stage3SupplementPayload;
  currentUserId: string;
  socket?: Socket | null;
  onRefresh: () => Promise<void>;
  onOpenCreatureSheet: (creatureId: string) => void;
}

function RangeSliderWithCssVars(
  props: React.InputHTMLAttributes<HTMLInputElement> & {
    min: number;
    max: number;
    value: number;
  }
) {
  const { style, min, max, value, ...rest } = props;
  return (
    <input
      {...rest}
      type="range"
      min={min}
      max={max}
      value={value}
      className={`rpg-slider ${props.className ?? ''}`}
      style={{
        ...style,
        ['--attr-min' as string]: String(min),
        ['--attr-max' as string]: String(max),
        ['--control-value' as string]: String(value),
      }}
    />
  );
}

function distancePointToSegment(
  px: number,
  py: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number
): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-8) return Math.hypot(px - x1, py - y1);
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

interface SceneLightPreset {
  lightType: MapLightType;
  badge: string;
  label: string;
  shape: MapLightShape;
  brightRadiusCells: number;
  dimRadiusCells: number;
  coneAngleDeg: number;
  beamWidthCells: number;
  color: string;
}

const SCENE_LIGHT_PRESETS: SceneLightPreset[] = [
  {
    lightType: 'torch',
    badge: '🔥 Tocha (360°)',
    label: 'Tocha de Parede',
    shape: 'radial',
    brightRadiusCells: 4,
    dimRadiusCells: 6,
    coneAngleDeg: 360,
    beamWidthCells: 1.2,
    color: '#fbbf24',
  },
  {
    lightType: 'oil_lamp',
    badge: '🏮 Lamparina (360°)',
    label: 'Lamparina a Óleo',
    shape: 'radial',
    brightRadiusCells: 3,
    dimRadiusCells: 6,
    coneAngleDeg: 360,
    beamWidthCells: 1.2,
    color: '#f59e0b',
  },
  {
    lightType: 'candle',
    badge: '🕯️ Vela (Curta)',
    label: 'Vela / Candelabro',
    shape: 'radial',
    brightRadiusCells: 1.5,
    dimRadiusCells: 3,
    coneAngleDeg: 360,
    beamWidthCells: 1.0,
    color: '#fde68a',
  },
  {
    lightType: 'lantern_bullseye',
    badge: '🔦 Lanterna (Cone 60°)',
    label: 'Lanterna Focada',
    shape: 'cone',
    brightRadiusCells: 8,
    dimRadiusCells: 12,
    coneAngleDeg: 60,
    beamWidthCells: 1.2,
    color: '#fef08a',
  },
  {
    lightType: 'headlight',
    badge: '🚗 Farol (Cone 45°)',
    label: 'Farol de Veículo',
    shape: 'cone',
    brightRadiusCells: 10,
    dimRadiusCells: 16,
    coneAngleDeg: 45,
    beamWidthCells: 1.5,
    color: '#e0f2fe',
  },
  {
    lightType: 'spotlight',
    badge: '🎯 Holofote (Cone 28°)',
    label: 'Holofote de Vigia',
    shape: 'cone',
    brightRadiusCells: 12,
    dimRadiusCells: 18,
    coneAngleDeg: 28,
    beamWidthCells: 1.2,
    color: '#f8fafc',
  },
  {
    lightType: 'beam',
    badge: '⚡ Feixe Reto',
    label: 'Feixe Direcional',
    shape: 'beam',
    brightRadiusCells: 10,
    dimRadiusCells: 14,
    coneAngleDeg: 20,
    beamWidthCells: 1.4,
    color: '#38bdf8',
  },
];

function buildLightConeSvgPath(
  ox: number,
  oy: number,
  radiusPx: number,
  directionDeg: number,
  coneAngleDeg: number
): string {
  const halfRad = (Math.min(359, Math.max(4, coneAngleDeg)) * 0.5 * Math.PI) / 180;
  const dirRad = (directionDeg * Math.PI) / 180;
  const startRad = dirRad - halfRad;
  const endRad = dirRad + halfRad;
  const x1 = ox + Math.cos(startRad) * radiusPx;
  const y1 = oy + Math.sin(startRad) * radiusPx;
  const x2 = ox + Math.cos(endRad) * radiusPx;
  const y2 = oy + Math.sin(endRad) * radiusPx;
  const largeArc = coneAngleDeg > 180 ? 1 : 0;
  return `M ${ox} ${oy} L ${x1} ${y1} A ${radiusPx} ${radiusPx} 0 ${largeArc} 1 ${x2} ${y2} Z`;
}

function buildLightBeamSvgPolygon(
  ox: number,
  oy: number,
  lengthPx: number,
  widthPx: number,
  directionDeg: number
): string {
  const dirRad = (directionDeg * Math.PI) / 180;
  const dx = Math.cos(dirRad);
  const dy = Math.sin(dirRad);
  const nx = -dy * (widthPx * 0.5);
  const ny = dx * (widthPx * 0.5);
  const ex = ox + dx * lengthPx;
  const ey = oy + dy * lengthPx;
  return `${ox + nx},${oy + ny} ${ex + nx},${ey + ny} ${ex - nx},${ey - ny} ${ox - nx},${oy - ny}`;
}

function renderPinGlyph(pinType: MapPinType) {
  switch (pinType) {
    case 'portal':
      return <Sparkles size={15} aria-hidden="true" />;
    case 'loot_container':
      return <Package size={15} aria-hidden="true" />;
    case 'note':
      return <ScrollText size={15} aria-hidden="true" />;
    case 'location':
    default:
      return <Compass size={15} aria-hidden="true" />;
  }
}

export function MapWorkspacePanel({
  workspace,
  stage2,
  stage3,
  currentUserId,
  socket,
  onRefresh,
  onOpenCreatureSheet,
}: MapWorkspacePanelProps) {
  const isGm = workspace.campaign.isGm;
  const adventureId = workspace.adventure.id;
  const uidPrefix = useId().replace(/[^a-zA-Z0-9_-]/g, '');

  const [selectedMapId, setSelectedMapId] = useState<string | null>(
    stage3.activeSceneMapId ?? stage3.maps[0]?.id ?? null
  );

  // Explicit Gameplay vs Environment Preparation Mode (`play` hides distracting red block overlays!)
  const [workspaceMode, setWorkspaceMode] = useState<MapWorkspaceMode>('play');
  const isEditMode = isGm && workspaceMode === 'edit';

  const [gmTool, setGmTool] = useState<GmMapTool>('select');
  const [gmMoveOverride, setGmMoveOverride] = useState(false);
  const [rotatingExistingMap, setRotatingExistingMap] = useState(false);

  // Fullscreen Map State (with all Play & Edit controls preserved inside!)
  const [isFullscreen, setIsFullscreen] = useState(false);
  const panelSectionRef = useRef<HTMLElement | null>(null);

  // "Visualizar mapa como: [Mestre | Jogador X]"
  const [auditUserId, setAuditUserId] = useState<string>('gm_all');

  // Adaptive GPU Mode: defaults to Eco on coarse touch phones, Ultra on Desktop GPUs
  const [gpuQuality, setGpuQuality] = useState<'ultra' | 'eco'>(() =>
    typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches
      ? 'eco'
      : 'ultra'
  );

  // Viewport Camera (Zoom & Pan)
  const [zoom, setZoom] = useState(0.75);
  const [pan, setPan] = useState({ x: 24, y: 24 });
  const isPanningRef = useRef(false);
  const panOriginRef = useRef({ startX: 0, startY: 0, panX: 0, panY: 0 });

  // Pin Hover / Focus / Tap Reveal State
  const [hoveredPinId, setHoveredPinId] = useState<string | null>(null);
  const [pinnedOpenPinId, setPinnedOpenPinId] = useState<string | null>(null);

  // Live Grid Calibrator Draft State + Draggable Floating Position
  const [calSizePx, setCalSizePx] = useState(60);
  const [calOffX, setCalOffX] = useState(0);
  const [calOffY, setCalOffY] = useState(0);
  const [calOpacity, setCalOpacity] = useState(0.38);
  const [calMeters, setCalMeters] = useState(1.5);
  const [calSaving, setCalSaving] = useState(false);

  const [calPos, setCalPos] = useState({ left: 16, top: 16 });
  const calPanelRef = useRef<HTMLDivElement | null>(null);
  const calHandleRef = useRef<HTMLButtonElement | null>(null);
  const calDragOffsetRef = useRef({ x: 0, y: 0 });
  const [calDragging, setCalDragging] = useState(false);

  // Selected Token / Map Vehicle / Structure (Wall/Door/Window) / Light Source
  const [selectedTokenId, setSelectedTokenId] = useState<string | null>(null);
  const [selectedMapVehicleId, setSelectedMapVehicleId] = useState<string | null>(null);
  const [selectedWallId, setSelectedWallId] = useState<string | null>(null);
  const [selectedLightId, setSelectedLightId] = useState<string | null>(null);
  const [deleteMapConfirmOpen, setDeleteMapConfirmOpen] = useState(false);

  // Door/Window Lock & Wall HP Creation Defaults + Directional Light Builder State
  const [newOpeningLocked, setNewOpeningLocked] = useState(false);
  const [newOpeningLockDc, setNewOpeningLockDc] = useState<string>('15');
  const [newWallCustomHpMax, setNewWallCustomHpMax] = useState<string>('');

  const [lightPresetType, setLightPresetType] = useState<MapLightType>('torch');
  const [lightLabelDraft, setLightLabelDraft] = useState('Tocha de Parede');
  const [lightShapeDraft, setLightShapeDraft] = useState<MapLightShape>('radial');
  const [lightBrightDraft, setLightBrightDraft] = useState<number>(4);
  const [lightDimDraft, setLightDimDraft] = useState<number>(6);
  const [lightConeAngleDraft, setLightConeAngleDraft] = useState<number>(60);
  const [lightBeamWidthDraft, setLightBeamWidthDraft] = useState<number>(1.2);
  const [lightColorDraft, setLightColorDraft] = useState<string>('#fbbf24');
  const [lightFocusOrigin, setLightFocusOrigin] = useState<PixelAnchorPoint | null>(null);
  const [aimingLightId, setAimingLightId] = useState<string | null>(null);
  const [draggingToken, setDraggingToken] = useState<{
    tokenId: string;
    previewX: number;
    previewY: number;
  } | null>(null);
  const [draggingVehicle, setDraggingVehicle] = useState<{
    mapVehicleId: string;
    previewX: number;
    previewY: number;
  } | null>(null);

  const [brushEnvId, setBrushEnvId] = useState<string>(
    stage2.environmentStates[0]?.id ?? ''
  );
  const [terrainBrushLevel, setTerrainBrushLevel] = useState<TerrainDifficultyLevel>(1);
  const [terrainCustomMult, setTerrainCustomMult] = useState<string>('');
  const [paintedCellsDraft, setPaintedCellsDraft] = useState<
    Array<{ cellX: number; cellY: number }>
  >([]);
  const [erasedWallIdsDraft, setErasedWallIdsDraft] = useState<string[]>([]);
  const [hoveredEraseWallId, setHoveredEraseWallId] = useState<string | null>(null);
  const isBrushingRef = useRef(false);
  const lastAutoFitKeyRef = useRef<string>('');

  const [wallAnchor, setWallAnchor] = useState<PixelAnchorPoint | null>(null);
  const [chainOriginAnchor, setChainOriginAnchor] = useState<PixelAnchorPoint | null>(null);
  const [hoverAnchor, setHoverAnchor] = useState<PixelAnchorPoint | null>(null);

  // Edge-Builder Construction Suite ("Jogos de Construção com Arestas")
  const [edgeBuildMode, setEdgeBuildMode] = useState<EdgeBuildShapeMode>('chain');
  const [edgeAngleStep, setEdgeAngleStep] = useState<EdgeAngleLockStep>(0);
  const [edgeSnapEdges, setEdgeSnapEdges] = useState<boolean>(true);
  const [edgeGridSnap, setEdgeGridSnap] = useState<EdgeGridSnapMode>('pixel');
  const [wallMovePenaltyMeters, setWallMovePenaltyMeters] = useState<number>(1.5);
  const [rectAutoRoomName, setRectAutoRoomName] = useState<string>('');
  const [undoWallBatches, setUndoWallBatches] = useState<string[][]>([]);

  // Room Area Builder (`define_room` — 2-click rectangle or multi-vertex polygon + Edit Room)
  const [roomShapeMode, setRoomShapeMode] = useState<'rect' | 'polygon'>('rect');
  const [roomDraftPoints, setRoomDraftPoints] = useState<MapRoomPoint[]>([]);
  const [newRoomModalPoints, setNewRoomModalPoints] = useState<MapRoomPoint[] | null>(null);
  const [editingRoomId, setEditingRoomId] = useState<string | null>(null);
  const [roomName, setRoomName] = useState('');
  const [roomDesc, setRoomDesc] = useState('');
  const [roomColor, setRoomColor] = useState('#d97706');
  const [roomScope, setRoomScope] = useState<'public' | 'gm_only'>('public');
  const [roomEnvId, setRoomEnvId] = useState('');
  const [roomSaveError, setRoomSaveError] = useState<string | null>(null);

  // Stage 4 Real-Time Map Pings & Teammate Token Drag Previews
  const [isPingMode, setIsPingMode] = useState(false);
  const [pingPullCamera, setPingPullCamera] = useState(false);
  const [activePings, setActivePings] = useState<MapPingBroadcastPayload[]>([]);
  const [remoteDrags, setRemoteDrags] = useState<
    Record<string, TokenDragPreviewBroadcastPayload>
  >({});
  const lastDragEmitTsRef = useRef<number>(0);

  const [macroRevealTargetUid, setMacroRevealTargetUid] = useState<string>('all');
  const [macroRevealRadius, setMacroRevealRadius] = useState<number>(16);

  const [placeCreatureId, setPlaceCreatureId] = useState<string>('');
  const [placingCreatureId, setPlacingCreatureId] = useState<string | null>(null);
  const [placingVehicleId, setPlacingVehicleId] = useState<string | null>(null);
  const [placementPreviewCell, setPlacementPreviewCell] = useState<{
    xCell: number;
    yCell: number;
  } | null>(null);
  const [moveError, setMoveError] = useState<string | null>(null);
  const [srStatusMessage, setSrStatusMessage] = useState('');

  // Modals: New Map (with Image Rotation Preview!) & New Pin
  const [newMapOpen, setNewMapOpen] = useState(false);
  const [nmName, setNmName] = useState('');
  const [nmType, setNmType] = useState<MapType>('tactical');
  const [nmSelectedFile, setNmSelectedFile] = useState<File | null>(null);
  const [nmPreviewLocalUrl, setNmPreviewLocalUrl] = useState<string | null>(null);
  const [nmRotateDeg, setNmRotateDeg] = useState<0 | 90 | 180 | 270>(0);
  const [nmAmbient, setNmAmbient] = useState<AmbientLightLevel>('bright');
  const [nmGridPx, setNmGridPx] = useState(60);
  const [nmSubmitting, setNmSubmitting] = useState(false);

  const [newPinCoords, setNewPinCoords] = useState<{
    xPct: number;
    yPct: number;
    pxX: number;
    pxY: number;
  } | null>(null);
  const [pinTitle, setPinTitle] = useState('');
  const [pinDesc, setPinDesc] = useState('');
  const [pinType, setPinType] = useState<MapPinType>('location');
  const [pinLinkedMapId, setPinLinkedMapId] = useState('');
  const [pinScope, setPinScope] = useState<VisibilityScope>('public');

  const toolbarRef = useRef<HTMLDivElement | null>(null);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const workerRef = useRef<Worker | null>(null);
  const workerReqIdRef = useRef(0);

  // Clean up object URL for import preview
  useEffect(() => {
    return () => {
      if (nmPreviewLocalUrl) URL.revokeObjectURL(nmPreviewLocalUrl);
    };
  }, [nmPreviewLocalUrl]);

  // Keep selectedMapId synced when active scene changes or first map is created
  useEffect(() => {
    if (selectedMapId && stage3.maps.some((m) => m.id === selectedMapId)) return;
    setSelectedMapId(stage3.activeSceneMapId ?? stage3.maps[0]?.id ?? null);
  }, [selectedMapId, stage3.activeSceneMapId, stage3.maps]);

  const currentMap: MapRecord | null = useMemo(
    () => stage3.maps.find((m) => m.id === selectedMapId) ?? stage3.maps[0] ?? null,
    [selectedMapId, stage3.maps]
  );

  // Sync calibration controls whenever switching maps
  useEffect(() => {
    if (!currentMap) return;
    setCalSizePx(currentMap.gridSizePx);
    setCalOffX(currentMap.gridOffsetXPx);
    setCalOffY(currentMap.gridOffsetYPx);
    setCalOpacity(currentMap.gridStyle.opacity);
    setCalMeters(currentMap.metersPerCell);
    setWallAnchor(null);
    setChainOriginAnchor(null);
    setHoverAnchor(null);
    setLightFocusOrigin(null);
    setAimingLightId(null);
    setSelectedWallId(null);
    setSelectedLightId(null);
    setUndoWallBatches([]);
    setMoveError(null);
    setPinnedOpenPinId(null);
    setPlacingCreatureId(null);
    setPlacementPreviewCell(null);
  }, [currentMap?.id]);

  // Reset edit tools safely whenever switching to Play Mode (`Modo Jogo`)
  const switchWorkspaceMode = useCallback((nextMode: MapWorkspaceMode) => {
    setWorkspaceMode(nextMode);
    if (nextMode === 'play') {
      setGmTool('select');
      setWallAnchor(null);
      setChainOriginAnchor(null);
      setHoverAnchor(null);
      setLightFocusOrigin(null);
      setPaintedCellsDraft([]);
    } else {
      setIsPingMode(false);
    }
  }, []);

  const handleUndoLastEdgeBatch = useCallback(async () => {
    if (!currentMap || undoWallBatches.length === 0) return;
    const lastIds = undoWallBatches[undoWallBatches.length - 1];
    if (!lastIds || lastIds.length === 0) return;
    setUndoWallBatches((prev) => prev.slice(0, -1));
    setWallAnchor(null);
    setChainOriginAnchor(null);
    await apiFetch(`/api/maps/${currentMap.id}/walls/delete-batch`, {
      method: 'POST',
      json: { wallIds: lastIds },
    });
    setSrStatusMessage('Última construção desfeita.');
    await onRefresh();
  }, [currentMap, undoWallBatches, onRefresh]);

  // Real-time Socket.IO Map Pings & Sanitized Teammate Drag Previews
  useEffect(() => {
    if (!socket) return;

    const onPinged = (ping: MapPingBroadcastPayload) => {
      if (ping.adventureId !== adventureId) return;
      setActivePings((prev) => [...prev.slice(-8), ping]);
      window.setTimeout(() => {
        setActivePings((prev) => prev.filter((p) => p.pingId !== ping.pingId));
      }, 3300);

      if (ping.focusCamera) {
        setSelectedMapId(ping.mapId);
        const targetMap = stage3.maps.find((m) => m.id === ping.mapId);
        const vp = viewportRef.current;
        if (targetMap && vp) {
          const targetWorldX = (ping.xPct / 100) * targetMap.widthPx;
          const targetWorldY = (ping.yPct / 100) * targetMap.heightPx;
          setPan({
            x: Math.round(vp.clientWidth / 2 - targetWorldX * zoom),
            y: Math.round(vp.clientHeight / 2 - targetWorldY * zoom),
          });
        }
      }
    };

    const onRemoteDrag = (drag: TokenDragPreviewBroadcastPayload) => {
      if (drag.adventureId !== adventureId) return;
      setRemoteDrags((prev) => {
        const next = { ...prev };
        if (!drag.active) {
          delete next[drag.tokenId];
        } else {
          next[drag.tokenId] = drag;
        }
        return next;
      });
    };

    socket.on('map:pinged', onPinged);
    socket.on('token:drag-previewed', onRemoteDrag);
    return () => {
      socket.off('map:pinged', onPinged);
      socket.off('token:drag-previewed', onRemoteDrag);
    };
  }, [socket, adventureId, stage3.maps, zoom]);

  // Fullscreen toggle + sync with native browser Fullscreen API & Escape key
  const toggleFullscreen = useCallback(async () => {
    const el = panelSectionRef.current;
    if (!isFullscreen) {
      setIsFullscreen(true);
      if (el?.requestFullscreen && !document.fullscreenElement) {
        try {
          await el.requestFullscreen();
        } catch {
          // CSS fixed full-viewport fallback remains active
        }
      }
    } else {
      setIsFullscreen(false);
      if (document.fullscreenElement && document.exitFullscreen) {
        try {
          await document.exitFullscreen();
        } catch {
          // Ignore
        }
      }
    }
  }, [isFullscreen]);

  useEffect(() => {
    const onFsChange = () => {
      if (!document.fullscreenElement && isFullscreen) {
        setIsFullscreen(false);
      }
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (
        isEditMode &&
        (ev.ctrlKey || ev.metaKey) &&
        ev.key.toLowerCase() === 'z' &&
        undoWallBatches.length > 0 &&
        !newMapOpen &&
        !newPinCoords &&
        !newRoomModalPoints &&
        !deleteMapConfirmOpen
      ) {
        ev.preventDefault();
        void handleUndoLastEdgeBatch();
        return;
      }

      if (ev.key === 'Enter' && !newRoomModalPoints && roomDraftPoints.length >= 3) {
        ev.preventDefault();
        setEditingRoomId(null);
        setRoomSaveError(null);
        setNewRoomModalPoints([...roomDraftPoints]);
        setRoomDraftPoints([]);
        setRoomName('');
        setRoomDesc('');
        return;
      }

      if (ev.key === 'Enter' && wallAnchor) {
        setWallAnchor(null);
        setChainOriginAnchor(null);
        setSrStatusMessage('Sequência de arestas finalizada.');
        return;
      }

      if (ev.key === 'Escape') {
        if (roomDraftPoints.length > 0) {
          setRoomDraftPoints([]);
          setSrStatusMessage('Traçado de cômodo cancelado.');
          return;
        }
        if (wallAnchor) {
          setWallAnchor(null);
          setChainOriginAnchor(null);
          setSrStatusMessage('Construção de aresta finalizada.');
          return;
        }
        if (isPingMode) {
          setIsPingMode(false);
          return;
        }
        if (placingCreatureId) {
          setPlacingCreatureId(null);
          setPlacementPreviewCell(null);
          return;
        }
        if (hoveredPinId || pinnedOpenPinId) {
          setHoveredPinId(null);
          setPinnedOpenPinId(null);
          return;
        }
        if (
          isFullscreen &&
          !document.fullscreenElement &&
          !newMapOpen &&
          !newPinCoords &&
          !newRoomModalPoints &&
          !deleteMapConfirmOpen
        ) {
          setIsFullscreen(false);
        }
      }
    };
    document.addEventListener('fullscreenchange', onFsChange);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('fullscreenchange', onFsChange);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [
    isFullscreen,
    isEditMode,
    undoWallBatches.length,
    handleUndoLastEdgeBatch,
    wallAnchor,
    roomDraftPoints,
    isPingMode,
    placingCreatureId,
    hoveredPinId,
    pinnedOpenPinId,
    newMapOpen,
    newPinCoords,
    newRoomModalPoints,
    deleteMapConfirmOpen,
  ]);

  // NON-PASSIVE WHEEL & TOUCHPAD PINCH LISTENER: prevents browser page zoom while zooming map!
  useEffect(() => {
    const vp = viewportRef.current;
    if (!vp || !currentMap) return;

    const onWheel = (ev: WheelEvent) => {
      ev.preventDefault();
      ev.stopPropagation();

      const rect = vp.getBoundingClientRect();
      const cursorX = ev.clientX - rect.left;
      const cursorY = ev.clientY - rect.top;

      setZoom((prevZoom) => {
        const delta = ev.ctrlKey
          ? -ev.deltaY * 0.008
          : ev.deltaY < 0
            ? 0.08
            : -0.08;
        const nextZoom = Math.max(
          0.2,
          Math.min(2.5, Number((prevZoom + delta).toFixed(2)))
        );
        if (nextZoom === prevZoom) return prevZoom;

        setPan((prevPan) => {
          const worldX = (cursorX - prevPan.x) / prevZoom;
          const worldY = (cursorY - prevPan.y) / prevZoom;
          return {
            x: Math.round(cursorX - worldX * nextZoom),
            y: Math.round(cursorY - worldY * nextZoom),
          };
        });
        return nextZoom;
      });
    };

    vp.addEventListener('wheel', onWheel, { passive: false });
    return () => vp.removeEventListener('wheel', onWheel);
  }, [currentMap?.id]);

  // Roving-tabindex fallback for `role="toolbar"` when native `focusgroup` is absent
  useEffect(() => {
    const bar = toolbarRef.current;
    if (!bar || 'focusGroup' in HTMLElement.prototype) return;

    const getButtons = () =>
      Array.from(bar.querySelectorAll<HTMLButtonElement>('button.rpg-tool-btn'));

    const initButtons = getButtons();
    initButtons.forEach((b, i) => {
      b.tabIndex = i === 0 ? 0 : -1;
    });

    const onFocusIn = (ev: FocusEvent) => {
      const target = ev.target as HTMLButtonElement;
      const items = getButtons();
      if (items.includes(target)) {
        items.forEach((b) => {
          b.tabIndex = b === target ? 0 : -1;
        });
      }
    };

    const onKeyDown = (ev: KeyboardEvent) => {
      const items = getButtons();
      if (items.length === 0) return;
      const idx = items.indexOf(document.activeElement as HTMLButtonElement);
      if (idx === -1) return;

      const rtl = getComputedStyle(bar).direction === 'rtl';
      let nextIdx = -1;
      if (ev.key === 'ArrowRight') {
        nextIdx = (idx + (rtl ? -1 : 1) + items.length) % items.length;
      } else if (ev.key === 'ArrowLeft') {
        nextIdx = (idx + (rtl ? 1 : -1) + items.length) % items.length;
      } else if (ev.key === 'Home') {
        nextIdx = 0;
      } else if (ev.key === 'End') {
        nextIdx = items.length - 1;
      }

      if (nextIdx !== -1) {
        ev.preventDefault();
        items.forEach((b, i) => {
          b.tabIndex = i === nextIdx ? 0 : -1;
        });
        items[nextIdx]?.focus();
      }
    };

    bar.addEventListener('focusin', onFocusIn);
    bar.addEventListener('keydown', onKeyDown);
    return () => {
      bar.removeEventListener('focusin', onFocusIn);
      bar.removeEventListener('keydown', onKeyDown);
    };
  }, [currentMap?.id, isEditMode]);

  // Dedicated WebWorker lifecycle for Raycasting & BFS Movement Reachability
  useEffect(() => {
    try {
      const w = new Worker(new URL('../../workers/vision.worker.ts', import.meta.url), {
        type: 'module',
      });
      workerRef.current = w;
      return () => {
        w.terminate();
        workerRef.current = null;
      };
    } catch {
      workerRef.current = null;
      return undefined;
    }
  }, []);

  const isCalibrating = isEditMode && gmTool === 'calibrate';
  const effectiveSizePx = isCalibrating ? calSizePx : (currentMap?.gridSizePx ?? 60);
  const effectiveOffX = isCalibrating ? calOffX : (currentMap?.gridOffsetXPx ?? 0);
  const effectiveOffY = isCalibrating ? calOffY : (currentMap?.gridOffsetYPx ?? 0);
  const effectiveGridCols = currentMap
    ? isCalibrating
      ? Math.max(4, Math.floor((currentMap.widthPx - effectiveOffX) / effectiveSizePx))
      : currentMap.gridCols
    : 24;
  const effectiveGridRows = currentMap
    ? isCalibrating
      ? Math.max(4, Math.floor((currentMap.heightPx - effectiveOffY) / effectiveSizePx))
      : currentMap.gridRows
    : 16;

  // Explicit crisp SVG grid line coordinates (immune to fractional scale sub-pixel clipping!)
  const gridVerticalXCoords = useMemo(() => {
    const arr: number[] = [];
    for (let c = 0; c <= effectiveGridCols; c++) {
      arr.push(effectiveOffX + c * effectiveSizePx);
    }
    return arr;
  }, [effectiveGridCols, effectiveOffX, effectiveSizePx]);

  const gridHorizontalYCoords = useMemo(() => {
    const arr: number[] = [];
    for (let r = 0; r <= effectiveGridRows; r++) {
      arr.push(effectiveOffY + r * effectiveSizePx);
    }
    return arr;
  }, [effectiveGridRows, effectiveOffY, effectiveSizePx]);

  const mapCellOverrides = currentMap ? (stage3.cellOverridesByMap[currentMap.id] ?? []) : [];
  const mapWalls = currentMap ? (stage3.wallsByMap[currentMap.id] ?? []) : [];
  const mapRooms = currentMap ? (stage3.roomsByMap?.[currentMap.id] ?? []) : [];
  const rawMapTokens = currentMap ? (stage3.tokensByMap[currentMap.id] ?? []) : [];
  const rawMapVehicles = currentMap ? (stage3.vehiclesByMap?.[currentMap.id] ?? []) : [];
  const mapLights = currentMap ? (stage3.lightsByMap[currentMap.id] ?? []) : [];

  const effectiveViewerUserId =
    !isGm ? currentUserId : auditUserId !== 'gm_all' ? auditUserId : null;

  const [visionStates, setVisionStates] = useState<Uint8Array | null>(null);
  const [reachableCells, setReachableCells] = useState<
    Array<{ cellX: number; cellY: number; distanceMeters: number }>
  >([]);

  const selectedToken = useMemo(
    () => rawMapTokens.find((t) => t.id === selectedTokenId) ?? null,
    [rawMapTokens, selectedTokenId]
  );

  const selectedMapVehicle = useMemo(
    () => rawMapVehicles.find((v) => v.id === selectedMapVehicleId) ?? null,
    [rawMapVehicles, selectedMapVehicleId]
  );

  const selectedWall = useMemo(
    () => mapWalls.find((w) => w.id === selectedWallId) ?? null,
    [mapWalls, selectedWallId]
  );

  const selectedLight = useMemo(
    () => mapLights.find((l) => l.id === selectedLightId) ?? null,
    [mapLights, selectedLightId]
  );

  // Compute 3-State Vision + Selected Token Movement Reachability
  useEffect(() => {
    if (!currentMap || currentMap.mapType !== 'tactical') {
      setVisionStates(null);
      setReachableCells([]);
      return;
    }

    const observers: VisibilityObserverInput[] = effectiveViewerUserId
      ? rawMapTokens
          .filter(
            (t) =>
              t.controllerUserId === effectiveViewerUserId ||
              t.ownerUserId === effectiveViewerUserId
          )
          .map((t) => ({
            xCell: t.xCell,
            yCell: t.yCell,
            sizeFootprint: t.sizeFootprint,
            normalMeters: t.senses.normalMeters ?? 18,
            infravisionMeters: t.senses.infravisionMeters ?? 0,
          }))
      : [];

    const visLights: VisibilityLightInput[] = [];
    for (const l of mapLights) {
      if (l.isActive && l.xCell !== null && l.yCell !== null) {
        visLights.push({
          xCell: l.xCell,
          yCell: l.yCell,
          brightRadiusCells: l.brightRadiusCells,
          dimRadiusCells: l.dimRadiusCells,
          shape: l.shape,
          directionDeg: l.directionDeg,
          coneAngleDeg: l.coneAngleDeg,
          beamWidthCells: l.beamWidthCells,
        });
      }
    }
    for (const t of rawMapTokens) {
      if (t.carryingLitTorch && !t.isHidden) {
        const half = t.sizeFootprint < 1 ? 0.25 : t.sizeFootprint / 2;
        visLights.push({
          xCell: t.xCell + half,
          yCell: t.yCell + half,
          brightRadiusCells: t.torchBrightMeters / Math.max(0.5, currentMap.metersPerCell),
          dimRadiusCells: t.torchDimMeters / Math.max(0.5, currentMap.metersPerCell),
        });
      }
    }

    const prevExplored = effectiveViewerUserId
      ? (stage3.exploredCellsByMapAndUser[currentMap.id]?.[effectiveViewerUserId] ?? [])
      : [];

    const selectedTokenPayload = selectedToken
      ? {
          token: {
            id: selectedToken.id,
            xCell: selectedToken.xCell,
            yCell: selectedToken.yCell,
            sizeFootprint: selectedToken.sizeFootprint,
            mountedOnTokenId: selectedToken.mountedOnTokenId,
          } satisfies MinimalTokenPlacement,
          maxMovementMeters: selectedToken.effectiveMovementMeters,
          otherTokens: rawMapTokens
            .filter((t) => t.id !== selectedToken.id && (!t.isHidden || isGm))
            .map((t) => ({
              id: t.id,
              xCell: t.xCell,
              yCell: t.yCell,
              sizeFootprint: t.sizeFootprint,
              mountedOnTokenId: t.mountedOnTokenId,
            })),
        }
      : selectedMapVehicle
        ? {
            token: {
              id: `__veh_${selectedMapVehicle.id}`,
              xCell: selectedMapVehicle.xCell,
              yCell: selectedMapVehicle.yCell,
              sizeFootprint: selectedMapVehicle.sizeFootprint,
              mountedOnTokenId: null,
            } satisfies MinimalTokenPlacement,
            maxMovementMeters: selectedMapVehicle.effectiveMovementMeters,
            otherTokens: rawMapTokens
              .filter(
                (t) =>
                  !selectedMapVehicle.pullerCreatureIds.includes(t.creatureId) &&
                  !selectedMapVehicle.passengerCreatureIds.includes(t.creatureId) &&
                  (!t.isHidden || isGm)
              )
              .map((t) => ({
                id: t.id,
                xCell: t.xCell,
                yCell: t.yCell,
                sizeFootprint: t.sizeFootprint,
                mountedOnTokenId: t.mountedOnTokenId,
              })),
          }
        : null;

    const runSync = () => {
      if (effectiveViewerUserId) {
        const vis = computeVisibilityGrid({
          gridCols: effectiveGridCols,
          gridRows: effectiveGridRows,
          metersPerCell: currentMap.metersPerCell,
          ambientLight: currentMap.ambientLight,
          observers,
          lights: visLights,
          cellOverrides: mapCellOverrides as MinimalCellOverride[],
          walls: mapWalls as MinimalWall[],
          previouslyExplored: prevExplored,
        });
        setVisionStates(vis.states);
      } else {
        setVisionStates(null);
      }

      if (selectedTokenPayload) {
        setReachableCells(
          computeReachableCells({
            gridCols: effectiveGridCols,
            gridRows: effectiveGridRows,
            metersPerCell: currentMap.metersPerCell,
            occupationMode: currentMap.occupationMode,
            token: selectedTokenPayload.token,
            maxMovementMeters: selectedTokenPayload.maxMovementMeters,
            cellOverrides: mapCellOverrides as MinimalCellOverride[],
            walls: mapWalls as MinimalWall[],
            otherTokens: selectedTokenPayload.otherTokens,
          })
        );
      } else {
        setReachableCells([]);
      }
    };

    const worker = workerRef.current;
    if (worker && effectiveGridCols * effectiveGridRows > 900 && effectiveViewerUserId) {
      const reqId = ++workerReqIdRef.current;
      const onMsg = (ev: MessageEvent<VisionWorkerResponse>) => {
        if (ev.data.requestId !== reqId) return;
        setVisionStates(ev.data.states);
        setReachableCells(ev.data.reachableCells);
      };
      worker.addEventListener('message', onMsg);
      const payload: VisionWorkerRequest = {
        requestId: reqId,
        gridCols: effectiveGridCols,
        gridRows: effectiveGridRows,
        metersPerCell: currentMap.metersPerCell,
        ambientLight: currentMap.ambientLight,
        occupationMode: currentMap.occupationMode,
        observers,
        lights: visLights,
        cellOverrides: mapCellOverrides as MinimalCellOverride[],
        walls: mapWalls as MinimalWall[],
        previouslyExplored: prevExplored,
        selectedToken: selectedTokenPayload,
      };
      worker.postMessage(payload);
      return () => worker.removeEventListener('message', onMsg);
    }

    runSync();
    return undefined;
  }, [
    currentMap,
    effectiveViewerUserId,
    effectiveGridCols,
    effectiveGridRows,
    rawMapTokens,
    mapLights,
    mapCellOverrides,
    mapWalls,
    selectedToken,
    selectedMapVehicle,
    stage3.exploredCellsByMapAndUser,
    isGm,
  ]);

  const displayedTokens = useMemo(() => {
    if (!currentMap || currentMap.mapType !== 'tactical') return [];
    if (!effectiveViewerUserId || !visionStates) return rawMapTokens;
    return rawMapTokens.filter((t) => {
      if (t.isHidden) return false;
      if (
        t.controllerUserId === effectiveViewerUserId ||
        t.ownerUserId === effectiveViewerUserId
      ) {
        return true;
      }
      return isTokenCurrentlyVisible(t, visionStates, effectiveGridCols, effectiveGridRows);
    });
  }, [
    currentMap,
    effectiveViewerUserId,
    visionStates,
    rawMapTokens,
    effectiveGridCols,
    effectiveGridRows,
  ]);

  const displayedMapVehicles = useMemo(() => {
    if (!currentMap || currentMap.mapType !== 'tactical') return [];
    if (!effectiveViewerUserId || !visionStates) return rawMapVehicles;
    return rawMapVehicles.filter((mv) => {
      if (mv.isHidden) return false;
      if (mv.helmUserId === effectiveViewerUserId) return true;
      return isTokenCurrentlyVisible(mv, visionStates, effectiveGridCols, effectiveGridRows);
    });
  }, [
    currentMap,
    effectiveViewerUserId,
    visionStates,
    rawMapVehicles,
    effectiveGridCols,
    effectiveGridRows,
  ]);

  const gpuLightPoints: GpuLightPoint[] = useMemo(() => {
    if (!currentMap || currentMap.mapType !== 'tactical') return [];
    const pts: GpuLightPoint[] = [];
    for (const l of mapLights) {
      if (!l.isActive || l.xCell === null || l.yCell === null) continue;
      const isSteady =
        l.lightType === 'headlight' ||
        l.lightType === 'lantern_bullseye' ||
        l.lightType === 'spotlight' ||
        l.lightType === 'beam' ||
        l.shape === 'beam';
      pts.push({
        xPx: effectiveOffX + l.xCell * effectiveSizePx,
        yPx: effectiveOffY + l.yCell * effectiveSizePx,
        brightPx: l.brightRadiusCells * effectiveSizePx,
        dimPx: l.dimRadiusCells * effectiveSizePx,
        colorHex: l.color,
        shape: l.shape,
        directionDeg: l.directionDeg,
        coneAngleDeg: l.coneAngleDeg,
        beamWidthPx: Math.max(8, l.beamWidthCells * effectiveSizePx),
        steadyBeam: isSteady,
      });
    }
    for (const t of rawMapTokens) {
      if (!t.carryingLitTorch || t.isHidden) continue;
      const half = t.sizeFootprint < 1 ? 0.25 : t.sizeFootprint / 2;
      const mpc = Math.max(0.5, currentMap.metersPerCell);
      pts.push({
        xPx: effectiveOffX + (t.xCell + half) * effectiveSizePx,
        yPx: effectiveOffY + (t.yCell + half) * effectiveSizePx,
        brightPx: (t.torchBrightMeters / mpc) * effectiveSizePx,
        dimPx: (t.torchDimMeters / mpc) * effectiveSizePx,
        colorHex: '#fbbf24',
        shape: 'radial',
        directionDeg: 0,
        coneAngleDeg: 360,
        beamWidthPx: effectiveSizePx,
        steadyBeam: false,
      });
    }
    return pts;
  }, [currentMap, mapLights, rawMapTokens, effectiveOffX, effectiveOffY, effectiveSizePx]);

  const activeWeatherKind: 'none' | 'snow' | 'mist' = useMemo(() => {
    const activeNames = stage2.environmentStates
      .filter((e) => e.isActive)
      .map((e) => e.name.toLowerCase())
      .join(' ');
    if (/frio|gelo|neve|congel/.test(activeNames)) return 'snow';
    if (/neblina|névoa|bruma/.test(activeNames)) return 'mist';
    return 'none';
  }, [stage2.environmentStates]);

  const reachableKeySet = useMemo(
    () => new Set(reachableCells.map((c) => `${c.cellX},${c.cellY}`)),
    [reachableCells]
  );

  const activeMacroShapes = useMemo(() => {
    if (!currentMap || currentMap.mapType !== 'macro') return [];
    const uid = effectiveViewerUserId;
    if (!uid) {
      const byU = stage3.macroKnowledgeByMapAndUser[currentMap.id] ?? {};
      return Object.values(byU).flat();
    }
    return stage3.macroKnowledgeByMapAndUser[currentMap.id]?.[uid] ?? [];
  }, [currentMap, effectiveViewerUserId, stage3.macroKnowledgeByMapAndUser]);

  const visiblePinsOnMap = useMemo(() => {
    if (!currentMap) return [];
    return stage3.pins.filter((p) => {
      if (p.mapId !== currentMap.id) return false;
      if (effectiveViewerUserId && isGm) {
        if (p.visibilityScope === 'gm_only') return false;
        if (
          p.visibilityScope === 'restricted' &&
          !p.grantedUserIds.includes(effectiveViewerUserId)
        ) {
          return false;
        }
        if (currentMap.mapType === 'macro') {
          const shapes =
            stage3.macroKnowledgeByMapAndUser[currentMap.id]?.[effectiveViewerUserId] ?? [];
          if (!isMacroPointRevealed(p.xPct, p.yPct, shapes)) return false;
        }
      }
      return true;
    });
  }, [currentMap, stage3.pins, effectiveViewerUserId, isGm, stage3.macroKnowledgeByMapAndUser]);

  const clientPointToWorld = useCallback(
    (clientX: number, clientY: number) => {
      const vp = viewportRef.current;
      if (!vp || !currentMap) return null;
      const rect = vp.getBoundingClientRect();
      const worldX = (clientX - rect.left - pan.x) / zoom;
      const worldY = (clientY - rect.top - pan.y) / zoom;
      const pxX = Math.max(0, Math.min(currentMap.widthPx, Math.round(worldX)));
      const pxY = Math.max(0, Math.min(currentMap.heightPx, Math.round(worldY)));
      const rawCellX = (worldX - effectiveOffX) / effectiveSizePx;
      const rawCellY = (worldY - effectiveOffY) / effectiveSizePx;
      const xPct = Math.max(0, Math.min(100, (pxX / currentMap.widthPx) * 100));
      const yPct = Math.max(0, Math.min(100, (pxY / currentMap.heightPx) * 100));
      return {
        worldX,
        worldY,
        pxX,
        pxY,
        rawCellX,
        rawCellY,
        cellX: Math.floor(rawCellX),
        cellY: Math.floor(rawCellY),
        xPct: Number(xPct.toFixed(6)),
        yPct: Number(yPct.toFixed(6)),
      };
    },
    [currentMap, pan.x, pan.y, zoom, effectiveOffX, effectiveOffY, effectiveSizePx]
  );

  const resolvePixelAnchor = useCallback(
    (clientX: number, clientY: number, shiftKey = false, altKey = false): PixelAnchorPoint | null => {
      const pt = clientPointToWorld(clientX, clientY);
      if (!pt || !currentMap) return null;

      let pxX = pt.pxX;
      let pxY = pt.pxY;
      let snappedToWall = false;
      let snapKind: AnchorSnapKind = 'none';
      const smartGuides: SmartGuideLine[] = [];

      const isWallOrFence = gmTool === 'draw_wall' || gmTool === 'draw_passable_wall';
      const effectiveShapeMode: EdgeBuildShapeMode = isWallOrFence ? edgeBuildMode : 'single';
      const effectiveAngleStep: EdgeAngleLockStep =
        effectiveShapeMode === 'rect'
          ? 0
          : edgeAngleStep > 0
            ? edgeAngleStep
            : shiftKey
              ? 45
              : 0;

      // 1. Optional Grid Point Alignment (`corner` or `half` cell) unless holding Alt
      if (
        !altKey &&
        currentMap.mapType === 'tactical' &&
        isSegmentDrawTool(gmTool) &&
        edgeGridSnap !== 'pixel'
      ) {
        const stepPx = edgeGridSnap === 'half' ? effectiveSizePx / 2 : effectiveSizePx;
        pxX = Math.max(
          0,
          Math.min(
            currentMap.widthPx,
            Number(
              (
                effectiveOffX +
                Math.round((pxX - effectiveOffX) / stepPx) * stepPx
              ).toFixed(2)
            )
          )
        );
        pxY = Math.max(
          0,
          Math.min(
            currentMap.heightPx,
            Number(
              (
                effectiveOffY +
                Math.round((pxY - effectiveOffY) / stepPx) * stepPx
              ).toFixed(2)
            )
          )
        );
        snapKind = 'grid';
      }

      // 2. Angle Lock (`90°`, `45°`, `30°`, `15°`, or Shift = `45°`)
      let lockedAngleRad: number | null = null;
      if (!altKey && wallAnchor && effectiveAngleStep > 0 && isSegmentDrawTool(gmTool)) {
        const dx = pxX - wallAnchor.pxX;
        const dy = pxY - wallAnchor.pxY;
        const dist = Math.hypot(dx, dy);
        if (dist > 0.5) {
          const stepRad = (effectiveAngleStep * Math.PI) / 180;
          lockedAngleRad = Math.round(Math.atan2(dy, dx) / stepRad) * stepRad;
          pxX = Math.max(
            0,
            Math.min(
              currentMap.widthPx,
              Number((wallAnchor.pxX + Math.cos(lockedAngleRad) * dist).toFixed(2))
            )
          );
          pxY = Math.max(
            0,
            Math.min(
              currentMap.heightPx,
              Number((wallAnchor.pxY + Math.sin(lockedAngleRad) * dist).toFixed(2))
            )
          );
        }
      }

      // 3. Magnetic Edge-Builder Connections: Close Polygon, Existing Vertices, Midpoints & T-Junction Edges!
      const useEdgeMagnet =
        !altKey &&
        currentMap.mapType === 'tactical' &&
        isSegmentDrawTool(gmTool) &&
        (edgeSnapEdges || gmTool === 'draw_door' || gmTool === 'draw_window');

      if (useEdgeMagnet) {
        const vertexTolPx = 10 / Math.max(0.2, zoom);
        const edgeTolPx = 8 / Math.max(0.2, zoom);

        // 3A. Close Polyline Room Loop (`⬡ Fechar Polígono`)
        if (
          wallAnchor &&
          chainOriginAnchor &&
          Math.hypot(
            wallAnchor.pxX - chainOriginAnchor.pxX,
            wallAnchor.pxY - chainOriginAnchor.pxY
          ) > 2 &&
          Math.hypot(pt.pxX - chainOriginAnchor.pxX, pt.pxY - chainOriginAnchor.pxY) <=
            vertexTolPx * 1.15
        ) {
          pxX = chainOriginAnchor.pxX;
          pxY = chainOriginAnchor.pxY;
          snapKind = 'close_loop';
          snappedToWall = true;
        }

        // 3B. Existing Wall Vertices (`◆ Vértice conectado`) & Midpoints (`▲ Meio da aresta`)
        if (snapKind !== 'close_loop' && edgeSnapEdges) {
          let bestVertDist = vertexTolPx;
          for (const w of mapWalls) {
            const wx1 = effectiveOffX + w.x1 * effectiveSizePx;
            const wy1 = effectiveOffY + w.y1 * effectiveSizePx;
            const wx2 = effectiveOffX + w.x2 * effectiveSizePx;
            const wy2 = effectiveOffY + w.y2 * effectiveSizePx;

            for (const [vx, vy] of [
              [wx1, wy1],
              [wx2, wy2],
            ] as const) {
              const d = Math.hypot(pt.pxX - vx, pt.pxY - vy);
              if (d <= bestVertDist) {
                bestVertDist = d;
                pxX = Number(vx.toFixed(2));
                pxY = Number(vy.toFixed(2));
                snapKind = 'vertex';
                snappedToWall = true;
              }
            }
          }

          if (snapKind !== 'vertex') {
            let bestMidDist = vertexTolPx * 0.82;
            for (const w of mapWalls) {
              const mx = effectiveOffX + ((w.x1 + w.x2) / 2) * effectiveSizePx;
              const my = effectiveOffY + ((w.y1 + w.y2) / 2) * effectiveSizePx;
              const d = Math.hypot(pt.pxX - mx, pt.pxY - my);
              if (d <= bestMidDist) {
                bestMidDist = d;
                pxX = Number(mx.toFixed(2));
                pxY = Number(my.toFixed(2));
                snapKind = 'midpoint';
                snappedToWall = true;
              }
            }
          }
        }

        // 3C. Existing Wall Edge Body / T-Junction Connection (`┬ Conectado na aresta`)
        if (snapKind !== 'close_loop' && snapKind !== 'vertex' && snapKind !== 'midpoint') {
          let bestEdgeDist = edgeTolPx;
          let bestProjX = pxX;
          let bestProjY = pxY;

          for (const w of mapWalls) {
            if (
              (gmTool === 'draw_door' || gmTool === 'draw_window') &&
              (w.isDoor || w.wallKind === 'door' || w.wallKind === 'window')
            ) {
              continue;
            }
            const wx1 = effectiveOffX + w.x1 * effectiveSizePx;
            const wy1 = effectiveOffY + w.y1 * effectiveSizePx;
            const wx2 = effectiveOffX + w.x2 * effectiveSizePx;
            const wy2 = effectiveOffY + w.y2 * effectiveSizePx;
            const dx = wx2 - wx1;
            const dy = wy2 - wy1;
            const lenSq = dx * dx + dy * dy;
            if (lenSq <= 1e-6) continue;

            // If locked to an angle from `wallAnchor`, compute exact ray-wall intersection first!
            if (wallAnchor && lockedAngleRad !== null) {
              const rx = Math.cos(lockedAngleRad);
              const ry = Math.sin(lockedAngleRad);
              const denom = rx * dy - ry * dx;
              if (Math.abs(denom) > 1e-6) {
                const u =
                  ((wx1 - wallAnchor.pxX) * ry - (wy1 - wallAnchor.pxY) * rx) / -denom;
                const tRay =
                  ((wx1 - wallAnchor.pxX) * dy - (wy1 - wallAnchor.pxY) * dx) / denom;
                if (u >= 0 && u <= 1 && tRay > 1) {
                  const ix = wallAnchor.pxX + rx * tRay;
                  const iy = wallAnchor.pxY + ry * tRay;
                  const dRayHit = Math.hypot(pt.pxX - ix, pt.pxY - iy);
                  if (dRayHit <= edgeTolPx * 1.4 && dRayHit <= bestEdgeDist * 1.4) {
                    bestEdgeDist = dRayHit;
                    bestProjX = Number(ix.toFixed(2));
                    bestProjY = Number(iy.toFixed(2));
                    snapKind = 'edge';
                    snappedToWall = true;
                    continue;
                  }
                }
              }
            }

            const t = Math.max(0, Math.min(1, ((pxX - wx1) * dx + (pxY - wy1) * dy) / lenSq));
            const projX = wx1 + t * dx;
            const projY = wy1 + t * dy;
            const dist = Math.hypot(pxX - projX, pxY - projY);
            if (dist <= bestEdgeDist) {
              bestEdgeDist = dist;
              bestProjX = Number(projX.toFixed(2));
              bestProjY = Number(projY.toFixed(2));
              snapKind = 'edge';
              snappedToWall = true;
            }
          }

          if (snapKind === 'edge') {
            pxX = bestProjX;
            pxY = bestProjY;
          }
        }

        // 3D. Orthogonal Smart Alignment Guides (aligns X or Y with nearby vertices!)
        if (snapKind === 'none' && edgeSnapEdges && lockedAngleRad === null) {
          const guideTolPx = 4.5 / Math.max(0.2, zoom);
          let bestGx: { vx: number; vy: number; d: number } | null = null;
          let bestGy: { vx: number; vy: number; d: number } | null = null;

          for (const w of mapWalls) {
            const pts = [
              [effectiveOffX + w.x1 * effectiveSizePx, effectiveOffY + w.y1 * effectiveSizePx],
              [effectiveOffX + w.x2 * effectiveSizePx, effectiveOffY + w.y2 * effectiveSizePx],
            ] as const;
            for (const [vx, vy] of pts) {
              const dx = Math.abs(pxX - vx);
              const dy = Math.abs(pxY - vy);
              if (dx <= guideTolPx && (!bestGx || dx < bestGx.d)) {
                bestGx = { vx, vy, d: dx };
              }
              if (dy <= guideTolPx && (!bestGy || dy < bestGy.d)) {
                bestGy = { vx, vy, d: dy };
              }
            }
          }

          if (bestGx) {
            pxX = Number(bestGx.vx.toFixed(2));
            smartGuides.push({ x1: pxX, y1: bestGx.vy, x2: pxX, y2: pxY });
          }
          if (bestGy) {
            pxY = Number(bestGy.vy.toFixed(2));
            smartGuides.push({ x1: bestGy.vx, y1: pxY, x2: pxX, y2: pxY });
          }
        }
      }

      return {
        pxX,
        pxY,
        exactCellX: Number(((pxX - effectiveOffX) / effectiveSizePx).toFixed(6)),
        exactCellY: Number(((pxY - effectiveOffY) / effectiveSizePx).toFixed(6)),
        xPct: Number(Math.max(0, Math.min(100, (pxX / currentMap.widthPx) * 100)).toFixed(6)),
        yPct: Number(Math.max(0, Math.min(100, (pxY / currentMap.heightPx) * 100)).toFixed(6)),
        snappedToWall,
        snapKind,
        smartGuides,
      };
    },
    [
      clientPointToWorld,
      currentMap,
      gmTool,
      edgeBuildMode,
      edgeAngleStep,
      edgeGridSnap,
      edgeSnapEdges,
      wallAnchor,
      chainOriginAnchor,
      zoom,
      mapWalls,
      effectiveOffX,
      effectiveOffY,
      effectiveSizePx,
    ]
  );

  const currentMapId = currentMap?.id ?? null;
  const currentMapWidth = currentMap?.widthPx ?? 0;
  const currentMapHeight = currentMap?.heightPx ?? 0;

  const fitMapToViewport = useCallback(() => {
    const vp = viewportRef.current;
    if (!vp || !currentMapId || !currentMapWidth || !currentMapHeight) return;
    const rect = vp.getBoundingClientRect();
    if (rect.width < 80 || rect.height < 80) return;
    const scaleX = (rect.width - 32) / currentMapWidth;
    const scaleY = (rect.height - 32) / currentMapHeight;
    const nextZoom = Math.max(0.2, Math.min(1.6, Math.min(scaleX, scaleY)));
    setZoom(Number(nextZoom.toFixed(2)));
    setPan({
      x: Math.round((rect.width - currentMapWidth * nextZoom) / 2),
      y: Math.round((rect.height - currentMapHeight * nextZoom) / 2),
    });
    setSrStatusMessage('Mapa ajustado à janela.');
  }, [currentMapId, currentMapWidth, currentMapHeight]);

  // Only auto-fit when switching map, rotating dimensions, or toggling fullscreen — NEVER on edits!
  useEffect(() => {
    if (!currentMapId || !currentMapWidth || !currentMapHeight) return;
    const fitKey = `${currentMapId}:${currentMapWidth}x${currentMapHeight}:${isFullscreen ? 'fs' : 'win'}`;
    if (lastAutoFitKeyRef.current === fitKey) return;
    lastAutoFitKeyRef.current = fitKey;
    const id = requestAnimationFrame(() => fitMapToViewport());
    return () => cancelAnimationFrame(id);
  }, [currentMapId, currentMapWidth, currentMapHeight, isFullscreen, fitMapToViewport]);

  const setZoomAnchoredCenter = useCallback((nextRaw: number) => {
    const vp = viewportRef.current;
    const clamped = Math.max(0.2, Math.min(2.5, Number(nextRaw.toFixed(2))));
    if (!vp) {
      setZoom(clamped);
      return;
    }
    const cx = vp.clientWidth / 2;
    const cy = vp.clientHeight / 2;
    setZoom((prevZoom) => {
      if (prevZoom === clamped) return prevZoom;
      setPan((prevPan) => {
        const wx = (cx - prevPan.x) / prevZoom;
        const wy = (cy - prevPan.y) / prevZoom;
        return {
          x: Math.round(cx - wx * clamped),
          y: Math.round(cy - wy * clamped),
        };
      });
      return clamped;
    });
  }, []);

  // --- API Actions ---
  async function handleCreateMap(e: React.FormEvent) {
    e.preventDefault();
    if (!nmName.trim()) return;
    setNmSubmitting(true);
    try {
      let uploadedUrl: string | null = null;
      if (nmSelectedFile) {
        uploadedUrl = await uploadMediaFile(
          nmSelectedFile,
          workspace.campaign.id,
          'map',
          nmRotateDeg
        );
      }

      const created = await apiFetch<{ id: string }>(`/api/adventures/${adventureId}/maps`, {
        method: 'POST',
        json: {
          name: nmName.trim(),
          mapType: nmType,
          imageUrl: uploadedUrl,
          gridSizePx: nmGridPx,
          ambientLight: nmAmbient,
          isActiveScene: true,
          visibilityScope: 'public',
        },
      });
      setNewMapOpen(false);
      setNmName('');
      setNmSelectedFile(null);
      if (nmPreviewLocalUrl) URL.revokeObjectURL(nmPreviewLocalUrl);
      setNmPreviewLocalUrl(null);
      setNmRotateDeg(0);
      await onRefresh();
      setSelectedMapId(created.id);
    } finally {
      setNmSubmitting(false);
    }
  }

  async function handleRotateCurrentMap(degrees: 90 | 180 | 270 = 90) {
    if (!currentMap || rotatingExistingMap) return;
    setRotatingExistingMap(true);
    try {
      await apiFetch(`/api/maps/${currentMap.id}/rotate`, {
        method: 'POST',
        json: { degrees },
      });
      setSrStatusMessage('Imagem do mapa rotacionada em 90 graus.');
      await onRefresh();
    } finally {
      setRotatingExistingMap(false);
    }
  }

  async function handleSaveCalibration() {
    if (!currentMap) return;
    setCalSaving(true);
    try {
      await apiFetch(`/api/maps/${currentMap.id}`, {
        method: 'PATCH',
        json: {
          gridSizePx: calSizePx,
          gridOffsetXPx: calOffX,
          gridOffsetYPx: calOffY,
          metersPerCell: calMeters,
          gridStyle: {
            ...currentMap.gridStyle,
            opacity: calOpacity,
          },
        },
      });
      setSrStatusMessage('Calibração do grid salva com sucesso.');
      await onRefresh();
    } finally {
      setCalSaving(false);
    }
  }

  async function handlePatchMapQuick(patch: Record<string, unknown>, msg?: string) {
    if (!currentMap) return;
    await apiFetch(`/api/maps/${currentMap.id}`, {
      method: 'PATCH',
      json: patch,
    });
    if (msg) setSrStatusMessage(msg);
    await onRefresh();
  }

  async function commitTokenMove(
    token: MapTokenRecord,
    xCell: number,
    yCell: number,
    altPressed = false
  ) {
    setMoveError(null);
    try {
      await apiFetch(`/api/tokens/${token.id}/move`, {
        method: 'PATCH',
        json: {
          xCell,
          yCell,
          gmOverride: isGm && (gmMoveOverride || altPressed),
        },
      });
      setSrStatusMessage(`${token.creatureName} movido no mapa.`);
      await onRefresh();
    } catch (err) {
      setMoveError(err instanceof Error ? err.message : 'Movimento bloqueado.');
    }
  }

  async function commitVehicleMove(
    mv: MapVehicleTokenRecord,
    xCell: number,
    yCell: number,
    altPressed = false
  ) {
    setMoveError(null);
    try {
      await apiFetch(`/api/map-vehicles/${mv.id}/move`, {
        method: 'PATCH',
        json: {
          xCell,
          yCell,
          gmOverride: isGm && (gmMoveOverride || altPressed),
        },
      });
      setSrStatusMessage(`${mv.vehicleName} movido no mapa.`);
      await onRefresh();
    } catch (err) {
      setMoveError(err instanceof Error ? err.message : 'Movimento de veículo bloqueado.');
    }
  }

  function findWallsNearGridPoint(rawCellX: number, rawCellY: number): string[] {
    // 14 screen-pixel hit tolerance converted into grid units so thin walls are easy to erase at any zoom
    const tolCells = Math.max(0.28, 14 / Math.max(12, effectiveSizePx * zoom));
    return mapWalls
      .filter((w) => distancePointToSegment(rawCellX, rawCellY, w.x1, w.y1, w.x2, w.y2) <= tolCells)
      .map((w) => w.id);
  }

  async function commitBrushCells(
    cells: Array<{ cellX: number; cellY: number }>,
    wallIdsToErase: string[] = []
  ) {
    if (!currentMap) return;
    const uniqueWalls = Array.from(new Set(wallIdsToErase));
    const uniqueCells = Array.from(
      new Map(cells.map((c) => [`${c.cellX},${c.cellY}`, c])).values()
    );

    const mode =
      gmTool === 'paint_block'
        ? 'block'
        : gmTool === 'paint_terrain'
          ? 'terrain'
          : gmTool === 'paint_env'
            ? 'environment'
            : 'clear';

    const ops: Array<Promise<unknown>> = [];

    if (mode === 'clear' && uniqueWalls.length > 0) {
      ops.push(
        apiFetch(`/api/maps/${currentMap.id}/walls/delete-batch`, {
          method: 'POST',
          json: { wallIds: uniqueWalls },
        })
      );
    }

    const parsedCustomMult =
      terrainCustomMult.trim() !== '' && Number.isFinite(Number(terrainCustomMult))
        ? Math.max(0.25, Math.min(10, Number(terrainCustomMult)))
        : null;

    // In clear mode, only send cells that actually have an override (or all cells in paint modes)
    const cellsToSubmit =
      mode === 'clear'
        ? uniqueCells.filter((c) =>
            mapCellOverrides.some((ov) => ov.cellX === c.cellX && ov.cellY === c.cellY)
          )
        : uniqueCells;

    if (cellsToSubmit.length > 0) {
      ops.push(
        apiFetch(`/api/maps/${currentMap.id}/cells/batch`, {
          method: 'POST',
          json: {
            cells: cellsToSubmit,
            mode,
            blocksLight: true,
            movementCostLevel: mode === 'terrain' ? terrainBrushLevel : undefined,
            customCostMultiplier: mode === 'terrain' ? parsedCustomMult : undefined,
            environmentStateId: mode === 'environment' ? (brushEnvId || null) : null,
          },
        })
      );
    }

    setPaintedCellsDraft([]);
    setErasedWallIdsDraft([]);
    setHoveredEraseWallId(null);

    if (ops.length > 0) {
      await Promise.all(ops);
      await onRefresh();
    }
  }

  // --- Map Canvas Pointer Handlers ---
  function handleViewportPointerDown(e: React.PointerEvent<HTMLDivElement>) {
    if (!currentMap) return;
    setPinnedOpenPinId(null);
    const pt = clientPointToWorld(e.clientX, e.clientY);
    if (!pt) return;

    if (e.button === 1) {
      e.preventDefault();
      isPanningRef.current = true;
      panOriginRef.current = { startX: e.clientX, startY: e.clientY, panX: pan.x, panY: pan.y };
      e.currentTarget.setPointerCapture(e.pointerId);
      return;
    }

    if (e.button !== 0) return;

    // INTERACTIVE LIGHT BEAM AIMING ON MAP (`🎯 Apontar no Mapa`)
    if (aimingLightId && currentMap.mapType === 'tactical') {
      const targetLight = mapLights.find((l) => l.id === aimingLightId);
      if (targetLight && targetLight.xCell !== null && targetLight.yCell !== null) {
        const ox = effectiveOffX + targetLight.xCell * effectiveSizePx;
        const oy = effectiveOffY + targetLight.yCell * effectiveSizePx;
        const dx = pt.pxX - ox;
        const dy = pt.pxY - oy;
        const deg =
          Math.hypot(dx, dy) > 1
            ? Math.round(((Math.atan2(dy, dx) * 180) / Math.PI + 360) % 360)
            : targetLight.directionDeg;
        void apiFetch(`/api/lights/${aimingLightId}`, {
          method: 'PATCH',
          json: {
            directionDeg: deg,
            shape: targetLight.shape === 'radial' ? 'cone' : targetLight.shape,
          },
        }).then(() => {
          setAimingLightId(null);
          setSrStatusMessage(`Foco de luz direcionado para ${deg}°.`);
          return onRefresh();
        });
        return;
      }
      setAimingLightId(null);
    }

    // REAL-TIME MAP PING BEACON (Click in Ping Mode OR Shift+Click in Play Mode!)
    if (
      socket &&
      (isPingMode ||
        (!isEditMode && e.shiftKey && !placingCreatureId && !placingVehicleId))
    ) {
      socket.emit('map:ping', {
        adventureId,
        mapId: currentMap.id,
        xPct: pt.xPct,
        yPct: pt.yPct,
        focusCamera: isGm && pingPullCamera,
      });
      setSrStatusMessage('Sinalizador enviado no mapa.');
      return;
    }

    // INTERACTIVE VEHICLE PLACEMENT CLICK ON GRID!
    if (placingVehicleId && currentMap.mapType === 'tactical') {
      const veh = (workspace.vehicles ?? []).find((v) => v.id === placingVehicleId);
      if (veh) {
        const span = veh.sizeCategory === 'medium' ? 1 : veh.sizeCategory === 'huge' || veh.sizeCategory === 'gargantuan' ? 3 : 2;
        if (
          pt.cellX >= 0 &&
          pt.cellX <= effectiveGridCols - span &&
          pt.cellY >= 0 &&
          pt.cellY <= effectiveGridRows - span
        ) {
          setMoveError(null);
          void apiFetch<{ id: string }>(`/api/maps/${currentMap.id}/vehicles`, {
            method: 'POST',
            json: {
              vehicleId: placingVehicleId,
              xCell: pt.cellX,
              yCell: pt.cellY,
              sizeFootprint: span,
            },
          })
            .then((res) => {
              setPlacingVehicleId(null);
              setPlacementPreviewCell(null);
              setSelectedTokenId(null);
              setSelectedMapVehicleId(res.id);
              setSrStatusMessage(`${veh.name} posicionado em (${pt.cellX}, ${pt.cellY}).`);
              return onRefresh();
            })
            .catch((err: unknown) => {
              setMoveError(
                err instanceof Error ? err.message : 'Não foi possível posicionar o veículo.'
              );
            });
          return;
        }
      }
    }

    // INTERACTIVE TOKEN PLACEMENT / REPOSITIONING CLICK ON GRID!
    if (placingCreatureId && currentMap.mapType === 'tactical') {
      const placingCreature = workspace.creatures.find((c) => c.id === placingCreatureId);
      if (placingCreature) {
        const fp = sizeCategoryToFootprint(placingCreature.sizeCategory);
        const span = fp < 1 ? 0.5 : Math.max(1, Math.round(fp));
        const rawX = fp < 1 ? Math.floor(pt.rawCellX * 2) / 2 : pt.cellX;
        const rawY = fp < 1 ? Math.floor(pt.rawCellY * 2) / 2 : pt.cellY;

        if (
          rawX >= 0 &&
          rawX <= effectiveGridCols - span &&
          rawY >= 0 &&
          rawY <= effectiveGridRows - span
        ) {
          setMoveError(null);
          void apiFetch<{ id: string }>(`/api/maps/${currentMap.id}/tokens`, {
            method: 'POST',
            json: {
              creatureId: placingCreatureId,
              xCell: rawX,
              yCell: rawY,
            },
          })
            .then((res) => {
              setPlacingCreatureId(null);
              setPlacementPreviewCell(null);
              setSelectedMapVehicleId(null);
              setSelectedTokenId(res.id);
              setSrStatusMessage(`${placingCreature.name} posicionado em (${rawX}, ${rawY}).`);
              return onRefresh();
            })
            .catch((err: unknown) => {
              setMoveError(
                err instanceof Error ? err.message : 'Não foi possível posicionar neste quadrante.'
              );
            });
          return;
        }
      }
    }

    // EDIT MODE ONLY TOOLS
    if (isEditMode) {
      if (
        currentMap.mapType === 'tactical' &&
        (gmTool === 'paint_block' ||
          gmTool === 'paint_terrain' ||
          gmTool === 'paint_env' ||
          gmTool === 'erase_cell')
      ) {
        const hitWalls =
          gmTool === 'erase_cell' ? findWallsNearGridPoint(pt.rawCellX, pt.rawCellY) : [];
        const inBounds =
          pt.cellX >= 0 &&
          pt.cellX < effectiveGridCols &&
          pt.cellY >= 0 &&
          pt.cellY < effectiveGridRows;

        if (inBounds || hitWalls.length > 0) {
          isBrushingRef.current = true;
          setPaintedCellsDraft(inBounds ? [{ cellX: pt.cellX, cellY: pt.cellY }] : []);
          setErasedWallIdsDraft(hitWalls);
          e.currentTarget.setPointerCapture(e.pointerId);
        }
        return;
      }

      if (currentMap.mapType === 'tactical' && gmTool === 'define_room') {
        const anchor = resolvePixelAnchor(e.clientX, e.clientY, e.shiftKey, e.altKey);
        if (!anchor) return;
        const clickPt: MapRoomPoint = {
          x: Number(anchor.exactCellX.toFixed(4)),
          y: Number(anchor.exactCellY.toFixed(4)),
        };

        if (roomShapeMode === 'rect') {
          if (roomDraftPoints.length === 0) {
            setMoveError(null);
            setRoomDraftPoints([clickPt]);
          } else {
            const p1 = roomDraftPoints[0]!;
            const minX = Math.min(p1.x, clickPt.x);
            const maxX = Math.max(p1.x, clickPt.x);
            const minY = Math.min(p1.y, clickPt.y);
            const maxY = Math.max(p1.y, clickPt.y);
            if (maxX - minX >= 0.25 && maxY - minY >= 0.25) {
              setMoveError(null);
              setRoomDraftPoints([]);
              setEditingRoomId(null);
              setRoomSaveError(null);
              setNewRoomModalPoints([
                { x: minX, y: minY },
                { x: maxX, y: minY },
                { x: maxX, y: maxY },
                { x: minX, y: maxY },
              ]);
              setRoomName('');
              setRoomDesc('');
            } else {
              setMoveError(
                'Clique em um canto oposto mais afastado do primeiro ponto para formar a área do cômodo.'
              );
            }
          }
        } else {
          const closeTolCells = Math.max(0.35, 16 / Math.max(12, effectiveSizePx * zoom));
          if (roomDraftPoints.length >= 3) {
            const first = roomDraftPoints[0]!;
            if (Math.hypot(clickPt.x - first.x, clickPt.y - first.y) <= closeTolCells) {
              setMoveError(null);
              setEditingRoomId(null);
              setRoomSaveError(null);
              setNewRoomModalPoints([...roomDraftPoints]);
              setRoomDraftPoints([]);
              setRoomName('');
              setRoomDesc('');
              return;
            }
          }
          setMoveError(null);
          setRoomDraftPoints((prev) => [...prev, clickPt]);
        }
        return;
      }

      if (currentMap.mapType === 'tactical' && isSegmentDrawTool(gmTool)) {
        const anchor = resolvePixelAnchor(e.clientX, e.clientY, e.shiftKey, e.altKey);
        if (!anchor) return;
        const isWallOrFence = gmTool === 'draw_wall' || gmTool === 'draw_passable_wall';
        const effectiveShapeMode: EdgeBuildShapeMode = isWallOrFence ? edgeBuildMode : 'single';
        const wallKind = toolToWallKind(gmTool);
        const customPenalty =
          wallKind === 'passable_wall' || wallKind === 'window'
            ? wallMovePenaltyMeters
            : 0;
        const parsedCustomHpMax =
          newWallCustomHpMax.trim() !== '' && Number.isFinite(Number(newWallCustomHpMax))
            ? Math.max(1, Math.round(Number(newWallCustomHpMax)))
            : undefined;
        const openingLocked =
          (wallKind === 'door' || wallKind === 'window') && newOpeningLocked;
        const openingDc =
          (wallKind === 'door' || wallKind === 'window') &&
          newOpeningLockDc.trim() !== '' &&
          Number.isFinite(Number(newOpeningLockDc))
            ? Math.max(1, Math.min(100, Math.round(Number(newOpeningLockDc))))
            : null;

        if (!wallAnchor) {
          setWallAnchor(anchor);
          setChainOriginAnchor(anchor);
          setHoverAnchor(anchor);
        } else {
          const dx = Math.abs(anchor.pxX - wallAnchor.pxX);
          const dy = Math.abs(anchor.pxY - wallAnchor.pxY);

          if (effectiveShapeMode === 'rect') {
            if (dx >= 2 && dy >= 2) {
              const x1 = wallAnchor.exactCellX;
              const y1 = wallAnchor.exactCellY;
              const x2 = anchor.exactCellX;
              const y2 = anchor.exactCellY;
              const autoRoomTitle = rectAutoRoomName.trim();
              void apiFetch<{ ok: boolean; wallIds: string[] }>(
                `/api/maps/${currentMap.id}/walls/batch`,
                {
                  method: 'POST',
                  json: {
                    segments: [
                      { wallKind, x1, y1, x2, y2: y1, hpMax: parsedCustomHpMax, movementPenaltyMeters: customPenalty },
                      { wallKind, x1: x2, y1, x2, y2, hpMax: parsedCustomHpMax, movementPenaltyMeters: customPenalty },
                      { wallKind, x1: x2, y1: y2, x2: x1, y2, movementPenaltyMeters: customPenalty },
                      { wallKind, x1, y1: y2, x2: x1, y2: y1, hpMax: parsedCustomHpMax, movementPenaltyMeters: customPenalty },
                    ],
                  },
                }
              ).then(async (res) => {
                if (res.wallIds?.length) {
                  setUndoWallBatches((prev) => [...prev.slice(-24), res.wallIds]);
                }
                if (autoRoomTitle) {
                  const minX = Math.min(x1, x2);
                  const maxX = Math.max(x1, x2);
                  const minY = Math.min(y1, y2);
                  const maxY = Math.max(y1, y2);
                  await apiFetch(`/api/maps/${currentMap.id}/rooms`, {
                    method: 'POST',
                    json: {
                      name: autoRoomTitle,
                      color: '#d97706',
                      visibilityScope: 'public',
                      polygonPoints: [
                        { x: minX, y: minY },
                        { x: maxX, y: minY },
                        { x: maxX, y: maxY },
                        { x: minX, y: maxY },
                      ],
                    },
                  });
                  setRectAutoRoomName('');
                }
                return onRefresh();
              });
            }
            setWallAnchor(null);
            setChainOriginAnchor(null);
            return;
          }

          if (Math.hypot(anchor.pxX - wallAnchor.pxX, anchor.pxY - wallAnchor.pxY) >= 1) {
            const closingLoop = anchor.snapKind === 'close_loop';
            const continueChain = effectiveShapeMode === 'chain' && !closingLoop;

            void apiFetch<{ id: string }>(`/api/maps/${currentMap.id}/walls`, {
              method: 'POST',
              json: {
                wallKind,
                x1: wallAnchor.exactCellX,
                y1: wallAnchor.exactCellY,
                x2: anchor.exactCellX,
                y2: anchor.exactCellY,
                blocksLight: wallKind === 'wall' || wallKind === 'door',
                blocksMovement: wallKind !== 'passable_wall',
                isDoor: wallKind === 'door',
                isOpen: false,
                isLocked: openingLocked,
                lockDc: openingLocked ? openingDc : null,
                hpMax: parsedCustomHpMax,
                movementPenaltyMeters: customPenalty,
              },
            }).then((res) => {
              if (res?.id) {
                setUndoWallBatches((prev) => [...prev.slice(-24), [res.id]]);
                setSelectedWallId(res.id);
              }
              return onRefresh();
            });

            if (continueChain) {
              setWallAnchor(anchor);
              setHoverAnchor(anchor);
            } else {
              setWallAnchor(null);
              setChainOriginAnchor(null);
            }
          } else {
            // Clicking the exact same anchor finishes a polyline chain cleanly
            setWallAnchor(null);
            setChainOriginAnchor(null);
          }
        }
        return;
      }

      if (currentMap.mapType === 'tactical' && gmTool === 'add_light') {
        const anchor = resolvePixelAnchor(e.clientX, e.clientY, e.shiftKey, e.altKey);
        if (!anchor) return;
        const safeBright = Math.max(0.5, lightBrightDraft);
        const safeDim = Math.max(safeBright, lightDimDraft);

        if (lightShapeDraft === 'radial') {
          void apiFetch<{ id: string }>(`/api/maps/${currentMap.id}/lights`, {
            method: 'POST',
            json: {
              label: lightLabelDraft.trim() || 'Fonte de Luz',
              lightType: lightPresetType,
              shape: 'radial',
              directionDeg: 0,
              coneAngleDeg: 360,
              beamWidthCells: lightBeamWidthDraft,
              xCell: anchor.exactCellX,
              yCell: anchor.exactCellY,
              brightRadiusCells: safeBright,
              dimRadiusCells: safeDim,
              color: lightColorDraft,
            },
          }).then((res) => {
            setSelectedTokenId(null);
            setSelectedMapVehicleId(null);
            setSelectedWallId(null);
            setSelectedLightId(res.id);
            return onRefresh();
          });
          return;
        }

        if (!lightFocusOrigin) {
          setLightFocusOrigin(anchor);
          setHoverAnchor(anchor);
          setSrStatusMessage('Foco da luz definido. Clique para onde o feixe/cone deve apontar.');
          return;
        }

        const dx = anchor.pxX - lightFocusOrigin.pxX;
        const dy = anchor.pxY - lightFocusOrigin.pxY;
        const deg =
          Math.hypot(dx, dy) > 1
            ? Math.round(((Math.atan2(dy, dx) * 180) / Math.PI + 360) % 360)
            : 0;
        const originToSave = lightFocusOrigin;
        setLightFocusOrigin(null);

        void apiFetch<{ id: string }>(`/api/maps/${currentMap.id}/lights`, {
          method: 'POST',
          json: {
            label: lightLabelDraft.trim() || 'Luz Direcional',
            lightType: lightPresetType,
            shape: lightShapeDraft,
            directionDeg: deg,
            coneAngleDeg: lightConeAngleDraft,
            beamWidthCells: lightBeamWidthDraft,
            xCell: originToSave.exactCellX,
            yCell: originToSave.exactCellY,
            brightRadiusCells: safeBright,
            dimRadiusCells: safeDim,
            color: lightColorDraft,
          },
        }).then((res) => {
          setSelectedTokenId(null);
          setSelectedMapVehicleId(null);
          setSelectedWallId(null);
          setSelectedLightId(res.id);
          return onRefresh();
        });
        return;
      }

      if (currentMap.mapType === 'macro' && gmTool === 'macro_reveal') {
        void apiFetch(`/api/maps/${currentMap.id}/macro-reveal`, {
          method: 'POST',
          json: {
            action: 'add',
            targetUserIds: macroRevealTargetUid === 'all' ? [] : [macroRevealTargetUid],
            shape: {
              kind: 'circle',
              xPct: pt.xPct,
              yPct: pt.yPct,
              radiusPct: macroRevealRadius,
            },
          },
        }).then(() => onRefresh());
        return;
      }

      if (gmTool === 'add_pin') {
        setNewPinCoords({
          xPct: pt.xPct,
          yPct: pt.yPct,
          pxX: pt.pxX,
          pxY: pt.pxY,
        });
        setPinTitle('');
        setPinDesc('');
        setPinType(currentMap.mapType === 'macro' ? 'portal' : 'location');
        return;
      }
    }

    // PLAY MODE (or Select tool in Edit Mode): Single-click/tap on reachable cell moves selected token or vehicle!
    if (
      currentMap.mapType === 'tactical' &&
      (!isEditMode || gmTool === 'select') &&
      selectedToken &&
      (isGm ||
        selectedToken.controllerUserId === currentUserId ||
        selectedToken.ownerUserId === currentUserId)
    ) {
      const targetKey = `${pt.cellX},${pt.cellY}`;
      if (reachableKeySet.has(targetKey) || (isGm && (gmMoveOverride || e.altKey))) {
        const destX =
          selectedToken.sizeFootprint < 1
            ? Math.floor(pt.rawCellX * 2) / 2
            : pt.cellX;
        const destY =
          selectedToken.sizeFootprint < 1
            ? Math.floor(pt.rawCellY * 2) / 2
            : pt.cellY;
        if (destX !== selectedToken.xCell || destY !== selectedToken.yCell) {
          void commitTokenMove(selectedToken, destX, destY, e.altKey);
          return;
        }
      }
    }

    if (
      currentMap.mapType === 'tactical' &&
      (!isEditMode || gmTool === 'select') &&
      selectedMapVehicle &&
      (isGm || selectedMapVehicle.helmUserId === currentUserId)
    ) {
      const targetKey = `${pt.cellX},${pt.cellY}`;
      if (reachableKeySet.has(targetKey) || (isGm && (gmMoveOverride || e.altKey))) {
        if (pt.cellX !== selectedMapVehicle.xCell || pt.cellY !== selectedMapVehicle.yCell) {
          void commitVehicleMove(selectedMapVehicle, pt.cellX, pt.cellY, e.altKey);
          return;
        }
      }
    }

    // GM (or Select tool in Edit Mode): Clicking directly on a Wall, Fence, Door or Window selects it to inspect HP / Lock / Break / Delete!
    if (
      isGm &&
      currentMap.mapType === 'tactical' &&
      (!isEditMode || gmTool === 'select')
    ) {
      const hitWallId = findWallsNearGridPoint(pt.rawCellX, pt.rawCellY)[0];
      if (hitWallId) {
        setSelectedTokenId(null);
        setSelectedMapVehicleId(null);
        setSelectedLightId(null);
        setSelectedWallId(hitWallId);
        return;
      }
    }

    // Pan 2D Map Surface
    isPanningRef.current = true;
    panOriginRef.current = { startX: e.clientX, startY: e.clientY, panX: pan.x, panY: pan.y };
    e.currentTarget.setPointerCapture(e.pointerId);
  }

  function handleViewportPointerMove(e: React.PointerEvent<HTMLDivElement>) {
    if (isPanningRef.current) {
      const dx = e.clientX - panOriginRef.current.startX;
      const dy = e.clientY - panOriginRef.current.startY;
      setPan({
        x: panOriginRef.current.panX + dx,
        y: panOriginRef.current.panY + dy,
      });
      return;
    }

    if ((placingCreatureId || placingVehicleId) && currentMap?.mapType === 'tactical') {
      const pt = clientPointToWorld(e.clientX, e.clientY);
      if (pt && placingVehicleId) {
        const veh = (workspace.vehicles ?? []).find((v) => v.id === placingVehicleId);
        if (veh) {
          const span =
            veh.sizeCategory === 'medium'
              ? 1
              : veh.sizeCategory === 'huge' || veh.sizeCategory === 'gargantuan'
                ? 3
                : 2;
          if (
            pt.cellX >= 0 &&
            pt.cellX <= effectiveGridCols - span &&
            pt.cellY >= 0 &&
            pt.cellY <= effectiveGridRows - span
          ) {
            setPlacementPreviewCell({ xCell: pt.cellX, yCell: pt.cellY });
          } else {
            setPlacementPreviewCell(null);
          }
        }
      } else if (pt && placingCreatureId) {
        const placingCreature = workspace.creatures.find((c) => c.id === placingCreatureId);
        if (placingCreature) {
          const fp = sizeCategoryToFootprint(placingCreature.sizeCategory);
          const span = fp < 1 ? 0.5 : Math.max(1, Math.round(fp));
          const rawX = fp < 1 ? Math.floor(pt.rawCellX * 2) / 2 : pt.cellX;
          const rawY = fp < 1 ? Math.floor(pt.rawCellY * 2) / 2 : pt.cellY;
          if (
            rawX >= 0 &&
            rawX <= effectiveGridCols - span &&
            rawY >= 0 &&
            rawY <= effectiveGridRows - span
          ) {
            setPlacementPreviewCell({ xCell: rawX, yCell: rawY });
          } else {
            setPlacementPreviewCell(null);
          }
        }
      }
    }

    if (isBrushingRef.current) {
      const pt = clientPointToWorld(e.clientX, e.clientY);
      if (pt) {
        if (
          pt.cellX >= 0 &&
          pt.cellX < effectiveGridCols &&
          pt.cellY >= 0 &&
          pt.cellY < effectiveGridRows
        ) {
          setPaintedCellsDraft((prev) => [...prev, { cellX: pt.cellX, cellY: pt.cellY }]);
        }
        if (gmTool === 'erase_cell') {
          const hitWalls = findWallsNearGridPoint(pt.rawCellX, pt.rawCellY);
          if (hitWalls.length > 0) {
            setErasedWallIdsDraft((prev) => [...prev, ...hitWalls]);
          }
        }
      }
      return;
    }

    // Live 1px-precise cursor anchor preview for walls, rooms, passable fences, doors, windows, pins, lights & macro fog!
    if (
      currentMap &&
      (Boolean(aimingLightId) ||
        (isEditMode &&
          (isSegmentDrawTool(gmTool) ||
            gmTool === 'define_room' ||
            gmTool === 'add_pin' ||
            gmTool === 'add_light' ||
            gmTool === 'macro_reveal')))
    ) {
      const nextAnchor = resolvePixelAnchor(e.clientX, e.clientY, e.shiftKey, e.altKey);
      setHoverAnchor(nextAnchor);
    } else if (hoverAnchor) {
      setHoverAnchor(null);
    }

    // Hover highlight on walls/doors/windows when Eraser (`Borracha`) is active
    if (isEditMode && gmTool === 'erase_cell' && currentMap?.mapType === 'tactical') {
      const pt = clientPointToWorld(e.clientX, e.clientY);
      if (pt) {
        const hit = findWallsNearGridPoint(pt.rawCellX, pt.rawCellY)[0] ?? null;
        setHoveredEraseWallId((prev) => (prev === hit ? prev : hit));
      }
    } else if (hoveredEraseWallId) {
      setHoveredEraseWallId(null);
    }

    if (draggingVehicle) {
      const pt = clientPointToWorld(e.clientX, e.clientY);
      if (!pt) return;
      setDraggingVehicle({
        mapVehicleId: draggingVehicle.mapVehicleId,
        previewX: pt.cellX,
        previewY: pt.cellY,
      });
    }

    if (draggingToken) {
      const pt = clientPointToWorld(e.clientX, e.clientY);
      if (!pt) return;
      const tok = rawMapTokens.find((t) => t.id === draggingToken.tokenId);
      if (!tok) return;
      const snapX = tok.sizeFootprint < 1 ? Math.floor(pt.rawCellX * 2) / 2 : pt.cellX;
      const snapY = tok.sizeFootprint < 1 ? Math.floor(pt.rawCellY * 2) / 2 : pt.cellY;
      setDraggingToken({ tokenId: tok.id, previewX: snapX, previewY: snapY });

      const now = performance.now();
      if (socket && currentMap && now - lastDragEmitTsRef.current >= 60) {
        lastDragEmitTsRef.current = now;
        socket.emit('token:drag-preview', {
          adventureId,
          mapId: currentMap.id,
          tokenId: tok.id,
          xCell: snapX,
          yCell: snapY,
          active: true,
        });
      }
    }
  }

  function handleViewportPointerUp(e: React.PointerEvent<HTMLDivElement>) {
    if (isPanningRef.current) {
      isPanningRef.current = false;
      return;
    }
    if (isBrushingRef.current) {
      isBrushingRef.current = false;
      void commitBrushCells(paintedCellsDraft, erasedWallIdsDraft);
      return;
    }
    if (draggingVehicle) {
      const mv = rawMapVehicles.find((v) => v.id === draggingVehicle.mapVehicleId);
      const { previewX, previewY } = draggingVehicle;
      setDraggingVehicle(null);
      if (mv && (previewX !== mv.xCell || previewY !== mv.yCell)) {
        void commitVehicleMove(mv, previewX, previewY, e.altKey);
      }
      return;
    }
    if (draggingToken) {
      const tok = rawMapTokens.find((t) => t.id === draggingToken.tokenId);
      const { previewX, previewY } = draggingToken;
      setDraggingToken(null);
      if (socket && currentMap) {
        socket.emit('token:drag-preview', {
          adventureId,
          mapId: currentMap.id,
          tokenId: draggingToken.tokenId,
          xCell: previewX,
          yCell: previewY,
          active: false,
        });
      }
      if (tok && (previewX !== tok.xCell || previewY !== tok.yCell)) {
        void commitTokenMove(tok, previewX, previewY, e.altKey);
      }
    }
  }

  function clampCalibratorPosition(nextLeft: number, nextTop: number) {
    const vp = viewportRef.current;
    const panel = calPanelRef.current;
    const maxL = vp && panel ? Math.max(8, vp.clientWidth - panel.offsetWidth - 8) : 520;
    const maxT = vp && panel ? Math.max(8, vp.clientHeight - panel.offsetHeight - 8) : 420;
    return {
      left: Math.max(8, Math.min(nextLeft, maxL)),
      top: Math.max(8, Math.min(nextTop, maxT)),
    };
  }

  const campaignPlayers = workspace.campaign.members.filter((m) => m.role === 'player');
  const placeableCreatures = useMemo(() => {
    const placedIds = new Set(rawMapTokens.map((t) => t.creatureId));
    return workspace.creatures
      .filter((c) => {
        if (c.kind === 'monster_template') return false;
        if (isGm) return true;
        if (c.ownerUserId !== currentUserId && c.controllerUserId !== currentUserId) {
          return false;
        }
        return !placedIds.has(c.id);
      })
      .map((c) => ({
        ...c,
        alreadyOnMap: placedIds.has(c.id),
      }))
      .sort((a, b) => Number(a.alreadyOnMap) - Number(b.alreadyOnMap));
  }, [workspace.creatures, rawMapTokens, isGm, currentUserId]);

  const placeableVehicles = useMemo(() => {
    const placedVIds = new Set(rawMapVehicles.map((mv) => mv.vehicleId));
    return (workspace.vehicles ?? [])
      .filter((v) => isGm || v.helmUserId === currentUserId)
      .map((v) => ({
        ...v,
        alreadyOnMap: placedVIds.has(v.id),
      }))
      .sort((a, b) => Number(a.alreadyOnMap) - Number(b.alreadyOnMap));
  }, [workspace.vehicles, rawMapVehicles, isGm, currentUserId]);

  const activePlacingCreature = useMemo(
    () =>
      placingCreatureId
        ? (workspace.creatures.find((c) => c.id === placingCreatureId) ?? null)
        : null,
    [placingCreatureId, workspace.creatures]
  );

  const renderTokenPlacementControl = () => {
    if (
      !currentMap ||
      currentMap.mapType !== 'tactical' ||
      (placeableCreatures.length === 0 && placeableVehicles.length === 0)
    ) {
      return null;
    }
    const defaultVal =
      placeableCreatures.length > 0
        ? placeableCreatures[0]!.id
        : `veh:${placeableVehicles[0]!.id}`;
    const validOptions = new Set([
      ...placeableCreatures.map((c) => c.id),
      ...placeableVehicles.map((v) => `veh:${v.id}`),
    ]);
    const targetVal =
      placeCreatureId && validOptions.has(placeCreatureId) ? placeCreatureId : defaultVal;
    const isVehChoice = targetVal.startsWith('veh:');
    const rawEntityId = isVehChoice ? targetVal.slice(4) : targetVal;
    const isCurrentlyPlacingThis = isVehChoice
      ? placingVehicleId === rawEntityId
      : placingCreatureId === rawEntityId;

    return (
      <div className="flex flex-wrap items-center gap-1.5">
        <select
          aria-label="Escolher criatura ou veículo para posicionar no mapa"
          value={targetVal}
          onChange={(e) => {
            const val = e.target.value;
            setPlaceCreatureId(val);
            if (placingCreatureId || placingVehicleId) {
              if (val.startsWith('veh:')) {
                setPlacingCreatureId(null);
                setPlacingVehicleId(val.slice(4));
              } else {
                setPlacingVehicleId(null);
                setPlacingCreatureId(val);
              }
            }
          }}
          className="px-2.5 py-1 rounded-lg border font-semibold"
          style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
        >
          {placeableCreatures.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name} ({c.kind.toUpperCase()}
              {c.alreadyOnMap ? ' • Reposicionar' : ''})
            </option>
          ))}
          {placeableVehicles.map((v) => (
            <option key={`veh:${v.id}`} value={`veh:${v.id}`}>
              {vehicleKindBadge(v.vehicleKind)}: {v.name}
              {v.alreadyOnMap ? ' • Reposicionar' : ''}
            </option>
          ))}
        </select>

        <button
          type="button"
          aria-pressed={isCurrentlyPlacingThis}
          onClick={() => {
            setMoveError(null);
            if (isCurrentlyPlacingThis) {
              setPlacingCreatureId(null);
              setPlacingVehicleId(null);
              setPlacementPreviewCell(null);
            } else if (isVehChoice) {
              setPlacingCreatureId(null);
              setPlacingVehicleId(rawEntityId);
            } else {
              setPlacingVehicleId(null);
              setPlacingCreatureId(rawEntityId);
            }
          }}
          className="px-3 py-1 rounded-lg font-bold cursor-pointer"
          style={{
            background: isCurrentlyPlacingThis ? 'var(--bg-elevated)' : 'var(--accent-amber)',
            color: isCurrentlyPlacingThis ? 'var(--accent-amber)' : 'var(--accent-amber-fg)',
            border: isCurrentlyPlacingThis
              ? '1px solid var(--accent-amber)'
              : '1px solid transparent',
          }}
        >
          {isCurrentlyPlacingThis ? 'Cancelar Posicionamento' : '📍 Escolher Posição no Mapa'}
        </button>
      </div>
    );
  };

  // Zoom-compensated line thickness so grid stays crisp at ANY window size or fullscreen zoom!
  const gridStrokeWidth = Math.max(
    1.15,
    Number(((isCalibrating ? 2.2 : 1.35) / Math.min(1, zoom)).toFixed(2))
  );
  const gridOpacity = isCalibrating
    ? Math.max(0.58, calOpacity)
    : Math.max(0.18, currentMap?.gridStyle.opacity ?? 0.34);

  // Counter-scale factor so Tactical Pins & Door toggles keep crisp readable proportions
  const pinInvScale = Math.max(0.65, Math.min(2.4, Number((1 / zoom).toFixed(2))));

  const renderPinMarker = (pin: MapPinViewRecord) => {
    const pxX = (pin.xPct / 100) * (currentMap?.widthPx ?? 1000);
    const pxY = (pin.yPct / 100) * (currentMap?.heightPx ?? 1000);
    const isCardOpen = hoveredPinId === pin.id || pinnedOpenPinId === pin.id;

    return (
      <div
        key={pin.id}
        onPointerDown={(e) => e.stopPropagation()}
        onPointerEnter={() => setHoveredPinId(pin.id)}
        onPointerLeave={() => setHoveredPinId((cur) => (cur === pin.id ? null : cur))}
        className="rpg-map-pin-wrap"
        style={{
          position: 'absolute',
          left: `${pxX}px`,
          top: `${pxY}px`,
          transform: `translate(-50%, -100%) scale(${pinInvScale})`,
          transformOrigin: '50% 100%',
          zIndex: isCardOpen ? 38 : 32,
        }}
      >
        {/* Hover / Focus / Tap Card matching RPG Desk Visual Identity */}
        {isCardOpen && (
          <div role="tooltip" className="rpg-map-pin-card flex flex-col gap-1.5 text-xs">
            <div className="flex items-center justify-between gap-2">
              <strong className="font-display text-xs tracking-wide whitespace-nowrap">
                {pin.title}
              </strong>
              {pin.visibilityScope === 'gm_only' && (
                <span
                  className="px-1.5 py-0.5 rounded text-[10px] font-bold"
                  style={{ background: 'var(--accent-amber-soft)', color: 'var(--accent-amber)' }}
                >
                  GM
                </span>
              )}
            </div>

            {pin.description && (
              <p className="m-0 text-[11px] leading-snug" style={{ color: 'var(--fg-secondary)' }}>
                {pin.description}
              </p>
            )}

            {(pin.linkedMapId || isEditMode) && (
              <div className="flex items-center justify-end gap-1.5 pt-1 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
                {pin.linkedMapId && (
                  <button
                    type="button"
                    onClick={() => setSelectedMapId(pin.linkedMapId)}
                    className="px-2 py-1 rounded-lg font-bold text-[11px] cursor-pointer"
                    style={{
                      background: 'var(--accent-amber)',
                      color: 'var(--accent-amber-fg)',
                    }}
                  >
                    Abrir Mapa
                  </button>
                )}

                {isEditMode && (
                  <button
                    type="button"
                    onClick={() =>
                      void apiFetch(`/api/pins/${pin.id}`, { method: 'DELETE' }).then(() =>
                        onRefresh()
                      )
                    }
                    aria-label={`Remover marcador ${pin.title}`}
                    className="px-2 py-1 rounded-lg border text-[11px] font-semibold flex items-center gap-1 cursor-pointer"
                    style={{
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--status-err)',
                      background: 'var(--bg-elevated)',
                    }}
                  >
                    <Trash2 size={11} aria-hidden="true" />
                    <span>Excluir</span>
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        {/* Clean Tactical Grimório Crest Pin Button */}
        <button
          type="button"
          aria-label={pin.title}
          onFocus={() => setHoveredPinId(pin.id)}
          onBlur={() => setHoveredPinId((cur) => (cur === pin.id ? null : cur))}
          onClick={() => {
            setPinnedOpenPinId((cur) => (cur === pin.id ? null : pin.id));
          }}
          className="rpg-map-pin-btn"
        >
          {renderPinGlyph(pin.pinType)}
        </button>
      </div>
    );
  };

  return (
    <section
      ref={panelSectionRef}
      className={
        isFullscreen
          ? 'fixed inset-0 z-50 w-dvw h-dvh p-3 sm:p-4 flex flex-col gap-2.5 text-xs overflow-hidden'
          : 'cq-panel rounded-2xl border p-3.5 md:p-4 flex flex-col gap-3 text-xs'
      }
      style={{
        background: 'var(--bg-surface)',
        borderColor: 'var(--border-subtle)',
      }}
    >
      <p role="status" aria-live="polite" className="sr-only">
        {srStatusMessage}
      </p>

      {/* ====================================================================
          1. TOP HEADER BAR: Map Selector + [Modo Jogo | Modo Edição] + Fullscreen
         ==================================================================== */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 shrink-0">
        <div className="flex flex-wrap items-center gap-2">
          <Compass size={16} style={{ color: 'var(--accent-amber)' }} aria-hidden="true" />
          <select
            aria-label="Selecionar mapa da aventura"
            value={currentMap?.id ?? ''}
            onChange={(e) => setSelectedMapId(e.target.value)}
            className="px-3 py-1.5 rounded-xl border font-semibold"
            style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
          >
            {stage3.maps.length === 0 ? (
              <option value="">Nenhum mapa criado ainda</option>
            ) : (
              stage3.maps.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.isActiveScene ? '★ ' : ''}
                  {m.mapType === 'macro' ? '[Macro] ' : '[Tático] '}
                  {m.name}
                </option>
              ))
            )}
          </select>

          {/* GM Dual Mode Switcher: MODO JOGO vs MODO EDIÇÃO */}
          {isGm && currentMap && (
            <div
              role="group"
              aria-label="Alternar entre Modo Jogo e Modo Edição do mapa"
              className="inline-flex rounded-xl border p-0.5"
              style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-strong)' }}
            >
              <button
                type="button"
                aria-pressed={workspaceMode === 'play'}
                onClick={() => switchWorkspaceMode('play')}
                className="px-3 py-1 rounded-lg font-bold flex items-center gap-1.5 cursor-pointer"
                style={{
                  background: workspaceMode === 'play' ? 'var(--accent-amber)' : 'transparent',
                  color:
                    workspaceMode === 'play' ? 'var(--accent-amber-fg)' : 'var(--fg-secondary)',
                }}
              >
                <Gamepad2 size={14} aria-hidden="true" />
                <span>Modo Jogo</span>
              </button>
              <button
                type="button"
                aria-pressed={workspaceMode === 'edit'}
                onClick={() => switchWorkspaceMode('edit')}
                className="px-3 py-1 rounded-lg font-bold flex items-center gap-1.5 cursor-pointer"
                style={{
                  background: workspaceMode === 'edit' ? 'var(--accent-amber)' : 'transparent',
                  color:
                    workspaceMode === 'edit' ? 'var(--accent-amber-fg)' : 'var(--fg-secondary)',
                }}
              >
                <Wrench size={14} aria-hidden="true" />
                <span>Modo Edição</span>
              </button>
            </div>
          )}

          {isGm && (
            <button
              type="button"
              onClick={() => setNewMapOpen(true)}
              className="px-3 py-1.5 rounded-xl border font-bold flex items-center gap-1 cursor-pointer"
              style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-strong)' }}
            >
              <Plus size={14} aria-hidden="true" />
              <span>Novo Mapa</span>
            </button>
          )}

          {isGm && currentMap && !currentMap.isActiveScene && (
            <button
              type="button"
              onClick={() =>
                void handlePatchMapQuick(
                  { isActiveScene: true },
                  `Cena ativa alterada para ${currentMap.name}.`
                )
              }
              className="px-2.5 py-1.5 rounded-xl border font-semibold cursor-pointer"
              style={{
                background: 'var(--accent-amber-soft)',
                borderColor: 'var(--accent-amber)',
                color: 'var(--accent-amber)',
              }}
            >
              Ativar p/ Mesa
            </button>
          )}

          {isGm && currentMap && (
            <button
              type="button"
              onClick={() => setDeleteMapConfirmOpen(true)}
              className="px-2.5 py-1.5 rounded-xl border font-semibold flex items-center gap-1 cursor-pointer"
              style={{
                background: 'var(--bg-elevated)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--status-err)',
              }}
              title="Excluir este mapa da aventura"
            >
              <Trash2 size={13} aria-hidden="true" />
              <span>Excluir Mapa</span>
            </button>
          )}
        </div>

        {/* Right Header Controls: Audit Vision + GPU + Fullscreen */}
        <div className="flex flex-wrap items-center gap-2">
          {isGm && currentMap && (
            <label className="flex items-center gap-1.5">
              <Eye size={14} style={{ color: 'var(--accent-amber)' }} aria-hidden="true" />
              <select
                aria-label="Auditar visão do mapa como jogador"
                value={auditUserId}
                onChange={(e) => setAuditUserId(e.target.value)}
                className="px-2.5 py-1.5 rounded-xl border font-semibold"
                style={{
                  background:
                    auditUserId !== 'gm_all'
                      ? 'var(--accent-amber-soft)'
                      : 'var(--bg-elevated)',
                  borderColor:
                    auditUserId !== 'gm_all' ? 'var(--accent-amber)' : 'var(--border-subtle)',
                }}
              >
                <option value="gm_all">Visão: Mestre</option>
                {campaignPlayers.map((pl) => (
                  <option key={pl.userId} value={pl.userId}>
                    Como: {pl.displayName}
                  </option>
                ))}
              </select>
            </label>
          )}

          {currentMap?.mapType === 'tactical' && (
            <button
              type="button"
              aria-pressed={gpuQuality === 'ultra'}
              onClick={() => setGpuQuality((q) => (q === 'ultra' ? 'eco' : 'ultra'))}
              className="rpg-tool-btn border"
              style={{ borderColor: 'var(--border-subtle)' }}
              title="Alternar entre iluminação/clima WebGL2 Ultra GPU e modo Leve"
            >
              <Sparkles size={13} aria-hidden="true" />
              <span>{gpuQuality === 'ultra' ? 'GPU Ultra' : 'Modo Leve'}</span>
            </button>
          )}

          {currentMap && (
            <button
              type="button"
              onClick={() => void toggleFullscreen()}
              className="px-3 py-1.5 rounded-xl border font-bold flex items-center gap-1.5 cursor-pointer"
              style={{
                background: isFullscreen ? 'var(--accent-amber)' : 'var(--bg-elevated)',
                borderColor: isFullscreen ? 'var(--accent-amber)' : 'var(--border-strong)',
                color: isFullscreen ? 'var(--accent-amber-fg)' : 'var(--fg-primary)',
              }}
            >
              {isFullscreen ? (
                <>
                  <Minimize size={14} aria-hidden="true" />
                  <span>Sair Tela Cheia</span>
                </>
              ) : (
                <>
                  <Maximize size={14} aria-hidden="true" />
                  <span>Tela Cheia</span>
                </>
              )}
            </button>
          )}
        </div>
      </div>

      {/* ====================================================================
          2A. MODO JOGO BAR (Clean Gameplay Controls Only!)
         ==================================================================== */}
      {currentMap && !isEditMode && (
        <div className="flex flex-wrap items-center justify-between gap-2 px-1 shrink-0">
          <div className="flex flex-wrap items-center gap-2">
            {isGm && currentMap.mapType === 'tactical' && (
              <>
                <label className="flex items-center gap-1.5">
                  <span style={{ color: 'var(--fg-muted)' }}>Luz da Cena:</span>
                  <select
                    value={currentMap.ambientLight}
                    onChange={(e) =>
                      void handlePatchMapQuick(
                        { ambientLight: e.target.value },
                        'Iluminação ambiente atualizada.'
                      )
                    }
                    className="px-2.5 py-1 rounded-lg border font-semibold"
                    style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
                  >
                    <option value="bright">☀️ Claro</option>
                    <option value="dim">🕯️ Penumbra</option>
                    <option value="dark">🌑 Escuridão (Tocha/Infravisão)</option>
                  </select>
                </label>

                <button
                  type="button"
                  aria-pressed={gmMoveOverride}
                  onClick={() => setGmMoveOverride((v) => !v)}
                  className="rpg-tool-btn border"
                  style={{ borderColor: 'var(--border-subtle)' }}
                  title="Mover qualquer token livremente durante a narração (ou segure Alt)"
                >
                  <ShieldAlert size={13} aria-hidden="true" />
                  <span>Mover Livre (GM)</span>
                </button>
              </>
            )}

            {!isGm && currentMap.mapType === 'tactical' && (
              <span style={{ color: 'var(--fg-muted)' }}>
                Selecione seu token p/ mover (ou use Sinalizar / Shift+Clique p/ apontar no mapa).
              </span>
            )}

            {/* Real-Time Map Beacon Ping Controls (Both GM & Players, Desktop & Mobile!) */}
            <button
              type="button"
              aria-pressed={isPingMode}
              onClick={() => setIsPingMode((v) => !v)}
              className="rpg-tool-btn border"
              style={{
                borderColor: isPingMode ? 'var(--accent-amber)' : 'var(--border-subtle)',
              }}
              title="Ativar modo Sinalizador (ou segure Shift + Clique no mapa para apontar um local p/ todos)"
            >
              <Radio size={13} aria-hidden="true" />
              <span>Sinalizar (Ping)</span>
            </button>

            {isGm && isPingMode && (
              <label className="inline-flex items-center gap-1.5 px-2 py-1 rounded-lg border cursor-pointer" style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-inset)' }}>
                <input
                  type="checkbox"
                  checked={pingPullCamera}
                  onChange={(e) => setPingPullCamera(e.target.checked)}
                />
                <span className="font-semibold">Focar câmera da mesa</span>
              </label>
            )}
          </div>

          {/* Place / Reposition Creature into Play by Clicking Target Square */}
          {renderTokenPlacementControl()}
        </div>
      )}

      {/* ====================================================================
          2B. MODO EDIÇÃO TOOLBAR (Environment & Map Preparation Tools Only!)
         ==================================================================== */}
      {currentMap && isEditMode && (
        <div className="flex flex-col gap-2 shrink-0">
          <div
            ref={toolbarRef}
            role="toolbar"
            {...({ focusgroup: 'toolbar wrap' } as Record<string, string>)}
            aria-label="Ferramentas de preparação e edição do mapa"
            aria-controls={`${uidPrefix}-map-viewport`}
            className="rpg-toolbar"
          >
            <div role="group" aria-label="Ferramentas de desenho e calibração">
              <button
                type="button"
                aria-pressed={gmTool === 'select'}
                onClick={() => {
                  setWallAnchor(null);
                  setGmTool('select');
                }}
                className="rpg-tool-btn"
                title="Selecionar e testar tokens"
              >
                <MousePointer size={13} aria-hidden="true" />
                <span>Selecionar</span>
              </button>

              {currentMap.mapType === 'tactical' && (
                <>
                  <button
                    type="button"
                    aria-pressed={gmTool === 'calibrate'}
                    onClick={() => {
                      setWallAnchor(null);
                      setGmTool((t) => (t === 'calibrate' ? 'select' : 'calibrate'));
                    }}
                    className="rpg-tool-btn"
                    title="Calibrar tamanho e alinhamento X/Y do grid"
                  >
                    <Grid size={13} aria-hidden="true" />
                    <span>Calibrar Grid</span>
                  </button>

                  <button
                    type="button"
                    aria-pressed={gmTool === 'paint_block'}
                    onClick={() => {
                      setWallAnchor(null);
                      setRoomDraftPoints([]);
                      setGmTool('paint_block');
                    }}
                    className="rpg-tool-btn"
                    title="Pintar quadrantes inteiros bloqueados"
                  >
                    <Paintbrush size={13} aria-hidden="true" />
                    <span>Pincel Bloqueio</span>
                  </button>

                  <button
                    type="button"
                    aria-pressed={gmTool === 'paint_terrain'}
                    onClick={() => {
                      setWallAnchor(null);
                      setRoomDraftPoints([]);
                      setGmTool('paint_terrain');
                    }}
                    className="rpg-tool-btn"
                    title="Definir nível de dificuldade de locomoção nas células (-1 Calçada 0.75x, 0 Padrão, +1 Lama 2x, +2 Lamaçal 3x)"
                  >
                    <Footprints size={13} aria-hidden="true" />
                    <span>Terreno (Locomoção)</span>
                  </button>

                  <button
                    type="button"
                    aria-pressed={gmTool === 'paint_env'}
                    onClick={() => {
                      setWallAnchor(null);
                      setRoomDraftPoints([]);
                      setGmTool('paint_env');
                    }}
                    className="rpg-tool-btn"
                    title="Pintar zona ambiental nas células"
                  >
                    <Layers size={13} aria-hidden="true" />
                    <span>Zona Clima</span>
                  </button>

                  <button
                    type="button"
                    aria-pressed={gmTool === 'define_room'}
                    onClick={() => {
                      setWallAnchor(null);
                      setRoomDraftPoints([]);
                      setGmTool('define_room');
                    }}
                    className="rpg-tool-btn"
                    title="Gerenciar cômodos do mapa (os personagens ganham tag automática do cômodo atual durante a aventura)"
                  >
                    <Home size={13} aria-hidden="true" />
                    <span>Cômodos ({mapRooms.length})</span>
                  </button>

                  <button
                    type="button"
                    aria-pressed={gmTool === 'erase_cell'}
                    onClick={() => {
                      setWallAnchor(null);
                      setRoomDraftPoints([]);
                      setGmTool('erase_cell');
                    }}
                    className="rpg-tool-btn"
                    title="Apagar células bloqueadas, terreno, paredes, cercas, portas ou janelas"
                  >
                    <Eraser size={13} aria-hidden="true" />
                    <span>Borracha</span>
                  </button>

                  <button
                    type="button"
                    aria-pressed={gmTool === 'draw_wall'}
                    onClick={() => {
                      setWallAnchor(null);
                      setRoomDraftPoints([]);
                      setGmTool('draw_wall');
                    }}
                    className="rpg-tool-btn"
                    title="Desenhar parede bloqueante (bloqueia movimento e visão/luz — precisão pixel a pixel)"
                  >
                    <WallSolidGlyph />
                    <span>Parede Bloqueante</span>
                  </button>

                  <button
                    type="button"
                    aria-pressed={gmTool === 'draw_passable_wall'}
                    onClick={() => {
                      setWallAnchor(null);
                      setRoomDraftPoints([]);
                      setWallMovePenaltyMeters(defaultWallMovementPenaltyMeters('passable_wall'));
                      setGmTool('draw_passable_wall');
                    }}
                    className="rpg-tool-btn"
                    title="Desenhar parede atravessável (ex: cerca/mureta — adiciona dificuldade extra de travessia ao pular)"
                  >
                    <FencePassableGlyph />
                    <span>Parede Atravessável</span>
                  </button>

                  <button
                    type="button"
                    aria-pressed={gmTool === 'draw_door'}
                    onClick={() => {
                      setWallAnchor(null);
                      setRoomDraftPoints([]);
                      setGmTool('draw_door');
                    }}
                    className="rpg-tool-btn"
                    title="Adicionar porta interativa (substitui ou divide a parede em partes menores automaticamente)"
                  >
                    <DoorClosed size={13} aria-hidden="true" />
                    <span>Porta</span>
                  </button>

                  <button
                    type="button"
                    aria-pressed={gmTool === 'draw_window'}
                    onClick={() => {
                      setWallAnchor(null);
                      setRoomDraftPoints([]);
                      setWallMovePenaltyMeters(defaultWallMovementPenaltyMeters('window'));
                      setGmTool('draw_window');
                    }}
                    className="rpg-tool-btn"
                    title="Adicionar janela (divide a parede automaticamente e exige custo maior de travessia que uma porta)"
                  >
                    <WindowPaneGlyph />
                    <span>Janela</span>
                  </button>

                  <button
                    type="button"
                    aria-pressed={gmTool === 'add_light'}
                    onClick={() => {
                      setWallAnchor(null);
                      setGmTool('add_light');
                    }}
                    className="rpg-tool-btn"
                    title="Posicionar braseiro ou luz fixa em qualquer píxel"
                  >
                    <Flame size={13} aria-hidden="true" />
                    <span>Luz Fixa</span>
                  </button>
                </>
              )}

              {currentMap.mapType === 'macro' && (
                <button
                  type="button"
                  aria-pressed={gmTool === 'macro_reveal'}
                  onClick={() => {
                    setWallAnchor(null);
                    setGmTool('macro_reveal');
                  }}
                  className="rpg-tool-btn"
                  title="Revelar região do Mapa Macro por jogador"
                >
                  <Sun size={13} aria-hidden="true" />
                  <span>Revelar Névoa</span>
                </button>
              )}

              <button
                type="button"
                aria-pressed={gmTool === 'add_pin'}
                onClick={() => {
                  setWallAnchor(null);
                  setGmTool('add_pin');
                }}
                className="rpg-tool-btn"
                title="Posicionar marcador ou portal com fixação por píxel"
              >
                <MapPin size={13} aria-hidden="true" />
                <span>Novo Pino</span>
              </button>
            </div>

            <span role="separator" aria-orientation="vertical" />

            <div role="group" aria-label="Imagem e regras estruturais do mapa">
              <button
                type="button"
                onClick={() => void handleRotateCurrentMap(90)}
                aria-disabled={rotatingExistingMap}
                className="rpg-tool-btn"
                title="Girar a imagem do mapa em +90°"
              >
                <RotateCw size={13} aria-hidden="true" />
                <span>{rotatingExistingMap ? 'Girando...' : 'Girar +90°'}</span>
              </button>

              {currentMap.mapType === 'tactical' && (
                <>
                  <button
                    type="button"
                    aria-pressed={currentMap.gridStyle.visible}
                    onClick={() =>
                      void handlePatchMapQuick(
                        {
                          gridStyle: {
                            ...currentMap.gridStyle,
                            visible: !currentMap.gridStyle.visible,
                          },
                        },
                        'Visibilidade do grid atualizada.'
                      )
                    }
                    className="rpg-tool-btn"
                    title="Mostrar ou ocultar as linhas do grid"
                  >
                    <Grid size={13} aria-hidden="true" />
                    <span>Exibir Grid</span>
                  </button>

                  <button
                    type="button"
                    aria-pressed={currentMap.occupationMode === 'blocked'}
                    onClick={() =>
                      void handlePatchMapQuick(
                        {
                          occupationMode:
                            currentMap.occupationMode === 'blocked' ? 'free' : 'blocked',
                        },
                        'Regra de ocupação de célula atualizada.'
                      )
                    }
                    className="rpg-tool-btn"
                    title="Alternar ocupação de célula (Bloqueada vs Livre)"
                  >
                    <Lock size={13} aria-hidden="true" />
                    <span>Ocup. Bloqueada</span>
                  </button>
                </>
              )}
            </div>
          </div>

          {/* Contextual Edit Options Strip */}
          <div className="flex flex-wrap items-center justify-between gap-2 px-1">
            <span style={{ color: 'var(--accent-amber)' }}>
              🛠️ <strong>Modo Edição ativo:</strong> quadrantes bloqueados em vermelho ficam visíveis apenas aqui (ocultos no Modo Jogo).
            </span>

            {renderTokenPlacementControl()}

            {currentMap.mapType === 'tactical' && gmTool === 'paint_terrain' && (
              <div
                className="w-full rounded-xl border p-2 flex flex-wrap items-center justify-between gap-2"
                style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
              >
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="font-semibold" style={{ color: 'var(--fg-secondary)' }}>
                    🥾 Dificuldade de Locomoção:
                  </span>
                  {(
                    [
                      [-1, '🛣️ -1 Calçada / Estrada (0.75× — Favorece)'],
                      [0, '⬜ 0 Padrão (1.0×)'],
                      [1, '🌧️ +1 Lama / Difícil (2.0×)'],
                      [2, '🪨 +2 Lamaçal / Muito Difícil (3.0×)'],
                    ] as Array<[TerrainDifficultyLevel, string]>
                  ).map(([lvl, label]) => (
                    <button
                      key={lvl}
                      type="button"
                      aria-pressed={terrainBrushLevel === lvl && !terrainCustomMult.trim()}
                      onClick={() => {
                        setTerrainBrushLevel(lvl);
                        setTerrainCustomMult('');
                      }}
                      className="px-2.5 py-1 rounded-lg border font-semibold cursor-pointer"
                      style={{
                        background:
                          terrainBrushLevel === lvl && !terrainCustomMult.trim()
                            ? 'var(--accent-amber)'
                            : 'var(--bg-inset)',
                        color:
                          terrainBrushLevel === lvl && !terrainCustomMult.trim()
                            ? 'var(--accent-amber-fg)'
                            : 'var(--fg-primary)',
                        borderColor:
                          terrainBrushLevel === lvl && !terrainCustomMult.trim()
                            ? 'var(--accent-amber)'
                            : 'var(--border-subtle)',
                      }}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                <label className="flex items-center gap-1.5">
                  <span style={{ color: 'var(--fg-muted)' }}>Multiplicador livre:</span>
                  <input
                    type="number"
                    min={0.25}
                    max={10}
                    step={0.25}
                    placeholder="Ex: 1.5"
                    value={terrainCustomMult}
                    onChange={(e) => setTerrainCustomMult(e.target.value)}
                    className="w-20 px-2 py-1 rounded-lg border font-mono-tabular"
                    style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
                  />
                </label>
              </div>
            )}

            {currentMap.mapType === 'tactical' && gmTool === 'define_room' && (
              <div
                className="w-full rounded-xl border p-2.5 flex flex-col gap-2"
                style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold">🏛️ Demarcar Cômodo:</span>
                    <div
                      role="group"
                      aria-label="Formato do cômodo"
                      className="inline-flex rounded-lg border p-0.5"
                      style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
                    >
                      <button
                        type="button"
                        aria-pressed={roomShapeMode === 'rect'}
                        onClick={() => {
                          setRoomDraftPoints([]);
                          setRoomShapeMode('rect');
                        }}
                        className="px-2.5 py-1 rounded-md font-semibold cursor-pointer"
                        style={{
                          background: roomShapeMode === 'rect' ? 'var(--accent-amber)' : 'transparent',
                          color: roomShapeMode === 'rect' ? 'var(--accent-amber-fg)' : 'var(--fg-secondary)',
                        }}
                      >
                        Retângulo (2 cliques)
                      </button>
                      <button
                        type="button"
                        aria-pressed={roomShapeMode === 'polygon'}
                        onClick={() => {
                          setRoomDraftPoints([]);
                          setRoomShapeMode('polygon');
                        }}
                        className="px-2.5 py-1 rounded-md font-semibold cursor-pointer"
                        style={{
                          background: roomShapeMode === 'polygon' ? 'var(--accent-amber)' : 'transparent',
                          color: roomShapeMode === 'polygon' ? 'var(--accent-amber-fg)' : 'var(--fg-secondary)',
                        }}
                      >
                        Polígono Livre
                      </button>
                    </div>
                    <span style={{ color: 'var(--fg-muted)' }}>
                      {roomShapeMode === 'rect'
                        ? roomDraftPoints.length === 0
                          ? 'Clique no 1º canto do cômodo no mapa.'
                          : 'Clique no canto oposto para nomear o cômodo.'
                        : `Vértices: ${roomDraftPoints.length} (clique no 1º ponto ou Concluir com 3+ vértices).`}
                    </span>
                  </div>

                  <div className="flex items-center gap-1.5">
                    {roomShapeMode === 'polygon' && roomDraftPoints.length >= 3 && (
                      <button
                        type="button"
                        onClick={() => {
                          setEditingRoomId(null);
                          setRoomSaveError(null);
                          setNewRoomModalPoints([...roomDraftPoints]);
                          setRoomDraftPoints([]);
                          setRoomName('');
                          setRoomDesc('');
                        }}
                        className="px-2.5 py-1 rounded-lg font-bold cursor-pointer"
                        style={{ background: 'var(--accent-amber)', color: 'var(--accent-amber-fg)' }}
                      >
                        Concluir Cômodo (Enter)
                      </button>
                    )}
                    {roomDraftPoints.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setRoomDraftPoints([])}
                        className="px-2.5 py-1 rounded-lg border cursor-pointer"
                        style={{ borderColor: 'var(--border-subtle)' }}
                      >
                        Cancelar Traçado
                      </button>
                    )}
                  </div>
                </div>

                {mapRooms.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
                    <span style={{ color: 'var(--fg-muted)' }}>Cômodos neste mapa (clique p/ editar):</span>
                    {mapRooms.map((rm: MapRoomRecord) => (
                      <span
                        key={rm.id}
                        className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full border font-semibold"
                        style={{
                          borderColor: rm.color,
                          background: 'var(--bg-surface)',
                        }}
                      >
                        <button
                          type="button"
                          onClick={() => {
                            setEditingRoomId(rm.id);
                            setRoomSaveError(null);
                            setRoomName(rm.name);
                            setRoomDesc(rm.description ?? '');
                            setRoomColor(rm.color || '#d97706');
                            setRoomScope(rm.visibilityScope === 'gm_only' ? 'gm_only' : 'public');
                            setRoomEnvId(rm.environmentStateId ?? '');
                            setNewRoomModalPoints(rm.polygonPoints);
                          }}
                          className="inline-flex items-center gap-1.5 cursor-pointer bg-transparent border-0 p-0 font-semibold"
                          style={{ color: 'var(--fg-primary)' }}
                        >
                          <span
                            aria-hidden="true"
                            style={{
                              width: '8px',
                              height: '8px',
                              borderRadius: '999px',
                              background: rm.color,
                            }}
                          />
                          <span>{rm.name}</span>
                          {rm.visibilityScope === 'gm_only' && (
                            <span className="text-[10px]" style={{ color: 'var(--accent-amber)' }}>
                              (GM)
                            </span>
                          )}
                        </button>
                        <button
                          type="button"
                          aria-label={`Remover cômodo ${rm.name}`}
                          onClick={() =>
                            void apiFetch(`/api/rooms/${rm.id}`, { method: 'DELETE' }).then(() =>
                              onRefresh()
                            )
                          }
                          className="cursor-pointer"
                          style={{ color: 'var(--status-err)' }}
                        >
                          <Trash2 size={11} aria-hidden="true" />
                        </button>
                      </span>
                    ))}
                  </div>
                )}
              </div>
            )}

            {currentMap.mapType === 'tactical' && gmTool === 'paint_env' && (
              <label className="flex items-center gap-1.5">
                <span style={{ color: 'var(--fg-muted)' }}>Estado da Zona:</span>
                <select
                  value={brushEnvId}
                  onChange={(e) => setBrushEnvId(e.target.value)}
                  className="px-2.5 py-1 rounded-lg border font-semibold"
                  style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
                >
                  <option value="">Terreno Marcado (Sem Efeito Obrigatório)</option>
                  {stage2.environmentStates.map((env) => (
                    <option key={env.id} value={env.id}>
                      {env.name}
                    </option>
                  ))}
                </select>
              </label>
            )}

            {currentMap.mapType === 'tactical' && isSegmentDrawTool(gmTool) && (
              <div
                className="w-full rounded-xl border p-2 flex flex-wrap items-center justify-between gap-2"
                style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
              >
                <div className="flex flex-wrap items-center gap-2">
                  {/* 1. Shape / Chain Mode (Walls & Passable Fences) */}
                  {(gmTool === 'draw_wall' || gmTool === 'draw_passable_wall') && (
                    <div
                      role="group"
                      aria-label="Modo de traçado de arestas"
                      className="inline-flex rounded-lg border p-0.5"
                      style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
                    >
                      <button
                        type="button"
                        aria-pressed={edgeBuildMode === 'chain'}
                        onClick={() => {
                          setWallAnchor(null);
                          setChainOriginAnchor(null);
                          setEdgeBuildMode('chain');
                        }}
                        className="px-2 py-1 rounded-md font-semibold inline-flex items-center gap-1 cursor-pointer"
                        style={{
                          background:
                            edgeBuildMode === 'chain' ? 'var(--accent-amber)' : 'transparent',
                          color:
                            edgeBuildMode === 'chain'
                              ? 'var(--accent-amber-fg)'
                              : 'var(--fg-secondary)',
                        }}
                        title="Construção contínua em cadeia (feche no 1º vértice ou aperte Esc/Enter p/ finalizar)"
                      >
                        <Link2 size={12} aria-hidden="true" />
                        <span>Polilinha</span>
                      </button>
                      <button
                        type="button"
                        aria-pressed={edgeBuildMode === 'rect'}
                        onClick={() => {
                          setWallAnchor(null);
                          setChainOriginAnchor(null);
                          setEdgeBuildMode('rect');
                        }}
                        className="px-2 py-1 rounded-md font-semibold inline-flex items-center gap-1 cursor-pointer"
                        style={{
                          background:
                            edgeBuildMode === 'rect' ? 'var(--accent-amber)' : 'transparent',
                          color:
                            edgeBuildMode === 'rect'
                              ? 'var(--accent-amber-fg)'
                              : 'var(--fg-secondary)',
                        }}
                        title="Construir cômodo ou cercado fechado de 4 arestas em 2 cliques"
                      >
                        <Square size={12} aria-hidden="true" />
                        <span>Cômodo (4 Arestas)</span>
                      </button>
                      <button
                        type="button"
                        aria-pressed={edgeBuildMode === 'single'}
                        onClick={() => {
                          setWallAnchor(null);
                          setChainOriginAnchor(null);
                          setEdgeBuildMode('single');
                        }}
                        className="px-2 py-1 rounded-md font-semibold cursor-pointer"
                        style={{
                          background:
                            edgeBuildMode === 'single' ? 'var(--accent-amber)' : 'transparent',
                          color:
                            edgeBuildMode === 'single'
                              ? 'var(--accent-amber-fg)'
                              : 'var(--fg-secondary)',
                        }}
                        title="Desenhar uma única aresta por vez"
                      >
                        Único
                      </button>
                    </div>
                  )}

                  {/* 2. Angle Snap Lock (`Livre | 90° | 45° | 30° | 15°`) */}
                  <label className="flex items-center gap-1">
                    <span style={{ color: 'var(--fg-muted)' }}>Trava Angular:</span>
                    <select
                      aria-label="Trava de ângulo da aresta"
                      value={edgeAngleStep}
                      onChange={(e) =>
                        setEdgeAngleStep(Number(e.target.value) as EdgeAngleLockStep)
                      }
                      className="px-2 py-1 rounded-lg border font-semibold font-mono-tabular"
                      style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
                    >
                      <option value={0}>Livre (Shift = 45°)</option>
                      <option value={90}>A cada 90° (Orto)</option>
                      <option value={45}>A cada 45°</option>
                      <option value={30}>A cada 30°</option>
                      <option value={15}>A cada 15°</option>
                    </select>
                  </label>

                  {/* 3. Vertex, Midpoint & Edge Connection Magnet */}
                  <button
                    type="button"
                    aria-pressed={edgeSnapEdges}
                    onClick={() => setEdgeSnapEdges((v) => !v)}
                    className="rpg-tool-btn border !py-1"
                    style={{ borderColor: 'var(--border-subtle)' }}
                    title="Conectar automaticamente em vértices (◆), meio de aresta (▲), junções em T (┬) e guias ortogonais (segure Alt p/ ignorar)"
                  >
                    <Magnet size={13} aria-hidden="true" />
                    <span>Conectar Arestas</span>
                  </button>

                  {/* 4. Grid Point Alignment (`1px Livre | Cantos | Meio & Cantos`) */}
                  <label className="flex items-center gap-1">
                    <span style={{ color: 'var(--fg-muted)' }}>Fixação:</span>
                    <select
                      aria-label="Modo de fixação no grid"
                      value={edgeGridSnap}
                      onChange={(e) => setEdgeGridSnap(e.target.value as EdgeGridSnapMode)}
                      className="px-2 py-1 rounded-lg border font-semibold"
                      style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
                    >
                      <option value="pixel">1px Livre (Imagem)</option>
                      <option value="corner">Cantos do Grid</option>
                      <option value="half">Cantos &amp; Meio (½)</option>
                    </select>
                  </label>

                  {/* 5. Extra Traversal Difficulty for Passable Walls & Windows */}
                  {(gmTool === 'draw_passable_wall' || gmTool === 'draw_window') && (
                    <label className="flex items-center gap-1" title="Penalidade adicional de movimento em metros ao pular a cerca ou escalar a janela aberta">
                      <span style={{ color: 'var(--fg-muted)' }}>Custo Travessia (+m):</span>
                      <input
                        type="number"
                        min={0}
                        max={30}
                        step={0.5}
                        value={wallMovePenaltyMeters}
                        onChange={(e) =>
                          setWallMovePenaltyMeters(Math.max(0, Number(e.target.value) || 0))
                        }
                        className="w-16 px-2 py-1 rounded-lg border font-mono-tabular font-semibold"
                        style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
                      />
                    </label>
                  )}

                  {/* 6. Lock Status & Structural HP Defaults for Doors / Windows / Walls */}
                  {(gmTool === 'draw_door' || gmTool === 'draw_window') && (
                    <>
                      <button
                        type="button"
                        aria-pressed={newOpeningLocked}
                        onClick={() => setNewOpeningLocked((v) => !v)}
                        className="px-2.5 py-1 rounded-lg border font-semibold inline-flex items-center gap-1 cursor-pointer"
                        style={{
                          background: newOpeningLocked ? 'rgba(245,158,11,0.18)' : 'var(--bg-inset)',
                          borderColor: newOpeningLocked ? 'var(--accent-amber)' : 'var(--border-subtle)',
                          color: newOpeningLocked ? 'var(--accent-amber)' : 'var(--fg-secondary)',
                        }}
                        title="Criar esta porta ou janela já trancada"
                      >
                        {newOpeningLocked ? (
                          <Lock size={12} aria-hidden="true" />
                        ) : (
                          <Unlock size={12} aria-hidden="true" />
                        )}
                        <span>{newOpeningLocked ? 'Trancada' : 'Destrancada'}</span>
                      </button>

                      {newOpeningLocked && (
                        <label className="flex items-center gap-1" title="Classe de Dificuldade opcional para destrancar">
                          <span style={{ color: 'var(--fg-muted)' }}>CD:</span>
                          <input
                            type="number"
                            min={1}
                            max={100}
                            value={newOpeningLockDc}
                            onChange={(e) => setNewOpeningLockDc(e.target.value)}
                            className="w-14 px-2 py-1 rounded-lg border font-mono-tabular font-semibold"
                            style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
                          />
                        </label>
                      )}
                    </>
                  )}

                  <label className="flex items-center gap-1" title="Pontos de Vida máximos da estrutura (vazio usa o padrão automático)">
                    <span style={{ color: 'var(--fg-muted)' }}>PV Máx:</span>
                    <input
                      type="number"
                      min={1}
                      max={10000}
                      placeholder={String(defaultWallMaxHp(toolToWallKind(gmTool)))}
                      value={newWallCustomHpMax}
                      onChange={(e) => setNewWallCustomHpMax(e.target.value)}
                      className="w-16 px-2 py-1 rounded-lg border font-mono-tabular"
                      style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
                    />
                  </label>

                  {/* 7. Optional 1-step Room Naming when building a 4-wall room */}
                  {(gmTool === 'draw_wall' || gmTool === 'draw_passable_wall') &&
                    edgeBuildMode === 'rect' && (
                      <label className="flex items-center gap-1">
                        <span style={{ color: 'var(--fg-muted)' }}>Nome do Cômodo:</span>
                        <input
                          placeholder="Ex: Salão de Banquetes"
                          value={rectAutoRoomName}
                          onChange={(e) => setRectAutoRoomName(e.target.value)}
                          className="w-40 px-2 py-1 rounded-lg border"
                          style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
                        />
                      </label>
                    )}
                </div>

                {/* Live Coordinates + Undo + Finish Chain Controls */}
                <div className="flex flex-wrap items-center gap-2">
                  {undoWallBatches.length > 0 && (
                    <button
                      type="button"
                      onClick={() => void handleUndoLastEdgeBatch()}
                      className="px-2.5 py-1 rounded-lg border font-semibold inline-flex items-center gap-1 cursor-pointer"
                      style={{ borderColor: 'var(--border-strong)', background: 'var(--bg-surface)' }}
                      title="Desfazer última parede/cômodo construído (Ctrl+Z)"
                    >
                      <Undo2 size={12} aria-hidden="true" />
                      <span>Desfazer</span>
                    </button>
                  )}

                  {wallAnchor && (
                    <button
                      type="button"
                      onClick={() => {
                        setWallAnchor(null);
                        setChainOriginAnchor(null);
                      }}
                      className="px-2.5 py-1 rounded-lg border font-bold cursor-pointer"
                      style={{
                        borderColor: 'var(--accent-amber)',
                        background: 'var(--accent-amber-soft)',
                        color: 'var(--accent-amber)',
                      }}
                    >
                      Finalizar (Esc/Enter)
                    </button>
                  )}
                </div>
              </div>
            )}

            {currentMap.mapType === 'tactical' && gmTool === 'add_light' && (
              <div
                className="w-full rounded-xl border p-2.5 flex flex-col gap-2"
                style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
              >
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="font-semibold" style={{ color: 'var(--fg-secondary)' }}>
                    🔦 Iluminação de Cenário:
                  </span>
                  {SCENE_LIGHT_PRESETS.map((preset) => {
                    const active = lightPresetType === preset.lightType;
                    return (
                      <button
                        key={preset.lightType}
                        type="button"
                        aria-pressed={active}
                        onClick={() => {
                          setLightPresetType(preset.lightType);
                          setLightLabelDraft(preset.label);
                          setLightShapeDraft(preset.shape);
                          setLightBrightDraft(preset.brightRadiusCells);
                          setLightDimDraft(preset.dimRadiusCells);
                          setLightConeAngleDraft(preset.coneAngleDeg);
                          setLightBeamWidthDraft(preset.beamWidthCells);
                          setLightColorDraft(preset.color);
                          setLightFocusOrigin(null);
                        }}
                        className="px-2.5 py-1 rounded-lg border font-semibold cursor-pointer"
                        style={{
                          background: active ? 'var(--accent-amber)' : 'var(--bg-inset)',
                          color: active ? 'var(--accent-amber-fg)' : 'var(--fg-primary)',
                          borderColor: active ? 'var(--accent-amber)' : 'var(--border-subtle)',
                        }}
                      >
                        {preset.badge}
                      </button>
                    );
                  })}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
                  <div className="flex flex-wrap items-center gap-2">
                    <label className="flex items-center gap-1">
                      <span style={{ color: 'var(--fg-muted)' }}>Nome:</span>
                      <input
                        value={lightLabelDraft}
                        onChange={(e) => setLightLabelDraft(e.target.value)}
                        className="w-36 px-2 py-1 rounded-lg border"
                        style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
                      />
                    </label>

                    <label className="flex items-center gap-1">
                      <span style={{ color: 'var(--fg-muted)' }}>Formato:</span>
                      <select
                        value={lightShapeDraft}
                        onChange={(e) => {
                          const s = e.target.value as MapLightShape;
                          setLightShapeDraft(s);
                          setLightFocusOrigin(null);
                          if (s === 'cone' && lightConeAngleDraft >= 360) {
                            setLightConeAngleDraft(60);
                          }
                        }}
                        className="px-2 py-1 rounded-lg border font-semibold"
                        style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
                      >
                        <option value="radial">Radial 360° (Tocha / Lamparina)</option>
                        <option value="cone">Cone Direcional (Farol / Lanterna)</option>
                        <option value="beam">Feixe Reto (Corredor / Laser)</option>
                      </select>
                    </label>

                    {lightShapeDraft === 'cone' && (
                      <label className="flex items-center gap-1">
                        <span style={{ color: 'var(--fg-muted)' }}>Abertura (°):</span>
                        <input
                          type="number"
                          min={8}
                          max={350}
                          value={lightConeAngleDraft}
                          onChange={(e) =>
                            setLightConeAngleDraft(
                              Math.max(8, Math.min(350, Number(e.target.value) || 60))
                            )
                          }
                          className="w-16 px-2 py-1 rounded-lg border font-mono-tabular font-semibold"
                          style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
                        />
                      </label>
                    )}

                    {lightShapeDraft === 'beam' && (
                      <label className="flex items-center gap-1">
                        <span style={{ color: 'var(--fg-muted)' }}>Largura (cél.):</span>
                        <input
                          type="number"
                          min={0.5}
                          max={10}
                          step={0.2}
                          value={lightBeamWidthDraft}
                          onChange={(e) =>
                            setLightBeamWidthDraft(
                              Math.max(0.5, Math.min(10, Number(e.target.value) || 1.2))
                            )
                          }
                          className="w-16 px-2 py-1 rounded-lg border font-mono-tabular font-semibold"
                          style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
                        />
                      </label>
                    )}

                    <label className="flex items-center gap-1">
                      <span style={{ color: 'var(--fg-muted)' }}>Luz Plena/Penumbra (cél.):</span>
                      <input
                        type="number"
                        min={0.5}
                        max={40}
                        step={0.5}
                        value={lightBrightDraft}
                        onChange={(e) => setLightBrightDraft(Number(e.target.value) || 4)}
                        className="w-14 px-2 py-1 rounded-lg border font-mono-tabular"
                        style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
                      />
                      <span>/</span>
                      <input
                        type="number"
                        min={0.5}
                        max={60}
                        step={0.5}
                        value={lightDimDraft}
                        onChange={(e) => setLightDimDraft(Number(e.target.value) || 6)}
                        className="w-14 px-2 py-1 rounded-lg border font-mono-tabular"
                        style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
                      />
                    </label>

                    <label className="flex items-center gap-1">
                      <span style={{ color: 'var(--fg-muted)' }}>Cor:</span>
                      <input
                        type="color"
                        value={lightColorDraft}
                        onChange={(e) => setLightColorDraft(e.target.value)}
                        className="h-7 w-9 rounded border cursor-pointer"
                        style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
                      />
                    </label>
                  </div>

                  <span className="font-semibold" style={{ color: 'var(--accent-amber)' }}>
                    {lightShapeDraft === 'radial'
                      ? 'Clique no mapa onde fica o foco da luz.'
                      : !lightFocusOrigin
                        ? '1º clique: onde fica o foco • 2º clique: para onde aponta!'
                        : '🎯 Foco fixado! Clique agora para onde o feixe aponta.'}
                  </span>
                </div>
              </div>
            )}

            {gmTool === 'add_pin' && hoverAnchor && (
              <span className="font-semibold font-mono-tabular" style={{ color: 'var(--fg-primary)' }}>
                📍 Prévia do Pino em ({Math.round(hoverAnchor.pxX)}, {Math.round(hoverAnchor.pxY)})px — clique para posicionar.
              </span>
            )}

            {currentMap.mapType === 'macro' && (
              <div className="flex flex-wrap items-center gap-2">
                <label className="flex items-center gap-1.5">
                  <span style={{ color: 'var(--fg-muted)' }}>Revelar p/:</span>
                  <select
                    value={macroRevealTargetUid}
                    onChange={(e) => setMacroRevealTargetUid(e.target.value)}
                    className="px-2.5 py-1 rounded-lg border font-semibold"
                    style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
                  >
                    <option value="all">Todos os Jogadores</option>
                    {campaignPlayers.map((pl) => (
                      <option key={pl.userId} value={pl.userId}>
                        Apenas {pl.displayName}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="flex items-center gap-1.5">
                  <span style={{ color: 'var(--fg-muted)' }}>Raio (%):</span>
                  <input
                    type="number"
                    min={4}
                    max={60}
                    value={macroRevealRadius}
                    onChange={(e) => setMacroRevealRadius(Number(e.target.value) || 15)}
                    className="w-16 px-2 py-1 rounded-lg border font-mono-tabular"
                    style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
                  />
                </label>

                <button
                  type="button"
                  onClick={() =>
                    void apiFetch(`/api/maps/${currentMap.id}/macro-reveal`, {
                      method: 'POST',
                      json: {
                        action: 'clear',
                        targetUserIds:
                          macroRevealTargetUid === 'all' ? [] : [macroRevealTargetUid],
                      },
                    }).then(() => onRefresh())
                  }
                  className="px-2.5 py-1 rounded-lg border cursor-pointer"
                  style={{ borderColor: 'var(--border-subtle)', color: 'var(--status-err)' }}
                >
                  Cobrir Névoa
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {activePlacingCreature && currentMap?.mapType === 'tactical' && (
        <div
          className="px-3.5 py-2 rounded-xl border flex flex-wrap items-center justify-between gap-2 shrink-0"
          style={{
            background: 'var(--accent-amber-soft)',
            borderColor: 'var(--accent-amber)',
            color: 'var(--fg-primary)',
          }}
        >
          <span>
            📍 <strong>Posicionando {activePlacingCreature.name}:</strong> clique (ou toque) no
            quadrante desejado do mapa para posicioná-lo lá.
          </span>
          <button
            type="button"
            onClick={() => {
              setPlacingCreatureId(null);
              setPlacementPreviewCell(null);
            }}
            className="px-2.5 py-1 rounded-lg border font-bold cursor-pointer"
            style={{ background: 'var(--bg-surface)', borderColor: 'var(--accent-amber)' }}
          >
            Cancelar (Esc)
          </button>
        </div>
      )}

      {aimingLightId && currentMap?.mapType === 'tactical' && (
        <div
          className="px-3.5 py-2 rounded-xl border flex flex-wrap items-center justify-between gap-2 shrink-0"
          style={{
            background: 'var(--accent-amber-soft)',
            borderColor: 'var(--accent-amber)',
            color: 'var(--fg-primary)',
          }}
        >
          <span>
            🎯 <strong>Direcionando Foco de Luz:</strong> clique no ponto do mapa para onde o cone ou feixe de luz deve apontar.
          </span>
          <button
            type="button"
            onClick={() => setAimingLightId(null)}
            className="px-2.5 py-1 rounded-lg border font-bold cursor-pointer"
            style={{ background: 'var(--bg-surface)', borderColor: 'var(--accent-amber)' }}
          >
            Cancelar
          </button>
        </div>
      )}

      {moveError && (
        <div
          className="px-3 py-2 rounded-xl border font-semibold shrink-0"
          style={{
            background: 'rgba(239, 68, 68, 0.12)',
            borderColor: 'var(--status-err)',
            color: 'var(--status-err)',
          }}
        >
          {moveError}
        </div>
      )}

      {/* ====================================================================
          3. INTERACTIVE MAP VIEWPORT + DEDICATED FLOATING ZOOM BAR
         ==================================================================== */}
      {!currentMap ? (
        <div
          className="rounded-2xl border p-10 text-center flex flex-col items-center justify-center gap-3 flex-1"
          style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
        >
          <Compass size={32} style={{ color: 'var(--accent-amber)' }} aria-hidden="true" />
          <strong className="font-display text-base">Nenhum mapa configurado ainda</strong>
          <p className="max-w-md m-0" style={{ color: 'var(--fg-muted)' }}>
            {isGm
              ? 'Suba a planta de um castelo/masmorra (podendo girar a imagem na importação) ou crie um Mapa Macro regional.'
              : 'Aguarde o Mestre ativar a cena do mapa para a mesa.'}
          </p>
          {isGm && (
            <button
              type="button"
              onClick={() => setNewMapOpen(true)}
              className="px-4 py-2 rounded-xl font-bold cursor-pointer"
              style={{ background: 'var(--accent-amber)', color: 'var(--accent-amber-fg)' }}
            >
              + Criar Primeiro Mapa
            </button>
          )}
        </div>
      ) : (
        <div
          id={`${uidPrefix}-map-viewport`}
          ref={viewportRef}
          role="region"
          aria-label={`Superfície interativa do mapa ${currentMap.name}`}
          tabIndex={0}
          onPointerDown={handleViewportPointerDown}
          onPointerMove={handleViewportPointerMove}
          onPointerUp={handleViewportPointerUp}
          onPointerLeave={() => {
            setHoverAnchor(null);
            setHoveredEraseWallId(null);
          }}
          onContextMenu={(e) => {
            if (wallAnchor) {
              e.preventDefault();
              setWallAnchor(null);
              setChainOriginAnchor(null);
              setSrStatusMessage('Sequência de arestas finalizada.');
            }
          }}
          className="relative rounded-2xl border overflow-hidden select-none flex-1"
          style={{
            height: isFullscreen ? '100%' : 'clamp(380px, 62dvh, 760px)',
            minHeight: isFullscreen ? '260px' : '380px',
            background: '#090b10',
            borderColor: isEditMode ? 'var(--accent-amber)' : 'var(--border-strong)',
            touchAction: 'none',
            overscrollBehavior: 'contain',
            cursor:
              placingCreatureId || isPingMode
                ? 'crosshair'
                : !isEditMode || gmTool === 'select'
                  ? 'grab'
                  : 'crosshair',
          }}
        >
          {/* Transformed World Plane */}
          <div
            style={{
              position: 'absolute',
              left: 0,
              top: 0,
              width: `${currentMap.widthPx}px`,
              height: `${currentMap.heightPx}px`,
              transformOrigin: '0 0',
              transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${zoom})`,
              background:
                currentMap.mapType === 'macro'
                  ? 'radial-gradient(circle at 50% 45%, #dfd2b5 0%, #bfb08e 65%, #9d8c6a 100%)'
                  : 'repeating-linear-gradient(45deg, #1b202c 0px, #1b202c 14px, #171c26 14px, #171c26 28px)',
            }}
          >
            {currentMap.imageUrl && (
              <img
                src={currentMap.imageUrl}
                alt={currentMap.name}
                fetchPriority="high"
                draggable={false}
                style={{
                  position: 'absolute',
                  inset: 0,
                  width: '100%',
                  height: '100%',
                  objectFit: 'fill',
                  pointerEvents: 'none',
                }}
              />
            )}

            {/* TACTICAL LAYERS */}
            {currentMap.mapType === 'tactical' && (
              <>
                <svg
                  width={currentMap.widthPx}
                  height={currentMap.heightPx}
                  style={{ position: 'absolute', inset: 0, zIndex: 10, pointerEvents: 'none' }}
                >
                  {/* Crisp Explicit Vector Grid Lines (Always sharp at Fullscreen & Half-screen!) */}
                  {(currentMap.gridStyle.visible || isCalibrating) && (
                    <g
                      stroke={currentMap.gridStyle.color}
                      strokeOpacity={gridOpacity}
                      strokeWidth={gridStrokeWidth}
                    >
                      {gridVerticalXCoords.map((x, idx) => (
                        <line
                          key={`vx-${idx}`}
                          x1={x}
                          y1={effectiveOffY}
                          x2={x}
                          y2={effectiveOffY + effectiveGridRows * effectiveSizePx}
                        />
                      ))}
                      {gridHorizontalYCoords.map((y, idx) => (
                        <line
                          key={`hy-${idx}`}
                          x1={effectiveOffX}
                          y1={y}
                          x2={effectiveOffX + effectiveGridCols * effectiveSizePx}
                          y2={y}
                        />
                      ))}
                    </g>
                  )}

                  {/* Named Map Rooms (Subtle Architectural Tint + Title Badge) */}
                  {mapRooms.map((rm: MapRoomRecord) => {
                    if (rm.polygonPoints.length < 3) return null;
                    const cxCell =
                      rm.polygonPoints.reduce((acc, p) => acc + p.x, 0) / rm.polygonPoints.length;
                    const cyCell =
                      rm.polygonPoints.reduce((acc, p) => acc + p.y, 0) / rm.polygonPoints.length;

                    if (effectiveViewerUserId && visionStates) {
                      const cIdx =
                        Math.max(0, Math.min(effectiveGridRows - 1, Math.floor(cyCell))) *
                          effectiveGridCols +
                        Math.max(0, Math.min(effectiveGridCols - 1, Math.floor(cxCell)));
                      if ((visionStates[cIdx] ?? 0) < VISION_EXPLORED) {
                        return null;
                      }
                    }

                    const ptsAttr = rm.polygonPoints
                      .map(
                        (p) =>
                          `${effectiveOffX + p.x * effectiveSizePx},${effectiveOffY + p.y * effectiveSizePx}`
                      )
                      .join(' ');
                    const cxPx = effectiveOffX + cxCell * effectiveSizePx;
                    const cyPx = effectiveOffY + cyCell * effectiveSizePx;

                    return (
                      <g key={`room-${rm.id}`}>
                        <polygon
                          points={ptsAttr}
                          fill={rm.color}
                          fillOpacity={isEditMode ? 0.16 : 0.05}
                          stroke={rm.color}
                          strokeOpacity={isEditMode ? 0.85 : 0.35}
                          strokeDasharray={isEditMode ? '6 4' : undefined}
                          strokeWidth={gridStrokeWidth}
                        />
                        <text
                          x={cxPx}
                          y={cyPx}
                          textAnchor="middle"
                          dominantBaseline="middle"
                          fill="#f8fafc"
                          stroke="#090b10"
                          strokeWidth={Math.max(2.5, 3 / Math.min(1, zoom))}
                          paintOrder="stroke"
                          fontSize={Math.max(11, 12 / Math.min(1, zoom))}
                          fontWeight="700"
                          opacity={isEditMode ? 0.95 : 0.72}
                        >
                          🏛️ {rm.name}
                        </text>
                      </g>
                    );
                  })}

                  {/* Reachable Movement Cells Highlight */}
                  {reachableCells.map((rc) => (
                    <rect
                      key={`reach-${rc.cellX}-${rc.cellY}`}
                      x={effectiveOffX + rc.cellX * effectiveSizePx + 2}
                      y={effectiveOffY + rc.cellY * effectiveSizePx + 2}
                      width={Math.max(2, effectiveSizePx - 4)}
                      height={Math.max(2, effectiveSizePx - 4)}
                      rx={6}
                      fill="rgba(52, 211, 153, 0.22)"
                      stroke="rgba(52, 211, 153, 0.78)"
                      strokeWidth={gridStrokeWidth}
                    />
                  ))}

                  {/* Cell Overrides: Red Blocked Cells ONLY in Edit Mode + Terrain Locomotion Difficulty! */}
                  {mapCellOverrides.map((ov) => {
                    const x = effectiveOffX + ov.cellX * effectiveSizePx;
                    const y = effectiveOffY + ov.cellY * effectiveSizePx;
                    if (ov.isBlocked) {
                      if (!isEditMode) return null;
                      return (
                        <rect
                          key={ov.id}
                          x={x}
                          y={y}
                          width={effectiveSizePx}
                          height={effectiveSizePx}
                          fill="rgba(239, 68, 68, 0.34)"
                          stroke="rgba(248, 113, 113, 0.85)"
                          strokeWidth={gridStrokeWidth}
                        />
                      );
                    }
                    const mult = terrainLevelToMultiplier(
                      ov.movementCostLevel,
                      ov.customCostMultiplier
                    );
                    const hasTerrainCost = Math.abs(mult - 1) > 0.01;

                    if (ov.environmentStateId || hasTerrainCost) {
                      const fillCol = ov.environmentStateId
                        ? isEditMode
                          ? 'rgba(56, 189, 248, 0.28)'
                          : 'rgba(56, 189, 248, 0.14)'
                        : mult < 1
                          ? isEditMode
                            ? 'rgba(52, 211, 153, 0.24)'
                            : 'rgba(52, 211, 153, 0.08)'
                          : mult >= 2.5
                            ? isEditMode
                              ? 'rgba(180, 83, 9, 0.38)'
                              : 'rgba(180, 83, 9, 0.14)'
                            : isEditMode
                              ? 'rgba(217, 119, 6, 0.3)'
                              : 'rgba(217, 119, 6, 0.1)';
                      const strokeCol = ov.environmentStateId
                        ? 'rgba(125, 211, 252, 0.65)'
                        : mult < 1
                          ? 'rgba(52, 211, 153, 0.7)'
                          : 'rgba(245, 158, 11, 0.75)';
                      return (
                        <g key={ov.id}>
                          <rect
                            x={x}
                            y={y}
                            width={effectiveSizePx}
                            height={effectiveSizePx}
                            fill={fillCol}
                            stroke={isEditMode || ov.environmentStateId ? strokeCol : 'none'}
                            strokeDasharray="4 3"
                            strokeWidth={gridStrokeWidth}
                          />
                          {isEditMode && hasTerrainCost && (
                            <text
                              x={x + effectiveSizePx / 2}
                              y={y + effectiveSizePx / 2}
                              textAnchor="middle"
                              dominantBaseline="middle"
                              fill="#f8fafc"
                              stroke="#090b10"
                              strokeWidth={2}
                              paintOrder="stroke"
                              fontSize={Math.max(9, 10 / Math.min(1, zoom))}
                              fontWeight="700"
                            >
                              {mult}×
                            </text>
                          )}
                        </g>
                      );
                    }
                    return null;
                  })}

                  {/* Active Brush Stroke Preview (Edit Mode) */}
                  {isEditMode &&
                    paintedCellsDraft.map((c, idx) => (
                      <rect
                        key={`draft-${idx}`}
                        x={effectiveOffX + c.cellX * effectiveSizePx}
                        y={effectiveOffY + c.cellY * effectiveSizePx}
                        width={effectiveSizePx}
                        height={effectiveSizePx}
                        fill="rgba(245, 158, 11, 0.4)"
                      />
                    ))}

                  {/* Thin Walls (Blocking & Passable Fences), Doors & Windows + Destructible HP & Selection */}
                  {mapWalls.map((w: MapWallRecord) => {
                    const kind: MapWallKind =
                      w.wallKind ?? (w.isDoor ? 'door' : 'wall');
                    const x1Px = effectiveOffX + w.x1 * effectiveSizePx;
                    const y1Px = effectiveOffY + w.y1 * effectiveSizePx;
                    const x2Px = effectiveOffX + w.x2 * effectiveSizePx;
                    const y2Px = effectiveOffY + w.y2 * effectiveSizePx;
                    const destroyed = isWallDestroyed(w);
                    const isSelectedStructure = selectedWallId === w.id;

                    const isMarkedForErase =
                      isEditMode &&
                      gmTool === 'erase_cell' &&
                      (hoveredEraseWallId === w.id || erasedWallIdsDraft.includes(w.id));
                    const eraseOpacity = erasedWallIdsDraft.includes(w.id) ? 0.35 : 1;

                    if (isMarkedForErase) {
                      return (
                        <line
                          key={w.id}
                          x1={x1Px}
                          y1={y1Px}
                          x2={x2Px}
                          y2={y2Px}
                          stroke="#ef4444"
                          strokeOpacity={eraseOpacity}
                          strokeWidth={Math.max(7, 8 / Math.min(1, zoom))}
                          strokeDasharray="6 4"
                          strokeLinecap="round"
                        />
                      );
                    }

                    if (destroyed) {
                      return (
                        <g key={w.id} opacity={eraseOpacity}>
                          {isSelectedStructure && (
                            <line
                              x1={x1Px}
                              y1={y1Px}
                              x2={x2Px}
                              y2={y2Px}
                              stroke="#fbbf24"
                              strokeOpacity={0.55}
                              strokeWidth={Math.max(9, 10 / Math.min(1, zoom))}
                              strokeLinecap="round"
                            />
                          )}
                          <line
                            x1={x1Px}
                            y1={y1Px}
                            x2={x2Px}
                            y2={y2Px}
                            stroke="#94a3b8"
                            strokeOpacity={isEditMode ? 0.85 : 0.5}
                            strokeWidth={Math.max(3, 3.6 / Math.min(1, zoom))}
                            strokeDasharray="3 8"
                            strokeLinecap="round"
                          />
                        </g>
                      );
                    }

                    if (kind === 'window') {
                      return (
                        <g key={w.id} opacity={eraseOpacity}>
                          {isSelectedStructure && (
                            <line
                              x1={x1Px}
                              y1={y1Px}
                              x2={x2Px}
                              y2={y2Px}
                              stroke="#fbbf24"
                              strokeOpacity={0.65}
                              strokeWidth={Math.max(9, 10 / Math.min(1, zoom))}
                              strokeLinecap="round"
                            />
                          )}
                          <line
                            x1={x1Px}
                            y1={y1Px}
                            x2={x2Px}
                            y2={y2Px}
                            stroke="rgba(15, 23, 42, 0.9)"
                            strokeWidth={Math.max(5.5, 6.5 / Math.min(1, zoom))}
                            strokeLinecap="round"
                          />
                          <line
                            x1={x1Px}
                            y1={y1Px}
                            x2={x2Px}
                            y2={y2Px}
                            stroke={w.isLocked ? '#f59e0b' : w.isOpen ? '#2dd4bf' : '#38bdf8'}
                            strokeOpacity={isEditMode ? 1 : 0.78}
                            strokeWidth={Math.max(3, 3.6 / Math.min(1, zoom))}
                            strokeDasharray={w.isOpen ? '7 5' : undefined}
                            strokeLinecap="round"
                          />
                        </g>
                      );
                    }

                    if (kind === 'passable_wall') {
                      return (
                        <g key={w.id} opacity={eraseOpacity}>
                          {isSelectedStructure && (
                            <line
                              x1={x1Px}
                              y1={y1Px}
                              x2={x2Px}
                              y2={y2Px}
                              stroke="#fbbf24"
                              strokeOpacity={0.65}
                              strokeWidth={Math.max(9, 10 / Math.min(1, zoom))}
                              strokeLinecap="round"
                            />
                          )}
                          {isEditMode && (
                            <line
                              x1={x1Px}
                              y1={y1Px}
                              x2={x2Px}
                              y2={y2Px}
                              stroke="rgba(15, 23, 42, 0.78)"
                              strokeWidth={Math.max(5.5, 6.5 / Math.min(1, zoom))}
                              strokeLinecap="round"
                            />
                          )}
                          <line
                            x1={x1Px}
                            y1={y1Px}
                            x2={x2Px}
                            y2={y2Px}
                            stroke={isEditMode ? '#a3e635' : 'rgba(163, 230, 53, 0.52)'}
                            strokeWidth={Math.max(3.2, 4 / Math.min(1, zoom))}
                            strokeDasharray="6 5"
                            strokeLinecap="round"
                          />
                        </g>
                      );
                    }

                    if (kind === 'door') {
                      return (
                        <g key={w.id} opacity={eraseOpacity}>
                          {isSelectedStructure && (
                            <line
                              x1={x1Px}
                              y1={y1Px}
                              x2={x2Px}
                              y2={y2Px}
                              stroke="#fbbf24"
                              strokeOpacity={0.65}
                              strokeWidth={Math.max(9, 10 / Math.min(1, zoom))}
                              strokeLinecap="round"
                            />
                          )}
                          <line
                            x1={x1Px}
                            y1={y1Px}
                            x2={x2Px}
                            y2={y2Px}
                            stroke={w.isLocked ? '#ef4444' : w.isOpen ? '#34d399' : '#f59e0b'}
                            strokeWidth={Math.max(4, 5 / Math.min(1, zoom))}
                            strokeDasharray={w.isOpen ? '8 6' : undefined}
                            strokeLinecap="round"
                          />
                        </g>
                      );
                    }

                    // Blocking solid wall (`kind === 'wall'`)
                    const damaged = w.hpCurrent < w.hpMax;
                    return (
                      <g key={w.id} opacity={eraseOpacity}>
                        {isSelectedStructure && (
                          <line
                            x1={x1Px}
                            y1={y1Px}
                            x2={x2Px}
                            y2={y2Px}
                            stroke="#fbbf24"
                            strokeOpacity={0.65}
                            strokeWidth={Math.max(9, 10 / Math.min(1, zoom))}
                            strokeLinecap="round"
                          />
                        )}
                        <line
                          x1={x1Px}
                          y1={y1Px}
                          x2={x2Px}
                          y2={y2Px}
                          stroke={
                            damaged
                              ? '#fb923c'
                              : isEditMode
                                ? '#f87171'
                                : 'rgba(203, 213, 225, 0.45)'
                          }
                          strokeDasharray={damaged ? '10 3' : undefined}
                          strokeWidth={
                            isEditMode
                              ? Math.max(4, 5 / Math.min(1, zoom))
                              : Math.max(3, 3.5 / Math.min(1, zoom))
                          }
                          strokeLinecap="round"
                        />
                      </g>
                    );
                  })}

                  {/* Scene Light Directional Outlines (Visible in Edit Mode or when Light is Selected) */}
                  {isGm &&
                    mapLights.map((lt: MapLightSourceRecord) => {
                      if (lt.xCell === null || lt.yCell === null) return null;
                      if (!isEditMode && selectedLightId !== lt.id) return null;
                      const lx = effectiveOffX + lt.xCell * effectiveSizePx;
                      const ly = effectiveOffY + lt.yCell * effectiveSizePx;
                      const dimR = lt.dimRadiusCells * effectiveSizePx;
                      const brightR = lt.brightRadiusCells * effectiveSizePx;
                      const strokeW = Math.max(1.4, 1.8 / Math.min(1, zoom));

                      if (lt.shape === 'cone') {
                        return (
                          <g key={`lt-guide-${lt.id}`} opacity={lt.isActive ? 0.9 : 0.4}>
                            <path
                              d={buildLightConeSvgPath(lx, ly, dimR, lt.directionDeg, lt.coneAngleDeg)}
                              fill={lt.color}
                              fillOpacity={0.07}
                              stroke={lt.color}
                              strokeDasharray="6 4"
                              strokeWidth={strokeW}
                            />
                            <path
                              d={buildLightConeSvgPath(lx, ly, brightR, lt.directionDeg, lt.coneAngleDeg)}
                              fill={lt.color}
                              fillOpacity={0.12}
                              stroke={lt.color}
                              strokeWidth={strokeW}
                            />
                          </g>
                        );
                      }

                      if (lt.shape === 'beam') {
                        const wPx = Math.max(8, lt.beamWidthCells * effectiveSizePx);
                        return (
                          <g key={`lt-guide-${lt.id}`} opacity={lt.isActive ? 0.9 : 0.4}>
                            <polygon
                              points={buildLightBeamSvgPolygon(lx, ly, dimR, wPx * 1.4, lt.directionDeg)}
                              fill={lt.color}
                              fillOpacity={0.07}
                              stroke={lt.color}
                              strokeDasharray="6 4"
                              strokeWidth={strokeW}
                            />
                            <polygon
                              points={buildLightBeamSvgPolygon(lx, ly, brightR, wPx, lt.directionDeg)}
                              fill={lt.color}
                              fillOpacity={0.13}
                              stroke={lt.color}
                              strokeWidth={strokeW}
                            />
                          </g>
                        );
                      }

                      return (
                        <g key={`lt-guide-${lt.id}`} opacity={lt.isActive ? 0.8 : 0.35}>
                          <circle
                            cx={lx}
                            cy={ly}
                            r={dimR}
                            fill="none"
                            stroke={lt.color}
                            strokeDasharray="6 5"
                            strokeWidth={strokeW}
                          />
                        </g>
                      );
                    })}
                </svg>

                {/* Interactive Door & Window Buttons (GM & Players! Supports Lock Status, Shattered HP & Inspector) */}
                {mapWalls
                  .filter(
                    (w) => w.isDoor || w.wallKind === 'door' || w.wallKind === 'window'
                  )
                  .map((opening) => {
                    const midCellX = (opening.x1 + opening.x2) / 2;
                    const midCellY = (opening.y1 + opening.y2) / 2;

                    // Anti-cheat Fog-of-War check for non-GM viewers
                    if (effectiveViewerUserId && visionStates) {
                      let anyNearExplored = false;
                      for (let dy = -1; dy <= 1; dy++) {
                        for (let dx = -1; dx <= 1; dx++) {
                          const cx = Math.max(
                            0,
                            Math.min(effectiveGridCols - 1, Math.floor(midCellX) + dx)
                          );
                          const cy = Math.max(
                            0,
                            Math.min(effectiveGridRows - 1, Math.floor(midCellY) + dy)
                          );
                          if ((visionStates[cy * effectiveGridCols + cx] ?? 0) >= VISION_EXPLORED) {
                            anyNearExplored = true;
                          }
                        }
                      }
                      if (!anyNearExplored) return null;
                    }

                    const isWindow = opening.wallKind === 'window' && !opening.isDoor;
                    const midX = effectiveOffX + midCellX * effectiveSizePx;
                    const midY = effectiveOffY + midCellY * effectiveSizePx;
                    const isEraserActive = isEditMode && gmTool === 'erase_cell';
                    const destroyed = isWallDestroyed(opening);
                    const lockedActive = opening.isLocked && !destroyed;
                    const noun = isWindow ? 'janela' : 'porta';

                    return (
                      <button
                        key={`open-btn-${opening.id}`}
                        type="button"
                        onPointerDown={(e) => e.stopPropagation()}
                        onClick={(e) => {
                          e.stopPropagation();
                          setMoveError(null);
                          if (isEraserActive && isGm) {
                            void apiFetch(`/api/walls/${opening.id}`, {
                              method: 'DELETE',
                            }).then(() => {
                              if (selectedWallId === opening.id) setSelectedWallId(null);
                              return onRefresh();
                            });
                            return;
                          }
                          if (isGm) {
                            setSelectedTokenId(null);
                            setSelectedMapVehicleId(null);
                            setSelectedLightId(null);
                            setSelectedWallId(opening.id);
                            if (isEditMode && gmTool === 'select') {
                              return;
                            }
                            if (lockedActive || destroyed) {
                              return;
                            }
                          }
                          if (destroyed) return;
                          void apiFetch(`/api/walls/${opening.id}`, {
                            method: 'PATCH',
                            json: { isOpen: !opening.isOpen },
                          })
                            .then(() => onRefresh())
                            .catch((err: unknown) => {
                              setMoveError(
                                err instanceof Error
                                  ? err.message
                                  : `Esta ${noun} está trancada.`
                              );
                            });
                        }}
                        aria-label={
                          isEraserActive
                            ? `Apagar ${noun}`
                            : destroyed
                              ? `${noun} destruída / arrombada`
                              : lockedActive
                                ? `${noun} trancada`
                                : opening.isOpen
                                  ? `Fechar ${noun}`
                                  : `Abrir ${noun}`
                        }
                        title={
                          isEraserActive
                            ? `Clique para apagar esta ${noun}`
                            : destroyed
                              ? `💥 ${noun.toUpperCase()} ARROMBADA / DESTRUÍDA (0/${opening.hpMax} PV — passagem livre)`
                              : lockedActive
                                ? `🔒 ${noun.toUpperCase()} TRANCADA${isGm && opening.lockDc ? ` (CD ${opening.lockDc})` : ''} — ${opening.hpCurrent}/${opening.hpMax} PV`
                                : `${isWindow ? 'Janela' : 'Porta'} ${opening.isOpen ? 'aberta' : 'fechada'} (${opening.hpCurrent}/${opening.hpMax} PV — clique p/ ${opening.isOpen ? 'fechar' : 'abrir'})`
                        }
                        className={`${isWindow ? 'rounded-lg' : 'rounded-full'} border flex items-center justify-center cursor-pointer shadow-lg`}
                        style={{
                          position: 'absolute',
                          left: `${midX - 15}px`,
                          top: `${midY - 15}px`,
                          width: '30px',
                          height: '30px',
                          transform: `scale(${pinInvScale})`,
                          zIndex: 30,
                          background: isEraserActive
                            ? '#7f1d1d'
                            : destroyed
                              ? '#1e293b'
                              : lockedActive
                                ? '#451a03'
                                : isWindow
                                  ? opening.isOpen
                                    ? '#115e59'
                                    : '#0c4a6e'
                                  : opening.isOpen
                                    ? '#065f46'
                                    : 'var(--bg-surface)',
                          borderColor:
                            selectedWallId === opening.id
                              ? '#fbbf24'
                              : isEraserActive
                                ? '#f87171'
                                : destroyed
                                  ? '#94a3b8'
                                  : lockedActive
                                    ? '#ef4444'
                                    : isWindow
                                      ? opening.isOpen
                                        ? '#2dd4bf'
                                        : '#38bdf8'
                                      : opening.isOpen
                                        ? '#34d399'
                                        : 'var(--accent-amber)',
                          color: isEraserActive
                            ? '#fecaca'
                            : destroyed
                              ? '#cbd5e1'
                              : lockedActive
                                ? '#fca5a5'
                                : isWindow
                                  ? '#e0f2fe'
                                  : opening.isOpen
                                    ? '#ecfdf5'
                                    : 'var(--accent-amber)',
                        }}
                      >
                        {isEraserActive ? (
                          <Trash2 size={13} aria-hidden="true" />
                        ) : destroyed ? (
                          <span className="text-[12px]" aria-hidden="true">💥</span>
                        ) : lockedActive ? (
                          <Lock size={13} aria-hidden="true" />
                        ) : isWindow ? (
                          <WindowPaneGlyph isOpen={opening.isOpen} />
                        ) : opening.isOpen ? (
                          <DoorOpen size={14} aria-hidden="true" />
                        ) : (
                          <DoorClosed size={14} aria-hidden="true" />
                        )}
                      </button>
                    );
                  })}

                {/* Interactive Scene Light Source Markers (GM Only — Click to Aim, Toggle, Attach or Delete!) */}
                {isGm &&
                  mapLights.map((lt: MapLightSourceRecord) => {
                    if (lt.xCell === null || lt.yCell === null) return null;
                    const lx = effectiveOffX + lt.xCell * effectiveSizePx;
                    const ly = effectiveOffY + lt.yCell * effectiveSizePx;
                    const isEraserActive = isEditMode && gmTool === 'erase_cell';
                    const isLtSelected = selectedLightId === lt.id;

                    return (
                      <button
                        key={`light-marker-${lt.id}`}
                        type="button"
                        onPointerDown={(e) => e.stopPropagation()}
                        onClick={(e) => {
                          e.stopPropagation();
                          if (isEraserActive) {
                            void apiFetch(`/api/lights/${lt.id}`, {
                              method: 'DELETE',
                            }).then(() => {
                              if (selectedLightId === lt.id) setSelectedLightId(null);
                              return onRefresh();
                            });
                            return;
                          }
                          setSelectedTokenId(null);
                          setSelectedMapVehicleId(null);
                          setSelectedWallId(null);
                          setSelectedLightId((cur) => (cur === lt.id ? null : lt.id));
                        }}
                        aria-label={`Fonte de luz ${lt.label}`}
                        title={`${lt.label} (${lt.shape === 'cone' ? `Cone ${lt.coneAngleDeg}° @ ${Math.round(lt.directionDeg)}°` : lt.shape === 'beam' ? `Feixe @ ${Math.round(lt.directionDeg)}°` : '360°'}) — clique p/ configurar`}
                        className="rounded-full border flex items-center justify-center cursor-pointer shadow-lg"
                        style={{
                          position: 'absolute',
                          left: `${lx - 13}px`,
                          top: `${ly - 13}px`,
                          width: '26px',
                          height: '26px',
                          transform: `scale(${pinInvScale})`,
                          zIndex: 31,
                          opacity: isEditMode || isLtSelected ? 0.96 : 0.65,
                          background: isEraserActive
                            ? '#7f1d1d'
                            : lt.isActive
                              ? 'rgba(15, 23, 42, 0.92)'
                              : 'rgba(15, 23, 42, 0.6)',
                          borderColor: isLtSelected
                            ? '#fbbf24'
                            : isEraserActive
                              ? '#f87171'
                              : lt.isActive
                                ? lt.color
                                : '#64748b',
                          color: isEraserActive
                            ? '#fecaca'
                            : lt.isActive
                              ? lt.color
                              : '#94a3b8',
                          boxShadow: lt.isActive ? `0 0 12px ${lt.color}` : undefined,
                        }}
                      >
                        {isEraserActive ? (
                          <Trash2 size={12} aria-hidden="true" />
                        ) : lt.shape === 'beam' ? (
                          <Zap size={12} aria-hidden="true" />
                        ) : lt.shape === 'cone' ? (
                          <Crosshair size={12} aria-hidden="true" />
                        ) : (
                          <Flame size={12} aria-hidden="true" />
                        )}
                      </button>
                    );
                  })}

                {/* Vehicle Hull Tokens Layer (`map_vehicles` — Material Entities Without Consciousness) */}
                {displayedMapVehicles.map((mv) => {
                  const isDraggingVeh = draggingVehicle?.mapVehicleId === mv.id;
                  const drawX = isDraggingVeh ? draggingVehicle.previewX : mv.xCell;
                  const drawY = isDraggingVeh ? draggingVehicle.previewY : mv.yCell;
                  const pxSize = Math.max(44, mv.sizeFootprint * effectiveSizePx - 4);
                  const leftPx = effectiveOffX + drawX * effectiveSizePx + 2;
                  const topPx = effectiveOffY + drawY * effectiveSizePx + 2;
                  const isVehSelected = selectedMapVehicleId === mv.id;
                  const canDrive = isGm || mv.helmUserId === currentUserId;
                  const hullPct =
                    mv.hullHpMax > 0
                      ? Math.max(0, Math.min(100, Math.round((mv.hullHpCurrent / mv.hullHpMax) * 100)))
                      : 100;

                  return (
                    <div
                      key={`mv-${mv.id}`}
                      role="button"
                      tabIndex={0}
                      aria-label={`Veículo ${mv.vehicleName} (${mv.effectiveMovementMeters}m deslocamento)`}
                      onPointerDown={(e) => {
                        e.stopPropagation();
                        setSelectedTokenId(null);
                        setSelectedMapVehicleId(mv.id);
                        if ((!isEditMode || gmTool === 'select') && canDrive && e.button === 0) {
                          setDraggingVehicle({
                            mapVehicleId: mv.id,
                            previewX: mv.xCell,
                            previewY: mv.yCell,
                          });
                        }
                      }}
                      className="rounded-xl flex flex-col items-center justify-center font-bold shadow-xl p-1 text-center"
                      style={{
                        position: 'absolute',
                        left: `${leftPx}px`,
                        top: `${topPx}px`,
                        width: `${pxSize}px`,
                        height: `${pxSize}px`,
                        pointerEvents: placingCreatureId || placingVehicleId ? 'none' : undefined,
                        zIndex: 22,
                        opacity: mv.isHidden ? 0.55 : 1,
                        border: isVehSelected
                          ? '3px solid #fbbf24'
                          : mv.canMoveUnderOwnOrDraftPower
                            ? '2.5px solid #d97706'
                            : '2.5px dashed #94a3b8',
                        background: mv.imageUrl
                          ? `center / cover no-repeat url(${mv.imageUrl})`
                          : 'rgba(30, 22, 14, 0.88)',
                        color: '#fef3c7',
                        boxShadow: '0 8px 20px rgba(0,0,0,0.65)',
                        cursor: canDrive ? 'grab' : 'pointer',
                      }}
                    >
                      <span className="text-[11px] leading-tight drop-shadow">
                        {vehicleKindBadge(mv.vehicleKind)}
                      </span>
                      <span className="text-[10px] leading-tight truncate max-w-full px-1">
                        {mv.vehicleName}
                      </span>
                      {!mv.canMoveUnderOwnOrDraftPower && (
                        <span
                          className="text-[9px] px-1 rounded mt-0.5"
                          style={{ background: '#7f1d1d', color: '#fecaca' }}
                        >
                          Sem tração
                        </span>
                      )}
                      <div
                        style={{
                          position: 'absolute',
                          bottom: '-6px',
                          width: '86%',
                          height: '5px',
                          borderRadius: '999px',
                          background: '#0f172a',
                          border: '1px solid rgba(255,255,255,0.2)',
                          overflow: 'hidden',
                        }}
                      >
                        <div
                          style={{
                            width: `${hullPct}%`,
                            height: '100%',
                            background: hullPct > 40 ? '#d97706' : '#ef4444',
                          }}
                        />
                      </div>
                    </div>
                  );
                })}

                {/* Token Layer */}
                {displayedTokens.map((tok) => {
                  const isDraggingThis = draggingToken?.tokenId === tok.id;
                  const drawX = isDraggingThis ? draggingToken.previewX : tok.xCell;
                  const drawY = isDraggingThis ? draggingToken.previewY : tok.yCell;
                  const pxSize = Math.max(24, tok.sizeFootprint * effectiveSizePx - 4);
                  const leftPx = effectiveOffX + drawX * effectiveSizePx + 2;
                  const topPx = effectiveOffY + drawY * effectiveSizePx + 2;
                  const isSelected = selectedTokenId === tok.id;
                  const canMove =
                    isGm ||
                    tok.controllerUserId === currentUserId ||
                    tok.ownerUserId === currentUserId;

                  const hpPct =
                    tok.hpCurrent !== null && tok.hpMax && tok.hpMax > 0
                      ? Math.max(0, Math.min(100, Math.round((tok.hpCurrent / tok.hpMax) * 100)))
                      : null;

                  return (
                    <div
                      key={tok.id}
                      role="button"
                      tabIndex={0}
                      aria-label={`Token ${tok.creatureName} (${tok.effectiveMovementMeters}m movimento${tok.currentRoomName ? ` • ${tok.currentRoomName}` : ''})`}
                      onPointerDown={(e) => {
                        e.stopPropagation();
                        setSelectedMapVehicleId(null);
                        setSelectedTokenId(tok.id);
                        if ((!isEditMode || gmTool === 'select') && canMove && e.button === 0) {
                          setDraggingToken({
                            tokenId: tok.id,
                            previewX: tok.xCell,
                            previewY: tok.yCell,
                          });
                        }
                      }}
                      onDoubleClick={(e) => {
                        e.stopPropagation();
                        onOpenCreatureSheet(tok.creatureId);
                      }}
                      className="rounded-full flex flex-col items-center justify-center font-bold shadow-xl transition-shadow"
                      style={{
                        position: 'absolute',
                        left: `${leftPx}px`,
                        top: `${topPx}px`,
                        width: `${pxSize}px`,
                        height: `${pxSize}px`,
                        pointerEvents: placingCreatureId || placingVehicleId ? 'none' : undefined,
                        zIndex: tok.mountedOnTokenId ? 26 : 24,
                        opacity: tok.isHidden ? 0.55 : 1,
                        border: isSelected
                          ? '3px solid #fbbf24'
                          : tok.creatureKind === 'pc'
                            ? '2.5px solid #34d399'
                            : '2.5px solid #f87171',
                        background: tok.avatarUrl
                          ? `center / cover no-repeat url(${tok.avatarUrl})`
                          : '#1e293b',
                        color: '#f8fafc',
                        boxShadow: tok.carryingLitTorch
                          ? '0 0 22px rgba(251, 191, 36, 0.75)'
                          : '0 6px 16px rgba(0,0,0,0.6)',
                        cursor: canMove ? 'grab' : 'pointer',
                      }}
                    >
                      {!tok.avatarUrl && (
                        <span style={{ fontSize: `${Math.max(11, Math.round(pxSize * 0.32))}px` }}>
                          {tok.creatureName.slice(0, 2).toUpperCase()}
                        </span>
                      )}

                      {/* Live Room Tag Pill above Character Token */}
                      {tok.currentRoomName && (
                        <span
                          className="px-1.5 py-0.5 rounded-full font-bold whitespace-nowrap shadow"
                          style={{
                            position: 'absolute',
                            top: '-21px',
                            left: '50%',
                            transform: `translateX(-50%) scale(${Math.max(0.75, Math.min(1.3, pinInvScale))})`,
                            background: 'rgba(15, 23, 42, 0.92)',
                            color: '#fef3c7',
                            border: `1px solid ${tok.currentRoomColor ?? '#d97706'}`,
                            fontSize: '9px',
                            pointerEvents: 'none',
                          }}
                        >
                          🏛️ {tok.currentRoomName}
                        </span>
                      )}

                      {(tok.isMovementLocked ||
                        tok.carryingLitTorch ||
                        tok.mountedOnTokenId ||
                        tok.riderTokenIds.length > 0 ||
                        tok.isHidden) && (
                        <div
                          className="flex items-center gap-0.5 px-1 rounded-full"
                          style={{
                            position: 'absolute',
                            top: '-8px',
                            right: '-4px',
                            background: '#0f172a',
                            border: '1px solid #334155',
                            fontSize: '10px',
                          }}
                        >
                          {tok.isMovementLocked && <span title="Movimento Bloqueado">🔒</span>}
                          {tok.carryingLitTorch && <span title="Tocha Acesa">🔥</span>}
                          {(tok.mountedOnTokenId || tok.riderTokenIds.length > 0) && (
                            <span title="Montaria Acoplada">🐎</span>
                          )}
                          {tok.isHidden && <span title="Oculto dos Jogadores">👁️‍🗨️</span>}
                        </div>
                      )}

                      {hpPct !== null && (
                        <div
                          style={{
                            position: 'absolute',
                            bottom: '-6px',
                            width: '82%',
                            height: '5px',
                            borderRadius: '999px',
                            background: '#0f172a',
                            border: '1px solid rgba(255,255,255,0.2)',
                            overflow: 'hidden',
                          }}
                        >
                          <div
                            style={{
                              width: `${hpPct}%`,
                              height: '100%',
                              background: hpPct > 40 ? '#10b981' : '#ef4444',
                            }}
                          />
                        </div>
                      )}
                    </div>
                  );
                })}

                {/* Live Ghost Token Preview During Interactive Placement */}
                {activePlacingCreature &&
                  placementPreviewCell &&
                  (() => {
                    const fp = sizeCategoryToFootprint(activePlacingCreature.sizeCategory);
                    const pxSize = Math.max(24, fp * effectiveSizePx - 4);
                    const leftPx = effectiveOffX + placementPreviewCell.xCell * effectiveSizePx + 2;
                    const topPx = effectiveOffY + placementPreviewCell.yCell * effectiveSizePx + 2;
                    const cellBlocked = mapCellOverrides.some(
                      (ov) =>
                        ov.isBlocked &&
                        ov.cellX === Math.floor(placementPreviewCell.xCell) &&
                        ov.cellY === Math.floor(placementPreviewCell.yCell)
                    );

                    return (
                      <div
                        aria-hidden="true"
                        className="rounded-full flex flex-col items-center justify-center font-bold"
                        style={{
                          position: 'absolute',
                          left: `${leftPx}px`,
                          top: `${topPx}px`,
                          width: `${pxSize}px`,
                          height: `${pxSize}px`,
                          zIndex: 35,
                          pointerEvents: 'none',
                          opacity: 0.85,
                          border: cellBlocked ? '3px dashed #ef4444' : '3px dashed #34d399',
                          background: activePlacingCreature.avatarUrl
                            ? `center / cover no-repeat url(${activePlacingCreature.avatarUrl})`
                            : 'rgba(15, 23, 42, 0.88)',
                          color: '#f8fafc',
                          boxShadow: cellBlocked
                            ? '0 0 18px rgba(239, 68, 68, 0.7)'
                            : '0 0 18px rgba(52, 211, 153, 0.7)',
                        }}
                      >
                        {!activePlacingCreature.avatarUrl && (
                          <span style={{ fontSize: `${Math.max(11, Math.round(pxSize * 0.32))}px` }}>
                            {activePlacingCreature.name.slice(0, 2).toUpperCase()}
                          </span>
                        )}
                      </div>
                    );
                  })()}

                <WebGlLightingOverlay
                  widthPx={currentMap.widthPx}
                  heightPx={currentMap.heightPx}
                  gridCols={effectiveGridCols}
                  gridRows={effectiveGridRows}
                  gridSizePx={effectiveSizePx}
                  gridOffsetXPx={effectiveOffX}
                  gridOffsetYPx={effectiveOffY}
                  ambientLight={currentMap.ambientLight}
                  visionStates={visionStates}
                  gmAuditOverlay={isGm && Boolean(effectiveViewerUserId)}
                  lights={gpuLightPoints}
                  weatherKind={activeWeatherKind}
                  gpuQuality={gpuQuality}
                />
              </>
            )}

            {/* MACRO MAP INDIVIDUAL FOG MASK (Unique Instance Mask ID!) */}
            {currentMap.mapType === 'macro' && (
              <svg
                width={currentMap.widthPx}
                height={currentMap.heightPx}
                style={{ position: 'absolute', inset: 0, zIndex: 18, pointerEvents: 'none' }}
              >
                {effectiveViewerUserId ? (
                  <>
                    <defs>
                      <mask id={`${uidPrefix}-macro-fog`}>
                        <rect width="100%" height="100%" fill="white" />
                        {activeMacroShapes.map((s) =>
                          s.kind === 'circle' ? (
                            <circle
                              key={s.id}
                              cx={`${s.xPct}%`}
                              cy={`${s.yPct}%`}
                              r={`${s.radiusPct ?? 15}%`}
                              fill="black"
                            />
                          ) : (
                            <rect
                              key={s.id}
                              x={`${s.xPct - (s.widthPct ?? 20) / 2}%`}
                              y={`${s.yPct - (s.heightPct ?? 20) / 2}%`}
                              width={`${s.widthPct ?? 20}%`}
                              height={`${s.heightPct ?? 20}%`}
                              fill="black"
                            />
                          )
                        )}
                      </mask>
                    </defs>
                    <rect
                      width="100%"
                      height="100%"
                      fill="#0b0d13"
                      fillOpacity={isGm ? 0.8 : 0.97}
                      mask={`url(#${uidPrefix}-macro-fog)`}
                    />
                  </>
                ) : (
                  isEditMode &&
                  activeMacroShapes.map((s) =>
                    s.kind === 'circle' ? (
                      <circle
                        key={s.id}
                        cx={`${s.xPct}%`}
                        cy={`${s.yPct}%`}
                        r={`${s.radiusPct ?? 15}%`}
                        fill="rgba(245, 158, 11, 0.08)"
                        stroke="rgba(245, 158, 11, 0.65)"
                        strokeDasharray="8 5"
                        strokeWidth={2}
                      />
                    ) : null
                  )
                )}
              </svg>
            )}

            {/* CLEAN THEMED PINS (Icon Only -> Text on Hover / Focus / Click!) */}
            {visiblePinsOnMap.map(renderPinMarker)}

            {/* ==============================================================
                LIVE CREATION PREVIEWS (1px-Anchored Walls, Fences, Doors, Windows, Lights, Macro Fog & Pins!)
                Rendered at zIndex 36 so previews stay 100% visible even in dark dungeons!
               ============================================================== */}
            {(Boolean(aimingLightId) ||
              (isEditMode &&
                (hoverAnchor ||
                  wallAnchor ||
                  lightFocusOrigin ||
                  newPinCoords ||
                  roomDraftPoints.length > 0))) && (
              <>
                {/* 1. SVG Geometry Preview Layer (Walls, Rooms, Passable Walls, Doors, Windows, Lights & Macro Fog) */}
                <svg
                  width={currentMap.widthPx}
                  height={currentMap.heightPx}
                  aria-hidden="true"
                  style={{ position: 'absolute', inset: 0, zIndex: 36, pointerEvents: 'none' }}
                >
                  {/* Live Room Area Draft Preview (`define_room`) */}
                  {currentMap.mapType === 'tactical' &&
                    gmTool === 'define_room' &&
                    (roomDraftPoints.length > 0 || hoverAnchor) &&
                    (() => {
                      const cursorPt: MapRoomPoint | null = hoverAnchor
                        ? { x: hoverAnchor.exactCellX, y: hoverAnchor.exactCellY }
                        : null;
                      if (roomShapeMode === 'rect' && roomDraftPoints.length === 1 && cursorPt) {
                        const p1 = roomDraftPoints[0]!;
                        const xPx = effectiveOffX + Math.min(p1.x, cursorPt.x) * effectiveSizePx;
                        const yPx = effectiveOffY + Math.min(p1.y, cursorPt.y) * effectiveSizePx;
                        const wPx = Math.abs(cursorPt.x - p1.x) * effectiveSizePx;
                        const hPx = Math.abs(cursorPt.y - p1.y) * effectiveSizePx;
                        return (
                          <rect
                            x={xPx}
                            y={yPx}
                            width={wPx}
                            height={hPx}
                            fill="rgba(217, 119, 6, 0.22)"
                            stroke="#fbbf24"
                            strokeDasharray="7 4"
                            strokeWidth={Math.max(2.5, 3 / Math.min(1, zoom))}
                          />
                        );
                      }
                      const pts = cursorPt ? [...roomDraftPoints, cursorPt] : roomDraftPoints;
                      if (pts.length === 0) return null;
                      const polyStr = pts
                        .map(
                          (p) =>
                            `${effectiveOffX + p.x * effectiveSizePx},${effectiveOffY + p.y * effectiveSizePx}`
                        )
                        .join(' ');
                      return (
                        <g>
                          {pts.length >= 2 && (
                            <polygon
                              points={polyStr}
                              fill="rgba(217, 119, 6, 0.18)"
                              stroke="#fbbf24"
                              strokeDasharray="6 4"
                              strokeWidth={Math.max(2.2, 2.8 / Math.min(1, zoom))}
                            />
                          )}
                          {pts.map((p, idx) => (
                            <circle
                              key={`rm-pt-${idx}`}
                              cx={effectiveOffX + p.x * effectiveSizePx}
                              cy={effectiveOffY + p.y * effectiveSizePx}
                              r={Math.max(4.5, 5.5 / Math.min(1, zoom))}
                              fill={idx === 0 ? '#34d399' : '#fbbf24'}
                              stroke="#0f172a"
                              strokeWidth={2}
                            />
                          ))}
                        </g>
                      );
                    })()}

                  {/* Segment Tools Live Preview (`draw_wall`, `draw_passable_wall`, `draw_door`, `draw_window`) */}
                  {currentMap.mapType === 'tactical' &&
                    isSegmentDrawTool(gmTool) &&
                    (() => {
                      const previewColor =
                        gmTool === 'draw_passable_wall'
                          ? '#a3e635'
                          : gmTool === 'draw_door'
                            ? '#f59e0b'
                            : gmTool === 'draw_window'
                              ? '#38bdf8'
                              : '#f87171';
                      const anchorR = Math.max(4.5, 5.5 / Math.min(1, zoom));
                      const crossSpan = Math.max(9, 11 / Math.min(1, zoom));
                      const isRectRoom =
                        (gmTool === 'draw_wall' || gmTool === 'draw_passable_wall') &&
                        edgeBuildMode === 'rect';
                      const activePt = hoverAnchor ?? wallAnchor;
                      const snapRingColor =
                        activePt?.snapKind === 'close_loop'
                          ? '#34d399'
                          : activePt?.snapKind === 'vertex'
                            ? '#facc15'
                            : activePt?.snapKind === 'midpoint'
                              ? '#c084fc'
                              : activePt?.snapKind === 'edge'
                                ? '#38bdf8'
                                : previewColor;

                      return (
                        <g>
                          {/* Smart Orthogonal Alignment Guides */}
                          {activePt?.smartGuides.map((g, idx) => (
                            <line
                              key={`sg-${idx}`}
                              x1={g.x1}
                              y1={g.y1}
                              x2={g.x2}
                              y2={g.y2}
                              stroke="#38bdf8"
                              strokeOpacity={0.85}
                              strokeDasharray="4 4"
                              strokeWidth={Math.max(1.3, 1.6 / Math.min(1, zoom))}
                            />
                          ))}

                          {/* Highlight Chain Origin Vertex so Closing a Room Polygon is Obvious */}
                          {wallAnchor &&
                            chainOriginAnchor &&
                            !isRectRoom &&
                            (wallAnchor.pxX !== chainOriginAnchor.pxX ||
                              wallAnchor.pxY !== chainOriginAnchor.pxY) && (
                              <circle
                                cx={chainOriginAnchor.pxX}
                                cy={chainOriginAnchor.pxY}
                                r={anchorR * 1.45}
                                fill="rgba(52, 211, 153, 0.16)"
                                stroke="#34d399"
                                strokeDasharray="3 2"
                                strokeWidth={Math.max(1.8, 2.2 / Math.min(1, zoom))}
                              />
                            )}

                          {!wallAnchor && hoverAnchor && (
                            <>
                              <line
                                x1={hoverAnchor.pxX - crossSpan}
                                y1={hoverAnchor.pxY}
                                x2={hoverAnchor.pxX + crossSpan}
                                y2={hoverAnchor.pxY}
                                stroke={snapRingColor}
                                strokeWidth={Math.max(1.5, 1.8 / Math.min(1, zoom))}
                              />
                              <line
                                x1={hoverAnchor.pxX}
                                y1={hoverAnchor.pxY - crossSpan}
                                x2={hoverAnchor.pxX}
                                y2={hoverAnchor.pxY + crossSpan}
                                stroke={snapRingColor}
                                strokeWidth={Math.max(1.5, 1.8 / Math.min(1, zoom))}
                              />
                              <circle
                                cx={hoverAnchor.pxX}
                                cy={hoverAnchor.pxY}
                                r={
                                  hoverAnchor.snapKind !== 'none' && hoverAnchor.snapKind !== 'grid'
                                    ? anchorR * 1.35
                                    : anchorR
                                }
                                fill="rgba(15, 23, 42, 0.85)"
                                stroke={snapRingColor}
                                strokeWidth={Math.max(2.2, 2.6 / Math.min(1, zoom))}
                              />
                            </>
                          )}

                          {wallAnchor &&
                            (() => {
                              const endPt = hoverAnchor ?? wallAnchor;
                              if (isRectRoom) {
                                const rx = Math.min(wallAnchor.pxX, endPt.pxX);
                                const ry = Math.min(wallAnchor.pxY, endPt.pxY);
                                const rw = Math.abs(endPt.pxX - wallAnchor.pxX);
                                const rh = Math.abs(endPt.pxY - wallAnchor.pxY);
                                return (
                                  <>
                                    <rect
                                      x={rx}
                                      y={ry}
                                      width={rw}
                                      height={rh}
                                      fill={
                                        gmTool === 'draw_passable_wall'
                                          ? 'rgba(163, 230, 53, 0.08)'
                                          : 'rgba(248, 113, 113, 0.08)'
                                      }
                                      stroke="rgba(15, 23, 42, 0.85)"
                                      strokeWidth={Math.max(7, 8 / Math.min(1, zoom))}
                                    />
                                    <rect
                                      x={rx}
                                      y={ry}
                                      width={rw}
                                      height={rh}
                                      fill="none"
                                      stroke={previewColor}
                                      strokeWidth={Math.max(4.2, 5 / Math.min(1, zoom))}
                                      strokeDasharray={
                                        gmTool === 'draw_passable_wall' ? '7 5' : undefined
                                      }
                                    />
                                    <circle
                                      cx={wallAnchor.pxX}
                                      cy={wallAnchor.pxY}
                                      r={anchorR}
                                      fill="#0f172a"
                                      stroke={previewColor}
                                      strokeWidth={2.2}
                                    />
                                    <circle
                                      cx={endPt.pxX}
                                      cy={endPt.pxY}
                                      r={anchorR * 1.2}
                                      fill={snapRingColor}
                                      stroke="#0f172a"
                                      strokeWidth={2}
                                    />
                                  </>
                                );
                              }

                              return (
                                <>
                                  <line
                                    x1={wallAnchor.pxX}
                                    y1={wallAnchor.pxY}
                                    x2={endPt.pxX}
                                    y2={endPt.pxY}
                                    stroke="rgba(15, 23, 42, 0.85)"
                                    strokeWidth={Math.max(7, 8 / Math.min(1, zoom))}
                                    strokeLinecap="round"
                                  />
                                  <line
                                    x1={wallAnchor.pxX}
                                    y1={wallAnchor.pxY}
                                    x2={endPt.pxX}
                                    y2={endPt.pxY}
                                    stroke={previewColor}
                                    strokeWidth={Math.max(4.2, 5 / Math.min(1, zoom))}
                                    strokeDasharray={
                                      gmTool === 'draw_passable_wall'
                                        ? '7 5'
                                        : gmTool === 'draw_door'
                                          ? '10 4'
                                          : undefined
                                    }
                                    strokeLinecap="round"
                                  />
                                  {gmTool === 'draw_window' && (
                                    <line
                                      x1={wallAnchor.pxX}
                                      y1={wallAnchor.pxY}
                                      x2={endPt.pxX}
                                      y2={endPt.pxY}
                                      stroke="#e0f2fe"
                                      strokeWidth={Math.max(1.6, 2 / Math.min(1, zoom))}
                                      strokeDasharray="5 5"
                                      strokeLinecap="round"
                                    />
                                  )}
                                  <circle
                                    cx={wallAnchor.pxX}
                                    cy={wallAnchor.pxY}
                                    r={anchorR}
                                    fill="#0f172a"
                                    stroke={previewColor}
                                    strokeWidth={Math.max(2.2, 2.6 / Math.min(1, zoom))}
                                  />
                                  <circle
                                    cx={endPt.pxX}
                                    cy={endPt.pxY}
                                    r={
                                      endPt.snapKind !== 'none' && endPt.snapKind !== 'grid'
                                        ? anchorR * 1.35
                                        : anchorR
                                    }
                                    fill={snapRingColor}
                                    stroke="#0f172a"
                                    strokeWidth={Math.max(1.8, 2.2 / Math.min(1, zoom))}
                                  />
                                </>
                              );
                            })()}
                        </g>
                      );
                    })()}

                  {/* Fixed & Directional Light Live Preview (`add_light` OR `aimingLightId`) */}
                  {currentMap.mapType === 'tactical' &&
                    ((isEditMode && gmTool === 'add_light' && (hoverAnchor || lightFocusOrigin)) ||
                      (Boolean(aimingLightId) && hoverAnchor)) &&
                    (() => {
                      if (aimingLightId && hoverAnchor) {
                        const targetLt = mapLights.find((l) => l.id === aimingLightId);
                        if (!targetLt || targetLt.xCell === null || targetLt.yCell === null) {
                          return null;
                        }
                        const ox = effectiveOffX + targetLt.xCell * effectiveSizePx;
                        const oy = effectiveOffY + targetLt.yCell * effectiveSizePx;
                        const deg =
                          ((Math.atan2(hoverAnchor.pxY - oy, hoverAnchor.pxX - ox) * 180) /
                            Math.PI +
                            360) %
                          360;
                        const dimR = targetLt.dimRadiusCells * effectiveSizePx;
                        const brightR = targetLt.brightRadiusCells * effectiveSizePx;
                        const effShape = targetLt.shape === 'radial' ? 'cone' : targetLt.shape;
                        return (
                          <g>
                            {effShape === 'beam' ? (
                              <polygon
                                points={buildLightBeamSvgPolygon(
                                  ox,
                                  oy,
                                  dimR,
                                  Math.max(8, targetLt.beamWidthCells * effectiveSizePx),
                                  deg
                                )}
                                fill={targetLt.color}
                                fillOpacity={0.18}
                                stroke={targetLt.color}
                                strokeDasharray="6 4"
                                strokeWidth={Math.max(2, 2.5 / Math.min(1, zoom))}
                              />
                            ) : (
                              <>
                                <path
                                  d={buildLightConeSvgPath(
                                    ox,
                                    oy,
                                    dimR,
                                    deg,
                                    targetLt.coneAngleDeg >= 360 ? 60 : targetLt.coneAngleDeg
                                  )}
                                  fill={targetLt.color}
                                  fillOpacity={0.12}
                                  stroke={targetLt.color}
                                  strokeDasharray="6 4"
                                  strokeWidth={Math.max(1.8, 2.2 / Math.min(1, zoom))}
                                />
                                <path
                                  d={buildLightConeSvgPath(
                                    ox,
                                    oy,
                                    brightR,
                                    deg,
                                    targetLt.coneAngleDeg >= 360 ? 60 : targetLt.coneAngleDeg
                                  )}
                                  fill={targetLt.color}
                                  fillOpacity={0.2}
                                  stroke={targetLt.color}
                                  strokeWidth={Math.max(2, 2.5 / Math.min(1, zoom))}
                                />
                              </>
                            )}
                          </g>
                        );
                      }

                      const originPt = lightFocusOrigin ?? hoverAnchor;
                      if (!originPt) return null;
                      const endPt = hoverAnchor ?? originPt;
                      const dimR = Math.max(lightBrightDraft, lightDimDraft) * effectiveSizePx;
                      const brightR = lightBrightDraft * effectiveSizePx;
                      const deg =
                        lightFocusOrigin &&
                        Math.hypot(endPt.pxX - originPt.pxX, endPt.pxY - originPt.pxY) > 1
                          ? ((Math.atan2(endPt.pxY - originPt.pxY, endPt.pxX - originPt.pxX) *
                              180) /
                              Math.PI +
                              360) %
                            360
                          : 0;

                      if (lightShapeDraft === 'cone') {
                        return (
                          <g>
                            <path
                              d={buildLightConeSvgPath(
                                originPt.pxX,
                                originPt.pxY,
                                dimR,
                                deg,
                                lightConeAngleDraft
                              )}
                              fill={lightColorDraft}
                              fillOpacity={0.1}
                              stroke={lightColorDraft}
                              strokeDasharray="8 6"
                              strokeWidth={Math.max(1.5, 2 / Math.min(1, zoom))}
                            />
                            <path
                              d={buildLightConeSvgPath(
                                originPt.pxX,
                                originPt.pxY,
                                brightR,
                                deg,
                                lightConeAngleDraft
                              )}
                              fill={lightColorDraft}
                              fillOpacity={0.18}
                              stroke={lightColorDraft}
                              strokeWidth={Math.max(1.8, 2.2 / Math.min(1, zoom))}
                            />
                            <circle
                              cx={originPt.pxX}
                              cy={originPt.pxY}
                              r={Math.max(5, 6 / Math.min(1, zoom))}
                              fill={lightColorDraft}
                              stroke="#0f172a"
                              strokeWidth={2}
                            />
                          </g>
                        );
                      }

                      if (lightShapeDraft === 'beam') {
                        const wPx = Math.max(8, lightBeamWidthDraft * effectiveSizePx);
                        return (
                          <g>
                            <polygon
                              points={buildLightBeamSvgPolygon(
                                originPt.pxX,
                                originPt.pxY,
                                dimR,
                                wPx * 1.35,
                                deg
                              )}
                              fill={lightColorDraft}
                              fillOpacity={0.1}
                              stroke={lightColorDraft}
                              strokeDasharray="8 5"
                              strokeWidth={Math.max(1.5, 2 / Math.min(1, zoom))}
                            />
                            <polygon
                              points={buildLightBeamSvgPolygon(
                                originPt.pxX,
                                originPt.pxY,
                                brightR,
                                wPx,
                                deg
                              )}
                              fill={lightColorDraft}
                              fillOpacity={0.2}
                              stroke={lightColorDraft}
                              strokeWidth={Math.max(1.8, 2.2 / Math.min(1, zoom))}
                            />
                            <circle
                              cx={originPt.pxX}
                              cy={originPt.pxY}
                              r={Math.max(5, 6 / Math.min(1, zoom))}
                              fill={lightColorDraft}
                              stroke="#0f172a"
                              strokeWidth={2}
                            />
                          </g>
                        );
                      }

                      return (
                        <g>
                          <circle
                            cx={originPt.pxX}
                            cy={originPt.pxY}
                            r={dimR}
                            fill={lightColorDraft}
                            fillOpacity={0.07}
                            stroke={lightColorDraft}
                            strokeOpacity={0.5}
                            strokeDasharray="8 6"
                            strokeWidth={Math.max(1.5, 2 / Math.min(1, zoom))}
                          />
                          <circle
                            cx={originPt.pxX}
                            cy={originPt.pxY}
                            r={brightR}
                            fill={lightColorDraft}
                            fillOpacity={0.14}
                            stroke={lightColorDraft}
                            strokeOpacity={0.85}
                            strokeDasharray="5 4"
                            strokeWidth={Math.max(1.8, 2.2 / Math.min(1, zoom))}
                          />
                          <circle
                            cx={originPt.pxX}
                            cy={originPt.pxY}
                            r={Math.max(5, 6 / Math.min(1, zoom))}
                            fill={lightColorDraft}
                            stroke="#0f172a"
                            strokeWidth={2}
                          />
                        </g>
                      );
                    })()}

                  {/* Macro Fog Reveal Circle Live Preview (`macro_reveal`) */}
                  {currentMap.mapType === 'macro' &&
                    gmTool === 'macro_reveal' &&
                    hoverAnchor && (
                      <circle
                        cx={`${hoverAnchor.xPct}%`}
                        cy={`${hoverAnchor.yPct}%`}
                        r={`${macroRevealRadius}%`}
                        fill="rgba(245, 158, 11, 0.14)"
                        stroke="#fbbf24"
                        strokeDasharray="8 5"
                        strokeWidth={Math.max(2, 2.5 / Math.min(1, zoom))}
                      />
                    )}
                </svg>

                {/* 2. Live Door / Window Badge & Pixel/Angle Readout Pill During Segment Creation */}
                {currentMap.mapType === 'tactical' &&
                  isSegmentDrawTool(gmTool) &&
                  (hoverAnchor || wallAnchor) &&
                  (() => {
                    const endPt = hoverAnchor ?? wallAnchor!;
                    const midX = wallAnchor ? (wallAnchor.pxX + endPt.pxX) / 2 : endPt.pxX;
                    const midY = wallAnchor ? (wallAnchor.pxY + endPt.pxY) / 2 : endPt.pxY;
                    const dxPx = wallAnchor ? endPt.pxX - wallAnchor.pxX : 0;
                    const dyPx = wallAnchor ? endPt.pxY - wallAnchor.pxY : 0;
                    const lenPx = Math.round(Math.hypot(dxPx, dyPx));
                    const angleDeg =
                      lenPx > 0
                        ? Math.round(((Math.atan2(-dyPx, dxPx) * 180) / Math.PI + 360) % 360)
                        : 0;
                    const lenMeters = (
                      (Math.hypot(dxPx, dyPx) / effectiveSizePx) *
                      currentMap.metersPerCell
                    ).toFixed(2);

                    return (
                      <>
                        {/* Center Door / Window Badge Preview while stretching between Point 1 and Point 2 */}
                        {wallAnchor &&
                          lenPx >= 4 &&
                          (gmTool === 'draw_door' || gmTool === 'draw_window') && (
                            <div
                              aria-hidden="true"
                              className={`${gmTool === 'draw_window' ? 'rounded-lg' : 'rounded-full'} border flex items-center justify-center shadow-lg`}
                              style={{
                                position: 'absolute',
                                left: `${midX - 14}px`,
                                top: `${midY - 14}px`,
                                width: '28px',
                                height: '28px',
                                transform: `scale(${pinInvScale})`,
                                zIndex: 37,
                                pointerEvents: 'none',
                                opacity: 0.9,
                                background:
                                  gmTool === 'draw_window' ? '#0c4a6e' : 'var(--bg-surface)',
                                borderColor:
                                  gmTool === 'draw_window' ? '#38bdf8' : 'var(--accent-amber)',
                                color:
                                  gmTool === 'draw_window' ? '#e0f2fe' : 'var(--accent-amber)',
                              }}
                            >
                              {gmTool === 'draw_window' ? (
                                <WindowPaneGlyph />
                              ) : (
                                <DoorClosed size={13} aria-hidden="true" />
                              )}
                            </div>
                          )}

                        {/* Crisp Floating Pixel, Angle & Edge-Snap Readout Badge */}
                        <div
                          aria-hidden="true"
                          className="px-2 py-0.5 rounded-md border font-mono-tabular font-bold text-[10px] whitespace-nowrap shadow-lg"
                          style={{
                            position: 'absolute',
                            left: `${endPt.pxX}px`,
                            top: `${endPt.pxY}px`,
                            transform: `translate(-50%, calc(-100% - 14px)) scale(${pinInvScale})`,
                            transformOrigin: '50% 100%',
                            zIndex: 38,
                            pointerEvents: 'none',
                            background: 'rgba(15, 23, 42, 0.92)',
                            borderColor:
                              endPt.snapKind === 'close_loop'
                                ? '#34d399'
                                : endPt.snappedToWall
                                  ? '#38bdf8'
                                  : 'var(--accent-amber)',
                            color: '#f8fafc',
                          }}
                        >
                          {(() => {
                            const snapTag =
                              endPt.snapKind === 'close_loop'
                                ? ' • ⬡ Fechar polígono'
                                : endPt.snapKind === 'vertex'
                                  ? ' • ◆ Vértice'
                                  : endPt.snapKind === 'midpoint'
                                    ? ' • ▲ Meio'
                                    : endPt.snapKind === 'edge'
                                      ? ' • ┬ Na aresta'
                                      : '';
                            const isRect =
                              (gmTool === 'draw_wall' || gmTool === 'draw_passable_wall') &&
                              edgeBuildMode === 'rect';
                            if (wallAnchor && isRect) {
                              const wPx = Math.round(Math.abs(dxPx));
                              const hPx = Math.round(Math.abs(dyPx));
                              const wM = (
                                (Math.abs(dxPx) / effectiveSizePx) *
                                currentMap.metersPerCell
                              ).toFixed(1);
                              const hM = (
                                (Math.abs(dyPx) / effectiveSizePx) *
                                currentMap.metersPerCell
                              ).toFixed(1);
                              return `Cômodo ${wPx}×${hPx}px (${wM}×${hM}m)${snapTag}`;
                            }
                            let carveTag = '';
                            if (
                              wallAnchor &&
                              lenPx >= 4 &&
                              (gmTool === 'draw_door' || gmTool === 'draw_window')
                            ) {
                              const carved = carveOpeningInCollinearWalls(
                                mapWalls,
                                wallAnchor.exactCellX,
                                wallAnchor.exactCellY,
                                endPt.exactCellX,
                                endPt.exactCellY,
                                Math.max(0.24, 10 / Math.max(16, effectiveSizePx))
                              );
                              if (carved.deletedWallIds.length > 0) {
                                carveTag =
                                  carved.replacementSegments.length >= 2
                                    ? ` • ✂️ Divide aresta (${carved.replacementSegments.length} partes)`
                                    : ' • ✂️ Substitui trecho da parede';
                              }
                            }
                            return wallAnchor
                              ? `${lenPx}px • ${angleDeg}° (${lenMeters}m)${snapTag}${carveTag}`
                              : `(${Math.round(endPt.pxX)}, ${Math.round(endPt.pxY)})px${snapTag}`;
                          })()}
                        </div>
                      </>
                    );
                  })()}

                {/* 3. Live Ghost Pin Preview (Hovering before click AND while filling out New Pin dialog!) */}
                {(gmTool === 'add_pin' || Boolean(newPinCoords)) &&
                  (() => {
                    const pt = newPinCoords ?? hoverAnchor;
                    if (!pt) return null;
                    const previewPinType = newPinCoords
                      ? pinType
                      : currentMap.mapType === 'macro'
                        ? 'portal'
                        : 'location';
                    const previewLabel = newPinCoords
                      ? pinTitle.trim() || 'Novo Pino'
                      : `Novo Pino • (${Math.round(pt.pxX)}, ${Math.round(pt.pxY)})px`;

                    return (
                      <div
                        aria-hidden="true"
                        style={{
                          position: 'absolute',
                          left: `${pt.pxX}px`,
                          top: `${pt.pxY}px`,
                          transform: `translate(-50%, -100%) scale(${pinInvScale})`,
                          transformOrigin: '50% 100%',
                          zIndex: 39,
                          pointerEvents: 'none',
                          opacity: 0.9,
                        }}
                      >
                        <div className="rpg-map-pin-card text-[11px] font-bold whitespace-nowrap px-2.5 py-1">
                          {previewLabel}
                        </div>
                        <div
                          className="rpg-map-pin-btn"
                          style={{
                            borderStyle: 'dashed',
                            boxShadow: '0 0 18px rgba(245, 158, 11, 0.65)',
                          }}
                        >
                          {renderPinGlyph(previewPinType)}
                        </div>
                      </div>
                    );
                  })()}
              </>
            )}

            {/* ==============================================================
                STAGE 4 REAL-TIME TEAMMATE DRAG GHOSTS & MAP BEACON PINGS
               ============================================================== */}
            {currentMap.mapType === 'tactical' &&
              Object.values(remoteDrags)
                .filter((d) => d.mapId === currentMap.id)
                .map((drag) => {
                  const tok = rawMapTokens.find((t) => t.id === drag.tokenId);
                  if (!tok) return null;
                  const pxSize = Math.max(24, tok.sizeFootprint * effectiveSizePx - 4);
                  const leftPx = effectiveOffX + drag.xCell * effectiveSizePx + 2;
                  const topPx = effectiveOffY + drag.yCell * effectiveSizePx + 2;
                  return (
                    <div
                      key={`remote-drag-${drag.tokenId}`}
                      aria-hidden="true"
                      className="rounded-full flex items-center justify-center font-bold"
                      style={{
                        position: 'absolute',
                        left: `${leftPx}px`,
                        top: `${topPx}px`,
                        width: `${pxSize}px`,
                        height: `${pxSize}px`,
                        zIndex: 34,
                        pointerEvents: 'none',
                        border: '3px dashed #38bdf8',
                        background: 'rgba(14, 165, 233, 0.24)',
                        boxShadow: '0 0 16px rgba(56, 189, 248, 0.6)',
                      }}
                    >
                      <span
                        className="px-1.5 py-0.5 rounded font-bold text-[10px] whitespace-nowrap"
                        style={{
                          position: 'absolute',
                          top: '-22px',
                          background: '#0c4a6e',
                          color: '#e0f2fe',
                          border: '1px solid #38bdf8',
                          transform: `scale(${pinInvScale})`,
                        }}
                      >
                        {drag.senderName} movendo...
                      </span>
                    </div>
                  );
                })}

            {activePings
              .filter((p) => p.mapId === currentMap.id)
              .map((ping) => {
                const pxX = (ping.xPct / 100) * currentMap.widthPx;
                const pxY = (ping.yPct / 100) * currentMap.heightPx;
                return (
                  <div
                    key={ping.pingId}
                    aria-hidden="true"
                    style={{
                      position: 'absolute',
                      left: `${pxX}px`,
                      top: `${pxY}px`,
                      width: '14px',
                      height: '14px',
                      transform: `translate(-50%, -50%) scale(${pinInvScale})`,
                      zIndex: 41,
                      pointerEvents: 'none',
                      ['--ping-color' as string]: ping.color,
                    }}
                  >
                    <div className="rpg-map-ping-ring" />
                    <div className="rpg-map-ping-ring rpg-map-ping-ring-delayed" />
                    <div
                      style={{
                        width: '14px',
                        height: '14px',
                        borderRadius: '9999px',
                        background: ping.color,
                        border: '2px solid #0f172a',
                        boxShadow: `0 0 14px ${ping.color}`,
                      }}
                    />
                    <span
                      className="px-2 py-0.5 rounded-md font-bold text-[10px] whitespace-nowrap shadow-lg"
                      style={{
                        position: 'absolute',
                        left: '50%',
                        top: '-26px',
                        transform: 'translateX(-50%)',
                        background: 'rgba(15, 23, 42, 0.92)',
                        color: '#f8fafc',
                        border: `1px solid ${ping.color}`,
                      }}
                    >
                      📡 {ping.senderName}
                    </span>
                  </div>
                );
              })}
          </div>

          {/* ================================================================
              ALWAYS-VISIBLE FLOATING ZOOM & CAMERA BAR (Bottom-Right Corner)
             ================================================================ */}
          <div
            onPointerDown={(e) => e.stopPropagation()}
            className="rounded-xl border px-2.5 py-1.5 shadow-xl flex items-center gap-1.5"
            style={{
              position: 'absolute',
              right: '12px',
              bottom: '12px',
              zIndex: 42,
              background: 'color-mix(in srgb, var(--bg-surface) 94%, transparent)',
              borderColor: 'var(--border-strong)',
              backdropFilter: 'blur(8px)',
            }}
          >
            <button
              type="button"
              onClick={() => setZoomAnchoredCenter(zoom - 0.15)}
              aria-label="Diminuir zoom do mapa"
              title="Diminuir zoom"
              className="rpg-tool-btn !p-1.5"
            >
              <ZoomOut size={14} aria-hidden="true" />
            </button>

            <div className="w-24 sm:w-28 flex items-center">
              <RangeSliderWithCssVars
                aria-label="Barra de nível de zoom do mapa"
                min={20}
                max={250}
                step={5}
                value={Math.round(zoom * 100)}
                aria-valuetext={`${Math.round(zoom * 100)} por cento`}
                onChange={(e) => setZoomAnchoredCenter(Number(e.target.value) / 100)}
              />
            </div>

            <button
              type="button"
              onClick={() => setZoomAnchoredCenter(zoom + 0.15)}
              aria-label="Aumentar zoom do mapa"
              title="Aumentar zoom"
              className="rpg-tool-btn !p-1.5"
            >
              <ZoomIn size={14} aria-hidden="true" />
            </button>

            <span className="font-mono-tabular font-bold min-w-11 text-center">
              {Math.round(zoom * 100)}%
            </span>

            <button
              type="button"
              onClick={fitMapToViewport}
              aria-label="Ajustar mapa à janela"
              title="Ajustar à janela"
              className="rpg-tool-btn !px-2 !py-1 border"
              style={{ borderColor: 'var(--border-subtle)' }}
            >
              <Maximize2 size={13} aria-hidden="true" />
              <span className="hidden sm:inline">Ajustar</span>
            </button>

            {/* Compact Single-Pointer Pan D-Pad */}
            <div className="hidden md:flex items-center gap-0.5 pl-1 border-l" style={{ borderColor: 'var(--border-subtle)' }}>
              <button
                type="button"
                onClick={() => setPan((p) => ({ ...p, x: p.x + 90 }))}
                aria-label="Mover visão para esquerda"
                className="rpg-tool-btn !p-1"
              >
                <ArrowLeft size={13} aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => setPan((p) => ({ ...p, y: p.y + 90 }))}
                aria-label="Mover visão para cima"
                className="rpg-tool-btn !p-1"
              >
                <ArrowUp size={13} aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => setPan((p) => ({ ...p, y: p.y - 90 }))}
                aria-label="Mover visão para baixo"
                className="rpg-tool-btn !p-1"
              >
                <ArrowDown size={13} aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => setPan((p) => ({ ...p, x: p.x - 90 }))}
                aria-label="Mover visão para direita"
                className="rpg-tool-btn !p-1"
              >
                <ArrowRight size={13} aria-hidden="true" />
              </button>
            </div>
          </div>

          {/* ================================================================
              FLOATING DRAGGABLE GRID CALIBRATOR (`isCalibrating`)
             ================================================================ */}
          {isCalibrating && currentMap.mapType === 'tactical' && (
            <div
              ref={calPanelRef}
              onPointerDown={(e) => e.stopPropagation()}
              className="rounded-2xl border p-3.5 shadow-2xl flex flex-col gap-2.5 w-72"
              style={{
                position: 'absolute',
                left: `${calPos.left}px`,
                top: `${calPos.top}px`,
                zIndex: 45,
                background: 'color-mix(in srgb, var(--bg-surface) 96%, transparent)',
                borderColor: 'var(--accent-amber)',
                backdropFilter: 'blur(10px)',
              }}
            >
              <div
                className="flex items-center justify-between gap-2 pb-1.5 border-b"
                style={{ borderColor: 'var(--border-subtle)' }}
              >
                <strong className="font-display text-xs">Calibrador de Grid</strong>
                <button
                  ref={calHandleRef}
                  type="button"
                  aria-label="Alça do painel calibrador. Use as setas do teclado para mover."
                  className={`rpg-drag-handle p-1.5 rounded-lg border ${calDragging ? 'dragging' : ''}`}
                  style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-elevated)' }}
                  onPointerDown={(e) => {
                    if (e.button !== 0 || !calPanelRef.current) return;
                    const rect = calPanelRef.current.getBoundingClientRect();
                    calDragOffsetRef.current = {
                      x: e.clientX - rect.left,
                      y: e.clientY - rect.top,
                    };
                    e.currentTarget.setPointerCapture(e.pointerId);
                  }}
                  onPointerMove={(e) => {
                    if (!e.currentTarget.hasPointerCapture(e.pointerId) || !viewportRef.current) {
                      return;
                    }
                    setCalDragging(true);
                    const vpRect = viewportRef.current.getBoundingClientRect();
                    const next = clampCalibratorPosition(
                      e.clientX - vpRect.left - calDragOffsetRef.current.x,
                      e.clientY - vpRect.top - calDragOffsetRef.current.y
                    );
                    setCalPos(next);
                  }}
                  onLostPointerCapture={() => {
                    setCalDragging(false);
                    setSrStatusMessage('Painel calibrador reposicionado.');
                  }}
                  onKeyDown={(e) => {
                    const step = 15;
                    let dl = 0;
                    let dt = 0;
                    if (e.key === 'ArrowLeft') dl = -step;
                    else if (e.key === 'ArrowRight') dl = step;
                    else if (e.key === 'ArrowUp') dt = -step;
                    else if (e.key === 'ArrowDown') dt = step;
                    if (dl !== 0 || dt !== 0) {
                      e.preventDefault();
                      setCalPos((prev) => clampCalibratorPosition(prev.left + dl, prev.top + dt));
                      setSrStatusMessage('Painel calibrador movido.');
                    }
                  }}
                >
                  <GripHorizontal size={14} aria-hidden="true" />
                </button>
              </div>

              <div className="flex flex-col gap-0.5">
                <label htmlFor={`${uidPrefix}-size`} className="flex justify-between">
                  <span>Tamanho da Célula:</span>
                  <strong className="font-mono-tabular">{calSizePx}px</strong>
                </label>
                <RangeSliderWithCssVars
                  id={`${uidPrefix}-size`}
                  min={20}
                  max={180}
                  step={1}
                  value={calSizePx}
                  aria-valuetext={`${calSizePx} pixels`}
                  onChange={(e) => setCalSizePx(Number(e.target.value))}
                />
              </div>

              <div className="flex flex-col gap-0.5">
                <label htmlFor={`${uidPrefix}-offx`} className="flex justify-between">
                  <span>Offset Horizontal (X):</span>
                  <strong className="font-mono-tabular">{calOffX}px</strong>
                </label>
                <RangeSliderWithCssVars
                  id={`${uidPrefix}-offx`}
                  min={-120}
                  max={120}
                  step={1}
                  value={calOffX}
                  aria-valuetext={`${calOffX} pixels`}
                  onChange={(e) => setCalOffX(Number(e.target.value))}
                />
              </div>

              <div className="flex flex-col gap-0.5">
                <label htmlFor={`${uidPrefix}-offy`} className="flex justify-between">
                  <span>Offset Vertical (Y):</span>
                  <strong className="font-mono-tabular">{calOffY}px</strong>
                </label>
                <RangeSliderWithCssVars
                  id={`${uidPrefix}-offy`}
                  min={-120}
                  max={120}
                  step={1}
                  value={calOffY}
                  aria-valuetext={`${calOffY} pixels`}
                  onChange={(e) => setCalOffY(Number(e.target.value))}
                />
              </div>

              <div className="flex flex-col gap-0.5">
                <label htmlFor={`${uidPrefix}-op`} className="flex justify-between">
                  <span>Opacidade da Grade:</span>
                  <strong className="font-mono-tabular">{Math.round(calOpacity * 100)}%</strong>
                </label>
                <RangeSliderWithCssVars
                  id={`${uidPrefix}-op`}
                  min={5}
                  max={100}
                  step={5}
                  value={Math.round(calOpacity * 100)}
                  aria-valuetext={`${Math.round(calOpacity * 100)} por cento`}
                  onChange={(e) => setCalOpacity(Number(e.target.value) / 100)}
                />
              </div>

              <div className="flex items-center justify-between gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setCalPos({ left: 16, top: 16 })}
                  className="px-2.5 py-1.5 rounded-xl border cursor-pointer"
                  style={{ borderColor: 'var(--border-subtle)' }}
                >
                  Ancorar Topo
                </button>
                <button
                  type="button"
                  disabled={calSaving}
                  onClick={() => void handleSaveCalibration()}
                  className="px-3.5 py-1.5 rounded-xl font-bold cursor-pointer"
                  style={{ background: 'var(--accent-amber)', color: 'var(--accent-amber-fg)' }}
                >
                  {calSaving ? 'Salvando...' : 'Salvar Grid'}
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* ====================================================================
          4. SELECTED TOKEN / VEHICLE INSPECTOR & COUPLING BAR
         ==================================================================== */}
      {selectedToken && currentMap?.mapType === 'tactical' && (
        <div
          className="rounded-xl border p-2.5 sm:p-3 flex flex-wrap items-center justify-between gap-2.5 shrink-0"
          style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
        >
          <div className="flex flex-wrap items-center gap-2.5">
            <strong className="font-display text-sm">{selectedToken.creatureName}</strong>
            {selectedToken.currentRoomName && (
              <span
                className="px-2.5 py-0.5 rounded-full font-bold"
                style={{
                  background: 'var(--accent-amber-soft)',
                  border: `1px solid ${selectedToken.currentRoomColor ?? 'var(--accent-amber)'}`,
                  color: 'var(--fg-primary)',
                }}
              >
                🏛️ {selectedToken.currentRoomName}
              </span>
            )}
            <span
              className="px-2 py-0.5 rounded-full border font-mono-tabular"
              style={{ borderColor: 'var(--border-subtle)', color: 'var(--fg-secondary)' }}
            >
              Célula ({selectedToken.xCell}, {selectedToken.yCell}) • Alcance:{' '}
              {selectedToken.effectiveMovementMeters}m
            </span>
            {selectedToken.isMovementLocked && (
              <span
                className="px-2 py-0.5 rounded-full font-bold"
                style={{ background: 'rgba(245,158,11,0.16)', color: 'var(--accent-amber)' }}
              >
                🔒 {selectedToken.movementLockTitle}
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {(isGm ||
              selectedToken.controllerUserId === currentUserId ||
              selectedToken.ownerUserId === currentUserId) && (
              <label className="flex items-center gap-1.5">
                <span style={{ color: 'var(--fg-muted)' }}>🐎 Montaria:</span>
                <select
                  value={selectedToken.mountedOnTokenId ?? ''}
                  onChange={(e) =>
                    void apiFetch(`/api/tokens/${selectedToken.id}`, {
                      method: 'PATCH',
                      json: { mountedOnTokenId: e.target.value || null },
                    }).then(() => onRefresh())
                  }
                  className="px-2 py-1 rounded-lg border"
                  style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
                >
                  <option value="">Desmontado (Independente)</option>
                  {rawMapTokens
                    .filter(
                      (t) => t.id !== selectedToken.id && t.mountedOnTokenId !== selectedToken.id
                    )
                    .map((t) => (
                      <option key={t.id} value={t.id}>
                        Acoplado em {t.creatureName}
                      </option>
                    ))}
                </select>
              </label>
            )}

            {isGm && (
              <button
                type="button"
                onClick={() => {
                  setPlaceCreatureId(selectedToken.creatureId);
                  setPlacingCreatureId(selectedToken.creatureId);
                }}
                className="px-2.5 py-1 rounded-lg border font-semibold cursor-pointer"
                style={{ borderColor: 'var(--border-strong)', background: 'var(--bg-surface)' }}
                title="Escolher um novo quadrante no mapa para posicionar este token"
              >
                📍 Reposicionar
              </button>
            )}

            {isGm && (
              <button
                type="button"
                onClick={() =>
                  void apiFetch(`/api/tokens/${selectedToken.id}`, {
                    method: 'PATCH',
                    json: { isHidden: !selectedToken.isHidden },
                  }).then(() => onRefresh())
                }
                className="px-2.5 py-1 rounded-lg border flex items-center gap-1 cursor-pointer"
                style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-surface)' }}
              >
                {selectedToken.isHidden ? (
                  <>
                    <Eye size={13} aria-hidden="true" />
                    <span>Revelar Token</span>
                  </>
                ) : (
                  <>
                    <EyeOff size={13} aria-hidden="true" />
                    <span>Ocultar</span>
                  </>
                )}
              </button>
            )}

            <button
              type="button"
              onClick={() => {
                if (isFullscreen) void toggleFullscreen();
                onOpenCreatureSheet(selectedToken.creatureId);
              }}
              className="px-2.5 py-1 rounded-lg border font-semibold cursor-pointer"
              style={{ borderColor: 'var(--accent-amber)', color: 'var(--accent-amber)' }}
            >
              Abrir Ficha
            </button>

            {(isGm ||
              selectedToken.controllerUserId === currentUserId ||
              selectedToken.ownerUserId === currentUserId) && (
              <button
                type="button"
                onClick={() =>
                  void apiFetch(`/api/tokens/${selectedToken.id}`, {
                    method: 'DELETE',
                  }).then(() => {
                    setSelectedTokenId(null);
                    return onRefresh();
                  })
                }
                className="px-2.5 py-1 rounded-lg border font-semibold inline-flex items-center gap-1 cursor-pointer"
                style={{ borderColor: 'var(--border-subtle)', color: 'var(--status-err)' }}
                title="Retirar este token do mapa (a ficha continua salva na aventura)"
              >
                <Trash2 size={12} aria-hidden="true" />
                <span>Remover do Mapa</span>
              </button>
            )}
          </div>
        </div>
      )}

      {selectedMapVehicle && currentMap?.mapType === 'tactical' && (
        <div
          className="rounded-xl border p-2.5 sm:p-3 flex flex-wrap items-center justify-between gap-2.5 shrink-0"
          style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
        >
          <div className="flex flex-wrap items-center gap-2.5">
            <Caravan size={15} style={{ color: 'var(--accent-amber)' }} aria-hidden="true" />
            <strong className="font-display text-sm">{selectedMapVehicle.vehicleName}</strong>
            <span className="px-2 py-0.5 rounded-full border font-mono-tabular" style={{ borderColor: 'var(--border-subtle)' }}>
              Casco: {selectedMapVehicle.hullHpCurrent}/{selectedMapVehicle.hullHpMax} PV • Alcance:{' '}
              {selectedMapVehicle.effectiveMovementMeters}m
            </span>
            <span style={{ color: 'var(--fg-muted)' }}>
              🐎 Tração: {selectedMapVehicle.pullerCreatureIds.length} • 👥 Embarcados:{' '}
              {selectedMapVehicle.passengerCreatureIds.length}
            </span>
            {selectedMapVehicle.currentRoomName && (
              <span
                className="px-2 py-0.5 rounded-full font-bold"
                style={{ background: 'var(--accent-amber-soft)', color: 'var(--fg-primary)' }}
              >
                🏛️ {selectedMapVehicle.currentRoomName}
              </span>
            )}
          </div>

          {(isGm || selectedMapVehicle.helmUserId === currentUserId) && (
            <button
              type="button"
              onClick={() =>
                void apiFetch(`/api/map-vehicles/${selectedMapVehicle.id}`, {
                  method: 'DELETE',
                }).then(() => {
                  setSelectedMapVehicleId(null);
                  return onRefresh();
                })
              }
              className="px-2.5 py-1 rounded-lg border font-semibold inline-flex items-center gap-1 cursor-pointer"
              style={{ borderColor: 'var(--border-subtle)', color: 'var(--status-err)' }}
            >
              <Trash2 size={12} aria-hidden="true" />
              <span>Remover do Mapa</span>
            </button>
          )}
        </div>
      )}

      {/* ====================================================================
          4B. SELECTED STRUCTURE INSPECTOR (WALL / FENCE / DOOR / WINDOW: HP & LOCKS!)
         ==================================================================== */}
      {isGm && selectedWall && currentMap?.mapType === 'tactical' && (
        <div
          className="rounded-xl border p-2.5 sm:p-3 flex flex-wrap items-center justify-between gap-2.5 shrink-0"
          style={{ background: 'var(--bg-elevated)', borderColor: 'var(--accent-amber)' }}
        >
          <div className="flex flex-wrap items-center gap-2">
            <strong className="font-display text-sm">
              {selectedWall.wallKind === 'door' || selectedWall.isDoor
                ? '🚪 Porta'
                : selectedWall.wallKind === 'window'
                  ? '🪟 Janela'
                  : selectedWall.wallKind === 'passable_wall'
                    ? '🚧 Parede Atravessável / Cerca'
                    : '🧱 Parede Bloqueante'}
            </strong>

            <span
              className="px-2.5 py-0.5 rounded-full border font-mono-tabular font-bold"
              style={{
                borderColor:
                  selectedWall.hpCurrent <= 0 ? 'var(--status-err)' : 'var(--border-subtle)',
                color:
                  selectedWall.hpCurrent <= 0 ? 'var(--status-err)' : 'var(--fg-primary)',
                background: 'var(--bg-surface)',
              }}
            >
              {selectedWall.hpCurrent <= 0
                ? `💥 Arrombada / Destruída (0/${selectedWall.hpMax} PV)`
                : `🛡️ Vida: ${selectedWall.hpCurrent}/${selectedWall.hpMax} PV`}
            </span>

            {(selectedWall.wallKind === 'door' ||
              selectedWall.isDoor ||
              selectedWall.wallKind === 'window') && (
              <span
                className="px-2.5 py-0.5 rounded-full font-bold"
                style={{
                  background: selectedWall.isLocked
                    ? 'rgba(239, 68, 68, 0.16)'
                    : 'rgba(52, 211, 153, 0.15)',
                  color: selectedWall.isLocked ? '#f87171' : '#34d399',
                }}
              >
                {selectedWall.isLocked
                  ? `🔒 Trancada${selectedWall.lockDc ? ` (CD ${selectedWall.lockDc})` : ''}`
                  : selectedWall.isOpen
                    ? '🔓 Destrancada • Aberta'
                    : '🔓 Destrancada • Fechada'}
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {/* Door & Window Lock / Open Controls */}
            {(selectedWall.wallKind === 'door' ||
              selectedWall.isDoor ||
              selectedWall.wallKind === 'window') && (
              <>
                <button
                  type="button"
                  onClick={() =>
                    void apiFetch(`/api/walls/${selectedWall.id}`, {
                      method: 'PATCH',
                      json: { isLocked: !selectedWall.isLocked },
                    }).then(() => onRefresh())
                  }
                  className="px-2.5 py-1 rounded-lg border font-bold inline-flex items-center gap-1 cursor-pointer"
                  style={{
                    background: selectedWall.isLocked ? 'var(--accent-amber)' : 'var(--bg-surface)',
                    color: selectedWall.isLocked ? 'var(--accent-amber-fg)' : 'var(--fg-primary)',
                    borderColor: 'var(--border-strong)',
                  }}
                >
                  {selectedWall.isLocked ? (
                    <>
                      <Unlock size={12} aria-hidden="true" />
                      <span>Destrancar</span>
                    </>
                  ) : (
                    <>
                      <Lock size={12} aria-hidden="true" />
                      <span>Trancar</span>
                    </>
                  )}
                </button>

                <label className="flex items-center gap-1">
                  <span style={{ color: 'var(--fg-muted)' }}>CD:</span>
                  <input
                    type="number"
                    min={1}
                    max={100}
                    placeholder="—"
                    value={selectedWall.lockDc ?? ''}
                    onChange={(e) => {
                      const v = e.target.value.trim();
                      void apiFetch(`/api/walls/${selectedWall.id}`, {
                        method: 'PATCH',
                        json: { lockDc: v ? Math.max(1, Math.min(100, Number(v))) : null },
                      }).then(() => onRefresh());
                    }}
                    className="w-14 px-2 py-1 rounded-lg border font-mono-tabular"
                    style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
                  />
                </label>

                <button
                  type="button"
                  disabled={selectedWall.hpCurrent <= 0}
                  onClick={() =>
                    void apiFetch(`/api/walls/${selectedWall.id}`, {
                      method: 'PATCH',
                      json: {
                        isOpen: !selectedWall.isOpen,
                        isLocked: !selectedWall.isOpen ? false : selectedWall.isLocked,
                      },
                    }).then(() => onRefresh())
                  }
                  className="px-2.5 py-1 rounded-lg border font-semibold cursor-pointer"
                  style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
                >
                  {selectedWall.isOpen ? 'Fechar' : 'Abrir'}
                </button>
              </>
            )}

            {/* Damage / Destroy / Repair Structure HP Controls */}
            {([-10, -5, -1] as const).map((delta) => (
              <button
                key={delta}
                type="button"
                onClick={() =>
                  void apiFetch(`/api/walls/${selectedWall.id}`, {
                    method: 'PATCH',
                    json: { hpDelta: delta },
                  }).then(() => onRefresh())
                }
                className="px-2 py-1 rounded-lg border font-mono-tabular font-bold cursor-pointer"
                style={{
                  background: 'var(--bg-surface)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--status-err)',
                }}
                title={`Causar ${Math.abs(delta)} de dano estrutural`}
              >
                {delta} PV
              </button>
            ))}

            {selectedWall.hpCurrent > 0 ? (
              <button
                type="button"
                onClick={() =>
                  void apiFetch(`/api/walls/${selectedWall.id}`, {
                    method: 'PATCH',
                    json: { hpCurrent: 0 },
                  }).then(() => onRefresh())
                }
                className="px-2.5 py-1 rounded-lg border font-bold cursor-pointer"
                style={{
                  background: 'rgba(239, 68, 68, 0.15)',
                  borderColor: 'var(--status-err)',
                  color: 'var(--status-err)',
                }}
              >
                💥 Arrombar / Destruir
              </button>
            ) : (
              <button
                type="button"
                onClick={() =>
                  void apiFetch(`/api/walls/${selectedWall.id}`, {
                    method: 'PATCH',
                    json: { hpCurrent: selectedWall.hpMax },
                  }).then(() => onRefresh())
                }
                className="px-2.5 py-1 rounded-lg border font-bold cursor-pointer"
                style={{
                  background: 'rgba(52, 211, 153, 0.16)',
                  borderColor: '#34d399',
                  color: '#34d399',
                }}
              >
                🔧 Reparar (100%)
              </button>
            )}

            {selectedWall.hpCurrent > 0 && selectedWall.hpCurrent < selectedWall.hpMax && (
              <button
                type="button"
                onClick={() =>
                  void apiFetch(`/api/walls/${selectedWall.id}`, {
                    method: 'PATCH',
                    json: { hpCurrent: selectedWall.hpMax },
                  }).then(() => onRefresh())
                }
                className="px-2 py-1 rounded-lg border font-semibold cursor-pointer"
                style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
              >
                🔧 Reparar
              </button>
            )}

            <button
              type="button"
              onClick={() =>
                void apiFetch(`/api/walls/${selectedWall.id}`, {
                  method: 'DELETE',
                }).then(() => {
                  setSelectedWallId(null);
                  return onRefresh();
                })
              }
              className="px-2.5 py-1 rounded-lg border font-semibold inline-flex items-center gap-1 cursor-pointer"
              style={{ borderColor: 'var(--border-subtle)', color: 'var(--status-err)' }}
            >
              <Trash2 size={12} aria-hidden="true" />
              <span>Excluir</span>
            </button>

            <button
              type="button"
              onClick={() => setSelectedWallId(null)}
              className="px-2 py-1 rounded-lg border cursor-pointer"
              style={{ borderColor: 'var(--border-subtle)', color: 'var(--fg-muted)' }}
            >
              Fechar
            </button>
          </div>
        </div>
      )}

      {/* ====================================================================
          4C. SELECTED SCENE LIGHT SOURCE INSPECTOR (FOCUS, DIRECTION, SHAPE & COUPLING!)
         ==================================================================== */}
      {isGm && selectedLight && currentMap?.mapType === 'tactical' && (
        <div
          className="rounded-xl border p-2.5 sm:p-3 flex flex-col gap-2 shrink-0"
          style={{ background: 'var(--bg-elevated)', borderColor: selectedLight.color }}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <strong className="font-display text-sm">🔦 {selectedLight.label}</strong>
              <span
                className="px-2 py-0.5 rounded-full border font-mono-tabular"
                style={{ borderColor: 'var(--border-subtle)' }}
              >
                {selectedLight.shape === 'cone'
                  ? `Cone ${selectedLight.coneAngleDeg}° @ ${Math.round(selectedLight.directionDeg)}°`
                  : selectedLight.shape === 'beam'
                    ? `Feixe Reto (${selectedLight.beamWidthCells} cél.) @ ${Math.round(selectedLight.directionDeg)}°`
                    : 'Radial 360°'}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() =>
                  void apiFetch(`/api/lights/${selectedLight.id}`, {
                    method: 'PATCH',
                    json: { isActive: !selectedLight.isActive },
                  }).then(() => onRefresh())
                }
                className="px-2.5 py-1 rounded-lg border font-bold cursor-pointer"
                style={{
                  background: selectedLight.isActive ? 'var(--accent-amber)' : 'var(--bg-surface)',
                  color: selectedLight.isActive ? 'var(--accent-amber-fg)' : 'var(--fg-secondary)',
                  borderColor: 'var(--border-strong)',
                }}
              >
                {selectedLight.isActive ? '💡 Acesa (Apagar)' : '🌑 Apagada (Acender)'}
              </button>

              <button
                type="button"
                onClick={() => setAimingLightId((cur) => (cur === selectedLight.id ? null : selectedLight.id))}
                className="px-2.5 py-1 rounded-lg border font-bold inline-flex items-center gap-1 cursor-pointer"
                style={{
                  background:
                    aimingLightId === selectedLight.id
                      ? 'var(--accent-amber-soft)'
                      : 'var(--bg-surface)',
                  borderColor: 'var(--accent-amber)',
                  color: 'var(--accent-amber)',
                }}
              >
                <Crosshair size={12} aria-hidden="true" />
                <span>
                  {aimingLightId === selectedLight.id ? 'Cancelando Mira...' : 'Apontar no Mapa'}
                </span>
              </button>

              <button
                type="button"
                onClick={() =>
                  void apiFetch(`/api/lights/${selectedLight.id}`, {
                    method: 'DELETE',
                  }).then(() => {
                    setSelectedLightId(null);
                    return onRefresh();
                  })
                }
                className="px-2.5 py-1 rounded-lg border font-semibold inline-flex items-center gap-1 cursor-pointer"
                style={{ borderColor: 'var(--border-subtle)', color: 'var(--status-err)' }}
              >
                <Trash2 size={12} aria-hidden="true" />
                <span>Excluir Luz</span>
              </button>

              <button
                type="button"
                onClick={() => setSelectedLightId(null)}
                className="px-2 py-1 rounded-lg border cursor-pointer"
                style={{ borderColor: 'var(--border-subtle)', color: 'var(--fg-muted)' }}
              >
                Fechar
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 pt-1 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
            <label className="flex items-center gap-1">
              <span style={{ color: 'var(--fg-muted)' }}>Formato:</span>
              <select
                value={selectedLight.shape}
                onChange={(e) => {
                  const nextShape = e.target.value as MapLightShape;
                  void apiFetch(`/api/lights/${selectedLight.id}`, {
                    method: 'PATCH',
                    json: {
                      shape: nextShape,
                      coneAngleDeg:
                        nextShape === 'cone' && selectedLight.coneAngleDeg >= 360
                          ? 60
                          : selectedLight.coneAngleDeg,
                    },
                  }).then(() => onRefresh());
                }}
                className="px-2 py-1 rounded-lg border font-semibold"
                style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
              >
                <option value="radial">Radial 360°</option>
                <option value="cone">Cone Direcional (Farol/Lanterna)</option>
                <option value="beam">Feixe Reto</option>
              </select>
            </label>

            {selectedLight.shape !== 'radial' && (
              <label className="flex items-center gap-1.5">
                <span style={{ color: 'var(--fg-muted)' }}>Direção ({Math.round(selectedLight.directionDeg)}°):</span>
                <input
                  type="range"
                  min={0}
                  max={359}
                  value={Math.round(selectedLight.directionDeg)}
                  onChange={(e) =>
                    void apiFetch(`/api/lights/${selectedLight.id}`, {
                      method: 'PATCH',
                      json: { directionDeg: Number(e.target.value) },
                    }).then(() => onRefresh())
                  }
                  className="w-28"
                />
              </label>
            )}

            {selectedLight.shape === 'cone' && (
              <label className="flex items-center gap-1">
                <span style={{ color: 'var(--fg-muted)' }}>Abertura (°):</span>
                <input
                  type="number"
                  min={8}
                  max={350}
                  value={selectedLight.coneAngleDeg}
                  onChange={(e) =>
                    void apiFetch(`/api/lights/${selectedLight.id}`, {
                      method: 'PATCH',
                      json: { coneAngleDeg: Math.max(8, Math.min(350, Number(e.target.value) || 60)) },
                    }).then(() => onRefresh())
                  }
                  className="w-16 px-2 py-1 rounded-lg border font-mono-tabular"
                  style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
                />
              </label>
            )}

            {selectedLight.shape === 'beam' && (
              <label className="flex items-center gap-1">
                <span style={{ color: 'var(--fg-muted)' }}>Largura (cél.):</span>
                <input
                  type="number"
                  min={0.5}
                  max={12}
                  step={0.2}
                  value={selectedLight.beamWidthCells}
                  onChange={(e) =>
                    void apiFetch(`/api/lights/${selectedLight.id}`, {
                      method: 'PATCH',
                      json: { beamWidthCells: Math.max(0.5, Number(e.target.value) || 1.2) },
                    }).then(() => onRefresh())
                  }
                  className="w-16 px-2 py-1 rounded-lg border font-mono-tabular"
                  style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
                />
              </label>
            )}

            <label className="flex items-center gap-1">
              <span style={{ color: 'var(--fg-muted)' }}>Acoplar a:</span>
              <select
                value={
                  selectedLight.attachedVehicleId
                    ? `veh:${selectedLight.attachedVehicleId}`
                    : selectedLight.attachedTokenId
                      ? `tok:${selectedLight.attachedTokenId}`
                      : ''
                }
                onChange={(e) => {
                  const val = e.target.value;
                  const attachedVehicleId = val.startsWith('veh:') ? val.slice(4) : null;
                  const attachedTokenId = val.startsWith('tok:') ? val.slice(4) : null;
                  void apiFetch(`/api/lights/${selectedLight.id}`, {
                    method: 'PATCH',
                    json: { attachedVehicleId, attachedTokenId },
                  }).then(() => onRefresh());
                }}
                className="px-2 py-1 rounded-lg border font-semibold"
                style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
              >
                <option value="">Fixa no Cenário</option>
                {rawMapVehicles.map((mv) => (
                  <option key={`veh:${mv.id}`} value={`veh:${mv.id}`}>
                    🚗 Veículo: {mv.vehicleName}
                  </option>
                ))}
                {rawMapTokens.map((tk) => (
                  <option key={`tok:${tk.id}`} value={`tok:${tk.id}`}>
                    🧍 Token: {tk.creatureName}
                  </option>
                ))}
              </select>
            </label>

            <label className="flex items-center gap-1">
              <span style={{ color: 'var(--fg-muted)' }}>Cor:</span>
              <input
                type="color"
                value={selectedLight.color}
                onChange={(e) =>
                  void apiFetch(`/api/lights/${selectedLight.id}`, {
                    method: 'PATCH',
                    json: { color: e.target.value },
                  }).then(() => onRefresh())
                }
                className="h-7 w-9 rounded border cursor-pointer"
                style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
              />
            </label>
          </div>
        </div>
      )}

      {/* ====================================================================
          5. MODALS INSIDE `panelSectionRef` (Works Seamlessly in Fullscreen Too!)
         ==================================================================== */}
      <LightDismissDialog
        open={newMapOpen}
        onClose={() => setNewMapOpen(false)}
        size="md"
        title="Importar / Criar Mapa"
        subtitle="Suba a planta do ambiente, gire a orientação se desejar e gere o grid."
      >
        <form onSubmit={(e) => void handleCreateMap(e)} className="flex flex-col gap-3 text-xs">
          <label className="flex flex-col gap-1">
            <span className="font-semibold">Nome do Mapa</span>
            <input
              required
              placeholder="Ex: Castelo Corvo Branco — Piso Térreo"
              value={nmName}
              onChange={(e) => setNmName(e.target.value)}
              className="px-3 py-2 rounded-xl border"
              style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
            />
          </label>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <label className="flex flex-col gap-1">
              <span className="font-semibold">Perspectiva</span>
              <select
                value={nmType}
                onChange={(e) => setNmType(e.target.value as MapType)}
                className="px-3 py-2 rounded-xl border"
                style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
              >
                <option value="tactical">Tático (Masmorra / Combate / Grid)</option>
                <option value="macro">Macro (Continente / Região / Névoa)</option>
              </select>
            </label>

            {nmType === 'tactical' && (
              <label className="flex flex-col gap-1">
                <span className="font-semibold">Luz Ambiente Inicial</span>
                <select
                  value={nmAmbient}
                  onChange={(e) => setNmAmbient(e.target.value as AmbientLightLevel)}
                  className="px-3 py-2 rounded-xl border"
                  style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
                >
                  <option value="bright">Claro (Dia)</option>
                  <option value="dim">Penumbra</option>
                  <option value="dark">Escuridão Total (Masmorra)</option>
                </select>
              </label>
            )}
          </div>

          <label className="flex flex-col gap-1">
            <span className="font-semibold">Imagem da Planta / Mapa (Opcional — WebP 4K)</span>
            <input
              type="file"
              accept="image/*"
              onChange={(e) => {
                const file = e.target.files?.[0] ?? null;
                setNmSelectedFile(file);
                setNmRotateDeg(0);
                if (nmPreviewLocalUrl) URL.revokeObjectURL(nmPreviewLocalUrl);
                setNmPreviewLocalUrl(file ? URL.createObjectURL(file) : null);
              }}
              className="px-3 py-2 rounded-xl border"
              style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
            />
          </label>

          {/* Live Image Rotation Preview & Controls Before Importing! */}
          {nmPreviewLocalUrl && (
            <div
              className="rounded-xl border p-3 flex flex-col gap-2.5"
              style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold">
                  Orientação da Imagem: <strong>{nmRotateDeg}°</strong>
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() =>
                      setNmRotateDeg((r) => (((r + 270) % 360) as 0 | 90 | 180 | 270))
                    }
                    className="px-2.5 py-1 rounded-lg border font-semibold flex items-center gap-1 cursor-pointer"
                    style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-strong)' }}
                  >
                    <RotateCcw size={13} aria-hidden="true" />
                    <span>-90°</span>
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setNmRotateDeg((r) => (((r + 90) % 360) as 0 | 90 | 180 | 270))
                    }
                    className="px-2.5 py-1 rounded-lg border font-semibold flex items-center gap-1 cursor-pointer"
                    style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-strong)' }}
                  >
                    <RotateCw size={13} aria-hidden="true" />
                    <span>+90°</span>
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setNmRotateDeg((r) => (((r + 180) % 360) as 0 | 90 | 180 | 270))
                    }
                    className="px-2.5 py-1 rounded-lg border font-semibold cursor-pointer"
                    style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
                  >
                    180°
                  </button>
                </div>
              </div>

              <div
                className="rounded-lg overflow-hidden flex items-center justify-center p-2"
                style={{ background: '#090b10', height: '180px' }}
              >
                <img
                  src={nmPreviewLocalUrl}
                  alt="Prévia da rotação do mapa"
                  style={{
                    maxWidth: '150px',
                    maxHeight: '150px',
                    objectFit: 'contain',
                    transform: `rotate(${nmRotateDeg}deg)`,
                    transition: 'transform 0.2s ease',
                  }}
                />
              </div>
            </div>
          )}

          {nmType === 'tactical' && (
            <label className="flex flex-col gap-1">
              <span className="font-semibold">
                Tamanho Inicial da Célula (px) — ajustável depois no Calibrador
              </span>
              <input
                type="number"
                min={20}
                max={200}
                value={nmGridPx}
                onChange={(e) => setNmGridPx(Number(e.target.value) || 60)}
                className="px-3 py-2 rounded-xl border font-mono-tabular"
                style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
              />
            </label>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setNewMapOpen(false)}
              className="px-4 py-2 rounded-xl border cursor-pointer"
              style={{ borderColor: 'var(--border-subtle)' }}
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={nmSubmitting}
              className="px-4 py-2 rounded-xl font-bold cursor-pointer"
              style={{ background: 'var(--accent-amber)', color: 'var(--accent-amber-fg)' }}
            >
              {nmSubmitting ? 'Importando e Girando...' : 'Criar e Abrir Mapa'}
            </button>
          </div>
        </form>
      </LightDismissDialog>

      <LightDismissDialog
        open={Boolean(newPinCoords)}
        onClose={() => setNewPinCoords(null)}
        title="Novo Marcador / Portal no Mapa"
        subtitle="No mapa aparece apenas o ícone tático; o título surge ao passar o mouse."
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!currentMap || !newPinCoords || !pinTitle.trim()) return;
            void apiFetch(`/api/maps/${currentMap.id}/pins`, {
              method: 'POST',
              json: {
                title: pinTitle.trim(),
                description: pinDesc.trim(),
                pinType,
                xPct: newPinCoords.xPct,
                yPct: newPinCoords.yPct,
                linkedMapId: pinLinkedMapId || null,
                visibilityScope: pinScope,
              },
            }).then(() => {
              setNewPinCoords(null);
              return onRefresh();
            });
          }}
          className="flex flex-col gap-3 text-xs"
        >
          <label className="flex flex-col gap-1">
            <span className="font-semibold">Título</span>
            <input
              required
              autoFocus
              placeholder="Ex: Fonte Central"
              value={pinTitle}
              onChange={(e) => setPinTitle(e.target.value)}
              className="px-3 py-2 rounded-xl border"
              style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
            />
          </label>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <label className="flex flex-col gap-1">
              <span className="font-semibold">Ícone do Marcador</span>
              <select
                value={pinType}
                onChange={(e) => setPinType(e.target.value as MapPinType)}
                className="px-3 py-2 rounded-xl border"
                style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
              >
                <option value="location">Rosa dos Ventos (Local / Ponto)</option>
                <option value="portal">Portal p/ Outro Mapa</option>
                <option value="loot_container">Baú / Contêiner</option>
                <option value="note">Pergaminho / Nota</option>
              </select>
            </label>

            <label className="flex flex-col gap-1">
              <span className="font-semibold">Visibilidade</span>
              <select
                value={pinScope}
                onChange={(e) => setPinScope(e.target.value as VisibilityScope)}
                className="px-3 py-2 rounded-xl border"
                style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
              >
                <option value="public">Público (Área Revelada)</option>
                <option value="gm_only">Apenas Mestre (Secreto)</option>
              </select>
            </label>
          </div>

          <label className="flex flex-col gap-1">
            <span className="font-semibold">Vincular a outro Mapa (Opcional — Atalho 1 Clique)</span>
            <select
              value={pinLinkedMapId}
              onChange={(e) => setPinLinkedMapId(e.target.value)}
              className="px-3 py-2 rounded-xl border"
              style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
            >
              <option value="">Nenhum mapa vinculado</option>
              {stage3.maps
                .filter((m) => m.id !== currentMap?.id)
                .map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name} ({m.mapType === 'macro' ? 'Macro' : 'Tático'})
                  </option>
                ))}
            </select>
          </label>

          <label className="flex flex-col gap-1">
            <span className="font-semibold">Descrição (Opcional — exibida ao passar o mouse)</span>
            <textarea
              rows={2}
              value={pinDesc}
              onChange={(e) => setPinDesc(e.target.value)}
              className="px-3 py-2 rounded-xl border"
              style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
            />
          </label>

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setNewPinCoords(null)}
              className="px-4 py-2 rounded-xl border cursor-pointer"
              style={{ borderColor: 'var(--border-subtle)' }}
            >
              Cancelar
            </button>
            <button
              type="submit"
              className="px-4 py-2 rounded-xl font-bold cursor-pointer"
              style={{ background: 'var(--accent-amber)', color: 'var(--accent-amber-fg)' }}
            >
              Salvar Marcador
            </button>
          </div>
        </form>
      </LightDismissDialog>

      <LightDismissDialog
        open={Boolean(newRoomModalPoints)}
        onClose={() => {
          setNewRoomModalPoints(null);
          setEditingRoomId(null);
          setRoomSaveError(null);
        }}
        title={editingRoomId ? 'Editar Cômodo / Área no Mapa' : 'Novo Cômodo / Área no Mapa'}
        subtitle="Durante a aventura, os personagens posicionados nesta área exibem a tag automática do cômodo."
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!currentMap || !newRoomModalPoints || !roomName.trim()) return;
            setRoomSaveError(null);
            const url = editingRoomId
              ? `/api/rooms/${editingRoomId}`
              : `/api/maps/${currentMap.id}/rooms`;
            const method = editingRoomId ? 'PATCH' : 'POST';
            void apiFetch(url, {
              method,
              json: {
                name: roomName.trim(),
                description: roomDesc.trim(),
                color: roomColor,
                visibilityScope: roomScope,
                environmentStateId: roomEnvId || null,
                polygonPoints: newRoomModalPoints,
              },
            })
              .then(() => {
                setNewRoomModalPoints(null);
                setEditingRoomId(null);
                return onRefresh();
              })
              .catch((err: unknown) => {
                setRoomSaveError(
                  err instanceof Error ? err.message : 'Erro ao salvar dados do cômodo.'
                );
              });
          }}
          className="flex flex-col gap-3 text-xs"
        >
          <label className="flex flex-col gap-1">
            <span className="font-semibold">Nome do Cômodo</span>
            <input
              required
              autoFocus
              placeholder="Ex: Salão do Trono, Cozinha, Pátio Interno..."
              value={roomName}
              onChange={(e) => setRoomName(e.target.value)}
              className="px-3 py-2 rounded-xl border"
              style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
            />
          </label>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <label className="flex flex-col gap-1">
              <span className="font-semibold">Cor da Tag &amp; Borda</span>
              <input
                type="color"
                value={roomColor}
                onChange={(e) => setRoomColor(e.target.value)}
                className="h-9 w-full px-1.5 py-1 rounded-xl border cursor-pointer"
                style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
              />
            </label>

            <label className="flex flex-col gap-1">
              <span className="font-semibold">Visibilidade da Tag</span>
              <select
                value={roomScope}
                onChange={(e) => setRoomScope(e.target.value as 'public' | 'gm_only')}
                className="px-3 py-2 rounded-xl border"
                style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
              >
                <option value="public">Público (Jogadores veem a tag)</option>
                <option value="gm_only">Apenas Mestre (Cômodo secreto)</option>
              </select>
            </label>
          </div>

          <label className="flex flex-col gap-1">
            <span className="font-semibold">Clima / Zona Ambiental do Cômodo (Opcional)</span>
            <select
              value={roomEnvId}
              onChange={(e) => setRoomEnvId(e.target.value)}
              className="px-3 py-2 rounded-xl border"
              style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
            >
              <option value="">Sem efeito ambiental específico</option>
              {stage2.environmentStates.map((env) => (
                <option key={env.id} value={env.id}>
                  {env.name}
                </option>
              ))}
            </select>
          </label>

          <label className="flex flex-col gap-1">
            <span className="font-semibold">Notas / Descrição (Opcional)</span>
            <textarea
              rows={2}
              value={roomDesc}
              onChange={(e) => setRoomDesc(e.target.value)}
              className="px-3 py-2 rounded-xl border"
              style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
            />
          </label>

          {roomSaveError && (
            <div role="alert" className="font-semibold" style={{ color: 'var(--status-err)' }}>
              {roomSaveError}
            </div>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => {
                setNewRoomModalPoints(null);
                setEditingRoomId(null);
                setRoomSaveError(null);
              }}
              className="px-4 py-2 rounded-xl border cursor-pointer"
              style={{ borderColor: 'var(--border-subtle)' }}
            >
              Cancelar
            </button>
            <button
              type="submit"
              className="px-4 py-2 rounded-xl font-bold cursor-pointer"
              style={{ background: 'var(--accent-amber)', color: 'var(--accent-amber-fg)' }}
            >
              {editingRoomId ? 'Salvar Alterações' : 'Salvar Cômodo'}
            </button>
          </div>
        </form>
      </LightDismissDialog>

      <LightDismissDialog
        open={deleteMapConfirmOpen && Boolean(currentMap)}
        onClose={() => setDeleteMapConfirmOpen(false)}
        size="sm"
        title="Excluir Mapa da Aventura?"
        subtitle={
          currentMap
            ? `Tem certeza que deseja excluir o mapa "${currentMap.name}"? Baús de espólio na aventura serão preservados sem vínculo de mapa.`
            : undefined
        }
      >
        <div className="flex justify-end gap-2 pt-2 text-xs">
          <button
            type="button"
            autoFocus
            onClick={() => setDeleteMapConfirmOpen(false)}
            className="px-4 py-2 rounded-xl border font-semibold cursor-pointer"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            Cancelar
          </button>
          <button
            type="button"
            onClick={() => {
              if (!currentMap) return;
              const targetId = currentMap.id;
              setDeleteMapConfirmOpen(false);
              void apiFetch(`/api/maps/${targetId}`, { method: 'DELETE' }).then(() => {
                setSelectedMapId(null);
                return onRefresh();
              });
            }}
            className="px-4 py-2 rounded-xl font-bold cursor-pointer"
            style={{ background: 'var(--status-err)', color: '#ffffff' }}
          >
            Excluir Mapa
          </button>
        </div>
      </LightDismissDialog>
    </section>
  );
}
