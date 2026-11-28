import './style.css';
import {
  ACHIEVEMENTS,
  evaluateAchievements,
  loadSaveData,
} from './achievements';
import {
  cellToWorld,
  EDITABLE_FACILITY_LIST,
  evaluateTimingGauge,
  FACILITY_SPECS,
  GRID,
  loadSavedHalfMaps,
  MAP_BUDGET_MAX,
  saveHalfMaps,
  spanToWorldCenter,
  TEAM_COLORS,
  UNIT_SPECS,
  UNIT_TYPE_LIST,
} from './constants';
import { getFacilitySvg, getUnitSvg, ICONS } from './icons';
import {
  computeHalfMapCost,
  computeReachableCells,
  getAdjacentEnemies,
  getComboMultiplier,
  getFacilityCells,
  isCellAdjacentToFacility,
  PhysicsWorld,
  TurnPhysicsContext,
  validateHalfMap,
} from './physics';
import { Scene3D } from './scene3d';
import {
  AchievementDef,
  EditableFacilityType,
  FacilityState,
  FacilityType,
  GamePhase,
  GridCoord,
  HalfMapPreset,
  MatchStats,
  PhysicsEvent,
  PlayerId,
  SmashTarget,
  UnitState,
  UnitType,
  VictoryReason,
} from './types';

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

type MapEditTool = FacilityType | 'erase';

class SmashBordersGame {
  private scene3d: Scene3D;
  private physics = new PhysicsWorld();

  private canvasWrap: HTMLElement;
  private popupLayer: HTMLElement;
  private uiRoot: HTMLElement;
  private hpTagEls = new Map<string, { root: HTMLElement; fill: HTMLElement }>();
  private hqTagEls = new Map<
    string,
    { root: HTMLElement; fill: HTMLElement; lbl: HTMLElement }
  >();

  private phase: GamePhase = 'setup';
  private activePlayer: PlayerId = 1;
  private winner: PlayerId | null = null;
  private victoryReason: VictoryReason = 'annihilation';

  // Saved Pre-Built Half-Maps & Match Setup
  private savedMaps: HalfMapPreset[] = loadSavedHalfMaps();
  private selectedMapIdx: Record<PlayerId, number> = { 1: 0, 2: 0 };
  private teamDrafts: Record<PlayerId, UnitType[]> = {
    1: ['tank', 'sniper', 'tricker'],
    2: ['tank', 'power', 'tricker'],
  };
  private focusedRosterType: UnitType = 'tank';

  // 3D Map Editor State (8x4 Half-Board)
  private editingMapSlotIdx = 0;
  private editingPreset: HalfMapPreset = structuredClone(this.savedMaps[0]);
  private editorTool: MapEditTool = 'block';
  private editorYaw = Math.PI;
  private editorHoverCol = 2;
  private editorHoverRow = 5;

  // Entities
  private units: UnitState[] = [];
  private facilities: FacilityState[] = [];
  private nextEntitySeq = 1;

  // State A: Tactics (Move & Select Target — NO mid-match facility building!)
  private selectedUnitId: string | null = null;
  private reachableCells: GridCoord[] = [];
  private destCol = 0;
  private destRow = 0;
  private destYaw = 0;
  private adjacentEnemies: UnitState[] = [];

  // State B: Smash Screen (TPS View + Swipe Angle + Oscillating Timing Gauge)
  private smashTarget: SmashTarget | null = null;
  private aimOffsetRatio = 0;
  private swipeStartRatio = 0;
  private timingPhase = 0;
  private timingVal01 = 0.5;
  private smashFiredLock = false;
  private aimHitsEnemyHq = false;

  // State C: Physics & Chain
  private turnCtx: TurnPhysicsContext | null = null;
  private displayCombo = 0;
  private hitStopRemaining = 0;
  private postKoDelay = -1;
  private settleGlides: {
    unit: UnitState;
    fromX: number;
    fromY: number;
    fromZ: number;
    toX: number;
    toZ: number;
  }[] = [];
  private settleTimer = -1;

  private matchStats: MatchStats = this.freshMatchStats();
  private showAchievementsModal = false;
  private toasts: AchievementDef[] = [];

  // Pointer / Touch State
  private activePointers = new Map<number, { x: number; y: number }>();
  private lastPinchDist = 0;
  private pointerStartX = 0;
  private pointerMovedDist = 0;

