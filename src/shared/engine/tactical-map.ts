import type { CreatureSizeCategory } from '../etapa1-types.js';
import {
  VISION_BRIGHT,
  VISION_DIM,
  VISION_EXPLORED,
  VISION_UNKNOWN,
  type AmbientLightLevel,
  type CellVisionCode,
  type MacroRevealShape,
  type MapLightShape,
  type MapRoomPoint,
  type MapWallKind,
  type OccupationMode,
  type TerrainDifficultyLevel,
} from '../etapa3-types.js';

export function sizeCategoryToFootprint(category: CreatureSizeCategory): number {
  switch (category) {
    case 'tiny':
    case 'small':
      return 0.5;
    case 'medium':
      return 1;
    case 'large':
      return 2;
    case 'huge':
    case 'gargantuan':
      return 3;
    default:
      return 1;
  }
}

export function getOccupiedGridCells(
  xCell: number,
  yCell: number,
  sizeFootprint: number
): Array<{ cellX: number; cellY: number }> {
  if (sizeFootprint < 1) {
    return [{ cellX: Math.floor(xCell), cellY: Math.floor(yCell) }];
  }
  const span = Math.max(1, Math.round(sizeFootprint));
  const baseX = Math.round(xCell);
  const baseY = Math.round(yCell);
  const cells: Array<{ cellX: number; cellY: number }> = [];
  for (let dy = 0; dy < span; dy++) {
    for (let dx = 0; dx < span; dx++) {
      cells.push({ cellX: baseX + dx, cellY: baseY + dy });
    }
  }
  return cells;
}

function cross2d(ax: number, ay: number, bx: number, by: number): number {
  return ax * by - ay * bx;
}

function pointOnSegment(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
  eps = 1e-7
): boolean {
  return (
    px >= Math.min(ax, bx) - eps &&
    px <= Math.max(ax, bx) + eps &&
    py >= Math.min(ay, by) - eps &&
    py <= Math.max(ay, by) + eps &&
    Math.abs(cross2d(bx - ax, by - ay, px - ax, py - ay)) <= eps
  );
}

/**
 * Exact 2D segment intersection test between AB and CD.
 */
export function segmentsIntersect(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
  dx: number,
  dy: number
): boolean {
  const rX = bx - ax;
  const rY = by - ay;
  const sX = dx - cx;
  const sY = dy - cy;

  const denom = cross2d(rX, rY, sX, sY);
  const qpX = cx - ax;
  const qpY = cy - ay;
  const eps = 1e-7;

  if (Math.abs(denom) <= eps) {
    // Collinear or parallel
    if (Math.abs(cross2d(qpX, qpY, rX, rY)) > eps) return false;
    return (
      pointOnSegment(cx, cy, ax, ay, bx, by, eps) ||
      pointOnSegment(dx, dy, ax, ay, bx, by, eps) ||
      pointOnSegment(ax, ay, cx, cy, dx, dy, eps)
    );
  }

  const t = cross2d(qpX, qpY, sX, sY) / denom;
  const u = cross2d(qpX, qpY, rX, rY) / denom;
  return t >= -eps && t <= 1 + eps && u >= -eps && u <= 1 + eps;
}

export interface MinimalWall {
  id?: string;
  wallKind?: MapWallKind;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  blocksLight: boolean;
  blocksMovement: boolean;
  isDoor: boolean;
  isOpen: boolean;
  isLocked?: boolean;
  lockDc?: number | null;
  hpCurrent?: number;
  hpMax?: number;
  movementPenaltyMeters?: number;
}

export function isOpenableWall(w: MinimalWall): boolean {
  return Boolean(w.isDoor) || w.wallKind === 'door' || w.wallKind === 'window';
}

export function defaultWallMaxHp(wallKind: MapWallKind): number {
  switch (wallKind) {
    case 'passable_wall':
      return 25;
    case 'door':
      return 20;
    case 'window':
      return 10;
    case 'wall':
    default:
      return 100;
  }
}

export function isWallDestroyed(w: MinimalWall): boolean {
  return (
    typeof w.hpCurrent === 'number' &&
    typeof w.hpMax === 'number' &&
    w.hpMax > 0 &&
    w.hpCurrent <= 0
  );
}

export function defaultWallMovementPenaltyMeters(wallKind: MapWallKind): number {
  if (wallKind === 'passable_wall') return 1.5;
  if (wallKind === 'window') return 3.0;
  return 0;
}

export function getWallTraversalPenaltyMeters(w: MinimalWall): number {
  if (isWallDestroyed(w)) return 0;
  // Blocking walls/closed doors/closed windows are impassable, handled separately
  if (w.blocksMovement && !(isOpenableWall(w) && w.isOpen)) {
    return Number.POSITIVE_INFINITY;
  }
  if (typeof w.movementPenaltyMeters === 'number' && Number.isFinite(w.movementPenaltyMeters)) {
    return Math.max(0, w.movementPenaltyMeters);
  }
  if (w.wallKind === 'passable_wall') return 1.5;
  if (w.wallKind === 'window' && w.isOpen) return 3.0;
  return 0;
}

