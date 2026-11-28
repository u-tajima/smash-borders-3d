import './style.css';
import {
  ACHIEVEMENTS,
  evaluateAchievements,
  loadSaveData,
} from './achievements';
import {
  BUILDABLE_FACILITY_LIST,
  cellToWorld,
  evaluateTimingGauge,
  FACILITY_SPECS,
  GRID,
  isValidCell,
  spanToWorldCenter,
  TEAM_COLORS,
  UNIT_SPECS,
  UNIT_TYPE_LIST,
} from './constants';
import { getFacilitySvg, getUnitSvg, ICONS } from './icons';
import {
  computeReachableCells,
  getAdjacentEnemies,
  getComboMultiplier,
  getFacilityCells,
  PhysicsWorld,
  TurnPhysicsContext,
} from './physics';
import { Scene3D } from './scene3d';
import {
  AchievementDef,
  FacilityState,
  FacilityType,
  GamePhase,
  GridCoord,
  MatchStats,
  PhysicsEvent,
  PlayerId,
  UnitState,
  UnitType,
} from './types';

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

class SmashBordersGame {
  private scene3d: Scene3D;
  private physics = new PhysicsWorld();

  private canvasWrap: HTMLElement;
  private popupLayer: HTMLElement;
  private uiRoot: HTMLElement;
  private hpTagEls = new Map<string, { root: HTMLElement; fill: HTMLElement }>();

  private phase: GamePhase = 'team_select';
  private activePlayer: PlayerId = 1;
  private winner: PlayerId | null = null;

  private teamDrafts: Record<PlayerId, UnitType[]> = {
    1: ['power', 'sniper', 'tricker'],
    2: ['power', 'sniper', 'tricker'],
  };
  private focusedRosterType: UnitType = 'power';

  private units: UnitState[] = [];
  private facilities: FacilityState[] = [];
  private nextEntitySeq = 1;

  // State A: Tactics (Move + Build)
  private selectedUnitId: string | null = null;
  private reachableCells: GridCoord[] = [];
  private destCol = 0;
  private destRow = 0;
  private destYaw = 0;
  private adjacentEnemies: UnitState[] = [];

  private hand: FacilityType[] = [];
  private builtThisTurn = false;
  private activeBuildHandIdx: number | null = null; // non-null when placing a cuboid ghost in State A
  private ghostCol = 2;
  private ghostRow = 3;
  private ghostYaw = Math.PI;

