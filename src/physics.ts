import {
  AIM_RANGE,
  cellToWorld,
  FACILITY_SPECS,
  FOLLOW_ZONES,
  GRID,
  isValidCell,
  MAP_BUDGET_MAX,
  PHYSICS,
  UNIT_SPECS,
  worldToCell,
} from './constants';
import {
  FacilityState,
  GridCoord,
  HalfMapPreset,
  MoveStepCell,
  OverwatchTile,
  PhysicsEvent,
  PlayerId,
  ReachableCell,
  TimingJudgement,
  TrajectoryResult,
  TrajectoryTriggerKind,
  UnitState,
  Vec3,
} from './types';

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

export function normalizeAngleDiff(angle: number): number {
  let a = angle;
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

export function worldToLocalXZ(
  dx: number,
  dz: number,
  yaw: number
): { lx: number; lz: number } {
  const c = Math.cos(yaw);
  const s = Math.sin(yaw);
  return {
    lx: dx * c - dz * s,
    lz: dx * s + dz * c,
  };
}

export function getComboMultiplier(combo: number): number {
  return 1 + Math.min(Math.max(0, combo - 1), 5) * 0.08;
}

export function getFacilityCells(f: {
  col: number;
  row: number;
  spanCols: number;
  spanRows: number;
}): GridCoord[] {
  const out: GridCoord[] = [];
  for (let dc = 0; dc < f.spanCols; dc++) {
    for (let dr = 0; dr < f.spanRows; dr++) {
      out.push({ col: f.col + dc, row: f.row + dr });
    }
  }
  return out;
}

export function computeHalfMapCost(preset: HalfMapPreset): number {
  return preset.items.reduce((acc, it) => acc + FACILITY_SPECS[it.type].cost, 0);
}

/**
 * Validates a 10x6 half-map: bounds, no overlaps, cost <= MAP_BUDGET_MAX (14),
 * >= 5 spawn cells in localRow 3..5, and at least 1 walkable path from localRow 0 to HQ.
 */
export function validateHalfMap(preset: HalfMapPreset): {
  valid: boolean;
  reason?: string;
} {
  if (
    preset.hqLocalCol < 0 ||
    preset.hqLocalCol + 2 > GRID.cols ||
    preset.hqLocalRow < 2 ||
    preset.hqLocalRow + 2 > GRID.halfRows
  ) {
    return { valid: false, reason: '本丸は後方エリア(下4列)内に配置してください' };
  }

  const cost = computeHalfMapCost(preset);
  if (cost > MAP_BUDGET_MAX) {
    return { valid: false, reason: `コスト上限(${MAP_BUDGET_MAX})を超えています` };
  }

  const occupied = new Set<string>();
  const hardImpassable = new Set<string>();
  const nonStoppableFloor = new Set<string>();

  const hqCells = getFacilityCells({
    col: preset.hqLocalCol,
    row: preset.hqLocalRow,
    spanCols: 2,
    spanRows: 2,
  });
  for (const hc of hqCells) {
    const key = `${hc.col},${hc.row}`;
    occupied.add(key);
    hardImpassable.add(key);
  }

  for (const item of preset.items) {
    const spec = FACILITY_SPECS[item.type];
    if (
      item.localCol < 0 ||
      item.localRow < 0 ||
      item.localCol + spec.spanCols > GRID.cols ||
      item.localRow + spec.spanRows > GRID.halfRows
    ) {
      return { valid: false, reason: '範囲外の施設があります' };
    }
    for (const c of getFacilityCells({
      col: item.localCol,
      row: item.localRow,
      spanCols: spec.spanCols,
      spanRows: spec.spanRows,
    })) {
      const key = `${c.col},${c.row}`;
      if (occupied.has(key)) {
        return { valid: false, reason: '施設同士または本丸が重なっています' };
      }
      occupied.add(key);
      if (spec.blocksMovement && !spec.climbable) {
        hardImpassable.add(key);
      }
      if (!spec.blocksMovement && !spec.isFloorTrap) {
        nonStoppableFloor.add(key);
      }
    }
  }

  // Ensure >= 5 empty spawn cells in back rows (localRow 3..5)
  let emptyBackCells = 0;
  for (let r = 3; r < GRID.halfRows; r++) {
    for (let c = 0; c < GRID.cols; c++) {
      if (!occupied.has(`${c},${r}`)) emptyBackCells++;
    }
  }
  if (emptyBackCells < 5) {
    return { valid: false, reason: 'ユニット初期配置用の空きマスが不足しています' };
  }

  // BFS from frontline (localRow = 0) to verify HQ isn't walled off
  const queue: GridCoord[] = [];
  const visited = new Set<string>();
  for (let c = 0; c < GRID.cols; c++) {
    const key = `${c},0`;
    if (!hardImpassable.has(key)) {
      visited.add(key);
      queue.push({ col: c, row: 0 });
    }
  }

  const dirs = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ];

  let canTouchHq = false;
  while (queue.length > 0) {
    const cur = queue.shift()!;
    const curKey = `${cur.col},${cur.row}`;
    if (
      !hardImpassable.has(curKey) &&
      !nonStoppableFloor.has(curKey) &&
      hqCells.some(
        (hc) => Math.abs(hc.col - cur.col) <= 1 && Math.abs(hc.row - cur.row) <= 1
      )
    ) {
      canTouchHq = true;
      break;
    }
    for (const [dc, dr] of dirs) {
      const nc = cur.col + dc;
      const nr = cur.row + dr;
      if (nc < 0 || nc >= GRID.cols || nr < 0 || nr >= GRID.halfRows) continue;
      const key = `${nc},${nr}`;
      if (visited.has(key) || hardImpassable.has(key)) continue;
      visited.add(key);
      queue.push({ col: nc, row: nr });
    }
  }

  if (!canTouchHq) {
    return { valid: false, reason: '本丸へのルートを完全に塞ぐ配置はできません' };
  }

  return { valid: true };
}

export function getFacilityAtCell(
  col: number,
  row: number,
  facilities: FacilityState[]
): FacilityState | null {
  for (const f of facilities) {
    if (f.durability <= 0 && f.type !== 'hq') continue;
    if (
      col >= f.col &&
      col < f.col + f.spanCols &&
      row >= f.row &&
      row < f.row + f.spanRows
    ) {
      return f;
    }
  }
  return null;
}

export function getCellSupportElevation(
  col: number,
  row: number,
  facilities: FacilityState[],
  viewer?: PlayerId
): number | null {
  const f = getFacilityAtCell(col, row, facilities);
  if (!f) return 0;
  if (f.durability <= 0 && f.type !== 'hq') return 0;
  // Unrevealed enemy facilities are uniformly treated as impassable solid monoliths (no Fog leak!)
  if (viewer !== undefined && f.owner !== viewer && !f.revealedBy[viewer]) {
    return null;
  }
  if (!f.blocksMovement) return 0;
  if (f.climbable) return f.height;
  return null;
}

export function computeVisionCells(
  viewer: PlayerId,
  units: UnitState[]
): Set<string> {
  const visible = new Set<string>();
  for (const u of units) {
    if (!u.alive || u.owner !== viewer) continue;
    const range = u.moveRange + (u.y > 1.0 ? 1 : 0) + 0.35;
    for (let r = 0; r < GRID.rows; r++) {
      for (let c = 0; c < GRID.cols; c++) {
        if (Math.hypot(c - u.col, r - u.row) <= range) {
          visible.add(`${c},${r}`);
        }
      }
    }
  }
  return visible;
}

export function isEnemyUnitVisible(
  enemy: UnitState,
  viewer: PlayerId,
  visionCells: Set<string>
): boolean {
  if (!enemy.alive) return false;
  if (enemy.owner === viewer) return true;
  if (enemy.flying) return true;
  return visionCells.has(`${enemy.col},${enemy.row}`);
}

export function updateFogOfWar(
  viewer: PlayerId,
  units: UnitState[],
  facilities: FacilityState[]
): { visionCells: Set<string>; newlyRevealed: number } {
  const visionCells = computeVisionCells(viewer, units);
  let newlyRevealed = 0;

  for (const f of facilities) {
    if (f.owner === viewer) {
      f.revealedBy[viewer] = true;
      continue;
    }
    if (f.revealedBy[viewer]) continue;
    for (const c of getFacilityCells(f)) {
      if (visionCells.has(`${c.col},${c.row}`)) {
        f.revealedBy[viewer] = true;
        newlyRevealed += 1;
        break;
      }
    }
  }

  return { visionCells, newlyRevealed };
}

/**
 * 3D Line-of-Sight check (respects Fog of War when `viewer` is provided).
 */
export function hasLineOfSight3D(
  fromX: number,
  fromY: number,
  fromZ: number,
  toX: number,
  toY: number,
  toZ: number,
  facilities: FacilityState[],
  ignoreIds: Set<string> = new Set(),
  viewer?: PlayerId
): boolean {
  const samples = 24;
  for (let i = 2; i <= samples - 2; i++) {
    const t = i / samples;
    const px = fromX + (toX - fromX) * t;
    const py = fromY + (toY - fromY) * t;
    const pz = fromZ + (toZ - fromZ) * t;

    for (const f of facilities) {
      if (f.durability <= 0 || ignoreIds.has(f.id)) continue;
      const isKnown =
        viewer === undefined || f.owner === viewer || f.revealedBy[viewer];
      const blocks = isKnown ? f.blocksMovement : true;
      const effHeight = isKnown ? f.height : 2.5;
      if (!blocks) continue;
      if (py >= effHeight - 0.08) continue;
      const hw = f.width * 0.5 - 0.06;
      const hd = f.depth * 0.5 - 0.06;
      if (
        px >= f.x - hw &&
        px <= f.x + hw &&
        pz >= f.z - hd &&
        pz <= f.z + hd
      ) {
        return false;
      }
    }
  }
  return true;
}

/**
 * Computes reactive Overwatch / Counter-Guard cells watched by a single unit:
 * - SNIPER: straight line 4 tiles (5 on rooftop!) in facing direction `yaw`, blocked by solid buildings.
 * - POWER: 3 frontal 8-adjacent tiles in facing direction `yaw` (bypassable by flanking side/rear!).
 */
export function computeUnitOverwatchTiles(
  watcher: UnitState,
  facilities: FacilityState[],
  viewerForLoS?: PlayerId
): OverwatchTile[] {
  if (!watcher.alive || !watcher.overwatchReady) return [];
  const tiles: OverwatchTile[] = [];

  if (watcher.type === 'power') {
    const fwdX = Math.sin(watcher.yaw);
    const fwdZ = Math.cos(watcher.yaw);
    for (let dr = -1; dr <= 1; dr++) {
      for (let dc = -1; dc <= 1; dc++) {
        if (dc === 0 && dr === 0) continue;
        const nc = watcher.col + dc;
        const nr = watcher.row + dr;
        if (!isValidCell(nc, nr)) continue;
        const elev = getCellSupportElevation(nc, nr, facilities, viewerForLoS);
        if (elev === null || Math.abs(elev - watcher.y) > 2.5) continue;

        const len = Math.hypot(dc, dr);
        const dot = (dc / len) * fwdX + (dr / len) * fwdZ;
        if (dot >= 0.45) {
          tiles.push({
            col: nc,
            row: nr,
            watcherId: watcher.id,
            watcherOwner: watcher.owner,
            watcherType: 'power',
          });
        }
      }
    }
    return tiles;
  }

  if (watcher.type === 'sniper') {
    const effRange = watcher.attackRange + (watcher.y > 1.0 ? 1 : 0);
    const eyeY = watcher.y + 1.15;
    const ownRoof =
      watcher.y > 0.5 ? getFacilityAtCell(watcher.col, watcher.row, facilities) : null;
    const ignore = new Set<string>();
    if (ownRoof) ignore.add(ownRoof.id);

    for (let r = 0; r < GRID.rows; r++) {
      for (let c = 0; c < GRID.cols; c++) {
        if (c === watcher.col && r === watcher.row) continue;
        const gridDist = Math.hypot(c - watcher.col, r - watcher.row);
        if (gridDist > effRange + 0.35) continue;

        const elev = getCellSupportElevation(c, r, facilities, viewerForLoS);
        if (elev === null) continue;

        const wp = cellToWorld(c, r);
        const { lx, lz } = worldToLocalXZ(wp.x - watcher.x, wp.z - watcher.z, watcher.yaw);
        if (lz < GRID.cellSize * 0.45 || Math.abs(lx) > GRID.cellSize * 0.56) {
          continue;
        }

        const cellIgnore = new Set(ignore);
        const targetRoof = elev > 0.5 ? getFacilityAtCell(c, r, facilities) : null;
        if (targetRoof) cellIgnore.add(targetRoof.id);

        if (
          hasLineOfSight3D(
            watcher.x,
            eyeY,
            watcher.z,
            wp.x,
            elev + 0.95,
            wp.z,
            facilities,
            cellIgnore,
            viewerForLoS
          )
        ) {
          tiles.push({
            col: c,
            row: r,
            watcherId: watcher.id,
            watcherOwner: watcher.owner,
            watcherType: 'sniper',
          });
        }
      }
    }
  }

  return tiles;
}