export function terrainLevelToMultiplier(
  level?: TerrainDifficultyLevel | number | null,
  customMultiplier?: number | null
): number {
  if (
    typeof customMultiplier === 'number' &&
    Number.isFinite(customMultiplier) &&
    customMultiplier > 0
  ) {
    return Math.max(0.25, Math.min(10, customMultiplier));
  }
  if (level === -1) return 0.75; // Calçada / Estrada Pavimentada (favorece locomoção)
  if (level === 1) return 2.0; // Terreno Difícil / Lama / Mato Denso
  if (level === 2) return 3.0; // Terreno Muito Difícil / Lamaçal Fundo / Escombros
  return 1.0; // Padrão (0)
}

export interface MinimalCellOverride {
  cellX: number;
  cellY: number;
  isBlocked: boolean;
  blocksLight: boolean;
  movementCostLevel?: TerrainDifficultyLevel | number;
  customCostMultiplier?: number | null;
  environmentStateId?: string | null;
}

export interface MinimalTokenPlacement {
  id: string;
  xCell: number;
  yCell: number;
  sizeFootprint: number;
  mountedOnTokenId: string | null;
  isHidden?: boolean;
}

function isStepBlockedByWallsOrCells(
  fromX: number,
  fromY: number,
  toX: number,
  toY: number,
  footprintSpan: number,
  gridCols: number,
  gridRows: number,
  blockedCellSet: Set<number>,
  closedMoveWalls: MinimalWall[]
): boolean {
  // Check bounds & blocked cells for entire footprint at `toX, toY`
  for (let dy = 0; dy < footprintSpan; dy++) {
    for (let dx = 0; dx < footprintSpan; dx++) {
      const cx = toX + dx;
      const cy = toY + dy;
      if (cx < 0 || cx >= gridCols || cy < 0 || cy >= gridRows) return true;
      if (blockedCellSet.has(cy * gridCols + cx)) return true;
    }
  }

  // Check wall intersection for each footprint cell transition
  for (let dy = 0; dy < footprintSpan; dy++) {
    for (let dx = 0; dx < footprintSpan; dx++) {
      const sx = fromX + dx + 0.5;
      const sy = fromY + dy + 0.5;
      const tx = toX + dx + 0.5;
      const ty = toY + dy + 0.5;
      for (const w of closedMoveWalls) {
        if (segmentsIntersect(sx, sy, tx, ty, w.x1, w.y1, w.x2, w.y2)) {
          return true;
        }
      }
    }
  }

  // Prevent diagonal corner-cutting when BOTH orthogonal intermediate steps are blocked
  const stepDx = toX - fromX;
  const stepDy = toY - fromY;
  if (Math.abs(stepDx) === 1 && Math.abs(stepDy) === 1) {
    const orthABlocked = isOrthogonalStepBlocked(
      fromX,
      fromY,
      fromX + stepDx,
      fromY,
      footprintSpan,
      gridCols,
      gridRows,
      blockedCellSet,
      closedMoveWalls
    );
    const orthBBlocked = isOrthogonalStepBlocked(
      fromX,
      fromY,
      fromX,
      fromY + stepDy,
      footprintSpan,
      gridCols,
      gridRows,
      blockedCellSet,
      closedMoveWalls
    );
    if (orthABlocked && orthBBlocked) return true;
  }

  return false;
}

function isOrthogonalStepBlocked(
  fromX: number,
  fromY: number,
  toX: number,
  toY: number,
  footprintSpan: number,
  gridCols: number,
  gridRows: number,
  blockedCellSet: Set<number>,
  closedMoveWalls: MinimalWall[]
): boolean {
  for (let dy = 0; dy < footprintSpan; dy++) {
    for (let dx = 0; dx < footprintSpan; dx++) {
      const cx = toX + dx;
      const cy = toY + dy;
      if (cx < 0 || cx >= gridCols || cy < 0 || cy >= gridRows) return true;
      if (blockedCellSet.has(cy * gridCols + cx)) return true;
      const sx = fromX + dx + 0.5;
      const sy = fromY + dy + 0.5;
      const tx = cx + 0.5;
      const ty = cy + 0.5;
      for (const w of closedMoveWalls) {
        if (segmentsIntersect(sx, sy, tx, ty, w.x1, w.y1, w.x2, w.y2)) return true;
      }
    }
  }
  return false;
}

