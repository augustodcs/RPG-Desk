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
  Grid,
  GripHorizontal,
  Layers,
  Lock,
  MapPin,
  Maximize2,
  MousePointer,
  Paintbrush,
  Plus,
  ShieldAlert,
  Sparkles,
  Sun,
  Trash2,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  computeReachableCells,
  computeVisibilityGrid,
  isMacroPointRevealed,
  isTokenCurrentlyVisible,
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

  const [selectedMapId, setSelectedMapId] = useState<string | null>(
    stage3.activeSceneMapId ?? stage3.maps[0]?.id ?? null
  );
  const [gmTool, setGmTool] = useState<GmMapTool>('select');
  const [gmMoveOverride, setGmMoveOverride] = useState(false);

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

  // Live Grid Calibrator Draft State + Draggable Floating Position
  const [calSizePx, setCalSizePx] = useState(60);
  const [calOffX, setCalOffX] = useState(0);
  const [calOffY, setCalOffY] = useState(0);
  const [calOpacity, setCalOpacity] = useState(0.34);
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
  const isBrushingRef = useRef(false);

  const [wallAnchor, setWallAnchor] = useState<{ x: number; y: number } | null>(null);
  const [macroRevealTargetUid, setMacroRevealTargetUid] = useState<string>('all');
  const [macroRevealRadius, setMacroRevealRadius] = useState<number>(16);

  const [placeCreatureId, setPlaceCreatureId] = useState<string>('');
  const [moveError, setMoveError] = useState<string | null>(null);
  const [srStatusMessage, setSrStatusMessage] = useState('');

  // Modals: New Map & New Pin
  const [newMapOpen, setNewMapOpen] = useState(false);
  const [nmName, setNmName] = useState('');
  const [nmType, setNmType] = useState<MapType>('tactical');
  const [nmImageUrl, setNmImageUrl] = useState<string | null>(null);
  const [nmAmbient, setNmAmbient] = useState<AmbientLightLevel>('bright');
  const [nmGridPx, setNmGridPx] = useState(60);
  const [nmUploading, setNmUploading] = useState(false);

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
  const calSliderIdPrefix = useId();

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
  }, [currentMap?.id, isGm]);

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

  const effectiveSizePx = gmTool === 'calibrate' ? calSizePx : (currentMap?.gridSizePx ?? 60);
  const effectiveOffX = gmTool === 'calibrate' ? calOffX : (currentMap?.gridOffsetXPx ?? 0);
  const effectiveOffY = gmTool === 'calibrate' ? calOffY : (currentMap?.gridOffsetYPx ?? 0);
  const effectiveGridCols = currentMap
    ? gmTool === 'calibrate'
      ? Math.max(4, Math.floor((currentMap.widthPx - effectiveOffX) / effectiveSizePx))
      : currentMap.gridCols
    : 24;
  const effectiveGridRows = currentMap
    ? gmTool === 'calibrate'
      ? Math.max(4, Math.floor((currentMap.heightPx - effectiveOffY) / effectiveSizePx))
      : currentMap.gridRows
    : 16;

  const mapCellOverrides = currentMap ? (stage3.cellOverridesByMap[currentMap.id] ?? []) : [];
  const mapWalls = currentMap ? (stage3.wallsByMap[currentMap.id] ?? []) : [];
  const rawMapTokens = currentMap ? (stage3.tokensByMap[currentMap.id] ?? []) : [];
  const mapLights = currentMap ? (stage3.lightsByMap[currentMap.id] ?? []) : [];

  // Who are we viewing the map as?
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

  // Compute 3-State Vision + Selected Token Movement Reachability (WebWorker + Sync Fallback)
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

    // Synchronous calculation for immediate zero-flicker update, backed by WebWorker for large grids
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

  // Tokens visible in current view (applying GM "View as Player X" filter too!)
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

  // GPU Light Points in Pixel Space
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

  // Macro Fog Shapes for current viewer / audited player
  const activeMacroShapes = useMemo(() => {
    if (!currentMap || currentMap.mapType !== 'macro') return [];
    const uid = effectiveViewerUserId;
    if (!uid) {
      // In GM omniscient view, show union of all revealed shapes as translucent reference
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
        // Simulate Player X's pin visibility!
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

  // Convert client pointer coordinates to Map World Pixels & Grid Cells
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
        cornerX: Math.round(rawCellX * 2) / 2,
        cornerY: Math.round(rawCellY * 2) / 2,
        xPct: Number(xPct.toFixed(2)),
        yPct: Number(yPct.toFixed(2)),
      };
    },
    [currentMap, pan.x, pan.y, zoom, effectiveOffX, effectiveOffY, effectiveSizePx]
  );

  // Fit Map into Viewport
  const fitMapToViewport = useCallback(() => {
    const vp = viewportRef.current;
    if (!vp || !currentMap) return;
    const rect = vp.getBoundingClientRect();
    if (rect.width < 80 || rect.height < 80) return;
    const scaleX = (rect.width - 32) / currentMap.widthPx;
    const scaleY = (rect.height - 32) / currentMap.heightPx;
    const nextZoom = Math.max(0.25, Math.min(1.5, Math.min(scaleX, scaleY)));
    setZoom(Number(nextZoom.toFixed(2)));
    setPan({
      x: Math.round((rect.width - currentMap.widthPx * nextZoom) / 2),
      y: Math.round((rect.height - currentMap.heightPx * nextZoom) / 2),
    });
    setSrStatusMessage('Mapa ajustado e centralizado na tela.');
  }, [currentMap]);

  useEffect(() => {
    fitMapToViewport();
  }, [currentMap?.id]);

  // --- API Actions ---
  async function handleCreateMap(e: React.FormEvent) {
    e.preventDefault();
    if (!nmName.trim()) return;
    const created = await apiFetch<{ id: string }>(`/api/adventures/${adventureId}/maps`, {
      method: 'POST',
      json: {
        name: nmName.trim(),
        mapType: nmType,
        imageUrl: nmImageUrl,
        gridSizePx: nmGridPx,
        ambientLight: nmAmbient,
        isActiveScene: true,
        visibilityScope: 'public',
      },
    });
    setNewMapOpen(false);
    setNmName('');
    setNmImageUrl(null);
    await onRefresh();
    setSelectedMapId(created.id);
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

  async function commitTokenMove(token: MapTokenRecord, xCell: number, yCell: number, altPressed = false) {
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

  async function handlePlaceToken() {
    if (!currentMap || !placeCreatureId) return;
    await apiFetch(`/api/maps/${currentMap.id}/tokens`, {
      method: 'POST',
      json: {
        creatureId: placeCreatureId,
        xCell: 2,
        yCell: 2,
      },
    });
    await onRefresh();
  }

  async function commitBrushCells(cells: Array<{ cellX: number; cellY: number }>) {
    if (!currentMap || cells.length === 0) return;
    const unique = Array.from(
      new Map(cells.map((c) => [`${c.cellX},${c.cellY}`, c])).values()
    );
    const mode =
      gmTool === 'paint_block'
        ? 'block'
        : gmTool === 'paint_env'
          ? 'environment'
          : 'clear';

    await apiFetch(`/api/maps/${currentMap.id}/cells/batch`, {
      method: 'POST',
      json: {
        cells: unique,
        mode,
        blocksLight: true,
        environmentStateId: mode === 'environment' ? (brushEnvId || null) : null,
      },
    });
    setPaintedCellsDraft([]);
    await onRefresh();
  }

  // --- Map Canvas Pointer Handlers ---
  function handleViewportPointerDown(e: React.PointerEvent<HTMLDivElement>) {
    if (!currentMap) return;
    const pt = clientPointToWorld(e.clientX, e.clientY);
    if (!pt) return;

    // Middle mouse button or right-drag or Pan when clicking empty space in Select mode
    if (e.button === 1) {
      e.preventDefault();
      isPanningRef.current = true;
      panOriginRef.current = { startX: e.clientX, startY: e.clientY, panX: pan.x, panY: pan.y };
      e.currentTarget.setPointerCapture(e.pointerId);
      return;
    }

    if (e.button !== 0) return;

    // GM Brush Painting (`paint_block`, `paint_env`, `erase_cell`)
    if (
      isGm &&
      currentMap.mapType === 'tactical' &&
      (gmTool === 'paint_block' || gmTool === 'paint_env' || gmTool === 'erase_cell')
    ) {
      if (
        pt.cellX >= 0 &&
        pt.cellX < effectiveGridCols &&
        pt.cellY >= 0 &&
        pt.cellY < effectiveGridRows
      ) {
        isBrushingRef.current = true;
        setPaintedCellsDraft([{ cellX: pt.cellX, cellY: pt.cellY }]);
        e.currentTarget.setPointerCapture(e.pointerId);
      }
      return;
    }

    // GM Draw Wall / Door (`draw_wall`, `draw_door`)
    if (
      isGm &&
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

    // GM Drop Fixed Light Source (`add_light`)
    if (isGm && currentMap.mapType === 'tactical' && gmTool === 'add_light') {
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

    // GM Macro Fog Reveal (`macro_reveal`)
    if (isGm && currentMap.mapType === 'macro' && gmTool === 'macro_reveal') {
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

    // GM Drop Pin (`add_pin`)
    if (isGm && gmTool === 'add_pin') {
      setNewPinCoords({ xPct: pt.xPct, yPct: pt.yPct });
      setPinTitle('');
      setPinDesc('');
      setPinType(currentMap.mapType === 'macro' ? 'portal' : 'loot_container');
      return;
    }

    // Single-tap / click-to-move selected token on Tactical Map when clicking a reachable cell!
    if (
      currentMap.mapType === 'tactical' &&
      gmTool === 'select' &&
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

    // Otherwise start panning the 2D map surface!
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

    if (isBrushingRef.current) {
      const pt = clientPointToWorld(e.clientX, e.clientY);
      if (
        pt &&
        pt.cellX >= 0 &&
        pt.cellX < effectiveGridCols &&
        pt.cellY >= 0 &&
        pt.cellY < effectiveGridRows
      ) {
        setPaintedCellsDraft((prev) => [...prev, { cellX: pt.cellX, cellY: pt.cellY }]);
      }
      return;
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
      void commitBrushCells(paintedCellsDraft);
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

  // Draggable Grid Calibrator Handle Logic (compliant with `drag` guide)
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
  const unplacedCreatures = workspace.creatures.filter((c) => {
    if (c.kind === 'monster_template') return false;
    if (!isGm && c.ownerUserId !== currentUserId && c.controllerUserId !== currentUserId) {
      return false;
    }
    return !rawMapTokens.some((t) => t.creatureId === c.id);
  });

  return (
    <section
      className="cq-panel rounded-2xl border p-3.5 md:p-4 flex flex-col gap-3 text-xs"
      style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
    >
      {/* Screen-Reader Polite Live Region for Toolbar & Drag Actions */}
      <p role="status" aria-live="polite" className="sr-only">
        {srStatusMessage}
      </p>

      {/* ====================================================================
          1. TOP SCENE BAR (Map Selector, Active Scene, View-as-Player Audit)
         ==================================================================== */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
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
              Ativar Cena p/ Mesa
            </button>
          )}

          {isGm && (
            <button
              type="button"
              onClick={() => setNewMapOpen(true)}
              className="px-3 py-1.5 rounded-xl font-bold flex items-center gap-1 cursor-pointer"
              style={{ background: 'var(--accent-amber)', color: 'var(--accent-amber-fg)' }}
            >
              <Plus size={14} aria-hidden="true" />
              <span>Novo Mapa</span>
            </button>
          )}
        </div>

        {/* GM Audit Vision ("Visualizar como Jogador X") & GPU Toggle */}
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
                <option value="gm_all">Visão: Mestre (Onisciente)</option>
                {campaignPlayers.map((pl) => (
                  <option key={pl.userId} value={pl.userId}>
                    Visualizar como: {pl.displayName}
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
              title="Alternar entre iluminação/clima WebGL2 Ultra GPU e modo Econômico"
            >
              <Sparkles size={13} aria-hidden="true" />
              <span>{gpuQuality === 'ultra' ? 'GPU Ultra' : 'Modo Leve'}</span>
            </button>
          )}
        </div>
      </div>

      {/* ====================================================================
          2. ACCESSIBLE GM & CAMERA TOOLBAR (`role="toolbar"`)
         ==================================================================== */}
      {currentMap && (
        <div
          ref={toolbarRef}
          role="toolbar"
          {...({ focusgroup: 'toolbar wrap' } as Record<string, string>)}
          aria-label="Ferramentas do mapa e câmera"
          className="rpg-toolbar"
        >
          {isGm && (
            <>
              <div role="group" aria-label="Modo de edição do mapa">
                <button
                  type="button"
                  aria-pressed={gmTool === 'select'}
                  onClick={() => setGmTool('select')}
                  className="rpg-tool-btn"
                  title="Selecionar e mover tokens"
                >
                  <MousePointer size={13} aria-hidden="true" />
                  <span>Mover</span>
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
                      title="Pintar muralhas e células bloqueadas"
                    >
                      <Paintbrush size={13} aria-hidden="true" />
                      <span>Bloqueio</span>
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
                      title="Limpar células pintadas"
                    >
                      <Eraser size={13} aria-hidden="true" />
                      <span>Limpar</span>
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
                      <span>Parede</span>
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
                      title="Posicionar fonte de luz fixa"
                    >
                      <Flame size={13} aria-hidden="true" />
                      <span>Luz</span>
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
                  title="Adicionar pino ou portal no mapa"
                >
                  <MapPin size={13} aria-hidden="true" />
                  <span>Pino</span>
                </button>
              </div>

              <span role="separator" aria-orientation="vertical" />

              {currentMap.mapType === 'tactical' && (
                <>
                  <div role="group" aria-label="Regras de ocupação e iluminação">
                    <button
                      type="button"
                      aria-pressed={currentMap.occupationMode === 'blocked'}
                      onClick={() =>
                        void handlePatchMapQuick(
                          {
                            occupationMode:
                              currentMap.occupationMode === 'blocked' ? 'free' : 'blocked',
                          },
                          'Modo de ocupação alterado.'
                        )
                      }
                      className="rpg-tool-btn"
                      title="Alternar ocupação de célula (Bloqueada vs Livre)"
                    >
                      <Lock size={13} aria-hidden="true" />
                      <span>Ocup. Bloqueada</span>
                    </button>

                    <button
                      type="button"
                      aria-pressed={gmMoveOverride}
                      onClick={() => setGmMoveOverride((v) => !v)}
                      className="rpg-tool-btn"
                      title="Mover qualquer token ignorando paredes e alcance (ou segure Alt)"
                    >
                      <ShieldAlert size={13} aria-hidden="true" />
                      <span>Override GM</span>
                    </button>
                  </div>

                  <span role="separator" aria-orientation="vertical" />
                </>
              )}
            </>
          )}

          {/* Accessible Single-Pointer Camera Pan & Zoom Controls */}
          <div role="group" aria-label="Navegação e zoom do mapa">
            <button
              type="button"
              onClick={() => setZoom((z) => Math.min(2.4, Number((z + 0.15).toFixed(2))))}
              aria-label="Aumentar zoom"
              title="Aumentar zoom"
              className="rpg-tool-btn"
            >
              <ZoomIn size={14} aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => setZoom((z) => Math.max(0.25, Number((z - 0.15).toFixed(2))))}
              aria-label="Reduzir zoom"
              title="Reduzir zoom"
              className="rpg-tool-btn"
            >
              <ZoomOut size={14} aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => setPan((p) => ({ ...p, x: p.x + 80 }))}
              aria-label="Mover visão para esquerda"
              title="Mover visão para esquerda"
              className="rpg-tool-btn"
            >
              <ArrowLeft size={14} aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => setPan((p) => ({ ...p, x: p.x - 80 }))}
              aria-label="Mover visão para direita"
              title="Mover visão para direita"
              className="rpg-tool-btn"
            >
              <ArrowRight size={14} aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => setPan((p) => ({ ...p, y: p.y + 80 }))}
              aria-label="Mover visão para cima"
              title="Mover visão para cima"
              className="rpg-tool-btn"
            >
              <ArrowUp size={14} aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => setPan((p) => ({ ...p, y: p.y - 80 }))}
              aria-label="Mover visão para baixo"
              title="Mover visão para baixo"
              className="rpg-tool-btn"
            >
              <ArrowDown size={14} aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={fitMapToViewport}
              aria-label="Ajustar mapa à tela"
              title="Ajustar mapa à tela"
              className="rpg-tool-btn"
            >
              <Maximize2 size={14} aria-hidden="true" />
              <span>Ajustar</span>
            </button>
          </div>
        </div>
      )}

      {/* Sub-bar for Ambient Light / Environmental Brush / Macro Target */}
      {isGm && currentMap && (
        <div className="flex flex-wrap items-center justify-between gap-2 px-1">
          {currentMap.mapType === 'tactical' ? (
            <div className="flex flex-wrap items-center gap-2">
              <label className="flex items-center gap-1.5">
                <span style={{ color: 'var(--fg-muted)' }}>Luz Ambiente:</span>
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
                  <option value="bright">☀️ Claro (Dia / Salão Iluminado)</option>
                  <option value="dim">🕯️ Penumbra</option>
                  <option value="dark">🌑 Escuridão Total (Exige Tocha / Infravisão)</option>
                </select>
              </label>

              {gmTool === 'paint_env' && (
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

              {(gmTool === 'draw_wall' || gmTool === 'draw_door') && (
                <span style={{ color: 'var(--accent-amber)' }}>
                  {wallAnchor
                    ? `Ponto inicial (${wallAnchor.x}, ${wallAnchor.y}) — clique no ponto final!`
                    : 'Clique em uma interseção do grid para iniciar o segmento.'}
                </span>
              )}
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              <label className="flex items-center gap-1.5">
                <span style={{ color: 'var(--fg-muted)' }}>Revelar Névoa para:</span>
                <select
                  value={macroRevealTargetUid}
                  onChange={(e) => setMacroRevealTargetUid(e.target.value)}
                  className="px-2.5 py-1 rounded-lg border font-semibold"
                  style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
                >
                  <option value="all">Todos os Jogadores da Campanha</option>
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
                Cobrir Névoa Novamente
              </button>
            </div>
          )}

          {/* Quick Token Placement onto Tactical Grid */}
          {currentMap.mapType === 'tactical' && unplacedCreatures.length > 0 && (
            <div className="flex items-center gap-1.5">
              <select
                aria-label="Escolher criatura para posicionar no mapa"
                value={placeCreatureId || unplacedCreatures[0]!.id}
                onChange={(e) => setPlaceCreatureId(e.target.value)}
                className="px-2.5 py-1 rounded-lg border"
                style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
              >
                {unplacedCreatures.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} ({c.kind.toUpperCase()})
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={() => {
                  const cid = placeCreatureId || unplacedCreatures[0]?.id;
                  if (!cid) return;
                  void apiFetch(`/api/maps/${currentMap.id}/tokens`, {
                    method: 'POST',
                    json: { creatureId: cid, xCell: 2, yCell: 2 },
                  }).then(() => onRefresh());
                }}
                className="px-2.5 py-1 rounded-lg font-bold cursor-pointer"
                style={{ background: 'var(--accent-amber)', color: 'var(--accent-amber-fg)' }}
              >
                + No Mapa
              </button>
            </div>
          )}
        </div>
      )}

      {moveError && (
        <div
          className="px-3 py-2 rounded-xl border font-semibold"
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
          3. INTERACTIVE MAP VIEWPORT (Macro & Tactical + WebGL2 Overlay)
         ==================================================================== */}
      {!currentMap ? (
        <div
          className="rounded-2xl border p-10 text-center flex flex-col items-center gap-3"
          style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
        >
          <Compass size={32} style={{ color: 'var(--accent-amber)' }} aria-hidden="true" />
          <strong className="font-display text-base">Nenhum mapa configurado ainda</strong>
          <p className="max-w-md m-0" style={{ color: 'var(--fg-muted)' }}>
            {isGm
              ? 'Suba a planta de um castelo/masmorra ou crie um Mapa Macro regional para começar a explorar com iluminação dinâmica e névoa individual.'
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
          onWheel={(e) => {
            e.preventDefault();
            const delta = e.deltaY < 0 ? 0.1 : -0.1;
            setZoom((z) => Math.max(0.25, Math.min(2.4, Number((z + delta).toFixed(2)))));
          }}
          onPointerDown={handleViewportPointerDown}
          onPointerMove={handleViewportPointerMove}
          onPointerUp={handleViewportPointerUp}
          className="relative rounded-2xl border overflow-hidden select-none"
          style={{
            height: 'clamp(360px, 60dvh, 720px)',
            background: '#090b10',
            borderColor: 'var(--border-strong)',
            touchAction: 'none',
            cursor:
              gmTool === 'select'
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
            {/* Base Uploaded Image (if provided) */}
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
                {/* SVG Grid + Cell Overrides + Reachable Highlight + Thin Walls */}
                <svg
                  width={currentMap.widthPx}
                  height={currentMap.heightPx}
                  style={{ position: 'absolute', inset: 0, zIndex: 10, pointerEvents: 'none' }}
                >
                  <defs>
                    <pattern
                      id="rpgGridPattern"
                      x={effectiveOffX}
                      y={effectiveOffY}
                      width={effectiveSizePx}
                      height={effectiveSizePx}
                      patternUnits="userSpaceOnUse"
                    >
                      <path
                        d={`M ${effectiveSizePx} 0 L 0 0 0 ${effectiveSizePx}`}
                        fill="none"
                        stroke={currentMap.gridStyle.color}
                        strokeOpacity={
                          gmTool === 'calibrate'
                            ? Math.max(0.55, calOpacity)
                            : currentMap.gridStyle.opacity
                        }
                        strokeWidth={gmTool === 'calibrate' ? 2 : 1.2}
                      />
                    </pattern>
                  </defs>

                  {currentMap.gridStyle.visible && (
                    <rect
                      x={effectiveOffX}
                      y={effectiveOffY}
                      width={effectiveGridCols * effectiveSizePx}
                      height={effectiveGridRows * effectiveSizePx}
                      fill="url(#rpgGridPattern)"
                    />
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
                      stroke="rgba(52, 211, 153, 0.72)"
                      strokeWidth={1.5}
                    />
                  ))}

                  {/* Cell Overrides (Blocked Castle Walls & Environmental Zones) */}
                  {mapCellOverrides.map((ov) => {
                    const x = effectiveOffX + ov.cellX * effectiveSizePx;
                    const y = effectiveOffY + ov.cellY * effectiveSizePx;
                    if (ov.isBlocked) {
                      if (!isGm && effectiveViewerUserId) {
                        // Subtle stone edge only if visible, never exposing unvisited secret layouts
                        return null;
                      }
                      return (
                        <rect
                          key={ov.id}
                          x={x}
                          y={y}
                          width={effectiveSizePx}
                          height={effectiveSizePx}
                          fill="rgba(239, 68, 68, 0.34)"
                          stroke="rgba(248, 113, 113, 0.8)"
                          strokeWidth={1.5}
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
                          fill="rgba(56, 189, 248, 0.26)"
                          stroke="rgba(125, 211, 252, 0.75)"
                          strokeDasharray="4 3"
                          strokeWidth={1.5}
                        />
                      );
                    }
                    return null;
                  })}

                  {/* Active Brush Stroke Preview */}
                  {paintedCellsDraft.map((c, idx) => (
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
                    const x1 = effectiveOffX + w.x1 * effectiveSizePx;
                    const y1 = effectiveOffY + w.y1 * effectiveSizePx;
                    const x2 = effectiveOffX + w.x2 * effectiveSizePx;
                    const y2 = effectiveOffY + w.y2 * effectiveSizePx;
                    return (
                      <line
                        key={w.id}
                        x1={x1}
                        y1={y1}
                        x2={x2}
                        y2={y2}
                        stroke={
                          w.isDoor
                            ? w.isOpen
                              ? '#34d399'
                              : '#f59e0b'
                            : '#cbd5e1'
                        }
                        strokeWidth={w.isDoor ? 6 : 5}
                        strokeDasharray={w.isDoor && w.isOpen ? '8 6' : undefined}
                        strokeLinecap="round"
                      />
                    );
                  })}
                </svg>

                {/* Interactive Door Buttons (1-Click Open/Close for GM) */}
                {isGm &&
                  mapWalls
                    .filter((w) => w.isDoor)
                    .map((door) => {
                      const midX = effectiveOffX + ((door.x1 + door.x2) / 2) * effectiveSizePx;
                      const midY = effectiveOffY + ((door.y1 + door.y2) / 2) * effectiveSizePx;
                      return (
                        <button
                          key={`door-btn-${door.id}`}
                          type="button"
                          onPointerDown={(e) => e.stopPropagation()}
                          onClick={(e) => {
                            e.stopPropagation();
                            void apiFetch(`/api/walls/${door.id}`, {
                              method: 'PATCH',
                              json: { isOpen: !door.isOpen },
                            }).then(() => onRefresh());
                          }}
                          aria-label={door.isOpen ? 'Fechar porta' : 'Abrir porta'}
                          title={door.isOpen ? 'Porta aberta (clique para fechar)' : 'Porta fechada (clique para abrir)'}
                          className="rounded-full border flex items-center justify-center cursor-pointer shadow-lg"
                          style={{
                            position: 'absolute',
                            left: `${midX - 16}px`,
                            top: `${midY - 16}px`,
                            width: '32px',
                            height: '32px',
                            zIndex: 30,
                            background: door.isOpen ? '#065f46' : '#78350f',
                            borderColor: door.isOpen ? '#34d399' : '#fbbf24',
                            color: '#fff',
                          }}
                        >
                          {door.isOpen ? (
                            <DoorOpen size={15} aria-hidden="true" />
                          ) : (
                            <DoorClosed size={15} aria-hidden="true" />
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
                        if (gmTool === 'select' && canMove && e.button === 0) {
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

                      {/* Status Badges (Turn Lock / Lit Torch / Mounted) */}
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

                      {/* HP Mini-Bar */}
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

                {/* GPU WebGL2 Dynamic Lighting, 3-State Vision Shroud & Weather Particles */}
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

            {/* MACRO MAP INDIVIDUAL FOG MASK */}
            {currentMap.mapType === 'macro' && (
              <svg
                width={currentMap.widthPx}
                height={currentMap.heightPx}
                style={{ position: 'absolute', inset: 0, zIndex: 18, pointerEvents: 'none' }}
              >
                {effectiveViewerUserId ? (
                  <>
                    <defs>
                      <mask id="macroFogMask">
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
                      mask="url(#macroFogMask)"
                    />
                  </>
                ) : (
                  /* GM Omniscient Macro View: outline already-revealed player zones */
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

            {/* MAP PINS LAYER (Macro & Tactical) */}
            {visiblePinsOnMap.map((pin) => {
              const pxX = (pin.xPct / 100) * currentMap.widthPx;
              const pxY = (pin.yPct / 100) * currentMap.heightPx;
              return (
                <div
                  key={pin.id}
                  onPointerDown={(e) => e.stopPropagation()}
                  className="flex flex-col items-center"
                  style={{
                    position: 'absolute',
                    left: `${pxX}px`,
                    top: `${pxY}px`,
                    transform: 'translate(-50%, -100%)',
                    zIndex: 32,
                  }}
                >
                  <div
                    className="px-2.5 py-1 rounded-xl border shadow-lg flex items-center gap-1.5 font-bold whitespace-nowrap"
                    style={{
                      background: '#0f172a',
                      borderColor: pin.color || '#f59e0b',
                      color: '#f8fafc',
                    }}
                  >
                    <span>
                      {pin.pinType === 'portal'
                        ? '🌀'
                        : pin.pinType === 'loot_container'
                          ? '🧰'
                          : '📍'}
                    </span>
                    <span>{pin.title}</span>

                    {pin.linkedMapId && (
                      <button
                        type="button"
                        onClick={() => setSelectedMapId(pin.linkedMapId)}
                        className="px-1.5 py-0.5 rounded bg-amber-500 text-slate-950 text-[10px] font-extrabold cursor-pointer"
                      >
                        Abrir Mapa
                      </button>
                    )}

                    {isGm && (
                      <button
                        type="button"
                        onClick={() =>
                          void apiFetch(`/api/pins/${pin.id}`, { method: 'DELETE' }).then(() =>
                            onRefresh()
                          )
                        }
                        aria-label={`Remover pino ${pin.title}`}
                        className="text-red-400 cursor-pointer"
                      >
                        <Trash2 size={12} aria-hidden="true" />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {/* ================================================================
              FLOATING DRAGGABLE GRID CALIBRATOR (`gmTool === 'calibrate'`)
             ================================================================ */}
          {isGm && gmTool === 'calibrate' && currentMap.mapType === 'tactical' && (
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
              <div className="flex items-center justify-between gap-2 pb-1.5 border-b" style={{ borderColor: 'var(--border-subtle)' }}>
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
                <label htmlFor={`${calSliderIdPrefix}-size`} className="flex justify-between">
                  <span>Tamanho da Célula:</span>
                  <strong className="font-mono-tabular">{calSizePx}px</strong>
                </label>
                <RangeSliderWithCssVars
                  id={`${calSliderIdPrefix}-size`}
                  min={20}
                  max={180}
                  step={1}
                  value={calSizePx}
                  aria-valuetext={`${calSizePx} pixels`}
                  onChange={(e) => setCalSizePx(Number(e.target.value))}
                />
              </div>

              <div className="flex flex-col gap-0.5">
                <label htmlFor={`${calSliderIdPrefix}-offx`} className="flex justify-between">
                  <span>Offset Horizontal (X):</span>
                  <strong className="font-mono-tabular">{calOffX}px</strong>
                </label>
                <RangeSliderWithCssVars
                  id={`${calSliderIdPrefix}-offx`}
                  min={-120}
                  max={120}
                  step={1}
                  value={calOffX}
                  aria-valuetext={`${calOffX} pixels`}
                  onChange={(e) => setCalOffX(Number(e.target.value))}
                />
              </div>

              <div className="flex flex-col gap-0.5">
                <label htmlFor={`${calSliderIdPrefix}-offy`} className="flex justify-between">
                  <span>Offset Vertical (Y):</span>
                  <strong className="font-mono-tabular">{calOffY}px</strong>
                </label>
                <RangeSliderWithCssVars
                  id={`${calSliderIdPrefix}-offy`}
                  min={-120}
                  max={120}
                  step={1}
                  value={calOffY}
                  aria-valuetext={`${calOffY} pixels`}
                  onChange={(e) => setCalOffY(Number(e.target.value))}
                />
              </div>

              <div className="flex flex-col gap-0.5">
                <label htmlFor={`${calSliderIdPrefix}-op`} className="flex justify-between">
                  <span>Opacidade da Grade:</span>
                  <strong className="font-mono-tabular">{Math.round(calOpacity * 100)}%</strong>
                </label>
                <RangeSliderWithCssVars
                  id={`${calSliderIdPrefix}-op`}
                  min={0}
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
          className="rounded-xl border p-3 flex flex-wrap items-center justify-between gap-2.5"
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
            {/* Mount / Dismount Coupling */}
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
                    .filter((t) => t.id !== selectedToken.id && t.mountedOnTokenId !== selectedToken.id)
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
              onClick={() => onOpenCreatureSheet(selectedToken.creatureId)}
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
          5. MODALS: CREATE MAP & CREATE PIN
         ==================================================================== */}
      <LightDismissDialog
        open={newMapOpen}
        onClose={() => setNewMapOpen(false)}
        title="Criar Mapa Macro ou Tático"
        subtitle="Suba a planta de um castelo/região ou gere um grid pronto para combate."
      >
        <form onSubmit={(e) => void handleCreateMap(e)} className="flex flex-col gap-3 text-xs">
          <label className="flex flex-col gap-1">
            <span className="font-semibold">Nome do Mapa</span>
            <input
              required
              placeholder="Ex: Castelo Corvo Negro — Piso Térreo"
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
            <span className="font-semibold">Imagem da Planta / Mapa (Opcional — WebP 4K automático)</span>
            <input
              type="file"
              accept="image/*"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (!file) return;
                setNmUploading(true);
                void uploadMediaFile(file, workspace.campaign.id, 'map')
                  .then((url) => setNmImageUrl(url))
                  .finally(() => setNmUploading(false));
              }}
              className="px-3 py-2 rounded-xl border"
              style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
            />
            {nmUploading && <span style={{ color: 'var(--accent-amber)' }}>Otimizando imagem em multi-core...</span>}
            {nmImageUrl && <span style={{ color: 'var(--status-ok)' }}>✓ Imagem pronta para o mapa!</span>}
          </label>

          {nmType === 'tactical' && (
            <label className="flex flex-col gap-1">
              <span className="font-semibold">Tamanho Inicial da Célula (px) — ajustável depois no Calibrador</span>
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
              disabled={nmUploading}
              className="px-4 py-2 rounded-xl font-bold cursor-pointer"
              style={{ background: 'var(--accent-amber)', color: 'var(--accent-amber-fg)' }}
            >
              Criar e Abrir Mapa
            </button>
          </div>
        </form>
      </LightDismissDialog>

      <LightDismissDialog
        open={Boolean(newPinCoords)}
        onClose={() => setNewPinCoords(null)}
        title="Novo Marcador / Portal no Mapa"
        subtitle="Crie locais, notas, baús ou portais diretos para mapas táticos."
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
              placeholder="Ex: Entrada da Cripta Congelada"
              value={pinTitle}
              onChange={(e) => setPinTitle(e.target.value)}
              className="px-3 py-2 rounded-xl border"
              style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
            />
          </label>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <label className="flex flex-col gap-1">
              <span className="font-semibold">Tipo</span>
              <select
                value={pinType}
                onChange={(e) => setPinType(e.target.value as MapPinType)}
                className="px-3 py-2 rounded-xl border"
                style={{ background: 'var(--bg-inset)', borderColor: 'var(--border-subtle)' }}
              >
                <option value="location">📍 Local / Cidade</option>
                <option value="portal">🌀 Portal p/ Outro Mapa</option>
                <option value="loot_container">🧰 Baú de Saque</option>
                <option value="note">📜 Nota de Exploração</option>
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
            <span className="font-semibold">Descrição</span>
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