export function computeTeamOverwatchMap(
  watcherOwner: PlayerId,
  units: UnitState[],
  facilities: FacilityState[],
  onlyVisibleTo?: { viewer: PlayerId; visionCells: Set<string> }
): Map<string, OverwatchTile[]> {
  const map = new Map<string, OverwatchTile[]>();
  for (const u of units) {
    if (!u.alive || u.owner !== watcherOwner || !u.overwatchReady) continue;
    if (
      onlyVisibleTo &&
      !isEnemyUnitVisible(u, onlyVisibleTo.viewer, onlyVisibleTo.visionCells)
    ) {
      continue;
    }
    const tiles = computeUnitOverwatchTiles(u, facilities, onlyVisibleTo?.viewer);
    for (const t of tiles) {
      const k = `${t.col},${t.row}`;
      const list = map.get(k);
      if (list) list.push(t);
      else map.set(k, [t]);
    }
  }
  return map;
}

/**
 * Checks if attacking `target` from `(attackerX, attackerZ)` is a Side/Rear Flank (`裏取り`):
 * Outside target's forward 150-degree cone -> +30% damage & ignores frontal cover brace!
 */
export function isFlankAttack(
  attackerX: number,
  attackerZ: number,
  target: UnitState
): boolean {
  const dx = attackerX - target.x;
  const dz = attackerZ - target.z;
  const len = Math.hypot(dx, dz);
  if (len < 1e-3) return false;
  const fwdX = Math.sin(target.yaw);
  const fwdZ = Math.cos(target.yaw);
  const dot = (dx / len) * fwdX + (dz / len) * fwdZ;
  return dot < 0.22;
}

/**
 * Dijkstra movement range with:
 * - Rooftop climbing (+1 extra move cost => cost 2)
 * - Safe-path tie-breaking (when two routes have equal move cost, prefers avoiding visible Overwatch / Traps!)
 * - Parent pointers so `reconstructMovePath` traces exact stepped cells for Trap / Overwatch interception!
 */
export function computeReachableCells(
  unit: UnitState,
  allUnits: UnitState[],
  facilities: FacilityState[],
  visionCells?: Set<string>,
  originCol = unit.col,
  originRow = unit.row
): ReachableCell[] {
  const vSet = visionCells ?? computeVisionCells(unit.owner, allUnits);
  const blockedPass = new Set<string>();
  const occupiedStop = new Set<string>();
  const visibleTrapHazards = new Set<string>();

  for (const f of facilities) {
    if (f.durability <= 0 && f.type !== 'hq') continue;
    if (!f.blocksMovement) {
      for (const c of getFacilityCells(f)) {
        const k = `${c.col},${c.row}`;
        if (f.type === 'springtrap') {
          // Units CAN step onto enemy springtrap (triggering it!) or pass friendly springtrap,
          // just cannot stop passively on friendly springtrap.
          if (f.owner === unit.owner) {
            occupiedStop.add(k);
          } else if (f.revealedBy[unit.owner]) {
            visibleTrapHazards.add(k);
          }
        } else {
          occupiedStop.add(k);
        }
      }
    }
  }

  for (const other of allUnits) {
    if (!other.alive || other.id === unit.id) continue;
    const isVisible =
      other.owner === unit.owner || isEnemyUnitVisible(other, unit.owner, vSet);
    if (!isVisible) continue;

    const key = `${other.col},${other.row}`;
    occupiedStop.add(key);
    if (other.owner !== unit.owner) {
      blockedPass.add(key);
    }
  }

  // Known enemy overwatch cells add tiny tie-breaker penalty (0.01) so equal-cost paths walk around danger!
  const enemyOwner: PlayerId = unit.owner === 1 ? 2 : 1;
  const visibleOverwatch = computeTeamOverwatchMap(enemyOwner, allUnits, facilities, {
    viewer: unit.owner,
    visionCells: vSet,
  });

  const startElev =
    getCellSupportElevation(originCol, originRow, facilities, unit.owner) ?? 0;

  interface NodeState {
    col: number;
    row: number;
    cost: number;
    hazardScore: number;
    elev: number;
    parentCol: number | null;
    parentRow: number | null;
  }

  const bestMap = new Map<string, NodeState>();
  const startKey = `${originCol},${originRow}`;
  const startNode: NodeState = {
    col: originCol,
    row: originRow,
    cost: 0,
    hazardScore: 0,
    elev: startElev,
    parentCol: null,
    parentRow: null,
  };
  bestMap.set(startKey, startNode);
  const queue: NodeState[] = [startNode];

  const dirs = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ];

  while (queue.length > 0) {
    queue.sort((a, b) => a.cost - b.cost || a.hazardScore - b.hazardScore);
    const cur = queue.shift()!;
    const curKey = `${cur.col},${cur.row}`;
    const stored = bestMap.get(curKey);
    if (
      stored &&
      (stored.cost < cur.cost ||
        (stored.cost === cur.cost && stored.hazardScore < cur.hazardScore))
    ) {
      continue;
    }
    if (cur.cost >= unit.moveRange) continue;

    for (const [dc, dr] of dirs) {
      const nc = cur.col + dc;
      const nr = cur.row + dr;
      if (!isValidCell(nc, nr)) continue;
      const key = `${nc},${nr}`;
      if (blockedPass.has(key)) continue;

      const nextElev = getCellSupportElevation(nc, nr, facilities, unit.owner);
      if (nextElev === null) continue;

      const isStepUp = nextElev > cur.elev + 0.3;
      const stepCost = isStepUp ? 2 : 1;
      const nextCost = cur.cost + stepCost;
      if (nextCost > unit.moveRange) continue;

      const cellDanger =
        (visibleTrapHazards.has(key) ? 2 : 0) +
        (visibleOverwatch.has(key) ? 1 : 0);
      const nextHazard = cur.hazardScore + cellDanger;

      const prev = bestMap.get(key);
      if (
        !prev ||
        nextCost < prev.cost ||
        (nextCost === prev.cost && nextHazard < prev.hazardScore)
      ) {
        const nextNode: NodeState = {
          col: nc,
          row: nr,
          cost: nextCost,
          hazardScore: nextHazard,
          elev: nextElev,
          parentCol: cur.col,
          parentRow: cur.row,
        };
        bestMap.set(key, nextNode);
        queue.push(nextNode);
      }
    }
  }

  const buildFullPath = (endNode: NodeState): MoveStepCell[] => {
    const steps: MoveStepCell[] = [];
    let cur: NodeState | undefined = endNode;
    let guard = 0;
    while (cur && guard++ < 24) {
      steps.push({ col: cur.col, row: cur.row, elevation: cur.elev });
      if (cur.parentCol === null || cur.parentRow === null) break;
      cur = bestMap.get(`${cur.parentCol},${cur.parentRow}`);
    }
    steps.reverse();
    return steps.slice(1); // Every stepped cell including pass-through allies & floor pads!
  };

  const result: ReachableCell[] = [];
  for (const [key, node] of bestMap.entries()) {
    if (!occupiedStop.has(key)) {
      result.push({
        col: node.col,
        row: node.row,
        cost: node.cost,
        elevation: node.elev,
        isClimb: node.elev > 0.5,
        path: buildFullPath(node),
      });
    }
  }
  return result;
}

export function reconstructMovePath(
  destCol: number,
  destRow: number,
  reachable: ReachableCell[]
): MoveStepCell[] {
  const found = reachable.find((rc) => rc.col === destCol && rc.row === destRow);
  return found ? found.path : [];
}

export type MoveInterruptResult =
  | {
      kind: 'spring_trap';
      cell: MoveStepCell;
      trap: FacilityState;
    }
  | {
      kind: 'overwatch';
      cell: MoveStepCell;
      watcher: UnitState;
    }
  | null;

/**
 * Checks each stepped tile along a unit's full movement path (including pass-through tiles!) for:
 * 1. Stepping on an enemy `springtrap` (launches mover in trap's yaw!)
 * 2. Entering an enemy `SNIPER` Overwatch Line or `POWER` Front Counter Guard!
 */
export function evaluateMovementInterrupt(
  mover: UnitState,
  stepPath: MoveStepCell[],
  allUnits: UnitState[],
  facilities: FacilityState[]
): MoveInterruptResult {
  const enemyOwner: PlayerId = mover.owner === 1 ? 2 : 1;
  const trueOverwatch = computeTeamOverwatchMap(enemyOwner, allUnits, facilities);

  for (const step of stepPath) {
    // 1. Check enemy Spring Trap on this tile
    const fac = getFacilityAtCell(step.col, step.row, facilities);
    if (
      fac &&
      fac.type === 'springtrap' &&
      fac.owner !== mover.owner &&
      fac.durability > 0
    ) {
      return { kind: 'spring_trap', cell: step, trap: fac };
    }

    // 2. Check enemy Sniper Overwatch or Power Counter Guard on this tile
    const owList = trueOverwatch.get(`${step.col},${step.row}`);
    if (owList && owList.length > 0) {
      const watcher = allUnits.find(
        (u) => u.id === owList[0].watcherId && u.alive && u.overwatchReady
      );
      if (watcher) {
        return { kind: 'overwatch', cell: step, watcher };
      }
    }
  }

  return null;
}

export function isCellAdjacentToFacility(
  col: number,
  row: number,
  fac: FacilityState
): boolean {
  for (const fc of getFacilityCells(fac)) {
    const dc = Math.abs(fc.col - col);
    const dr = Math.abs(fc.row - row);
    if (dc <= 1 && dr <= 1 && !(dc === 0 && dr === 0)) {
      return true;
    }
  }
  return false;
}

export function getAttackableTargets(
  attacker: UnitState,
  fromCol: number,
  fromRow: number,
  fromElev: number,
  allUnits: UnitState[],
  facilities: FacilityState[],
  visionCells?: Set<string>
): { units: UnitState[]; enemyHq: FacilityState | null } {
  const vSet = visionCells ?? computeVisionCells(attacker.owner, allUnits);
  const enemyHqCandidate =
    facilities.find(
      (f) =>
        f.type === 'hq' &&
        f.owner !== attacker.owner &&
        f.durability > 0 &&
        f.revealedBy[attacker.owner]
    ) ?? null;

  if (!attacker.isRanged) {
    const units = allUnits.filter((u) => {
      if (!u.alive || u.owner === attacker.owner) return false;
      if (!isEnemyUnitVisible(u, attacker.owner, vSet)) return false;
      const dc = Math.abs(u.col - fromCol);
      const dr = Math.abs(u.row - fromRow);
      if (!(dc <= 1 && dr <= 1 && !(dc === 0 && dr === 0))) return false;
      return Math.abs(u.y - fromElev) <= 2.6;
    });

    const canHitHq =
      enemyHqCandidate &&
      isCellAdjacentToFacility(fromCol, fromRow, enemyHqCandidate)
        ? enemyHqCandidate
        : null;

    return { units, enemyHq: canHitHq };
  }

  const effRange = attacker.attackRange + (fromElev > 1.0 ? 1 : 0);
  const attackerWorld = cellToWorld(fromCol, fromRow);
  const eyeY = fromElev + 1.15;

  const ownRoof =
    fromElev > 0.5 ? getFacilityAtCell(fromCol, fromRow, facilities) : null;
  const baseIgnore = new Set<string>();
  if (ownRoof) baseIgnore.add(ownRoof.id);

  const units = allUnits.filter((u) => {
    if (!u.alive || u.owner === attacker.owner) return false;
    if (!isEnemyUnitVisible(u, attacker.owner, vSet)) return false;
    const dc = u.col - fromCol;
    const dr = u.row - fromRow;
    if (dc === 0 && dr === 0) return false;
    if (Math.hypot(dc, dr) > effRange + 0.35) return false;

    const ignore = new Set(baseIgnore);
    const enemyRoof = u.y > 0.5 ? getFacilityAtCell(u.col, u.row, facilities) : null;
    if (enemyRoof) ignore.add(enemyRoof.id);

    return hasLineOfSight3D(
      attackerWorld.x,
      eyeY,
      attackerWorld.z,
      u.x,
      u.y + 0.95,
      u.z,
      facilities,
      ignore,
      attacker.owner
    );
  });

  let canSnipeHq: FacilityState | null = null;
  if (enemyHqCandidate) {
    const hqIgnore = new Set(baseIgnore);
    hqIgnore.add(enemyHqCandidate.id);
    for (const hc of getFacilityCells(enemyHqCandidate)) {
      const dist = Math.hypot(hc.col - fromCol, hc.row - fromRow);
      if (dist > 0.1 && dist <= effRange + 0.35) {
        const hp = cellToWorld(hc.col, hc.row);
        if (
          hasLineOfSight3D(
            attackerWorld.x,
            eyeY,
            attackerWorld.z,
            hp.x,
            2.1,
            hp.z,
            facilities,
            hqIgnore,
            attacker.owner
          )
        ) {
          canSnipeHq = enemyHqCandidate;
          break;
        }
      }
    }
  }

  return { units, enemyHq: canSnipeHq };
}