export function tokensCollide(
  movingTokenId: string,
  movingMountedOnId: string | null,
  targetX: number,
  targetY: number,
  movingFootprint: number,
  otherTokens: MinimalTokenPlacement[]
): boolean {
  const movingCells = getOccupiedGridCells(targetX, targetY, movingFootprint);

  for (const other of otherTokens) {
    if (other.id === movingTokenId) continue;
    // Rider and mount coupled together never block each other!
    if (movingMountedOnId === other.id || other.mountedOnTokenId === movingTokenId) continue;
    // Two riders on the same mount also share space
    if (movingMountedOnId && other.mountedOnTokenId === movingMountedOnId) continue;

    if (movingFootprint < 1 && other.sizeFootprint < 1) {
      // Two tiny/small (0.5) tokens only collide if placed on the exact same sub-quadrant
      const sameSubX = Math.abs(targetX - other.xCell) < 0.25;
      const sameSubY = Math.abs(targetY - other.yCell) < 0.25;
      if (sameSubX && sameSubY) return true;
      continue;
    }

    const otherCells = getOccupiedGridCells(other.xCell, other.yCell, other.sizeFootprint);
    for (const mc of movingCells) {
      for (const oc of otherCells) {
        if (mc.cellX === oc.cellX && mc.cellY === oc.cellY) {
          return true;
        }
      }
    }
  }

  return false;
}

interface DijkstraNode {
  idx: number;
  x: number;
  y: number;
  cost: number;
}

function pushMinHeap(heap: DijkstraNode[], node: DijkstraNode): void {
  heap.push(node);
  let i = heap.length - 1;
  while (i > 0) {
    const p = (i - 1) >> 1;
    if (heap[p]!.cost <= heap[i]!.cost) break;
    const tmp = heap[p]!;
    heap[p] = heap[i]!;
    heap[i] = tmp;
    i = p;
  }
}

function popMinHeap(heap: DijkstraNode[]): DijkstraNode | undefined {
  if (heap.length === 0) return undefined;
  const top = heap[0]!;
  const last = heap.pop()!;
  if (heap.length > 0) {
    heap[0] = last;
    let i = 0;
    const n = heap.length;
    while (true) {
      let smallest = i;
      const l = (i << 1) + 1;
      const r = l + 1;
      if (l < n && heap[l]!.cost < heap[smallest]!.cost) smallest = l;
      if (r < n && heap[r]!.cost < heap[smallest]!.cost) smallest = r;
      if (smallest === i) break;
      const tmp = heap[i]!;
      heap[i] = heap[smallest]!;
      heap[smallest] = tmp;
      i = smallest;
    }
  }
  return top;
}

function computeStepEdgePenaltyMeters(
  fromX: number,
  fromY: number,
  toX: number,
  toY: number,
  footprintSpan: number,
  traversablePenaltyWalls: Array<{ wall: MinimalWall; penalty: number }>
): number {
  if (traversablePenaltyWalls.length === 0) return 0;
  let maxPenalty = 0;
  for (let dy = 0; dy < footprintSpan; dy++) {
    for (let dx = 0; dx < footprintSpan; dx++) {
      const sx = fromX + dx + 0.5;
      const sy = fromY + dy + 0.5;
      const tx = toX + dx + 0.5;
      const ty = toY + dy + 0.5;
      for (const item of traversablePenaltyWalls) {
        if (item.penalty <= maxPenalty) continue;
        if (segmentsIntersect(sx, sy, tx, ty, item.wall.x1, item.wall.y1, item.wall.x2, item.wall.y2)) {
          maxPenalty = item.penalty;
        }
      }
    }
  }
  return maxPenalty;
}

/**
 * Computes all reachable top-left grid cells `(cellX, cellY)` within `maxMovementMeters`
 * using 8-directional Weighted Dijkstra respecting blocked cells, closed walls/doors,
 * cell terrain locomotion multipliers (-1 sidewalk 0.75x, 0 normal 1x, +1 mud 2x, +2 bog 3x),
 * traversable obstacle penalties (passable fence +1.5m, open window +3.0m, open door +0m),
 * and occupation mode.
 */
