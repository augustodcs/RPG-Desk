import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Compass,
  DoorClosed,
  DoorOpen,
  Eraser,
  Eye,
  EyeOff,
  Flame,
  Gamepad2,
  Grid,
  GripHorizontal,
  Layers,
  Lock,
  MapPin,
  Maximize,
  Maximize2,
  Minimize,
  MousePointer,
  Package,
  Paintbrush,
  Plus,
  RotateCcw,
  RotateCw,
  ScrollText,
  ShieldAlert,
  Sparkles,
  Sun,
  Trash2,
  Wrench,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  computeReachableCells,
  computeVisibilityGrid,
  isMacroPointRevealed,
  isTokenCurrentlyVisible,
  sizeCategoryToFootprint,
  type MinimalCellOverride,
  type MinimalTokenPlacement,
  type MinimalWall,
  type VisibilityLightInput,
  type VisibilityObserverInput,
} from '@shared/engine/tactical-map.ts';
import type { AdventureWorkspacePayload } from '@shared/etapa1-types.ts';
import type { Stage2SupplementPayload } from '@shared/etapa2-types.ts';
import type {
  AmbientLightLevel,
  MapPinType,
  MapPinViewRecord,
  MapRecord,
  MapTokenRecord,
  MapType,
  Stage3SupplementPayload,
} from '@shared/etapa3-types.ts';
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
  | 'paint_env'
  | 'erase_cell'
  | 'draw_wall'
  | 'draw_door'
  | 'add_light'
  | 'macro_reveal'
  | 'add_pin';

interface MapWorkspacePanelProps {
  workspace: AdventureWorkspacePayload;
  stage2: Stage2SupplementPayload;
  stage3: Stage3SupplementPayload;
  currentUserId: string;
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

  // Selected Token, Brush Stroke, Wall Drawing, Macro Reveal, Status Live Region
  const [selectedTokenId, setSelectedTokenId] = useState<string | null>(null);
  const [draggingToken, setDraggingToken] = useState<{
    tokenId: string;
    previewX: number;
    previewY: number;
  } | null>(null);

  const [brushEnvId, setBrushEnvId] = useState<string>(
    stage2.environmentStates[0]?.id ?? ''
  );
  const [paintedCellsDraft, setPaintedCellsDraft] = useState<
    Array<{ cellX: number; cellY: number }>
  >([]);
  const [erasedWallIdsDraft, setErasedWallIdsDraft] = useState<string[]>([]);
  const [hoveredEraseWallId, setHoveredEraseWallId] = useState<string | null>(null);
  const isBrushingRef = useRef(false);
  const lastAutoFitKeyRef = useRef<string>('');

  const [wallAnchor, setWallAnchor] = useState<{ x: number; y: number } | null>(null);
  const [macroRevealTargetUid, setMacroRevealTargetUid] = useState<string>('all');
  const [macroRevealRadius, setMacroRevealRadius] = useState<number>(16);

  const [placeCreatureId, setPlaceCreatureId] = useState<string>('');
  const [placingCreatureId, setPlacingCreatureId] = useState<string | null>(null);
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