  constructor() {
    this.canvasWrap = document.getElementById('canvas-wrap')!;
    this.popupLayer = document.getElementById('popup-layer')!;
    this.uiRoot = document.getElementById('ui-root')!;

    this.scene3d = new Scene3D(this.canvasWrap);

    this.bindCanvasPointers();
    this.startNewMatch();

    let lastTime = performance.now();
    const loop = (now: number) => {
      const dt = Math.min((now - lastTime) / 1000, 0.05);
      lastTime = now;
      this.tick(dt);
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  }

  private freshMatchStats(): MatchStats {
    return {
      maxCombo: 0,
      totalFollowUpsInBestTurn: 0,
      currentTurnFollowUps: 0,
      aerialKos: 0,
      spikeKos: 0,
      hqCrashHits: 0,
      turnsPlayed: 0,
    };
  }

  private startNewMatch(): void {
    this.savedMaps = loadSavedHalfMaps();
    this.phase = 'setup';
    this.activePlayer = 1;
    this.winner = null;
    this.units = [];
    this.facilities = [];
    this.selectedUnitId = null;
    this.smashTarget = null;
    this.reachableCells = [];
    this.adjacentEnemies = [];
    this.displayCombo = 0;
    this.hitStopRemaining = 0;
    this.postKoDelay = -1;
    this.settleGlides = [];
    this.settleTimer = -1;
    this.turnCtx = null;
    this.matchStats = this.freshMatchStats();

    this.clearOverlayTags();
    this.assembleDualMaps();
    this.scene3d.setBuildGhost(null, 0, 0, 0, true);
    this.scene3d.updateSmashAimVisuals(null);
    this.syncGridOverlays();
    this.scene3d.cameraLocked = false;
    this.scene3d.setOverviewMode(1, true);
    this.renderUI();
  }

  /**
   * Instantiates P1's pre-built 8x4 map on rows 4..7 and P2's pre-built 8x4 map (rotated 180 deg) on rows 0..3!
   */
  private assembleDualMaps(): void {
    this.facilities = [];
    this.spawnHalfMapForPlayer(1, this.savedMaps[this.selectedMapIdx[1]]);
    this.spawnHalfMapForPlayer(2, this.savedMaps[this.selectedMapIdx[2]]);
  }

  private spawnHalfMapForPlayer(player: PlayerId, preset: HalfMapPreset): void {
    const pushFac = (
      type: FacilityType,
      localCol: number,
      localRow: number,
      localYaw: number
    ) => {
      const spec = FACILITY_SPECS[type];
      const col =
        player === 1
          ? localCol
          : GRID.cols - spec.spanCols - localCol;
      const row =
        player === 1
          ? 4 + localRow
          : 4 - spec.spanRows - localRow;
      const yaw = player === 1 ? localYaw : localYaw + Math.PI;
      const center = spanToWorldCenter(col, row, spec.spanCols, spec.spanRows);

      this.facilities.push({
        id: `fac_p${player}_${this.nextEntitySeq++}`,
        owner: player,
        type,
        col,
        row,
        spanCols: spec.spanCols,
        spanRows: spec.spanRows,
        x: center.x,
        z: center.z,
        width: spec.spanCols * GRID.cellSize,
        depth: spec.spanRows * GRID.cellSize,
        yaw,
        height: spec.height,
        blocksMovement: spec.blocksMovement,
        durability: spec.maxDurability,
        maxDurability: spec.maxDurability,
        animTimer: 0,
      });
    };

    pushFac('hq', preset.hqLocalCol, preset.hqLocalRow, player === 1 ? Math.PI : 0);
    for (const it of preset.items) {
      pushFac(it.type, it.localCol, it.localRow, it.localYaw);
    }
  }

  /**
   * Opens the interactive 3D 8x4 Half-Map Editor for the currently selected map slot!
   */
  private openMapEditor(): void {
    this.editingMapSlotIdx = this.selectedMapIdx[this.activePlayer];
    this.editingPreset = structuredClone(this.savedMaps[this.editingMapSlotIdx]);
    this.phase = 'map_edit';
    this.editorTool = 'block';
    this.editorYaw = Math.PI;
    this.editorHoverCol = 2;
    this.editorHoverRow = 5;

    this.rebuildMapEditorPreview();
    this.scene3d.setMapEditMode();
    this.syncGridOverlays();
    this.renderUI();
  }

  private rebuildMapEditorPreview(): void {
    this.facilities = [];
    this.spawnHalfMapForPlayer(1, this.editingPreset);
    this.syncEditorGhost();
  }

  private syncEditorGhost(): void {
    if (this.phase !== 'map_edit' || this.editorTool === 'erase') {
      this.scene3d.setBuildGhost(null, 0, 0, 0, true);
      return;
    }
    const spec = FACILITY_SPECS[this.editorTool];
    const minRow = this.editorTool === 'hq' ? 5 : 4;
    const maxRow = 8 - spec.spanRows;
    const col = clamp(this.editorHoverCol, 0, GRID.cols - spec.spanCols);
    const row = clamp(this.editorHoverRow, minRow, maxRow);
    this.scene3d.setBuildGhost(this.editorTool, col, row, this.editorYaw, true);
  }

  private applyEditorTapAt(col: number, row: number): void {
    if (row < 4 || row >= 8) return;
    const localRow = row - 4;
    this.editorHoverCol = col;
    this.editorHoverRow = row;

    // Check if an existing item occupies (col, localRow)
    const existingIdx = this.editingPreset.items.findIndex((it) => {
      const sp = FACILITY_SPECS[it.type];
      return (
        col >= it.localCol &&
        col < it.localCol + sp.spanCols &&
        localRow >= it.localRow &&
        localRow < it.localRow + sp.spanRows
      );
    });

    if (this.editorTool === 'erase') {
      if (existingIdx >= 0) {
        this.editingPreset.items.splice(existingIdx, 1);
        this.rebuildMapEditorPreview();
        this.renderUI();
      }
      return;
    }

    if (this.editorTool === 'hq') {
      const nc = clamp(col, 0, GRID.cols - 2);
      const nlRow = clamp(localRow, 1, 2);
      // Remove any items overlapping the new 2x2 HQ footprint
      this.editingPreset.hqLocalCol = nc;
      this.editingPreset.hqLocalRow = nlRow;
      this.editingPreset.items = this.editingPreset.items.filter((it) => {
        const sp = FACILITY_SPECS[it.type];
        const cells = getFacilityCells({
          col: it.localCol,
          row: it.localRow,
          spanCols: sp.spanCols,
          spanRows: sp.spanRows,
        });
        return !cells.some(
          (c) =>
            c.col >= nc &&
            c.col < nc + 2 &&
            c.row >= nlRow &&
            c.row < nlRow + 2
        );
      });
      this.rebuildMapEditorPreview();
      this.renderUI();
      return;
    }

    // Clicking an existing item of the same type rotates it; clicking another item removes it to make room
    if (existingIdx >= 0) {
      const existing = this.editingPreset.items[existingIdx];
      if (existing.type === this.editorTool) {
        existing.localYaw -= Math.PI / 2;
      } else {
        this.editingPreset.items.splice(existingIdx, 1);
      }
      this.rebuildMapEditorPreview();
      this.renderUI();
      return;
    }

    const spec = FACILITY_SPECS[this.editorTool];
    const placeCol = clamp(col, 0, GRID.cols - spec.spanCols);
    const placeLocalRow = clamp(localRow, 0, 4 - spec.spanRows);

    // Check cost limit before adding
    const curCost = computeHalfMapCost(this.editingPreset);
    if (curCost + spec.cost > MAP_BUDGET_MAX) {
      this.syncEditorGhost();
      this.renderUI();
      return;
    }

    // Check overlap with HQ or other items
    const newCells = getFacilityCells({
      col: placeCol,
      row: placeLocalRow,
      spanCols: spec.spanCols,
      spanRows: spec.spanRows,
    });
    const hqCells = getFacilityCells({
      col: this.editingPreset.hqLocalCol,
      row: this.editingPreset.hqLocalRow,
      spanCols: 2,
      spanRows: 2,
    });
    const overlapsHq = newCells.some((nc) =>
      hqCells.some((hc) => hc.col === nc.col && hc.row === nc.row)
    );
    if (overlapsHq) return;

    const overlapsItem = this.editingPreset.items.some((it) => {
      const sp = FACILITY_SPECS[it.type];
      const icells = getFacilityCells({
        col: it.localCol,
        row: it.localRow,
        spanCols: sp.spanCols,
        spanRows: sp.spanRows,
      });
      return newCells.some((nc) =>
        icells.some((ic) => ic.col === nc.col && ic.row === nc.row)
      );
    });
    if (overlapsItem) return;

    this.editingPreset.items.push({
      type: this.editorTool as EditableFacilityType,
      localCol: placeCol,
      localRow: placeLocalRow,
      localYaw: this.editorYaw,
    });

    this.rebuildMapEditorPreview();
    this.renderUI();
  }

  private saveAndExitMapEditor(): void {
    const check = validateHalfMap(this.editingPreset);
    if (!check.valid) return;

    this.savedMaps[this.editingMapSlotIdx] = structuredClone(this.editingPreset);
    saveHalfMaps(this.savedMaps);

    this.phase = 'setup';
    this.scene3d.setBuildGhost(null, 0, 0, 0, true);
    this.assembleDualMaps();
    this.scene3d.setOverviewMode(this.activePlayer);
    this.syncGridOverlays();
    this.renderUI();
  }

  private cancelMapEditor(): void {
    this.phase = 'setup';
    this.scene3d.setBuildGhost(null, 0, 0, 0, true);
    this.assembleDualMaps();
    this.scene3d.setOverviewMode(this.activePlayer);
    this.syncGridOverlays();
    this.renderUI();
  }

  private findEmptySpawnCells(player: PlayerId, count: number): GridCoord[] {
    const rows = player === 1 ? [6, 5, 7] : [1, 2, 0];
    const prefCols = [1, 4, 6, 2, 5, 0, 7, 3];
    const blocked = new Set<string>();

    for (const f of this.facilities) {
      if (f.durability <= 0) continue;
      for (const fc of getFacilityCells(f)) {
        blocked.add(`${fc.col},${fc.row}`);
      }
    }
    for (const u of this.units) {
      if (u.alive) blocked.add(`${u.col},${u.row}`);
    }

    const out: GridCoord[] = [];
    for (const r of rows) {
      for (const c of prefCols) {
        const key = `${c},${r}`;
        if (!blocked.has(key)) {
          out.push({ col: c, row: r });
          blocked.add(key);
          if (out.length >= count) return out;
        }
      }
    }
    return out;
  }

  private spawnPlayerSquad(player: PlayerId, types: UnitType[]): void {
    const defaultYaw = player === 1 ? Math.PI : 0;
    const spots = this.findEmptySpawnCells(player, 3);

    for (let i = 0; i < 3; i++) {
      const t = types[i];
      const spec = UNIT_SPECS[t];
      const spot = spots[i] ?? { col: i * 2, row: player === 1 ? 6 : 1 };
      const pos = cellToWorld(spot.col, spot.row);
      const u: UnitState = {
        id: `u_p${player}_${this.nextEntitySeq++}`,
        owner: player,
        type: t,
        hp: spec.maxHp,
        maxHp: spec.maxHp,
        moveRange: spec.moveRange,
        radius: spec.radius,
        height: spec.height,
        mass: spec.mass,
        knockbackResist: spec.knockbackResist,
        isAnchor: spec.isAnchor,
        col: spot.col,
        row: spot.row,
        x: pos.x,
        y: 0,
        z: pos.z,
        vx: 0,
        vy: 0,
        vz: 0,
        yaw: defaultYaw,
        alive: true,
        flying: false,
        followUpUsed: false,
        slamBounceBoost: false,
        wallHitCooldown: 0,
        groundBounceCooldown: 0,
        panelCooldowns: {},
        facilityTriggerCounts: {},
        unitHitCooldowns: {},
        lungeTimer: 0,
        lungeDirX: 0,
        lungeDirZ: 1,
      };
      this.units.push(u);
    }
  }

  private enterPlacementPhase(player: PlayerId): void {
    if (player === 1) {
      this.units = [];
      this.assembleDualMaps();
    }
    this.phase = 'placement';
    this.activePlayer = player;
    this.spawnPlayerSquad(player, this.teamDrafts[player]);
    const myUnits = this.units.filter((u) => u.owner === player && u.alive);
    this.selectedUnitId = myUnits[0]?.id ?? null;
    this.smashTarget = null;
    this.reachableCells = [];
    this.adjacentEnemies = [];
    this.scene3d.updateSmashAimVisuals(null);
    this.syncGridOverlays();
    this.scene3d.setOverviewMode(player);
    this.renderUI();
  }

  /**
   * State A: Tactics Overview (No mid-match building — pure tactical positioning & target selection!)
   */
  private enterTacticsTurn(player: PlayerId): void {
    this.phase = 'tactics';
    this.activePlayer = player;
    this.displayCombo = 0;
    this.smashTarget = null;
    this.smashFiredLock = false;
    this.aimHitsEnemyHq = false;

    this.scene3d.setBuildGhost(null, 0, 0, 0, true);
    this.scene3d.updateSmashAimVisuals(null);
    this.scene3d.setOverviewMode(player);

    for (const u of this.units) {
      u.flying = false;
      u.followUpUsed = false;
      u.slamBounceBoost = false;
      u.panelCooldowns = {};
      u.facilityTriggerCounts = {};
      u.unitHitCooldowns = {};
      if (u.alive) {
        const p = cellToWorld(u.col, u.row);
        u.x = p.x;
        u.y = 0;
        u.z = p.z;
      }
    }

    const livingAllies = this.units.filter(
      (u) => u.owner === player && u.alive
    );
    if (livingAllies[0]) {
      this.selectTacticsUnit(livingAllies[0].id);
    } else {
      this.syncGridOverlays();
      this.renderUI();
    }
  }

  private selectTacticsUnit(unitId: string): void {
    const unit = this.units.find((u) => u.id === unitId && u.alive);
    if (!unit) return;
    this.selectedUnitId = unit.id;
    this.reachableCells = computeReachableCells(
      unit,
      this.units,
      this.facilities
    );
    this.setTacticsDestination(unit.col, unit.row, unit.yaw);
  }

  private setTacticsDestination(
    col: number,
    row: number,
    preferredYaw?: number
  ): void {
    const unit = this.units.find((u) => u.id === this.selectedUnitId && u.alive);
    if (!unit) return;

    this.destCol = col;
    this.destRow = row;
    if (preferredYaw !== undefined) {
      this.destYaw = preferredYaw;
    }

    this.adjacentEnemies = getAdjacentEnemies(
      col,
      row,
      this.activePlayer,
      this.units
    );

    this.syncGridOverlays();
    this.renderUI();
  }

  private getEnemyHq(): FacilityState | null {
    return (
      this.facilities.find(
        (f) => f.type === 'hq' && f.owner !== this.activePlayer && f.durability > 0
      ) ?? null
    );
  }

  private canReachAdjacentToEnemyHq(): boolean {
    const hq = this.getEnemyHq();
    if (!hq) return false;
    return this.reachableCells.some((rc) =>
      isCellAdjacentToFacility(rc.col, rc.row, hq)
    );
  }

  /**
   * Transitions from State A -> State B (TPS Smash Screen) targeting either an Enemy Unit or Enemy HQ!
   */
  private enterSmashAimState(target: SmashTarget): void {
    const attacker = this.units.find(
      (u) => u.id === this.selectedUnitId && u.alive
    );
    if (!attacker) return;

    this.phase = 'smash_aim';
    this.smashTarget = target;
    this.aimOffsetRatio = 0;
    this.timingPhase = 0;
    this.timingVal01 = 0.2;
    this.smashFiredLock = false;
    this.aimHitsEnemyHq = false;

    const destPos = cellToWorld(this.destCol, this.destRow);

    if (target.kind === 'unit') {
      const enemy = this.units.find((e) => e.id === target.unitId && e.alive);
      if (!enemy) return;
      this.destYaw = Math.atan2(enemy.x - destPos.x, enemy.z - destPos.z);
    } else {
      const hq = this.facilities.find((f) => f.id === target.facilityId);
      if (!hq) return;
      this.destYaw = Math.atan2(hq.x - destPos.x, hq.z - destPos.z);
    }

    this.syncGridOverlays();
    this.refreshSmashStateBVisuals();
    this.renderUI();
  }

  private cancelSmashToTactics(): void {
    if (this.phase !== 'smash_aim') return;
    this.phase = 'tactics';
    this.smashTarget = null;
    this.aimHitsEnemyHq = false;
    this.scene3d.updateSmashAimVisuals(null);
    this.scene3d.setOverviewMode();
    this.syncGridOverlays();
    this.renderUI();
  }

  private computeUnitSmashAimAngles(): {
    baseYaw: number;
    fanHalfAngle: number;
    aimYaw: number;
  } | null {
    if (!this.smashTarget || this.smashTarget.kind !== 'unit') return null;
    const attacker = this.units.find(
      (u) => u.id === this.selectedUnitId && u.alive
    );
    const enemy = this.units.find(
      (u) =>
        this.smashTarget?.kind === 'unit' &&
        u.id === this.smashTarget.unitId &&
        u.alive
    );
    if (!attacker || !enemy) return null;

    const destPos = cellToWorld(this.destCol, this.destRow);
    const baseYaw = Math.atan2(enemy.x - destPos.x, enemy.z - destPos.z);
    const fanHalfAngle = UNIT_SPECS[attacker.type].smashFanHalfAngle;
    const aimYaw =
      baseYaw - clamp(this.aimOffsetRatio, -1, 1) * fanHalfAngle;

    return { baseYaw, fanHalfAngle, aimYaw };
  }

  private refreshSmashStateBVisuals(): void {
    if (this.phase !== 'smash_aim' || !this.selectedUnitId || !this.smashTarget) {
      this.scene3d.updateSmashAimVisuals(null);
      return;
    }

    const attacker = this.units.find(
      (u) => u.id === this.selectedUnitId && u.alive
    );
    if (!attacker) return;

    const destPos = cellToWorld(this.destCol, this.destRow);

    if (this.smashTarget.kind === 'hq') {
      const hq = this.facilities.find(
        (f) =>
          this.smashTarget?.kind === 'hq' && f.id === this.smashTarget.facilityId
      );
      if (!hq) return;
      const yaw = Math.atan2(hq.x - destPos.x, hq.z - destPos.z);
      this.destYaw = yaw;
      this.scene3d.setTpsCameraTarget(
        { x: destPos.x, y: 0, z: destPos.z },
        { x: hq.x, y: 0, z: hq.z },
        yaw
      );
      this.scene3d.updateSmashAimVisuals({
        enemyPos: { x: hq.x, y: 0, z: hq.z },
        baseYaw: yaw,
        fanHalfAngle: 0,
        traj: null,
        directHqMode: true,
      });
      return;
    }

    const enemy = this.units.find(
      (u) =>
        this.smashTarget?.kind === 'unit' &&
        u.id === this.smashTarget.unitId &&
        u.alive
    );
    const angles = this.computeUnitSmashAimAngles();
    if (!enemy || !angles) return;

    this.destYaw = angles.aimYaw;
    this.scene3d.setTpsCameraTarget(
      { x: destPos.x, y: 0, z: destPos.z },
      { x: enemy.x, y: 0, z: enemy.z },
      angles.aimYaw
    );

    const traj = this.physics.predictSmashTrajectory(
      attacker,
      this.destCol,
      this.destRow,
      enemy,
      angles.aimYaw,
      this.units,
      this.facilities
    );

    const prevHqFlag = this.aimHitsEnemyHq;
    this.aimHitsEnemyHq = traj.hitsEnemyHq;
    if (prevHqFlag !== this.aimHitsEnemyHq) {
      const lblEl = document.querySelector('.phase-label');
      if (lblEl) lblEl.textContent = this.getPhaseTitle();
    }

    this.scene3d.updateSmashAimVisuals({
      enemyPos: { x: enemy.x, y: 0, z: enemy.z },
      baseYaw: angles.baseYaw,
      fanHalfAngle: angles.fanHalfAngle,
      traj,
      directHqMode: false,
    });
  }

  private fireSmashWithTiming(): void {
    if (this.phase !== 'smash_aim' || this.smashFiredLock || !this.smashTarget) {
      return;
    }
    this.smashFiredLock = true;

    const attacker = this.units.find(
      (u) => u.id === this.selectedUnitId && u.alive
    );
    if (!attacker) return;

    const timing = evaluateTimingGauge(this.timingVal01);

    attacker.col = this.destCol;
    attacker.row = this.destRow;
    const pos = cellToWorld(attacker.col, attacker.row);
    attacker.x = pos.x;
    attacker.y = 0;
    attacker.z = pos.z;

    this.phase = 'physics';
    this.displayCombo = 0;
    this.postKoDelay = -1;
    this.matchStats.turnsPlayed += 1;
    this.matchStats.currentTurnFollowUps = 0;

    this.turnCtx = {
      activePlayer: this.activePlayer,
      attackerId: attacker.id,
      combo: 0,
      turnElapsed: 0,
      followUpsThisTurn: 0,
    };

    const targetSnapshot = this.smashTarget;
    const angles = this.computeUnitSmashAimAngles();

    this.reachableCells = [];
    this.adjacentEnemies = [];
    this.smashTarget = null;
    this.scene3d.cameraLocked = false;
    this.scene3d.updateSmashAimVisuals(null);
    this.scene3d.setOverviewMode(this.activePlayer);
    this.syncGridOverlays();

    if (targetSnapshot.kind === 'hq') {
      const hq = this.facilities.find((f) => f.id === targetSnapshot.facilityId);
      if (hq) {
        const initEvents = this.physics.initiateDirectHqSmash(
          attacker,
          hq,
          timing,
          this.turnCtx
        );
        this.handlePhysicsEvents(initEvents);
      }
    } else if (angles) {
      const enemy = this.units.find(
        (u) => u.id === targetSnapshot.unitId && u.alive
      );
      if (enemy) {
        const initEvents = this.physics.initiateSmash(
          attacker,
          enemy,
          angles.aimYaw,
          timing,
          this.turnCtx,
          false
        );
        this.handlePhysicsEvents(initEvents);
      }
    }

    this.renderUI();
  }

  private executeWaitTurn(): void {
    if (this.phase !== 'tactics') return;
    const attacker = this.units.find(
      (u) => u.id === this.selectedUnitId && u.alive
    );
    if (attacker) {
      attacker.col = this.destCol;
      attacker.row = this.destRow;
      const pos = cellToWorld(attacker.col, attacker.row);
      attacker.x = pos.x;
      attacker.y = 0;
      attacker.z = pos.z;
      attacker.yaw = this.destYaw;
    }

    this.matchStats.turnsPlayed += 1;
    const nextPlayer: PlayerId = this.activePlayer === 1 ? 2 : 1;
    this.enterTacticsTurn(nextPlayer);
  }

  private getAttackableEnemiesInMoveRange(): UnitState[] {
    const out: UnitState[] = [];
    for (const enemy of this.units) {
      if (!enemy.alive || enemy.owner === this.activePlayer) continue;
      const canReachAdj = this.reachableCells.some((rc) => {
        const dc = Math.abs(rc.col - enemy.col);
        const dr = Math.abs(rc.row - enemy.row);
        return dc <= 1 && dr <= 1 && !(dc === 0 && dr === 0);
      });
      if (canReachAdj) out.push(enemy);
    }
    return out;
  }

  private syncGridOverlays(): void {
    const attackableUnits =
      this.phase === 'tactics' ? this.getAttackableEnemiesInMoveRange() : [];
    const enemyHq = this.getEnemyHq();
    const hqAttackable =
      this.phase === 'tactics' && enemyHq && this.canReachAdjacentToEnemyHq();

    let targetedCells: GridCoord[] = [];
    if (this.phase === 'smash_aim' && this.smashTarget) {
      if (this.smashTarget.kind === 'unit') {
        const targetUid = this.smashTarget.unitId;
        const t = this.units.find((u) => u.id === targetUid);
        if (t) targetedCells = [{ col: t.col, row: t.row }];
      } else {
        const targetFid = this.smashTarget.facilityId;
        const f = this.facilities.find((fac) => fac.id === targetFid);
        if (f) targetedCells = getFacilityCells(f);
      }
    }

    this.scene3d.updateGridHighlights(
      {
        placementPlayer: this.phase === 'placement' ? this.activePlayer : null,
        mapEditHalf: this.phase === 'map_edit',
        reachableCells: this.phase === 'tactics' ? this.reachableCells : [],
        destCell:
          this.phase === 'tactics' && this.selectedUnitId
            ? { col: this.destCol, row: this.destRow }
            : null,
        adjacentEnemyCells: attackableUnits.map((e) => ({
          col: e.col,
          row: e.row,
        })),
        attackableHqCells:
          hqAttackable && enemyHq ? getFacilityCells(enemyHq) : [],
        targetedCells,
      },
      this.activePlayer
    );
  }

  private bindCanvasPointers(): void {
    const el = this.canvasWrap;

    el.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        this.scene3d.zoomBy(e.deltaY * 0.018);
      },
      { passive: false }
    );