export function computeReachableCells(params: {
  gridCols: number;
  gridRows: number;
  metersPerCell: number;
  occupationMode: OccupationMode;
  token: MinimalTokenPlacement;
  maxMovementMeters: number;
  cellOverrides: MinimalCellOverride[];
  walls: MinimalWall[];
  otherTokens: MinimalTokenPlacement[];
}): Array<{ cellX: number; cellY: number; distanceMeters: number }> {
  const {
    gridCols,
    gridRows,
    metersPerCell,
    occupationMode,
    token,
    maxMovementMeters,
    cellOverrides,
    walls,
    otherTokens,
  } = params;

  const safeMetersPerCell = Math.max(0.1, metersPerCell);
  const span = token.sizeFootprint < 1 ? 1 : Math.max(1, Math.round(token.sizeFootprint));
  const startX = token.sizeFootprint < 1 ? Math.floor(token.xCell) : Math.round(token.xCell);
  const startY = token.sizeFootprint < 1 ? Math.floor(token.yCell) : Math.round(token.yCell);

  if (startX < 0 || startX >= gridCols || startY < 0 || startY >= gridRows) {
    return [];
  }

  const totalCells = gridCols * gridRows;
  const blockedCellSet = new Set<number>();
  const cellMultGrid = new Float64Array(totalCells).fill(1.0);

  for (const ov of cellOverrides) {
    if (ov.cellX < 0 || ov.cellX >= gridCols || ov.cellY < 0 || ov.cellY >= gridRows) continue;
    const idx = ov.cellY * gridCols + ov.cellX;
    if (ov.isBlocked) {
      blockedCellSet.add(idx);
    }
    cellMultGrid[idx] = terrainLevelToMultiplier(ov.movementCostLevel, ov.customCostMultiplier);
  }

  const closedMoveWalls: MinimalWall[] = [];
  const traversablePenaltyWalls: Array<{ wall: MinimalWall; penalty: number }> = [];
  for (const w of walls) {
    if (isWallDestroyed(w)) continue;
    if (w.blocksMovement && !(isOpenableWall(w) && w.isOpen)) {
      closedMoveWalls.push(w);
    } else {
      const pen = getWallTraversalPenaltyMeters(w);
      if (pen > 0 && Number.isFinite(pen)) {
        traversablePenaltyWalls.push({ wall: w, penalty: pen });
      }
    }
  }

  const distMeters = new Float64Array(totalCells).fill(Number.POSITIVE_INFINITY);
  const startIdx = startY * gridCols + startX;
  distMeters[startIdx] = 0;

  const heap: DijkstraNode[] = [];
  pushMinHeap(heap, { idx: startIdx, x: startX, y: startY, cost: 0 });

  const dirs = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
    [1, 1],
    [1, -1],
    [-1, 1],
    [-1, -1],
  ] as const;

  while (heap.length > 0) {
    const cur = popMinHeap(heap)!;
    if (cur.cost > distMeters[cur.idx]! + 1e-9) continue;
    if (cur.cost >= maxMovementMeters + 1e-6) continue;

    for (const [dx, dy] of dirs) {
      const nx = cur.x + dx;
      const ny = cur.y + dy;
      if (nx < 0 || nx >= gridCols || ny < 0 || ny >= gridRows) continue;

      if (
        isStepBlockedByWallsOrCells(
          cur.x,
          cur.y,
          nx,
          ny,
          span,
          gridCols,
          gridRows,
          blockedCellSet,
          closedMoveWalls
        )
      ) {
        continue;
      }

      if (
        occupationMode === 'blocked' &&
        tokensCollide(
          token.id,
          token.mountedOnTokenId,
          nx,
          ny,
          token.sizeFootprint,
          otherTokens
        )
      ) {
        continue;
      }

      let stepTerrainMult = 1.0;
      for (let fy = 0; fy < span; fy++) {
        for (let fx = 0; fx < span; fx++) {
          const m = cellMultGrid[(ny + fy) * gridCols + (nx + fx)] ?? 1.0;
          if (fy === 0 && fx === 0) stepTerrainMult = m;
          else if (m > stepTerrainMult) stepTerrainMult = m;
        }
      }

      const edgePenalty = computeStepEdgePenaltyMeters(
        cur.x,
        cur.y,
        nx,
        ny,
        span,
        traversablePenaltyWalls
      );

      const stepCost = safeMetersPerCell * stepTerrainMult + edgePenalty;
      const nextCost = cur.cost + stepCost;
      if (nextCost > maxMovementMeters + 1e-6) continue;

      const nIdx = ny * gridCols + nx;
      if (nextCost + 1e-7 < distMeters[nIdx]!) {
        distMeters[nIdx] = nextCost;
        pushMinHeap(heap, { idx: nIdx, x: nx, y: ny, cost: nextCost });
      }
    }
  }

  const reachable: Array<{ cellX: number; cellY: number; distanceMeters: number }> = [];
  for (let y = 0; y < gridRows; y++) {
    for (let x = 0; x < gridCols; x++) {
      const d = distMeters[y * gridCols + x]!;
      if (Number.isFinite(d)) {
        reachable.push({
          cellX: x,
          cellY: y,
          distanceMeters: Number(d.toFixed(2)),
        });
      }
    }
  }
  return reachable;
}

export interface MoveValidationResult {
  valid: boolean;
  reason?: string;
  snappedX: number;
  snappedY: number;
  distanceMeters: number;
  enteredEnvironmentIds: string[];
}

/**
 * Authoritative server & client validation for token movement.
 */
