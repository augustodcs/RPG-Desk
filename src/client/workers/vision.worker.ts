import {
  computeReachableCells,
  computeVisibilityGrid,
  type MinimalCellOverride,
  type MinimalTokenPlacement,
  type MinimalWall,
  type VisibilityLightInput,
  type VisibilityObserverInput,
} from '../../shared/engine/tactical-map.js';
import type { AmbientLightLevel, OccupationMode } from '../../shared/etapa3-types.js';

export interface VisionWorkerRequest {
  requestId: number;
  gridCols: number;
  gridRows: number;
  metersPerCell: number;
  ambientLight: AmbientLightLevel;
  occupationMode: OccupationMode;
  observers: VisibilityObserverInput[];
  lights: VisibilityLightInput[];
  cellOverrides: MinimalCellOverride[];
  walls: MinimalWall[];
  previouslyExplored: number[];
  selectedToken?: {
    token: MinimalTokenPlacement;
    maxMovementMeters: number;
    otherTokens: MinimalTokenPlacement[];
  } | null;
}

export interface VisionWorkerResponse {
  requestId: number;
  states: Uint8Array;
  visibleIndices: number[];
  updatedExploredIndices: number[];
  reachableCells: Array<{ cellX: number; cellY: number; distanceMeters: number }>;
}

self.onmessage = (event: MessageEvent<VisionWorkerRequest>) => {
  const req = event.data;

  const vis = computeVisibilityGrid({
    gridCols: req.gridCols,
    gridRows: req.gridRows,
    metersPerCell: req.metersPerCell,
    ambientLight: req.ambientLight,
    observers: req.observers,
    lights: req.lights,
    cellOverrides: req.cellOverrides,
    walls: req.walls,
    previouslyExplored: req.previouslyExplored,
  });

  const reachableCells = req.selectedToken
    ? computeReachableCells({
        gridCols: req.gridCols,
        gridRows: req.gridRows,
        metersPerCell: req.metersPerCell,
        occupationMode: req.occupationMode,
        token: req.selectedToken.token,
        maxMovementMeters: req.selectedToken.maxMovementMeters,
        cellOverrides: req.cellOverrides,
        walls: req.walls,
        otherTokens: req.selectedToken.otherTokens,
      })
    : [];

  const res: VisionWorkerResponse = {
    requestId: req.requestId,
    states: vis.states,
    visibleIndices: vis.visibleIndices,
    updatedExploredIndices: vis.updatedExploredIndices,
    reachableCells,
  };

  (self as unknown as Worker).postMessage(res, [res.states.buffer]);
};