export interface TurnPhysicsContext {
  activePlayer: PlayerId; // The team dealing knockback / chaining links during this physics run
  attackerId: string;
  primaryTargetId?: string; // Attacked unit (secondary/chained units only take light bonus chip damage!)
  combo: number;
  turnElapsed: number;
  followUpsThisTurn: number;
}

export class PhysicsWorld {
  /**
   * Triggers an enemy Spring Trap (`バネ罠`) when a moving unit steps on it!
   * Tank absorbs with `ARMOR GUARD`; fragile units get launched into the defender's trap/link kill-zone!
   */
  public triggerSpringTrapOnMover(
    mover: UnitState,
    trap: FacilityState,
    allFacilities: FacilityState[],
    ctx: TurnPhysicsContext
  ): PhysicsEvent[] {
    const events: PhysicsEvent[] = [];
    trap.revealedBy[1] = true;
    trap.revealedBy[2] = true;
    trap.durability = Math.max(0, trap.durability - 1);
    trap.animTimer = 0.45;

    const dirX = Math.sin(trap.yaw);
    const dirZ = Math.cos(trap.yaw);

    const hSpeed = mover.isAnchor ? 4.2 : 13.8 * mover.knockbackResist;
    const upVy = mover.isAnchor ? 2.6 : 8.8;

    mover.flying = true;
    mover.vx = dirX * hSpeed;
    mover.vz = dirZ * hSpeed;
    mover.vy = upVy;
    mover.wallHitCooldown = 0;
    mover.groundBounceCooldown = 0;
    mover.hasImpactedOnce = false;
    mover.postImpactDecayScale = 1.0;
    mover.postImpactBounceBonus = 0;
    mover.panelCooldowns[`fac_${trap.id}`] = 0.55;

    ctx.primaryTargetId = mover.id;
    ctx.combo = 1;
    const dmg = mover.isAnchor ? 40 : 75;
    this.applyDamage(mover, dmg, allFacilities, events, ctx, {
      kind: 'spring_trap',
      label: mover.isAnchor ? 'ARMOR GUARD!' : 'SPRING TRAP!!',
      color: mover.isAnchor ? '#f59e0b' : '#f43f5e',
      shakeIntensity: mover.isAnchor ? 0.24 : 0.46,
      hitStopSec: 0.065,
    });

    return events;
  }

  /**
   * Triggers reactive Overwatch (`SNIPER` laser intercept or `POWER` front counter smash)
   * when an enemy walks into the watcher's threat zone!
   */
  public triggerOverwatchOnMover(
    watcher: UnitState,
    mover: UnitState,
    allFacilities: FacilityState[],
    ctx: TurnPhysicsContext
  ): PhysicsEvent[] {
    const events: PhysicsEvent[] = [];
    watcher.overwatchReady = false;

    const dx = mover.x - watcher.x;
    const dz = mover.z - watcher.z;
    const len = Math.hypot(dx, dz) || 1;
    const dirX = dx / len;
    const dirZ = dz / len;

    watcher.yaw = Math.atan2(dirX, dirZ);
    watcher.lungeTimer = 0.22;
    watcher.lungeDirX = watcher.type === 'sniper' ? -dirX * 0.35 : dirX;
    watcher.lungeDirZ = watcher.type === 'sniper' ? -dirZ * 0.35 : dirZ;

    if (watcher.type === 'sniper') {
      events.push({
        kind: 'snipe_shot',
        sourcePos: { x: watcher.x, y: watcher.y + 1.05, z: watcher.z },
        position: { x: mover.x, y: mover.y + mover.height * 0.6, z: mover.z },
        color: '#34d399',
      });
    }

    const baseSpeed = watcher.type === 'sniper' ? 12.8 : 14.0;
    const hSpeed = mover.isAnchor ? 4.0 : baseSpeed * mover.knockbackResist;
    const upVy = mover.isAnchor ? 2.4 : 6.4;

    mover.flying = true;
    mover.vx = dirX * hSpeed;
    mover.vz = dirZ * hSpeed;
    mover.vy = upVy;
    mover.wallHitCooldown = 0;
    mover.groundBounceCooldown = 0;
    mover.hasImpactedOnce = false;
    mover.postImpactDecayScale = 1.0;
    mover.postImpactBounceBonus = 0;

    ctx.primaryTargetId = mover.id;
    ctx.combo = 1;
    const rawDmg = watcher.type === 'sniper' ? 115 : 130;
    const dmg = mover.isAnchor ? Math.round(rawDmg * 0.5) : rawDmg;
    this.applyDamage(mover, dmg, allFacilities, events, ctx, {
      kind: watcher.type === 'sniper' ? 'overwatch_snipe' : 'overwatch_counter',
      sourcePos: { x: watcher.x, y: watcher.y + 1.0, z: watcher.z },
      label: mover.isAnchor
        ? 'ARMOR GUARD!'
        : watcher.type === 'sniper'
        ? 'INTERCEPT SNIPE!'
        : 'COUNTER SMASH!',
      color: mover.isAnchor
        ? '#f59e0b'
        : watcher.type === 'sniper'
        ? '#34d399'
        : '#f97316',
      shakeIntensity: mover.isAnchor ? 0.25 : 0.45,
      hitStopSec: 0.065,
    });

    return events;
  }

  public initiateSmash(
    attacker: UnitState,
    targetEnemy: UnitState,
    aimYaw: number,
    aimRangeRatio: number,
    timing: TimingJudgement,
    ctx: TurnPhysicsContext,
    allUnits: UnitState[] = [],
    allFacilities: FacilityState[] = [],
    silentPreview = false
  ): PhysicsEvent[] {
    const events: PhysicsEvent[] = [];
    const spec = UNIT_SPECS[attacker.type];

    const dirX = Math.sin(aimYaw);
    const dirZ = Math.cos(aimYaw);

    attacker.yaw = Math.atan2(
      targetEnemy.x - attacker.x,
      targetEnemy.z - attacker.z
    );

    const gridDist = Math.hypot(
      targetEnemy.col - attacker.col,
      targetEnemy.row - attacker.row
    );
    const isLongShot = attacker.isRanged && gridDist > 1.5;

    // Strategic Flanking Check (`裏取り +30%`) vs Frontal Cover/Tank Brace (`踏ん張り`)
    const flanked = isFlankAttack(attacker.x, attacker.z, targetEnemy);
    const hasAdjacentFriendlyTank = allUnits.some(
      (u) =>
        u.alive &&
        u.id !== targetEnemy.id &&
        u.owner === targetEnemy.owner &&
        u.isAnchor &&
        Math.abs(u.col - targetEnemy.col) <= 1 &&
        Math.abs(u.row - targetEnemy.row) <= 1
    );
    const frontalBraced =
      !flanked && (targetEnemy.y > 1.0 || hasAdjacentFriendlyTank);

    if (!silentPreview) {
      attacker.lungeTimer = isLongShot ? 0.16 : 0.24;
      attacker.lungeDirX = Math.sin(attacker.yaw) * (isLongShot ? -0.35 : 1);
      attacker.lungeDirZ = Math.cos(attacker.yaw) * (isLongShot ? -0.35 : 1);

      if (attacker.isRanged) {
        events.push({
          kind: 'snipe_shot',
          sourcePos: {
            x: attacker.x,
            y: attacker.y + 1.05,
            z: attacker.z,
          },
          position: {
            x: targetEnemy.x,
            y: targetEnemy.y + targetEnemy.height * 0.6,
            z: targetEnemy.z,
          },
          color: '#34d399',
        });
      }
    }

    // Initial velocity depends ONLY on aimYaw + aimRangeRatio so the shot ALWAYS tracks the dotted preview!
    // Timing grade (PERFECT/GREAT/GOOD/BAD) boosts Damage + reduces post-impact velocity decay & boosts bounce retention.
    const rScale = clamp(aimRangeRatio, AIM_RANGE.min, AIM_RANGE.max);
    const kbScale =
      targetEnemy.knockbackResist / Math.pow(targetEnemy.mass, 0.28);
    const flankKbMult = flanked ? 1.16 : frontalBraced ? 0.78 : 1.0;
    const hSpeed = spec.smashHorizontalSpeed * kbScale * flankKbMult * rScale;
    const upFactor = targetEnemy.isAnchor ? 0.45 : 1.0;
    const vyScale = clamp(0.55 + 0.45 * rScale, 0.65, 1.16);

    targetEnemy.flying = true;
    targetEnemy.vx = dirX * hSpeed;
    targetEnemy.vz = dirZ * hSpeed;
    targetEnemy.vy = spec.smashUpwardVy * upFactor * vyScale;
    targetEnemy.yaw = Math.atan2(-dirX, -dirZ);
    targetEnemy.slamBounceBoost = false;
    targetEnemy.wallHitCooldown = 0;
    targetEnemy.groundBounceCooldown = 0;
    targetEnemy.hasImpactedOnce = false;
    targetEnemy.postImpactDecayScale = timing.decayMult;
    targetEnemy.postImpactBounceBonus = timing.bounceBonus;
    if (!silentPreview) {
      targetEnemy.panelCooldowns = {};
      targetEnemy.facilityTriggerCounts = {};
      targetEnemy.unitHitCooldowns = {};
    }

    ctx.primaryTargetId = targetEnemy.id;
    ctx.combo = 1;
    const highGroundBonus = attacker.y > 1.0 && attacker.isRanged ? 1.12 : 1.0;
    const flankDmgMult = flanked ? 1.3 : 1.0;
    const dmg = Math.round(
      spec.smashDamage * timing.damageMult * highGroundBonus * flankDmgMult
    );

    const lbl = silentPreview
      ? 'SMASH'
      : flanked
      ? `${timing.grade}! FLANK +30%`
      : frontalBraced
      ? `${timing.grade}! BRACED`
      : isLongShot
      ? `${timing.grade}! SNIPE`
      : targetEnemy.isAnchor
      ? `${timing.grade}! HEAVY`
      : `${timing.grade}!`;

    this.applyDamage(targetEnemy, dmg, allFacilities, events, ctx, {
      kind: 'smash',
      sourcePos: { x: attacker.x, y: attacker.y + 0.9, z: attacker.z },
      label: lbl,
      color: flanked ? '#fde047' : timing.color,
      shakeIntensity: timing.grade === 'PERFECT' || flanked ? 0.54 : 0.36,
      hitStopSec: timing.grade === 'PERFECT' || flanked ? 0.075 : 0.055,
    });

    return events;
  }

  /**
   * Direct Smash / Snipe against HQ Core:
   * HQ Armor reduces casual direct pokes (0.75x) so knocking enemies into HQ (`CORE CRASH!!`) is king!
   */
  public initiateDirectHqSmash(
    attacker: UnitState,
    enemyHq: FacilityState,
    timing: TimingJudgement,
    ctx: TurnPhysicsContext
  ): PhysicsEvent[] {
    const events: PhysicsEvent[] = [];
    const spec = UNIT_SPECS[attacker.type];

    attacker.yaw = Math.atan2(enemyHq.x - attacker.x, enemyHq.z - attacker.z);
    attacker.lungeTimer = attacker.isRanged ? 0.18 : 0.28;
    attacker.lungeDirX = Math.sin(attacker.yaw) * (attacker.isRanged ? -0.35 : 1);
    attacker.lungeDirZ = Math.cos(attacker.yaw) * (attacker.isRanged ? -0.35 : 1);

    enemyHq.revealedBy[1] = true;
    enemyHq.revealedBy[2] = true;

    if (attacker.isRanged) {
      events.push({
        kind: 'snipe_shot',
        sourcePos: { x: attacker.x, y: attacker.y + 1.05, z: attacker.z },
        position: { x: enemyHq.x, y: 2.2, z: enemyHq.z },
        color: '#34d399',
      });
    }

    ctx.combo = 1;
    const hqMult = attacker.isRanged ? 0.68 : 0.85;
    const dmg = Math.round(spec.smashDamage * hqMult * timing.damageMult);
    enemyHq.durability = Math.max(0, enemyHq.durability - dmg);
    enemyHq.animTimer = 0.42;

    events.push({
      kind: 'hq_direct_smash',
      position: { x: enemyHq.x, y: 2.2, z: enemyHq.z },
      sourcePos: { x: attacker.x, y: attacker.y + 0.9, z: attacker.z },
      damage: dmg,
      combo: 1,
      label: `${timing.grade}! ARMOR CHIP`,
      color: timing.color,
      shakeIntensity: 0.36,
      hitStopSec: 0.07,
      targetFacilityId: enemyHq.id,
    });

    if (enemyHq.durability <= 0) {
      events.push({
        kind: 'hq_destroy',
        position: { x: enemyHq.x, y: 2.0, z: enemyHq.z },
        combo: ctx.combo,
        label: 'CORE BREAK!!',
        color: '#fde047',
        shakeIntensity: 0.85,
        hitStopSec: 0.11,
        targetFacilityId: enemyHq.id,
      });
    }

    return events;
  }