export function validateTacticalMove(params: {
  gridCols: number;
  gridRows: number;
  metersPerCell: number;
  occupationMode: OccupationMode;
  token: MinimalTokenPlacement;
  targetXCell: number;
  targetYCell: number;
  maxMovementMeters: number;
  enforceMovementRange: boolean;
  gmOverride: boolean;
  cellOverrides: MinimalCellOverride[];
  walls: MinimalWall[];
  otherTokens: MinimalTokenPlacement[];
}): MoveValidationResult {
  const {
    gridCols,
    gridRows,
    metersPerCell,
    occupationMode,
    token,
    targetXCell,
    targetYCell,
    maxMovementMeters,
    enforceMovementRange,
    gmOverride,
    cellOverrides,
    walls,
    otherTokens,
  } = params;

  const snappedX =
    token.sizeFootprint < 1
      ? Math.floor(targetXCell * 2) / 2
      : Math.round(targetXCell);
  const snappedY =
    token.sizeFootprint < 1
      ? Math.floor(targetYCell * 2) / 2
      : Math.round(targetYCell);

  const destCells = getOccupiedGridCells(snappedX, snappedY, token.sizeFootprint);
  for (const c of destCells) {
    if (c.cellX < 0 || c.cellX >= gridCols || c.cellY < 0 || c.cellY >= gridRows) {
      return {
        valid: false,
        reason: 'Destino fora dos limites do grid tático.',
        snappedX,
        snappedY,
        distanceMeters: 0,
        enteredEnvironmentIds: [],
      };
    }
  }

  const overrideByKey = new Map<string, MinimalCellOverride>();
  for (const ov of cellOverrides) {
    overrideByKey.set(`${ov.cellX},${ov.cellY}`, ov);
  }

  const enteredEnvironmentIds = new Set<string>();
  for (const c of destCells) {
    const ov = overrideByKey.get(`${c.cellX},${c.cellY}`);
    if (ov?.environmentStateId) {
      enteredEnvironmentIds.add(ov.environmentStateId);
    }
    if (!gmOverride && ov?.isBlocked) {
      return {
        valid: false,
        reason: 'Movimento bloqueado por parede sólida ou área intransponível.',
        snappedX,
        snappedY,
        distanceMeters: 0,
        enteredEnvironmentIds: [],
      };
    }
  }

  if (
    !gmOverride &&
    occupationMode === 'blocked' &&
    tokensCollide(
      token.id,
      token.mountedOnTokenId,
      snappedX,
      snappedY,
      token.sizeFootprint,
      otherTokens
    )
  ) {
    return {
      valid: false,
      reason: 'Esta célula já está ocupada por outra criatura (Modo de Ocupação Bloqueado).',
      snappedX,
      snappedY,
      distanceMeters: 0,
      enteredEnvironmentIds: [],
    };
  }

  if (gmOverride) {
    const rawDist =
      Math.max(Math.abs(snappedX - token.xCell), Math.abs(snappedY - token.yCell)) *
      metersPerCell;
    return {
      valid: true,
      snappedX,
      snappedY,
      distanceMeters: Number(rawDist.toFixed(2)),
      enteredEnvironmentIds: [...enteredEnvironmentIds],
    };
  }

  // Non-override move: must follow a valid unobstructed path (respecting closed walls & range)
  const effectiveBudget = enforceMovementRange
    ? maxMovementMeters
    : Math.max(gridCols, gridRows) * metersPerCell * 8;

  const reachable = computeReachableCells({
    gridCols,
    gridRows,
    metersPerCell,
    occupationMode,
    token,
    maxMovementMeters: effectiveBudget,
    cellOverrides,
    walls,
    otherTokens,
  });

  const destBaseX = token.sizeFootprint < 1 ? Math.floor(snappedX) : snappedX;
  const destBaseY = token.sizeFootprint < 1 ? Math.floor(snappedY) : snappedY;
  const match = reachable.find((r) => r.cellX === destBaseX && r.cellY === destBaseY);

  if (!match) {
    return {
      valid: false,
      reason: enforceMovementRange
        ? `Destino fora do alcance efetivo (${maxMovementMeters}m) ou bloqueado por parede/porta fechada.`
        : 'Caminho bloqueado por parede ou porta fechada.',
      snappedX,
      snappedY,
      distanceMeters: 0,
      enteredEnvironmentIds: [],
    };
  }

  return {
    valid: true,
    snappedX,
    snappedY,
    distanceMeters: match.distanceMeters,
    enteredEnvironmentIds: [...enteredEnvironmentIds],
  };
}

export interface VisibilityObserverInput {
  xCell: number;
  yCell: number;
  sizeFootprint: number;
  normalMeters: number;
  infravisionMeters: number;
}

export interface VisibilityLightInput {
  xCell: number;
  yCell: number;
  brightRadiusCells: number;
  dimRadiusCells: number;
  shape?: MapLightShape;
  directionDeg?: number;
  coneAngleDeg?: number;
  beamWidthCells?: number;
}

export function isCellHitByLightShape(
  light: VisibilityLightInput,
  targetXCell: number,
  targetYCell: number
): { hit: boolean; effectiveDistCells: number } {
  const dx = targetXCell - light.xCell;
  const dy = targetYCell - light.yCell;
  const distCells = Math.hypot(dx, dy);
  const maxR = Math.max(light.brightRadiusCells, light.dimRadiusCells);
  if (distCells > maxR) return { hit: false, effectiveDistCells: distCells };

  // Immediate origin cell around the lamp/headlight bulb always catches glow
  if (distCells <= 0.55) {
    return { hit: true, effectiveDistCells: distCells };
  }

  const shape: MapLightShape = light.shape ?? 'radial';
  if (shape === 'cone' && (light.coneAngleDeg ?? 360) < 359) {
    const dirRad = ((light.directionDeg ?? 0) * Math.PI) / 180;
    const ux = Math.cos(dirRad);
    const uy = Math.sin(dirRad);
    const cosTheta = (dx * ux + dy * uy) / distCells;
    const halfAngleRad =
      (Math.max(6, Math.min(360, light.coneAngleDeg ?? 60)) * 0.5 * Math.PI) / 180;
    if (cosTheta < Math.cos(halfAngleRad) - 1e-5) {
      return { hit: false, effectiveDistCells: distCells };
    }
    return { hit: true, effectiveDistCells: distCells };
  }

  if (shape === 'beam') {
    const dirRad = ((light.directionDeg ?? 0) * Math.PI) / 180;
    const ux = Math.cos(dirRad);
    const uy = Math.sin(dirRad);
    const proj = dx * ux + dy * uy;
    const perp = Math.abs(-dx * uy + dy * ux);
    const halfW = Math.max(0.4, (light.beamWidthCells ?? 1.2) * 0.5 + 0.15);
    if (proj < -0.25 || proj > maxR || perp > halfW) {
      return { hit: false, effectiveDistCells: distCells };
    }
    return { hit: true, effectiveDistCells: Math.max(0, proj) };
  }

  return { hit: true, effectiveDistCells: distCells };
}