  const [newPinCoords, setNewPinCoords] = useState<{ xPct: number; yPct: number } | null>(
    null
  );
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
      setPaintedCellsDraft([]);
    }
  }, []);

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
      if (ev.key === 'Escape') {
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
        if (isFullscreen && !document.fullscreenElement && !newMapOpen && !newPinCoords) {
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
  }, [isFullscreen, placingCreatureId, hoveredPinId, pinnedOpenPinId, newMapOpen, newPinCoords]);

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
  const rawMapTokens = currentMap ? (stage3.tokensByMap[currentMap.id] ?? []) : [];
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

  const gpuLightPoints: GpuLightPoint[] = useMemo(() => {
    if (!currentMap || currentMap.mapType !== 'tactical') return [];
    const pts: GpuLightPoint[] = [];
    for (const l of mapLights) {
      if (!l.isActive || l.xCell === null || l.yCell === null) continue;
      pts.push({
        xPx: effectiveOffX + l.xCell * effectiveSizePx,
        yPx: effectiveOffY + l.yCell * effectiveSizePx,
        brightPx: l.brightRadiusCells * effectiveSizePx,
        dimPx: l.dimRadiusCells * effectiveSizePx,
        colorHex: l.color,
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
      const rawCellX = (worldX - effectiveOffX) / effectiveSizePx;
      const rawCellY = (worldY - effectiveOffY) / effectiveSizePx;
      const xPct = Math.max(0, Math.min(100, (worldX / currentMap.widthPx) * 100));
      const yPct = Math.max(0, Math.min(100, (worldY / currentMap.heightPx) * 100));
      return {
        worldX,
        worldY,
        rawCellX,
        rawCellY,
        cellX: Math.floor(rawCellX),
        cellY: Math.floor(rawCellY),
        xPct: Number(xPct.toFixed(2)),
        yPct: Number(yPct.toFixed(2)),
      };
    },
    [currentMap, pan.x, pan.y, zoom, effectiveOffX, effectiveOffY, effectiveSizePx]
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
        (gmTool === 'paint_block' || gmTool === 'paint_env' || gmTool === 'erase_cell')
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

      if (
        currentMap.mapType === 'tactical' &&
        (gmTool === 'draw_wall' || gmTool === 'draw_door')
      ) {
        const snapPt = { x: Math.round(pt.rawCellX), y: Math.round(pt.rawCellY) };
        if (!wallAnchor) {
          setWallAnchor(snapPt);
        } else {
          if (wallAnchor.x !== snapPt.x || wallAnchor.y !== snapPt.y) {
            void apiFetch(`/api/maps/${currentMap.id}/walls`, {
              method: 'POST',
              json: {
                x1: wallAnchor.x,
                y1: wallAnchor.y,
                x2: snapPt.x,
                y2: snapPt.y,
                blocksLight: true,
                blocksMovement: true,
                isDoor: gmTool === 'draw_door',
                isOpen: false,
              },
            }).then(() => onRefresh());
          }
          setWallAnchor(null);
        }
        return;
      }

      if (currentMap.mapType === 'tactical' && gmTool === 'add_light') {
        void apiFetch(`/api/maps/${currentMap.id}/lights`, {
          method: 'POST',
          json: {
            label: 'Braseiro / Tocha de Parede',
            xCell: pt.cellX + 0.5,
            yCell: pt.cellY + 0.5,
            brightRadiusCells: 4,
            dimRadiusCells: 6,
            color: '#fbbf24',
          },
        }).then(() => onRefresh());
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
        setNewPinCoords({ xPct: pt.xPct, yPct: pt.yPct });
        setPinTitle('');
        setPinDesc('');
        setPinType(currentMap.mapType === 'macro' ? 'portal' : 'location');
        return;
      }
    }

    // PLAY MODE (or Select tool in Edit Mode): Single-click/tap on reachable cell moves selected token!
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

    if (placingCreatureId && currentMap?.mapType === 'tactical') {
      const pt = clientPointToWorld(e.clientX, e.clientY);
      const placingCreature = workspace.creatures.find((c) => c.id === placingCreatureId);
      if (pt && placingCreature) {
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

    // Hover highlight on walls/doors when Eraser (`Borracha`) is active
    if (isEditMode && gmTool === 'erase_cell' && currentMap?.mapType === 'tactical') {
      const pt = clientPointToWorld(e.clientX, e.clientY);
      if (pt) {
        const hit = findWallsNearGridPoint(pt.rawCellX, pt.rawCellY)[0] ?? null;
        setHoveredEraseWallId((prev) => (prev === hit ? prev : hit));
      }
    } else if (hoveredEraseWallId) {
      setHoveredEraseWallId(null);
    }

    if (draggingToken) {
      const pt = clientPointToWorld(e.clientX, e.clientY);
      if (!pt) return;
      const tok = rawMapTokens.find((t) => t.id === draggingToken.tokenId);
      if (!tok) return;
      const snapX = tok.sizeFootprint < 1 ? Math.floor(pt.rawCellX * 2) / 2 : pt.cellX;
      const snapY = tok.sizeFootprint < 1 ? Math.floor(pt.rawCellY * 2) / 2 : pt.cellY;
      setDraggingToken({ tokenId: tok.id, previewX: snapX, previewY: snapY });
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
    if (draggingToken) {
      const tok = rawMapTokens.find((t) => t.id === draggingToken.tokenId);
      const { previewX, previewY } = draggingToken;
      setDraggingToken(null);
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

  const activePlacingCreature = useMemo(
    () =>
      placingCreatureId
        ? (workspace.creatures.find((c) => c.id === placingCreatureId) ?? null)
        : null,
    [placingCreatureId, workspace.creatures]
  );

  const renderTokenPlacementControl = () => {
    if (!currentMap || currentMap.mapType !== 'tactical' || placeableCreatures.length === 0) {
      return null;
    }
    const targetId =
      placeCreatureId && placeableCreatures.some((c) => c.id === placeCreatureId)
        ? placeCreatureId
        : placeableCreatures[0]!.id;
    const isCurrentlyPlacingThis = placingCreatureId === targetId;

    return (
      <div className="flex flex-wrap items-center gap-1.5">
        <select
          aria-label="Escolher criatura para posicionar no mapa"
          value={targetId}
          onChange={(e) => {
            setPlaceCreatureId(e.target.value);
            if (placingCreatureId) {
              setPlacingCreatureId(e.target.value);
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
        </select>

        <button
          type="button"
          aria-pressed={isCurrentlyPlacingThis}
          onClick={() => {
            setMoveError(null);
            if (isCurrentlyPlacingThis) {
              setPlacingCreatureId(null);
              setPlacementPreviewCell(null);
            } else {
              setPlacingCreatureId(targetId);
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
                Selecione seu token para ver o alcance verde e arraste (ou clique na célula) para mover.
              </span>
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
            className="rpg-toolbar"
          >
            <div role="group" aria-label="Ferramentas de desenho e calibração">
              <button
                type="button"
                aria-pressed={gmTool === 'select'}
                onClick={() => setGmTool('select')}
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
                    onClick={() => setGmTool((t) => (t === 'calibrate' ? 'select' : 'calibrate'))}
                    className="rpg-tool-btn"
                    title="Calibrar tamanho e alinhamento X/Y do grid"
                  >
                    <Grid size={13} aria-hidden="true" />
                    <span>Calibrar Grid</span>
                  </button>

                  <button
                    type="button"
                    aria-pressed={gmTool === 'paint_block'}
                    onClick={() => setGmTool('paint_block')}
                    className="rpg-tool-btn"
                    title="Pintar quadrantes bloqueados (paredes de castelo)"
                  >
                    <Paintbrush size={13} aria-hidden="true" />
                    <span>Pincel Bloqueio</span>
                  </button>

                  <button
                    type="button"
                    aria-pressed={gmTool === 'paint_env'}
                    onClick={() => setGmTool('paint_env')}
                    className="rpg-tool-btn"
                    title="Pintar zona ambiental nas células"
                  >
                    <Layers size={13} aria-hidden="true" />
                    <span>Zona Clima</span>
                  </button>

                  <button
                    type="button"
                    aria-pressed={gmTool === 'erase_cell'}
                    onClick={() => setGmTool('erase_cell')}
                    className="rpg-tool-btn"
                    title="Apagar células bloqueadas ou ambientais"
                  >
                    <Eraser size={13} aria-hidden="true" />
                    <span>Borracha</span>
                  </button>

                  <button
                    type="button"
                    aria-pressed={gmTool === 'draw_wall'}
                    onClick={() => {
                      setWallAnchor(null);
                      setGmTool('draw_wall');
                    }}
                    className="rpg-tool-btn"
                    title="Desenhar parede fina entre dois pontos"
                  >
                    <span>Parede Fina</span>
                  </button>

                  <button
                    type="button"
                    aria-pressed={gmTool === 'draw_door'}
                    onClick={() => {
                      setWallAnchor(null);
                      setGmTool('draw_door');
                    }}
                    className="rpg-tool-btn"
                    title="Desenhar porta interativa entre dois pontos"
                  >
                    <DoorClosed size={13} aria-hidden="true" />
                    <span>Porta</span>
                  </button>

                  <button
                    type="button"
                    aria-pressed={gmTool === 'add_light'}
                    onClick={() => setGmTool('add_light')}
                    className="rpg-tool-btn"
                    title="Posicionar braseiro ou luz fixa"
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
                  onClick={() => setGmTool('macro_reveal')}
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
                onClick={() => setGmTool('add_pin')}
                className="rpg-tool-btn"
                title="Posicionar marcador ou portal"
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

            {currentMap.mapType === 'tactical' &&
              (gmTool === 'draw_wall' || gmTool === 'draw_door') && (
                <span className="font-semibold" style={{ color: 'var(--fg-primary)' }}>
                  {wallAnchor
                    ? `Ponto inicial (${wallAnchor.x}, ${wallAnchor.y}) — clique no ponto final!`
                    : 'Clique em uma interseção do grid para iniciar a parede/porta.'}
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
          ref={viewportRef}
          role="region"
          aria-label={`Superfície interativa do mapa ${currentMap.name}`}
          tabIndex={0}
          onPointerDown={handleViewportPointerDown}
          onPointerMove={handleViewportPointerMove}
          onPointerUp={handleViewportPointerUp}
          className="relative rounded-2xl border overflow-hidden select-none flex-1"
          style={{
            height: isFullscreen ? '100%' : 'clamp(380px, 62dvh, 760px)',
            minHeight: isFullscreen ? '260px' : '380px',
            background: '#090b10',
            borderColor: isEditMode ? 'var(--accent-amber)' : 'var(--border-strong)',
            touchAction: 'none',
            overscrollBehavior: 'contain',
            cursor: placingCreatureId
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

                  {/* Cell Overrides: Red Blocked Cells ONLY shown in Edit Mode! */}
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
                    if (ov.environmentStateId) {
                      return (
                        <rect
                          key={ov.id}
                          x={x}
                          y={y}
                          width={effectiveSizePx}
                          height={effectiveSizePx}
                          fill={isEditMode ? 'rgba(56, 189, 248, 0.28)' : 'rgba(56, 189, 248, 0.14)'}
                          stroke="rgba(125, 211, 252, 0.65)"
                          strokeDasharray="4 3"
                          strokeWidth={gridStrokeWidth}
                        />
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

                  {/* Thin Walls & Doors */}
                  {mapWalls.map((w) => {
                    const isMarkedForErase =
                      isEditMode &&
                      gmTool === 'erase_cell' &&
                      (hoveredEraseWallId === w.id || erasedWallIdsDraft.includes(w.id));

                    if (!w.isDoor && !isEditMode) {
                      return (
                        <line
                          key={w.id}
                          x1={effectiveOffX + w.x1 * effectiveSizePx}
                          y1={effectiveOffY + w.y1 * effectiveSizePx}
                          x2={effectiveOffX + w.x2 * effectiveSizePx}
                          y2={effectiveOffY + w.y2 * effectiveSizePx}
                          stroke="rgba(203, 213, 225, 0.45)"
                          strokeWidth={Math.max(3, 3.5 / Math.min(1, zoom))}
                          strokeLinecap="round"
                        />
                      );
                    }
                    return (
                      <line
                        key={w.id}
                        x1={effectiveOffX + w.x1 * effectiveSizePx}
                        y1={effectiveOffY + w.y1 * effectiveSizePx}
                        x2={effectiveOffX + w.x2 * effectiveSizePx}
                        y2={effectiveOffY + w.y2 * effectiveSizePx}
                        stroke={
                          isMarkedForErase
                            ? '#ef4444'
                            : w.isDoor
                              ? w.isOpen
                                ? '#34d399'
                                : '#f59e0b'
                              : '#f87171'
                        }
                        strokeOpacity={erasedWallIdsDraft.includes(w.id) ? 0.35 : 1}
                        strokeWidth={
                          isMarkedForErase
                            ? Math.max(7, 8 / Math.min(1, zoom))
                            : Math.max(4, 5 / Math.min(1, zoom))
                        }
                        strokeDasharray={
                          isMarkedForErase
                            ? '6 4'
                            : w.isDoor && w.isOpen
                              ? '8 6'
                              : undefined
                        }
                        strokeLinecap="round"
                      />
                    );
                  })}
                </svg>

                {/* Interactive Door Buttons (1-Click Open/Close, or 1-Click Delete when Eraser is selected!) */}
                {isGm &&
                  mapWalls
                    .filter((w) => w.isDoor)
                    .map((door) => {
                      const midX = effectiveOffX + ((door.x1 + door.x2) / 2) * effectiveSizePx;
                      const midY = effectiveOffY + ((door.y1 + door.y2) / 2) * effectiveSizePx;
                      const isEraserActive = isEditMode && gmTool === 'erase_cell';
                      return (
                        <button
                          key={`door-btn-${door.id}`}
                          type="button"
                          onPointerDown={(e) => e.stopPropagation()}
                          onClick={(e) => {
                            e.stopPropagation();
                            if (isEraserActive) {
                              void apiFetch(`/api/walls/${door.id}`, {
                                method: 'DELETE',
                              }).then(() => onRefresh());
                              return;
                            }
                            void apiFetch(`/api/walls/${door.id}`, {
                              method: 'PATCH',
                              json: { isOpen: !door.isOpen },
                            }).then(() => onRefresh());
                          }}
                          aria-label={
                            isEraserActive
                              ? 'Apagar porta'
                              : door.isOpen
                                ? 'Fechar porta'
                                : 'Abrir porta'
                          }
                          title={
                            isEraserActive
                              ? 'Clique para apagar esta porta'
                              : door.isOpen
                                ? 'Porta aberta (clique para fechar)'
                                : 'Porta fechada (clique para abrir)'
                          }
                          className="rounded-full border flex items-center justify-center cursor-pointer shadow-lg"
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
                              : door.isOpen
                                ? '#065f46'
                                : 'var(--bg-surface)',
                            borderColor: isEraserActive
                              ? '#f87171'
                              : door.isOpen
                                ? '#34d399'
                                : 'var(--accent-amber)',
                            color: isEraserActive
                              ? '#fecaca'
                              : door.isOpen
                                ? '#ecfdf5'
                                : 'var(--accent-amber)',
                          }}
                        >
                          {isEraserActive ? (
                            <Trash2 size={13} aria-hidden="true" />
                          ) : door.isOpen ? (
                            <DoorOpen size={14} aria-hidden="true" />
                          ) : (
                            <DoorClosed size={14} aria-hidden="true" />
                          )}
                        </button>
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
                      aria-label={`Token ${tok.creatureName} (${tok.effectiveMovementMeters}m movimento)`}
                      onPointerDown={(e) => {
                        e.stopPropagation();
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
                        pointerEvents: placingCreatureId ? 'none' : undefined,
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
          4. SELECTED TOKEN INSPECTOR & MOUNT COUPLING BAR
         ==================================================================== */}
      {selectedToken && currentMap?.mapType === 'tactical' && (
        <div
          className="rounded-xl border p-2.5 sm:p-3 flex flex-wrap items-center justify-between gap-2.5 shrink-0"
          style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
        >
          <div className="flex flex-wrap items-center gap-2.5">
            <strong className="font-display text-sm">{selectedToken.creatureName}</strong>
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

            {isGm && (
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
                className="px-2.5 py-1 rounded-lg border cursor-pointer"
                style={{ borderColor: 'var(--border-subtle)', color: 'var(--status-err)' }}
              >
                Remover
              </button>
            )}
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
    </section>
  );
}