  public step(
    dt: number,
    units: UnitState[],
    facilities: FacilityState[],
    ctx: TurnPhysicsContext
  ): { events: PhysicsEvent[]; allSettled: boolean } {
    const events: PhysicsEvent[] = [];
    const clampedDt = Math.min(dt, 0.033);
    const subDt = clampedDt / PHYSICS.subSteps;

    for (const f of facilities) {
      if (f.animTimer > 0) {
        f.animTimer = Math.max(0, f.animTimer - clampedDt);
      }
    }
    for (const u of units) {
      if (u.lungeTimer > 0) {
        u.lungeTimer = Math.max(0, u.lungeTimer - clampedDt);
      }
    }

    const prevYs = new Map<string, number>();

    for (let stepIdx = 0; stepIdx < PHYSICS.subSteps; stepIdx++) {
      ctx.turnElapsed += subDt;
      const overtimeFactor =
        ctx.turnElapsed > 8.0 ? 1 + (ctx.turnElapsed - 8.0) * 2.0 : 1;

      for (const u of units) {
        if (!u.alive || !u.flying) continue;
        prevYs.set(u.id, u.y);

        if (u.wallHitCooldown > 0) {
          u.wallHitCooldown = Math.max(0, u.wallHitCooldown - subDt);
        }
        if (u.groundBounceCooldown > 0) {
          u.groundBounceCooldown = Math.max(0, u.groundBounceCooldown - subDt);
        }
        for (const key of Object.keys(u.panelCooldowns)) {
          u.panelCooldowns[key] -= subDt;
          if (u.panelCooldowns[key] <= 0) delete u.panelCooldowns[key];
        }
        for (const key of Object.keys(u.unitHitCooldowns)) {
          u.unitHitCooldowns[key] -= subDt;
          if (u.unitHitCooldowns[key] <= 0) delete u.unitHitCooldowns[key];
        }

        if (u.y > 0.001 || Math.abs(u.vy) > 0.001) {
          u.vy += PHYSICS.gravity * subDt;
          const decayScale = u.hasImpactedOnce ? u.postImpactDecayScale : 1.0;
          const airDamp = Math.exp(
            -PHYSICS.airDragPerSec * decayScale * overtimeFactor * subDt
          );
          u.vx *= airDamp;
          u.vz *= airDamp;
        }

        u.x += u.vx * subDt;
        u.y += u.vy * subDt;
        u.z += u.vz * subDt;

        if (u.y <= 0) {
          u.y = 0;
          u.hasImpactedOnce = true;
          if (u.vy < -PHYSICS.minBounceDownSpeed) {
            const impactSpeed = -u.vy;
            const spec = UNIT_SPECS[u.type];
            const rest = clamp(
              (u.slamBounceBoost ? 0.8 : spec.restitution) +
                u.postImpactBounceBonus,
              0.3,
              0.92
            );
            const hadSlam = u.slamBounceBoost;
            u.slamBounceBoost = false;
            u.vy = impactSpeed * rest;
            const horizGrip = clamp(
              0.72 + u.postImpactBounceBonus * 1.15,
              0.58,
              0.88
            );
            u.vx *= horizGrip;
            u.vz *= horizGrip;

            if (
              impactSpeed >= PHYSICS.comboBounceDownSpeed &&
              u.groundBounceCooldown <= 0
            ) {
              u.groundBounceCooldown = 0.14;
              ctx.combo += 1;
              const mult = getComboMultiplier(ctx.combo);
              const bounceBase = hadSlam ? 46 : 18;
              const dmg = Math.round(bounceBase * mult);
              this.applyDamage(u, dmg, facilities, events, ctx, {
                kind: 'ground_bounce',
                label: hadSlam ? 'SLAM BOUNCE' : 'BOUNCE',
                color: hadSlam ? '#60a5fa' : '#cbd5e1',
                shakeIntensity: hadSlam ? 0.36 : 0.15,
                hitStopSec: hadSlam ? 0.045 : 0,
              });
            }
          } else {
            u.vy = 0;
            u.slamBounceBoost = false;
            this.applyHorizontalFriction(u, overtimeFactor, subDt);
          }
        }
      }

      // 2. Outer 10x12 rectangular perimeter walls
      for (const u of units) {
        if (!u.alive || !u.flying) continue;
        const maxX = GRID.halfWidth - u.radius;
        const maxZ = GRID.halfDepth - u.radius;
        let hitWall = false;
        let hitNx = 0;
        let hitNz = 0;

        const wallRest = clamp(0.85 + u.postImpactBounceBonus * 0.75, 0.75, 0.96);

        if (u.x > maxX) {
          u.x = maxX;
          if (u.vx > 0) {
            u.vx = -u.vx * wallRest;
            hitWall = true;
            hitNx = -1;
          }
        } else if (u.x < -maxX) {
          u.x = -maxX;
          if (u.vx < 0) {
            u.vx = -u.vx * wallRest;
            hitWall = true;
            hitNx = 1;
          }
        }

        if (u.z > maxZ) {
          u.z = maxZ;
          if (u.vz > 0) {
            u.vz = -u.vz * wallRest;
            hitWall = true;
            hitNz = -1;
          }
        } else if (u.z < -maxZ) {
          u.z = -maxZ;
          if (u.vz < 0) {
            u.vz = -u.vz * wallRest;
            hitWall = true;
            hitNz = 1;
          }
        }

        if (hitWall) {
          u.hasImpactedOnce = true;
          const speedAfter = Math.hypot(u.vx, u.vz, u.vy);
          if (u.wallHitCooldown <= 0 && speedAfter > 2.2) {
            u.wallHitCooldown = 0.14;
            ctx.combo += 1;
            const dmg = Math.round(24 * getComboMultiplier(ctx.combo));
            this.applyDamage(u, dmg, facilities, events, ctx, {
              kind: 'wall',
              label: u.y > 0.8 ? 'AIR WALL' : 'WALL',
              color: '#94a3b8',
              shakeIntensity: 0.2,
              hitStopSec: 0.03,
              position: {
                x: u.x - hitNx * u.radius,
                y: u.y + u.height * 0.5,
                z: u.z - hitNz * u.radius,
              },
            });
          }
        }
      }

      // 3. Snug Cuboid Facility & Trap Collisions
      for (let fi = facilities.length - 1; fi >= 0; fi--) {
        const f = facilities[fi];
        if (f.durability <= 0) continue;

        for (const u of units) {
          if (!u.alive || !u.flying) continue;
          const py = prevYs.get(u.id) ?? u.y;
          this.resolveUnitCuboidFacility(
            u,
            py,
            f,
            facilities,
            units,
            overtimeFactor,
            subDt,
            events,
            ctx
          );
          if (f.durability <= 0) break;
        }
      }

      for (let fi = facilities.length - 1; fi >= 0; fi--) {
        if (facilities[fi].durability <= 0 && facilities[fi].type !== 'hq') {
          facilities.splice(fi, 1);
        }
      }

      // 4. Ally Follow-up / Link Zones (works for BOTH active Smash AND defensive Trap/Overwatch chains!)
      this.checkAllyLinks(units, events, ctx, facilities);

      // 5. Enemy-vs-Enemy Chain Collisions & Tank Anchor Stop
      this.resolveFlyingUnitCollisions(units, facilities, events, ctx);
    }

    let allSettled = true;
    if (ctx.turnElapsed >= PHYSICS.maxTurnDurationSec) {
      allSettled = true;
    } else {
      for (const u of units) {
        if (!u.alive || !u.flying) continue;
        if (Math.abs(u.vy) > 0.08 || Math.hypot(u.vx, u.vz) > 0.04) {
          allSettled = false;
          break;
        }
        if (u.y > 0.02 && !this.isSupportedByRoof(u, facilities)) {
          allSettled = false;
          break;
        }
      }
    }

    return { events, allSettled };
  }

  private applyHorizontalFriction(
    u: UnitState,
    overtimeFactor: number,
    subDt: number
  ): void {
    const hs = Math.hypot(u.vx, u.vz);
    if (hs <= 0) return;
    const decayScale = u.hasImpactedOnce ? u.postImpactDecayScale : 1.0;
    const expDamp = Math.exp(
      -PHYSICS.groundFrictionExp * decayScale * overtimeFactor * subDt
    );
    const nextHs =
      hs * expDamp -
      PHYSICS.groundFrictionLinear * decayScale * overtimeFactor * subDt;
    if (nextHs <= PHYSICS.stopSpeedThreshold) {
      u.vx = 0;
      u.vz = 0;
    } else {
      const scale = nextHs / hs;
      u.vx *= scale;
      u.vz *= scale;
    }
  }

  private isSupportedByRoof(u: UnitState, facilities: FacilityState[]): boolean {
    for (const f of facilities) {
      if (f.durability <= 0 || !f.blocksMovement) continue;
      if (Math.abs(u.y - f.height) > 0.08) continue;
      const hw = f.width * 0.5 + u.radius * 0.25;
      const hd = f.depth * 0.5 + u.radius * 0.25;
      if (
        u.x >= f.x - hw &&
        u.x <= f.x + hw &&
        u.z >= f.z - hd &&
        u.z <= f.z + hd
      ) {
        return true;
      }
    }
    return false;
  }

  private hasAdjacentSolidCuboidAt(
    worldX: number,
    worldZ: number,
    minHeight: number,
    ignoreId: string,
    facilities: FacilityState[]
  ): boolean {
    for (const other of facilities) {
      if (other.id === ignoreId || other.durability <= 0 || !other.blocksMovement) {
        continue;
      }
      if (other.height <= minHeight) continue;
      const hw = other.width * 0.5 + 0.05;
      const hd = other.depth * 0.5 + 0.05;
      if (
        worldX >= other.x - hw &&
        worldX <= other.x + hw &&
        worldZ >= other.z - hd &&
        worldZ <= other.z + hd
      ) {
        return true;
      }
    }
    return false;
  }

  private revealFacility(f: FacilityState): void {
    f.revealedBy[1] = true;
    f.revealedBy[2] = true;
  }