/**
 * Supercover ray-vs-grid + wall segment LoS check from `(sx, sy)` to `(tx, ty)` in grid units.
 * Intermediate `blocksLight` cells occlude cells behind them while allowing the wall's front face cell to be seen.
 */
export function hasUnobstructedLineOfSight(
  sx: number,
  sy: number,
  tx: number,
  ty: number,
  gridCols: number,
  gridRows: number,
  lightBlockingCells: Uint8Array,
  opaqueWalls: MinimalWall[]
): boolean {
  for (const w of opaqueWalls) {
    if (segmentsIntersect(sx, sy, tx, ty, w.x1, w.y1, w.x2, w.y2)) {
      return false;
    }
  }

  const startCellX = Math.floor(sx);
  const startCellY = Math.floor(sy);
  const endCellX = Math.floor(tx);
  const endCellY = Math.floor(ty);

  const dx = tx - sx;
  const dy = ty - sy;
  const dist = Math.hypot(dx, dy);
  if (dist < 0.5) return true;

  // Sample along the ray at 0.25-cell intervals to catch any intermediate opaque castle wall cell
  const samples = Math.ceil(dist * 4);
  for (let i = 1; i < samples; i++) {
    const t = i / samples;
    const px = sx + dx * t;
    const py = sy + dy * t;
    const cx = Math.floor(px);
    const cy = Math.floor(py);
    if (cx < 0 || cx >= gridCols || cy < 0 || cy >= gridRows) return false;
    if ((cx === startCellX && cy === startCellY) || (cx === endCellX && cy === endCellY)) {
      continue;
    }
    if (lightBlockingCells[cy * gridCols + cx] === 1) {
      return false;
    }
  }

  return true;
}

export interface ComputedVisibilityGrid {
  states: Uint8Array; // length = gridCols * gridRows (0=unknown, 1=explored, 2=dim, 3=bright)
  visibleIndices: number[];
  updatedExploredIndices: number[];
}

/**
 * Computes 3-State Tactical Vision (`VISION_UNKNOWN`, `VISION_EXPLORED`, `VISION_DIM`, `VISION_BRIGHT`)
 * combining ambient lighting, dynamic torch/spell light sources, infravision, walls/doors, and spatial memory.
 */