    el.addEventListener('pointerdown', (e) => {
      this.activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      try {
        el.setPointerCapture(e.pointerId);
      } catch {
        // Ignore
      }

      if (this.activePointers.size === 2) {
        const pts = Array.from(this.activePointers.values());
        this.lastPinchDist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
        return;
      }

      if (this.activePointers.size > 1) return;
      this.pointerStartX = e.clientX;
      this.pointerMovedDist = 0;

      if (this.phase === 'smash_aim') {
        this.swipeStartRatio = this.aimOffsetRatio;
      }
    });

    el.addEventListener('pointermove', (e) => {
      const prev = this.activePointers.get(e.pointerId);
      if (!prev) return;
      const dx = e.clientX - prev.x;
      const dy = e.clientY - prev.y;
      prev.x = e.clientX;
      prev.y = e.clientY;
      this.pointerMovedDist += Math.hypot(dx, dy);

      if (this.activePointers.size === 2) {
        const pts = Array.from(this.activePointers.values());
        const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
        if (this.lastPinchDist > 0) {
          this.scene3d.zoomBy((this.lastPinchDist - dist) * 0.06);
        }
        this.lastPinchDist = dist;
        return;
      }

      if (this.phase === 'smash_aim') {
        if (this.smashTarget?.kind === 'unit') {
          const spanPx = Math.max(150, Math.min(window.innerWidth, 480) * 0.42);
          const totalDx = e.clientX - this.pointerStartX;
          this.aimOffsetRatio = clamp(
            this.swipeStartRatio + totalDx / spanPx,
            -1,
            1
          );
          this.refreshSmashStateBVisuals();
        }
        return;
      }

      if (this.phase === 'map_edit' && this.pointerMovedDist < 8) {
        const cell = this.scene3d.screenToGridCell(e.clientX, e.clientY);
        if (cell && cell.row >= 4) {
          this.editorHoverCol = cell.col;
          this.editorHoverRow = cell.row;
          this.syncEditorGhost();
        }
      }

      if (this.pointerMovedDist >= 6) {
        this.scene3d.orbitBy(dx, dy);
      }
    });