  private resolveUnitCuboidFacility(
    u: UnitState,
    prevY: number,
    f: FacilityState,
    allFacilities: FacilityState[],
    allUnits: UnitState[],
    overtimeFactor: number,
    subDt: number,
    events: PhysicsEvent[],
    ctx: TurnPhysicsContext
  ): void {
    const cdKey = `fac_${f.id}`;
    const trigCount = u.facilityTriggerCounts[cdKey] ?? 0;
    const hw = f.width * 0.5;
    const hd = f.depth * 0.5;

    // Flying enemy sliding across a Spring Trap (`バネ罠`) triggers a chain spring launch!
    if (f.type === 'springtrap') {
      if (
        u.y > f.height + 0.45 ||
        u.panelCooldowns[cdKey] ||
        trigCount >= 2 ||
        f.durability <= 0
      ) {
        return;
      }
      if (
        Math.abs(u.x - f.x) <= hw + u.radius * 0.2 &&
        Math.abs(u.z - f.z) <= hd + u.radius * 0.2
      ) {
        this.revealFacility(f);
        u.hasImpactedOnce = true;
        u.panelCooldowns[cdKey] = 0.5;
        u.facilityTriggerCounts[cdKey] = trigCount + 1;
        f.animTimer = 0.45;
        f.durability = Math.max(0, f.durability - 1);

        const fwdX = Math.sin(f.yaw);
        const fwdZ = Math.cos(f.yaw);
        const spd = u.isAnchor ? 6.5 : 14.2;
        u.vx = fwdX * spd;
        u.vz = fwdZ * spd;
        u.vy = u.isAnchor ? 3.8 : 8.8;

        ctx.combo += 1;
        const dmg = Math.round(55 * getComboMultiplier(ctx.combo));
        this.applyDamage(u, dmg, allFacilities, events, ctx, {
          kind: 'spring_trap',
          label: 'SPRING TRAP!',
          color: '#f43f5e',
          shakeIntensity: 0.3,
          hitStopSec: 0.045,
        });
      }
      return;
    }

    if (f.type === 'accel') {
      const hs = Math.hypot(u.vx, u.vz);
      if (
        u.y > f.height + 0.4 ||
        u.panelCooldowns[cdKey] ||
        trigCount >= 3 ||
        hs <= PHYSICS.stopSpeedThreshold
      ) {
        return;
      }
      if (
        Math.abs(u.x - f.x) <= hw + u.radius * 0.15 &&
        Math.abs(u.z - f.z) <= hd + u.radius * 0.15
      ) {
        this.revealFacility(f);
        u.hasImpactedOnce = true;
        u.panelCooldowns[cdKey] = 0.36;
        u.facilityTriggerCounts[cdKey] = trigCount + 1;
        f.animTimer = 0.35;
        const fwdX = Math.sin(f.yaw);
        const fwdZ = Math.cos(f.yaw);
        const align = (u.vx * fwdX + u.vz * fwdZ) / hs;

        if (align >= -0.18) {
          const boostBase = u.isAnchor ? 9.5 : 15.8;
          const targetSpeed = clamp(Math.max(hs * 1.32, boostBase), boostBase, 21.0);
          const blendX = (u.vx / hs) * 0.18 + fwdX * 0.82;
          const blendZ = (u.vz / hs) * 0.18 + fwdZ * 0.82;
          const bLen = Math.hypot(blendX, blendZ) || 1;
          u.vx = (blendX / bLen) * targetSpeed;
          u.vz = (blendZ / bLen) * targetSpeed;
          u.vy = Math.max(u.vy, u.isAnchor ? 3.2 : 5.4);

          ctx.combo += 1;
          const dmg = Math.round(18 * getComboMultiplier(ctx.combo));
          this.applyDamage(u, dmg, allFacilities, events, ctx, {
            kind: 'accel',
            label: 'BOOST',
            color: '#facc15',
            shakeIntensity: 0.16,
          });
        } else {
          u.vx *= 0.28;
          u.vz *= 0.28;
          events.push({
            kind: 'accel',
            position: { x: f.x, y: f.height + 0.3, z: f.z },
            label: 'BRAKE',
            color: '#94a3b8',
          });
        }
      }
      return;
    }

    if (f.type === 'jumppad') {
      if (
        u.y > f.height + 0.42 ||
        u.vy > 4.5 ||
        u.panelCooldowns[cdKey] ||
        trigCount >= 3
      ) {
        return;
      }
      if (
        Math.abs(u.x - f.x) <= hw + u.radius * 0.2 &&
        Math.abs(u.z - f.z) <= hd + u.radius * 0.2
      ) {
        this.revealFacility(f);
        u.hasImpactedOnce = true;
        u.panelCooldowns[cdKey] = 0.44;
        u.facilityTriggerCounts[cdKey] = trigCount + 1;
        f.animTimer = 0.4;
        u.y = Math.max(u.y, f.height);
        u.vy = u.isAnchor ? 9.5 : 14.8;
        const hs = Math.hypot(u.vx, u.vz);
        const minH = u.isAnchor ? 4.2 : 6.8;
        if (hs < minH) {
          const nx = hs > 0.15 ? u.vx / hs : Math.sin(f.yaw);
          const nz = hs > 0.15 ? u.vz / hs : Math.cos(f.yaw);
          u.vx = nx * minH;
          u.vz = nz * minH;
        }
        ctx.combo += 1;
        const dmg = Math.round(20 * getComboMultiplier(ctx.combo));
        this.applyDamage(u, dmg, allFacilities, events, ctx, {
          kind: 'jumppad',
          label: 'JUMP',
          color: '#38bdf8',
          shakeIntensity: 0.18,
        });
      }
      return;
    }

    // Solid Grid-Flush Cuboids: 'hq', 'bumper', 'spike', 'block', 'tower'
    if (u.y > f.height + 0.02) {
      return;
    }

    const overRoof =
      u.x >= f.x - hw - u.radius * 0.25 &&
      u.x <= f.x + hw + u.radius * 0.25 &&
      u.z >= f.z - hd - u.radius * 0.25 &&
      u.z <= f.z + hd + u.radius * 0.25;

    if (overRoof && prevY >= f.height - 0.12 && u.vy > 0) {
      return;
    }

    if (overRoof && prevY >= f.height - 0.12 && u.vy <= 0) {
      this.revealFacility(f);
      u.hasImpactedOnce = true;
      u.y = f.height;
      const impactDown = -u.vy;

      if (f.type === 'spike') {
        u.vy = Math.max(impactDown * 0.72, 8.8);
        this.triggerSpikeHit(u, f, allFacilities, allUnits, events, ctx, cdKey);
        return;
      }

      if (f.type === 'hq' && f.owner !== ctx.activePlayer && impactDown >= 2.5) {
        u.vy = Math.max(impactDown * 0.68, 7.5);
        this.triggerEnemyHqCrash(u, f, allFacilities, events, ctx, cdKey, {
          x: u.x,
          y: f.height + 0.3,
          z: u.z,
        });
        return;
      }

      if (impactDown >= PHYSICS.minBounceDownSpeed) {
        const rest = clamp(
          (u.slamBounceBoost ? 0.8 : UNIT_SPECS[u.type].restitution) +
            u.postImpactBounceBonus,
          0.32,
          0.92
        );
        u.slamBounceBoost = false;
        u.vy = impactDown * rest;
        const roofGrip = clamp(
          0.74 + u.postImpactBounceBonus * 1.15,
          0.6,
          0.89
        );
        u.vx *= roofGrip;
        u.vz *= roofGrip;

        if (
          impactDown >= PHYSICS.comboBounceDownSpeed &&
          u.groundBounceCooldown <= 0
        ) {
          u.groundBounceCooldown = 0.14;
          ctx.combo += 1;
          const dmg = Math.round(22 * getComboMultiplier(ctx.combo));
          this.applyDamage(u, dmg, allFacilities, events, ctx, {
            kind: 'roof_bounce',
            label: 'ROOF BOUNCE',
            color: '#93c5fd',
            shakeIntensity: 0.18,
            position: { x: u.x, y: f.height + 0.2, z: u.z },
          });
        }
      } else {
        u.vy = 0;
        this.applyHorizontalFriction(u, overtimeFactor, subDt);
      }
      return;
    }

    // Side Wall Collision
    const minX = f.x - hw;
    const maxX = f.x + hw;
    const minZ = f.z - hd;
    const maxZ = f.z + hd;

    const cx = clamp(u.x, minX, maxX);
    const cz = clamp(u.z, minZ, maxZ);
    const dx = u.x - cx;
    const dz = u.z - cz;
    const distSq = dx * dx + dz * dz;

    if (distSq >= u.radius * u.radius) return;

    this.revealFacility(f);
    u.hasImpactedOnce = true;

    const penLeft = Math.abs(u.x - minX);
    const penRight = Math.abs(maxX - u.x);
    const penTop = Math.abs(u.z - minZ);
    const penBottom = Math.abs(maxZ - u.z);

    const candidates = [
      { nx: -1, nz: 0, pen: penLeft, targetX: minX - u.radius - 0.008, targetZ: u.z },
      { nx: 1, nz: 0, pen: penRight, targetX: maxX + u.radius + 0.008, targetZ: u.z },
      { nx: 0, nz: -1, pen: penTop, targetX: u.x, targetZ: minZ - u.radius - 0.008 },
      { nx: 0, nz: 1, pen: penBottom, targetX: u.x, targetZ: maxZ + u.radius + 0.008 },
    ];
    candidates.sort((a, b) => a.pen - b.pen);

    let chosen = candidates[0];
    for (const c of candidates) {
      const probeX = cx + c.nx * 0.35;
      const probeZ = cz + c.nz * 0.35;
      if (!this.hasAdjacentSolidCuboidAt(probeX, probeZ, u.y + 0.08, f.id, allFacilities)) {
        chosen = c;
        break;
      }
    }

    const nx = chosen.nx;
    const nz = chosen.nz;
    const limX = GRID.halfWidth - u.radius;
    const limZ = GRID.halfDepth - u.radius;
    u.x = clamp(chosen.targetX, -limX, limX);
    u.z = clamp(chosen.targetZ, -limZ, limZ);

    const vn = u.vx * nx + u.vz * nz;

    if (f.type === 'hq') {
      if (vn < 0) {
        const hqRest = clamp(0.88 + u.postImpactBounceBonus * 0.75, 0.78, 0.98);
        const outSpd = Math.max(-vn * hqRest, 9.5 * u.knockbackResist);
        const tx = u.vx - vn * nx;
        const tz = u.vz - vn * nz;
        u.vx = tx * 0.9 + nx * outSpd;
        u.vz = tz * 0.9 + nz * outSpd;
        u.vy = Math.max(u.vy, 3.4);

        if (f.owner !== ctx.activePlayer) {
          this.triggerEnemyHqCrash(u, f, allFacilities, events, ctx, cdKey, {
            x: cx,
            y: Math.max(0.9, u.y + u.height * 0.5),
            z: cz,
          });
        }
      }
      return;
    }

    if (f.type === 'bumper') {
      f.animTimer = 0.28;
      const fwdX = Math.sin(f.yaw);
      const fwdZ = Math.cos(f.yaw);
      const faceDot = nx * fwdX + nz * fwdZ;

      if (faceDot > 0.65) {
        const tangX = u.vx - vn * nx;
        const tangZ = u.vz - vn * nz;
        const baseRebound = u.isAnchor ? 9.5 : 14.8;
        const outNormalSpd =
          trigCount < 3
            ? Math.max(Math.abs(vn) * 1.38, baseRebound)
            : Math.abs(vn) * 0.85;
        u.vx = tangX * 1.02 + nx * outNormalSpd;
        u.vz = tangZ * 1.02 + nz * outNormalSpd;
        if (u.y > 0.15) u.vy = Math.max(u.vy, 2.4);

        if (!u.panelCooldowns[cdKey] && trigCount < 3) {
          u.panelCooldowns[cdKey] = 0.14;
          u.facilityTriggerCounts[cdKey] = trigCount + 1;
          ctx.combo += 1;
          const dmg = Math.round(42 * getComboMultiplier(ctx.combo));
          this.applyDamage(u, dmg, allFacilities, events, ctx, {
            kind: 'bumper_front',
            label: 'HYPER REBOUND',
            color: '#00ffa3',
            shakeIntensity: 0.28,
            hitStopSec: 0.04,
            position: { x: cx, y: u.y + u.height * 0.5, z: cz },
          });
        }
      } else if (faceDot < -0.65) {
        u.vx = nx * 0.35 + (u.vx - vn * nx) * 0.08;
        u.vz = nz * 0.35 + (u.vz - vn * nz) * 0.08;
        u.vy = Math.min(u.vy, 0) * 0.22;

        if (!u.panelCooldowns[cdKey]) {
          u.panelCooldowns[cdKey] = 0.2;
          events.push({
            kind: 'bumper_back',
            position: { x: cx, y: u.y + 0.8, z: cz },
            label: 'ABSORB',
            color: '#71717a',
          });
        }
      } else if (vn < 0) {
        const sideBounce = 1 + clamp(0.85 + u.postImpactBounceBonus * 0.75, 0.76, 0.96);
        u.vx -= sideBounce * vn * nx;
        u.vz -= sideBounce * vn * nz;
        if (!u.panelCooldowns[cdKey] && Math.hypot(u.vx, u.vz) > 2.2) {
          u.panelCooldowns[cdKey] = 0.14;
          ctx.combo += 1;
          const dmg = Math.round(24 * getComboMultiplier(ctx.combo));
          this.applyDamage(u, dmg, allFacilities, events, ctx, {
            kind: 'block_bounce',
            label: 'WALL',
            color: '#94a3b8',
            shakeIntensity: 0.18,
          });
        }
      }
      return;
    }

    if (f.type === 'block' || f.type === 'tower') {
      if (vn < 0) {
        const blockBounce = 1 + clamp(0.88 + u.postImpactBounceBonus * 0.75, 0.78, 0.98);
        u.vx -= blockBounce * vn * nx;
        u.vz -= blockBounce * vn * nz;
        f.animTimer = 0.2;
        if (!u.panelCooldowns[cdKey] && Math.hypot(u.vx, u.vz) > 2.2) {
          u.panelCooldowns[cdKey] = 0.14;
          ctx.combo += 1;
          const dmg = Math.round(26 * getComboMultiplier(ctx.combo));
          this.applyDamage(u, dmg, allFacilities, events, ctx, {
            kind: 'block_bounce',
            label: u.y > 0.8 ? 'AIR REFLECT' : 'BUILDING HIT',
            color: '#cbd5e1',
            shakeIntensity: 0.22,
            hitStopSec: 0.035,
            position: { x: cx, y: u.y + u.height * 0.5, z: cz },
          });
        }
      }
      return;
    }

    if (f.type === 'spike') {
      if (vn < 0) {
        const outSpd = Math.max(-vn * 1.08, 12.0 * u.knockbackResist);
        const tx = u.vx - vn * nx;
        const tz = u.vz - vn * nz;
        u.vx = tx + nx * outSpd;
        u.vz = tz + nz * outSpd;
        u.vy = Math.max(u.vy, 3.8);
      }
      this.triggerSpikeHit(u, f, allFacilities, allUnits, events, ctx, cdKey);
    }
  }