export function computeVisibilityGrid(params: {
  gridCols: number;
  gridRows: number;
  metersPerCell: number;
  ambientLight: AmbientLightLevel;
  observers: VisibilityObserverInput[];
  lights: VisibilityLightInput[];
  cellOverrides: MinimalCellOverride[];
  walls: MinimalWall[];
  previouslyExplored: Iterable<number>;
}): ComputedVisibilityGrid {
  const {
    gridCols,
    gridRows,
    metersPerCell,
    ambientLight,
    observers,
    lights,
    cellOverrides,
    walls,
    previouslyExplored,
  } = params;

  const totalCells = Math.max(1, gridCols * gridRows);
  const states = new Uint8Array(totalCells);
  const exploredSet = new Set<number>();
  for (const idx of previouslyExplored) {
    if (idx >= 0 && idx < totalCells) {
      exploredSet.add(idx);
      states[idx] = VISION_EXPLORED;
    }
  }

  if (observers.length === 0) {
    return {
      states,
      visibleIndices: [],
      updatedExploredIndices: [...exploredSet],
    };
  }

  const lightBlockingCells = new Uint8Array(totalCells);
  for (const ov of cellOverrides) {
    if (
      ov.blocksLight &&
      ov.cellX >= 0 &&
      ov.cellX < gridCols &&
      ov.cellY >= 0 &&
      ov.cellY < gridRows
    ) {
      lightBlockingCells[ov.cellY * gridCols + ov.cellX] = 1;
    }
  }

  const opaqueWalls = walls.filter(
    (w) => !isWallDestroyed(w) && w.blocksLight && !(isOpenableWall(w) && w.isOpen)
  );

  // 1. Compute scene illumination per cell
  const baseIllum: CellVisionCode =
    ambientLight === 'bright'
      ? VISION_BRIGHT
      : ambientLight === 'dim'
        ? VISION_DIM
        : VISION_UNKNOWN;
  const cellIllum = new Uint8Array(totalCells).fill(baseIllum);

  for (const light of lights) {
    const maxR = Math.max(light.brightRadiusCells, light.dimRadiusCells);
    if (maxR <= 0) continue;

    const minX = Math.max(0, Math.floor(light.xCell - maxR - 1));
    const maxX = Math.min(gridCols - 1, Math.ceil(light.xCell + maxR + 1));
    const minY = Math.max(0, Math.floor(light.yCell - maxR - 1));
    const maxY = Math.min(gridRows - 1, Math.ceil(light.yCell + maxR + 1));

    for (let cy = minY; cy <= maxY; cy++) {
      for (let cx = minX; cx <= maxX; cx++) {
        const idx = cy * gridCols + cx;
        if (cellIllum[idx] === VISION_BRIGHT) continue;

        const shapeCheck = isCellHitByLightShape(light, cx + 0.5, cy + 0.5);
        if (!shapeCheck.hit) continue;

        if (
          !hasUnobstructedLineOfSight(
            light.xCell,
            light.yCell,
            cx + 0.5,
            cy + 0.5,
            gridCols,
            gridRows,
            lightBlockingCells,
            opaqueWalls
          )
        ) {
          continue;
        }

        if (shapeCheck.effectiveDistCells <= light.brightRadiusCells) {
          cellIllum[idx] = VISION_BRIGHT;
        } else if (
          shapeCheck.effectiveDistCells <= light.dimRadiusCells &&
          cellIllum[idx]! < VISION_DIM
        ) {
          cellIllum[idx] = VISION_DIM;
        }
      }
    }
  }

  // 2. Intersect observer line-of-sight & senses with scene illumination
  const visibleIndices: number[] = [];

  for (let cy = 0; cy < gridRows; cy++) {
    for (let cx = 0; cx < gridCols; cx++) {
      const idx = cy * gridCols + cx;
      let bestForCell: CellVisionCode = VISION_UNKNOWN;

      for (const obs of observers) {
        const half = obs.sizeFootprint < 1 ? 0.25 : obs.sizeFootprint / 2;
        const ox = obs.xCell + half;
        const oy = obs.yCell + half;

        const distCells = Math.hypot(cx + 0.5 - ox, cy + 0.5 - oy);
        const distMeters = distCells * metersPerCell;

        // Observer always perceives its own immediate occupied cell
        if (distCells <= Math.max(0.72, half)) {
          const ownState =
            cellIllum[idx] === VISION_BRIGHT ? VISION_BRIGHT : VISION_DIM;
          if (ownState > bestForCell) bestForCell = ownState;
          continue;
        }

        const illum = cellIllum[idx] as CellVisionCode;
        const canPotentiallySee =
          (illum === VISION_BRIGHT && distMeters <= Math.max(obs.normalMeters * 2.5, 45)) ||
          (illum === VISION_DIM && distMeters <= Math.max(obs.normalMeters * 1.5, 27)) ||
          (obs.infravisionMeters > 0 && distMeters <= obs.infravisionMeters);

        if (!canPotentiallySee) continue;

        if (
          !hasUnobstructedLineOfSight(
            ox,
            oy,
            cx + 0.5,
            cy + 0.5,
            gridCols,
            gridRows,
            lightBlockingCells,
            opaqueWalls
          )
        ) {
          continue;
        }

        if (illum === VISION_BRIGHT) {
          bestForCell = VISION_BRIGHT;
          break;
        } else {
          bestForCell = VISION_DIM;
        }
      }

      if (bestForCell >= VISION_DIM) {
        states[idx] = bestForCell;
        visibleIndices.push(idx);
        exploredSet.add(idx);
      }
    }
  }

  return {
    states,
    visibleIndices,
    updatedExploredIndices: [...exploredSet].sort((a, b) => a - b),
  };
}

export function isTokenCurrentlyVisible(
  token: { xCell: number; yCell: number; sizeFootprint: number },
  visionStates: Uint8Array,
  gridCols: number,
  gridRows: number
): boolean {
  const cells = getOccupiedGridCells(token.xCell, token.yCell, token.sizeFootprint);
  for (const c of cells) {
    if (c.cellX < 0 || c.cellX >= gridCols || c.cellY < 0 || c.cellY >= gridRows) continue;
    if ((visionStates[c.cellY * gridCols + c.cellX] ?? 0) >= VISION_DIM) {
      return true;
    }
  }
  return false;
}

export function isMacroPointRevealed(
  xPct: number,
  yPct: number,
  shapes: MacroRevealShape[]
): boolean {
  for (const s of shapes) {
    if (s.kind === 'circle') {
      const r = s.radiusPct ?? 12;
      if (Math.hypot(xPct - s.xPct, yPct - s.yPct) <= r) return true;
    } else {
      const hw = (s.widthPct ?? 20) / 2;
      const hh = (s.heightPct ?? 20) / 2;
      if (
        xPct >= s.xPct - hw &&
        xPct <= s.xPct + hw &&
        yPct >= s.yPct - hh &&
        yPct <= s.yPct + hh
      ) {
        return true;
      }
    }
  }
  return false;
}