    const onEnd = (e: PointerEvent) => {
      if (!this.activePointers.has(e.pointerId)) return;
      this.activePointers.delete(e.pointerId);

      if (this.phase === 'smash_aim' && this.activePointers.size === 1) {
        const rest = Array.from(this.activePointers.values())[0];
        this.pointerStartX = rest.x;
        this.swipeStartRatio = this.aimOffsetRatio;
      }

      if (this.phase !== 'smash_aim' && this.pointerMovedDist < 10) {
        const cell = this.scene3d.screenToGridCell(e.clientX, e.clientY);
        if (cell) {
          this.handleGridTap(cell.col, cell.row);
        }
      }
    };

    el.addEventListener('pointerup', onEnd);
    el.addEventListener('pointercancel', onEnd);
  }

  private handleGridTap(col: number, row: number): void {
    if (this.phase === 'map_edit') {
      this.applyEditorTapAt(col, row);
      return;
    }

    if (this.phase === 'placement') {
      const clickedOwn = this.units.find(
        (u) =>
          u.alive &&
          u.owner === this.activePlayer &&
          u.col === col &&
          u.row === row
      );
      if (clickedOwn) {
        this.selectedUnitId = clickedOwn.id;
        this.renderUI();
        return;
      }

      const validRows =
        this.activePlayer === 1 ? GRID.p1SpawnRows : GRID.p2SpawnRows;
      if (!validRows.includes(row)) return;

      const occupiedUnit = this.units.some(
        (u) => u.alive && u.col === col && u.row === row
      );
      const occupiedFac = this.facilities.some(
        (f) =>
          f.durability > 0 &&
          getFacilityCells(f).some((fc) => fc.col === col && fc.row === row)
      );
      if (occupiedUnit || occupiedFac) return;

      const sel = this.units.find(
        (u) => u.id === this.selectedUnitId && u.alive
      );
      if (sel) {
        sel.col = col;
        sel.row = row;
        const p = cellToWorld(col, row);
        sel.x = p.x;
        sel.z = p.z;
      }
      return;
    }

    if (this.phase === 'tactics') {
      // 1. Tap Enemy HQ (if already adjacent or reachable-adjacent) -> Enter State B targeting HQ!
      const enemyHq = this.getEnemyHq();
      if (
        enemyHq &&
        getFacilityCells(enemyHq).some((fc) => fc.col === col && fc.row === row)
      ) {
        this.tryAttackEnemyHq(enemyHq);
        return;
      }

      // 2. Tap an enemy already adjacent to (destCol, destRow) -> Enter State B!
      const adjEnemy = this.adjacentEnemies.find(
        (e) => e.col === col && e.row === row
      );
      if (adjEnemy) {
        this.enterSmashAimState({ kind: 'unit', unitId: adjEnemy.id });
        return;
      }

      // 3. Tap another friendly unit -> Switch active unit!
      const tappedAlly = this.units.find(
        (u) =>
          u.alive &&
          u.owner === this.activePlayer &&
          u.id !== this.selectedUnitId &&
          u.col === col &&
          u.row === row
      );
      if (tappedAlly) {
        this.selectTacticsUnit(tappedAlly.id);
        return;
      }

      // 4. Tap a reachable move square -> Move unit there in State A!
      const isReachable = this.reachableCells.some(
        (rc) => rc.col === col && rc.row === row
      );
      if (isReachable) {
        this.setTacticsDestination(col, row);
        return;
      }

      // 5. Tap an attackable enemy within (moveRange + 1) -> Move adjacent & enter State B!
      const tappedEnemy = this.units.find(
        (u) =>
          u.alive &&
          u.owner !== this.activePlayer &&
          u.col === col &&
          u.row === row
      );
      if (tappedEnemy) {
        this.tryMoveAdjacentAndSmashUnit(tappedEnemy);
      }
    }
  }

  private tryMoveAdjacentAndSmashUnit(tappedEnemy: UnitState): void {
    let bestCell: GridCoord | null = null;
    let bestCost = Infinity;
    for (const rc of this.reachableCells) {
      const dc = Math.abs(rc.col - tappedEnemy.col);
      const dr = Math.abs(rc.row - tappedEnemy.row);
      if (dc <= 1 && dr <= 1 && !(dc === 0 && dr === 0)) {
        const cost =
          Math.hypot(rc.col - this.destCol, rc.row - this.destRow) +
          (dc + dr === 2 ? 0.15 : 0);
        if (cost < bestCost) {
          bestCost = cost;
          bestCell = rc;
        }
      }
    }
    if (bestCell) {
      this.destCol = bestCell.col;
      this.destRow = bestCell.row;
      this.adjacentEnemies = getAdjacentEnemies(
        bestCell.col,
        bestCell.row,
        this.activePlayer,
        this.units
      );
      this.enterSmashAimState({ kind: 'unit', unitId: tappedEnemy.id });
    }
  }

  private tryAttackEnemyHq(enemyHq: FacilityState): void {
    if (isCellAdjacentToFacility(this.destCol, this.destRow, enemyHq)) {
      this.enterSmashAimState({ kind: 'hq', facilityId: enemyHq.id });
      return;
    }

    let bestCell: GridCoord | null = null;
    let bestCost = Infinity;
    for (const rc of this.reachableCells) {
      if (isCellAdjacentToFacility(rc.col, rc.row, enemyHq)) {
        const cost = Math.hypot(rc.col - this.destCol, rc.row - this.destRow);
        if (cost < bestCost) {
          bestCost = cost;
          bestCell = rc;
        }
      }
    }
    if (bestCell) {
      this.destCol = bestCell.col;
      this.destRow = bestCell.row;
      this.adjacentEnemies = getAdjacentEnemies(
        bestCell.col,
        bestCell.row,
        this.activePlayer,
        this.units
      );
      this.enterSmashAimState({ kind: 'hq', facilityId: enemyHq.id });
    }
  }

  private tick(dt: number): void {
    // Always decay visual anim/lunge timers even when physics settles in 1 frame (e.g. Direct HQ Smash)
    if (this.phase !== 'physics' || this.settleTimer >= 0) {
      for (const f of this.facilities) {
        if (f.animTimer > 0) f.animTimer = Math.max(0, f.animTimer - dt);
      }
      for (const u of this.units) {
        if (u.lungeTimer > 0) u.lungeTimer = Math.max(0, u.lungeTimer - dt);
      }
    }

    if (this.phase === 'smash_aim' && !this.smashFiredLock) {
      this.timingPhase += dt * 1.72;
      const mod = this.timingPhase % 2;
      this.timingVal01 = mod <= 1 ? mod : 2 - mod;
      this.updateTimingGaugeDOM();
    }

    if (this.phase === 'physics' && this.turnCtx) {
      if (this.settleTimer >= 0) {
        this.settleTimer += dt;
        const duration = 0.24;
        const t = Math.min(1, this.settleTimer / duration);
        const ease = 1 - (1 - t) ** 3;
        for (const g of this.settleGlides) {
          g.unit.x = g.fromX + (g.toX - g.fromX) * ease;
          g.unit.y = g.fromY * (1 - ease);
          g.unit.z = g.fromZ + (g.toZ - g.fromZ) * ease;
        }
        if (t >= 1) {
          this.settleTimer = -1;
          this.settleGlides = [];
          const nextPlayer: PlayerId = this.activePlayer === 1 ? 2 : 1;
          this.enterTacticsTurn(nextPlayer);
        }
      } else if (this.hitStopRemaining > 0) {
        this.hitStopRemaining = Math.max(0, this.hitStopRemaining - dt);
      } else {
        const { events, allSettled } = this.physics.step(
          dt,
          this.units,
          this.facilities,
          this.turnCtx
        );

        this.handlePhysicsEvents(events);

        // Check Dual Victory Conditions: HQ Destroyed OR Enemy Annihilated!
        const p1Hq = this.facilities.find((f) => f.type === 'hq' && f.owner === 1);
        const p2Hq = this.facilities.find((f) => f.type === 'hq' && f.owner === 2);
        const p1HqDead = !p1Hq || p1Hq.durability <= 0;
        const p2HqDead = !p2Hq || p2Hq.durability <= 0;

        const p1Alive = this.units.some((u) => u.owner === 1 && u.alive);
        const p2Alive = this.units.some((u) => u.owner === 2 && u.alive);

        if (p1HqDead || p2HqDead || !p1Alive || !p2Alive) {
          if (this.postKoDelay < 0) {
            this.postKoDelay = 0.68;
          } else {
            this.postKoDelay -= dt;
            if (this.postKoDelay <= 0) {
              this.physics.settleFlyingUnitsToGrid(
                this.units,
                this.facilities,
                true
              );
              if (p2HqDead) {
                this.finishMatch(1, 'hq_destroyed');
              } else if (p1HqDead) {
                this.finishMatch(2, 'hq_destroyed');
              } else {
                this.finishMatch(!p2Alive ? 1 : 2, 'annihilation');
              }
            }
          }
        } else if (allSettled) {
          this.settleGlides = this.physics.settleFlyingUnitsToGrid(
            this.units,
            this.facilities,
            false
          );
          this.settleTimer = 0;
        }
      }
    }

    const previewDest =
      (this.phase === 'tactics' || this.phase === 'smash_aim') &&
      this.selectedUnitId
        ? {
            unitId: this.selectedUnitId,
            col: this.destCol,
            row: this.destRow,
            yaw: this.destYaw,
          }
        : null;

    const targetedUnitId =
      this.smashTarget?.kind === 'unit' ? this.smashTarget.unitId : null;

    this.scene3d.syncAndRender(
      dt,
      this.units,
      this.facilities,
      this.activePlayer,
      this.selectedUnitId,
      targetedUnitId,
      previewDest,
      this.phase
    );
    this.syncOverlayHpTags(previewDest);
  }

  private updateTimingGaugeDOM(): void {
    const mask = document.getElementById('timing-gauge-mask');
    const cursor = document.getElementById('timing-gauge-cursor');
    const pct = clamp(this.timingVal01 * 100, 0, 100);
    if (mask) mask.style.height = `${100 - pct}%`;
    if (cursor) cursor.style.bottom = `${pct}%`;
  }

  private handlePhysicsEvents(events: PhysicsEvent[]): void {
    if (!this.turnCtx || events.length === 0) return;

    let comboChanged = false;
    let hqChanged = false;

    for (const ev of events) {
      this.scene3d.spawnEventVfx(ev);

      if (ev.hitStopSec && ev.hitStopSec > this.hitStopRemaining) {
        this.hitStopRemaining = ev.hitStopSec;
      }

      if (ev.combo && ev.combo > this.displayCombo) {
        this.displayCombo = ev.combo;
        comboChanged = true;
      }

      if (ev.combo && ev.combo > this.matchStats.maxCombo) {
        this.matchStats.maxCombo = ev.combo;
      }

      if (ev.kind === 'hq_crash') {
        this.matchStats.hqCrashHits += 1;
        hqChanged = true;
      }
      if (ev.kind === 'hq_direct_smash' || ev.kind === 'hq_destroy') {
        hqChanged = true;
      }

      if (ev.kind === 'ko') {
        if (ev.aerialKo) this.matchStats.aerialKos += 1;
        if (ev.spikeKo) this.matchStats.spikeKos += 1;
      }

      if (ev.damage || ev.label) {
        this.spawnPopup(ev);
      }
    }

    this.matchStats.currentTurnFollowUps = this.turnCtx.followUpsThisTurn;
    if (
      this.turnCtx.followUpsThisTurn > this.matchStats.totalFollowUpsInBestTurn
    ) {
      this.matchStats.totalFollowUpsInBestTurn = this.turnCtx.followUpsThisTurn;
    }

    const unlocked = evaluateAchievements(this.matchStats);
    if (unlocked.length > 0) {
      this.pushAchievementToasts(unlocked);
    }

    if (comboChanged) this.updateComboBannerDOM();
    if (hqChanged) this.updateHqMiniHudDOM();
  }

  private finishMatch(winner: PlayerId, reason: VictoryReason): void {
    this.winner = winner;
    this.victoryReason = reason;
    this.phase = 'game_over';
    this.turnCtx = null;

    const winnerUnitsAlive = this.units.filter(
      (u) => u.owner === winner && u.alive
    ).length;
    const unlocked = evaluateAchievements(this.matchStats, {
      matchFinished: true,
      flawlessWinner: winnerUnitsAlive === 3,
    });
    if (unlocked.length > 0) {
      this.pushAchievementToasts(unlocked);
    }
    this.renderUI();
  }

  private spawnPopup(ev: PhysicsEvent): void {
    const scr = this.scene3d.projectToScreen(ev.position);
    if (!scr.visible) return;

    const div = document.createElement('div');
    div.className = 'popup-item';
    div.style.left = `${scr.x}px`;
    div.style.top = `${scr.y}px`;
    div.style.color = ev.color ?? '#ffffff';

    const labelHtml = ev.label
      ? `<span class="pop-label">${ev.label}${
          ev.combo && ev.combo >= 2 ? ` ${ev.combo}HIT` : ''
        }</span>`
      : '';
    const dmgHtml = ev.damage
      ? `<span class="pop-dmg">-${ev.damage}</span>`
      : '';

    div.innerHTML = `${labelHtml}${dmgHtml}`;
    this.popupLayer.appendChild(div);
    setTimeout(() => div.remove(), 880);
  }

  private clearOverlayTags(): void {
    for (const item of this.hpTagEls.values()) item.root.remove();
    this.hpTagEls.clear();
    for (const item of this.hqTagEls.values()) item.root.remove();
    this.hqTagEls.clear();
  }

  private syncOverlayHpTags(
    previewDest: { unitId: string; col: number; row: number } | null
  ): void {
    const showOverlays = this.phase !== 'setup' && this.phase !== 'map_edit';

    // 1. Unit HP Bars
    const liveUnitIds = new Set<string>();
    const attackableIds = new Set<string>(
      this.phase === 'tactics'
        ? this.getAttackableEnemiesInMoveRange().map((e) => e.id)
        : []
    );

    for (const u of this.units) {
      if (!u.alive) continue;
      liveUnitIds.add(u.id);
      let tag = this.hpTagEls.get(u.id);
      if (!tag) {
        const root = document.createElement('div');
        root.className = `unit-hp-tag p${u.owner}`;
        const bar = document.createElement('div');
        bar.className = 'unit-hp-bar';
        const fill = document.createElement('div');
        fill.className = 'unit-hp-fill';
        bar.appendChild(fill);
        root.appendChild(bar);
        const unitId = u.id;
        root.addEventListener('click', () => {
          const target = this.units.find((x) => x.id === unitId && x.alive);
          if (target && this.phase === 'tactics') {
            this.handleGridTap(target.col, target.row);
          }
        });
        this.popupLayer.appendChild(root);
        tag = { root, fill };
        this.hpTagEls.set(u.id, tag);
      }

      const tappable = attackableIds.has(u.id);
      tag.root.classList.toggle('tappable', tappable);
      if (tappable) {
        tag.root.setAttribute('role', 'button');
        tag.root.setAttribute('aria-label', `攻撃: ${UNIT_SPECS[u.type].name}`);
      } else {
        tag.root.removeAttribute('role');
        tag.root.removeAttribute('aria-label');
      }

      let px = u.x;
      let py = u.y;
      let pz = u.z;
      if (previewDest && previewDest.unitId === u.id) {
        const pos = cellToWorld(previewDest.col, previewDest.row);
        px = pos.x;
        py = 0;
        pz = pos.z;
      }

      const scr = this.scene3d.projectToScreen({
        x: px,
        y: py + u.height + 0.46,
        z: pz,
      });
      if (scr.visible && showOverlays) {
        tag.root.style.display = 'flex';
        tag.root.style.left = `${scr.x}px`;
        tag.root.style.top = `${scr.y}px`;
        tag.fill.style.width = `${clamp((u.hp / u.maxHp) * 100, 0, 100)}%`;
      } else {
        tag.root.style.display = 'none';
      }
    }

    for (const [id, tag] of this.hpTagEls.entries()) {
      if (!liveUnitIds.has(id)) {
        tag.root.remove();
        this.hpTagEls.delete(id);
      }
    }

    // 2. HQ Core HP Gauges
    const liveHqIds = new Set<string>();
    const enemyHqAttackable =
      this.phase === 'tactics' && this.canReachAdjacentToEnemyHq();

    for (const f of this.facilities) {
      if (f.type !== 'hq' || f.durability <= 0) continue;
      liveHqIds.add(f.id);
      let htag = this.hqTagEls.get(f.id);
      if (!htag) {
        const root = document.createElement('div');
        root.className = `hq-hp-tag p${f.owner}`;
        const lbl = document.createElement('span');
        lbl.className = 'hq-hp-lbl';
        const bar = document.createElement('div');
        bar.className = 'hq-hp-bar';
        const fill = document.createElement('div');
        fill.className = 'hq-hp-fill';
        bar.appendChild(fill);
        root.appendChild(lbl);
        root.appendChild(bar);

        const facId = f.id;
        root.addEventListener('click', () => {
          const targetHq = this.facilities.find(
            (x) => x.id === facId && x.durability > 0
          );
          if (
            targetHq &&
            this.phase === 'tactics' &&
            targetHq.owner !== this.activePlayer
          ) {
            this.tryAttackEnemyHq(targetHq);
          }
        });
        this.popupLayer.appendChild(root);
        htag = { root, fill, lbl };
        this.hqTagEls.set(f.id, htag);
      }

      const isEnemyHq = f.owner !== this.activePlayer;
      const tappable = Boolean(isEnemyHq && enemyHqAttackable);
      htag.root.classList.toggle('tappable', tappable);
      if (tappable) {
        htag.root.setAttribute('role', 'button');
        htag.root.setAttribute('aria-label', `攻撃: 敵本丸`);
      } else {
        htag.root.removeAttribute('role');
        htag.root.removeAttribute('aria-label');
      }

      htag.lbl.textContent = `P${f.owner}本丸 ${f.durability}`;
      htag.fill.style.width = `${clamp(
        (f.durability / f.maxDurability) * 100,
        0,
        100
      )}%`;

      const scr = this.scene3d.projectToScreen({
        x: f.x,
        y: f.height + 0.65,
        z: f.z,
      });
      if (scr.visible && showOverlays) {
        htag.root.style.display = 'flex';
        htag.root.style.left = `${scr.x}px`;
        htag.root.style.top = `${scr.y}px`;
      } else {
        htag.root.style.display = 'none';
      }
    }

    for (const [id, htag] of this.hqTagEls.entries()) {
      if (!liveHqIds.has(id)) {
        htag.root.remove();
        this.hqTagEls.delete(id);
      }
    }
  }

  private pushAchievementToasts(list: AchievementDef[]): void {
    for (const a of list) this.toasts.push(a);
    this.renderToastStack();
  }

  private renderToastStack(): void {
    let stack = document.getElementById('toast-stack');
    if (!stack) {
      stack = document.createElement('div');
      stack.id = 'toast-stack';
      stack.className = 'toast-stack';
      document.getElementById('app')!.appendChild(stack);
    }
    while (this.toasts.length > 0) {
      const a = this.toasts.shift()!;
      const item = document.createElement('div');
      item.className = 'ach-toast';
      item.innerHTML = `${ICONS.trophy}<span>実績解除: ${a.title}</span>`;
      stack.appendChild(item);
      setTimeout(() => item.remove(), 2900);
    }
  }

  private getPhaseTitle(): string {
    switch (this.phase) {
      case 'setup':
        return 'マップ＆編成';
      case 'map_edit': {
        const cost = computeHalfMapCost(this.editingPreset);
        return `マップ編集 (${cost}/${MAP_BUDGET_MAX})`;
      }
      case 'placement':
        return '初期配置';
      case 'tactics':
        return '移動・攻撃';
      case 'smash_aim':
        if (this.smashTarget?.kind === 'hq') return '本丸へ直接スマッシュ!';
        return this.aimHitsEnemyHq
          ? '本丸激突ルート!'
          : '左右スワイプで方向調整';
      case 'physics':
        return 'チェイン中';
      case 'game_over':
        return '決着';
    }
  }

  private updateComboBannerDOM(): void {
    const banner = document.getElementById('combo-banner');
    if (!banner) return;
    if (this.displayCombo >= 1) {
      banner.classList.add('active');
      const mult = getComboMultiplier(this.displayCombo).toFixed(2);
      banner.innerHTML = `
        <span class="combo-num">${this.displayCombo}</span>
        <span class="combo-word">COMBO</span>
        <span class="combo-mult">x${mult}</span>
      `;
    } else {
      banner.classList.remove('active');
    }
  }

  private getHqMiniSummaryHtml(): string {
    if (
      this.phase === 'setup' ||
      this.phase === 'map_edit' ||
      this.phase === 'game_over'
    ) {
      return '';
    }
    const p1Hq = this.facilities.find((f) => f.type === 'hq' && f.owner === 1);
    const p2Hq = this.facilities.find((f) => f.type === 'hq' && f.owner === 2);
    return `
      <div class="hq-mini-hud" id="hq-mini-hud">
        <span style="color:var(--p1)">P1本丸 ${p1Hq?.durability ?? 0}</span>
        <span style="color:var(--text-sub)">/</span>
        <span style="color:var(--p2)">P2本丸 ${p2Hq?.durability ?? 0}</span>
      </div>
    `;
  }

  private updateHqMiniHudDOM(): void {
    const el = document.getElementById('hq-mini-hud');
    if (!el) return;
    const p1Hq = this.facilities.find((f) => f.type === 'hq' && f.owner === 1);
    const p2Hq = this.facilities.find((f) => f.type === 'hq' && f.owner === 2);
    el.innerHTML = `
      <span style="color:var(--p1)">P1本丸 ${p1Hq?.durability ?? 0}</span>
      <span style="color:var(--text-sub)">/</span>
      <span style="color:var(--p2)">P2本丸 ${p2Hq?.durability ?? 0}</span>
    `;
  }

  private renderUI(): void {
    const pCol = TEAM_COLORS[this.activePlayer];
    const mult = getComboMultiplier(this.displayCombo).toFixed(2);

    const topLeftHtml = `
      <div class="float-top-left">
        <div class="turn-badge">
          <span class="turn-pill p${this.activePlayer}">${pCol.label}</span>
          <span class="phase-label">${this.getPhaseTitle()}</span>
        </div>
        ${this.getHqMiniSummaryHtml()}
        <div id="combo-banner" class="combo-banner ${
          this.displayCombo >= 1 ? 'active' : ''
        }">
          <span class="combo-num">${this.displayCombo}</span>
          <span class="combo-word">COMBO</span>
          <span class="combo-mult">x${mult}</span>
        </div>
      </div>
    `;

    let topRightHtml = '';
    if (this.phase === 'smash_aim') {
      topRightHtml = `
        <div class="float-top-right">
          <button class="cancel-smash-btn" id="btn-cancel-smash">
            ${ICONS.close}<span>キャンセル</span>
          </button>
        </div>
      `;
    } else if (this.phase === 'map_edit') {
      const check = validateHalfMap(this.editingPreset);
      topRightHtml = `
        <div class="float-top-right">
          <button class="icon-btn" id="btn-cancel-map" title="破棄して戻る">${ICONS.close}</button>
          <button class="float-btn primary" id="btn-save-map" ${
            check.valid ? '' : 'disabled'
          }>
            ${ICONS.check}<span>保存</span>
          </button>
        </div>
      `;
    } else {
      topRightHtml = `
        <div class="float-top-right">
          <button class="icon-btn" id="btn-achievements" title="実績一覧">${ICONS.trophy}</button>
          <button class="icon-btn" id="btn-cam-reset" title="視点リセット">${ICONS.cameraReset}</button>
          <button class="icon-btn" id="btn-match-reset" title="試合リセット">${ICONS.resetMatch}</button>
        </div>
      `;
    }

    let stateOverlayHtml = '';

    if (this.phase === 'map_edit') {
      const check = validateHalfMap(this.editingPreset);
      const hint = check.valid
        ? '手前4×8エリアをタップして本丸・施設を配置（同種タップで回転）'
        : check.reason ?? '';

      const tools: { id: MapEditTool; label: string }[] = [
        { id: 'hq', label: '本丸' },
        ...EDITABLE_FACILITY_LIST.map((t) => ({
          id: t as MapEditTool,
          label: `コスト${FACILITY_SPECS[t].cost}`,
        })),
        { id: 'erase', label: '消去' },
      ];

      stateOverlayHtml = `
        <div class="float-bottom-cluster">
          <div class="float-hint-pill">${hint}</div>
          <div class="tactics-bar">
            <div class="chip-group" style="flex-wrap:wrap;justify-content:center;">
              ${tools
                .map((tl) => {
                  const icon =
                    tl.id === 'erase'
                      ? ICONS.erase
                      : getFacilitySvg(tl.id as FacilityType);
                  return `
                    <button class="hand-pill ${
                      this.editorTool === tl.id ? 'selected' : ''
                    }" data-edit-tool="${tl.id}">
                      ${icon}
                      <span>${tl.label}</span>
                    </button>
                  `;
                })
                .join('')}
              <button class="icon-btn" id="btn-rot-right" title="90°回転">${ICONS.rotateRight}</button>
            </div>
          </div>
        </div>
      `;
    } else if (this.phase === 'placement') {
      const myUnits = this.units.filter(
        (u) => u.owner === this.activePlayer && u.alive
      );
      stateOverlayHtml = `
        <div class="float-bottom-cluster">
          <div class="float-hint-pill">自陣の空きマスをタップで初期配置調整</div>
          <div class="tactics-bar">
            <div class="chip-group">
              ${myUnits
                .map((u) => {
                  const spec = UNIT_SPECS[u.type];
                  return `
                    <button class="unit-pill p${this.activePlayer} ${
                    u.id === this.selectedUnitId ? 'selected' : ''
                  }" data-unit-id="${u.id}" style="color:${pCol.hex}">
                      ${getUnitSvg(u.type)}
                      <span class="up-lbl">${spec.name}</span>
                    </button>
                  `;
                })
                .join('')}
            </div>
            <div class="chip-group">
              <button class="icon-btn" id="btn-rot-left" title="左回転">${ICONS.rotateLeft}</button>
              <button class="float-btn primary p${this.activePlayer}" id="btn-confirm-place">
                ${ICONS.check}<span>配置決定</span>
              </button>
            </div>
          </div>
        </div>
      `;
    } else if (this.phase === 'tactics') {
      const myUnits = this.units.filter(
        (u) => u.owner === this.activePlayer && u.alive
      );
      const selUnit = myUnits.find((u) => u.id === this.selectedUnitId);
      const hasTargets =
        this.getAttackableEnemiesInMoveRange().length > 0 ||
        this.canReachAdjacentToEnemyHq();

      const hint = hasTargets
        ? '赤枠の敵または敵本丸をタップでスマッシュ画面へ'
        : '青マスへ移動して待機（タンクを味方後方に置くと吹飛を受け止める）';

      stateOverlayHtml = `
        <div class="float-bottom-cluster">
          <div class="float-hint-pill">${hint}</div>
          <div class="tactics-bar">
            <div class="chip-group">
              ${myUnits
                .map((u) => {
                  const spec = UNIT_SPECS[u.type];
                  return `
                    <button class="unit-pill p${this.activePlayer} ${
                    u.id === this.selectedUnitId ? 'selected' : ''
                  }" data-unit-id="${u.id}" style="color:${pCol.hex}">
                      ${getUnitSvg(u.type)}
                      <span class="up-lbl">${spec.name} ${spec.moveRange}</span>
                    </button>
                  `;
                })
                .join('')}
            </div>
            <div class="chip-group">
              ${
                selUnit?.type === 'sniper'
                  ? `<button class="icon-btn" id="btn-rot-right" title="射線回転">${ICONS.rotateRight}</button>`
                  : ''
              }
              <button class="float-btn" id="btn-wait-turn">
                ${ICONS.wait}<span>待機</span>
              </button>
            </div>
          </div>
        </div>
      `;
    } else if (this.phase === 'smash_aim') {
      const pct = clamp(this.timingVal01 * 100, 0, 100);
      stateOverlayHtml = `
        <div class="smash-right-hud">
          <div class="gauge-row">
            <div class="gauge-labels">
              <span class="gl-perfect">PERFECT</span>
              <span class="gl-great">GREAT</span>
              <span class="gl-good">GOOD</span>
              <span class="gl-bad">BAD</span>
            </div>
            <div class="timing-gauge-track" id="smash-timing-gauge">
              <div class="tg-zone tg-perfect"></div>
              <div class="tg-zone tg-great"></div>
              <div class="tg-zone tg-good"></div>
              <div class="tg-zone tg-bad"></div>
              <div class="timing-gauge-mask" id="timing-gauge-mask" style="height:${
                100 - pct
              }%"></div>
              <div class="timing-gauge-cursor" id="timing-gauge-cursor" style="bottom:${pct}%"></div>
            </div>
          </div>
          <button class="smash-round-btn" id="btn-smash-fire">
            ${ICONS.smash}
            <span>SMASH!</span>
          </button>
        </div>
      `;
    }

    let modalHtml = '';
    if (this.showAchievementsModal) {
      modalHtml = this.renderAchievementsModalHtml();
    } else if (this.phase === 'setup') {
      modalHtml = this.renderSetupModalHtml();
    } else if (this.phase === 'game_over' && this.winner) {
      modalHtml = this.renderGameOverModalHtml();
    }

    this.uiRoot.innerHTML = `${topLeftHtml}${topRightHtml}${stateOverlayHtml}${modalHtml}`;
    this.bindUIEvents();
  }

  private renderSetupModalHtml(): string {
    const p = this.activePlayer;
    const col = TEAM_COLORS[p];
    const draft = this.teamDrafts[p];
    const selMap = this.selectedMapIdx[p];
    const focusSpec = UNIT_SPECS[this.focusedRosterType];

    return `
      <div class="modal-backdrop">
        <div class="modal-card">
          <div class="modal-header">
            <div style="display:flex;align-items:center;gap:8px;">
              <span class="turn-pill p${p}">${col.label}</span>
              <span class="modal-title">自陣マップ＆チーム選択</span>
            </div>
          </div>

          <div class="sec-head">
            <span>自陣マップ (4×8ベース)</span>
            <button class="float-btn" id="btn-open-map-edit" style="height:32px;padding:0 10px;font-size:11px;">
              ${ICONS.editMap}<span>マップ編集</span>
            </button>
          </div>
          <div class="map-select-grid">
            ${this.savedMaps
              .map((m, idx) => {
                const cost = computeHalfMapCost(m);
                return `
                  <button class="map-slot-btn p${p} ${
                  selMap === idx ? 'selected' : ''
                }" data-map-idx="${idx}">
                    <span>${m.name}</span>
                    <span style="font-size:10px;color:var(--text-sub);">${cost}/${MAP_BUDGET_MAX}</span>
                  </button>
                `;
              })
              .join('')}
          </div>

          <div class="sec-head"><span>出撃ユニット (3体選択)</span></div>
          <div class="squad-slots">
            ${[0, 1, 2]
              .map((slotIdx) => {
                const t = draft[slotIdx];
                if (!t) {
                  return `<div class="squad-slot" data-slot-idx="${slotIdx}">SLOT ${
                    slotIdx + 1
                  }</div>`;
                }
                return `
                  <button class="squad-slot filled" data-slot-idx="${slotIdx}" style="color:${col.hex}">
                    ${getUnitSvg(t)}
                    <span>${UNIT_SPECS[t].name}</span>
                  </button>
                `;
              })
              .join('')}
          </div>

          <div class="roster-grid">
            ${UNIT_TYPE_LIST.map((t) => {
              const spec = UNIT_SPECS[t];
              return `
                <button class="roster-btn" data-add-type="${t}" style="color:${
                col.hex
              };${
                this.focusedRosterType === t
                  ? `border-color:${col.hex};background:rgba(255,255,255,0.06);`
                  : ''
              }">
                  ${getUnitSvg(t)}
                  <span class="roster-name">${spec.name}</span>
                  <span class="roster-role">${spec.roleLabel}</span>
                </button>
              `;
            }).join('')}
          </div>

          <div class="float-hint-pill" style="align-self:center;">
            ${focusSpec.name} — HP ${focusSpec.maxHp} / ${focusSpec.roleLabel}
          </div>

          <button class="float-btn primary p${p}" id="btn-confirm-setup" ${
      draft.length === 3 ? '' : 'disabled'
    }>
            ${ICONS.check}<span>${p === 1 ? 'P2準備へ進む' : 'マップを並べて配置へ'}</span>
          </button>
        </div>
      </div>
    `;
  }

  private renderGameOverModalHtml(): string {
    const w = this.winner!;
    const col = TEAM_COLORS[w];
    const save = loadSaveData();
    const reasonText =
      this.victoryReason === 'hq_destroyed' ? '敵本丸コア撃破！' : '敵部隊殲滅！';

    return `
      <div class="modal-backdrop">
        <div class="modal-card">
          <div style="text-align:center;display:flex;flex-direction:column;gap:4px;">
            <span class="turn-pill p${w}" style="align-self:center;">${col.label} WIN</span>
            <div class="modal-title" style="font-size:21px;">${reasonText}</div>
          </div>

          <div class="stat-row">
            <div class="stat-box">
              <div class="stat-val" style="color:var(--gold);">${this.matchStats.maxCombo}</div>
              <div class="stat-lbl">最大コンボ</div>
            </div>
            <div class="stat-box">
              <div class="stat-val">${this.matchStats.hqCrashHits}</div>
              <div class="stat-lbl">本丸激突</div>
            </div>
            <div class="stat-box">
              <div class="stat-val">${save.unlockedAchievements.length}/${ACHIEVEMENTS.length}</div>
              <div class="stat-lbl">実績解除</div>
            </div>
          </div>

          <div class="ach-list" style="max-height:200px;overflow-y:auto;">
            ${ACHIEVEMENTS.map((a) => {
              const unlocked = save.unlockedAchievements.includes(a.id);
              return `
                <div class="ach-item ${unlocked ? 'unlocked' : ''}">
                  <div class="ach-info">
                    <span class="ach-title">${a.title}</span>
                    <span class="ach-cond">${a.conditionText}</span>
                  </div>
                  <span class="ach-badge">${unlocked ? 'UNLOCKED' : 'LOCKED'}</span>
                </div>
              `;
            }).join('')}
          </div>

          <button class="float-btn primary p${w}" id="btn-play-again">
            ${ICONS.resetMatch}<span>もう一度対戦する</span>
          </button>
        </div>
      </div>
    `;
  }

  private renderAchievementsModalHtml(): string {
    const save = loadSaveData();
    return `
      <div class="modal-backdrop" id="ach-modal-bg">
        <div class="modal-card">
          <div class="modal-header">
            <span class="modal-title">戦績・実績データ</span>
            <button class="icon-btn" id="btn-close-ach" style="width:36px;height:36px;">${ICONS.close}</button>
          </div>

          <div class="stat-row">
            <div class="stat-box">
              <div class="stat-val" style="color:var(--gold);">${save.bestComboEver}</div>
              <div class="stat-lbl">歴代最大コンボ</div>
            </div>
            <div class="stat-box">
              <div class="stat-val">${save.totalMatches}</div>
              <div class="stat-lbl">累計試合数</div>
            </div>
            <div class="stat-box">
              <div class="stat-val">${save.totalAerialKos}</div>
              <div class="stat-lbl">累計空中撃破</div>
            </div>
          </div>

          <div class="ach-list">
            ${ACHIEVEMENTS.map((a) => {
              const unlocked = save.unlockedAchievements.includes(a.id);
              return `
                <div class="ach-item ${unlocked ? 'unlocked' : ''}">
                  <div class="ach-info">
                    <span class="ach-title">${a.title}</span>
                    <span class="ach-cond">${a.conditionText} (${a.unlockHint})</span>
                  </div>
                  <span class="ach-badge">${unlocked ? 'UNLOCKED' : 'LOCKED'}</span>
                </div>
              `;
            }).join('')}
          </div>
        </div>
      </div>
    `;
  }

  private bindUIEvents(): void {
    document.getElementById('btn-cam-reset')?.addEventListener('click', () => {
      this.scene3d.setOverviewMode(this.activePlayer);
    });

    document.getElementById('btn-match-reset')?.addEventListener('click', () => {
      this.startNewMatch();
    });

    document.getElementById('btn-achievements')?.addEventListener('click', () => {
      this.showAchievementsModal = !this.showAchievementsModal;
      this.renderUI();
    });

    document.getElementById('btn-close-ach')?.addEventListener('click', () => {
      this.showAchievementsModal = false;
      this.renderUI();
    });

    document.getElementById('ach-modal-bg')?.addEventListener('click', (e) => {
      if ((e.target as HTMLElement).id === 'ach-modal-bg') {
        this.showAchievementsModal = false;
        this.renderUI();
      }
    });

    // Setup Modal Events
    this.uiRoot.querySelectorAll<HTMLElement>('[data-map-idx]').forEach((el) => {
      el.addEventListener('click', () => {
        this.selectedMapIdx[this.activePlayer] = Number(el.dataset.mapIdx);
        this.assembleDualMaps();
        this.renderUI();
      });
    });

    document.getElementById('btn-open-map-edit')?.addEventListener('click', () => {
      this.openMapEditor();
    });

    this.uiRoot.querySelectorAll<HTMLElement>('[data-slot-idx]').forEach((el) => {
      el.addEventListener('click', () => {
        const idx = Number(el.dataset.slotIdx);
        const draft = this.teamDrafts[this.activePlayer];
        if (idx >= 0 && idx < draft.length) {
          draft.splice(idx, 1);
          this.renderUI();
        }
      });
    });

    this.uiRoot.querySelectorAll<HTMLElement>('[data-add-type]').forEach((el) => {
      el.addEventListener('click', () => {
        const t = el.dataset.addType as UnitType;
        this.focusedRosterType = t;
        const draft = this.teamDrafts[this.activePlayer];
        if (draft.length < 3) {
          draft.push(t);
        } else {
          draft[2] = t;
        }
        this.renderUI();
      });
    });

    document.getElementById('btn-confirm-setup')?.addEventListener('click', () => {
      if (this.teamDrafts[this.activePlayer].length !== 3) return;
      if (this.activePlayer === 1) {
        this.activePlayer = 2;
        this.scene3d.setOverviewMode(2);
        this.renderUI();
      } else {
        this.enterPlacementPhase(1);
      }
    });

    // Map Editor Events
    this.uiRoot.querySelectorAll<HTMLElement>('[data-edit-tool]').forEach((el) => {
      el.addEventListener('click', () => {
        this.editorTool = el.dataset.editTool as MapEditTool;
        this.syncEditorGhost();
        this.renderUI();
      });
    });

    document.getElementById('btn-save-map')?.addEventListener('click', () => {
      this.saveAndExitMapEditor();
    });

    document.getElementById('btn-cancel-map')?.addEventListener('click', () => {
      this.cancelMapEditor();
    });

    // Placement & Tactics Unit Selection
    this.uiRoot.querySelectorAll<HTMLElement>('[data-unit-id]').forEach((el) => {
      el.addEventListener('click', () => {
        const uid = el.dataset.unitId ?? null;
        if (!uid) return;
        if (this.phase === 'tactics') {
          this.selectTacticsUnit(uid);
        } else {
          this.selectedUnitId = uid;
          this.renderUI();
        }
      });
    });

    document.getElementById('btn-rot-left')?.addEventListener('click', () => {
      if (this.phase === 'placement' && this.selectedUnitId) {
        const u = this.units.find((x) => x.id === this.selectedUnitId);
        if (u) u.yaw += Math.PI / 4;
      }
    });

    document.getElementById('btn-rot-right')?.addEventListener('click', () => {
      if (this.phase === 'map_edit') {
        this.editorYaw -= Math.PI / 2;
        this.syncEditorGhost();
      } else if (this.phase === 'tactics') {
        this.destYaw -= Math.PI / 4;
      }
    });

    document.getElementById('btn-confirm-place')?.addEventListener('click', () => {
      if (this.activePlayer === 1) {
        this.enterPlacementPhase(2);
      } else {
        this.enterTacticsTurn(1);
      }
    });

    document.getElementById('btn-wait-turn')?.addEventListener('click', () => {
      this.executeWaitTurn();
    });

    document.getElementById('btn-cancel-smash')?.addEventListener('click', () => {
      this.cancelSmashToTactics();
    });

    const smashBtn = document.getElementById('btn-smash-fire');
    smashBtn?.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.fireSmashWithTiming();
    });
    smashBtn?.addEventListener('click', () => {
      this.fireSmashWithTiming();
    });

    document.getElementById('btn-play-again')?.addEventListener('click', () => {
      this.startNewMatch();
    });
  }
}

new SmashBordersGame();