  private triggerEnemyHqCrash(
    u: UnitState,
    hq: FacilityState,
    allFacilities: FacilityState[],
    events: PhysicsEvent[],
    ctx: TurnPhysicsContext,
    cdKey: string,
    impactPos: Vec3
  ): void {
    if (u.panelCooldowns[cdKey]) return;
    u.panelCooldowns[cdKey] = 0.24;
    hq.animTimer = 0.45;
    this.revealFacility(hq);

    ctx.combo += 1;
    const mult = getComboMultiplier(ctx.combo);
    const unitDmg = Math.round(45 * mult);
    const hqCrashDmg = Math.round(340 * mult);

    hq.durability = Math.max(0, hq.durability - hqCrashDmg);

    events.push({
      kind: 'hq_crash',
      position: { x: hq.x, y: 2.3, z: hq.z },
      damage: hqCrashDmg,
      combo: ctx.combo,
      label: 'CORE CRASH!!',
      color: '#fde047',
      shakeIntensity: 0.58,
      hitStopSec: 0.085,
      targetFacilityId: hq.id,
    });

    this.applyDamage(u, unitDmg, allFacilities, events, ctx, {
      kind: 'block_bounce',
      color: '#fb923c',
      position: impactPos,
    });

    if (hq.durability <= 0) {
      events.push({
        kind: 'hq_destroy',
        position: { x: hq.x, y: 2.1, z: hq.z },
        combo: ctx.combo,
        label: 'CORE BREAK!!',
        color: '#fde047',
        shakeIntensity: 0.88,
        hitStopSec: 0.12,
        targetFacilityId: hq.id,
      });
    }
  }

  private triggerSpikeHit(
    u: UnitState,
    f: FacilityState,
    allFacilities: FacilityState[],
    allUnits: UnitState[],
    events: PhysicsEvent[],
    ctx: TurnPhysicsContext,
    cdKey: string
  ): void {
    if (u.panelCooldowns[cdKey]) return;
    u.panelCooldowns[cdKey] = 0.18;
    f.animTimer = 0.35;
    f.durability -= 1;

    ctx.combo += 1;
    const dmg = Math.round(90 * getComboMultiplier(ctx.combo));
    this.applyDamage(u, dmg, allFacilities, events, ctx, {
      kind: 'spike_hit',
      label: 'SPIKE',
      color: '#ef4444',
      shakeIntensity: 0.28,
      hitStopSec: 0.045,
      spikeKo: true,
    });

    if (f.durability <= 0) {
      events.push({
        kind: 'spike_explode',
        position: { x: f.x, y: 1.2, z: f.z },
        label: 'EXPLODE',
        color: '#f97316',
        shakeIntensity: 0.52,
        hitStopSec: 0.065,
      });

      const blastRadius = GRID.cellSize * 1.75;
      for (const target of allUnits) {
        if (!target.alive || target.y > 4.2) continue;
        const bdx = target.x - f.x;
        const bdz = target.z - f.z;
        const bDist = Math.hypot(bdx, bdz);
        if (bDist <= blastRadius) {
          const bnx = bDist > 1e-3 ? bdx / bDist : 1;
          const bnz = bDist > 1e-3 ? bdz / bDist : 0;
          if (target.owner !== ctx.activePlayer) {
            target.flying = true;
            ctx.combo += 1;
            const blastDmg = Math.round(85 * getComboMultiplier(ctx.combo));
            const kb = 12.0 * target.knockbackResist;
            target.vx = bnx * kb;
            target.vz = bnz * kb;
            target.vy = Math.max(target.vy, 8.2 * (target.isAnchor ? 0.45 : 1));
            this.applyDamage(target, blastDmg, allFacilities, events, ctx, {
              kind: 'spike_explode',
              label: 'BLAST',
              color: '#fb923c',
              spikeKo: true,
            });
          } else {
            const allyBlast = Math.min(30, Math.max(0, target.hp - 1));
            if (allyBlast > 0) target.hp -= allyBlast;
          }
        }
      }
    }
  }

  public settleFlyingUnitsToGrid(
    units: UnitState[],
    facilities: FacilityState[],
    snapImmediate = true
  ): {
    unit: UnitState;
    fromX: number;
    fromY: number;
    fromZ: number;
    toX: number;
    toY: number;
    toZ: number;
  }[] {
    const occupiedCells = new Set<string>();
    const softFacilityCells = new Set<string>();

    for (const f of facilities) {
      if (f.durability <= 0 && f.type !== 'hq') continue;
      for (const c of getFacilityCells(f)) {
        const key = `${c.col},${c.row}`;
        if (!f.blocksMovement) {
          softFacilityCells.add(key);
        } else if (!f.climbable) {
          occupiedCells.add(key);
        }
      }
    }
    for (const u of units) {
      if (u.alive && !u.flying) {
        occupiedCells.add(`${u.col},${u.row}`);
      }
    }

    const glides: {
      unit: UnitState;
      fromX: number;
      fromY: number;
      fromZ: number;
      toX: number;
      toY: number;
      toZ: number;
    }[] = [];

    for (const u of units) {
      if (!u.alive) continue;
      if (!u.flying) {
        const pos = cellToWorld(u.col, u.row);
        const standY = getCellSupportElevation(u.col, u.row, facilities) ?? 0;
        u.x = pos.x;
        u.y = standY;
        u.z = pos.z;
        u.vx = 0;
        u.vy = 0;
        u.vz = 0;
        continue;
      }

      const pickNearest = (
        avoidSoft: boolean,
        allowClimbRoof: boolean
      ): { col: number; row: number; elev: number } | null => {
        let best: { col: number; row: number; elev: number } | null = null;
        let bestDistSq = Infinity;
        for (let r = 0; r < GRID.rows; r++) {
          for (let c = 0; c < GRID.cols; c++) {
            const key = `${c},${r}`;
            if (occupiedCells.has(key)) continue;
            if (avoidSoft && softFacilityCells.has(key)) continue;

            const elev = getCellSupportElevation(c, r, facilities);
            if (elev === null) continue;
            if (elev > 0.5 && (!allowClimbRoof || u.y < elev - 0.55)) continue;

            const center = cellToWorld(c, r);
            const dSq =
              (center.x - u.x) ** 2 +
              (center.z - u.z) ** 2 +
              (elev - u.y) ** 2 * 0.5;
            if (dSq < bestDistSq) {
              bestDistSq = dSq;
              best = { col: c, row: r, elev };
            }
          }
        }
        return best;
      };

      const chosen =
        pickNearest(true, true) ??
        pickNearest(false, true) ??
        pickNearest(false, false) ?? {
          col: u.col,
          row: u.row,
          elev: getCellSupportElevation(u.col, u.row, facilities) ?? 0,
        };

      const fromX = u.x;
      const fromY = u.y;
      const fromZ = u.z;

      u.col = chosen.col;
      u.row = chosen.row;
      occupiedCells.add(`${chosen.col},${chosen.row}`);
      if (chosen.elev > 0.5) {
        const roofFac = getFacilityAtCell(chosen.col, chosen.row, facilities);
        if (roofFac) this.revealFacility(roofFac);
      }

      const snapped = cellToWorld(chosen.col, chosen.row);
      u.vx = 0;
      u.vy = 0;
      u.vz = 0;
      u.flying = false;
      u.slamBounceBoost = false;

      if (snapImmediate) {
        u.x = snapped.x;
        u.y = chosen.elev;
        u.z = snapped.z;
      } else {
        glides.push({
          unit: u,
          fromX,
          fromY,
          fromZ,
          toX: snapped.x,
          toY: chosen.elev,
          toZ: snapped.z,
        });
      }
    }

    return glides;
  }

  private computeSmartLinkDir(
    ally: UnitState,
    enemy: UnitState,
    allUnits: UnitState[],
    facilities: FacilityState[],
    ctx: TurnPhysicsContext
  ): { nx: number; nz: number } {
    const rawDx = enemy.x - ally.x;
    const rawDz = enemy.z - ally.z;
    const rawDist = Math.hypot(rawDx, rawDz);
    const hs = Math.hypot(enemy.vx, enemy.vz);

    let baseX =
      hs > 1.0
        ? (enemy.vx / hs) * 0.55 + (rawDist > 0.05 ? (rawDx / rawDist) * 0.45 : 0)
        : rawDist > 0.05
        ? rawDx / rawDist
        : Math.sin(ally.yaw);
    let baseZ =
      hs > 1.0
        ? (enemy.vz / hs) * 0.55 + (rawDist > 0.05 ? (rawDz / rawDist) * 0.45 : 0)
        : rawDist > 0.05
        ? rawDz / rawDist
        : Math.cos(ally.yaw);
    const bLen = Math.hypot(baseX, baseZ) || 1;
    baseX /= bLen;
    baseZ /= bLen;

    let bestTargetDir: { x: number; z: number } | null = null;
    let bestScore = Infinity;

    const enemyHq = facilities.find(
      (f) => f.type === 'hq' && f.owner !== ctx.activePlayer && f.durability > 0
    );
    if (enemyHq) {
      const hx = enemyHq.x - enemy.x;
      const hz = enemyHq.z - enemy.z;
      const hd = Math.hypot(hx, hz);
      if (hd > 1.0 && hd < 14.5) {
        const dirX = hx / hd;
        const dirZ = hz / hd;
        const dot = baseX * dirX + baseZ * dirZ;
        if (dot >= 0.4) {
          bestScore = hd * (1.35 - dot);
          bestTargetDir = { x: dirX, z: dirZ };
        }
      }
    }

    for (const cand of allUnits) {
      if (!cand.alive || cand.id === ally.id || cand.id === enemy.id) continue;
      if (
        cand.owner === ctx.activePlayer &&
        (cand.followUpUsed || cand.id === ctx.attackerId)
      ) {
        continue;
      }
      const tx = cand.x - enemy.x;
      const tz = cand.z - enemy.z;
      const td = Math.hypot(tx, tz);
      if (td < 1.2 || td > 14.5) continue;
      const dirX = tx / td;
      const dirZ = tz / td;
      const dot = baseX * dirX + baseZ * dirZ;
      if (dot >= 0.45) {
        const score = td * (1.5 - dot);
        if (score < bestScore) {
          bestScore = score;
          bestTargetDir = { x: dirX, z: dirZ };
        }
      }
    }

    if (bestTargetDir) {
      const mx = baseX * 0.3 + bestTargetDir.x * 0.7;
      const mz = baseZ * 0.3 + bestTargetDir.z * 0.7;
      const mLen = Math.hypot(mx, mz) || 1;
      return { nx: mx / mLen, nz: mz / mLen };
    }

    return { nx: baseX, nz: baseZ };
  }