export interface CarveOpeningResult<T extends MinimalWall & { id: string }> {
  openingX1: number;
  openingY1: number;
  openingX2: number;
  openingY2: number;
  deletedWallIds: string[];
  replacementSegments: Array<{
    sourceWall: T;
    x1: number;
    y1: number;
    x2: number;
    y2: number;
  }>;
}

/**
 * When a door or window segment `(x1, y1) -> (x2, y2)` is placed along an existing
 * solid or passable wall segment, carves out the overlapping interval so light/sight
 * (for windows) or open passage (for opened doors/windows) is not occluded by the host wall.
 */
export function carveOpeningInCollinearWalls<T extends MinimalWall & { id: string }>(
  existingWalls: T[],
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  collinearToleranceCells = 0.24
): CarveOpeningResult<T> {
  let openingX1 = x1;
  let openingY1 = y1;
  let openingX2 = x2;
  let openingY2 = y2;
  let bestDistSum = Number.POSITIVE_INFINITY;

  const deletedWallIds: string[] = [];
  const replacementSegments: CarveOpeningResult<T>['replacementSegments'] = [];
  const minPiece = 0.02;

  for (const w of existingWalls) {
    if (isOpenableWall(w)) continue;
    const vx = w.x2 - w.x1;
    const vy = w.y2 - w.y1;
    const lenAB = Math.hypot(vx, vy);
    if (lenAB < 1e-4) continue;

    const dirX = vx / lenAB;
    const dirY = vy / lenAB;
    const dist1 = Math.abs((x1 - w.x1) * dirY - (y1 - w.y1) * dirX);
    const dist2 = Math.abs((x2 - w.x1) * dirY - (y2 - w.y1) * dirX);

    if (dist1 > collinearToleranceCells || dist2 > collinearToleranceCells) {
      continue;
    }

    const t1 = (x1 - w.x1) * dirX + (y1 - w.y1) * dirY;
    const t2 = (x2 - w.x1) * dirX + (y2 - w.y1) * dirY;
    const openStart = Math.max(0, Math.min(t1, t2));
    const openEnd = Math.min(lenAB, Math.max(t1, t2));

    if (openEnd - openStart <= minPiece) {
      continue;
    }

    deletedWallIds.push(w.id);

    if (dist1 + dist2 < bestDistSum) {
      bestDistSum = dist1 + dist2;
      openingX1 = Number((w.x1 + dirX * t1).toFixed(6));
      openingY1 = Number((w.y1 + dirY * t1).toFixed(6));
      openingX2 = Number((w.x1 + dirX * t2).toFixed(6));
      openingY2 = Number((w.y1 + dirY * t2).toFixed(6));
    }

    if (openStart > minPiece) {
      replacementSegments.push({
        sourceWall: w,
        x1: w.x1,
        y1: w.y1,
        x2: Number((w.x1 + dirX * openStart).toFixed(6)),
        y2: Number((w.y1 + dirY * openStart).toFixed(6)),
      });
    }

    if (lenAB - openEnd > minPiece) {
      replacementSegments.push({
        sourceWall: w,
        x1: Number((w.x1 + dirX * openEnd).toFixed(6)),
        y1: Number((w.y1 + dirY * openEnd).toFixed(6)),
        x2: w.x2,
        y2: w.y2,
      });
    }
  }

  return {
    openingX1,
    openingY1,
    openingX2,
    openingY2,
    deletedWallIds,
    replacementSegments,
  };
}

export function polygonAbsArea(points: MapRoomPoint[]): number {
  if (points.length < 3) return 0;
  let sum = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i]!;
    const b = points[(i + 1) % points.length]!;
    sum += a.x * b.y - b.x * a.y;
  }
  return Math.abs(sum) * 0.5;
}

export function isPointInPolygon(
  px: number,
  py: number,
  polygon: MapRoomPoint[]
): boolean {
  if (polygon.length < 3) return false;

  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[i]!;
    const b = polygon[j]!;
    if (pointOnSegment(px, py, a.x, a.y, b.x, b.y, 1e-4)) {
      return true;
    }
  }

  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const xi = polygon[i]!.x;
    const yi = polygon[i]!.y;
    const xj = polygon[j]!.x;
    const yj = polygon[j]!.y;

    const intersect =
      yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

export function resolvePointRoom<
  T extends { id: string; name: string; color: string; polygonPoints: MapRoomPoint[] }
>(px: number, py: number, rooms: T[]): T | null {
  let best: T | null = null;
  let bestArea = Number.POSITIVE_INFINITY;
  for (const r of rooms) {
    if (!isPointInPolygon(px, py, r.polygonPoints)) continue;
    const area = polygonAbsArea(r.polygonPoints);
    if (area < bestArea) {
      bestArea = area;
      best = r;
    }
  }
  return best;
}