  // State B: Smash Screen (TPS View + Swipe Angle + Oscillating Timing Gauge)
  private targetedEnemyId: string | null = null;
  private aimOffsetRatio = 0; // -1.0 (screen left) .. +1.0 (screen right)
  private swipeStartRatio = 0;
  private timingPhase = 0; // Oscillating phase -> 0..1..0
  private timingVal01 = 0.5;
  private smashFiredLock = false;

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
      turnsPlayed: 0,
    };
  }

  private startNewMatch(): void {
    this.phase = 'team_select';
    this.activePlayer = 1;
    this.winner = null;
    this.units = [];
    this.facilities = [];
    this.selectedUnitId = null;
    this.targetedEnemyId = null;
    this.reachableCells = [];
    this.adjacentEnemies = [];
    this.activeBuildHandIdx = null;
    this.builtThisTurn = false;
    this.displayCombo = 0;
    this.hitStopRemaining = 0;
    this.postKoDelay = -1;
    this.settleGlides = [];
    this.settleTimer = -1;
    this.turnCtx = null;
    this.matchStats = this.freshMatchStats();
    this.teamDrafts = {
      1: ['power', 'sniper', 'tricker'],
      2: ['power', 'sniper', 'tricker'],
    };

    // Spawn a starter central 2x2 building cuboid at (col:3, row:3) so 3D cover exists from Turn 1!
    this.spawnStarterMapCuboids();

    this.clearUnitHpTags();
    this.scene3d.setBuildGhost(null, 0, 0, 0, true);
    this.scene3d.updateSmashAimVisuals(null);
    this.syncGridOverlays();
    this.scene3d.cameraLocked = false;
    this.scene3d.setOverviewMode(1, true);
    this.renderUI();
  }

  private spawnStarterMapCuboids(): void {
    const spec = FACILITY_SPECS.block;
    const center = spanToWorldCenter(3, 3, spec.spanCols, spec.spanRows);
    this.facilities.push({
      id: `fac_neutral_${this.nextEntitySeq++}`,
      owner: 0,
      type: 'block',
      col: 3,
      row: 3,
      spanCols: spec.spanCols,
      spanRows: spec.spanRows,
      x: center.x,
      z: center.z,
      width: spec.spanCols * GRID.cellSize,
      depth: spec.spanRows * GRID.cellSize,
      yaw: 0,
      height: spec.height,
      blocksMovement: true,
      durability: 999,
      maxDurability: 999,
      animTimer: 0,
    });
  }

  private spawnPlayerSquad(player: PlayerId, types: UnitType[]): void {
    const row = player === 1 ? 6 : 1;
    const defaultYaw = player === 1 ? Math.PI : 0;
    const startCols = [1, 4, 6];

    for (let i = 0; i < 3; i++) {
      const t = types[i];
      const spec = UNIT_SPECS[t];
      const col = startCols[i];
      const pos = cellToWorld(col, row);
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
        col,
        row,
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
    this.phase = 'placement';
    this.activePlayer = player;
    this.spawnPlayerSquad(player, this.teamDrafts[player]);
    const myUnits = this.units.filter((u) => u.owner === player && u.alive);
    this.selectedUnitId = myUnits[0]?.id ?? null;
    this.targetedEnemyId = null;
    this.reachableCells = [];
    this.adjacentEnemies = [];
    this.scene3d.updateSmashAimVisuals(null);
    this.syncGridOverlays();
    this.scene3d.setOverviewMode(player);
    this.renderUI();
  }

  /**
   * Enters State A: Tactics & Build (Overview camera) at the start of a player's turn.
   */
  private enterTacticsTurn(player: PlayerId): void {
    this.phase = 'tactics';
    this.activePlayer = player;
    this.displayCombo = 0;
    this.targetedEnemyId = null;
    this.activeBuildHandIdx = null;
    this.builtThisTurn = false;
    this.smashFiredLock = false;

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

    // Draw 3 facility cards for State A Build option (guarantee variety)
    this.hand = [
      this.randomFacility(),
      this.randomFacility(),
      this.randomFacility(),
    ];
    if (this.hand[0] === this.hand[1] && this.hand[1] === this.hand[2]) {
      const others = BUILDABLE_FACILITY_LIST.filter((t) => t !== this.hand[0]);
      this.hand[2] = others[Math.floor(Math.random() * others.length)];
    }
    this.ghostYaw = player === 1 ? Math.PI : 0;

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
    this.activeBuildHandIdx = null;
    this.scene3d.setBuildGhost(null, 0, 0, 0, true);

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

  /**
   * Transitions from State A (Tactics) -> State B (TPS Smash Screen)!
   */
  private enterSmashAimState(enemyId: string): void {
    const attacker = this.units.find(
      (u) => u.id === this.selectedUnitId && u.alive
    );
    const enemy = this.units.find((e) => e.id === enemyId && e.alive);
    if (!attacker || !enemy) return;

    this.activeBuildHandIdx = null;
    this.scene3d.setBuildGhost(null, 0, 0, 0, true);

    this.phase = 'smash_aim';
    this.targetedEnemyId = enemy.id;
    this.aimOffsetRatio = 0;
    this.timingPhase = 0;
    this.timingVal01 = 0.2;
    this.smashFiredLock = false;

    const destPos = cellToWorld(this.destCol, this.destRow);
    this.destYaw = Math.atan2(enemy.x - destPos.x, enemy.z - destPos.z);

    this.syncGridOverlays();
    this.refreshSmashStateBVisuals();
    this.renderUI();
  }

  /**
   * Cancels State B (Smash Screen) -> returns cleanly to State A (Tactics Overview)!
   */
  private cancelSmashToTactics(): void {
    if (this.phase !== 'smash_aim') return;
    this.phase = 'tactics';
    this.targetedEnemyId = null;
    this.scene3d.updateSmashAimVisuals(null);
    this.scene3d.setOverviewMode();
    this.syncGridOverlays();
    this.renderUI();
  }

  private computeSmashAimAngles(): {
    baseYaw: number;
    fanHalfAngle: number;
    aimYaw: number;
  } | null {
    const attacker = this.units.find(
      (u) => u.id === this.selectedUnitId && u.alive
    );
    const enemy = this.units.find(
      (u) => u.id === this.targetedEnemyId && u.alive
    );
    if (!attacker || !enemy) return null;

    const destPos = cellToWorld(this.destCol, this.destRow);
    const baseYaw = Math.atan2(enemy.x - destPos.x, enemy.z - destPos.z);
    const fanHalfAngle = UNIT_SPECS[attacker.type].smashFanHalfAngle;

    // In TPS behind-attacker view, looking along baseYaw:
    // +X_right on screen corresponds to clockwise yaw (-yaw), so subtracting makes +aimOffsetRatio go RIGHT on screen!
    const aimYaw =
      baseYaw - clamp(this.aimOffsetRatio, -1, 1) * fanHalfAngle;

    return { baseYaw, fanHalfAngle, aimYaw };
  }

  private refreshSmashStateBVisuals(): void {
    if (this.phase !== 'smash_aim' || !this.selectedUnitId || !this.targetedEnemyId) {
      this.scene3d.updateSmashAimVisuals(null);
      return;
    }

    const attacker = this.units.find(
      (u) => u.id === this.selectedUnitId && u.alive
    );
    const enemy = this.units.find(
      (u) => u.id === this.targetedEnemyId && u.alive
    );
    const angles = this.computeSmashAimAngles();
    if (!attacker || !enemy || !angles) {
      this.scene3d.updateSmashAimVisuals(null);
      return;
    }

    const destPos = cellToWorld(this.destCol, this.destRow);
    this.destYaw = angles.aimYaw;

    // Update TPS camera behind attacker looking across enemy toward 3D cuboids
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

    this.scene3d.updateSmashAimVisuals({
      enemyPos: { x: enemy.x, y: 0, z: enemy.z },
      baseYaw: angles.baseYaw,
      fanHalfAngle: angles.fanHalfAngle,
      traj,
    });
  }

  /**
   * Fires SMASH! using the oscillating timing gauge -> transitions from State B -> State C (Physics)!
   */
  private fireSmashWithTiming(): void {
    if (this.phase !== 'smash_aim' || this.smashFiredLock) return;
    this.smashFiredLock = true;

    const attacker = this.units.find(
      (u) => u.id === this.selectedUnitId && u.alive
    );
    const enemy = this.units.find(
      (u) => u.id === this.targetedEnemyId && u.alive
    );
    const angles = this.computeSmashAimAngles();
    if (!attacker || !enemy || !angles) return;

    const timing = evaluateTimingGauge(this.timingVal01);

    // Commit attacker's move to destination grid cell center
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

    this.reachableCells = [];
    this.adjacentEnemies = [];
    this.targetedEnemyId = null;
    this.scene3d.cameraLocked = false;
    this.scene3d.updateSmashAimVisuals(null);
    this.scene3d.setOverviewMode(this.activePlayer);
    this.syncGridOverlays();

    const initEvents = this.physics.initiateSmash(
      attacker,
      enemy,
      angles.aimYaw,
      timing,
      this.turnCtx,
      false
    );
    this.handlePhysicsEvents(initEvents);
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

  /**
   * Computes all enemies reachable by moving to any cell in reachableCells + attacking adjacent!
   */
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
    const attackable =
      this.phase === 'tactics' && this.activeBuildHandIdx === null
        ? this.getAttackableEnemiesInMoveRange()
        : [];

    this.scene3d.updateGridHighlights(
      {
        placementPlayer: this.phase === 'placement' ? this.activePlayer : null,
        reachableCells:
          this.phase === 'tactics' && this.activeBuildHandIdx === null
            ? this.reachableCells
            : [],
        destCell:
          this.phase === 'tactics' &&
          this.activeBuildHandIdx === null &&
          this.selectedUnitId
            ? { col: this.destCol, row: this.destRow }
            : null,
        adjacentEnemyCells: attackable.map((e) => ({ col: e.col, row: e.row })),
        targetedEnemyCell:
          this.phase === 'smash_aim' && this.targetedEnemyId
            ? (() => {
                const t = this.units.find((u) => u.id === this.targetedEnemyId);
                return t ? { col: t.col, row: t.row } : null;
              })()
            : null,
      },
      this.activePlayer
    );
  }

  private randomFacility(): FacilityType {
    return BUILDABLE_FACILITY_LIST[
      Math.floor(Math.random() * BUILDABLE_FACILITY_LIST.length)
    ];
  }

  private isCuboidPlacementValid(
    type: FacilityType,
    col: number,
    row: number
  ): boolean {
    const spec = FACILITY_SPECS[type];
    if (
      col < 0 ||
      row < 0 ||
      col + spec.spanCols > GRID.cols ||
      row + spec.spanRows > GRID.rows
    ) {
      return false;
    }

    const cells = getFacilityCells({
      col,
      row,
      spanCols: spec.spanCols,
      spanRows: spec.spanRows,
    });

    for (const c of cells) {
      if (!isValidCell(c.col, c.row)) return false;
      // Check current unit positions (and preview destination of selected unit)
      for (const u of this.units) {
        if (!u.alive) continue;
        // Never build on a unit's real cell, nor on the selected unit's preview destination
        if (u.col === c.col && u.row === c.row) return false;
        if (
          u.id === this.selectedUnitId &&
          this.destCol === c.col &&
          this.destRow === c.row
        ) {
          return false;
        }
      }
      for (const f of this.facilities) {
        if (f.durability <= 0) continue;
        for (const fc of getFacilityCells(f)) {
          if (fc.col === c.col && fc.row === c.row) return false;
        }
      }
    }
    return true;
  }

  private findNearestValidBuildSpot(type: FacilityType): GridCoord {
    const spec = FACILITY_SPECS[type];
    const prefCol = 2;
    const prefRow = this.activePlayer === 1 ? 4 : 2;
    let best: GridCoord = { col: prefCol, row: prefRow };
    let bestD = Infinity;

    for (let r = 0; r <= GRID.rows - spec.spanRows; r++) {
      for (let c = 0; c <= GRID.cols - spec.spanCols; c++) {
        if (!this.isCuboidPlacementValid(type, c, r)) continue;
        const d = Math.hypot(c - prefCol, r - prefRow);
        if (d < bestD) {
          bestD = d;
          best = { col: c, row: r };
        }
      }
    }
    return best;
  }

  private toggleBuildCard(idx: number): void {
    if (this.phase !== 'tactics' || this.builtThisTurn) return;
    if (this.activeBuildHandIdx === idx) {
      this.activeBuildHandIdx = null;
      this.scene3d.setBuildGhost(null, 0, 0, 0, true);
      this.syncGridOverlays();
      this.renderUI();
      return;
    }

    this.activeBuildHandIdx = idx;
    const type = this.hand[idx];
    const spec = FACILITY_SPECS[type];
    this.ghostCol = clamp(this.ghostCol, 0, GRID.cols - spec.spanCols);
    this.ghostRow = clamp(this.ghostRow, 0, GRID.rows - spec.spanRows);
    if (!this.isCuboidPlacementValid(type, this.ghostCol, this.ghostRow)) {
      const spot = this.findNearestValidBuildSpot(type);
      this.ghostCol = spot.col;
      this.ghostRow = spot.row;
    }
    this.syncBuildGhost();
    this.syncGridOverlays();
    this.renderUI();
  }

  private syncBuildGhost(): void {
    if (this.phase !== 'tactics' || this.activeBuildHandIdx === null) {
      this.scene3d.setBuildGhost(null, 0, 0, 0, true);
      return;
    }
    const type = this.hand[this.activeBuildHandIdx];
    const spec = FACILITY_SPECS[type];
    this.ghostCol = clamp(this.ghostCol, 0, GRID.cols - spec.spanCols);
    this.ghostRow = clamp(this.ghostRow, 0, GRID.rows - spec.spanRows);
    const valid = this.isCuboidPlacementValid(type, this.ghostCol, this.ghostRow);
    this.scene3d.setBuildGhost(
      type,
      this.ghostCol,
      this.ghostRow,
      this.ghostYaw,
      valid
    );
  }

  private confirmCuboidBuild(): void {
    if (
      this.phase !== 'tactics' ||
      this.builtThisTurn ||
      this.activeBuildHandIdx === null
    ) {
      return;
    }
    const type = this.hand[this.activeBuildHandIdx];
    if (!this.isCuboidPlacementValid(type, this.ghostCol, this.ghostRow)) {
      return;
    }

    const spec = FACILITY_SPECS[type];
    const maxDur = type === 'spike' ? 2 : 999;
    const center = spanToWorldCenter(
      this.ghostCol,
      this.ghostRow,
      spec.spanCols,
      spec.spanRows
    );

    const fac: FacilityState = {
      id: `fac_${this.nextEntitySeq++}`,
      owner: this.activePlayer,
      type,
      col: this.ghostCol,
      row: this.ghostRow,
      spanCols: spec.spanCols,
      spanRows: spec.spanRows,
      x: center.x,
      z: center.z,
      width: spec.spanCols * GRID.cellSize,
      depth: spec.spanRows * GRID.cellSize,
      yaw: this.ghostYaw,
      height: spec.height,
      blocksMovement: spec.blocksMovement,
      durability: maxDur,
      maxDurability: maxDur,
      animTimer: 0.25,
    };
    this.facilities.push(fac);
    this.builtThisTurn = true;
    this.activeBuildHandIdx = null;
    this.scene3d.setBuildGhost(null, 0, 0, 0, true);

    // Recompute reachable cells around the newly placed cuboid
    const curUnit = this.units.find(
      (u) => u.id === this.selectedUnitId && u.alive
    );
    if (curUnit) {
      this.reachableCells = computeReachableCells(
        curUnit,
        this.units,
        this.facilities
      );
      const stillReachable = this.reachableCells.some(
        (rc) => rc.col === this.destCol && rc.row === this.destRow
      );
      if (!stillReachable) {
        this.destCol = curUnit.col;
        this.destRow = curUnit.row;
      }
      this.adjacentEnemies = getAdjacentEnemies(
        this.destCol,
        this.destRow,
        this.activePlayer,
        this.units
      );
    }

    this.syncGridOverlays();
    this.renderUI();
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

      // State B: Horizontal swipe anywhere on screen adjusts smash angle within fan!
      if (this.phase === 'smash_aim') {
        const spanPx = Math.max(150, Math.min(window.innerWidth, 480) * 0.42);
        const totalDx = e.clientX - this.pointerStartX;
        this.aimOffsetRatio = clamp(
          this.swipeStartRatio + totalDx / spanPx,
          -1,
          1
        );
        this.refreshSmashStateBVisuals();
        return;
      }

      // State A / Placement / Physics: Orbit overview camera on drag
      if (this.pointerMovedDist >= 6) {
        this.scene3d.orbitBy(dx, dy);
      }
    });

    const onEnd = (e: PointerEvent) => {
      if (!this.activePointers.has(e.pointerId)) return;
      this.activePointers.delete(e.pointerId);

      // Re-anchor swipe origin to the remaining finger to avoid aim-angle jumps after a pinch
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
        this.activePlayer === 1 ? GRID.p1Rows : GRID.p2Rows;
      if (!validRows.includes(row)) return;

      const occupied = this.units.some(
        (u) => u.alive && u.col === col && u.row === row
      );
      if (occupied) return;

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
      // Build ghost positioning sub-mode
      if (this.activeBuildHandIdx !== null) {
        const type = this.hand[this.activeBuildHandIdx];
        const spec = FACILITY_SPECS[type];
        this.ghostCol = clamp(col, 0, GRID.cols - spec.spanCols);
        this.ghostRow = clamp(row, 0, GRID.rows - spec.spanRows);
        this.syncBuildGhost();
        this.renderUI();
        return;
      }

      // 1. Tap an enemy already adjacent to (destCol, destRow) -> Enter State B (Smash Screen)!
      const adjEnemy = this.adjacentEnemies.find(
        (e) => e.col === col && e.row === row
      );
      if (adjEnemy) {
        this.enterSmashAimState(adjEnemy.id);
        return;
      }

      // 2. Tap another friendly unit -> Switch active unit!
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

      // 3. Tap a reachable move square -> Move unit there in State A!
      const isReachable = this.reachableCells.some(
        (rc) => rc.col === col && rc.row === row
      );
      if (isReachable) {
        this.setTacticsDestination(col, row);
        return;
      }

      // 4. Tap an attackable enemy within (moveRange + 1) -> Move to nearest adjacent cell & enter State B!
      const tappedEnemy = this.units.find(
        (u) =>
          u.alive &&
          u.owner !== this.activePlayer &&
          u.col === col &&
          u.row === row
      );
      const curUnit = this.units.find(
        (u) => u.id === this.selectedUnitId && u.alive
      );
      if (tappedEnemy && curUnit) {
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
          this.enterSmashAimState(tappedEnemy.id);
        }
      }
    }
  }

  private tick(dt: number): void {
    // State B: Oscillate the vertical Timing Gauge smoothly up and down!
    if (this.phase === 'smash_aim' && !this.smashFiredLock) {
      this.timingPhase += dt * 1.72;
      // Triangle wave 0 -> 1 -> 0
      const mod = this.timingPhase % 2;
      this.timingVal01 = mod <= 1 ? mod : 2 - mod;
      this.updateTimingGaugeDOM();
    }

    // State C: Physics & Chain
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

        const p1Alive = this.units.some((u) => u.owner === 1 && u.alive);
        const p2Alive = this.units.some((u) => u.owner === 2 && u.alive);

        if (!p1Alive || !p2Alive) {
          if (this.postKoDelay < 0) {
            this.postKoDelay = 0.65;
          } else {
            this.postKoDelay -= dt;
            if (this.postKoDelay <= 0) {
              this.physics.settleFlyingUnitsToGrid(
                this.units,
                this.facilities,
                true
              );
              this.finishMatch(!p2Alive ? 1 : 2);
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

    this.scene3d.syncAndRender(
      dt,
      this.units,
      this.facilities,
      this.activePlayer,
      this.selectedUnitId,
      this.targetedEnemyId,
      previewDest,
      this.phase
    );
    this.syncUnitHpTags(previewDest);
  }

  private updateTimingGaugeDOM(): void {
    const mask = document.getElementById('timing-gauge-mask');
    const cursor = document.getElementById('timing-gauge-cursor');
    const pct = clamp(this.timingVal01 * 100, 0, 100);
    if (mask) {
      mask.style.height = `${100 - pct}%`;
    }
    if (cursor) {
      cursor.style.bottom = `${pct}%`;
    }
  }

  private handlePhysicsEvents(events: PhysicsEvent[]): void {
    if (!this.turnCtx || events.length === 0) return;

    let comboChanged = false;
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

    if (comboChanged) {
      this.updateComboBannerDOM();
    }
  }

  private finishMatch(winner: PlayerId): void {
    this.winner = winner;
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
    setTimeout(() => div.remove(), 860);
  }

  private clearUnitHpTags(): void {
    for (const item of this.hpTagEls.values()) {
      item.root.remove();
    }
    this.hpTagEls.clear();
  }

  private syncUnitHpTags(
    previewDest: { unitId: string; col: number; row: number } | null
  ): void {
    const liveIds = new Set<string>();
    const attackableIds = new Set<string>(
      this.phase === 'tactics' && this.activeBuildHandIdx === null
        ? this.getAttackableEnemiesInMoveRange().map((e) => e.id)
        : []
    );
    for (const u of this.units) {
      if (!u.alive) continue;
      liveIds.add(u.id);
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
          if (
            target &&
            this.phase === 'tactics' &&
            this.activeBuildHandIdx === null
          ) {
            this.handleGridTap(target.col, target.row);
          }
        });
        this.popupLayer.appendChild(root);
        tag = { root, fill };
        this.hpTagEls.set(u.id, tag);
      }

      // Attackable enemies expose their HP tag as an enlarged tap target for State A -> State B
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
      if (scr.visible && this.phase !== 'team_select') {
        tag.root.style.display = 'flex';
        tag.root.style.left = `${scr.x}px`;
        tag.root.style.top = `${scr.y}px`;
        const pct = clamp((u.hp / u.maxHp) * 100, 0, 100);
        tag.fill.style.width = `${pct}%`;
      } else {
        tag.root.style.display = 'none';
      }
    }

    for (const [id, tag] of this.hpTagEls.entries()) {
      if (!liveIds.has(id)) {
        tag.root.remove();
        this.hpTagEls.delete(id);
      }
    }
  }

  private pushAchievementToasts(list: AchievementDef[]): void {
    for (const a of list) {
      this.toasts.push(a);
    }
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
      case 'team_select':
        return 'チーム編成';
      case 'placement':
        return '初期配置';
      case 'tactics':
        return this.activeBuildHandIdx !== null ? '施設ビルド' : '移動・ビルド';
      case 'smash_aim':
        return '左右スワイプで方向調整';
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

  private renderUI(): void {
    const pCol = TEAM_COLORS[this.activePlayer];
    const mult = getComboMultiplier(this.displayCombo).toFixed(2);

    const topLeftHtml = `
      <div class="float-top-left">
        <div class="turn-badge">
          <span class="turn-pill p${this.activePlayer}">${pCol.label}</span>
          <span class="phase-label">${this.getPhaseTitle()}</span>
        </div>
        <div id="combo-banner" class="combo-banner ${
          this.displayCombo >= 1 ? 'active' : ''
        }">
          <span class="combo-num">${this.displayCombo}</span>
          <span class="combo-word">COMBO</span>
          <span class="combo-mult">x${mult}</span>
        </div>
      </div>
    `;

    // Top-right: In State B ('smash_aim'), show prominent Cancel button to return to State A!
    const topRightHtml =
      this.phase === 'smash_aim'
        ? `
          <div class="float-top-right">
            <button class="cancel-smash-btn" id="btn-cancel-smash">
              ${ICONS.close}<span>キャンセル</span>
            </button>
          </div>
        `
        : `
          <div class="float-top-right">
            <button class="icon-btn" id="btn-achievements" title="実績一覧">${ICONS.trophy}</button>
            <button class="icon-btn" id="btn-cam-reset" title="視点リセット">${ICONS.cameraReset}</button>
            <button class="icon-btn" id="btn-match-reset" title="試合リセット">${ICONS.resetMatch}</button>
          </div>
        `;

    let stateOverlayHtml = '';

    if (this.phase === 'placement') {
      const myUnits = this.units.filter(
        (u) => u.owner === this.activePlayer && u.alive
      );
      stateOverlayHtml = `
        <div class="float-bottom-cluster">
          <div class="float-hint-pill">自陣2行のマスをタップで配置</div>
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
      // State A: Bird's-eye Tactics & Cuboid Build!
      const myUnits = this.units.filter(
        (u) => u.owner === this.activePlayer && u.alive
      );
      const selUnit = myUnits.find((u) => u.id === this.selectedUnitId);

      if (this.activeBuildHandIdx !== null) {
        const type = this.hand[this.activeBuildHandIdx];
        const spec = FACILITY_SPECS[type];
        const valid = this.isCuboidPlacementValid(
          type,
          this.ghostCol,
          this.ghostRow
        );
        stateOverlayHtml = `
          <div class="float-bottom-cluster">
            <div class="float-hint-pill">${spec.name} — ${spec.shortDesc}</div>
            <div class="tactics-bar">
              <div class="chip-group">
                ${this.hand
                  .map((t, idx) => {
                    const fs = FACILITY_SPECS[t];
                    return `
                      <button class="hand-pill ${
                        idx === this.activeBuildHandIdx ? 'selected' : ''
                      }" data-hand-idx="${idx}">
                        ${getFacilitySvg(t)}
                        <span>${fs.spanCols}×${fs.spanRows}</span>
                      </button>
                    `;
                  })
                  .join('')}
              </div>
              <div class="chip-group">
                <button class="icon-btn" id="btn-rot-right" title="90°回転">${ICONS.rotateRight}</button>
                <button class="icon-btn" id="btn-close-build" title="ビルド閉じる">${ICONS.close}</button>
                <button class="float-btn primary p${
                  this.activePlayer
                }" id="btn-confirm-build" ${valid ? '' : 'disabled'}>
                  ${ICONS.check}<span>設置</span>
                </button>
              </div>
            </div>
          </div>
        `;
      } else {
        const attackableCount = this.getAttackableEnemiesInMoveRange().length;
        const hint =
          attackableCount > 0
            ? '赤枠の敵をタップでスマッシュ画面へ'
            : '青マスへ移動 / 手札タップで施設設置';

        const handGroupHtml = !this.builtThisTurn
          ? `
            <div class="chip-group">
              ${this.hand
                .map((t, idx) => {
                  const fs = FACILITY_SPECS[t];
                  return `
                    <button class="hand-pill" data-hand-idx="${idx}" title="${fs.name}">
                      ${getFacilitySvg(t)}
                      <span>${fs.spanCols}×${fs.spanRows}</span>
                    </button>
                  `;
                })
                .join('')}
            </div>
          `
          : '';

        stateOverlayHtml = `
          <div class="float-bottom-cluster">
            <div class="float-hint-pill">${hint}</div>
            ${handGroupHtml}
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
                        <span class="up-lbl">${spec.moveRange}マス</span>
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
      }
    } else if (this.phase === 'smash_aim') {
      // State B: TPS Smash Screen — Right-edge Oscillating Timing Gauge + Round SMASH! Button!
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
    } else if (this.phase === 'team_select') {
      modalHtml = this.renderTeamSelectModalHtml();
    } else if (this.phase === 'game_over' && this.winner) {
      modalHtml = this.renderGameOverModalHtml();
    }

    this.uiRoot.innerHTML = `${topLeftHtml}${topRightHtml}${stateOverlayHtml}${modalHtml}`;
    this.bindUIEvents();
  }

  private renderTeamSelectModalHtml(): string {
    const p = this.activePlayer;
    const col = TEAM_COLORS[p];
    const draft = this.teamDrafts[p];
    const focusSpec = UNIT_SPECS[this.focusedRosterType];

    return `
      <div class="modal-backdrop">
        <div class="modal-card">
          <div class="modal-header">
            <div style="display:flex;align-items:center;gap:8px;">
              <span class="turn-pill p${p}">${col.label}</span>
              <span class="modal-title">チーム編成 (3体選択)</span>
            </div>
          </div>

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

          <button class="float-btn primary p${p}" id="btn-confirm-team" ${
      draft.length === 3 ? '' : 'disabled'
    }>
            ${ICONS.check}<span>${p === 1 ? 'P2編成へ進む' : '初期配置へ進む'}</span>
          </button>
        </div>
      </div>
    `;
  }

  private renderGameOverModalHtml(): string {
    const w = this.winner!;
    const col = TEAM_COLORS[w];
    const save = loadSaveData();

    return `
      <div class="modal-backdrop">
        <div class="modal-card">
          <div style="text-align:center;display:flex;flex-direction:column;gap:4px;">
            <span class="turn-pill p${w}" style="align-self:center;">${col.label} WIN</span>
            <div class="modal-title" style="font-size:22px;">VICTORY</div>
          </div>

          <div class="stat-row">
            <div class="stat-box">
              <div class="stat-val" style="color:var(--gold);">${this.matchStats.maxCombo}</div>
              <div class="stat-lbl">最大コンボ</div>
            </div>
            <div class="stat-box">
              <div class="stat-val">${this.matchStats.aerialKos}</div>
              <div class="stat-lbl">空中撃破</div>
            </div>
            <div class="stat-box">
              <div class="stat-val">${save.unlockedAchievements.length}/${ACHIEVEMENTS.length}</div>
              <div class="stat-lbl">実績解除</div>
            </div>
          </div>

          <div class="ach-list" style="max-height:210px;overflow-y:auto;">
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

    document.getElementById('btn-confirm-team')?.addEventListener('click', () => {
      if (this.teamDrafts[this.activePlayer].length !== 3) return;
      if (this.activePlayer === 1) {
        this.activePlayer = 2;
        this.renderUI();
      } else {
        this.enterPlacementPhase(1);
      }
    });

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

    this.uiRoot.querySelectorAll<HTMLElement>('[data-hand-idx]').forEach((el) => {
      el.addEventListener('click', () => {
        this.toggleBuildCard(Number(el.dataset.handIdx));
      });
    });

    document.getElementById('btn-close-build')?.addEventListener('click', () => {
      this.activeBuildHandIdx = null;
      this.scene3d.setBuildGhost(null, 0, 0, 0, true);
      this.syncGridOverlays();
      this.renderUI();
    });

    document.getElementById('btn-rot-left')?.addEventListener('click', () => {
      if (this.phase === 'placement' && this.selectedUnitId) {
        const u = this.units.find((x) => x.id === this.selectedUnitId);
        if (u) u.yaw += Math.PI / 4;
      }
    });

    document.getElementById('btn-rot-right')?.addEventListener('click', () => {
      if (this.phase === 'tactics') {
        if (this.activeBuildHandIdx !== null) {
          // 90-degree rotation keeps cuboids 100% flush with grid cells!
          this.ghostYaw -= Math.PI / 2;
          this.syncBuildGhost();
        } else {
          this.destYaw -= Math.PI / 4;
        }
      }
    });

    document.getElementById('btn-confirm-place')?.addEventListener('click', () => {
      if (this.activePlayer === 1) {
        this.enterPlacementPhase(2);
      } else {
        this.enterTacticsTurn(1);
      }
    });

    document.getElementById('btn-confirm-build')?.addEventListener('click', () => {
      this.confirmCuboidBuild();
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