  private checkAllyLinks(
    units: UnitState[],
    events: PhysicsEvent[],
    ctx: TurnPhysicsContext,
    facilities: FacilityState[] = []
  ): void {
    if (ctx.turnElapsed < 0.07) return;

    for (const ally of units) {
      if (
        !ally.alive ||
        ally.owner !== ctx.activePlayer ||
        ally.id === ctx.attackerId ||
        ally.followUpUsed
      ) {
        continue;
      }

      for (const enemy of units) {
        if (!enemy.alive || !enemy.flying || enemy.owner === ctx.activePlayer) {
          continue;
        }

        const dx = enemy.x - ally.x;
        const dz = enemy.z - ally.z;
        const horizDist = Math.hypot(dx, dz);

        if (ally.type === 'power' || ally.type === 'tank') {
          const maxR =
            ally.type === 'power'
              ? FOLLOW_ZONES.power.radius
              : FOLLOW_ZONES.tank.radius;
          const maxH =
            ally.type === 'power'
              ? FOLLOW_ZONES.power.maxHeight
              : FOLLOW_ZONES.tank.maxHeight;

          if (
            horizDist <= maxR + enemy.radius * 0.35 &&
            Math.abs(enemy.y - ally.y) <= maxH
          ) {
            ally.followUpUsed = true;
            enemy.hasImpactedOnce = true;
            ctx.followUpsThisTurn += 1;
            ctx.combo += 1;

            const { nx, nz } = this.computeSmartLinkDir(
              ally,
              enemy,
              units,
              facilities,
              ctx
            );
            ally.yaw = Math.atan2(nx, nz);
            ally.lungeTimer = 0.2;
            ally.lungeDirX = nx;
            ally.lungeDirZ = nz;

            const baseSpd = ally.type === 'power' ? 14.8 : 12.2;
            const launchSpd = baseSpd * enemy.knockbackResist;
            enemy.vx = nx * launchSpd;
            enemy.vz = nz * launchSpd;
            enemy.vy = Math.max(
              enemy.vy,
              (ally.type === 'power' ? 6.2 : 5.4) * (enemy.isAnchor ? 0.5 : 1)
            );

            const dmg = Math.round(
              UNIT_SPECS[ally.type].followDamage * getComboMultiplier(ctx.combo)
            );
            this.applyDamage(enemy, dmg, facilities, events, ctx, {
              kind: ally.type === 'power' ? 'follow_power' : 'follow_tank',
              sourcePos: { x: ally.x, y: ally.y + 0.85, z: ally.z },
              label: ally.type === 'power' ? 'LINK SMASH' : 'SHIELD BASH',
              color: ally.type === 'power' ? '#ef4444' : '#f59e0b',
              shakeIntensity: 0.4,
              hitStopSec: 0.055,
            });
            break;
          }
        } else if (ally.type === 'sniper') {
          let inLaser = false;
          if (enemy.y <= ally.y + FOLLOW_ZONES.sniper.maxY) {
            const { lx, lz } = worldToLocalXZ(dx, dz, ally.yaw);
            if (
              lz >= ally.radius * 0.4 &&
              lz <= FOLLOW_ZONES.sniper.length &&
              Math.abs(lx) <= FOLLOW_ZONES.sniper.halfWidth + enemy.radius * 0.55
            ) {
              inLaser = true;
            }
          }
          const inCell =
            horizDist <= FOLLOW_ZONES.allyCellLinkRadius + enemy.radius * 0.3 &&
            Math.abs(enemy.y - ally.y) <= ally.height + 0.6;

          if (inLaser || inCell) {
            ally.followUpUsed = true;
            enemy.hasImpactedOnce = true;
            ctx.followUpsThisTurn += 1;
            ctx.combo += 1;

            const fwdX = Math.sin(ally.yaw);
            const fwdZ = Math.cos(ally.yaw);
            const boost = 10.5 * enemy.knockbackResist;
            enemy.vx = enemy.vx * 0.6 + fwdX * boost;
            enemy.vz = enemy.vz * 0.6 + fwdZ * boost;
            enemy.vy = Math.max(enemy.vy + 2.8, 4.8 * (enemy.isAnchor ? 0.5 : 1));

            const dmg = Math.round(
              UNIT_SPECS.sniper.followDamage * getComboMultiplier(ctx.combo)
            );
            this.applyDamage(enemy, dmg, facilities, events, ctx, {
              kind: 'follow_sniper',
              sourcePos: { x: ally.x, y: ally.y + 0.95, z: ally.z },
              label: 'SNIPE LINK',
              color: '#34d399',
              shakeIntensity: 0.34,
              hitStopSec: 0.055,
            });
            break;
          }
        } else if (ally.type === 'tricker') {
          if (
            horizDist <= FOLLOW_ZONES.tricker.radius + enemy.radius * 0.35 &&
            enemy.y >= ally.y + FOLLOW_ZONES.tricker.minEnemyBottomY &&
            enemy.y <= ally.y + FOLLOW_ZONES.tricker.maxEnemyBottomY
          ) {
            ally.followUpUsed = true;
            enemy.hasImpactedOnce = true;
            ctx.followUpsThisTurn += 1;
            ctx.combo += 1;

            const { nx, nz } = this.computeSmartLinkDir(
              ally,
              enemy,
              units,
              facilities,
              ctx
            );
            const hs = Math.hypot(enemy.vx, enemy.vz);
            const slamHoriz = Math.max(hs * 1.05, 8.2 * enemy.knockbackResist);
            enemy.vx = nx * slamHoriz;
            enemy.vz = nz * slamHoriz;
            enemy.vy = -19.0;
            enemy.slamBounceBoost = true;

            const dmg = Math.round(
              UNIT_SPECS.tricker.followDamage * getComboMultiplier(ctx.combo)
            );
            this.applyDamage(enemy, dmg, facilities, events, ctx, {
              kind: 'follow_tricker',
              sourcePos: {
                x: ally.x,
                y: ally.y + FOLLOW_ZONES.tricker.ringCenterY,
                z: ally.z,
              },
              label: 'AERIAL LINK',
              color: '#60a5fa',
              shakeIntensity: 0.5,
              hitStopSec: 0.065,
              aerialKo: true,
            });
            break;
          }

          if (
            horizDist <= FOLLOW_ZONES.allyCellLinkRadius + enemy.radius * 0.3 &&
            enemy.y < ally.y + FOLLOW_ZONES.tricker.minEnemyBottomY &&
            enemy.y >= ally.y - 0.5
          ) {
            ally.followUpUsed = true;
            enemy.hasImpactedOnce = true;
            ctx.followUpsThisTurn += 1;
            ctx.combo += 1;

            const { nx, nz } = this.computeSmartLinkDir(
              ally,
              enemy,
              units,
              facilities,
              ctx
            );
            ally.yaw = Math.atan2(nx, nz);
            ally.lungeTimer = 0.2;
            ally.lungeDirX = nx;
            ally.lungeDirZ = nz;

            const liftHoriz = 10.5 * enemy.knockbackResist;
            enemy.vx = nx * liftHoriz;
            enemy.vz = nz * liftHoriz;
            enemy.vy = enemy.isAnchor ? 6.8 : 13.0;

            const dmg = Math.round(85 * getComboMultiplier(ctx.combo));
            this.applyDamage(enemy, dmg, facilities, events, ctx, {
              kind: 'follow_tricker',
              sourcePos: { x: ally.x, y: ally.y + 0.7, z: ally.z },
              label: 'LIFT LINK',
              color: '#38bdf8',
              shakeIntensity: 0.34,
              hitStopSec: 0.05,
            });
            break;
          }
        }
      }
    }
  }

  private resolveFlyingUnitCollisions(
    units: UnitState[],
    facilities: FacilityState[],
    events: PhysicsEvent[],
    ctx: TurnPhysicsContext
  ): void {
    const maxW = GRID.halfWidth;
    const maxD = GRID.halfDepth;

    for (let i = 0; i < units.length; i++) {
      const a = units[i];
      if (!a.alive) continue;

      for (let j = i + 1; j < units.length; j++) {
        const b = units[j];
        if (!b.alive) continue;
        if (!a.flying && !b.flying) continue;

        if (a.y + a.height <= b.y || b.y + b.height <= a.y) continue;

        const dx = b.x - a.x;
        const dz = b.z - a.z;
        const extraHitPad =
          a.owner !== ctx.activePlayer && b.owner !== ctx.activePlayer ? 0.25 : 0;
        const minDist = a.radius + b.radius + extraHitPad;
        const distSq = dx * dx + dz * dz;
        if (distSq >= minDist * minDist) continue;

        const dist = Math.sqrt(distSq);
        const nx = dist > 1e-4 ? dx / dist : 1;
        const nz = dist > 1e-4 ? dz / dist : 0;
        const overlap = minDist - dist + 0.01;

        if (a.owner !== ctx.activePlayer && b.owner !== ctx.activePlayer) {
          if (a.flying && !b.flying) {
            this.resolveTeammateCrash(a, b, nx, nz, overlap, facilities, events, ctx);
          } else if (b.flying && !a.flying) {
            this.resolveTeammateCrash(b, a, -nx, -nz, overlap, facilities, events, ctx);
          } else {
            a.x = clamp(a.x - nx * overlap * 0.5, -(maxW - a.radius), maxW - a.radius);
            a.z = clamp(a.z - nz * overlap * 0.5, -(maxD - a.radius), maxD - a.radius);
            b.x = clamp(b.x + nx * overlap * 0.5, -(maxW - b.radius), maxW - b.radius);
            b.z = clamp(b.z + nz * overlap * 0.5, -(maxD - b.radius), maxD - b.radius);

            const rvx = b.vx - a.vx;
            const rvz = b.vz - a.vz;
            const vn = rvx * nx + rvz * nz;
            if (vn < 0) {
              const invA = 1 / a.mass;
              const invB = 1 / b.mass;
              const jImp = (-(1 + 0.88) * vn) / (invA + invB);
              a.vx -= jImp * nx * invA;
              a.vz -= jImp * nz * invA;
              b.vx += jImp * nx * invB;
              b.vz += jImp * nz * invB;

              if (vn < -2.0 && !a.unitHitCooldowns[b.id]) {
                a.unitHitCooldowns[b.id] = 0.22;
                b.unitHitCooldowns[a.id] = 0.22;
                ctx.combo += 1;
                const dmg = Math.round(28 * getComboMultiplier(ctx.combo));
                this.applyDamage(b, dmg, facilities, events, ctx, {
                  kind: 'enemy_chain',
                  label: 'CRASH',
                  color: '#e879f9',
                  shakeIntensity: 0.28,
                  hitStopSec: 0.04,
                });
              }
            }
          }
          continue;
        }

        const flyingEnemy = a.flying ? a : b;
        const outNx = a.flying ? -nx : nx;
        const outNz = a.flying ? -nz : nz;
        flyingEnemy.hasImpactedOnce = true;

        flyingEnemy.x = clamp(
          flyingEnemy.x + outNx * overlap,
          -(maxW - flyingEnemy.radius),
          maxW - flyingEnemy.radius
        );
        flyingEnemy.z = clamp(
          flyingEnemy.z + outNz * overlap,
          -(maxD - flyingEnemy.radius),
          maxD - flyingEnemy.radius
        );

        const vn = flyingEnemy.vx * outNx + flyingEnemy.vz * outNz;
        if (vn < 0) {
          const bounceK =
            1 + clamp(0.82 + flyingEnemy.postImpactBounceBonus * 0.75, 0.74, 0.94);
          flyingEnemy.vx -= bounceK * vn * outNx;
          flyingEnemy.vz -= bounceK * vn * outNz;
        }
      }
    }
  }

  private resolveTeammateCrash(
    mover: UnitState,
    stationaryTeammate: UnitState,
    nx: number,
    nz: number,
    overlap: number,
    facilities: FacilityState[],
    events: PhysicsEvent[],
    ctx: TurnPhysicsContext
  ): void {
    const maxW = GRID.halfWidth;
    const maxD = GRID.halfDepth;
    mover.hasImpactedOnce = true;

    if (stationaryTeammate.isAnchor) {
      const safeSep = mover.radius + stationaryTeammate.radius + 0.32;
      mover.x = clamp(
        stationaryTeammate.x - nx * safeSep,
        -(maxW - mover.radius),
        maxW - mover.radius
      );
      mover.z = clamp(
        stationaryTeammate.z - nz * safeSep,
        -(maxD - mover.radius),
        maxD - mover.radius
      );
      mover.vx = 0;
      mover.vz = 0;
      mover.vy = 0;
      mover.y = stationaryTeammate.y;

      if (!mover.unitHitCooldowns[stationaryTeammate.id]) {
        mover.unitHitCooldowns[stationaryTeammate.id] = 0.5;
        stationaryTeammate.lungeTimer = 0.18;
        stationaryTeammate.lungeDirX = -nx;
        stationaryTeammate.lungeDirZ = -nz;

        const braceDmg = Math.round(20 * getComboMultiplier(ctx.combo));
        this.applyDamage(stationaryTeammate, braceDmg, facilities, events, ctx, {
          kind: 'anchor_stop',
          label: 'ANCHOR STOP!',
          color: '#f59e0b',
          shakeIntensity: 0.28,
          hitStopSec: 0.055,
        });
      }
      return;
    }

    mover.x = clamp(
      mover.x - nx * overlap * 0.5,
      -(maxW - mover.radius),
      maxW - mover.radius
    );
    mover.z = clamp(
      mover.z - nz * overlap * 0.5,
      -(maxD - mover.radius),
      maxD - mover.radius
    );

    const moverSpeed = Math.hypot(mover.vx, mover.vz);
    stationaryTeammate.flying = true;
    stationaryTeammate.hasImpactedOnce = true;
    stationaryTeammate.postImpactDecayScale = mover.postImpactDecayScale;
    stationaryTeammate.postImpactBounceBonus = mover.postImpactBounceBonus;
    stationaryTeammate.wallHitCooldown = 0;
    stationaryTeammate.groundBounceCooldown = 0;
    const launchSpd =
      Math.max(moverSpeed * 0.75, 10.8) * stationaryTeammate.knockbackResist;
    stationaryTeammate.vx = nx * launchSpd;
    stationaryTeammate.vz = nz * launchSpd;
    stationaryTeammate.vy = Math.max(mover.vy * 0.45, 5.2);

    const dot = mover.vx * nx + mover.vz * nz;
    const tangX = mover.vx - dot * nx;
    const tangZ = mover.vz - dot * nz;
    mover.vx = tangX * 0.85 - nx * Math.max(moverSpeed * 0.28, 3.6);
    mover.vz = tangZ * 0.85 - nz * Math.max(moverSpeed * 0.28, 3.6);

    mover.unitHitCooldowns[stationaryTeammate.id] = 0.25;
    stationaryTeammate.unitHitCooldowns[mover.id] = 0.25;

    ctx.combo += 1;
    const mult = getComboMultiplier(ctx.combo);
    const dmgTarget = Math.round(32 * mult);
    const dmgMover = Math.round(24 * mult);

    this.applyDamage(stationaryTeammate, dmgTarget, facilities, events, ctx, {
      kind: 'enemy_chain',
      label: 'CHAIN SMASH',
      color: '#e879f9',
      shakeIntensity: 0.35,
      hitStopSec: 0.05,
    });
    if (mover.alive) {
      this.applyDamage(mover, dmgMover, facilities, events, ctx, {
        kind: 'enemy_chain',
        color: '#f0abfc',
      });
    }
  }

  private applyDamage(
    target: UnitState,
    damage: number,
    allFacilities: FacilityState[],
    events: PhysicsEvent[],
    ctx: TurnPhysicsContext,
    meta: {
      kind: PhysicsEvent['kind'];
      label?: string;
      color?: string;
      shakeIntensity?: number;
      hitStopSec?: number;
      sourcePos?: Vec3;
      position?: Vec3;
      aerialKo?: boolean;
      spikeKo?: boolean;
    }
  ): void {
    if (!target.alive) return;
    // Secondary / bystander units (not the primary attacked target) only take light bonus chip damage!
    const isSecondaryUnit =
      Boolean(ctx.primaryTargetId) && target.id !== ctx.primaryTargetId;
    const finalDamage = isSecondaryUnit
      ? Math.min(Math.max(15, Math.round(damage * 0.35)), 40)
      : damage;

    target.hp = Math.max(0, target.hp - finalDamage);
    const pos = meta.position ?? {
      x: target.x,
      y: target.y + target.height * 0.85,
      z: target.z,
    };

    events.push({
      kind: meta.kind,
      position: pos,
      sourcePos: meta.sourcePos,
      damage: finalDamage,
      combo: ctx.combo,
      label: meta.label,
      color: meta.color,
      shakeIntensity: meta.shakeIntensity,
      hitStopSec: meta.hitStopSec,
      targetUnitId: target.id,
    });

    if (target.hp <= 0) {
      target.alive = false;
      target.flying = false;
      const isAerial = Boolean(meta.aerialKo || target.y >= 0.8);
      events.push({
        kind: 'ko',
        position: { x: target.x, y: target.y + 1.0, z: target.z },
        combo: ctx.combo,
        label: isAerial ? 'AERIAL KO' : 'BAIL OUT',
        color: '#fde047',
        shakeIntensity: 0.58,
        hitStopSec: 0.08,
        targetUnitId: target.id,
        aerialKo: isAerial,
        spikeKo: Boolean(meta.spikeKo),
      });

      // Squad Bail-Out sends a -220 Core Link Shockwave to that team's HQ!
      const ownerHq = allFacilities.find(
        (f) => f.type === 'hq' && f.owner === target.owner && f.durability > 0
      );
      if (ownerHq) {
        const shockDmg = 220;
        ownerHq.durability = Math.max(0, ownerHq.durability - shockDmg);
        ownerHq.animTimer = 0.35;
        events.push({
          kind: 'hq_shock',
          position: { x: ownerHq.x, y: 2.3, z: ownerHq.z },
          damage: shockDmg,
          label: 'CORE SHOCK',
          color: '#fde047',
          targetFacilityId: ownerHq.id,
        });
        if (ownerHq.durability <= 0) {
          events.push({
            kind: 'hq_destroy',
            position: { x: ownerHq.x, y: 2.1, z: ownerHq.z },
            label: 'CORE BREAK!!',
            color: '#fde047',
            shakeIntensity: 0.85,
            hitStopSec: 0.11,
            targetFacilityId: ownerHq.id,
          });
        }
      }
    }
  }

  public predictSmashTrajectory(
    attacker: UnitState,
    destCol: number,
    destRow: number,
    destElev: number,
    targetEnemy: UnitState,
    aimYaw: number,
    allUnits: UnitState[],
    facilities: FacilityState[],
    aimRangeRatio: number = AIM_RANGE.default
  ): TrajectoryResult {
    const points: Vec3[] = [];
    const reflectPoints: Vec3[] = [];
    let hitPoint: Vec3 | null = null;
    let hitNormal: Vec3 | null = null;
    let hitsEnemyHq = false;

    const viewer = attacker.owner;
    // Compute vision from the attacker's post-move destination so newly spotted enemies are included!
    const movedForVision = allUnits.map((u) =>
      u.id === attacker.id
        ? { ...u, col: destCol, row: destRow, y: destElev }
        : u
    );
    const vSet = computeVisionCells(viewer, movedForVision);

    const simUnits: UnitState[] = allUnits
      .filter((u) => u.owner === viewer || isEnemyUnitVisible(u, viewer, vSet))
      .map((u) => {
        const cleanUnit: UnitState = {
          ...u,
          flying: false,
          vx: 0,
          vy: 0,
          vz: 0,
          slamBounceBoost: false,
          wallHitCooldown: 0,
          groundBounceCooldown: 0,
          hasImpactedOnce: false,
          postImpactDecayScale: 1.0,
          postImpactBounceBonus: 0,
          panelCooldowns: {},
          facilityTriggerCounts: {},
          unitHitCooldowns: {},
        };
        if (u.id === attacker.id) {
          const p = cellToWorld(destCol, destRow);
          cleanUnit.col = destCol;
          cleanUnit.row = destRow;
          cleanUnit.x = p.x;
          cleanUnit.y = destElev;
          cleanUnit.z = p.z;
        }
        return cleanUnit;
      });

    const simFacs: FacilityState[] = facilities.map((f) => {
      const isKnown = f.owner === viewer || f.revealedBy[viewer];
      return {
        ...f,
        type: isKnown ? f.type : 'block',
        height: isKnown ? f.height : 2.5,
        blocksMovement: isKnown ? f.blocksMovement : true,
        durability: f.type === 'hq' || !isKnown ? 999999 : f.durability,
        revealedBy: { 1: f.revealedBy[1], 2: f.revealedBy[2] },
      };
    });

    const simAttacker = simUnits.find((u) => u.id === attacker.id);
    const simEnemy = simUnits.find((u) => u.id === targetEnemy.id);
    if (!simAttacker || !simEnemy) {
      return {
        points,
        hitPoint,
        hitNormal,
        reflectPoints,
        hitsEnemyHq: false,
        landingCell: null,
        triggerKind: 'none',
        triggerLabel: null,
      };
    }
    simEnemy.hp = 999999;

    const ctx: TurnPhysicsContext = {
      activePlayer: attacker.owner,
      attackerId: attacker.id,
      combo: 0,
      turnElapsed: 0,
      followUpsThisTurn: 0,
    };

    const previewTiming: TimingJudgement = {
      grade: 'GOOD',
      decayMult: 1.0,
      bounceBonus: 0.0,
      damageMult: 1.0,
      color: '#38bdf8',
    };
    this.initiateSmash(
      simAttacker,
      simEnemy,
      aimYaw,
      aimRangeRatio,
      previewTiming,
      ctx,
      simUnits,
      simFacs,
      true
    );

    const centerOffset = simEnemy.height * 0.5;
    points.push({
      x: simEnemy.x,
      y: simEnemy.y + centerOffset,
      z: simEnemy.z,
    });

    // Exact same fixed timestep as live stepPhysicsPhase -> guaranteed 1:1 trajectory match!
    const dtStep = PHYSICS.fixedDt;
    const maxSteps = 135;
    const reflectStepCount = 24;
    const allPreviewEvents: PhysicsEvent[] = [];

    for (let i = 0; i < maxSteps; i++) {
      const prevVx = simEnemy.vx;
      const prevVz = simEnemy.vz;
      const prevVy = simEnemy.vy;
      const prevY = simEnemy.y;
      const prevImpacted = simEnemy.hasImpactedOnce;

      const { events } = this.step(dtStep, simUnits, simFacs, ctx);
      for (const ev of events) {
        allPreviewEvents.push(ev);
      }

      const curPt = {
        x: simEnemy.x,
        y: simEnemy.y + centerOffset,
        z: simEnemy.z,
      };
      points.push(curPt);

      if (events.some((e) => e.kind === 'hq_crash')) {
        hitsEnemyHq = true;
      }

      const impactEv = events.find(
        (e) =>
          e.kind === 'hq_crash' ||
          e.kind === 'anchor_stop' ||
          e.kind === 'spring_trap' ||
          e.kind === 'jumppad' ||
          e.kind === 'accel' ||
          e.kind === 'wall' ||
          e.kind === 'roof_bounce' ||
          e.kind === 'bumper_front' ||
          e.kind === 'bumper_back' ||
          e.kind === 'block_bounce' ||
          e.kind === 'spike_hit' ||
          e.kind === 'follow_power' ||
          e.kind === 'follow_tank' ||
          e.kind === 'follow_sniper' ||
          e.kind === 'follow_tricker' ||
          e.kind === 'enemy_chain'
      );

      const firstSilentImpact = !prevImpacted && simEnemy.hasImpactedOnce;
      const groundLanded =
        i > 4 &&
        ((prevY > 0.02 && simEnemy.y <= 0.01) ||
          (prevVy < -1.0 && simEnemy.vy >= 0 && simEnemy.y < 0.45));

      if (impactEv || firstSilentImpact || groundLanded) {
        const landedOnFlat =
          !impactEv &&
          (groundLanded || (prevVy <= 0 && simEnemy.vy >= 0 && Math.abs(simEnemy.y - prevY) < 0.35));
        hitPoint = impactEv?.position
          ? { ...impactEv.position }
          : landedOnFlat
          ? { x: simEnemy.x, y: Math.max(0.08, simEnemy.y), z: simEnemy.z }
          : { ...curPt };
        hitNormal =
          landedOnFlat ||
          impactEv?.kind === 'roof_bounce' ||
          impactEv?.kind === 'jumppad' ||
          impactEv?.kind === 'accel' ||
          impactEv?.kind === 'spring_trap'
            ? { x: 0, y: 1, z: 0 }
            : { x: -(prevVx || 0), y: 0, z: -(prevVz || 1) };

        reflectPoints.push({ ...curPt });
        for (let r = 0; r < reflectStepCount; r++) {
          const res = this.step(dtStep, simUnits, simFacs, ctx);
          for (const ev of res.events) {
            allPreviewEvents.push(ev);
          }
          if (res.events.some((e) => e.kind === 'hq_crash')) hitsEnemyHq = true;
          reflectPoints.push({
            x: simEnemy.x,
            y: simEnemy.y + centerOffset,
            z: simEnemy.z,
          });
        }
        break;
      }

      if (
        Math.hypot(simEnemy.vx, simEnemy.vz) < 0.25 &&
        Math.abs(simEnemy.vy) < 0.08
      ) {
        hitPoint = { x: simEnemy.x, y: Math.max(0.08, simEnemy.y), z: simEnemy.z };
        hitNormal = { x: 0, y: 1, z: 0 };
        break;
      }
    }

    const comboEv = allPreviewEvents.find(
      (e) =>
        e.kind === 'follow_tricker' ||
        e.kind === 'follow_sniper' ||
        e.kind === 'follow_power' ||
        e.kind === 'follow_tank' ||
        e.kind === 'enemy_chain'
    );
    const facEv = allPreviewEvents.find(
      (e) =>
        e.kind === 'bumper_front' ||
        e.kind === 'spike_hit' ||
        e.kind === 'spike_explode' ||
        e.kind === 'jumppad' ||
        e.kind === 'spring_trap' ||
        (e.kind === 'accel' && e.label === 'BOOST')
    );

    let triggerKind: TrajectoryTriggerKind = 'none';
    let triggerLabel: string | null = null;
    if (hitsEnemyHq) {
      triggerKind = 'hq_crash';
      triggerLabel = '本丸クラッシュ軌道!!';
    } else if (comboEv) {
      triggerKind = 'combo';
      if (facEv) {
        triggerLabel = '施設→連携コンボ軌道!!';
      } else if (comboEv.kind === 'follow_tricker') {
        triggerLabel = '対空連携コンボ軌道!';
      } else if (comboEv.kind === 'follow_sniper') {
        triggerLabel = 'スナイプ連携コンボ軌道!';
      } else if (comboEv.kind === 'enemy_chain') {
        triggerLabel = '敵チェイン激突軌道!';
      } else {
        triggerLabel = '味方追撃コンボ軌道!';
      }
    } else if (facEv) {
      triggerKind = 'facility';
      if (facEv.kind === 'bumper_front') {
        triggerLabel = 'バンパー超反射軌道!';
      } else if (facEv.kind === 'spike_hit' || facEv.kind === 'spike_explode') {
        triggerLabel = 'トゲ罠ヒット軌道!';
      } else if (facEv.kind === 'jumppad') {
        triggerLabel = 'ジャンプ台打上軌道!';
      } else if (facEv.kind === 'spring_trap') {
        triggerLabel = 'バネ罠コンボ軌道!';
      } else {
        triggerLabel = '加速ブースト軌道!';
      }
    }

    const landingCell = worldToCell(simEnemy.x, simEnemy.z);
    return {
      points,
      hitPoint,
      hitNormal,
      reflectPoints,
      hitsEnemyHq,
      landingCell,
      triggerKind,
      triggerLabel,
    };
  }
}
