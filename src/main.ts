import './style.css';
import {
  ACHIEVEMENTS,
  evaluateAchievements,
  loadSaveData,
} from './achievements';
import {
  cellToWorld,
  FACILITY_SPECS,
  FACILITY_TYPE_LIST,
  GRID,
  isValidCell,
  TEAM_COLORS,
  UNIT_SPECS,
  UNIT_TYPE_LIST,
} from './constants';
import { getFacilitySvg, getUnitSvg, ICONS } from './icons';
import {
  computeReachableCells,
  getAdjacentEnemies,
  getComboMultiplier,
  normalizeAngleDiff,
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

  // Selection & Grid Action State
  private selectedUnitId: string | null = null;
  private reachableCells: GridCoord[] = [];
  private destCol = 0;
  private destRow = 0;
  private destYaw = 0;
  private adjacentEnemies: UnitState[] = [];
  private targetedEnemyId: string | null = null;
  private aimOffsetRatio = 0; // -1.0 .. +1.0 inside [-smashFanHalfAngle .. +smashFanHalfAngle]

  // Build State (1x1 grid cell)
  private hand: FacilityType[] = [];
  private selectedHandIdx = 0;
  private ghostCol = 3;
  private ghostRow = 3;
  private ghostYaw = Math.PI;

  // Physics Turn State
  private turnCtx: TurnPhysicsContext | null = null;
  private displayCombo = 0;
  private hitStopRemaining = 0;
  private postKoDelay = -1;
  private settleGlides: {
    unit: UnitState;
    fromX: number;
    fromZ: number;
    toX: number;
    toZ: number;
  }[] = [];
  private settleTimer = -1;

  // Match Stats & Modals
  private matchStats: MatchStats = this.freshMatchStats();
  private showAchievementsModal = false;
  private toasts: AchievementDef[] = [];

  // Pointer / Touch State
  private activePointers = new Map<number, { x: number; y: number }>();
  private lastPinchDist = 0;
  private dragMode: 'none' | 'orbit' | 'aim_fan' = 'none';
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

    this.clearUnitHpTags();
    this.scene3d.setBuildGhost(null, 0, 0, 0, true);
    this.scene3d.updateSmashAimVisuals(null);
    this.syncGridOverlays();
    this.scene3d.cameraLocked = false;
    this.scene3d.resetCameraForPlayer(1, true);
    this.renderUI();
  }

  private spawnPlayerSquad(player: PlayerId, types: UnitType[]): void {
    const row = player === 1 ? 6 : 1;
    const defaultYaw = player === 1 ? Math.PI : 0;
    const startCols = [1, 3, 6];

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
    this.scene3d.resetCameraForPlayer(player);
    this.renderUI();
  }

  private enterBuildPhase(player: PlayerId): void {
    this.phase = 'build';
    this.activePlayer = player;
    this.displayCombo = 0;
    this.selectedUnitId = null;
    this.targetedEnemyId = null;
    this.reachableCells = [];
    this.adjacentEnemies = [];

    this.scene3d.updateSmashAimVisuals(null);
    this.scene3d.resetCameraForPlayer(player);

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

    this.hand = [
      this.randomFacility(),
      this.randomFacility(),
      this.randomFacility(),
    ];
    if (this.hand[0] === this.hand[1] && this.hand[1] === this.hand[2]) {
      const others = FACILITY_TYPE_LIST.filter((t) => t !== this.hand[0]);
      this.hand[2] = others[Math.floor(Math.random() * others.length)];
    }
    this.selectedHandIdx = 0;
    this.ghostYaw = player === 1 ? Math.PI : 0;

    const spot = this.findNearestValidBuildCell(player === 1 ? 4 : 3, 4);
    this.ghostCol = spot.col;
    this.ghostRow = spot.row;

    this.syncBuildGhost();
    this.syncGridOverlays();
    this.renderUI();
  }

  private enterActionPhase(): void {
    this.phase = 'action';
    this.scene3d.setBuildGhost(null, 0, 0, 0, true);
    const livingAllies = this.units.filter(
      (u) => u.owner === this.activePlayer && u.alive
    );
    const first = livingAllies[0] ?? null;
    if (first) {
      this.selectActionUnit(first.id);
    } else {
      this.renderUI();
    }
  }

  private selectActionUnit(unitId: string): void {
    const unit = this.units.find((u) => u.id === unitId && u.alive);
    if (!unit) return;
    this.selectedUnitId = unit.id;
    this.reachableCells = computeReachableCells(
      unit,
      this.units,
      this.facilities
    );
    this.setActionDestination(unit.col, unit.row, unit.yaw);
  }

  private setActionDestination(col: number, row: number, preferredYaw?: number): void {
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

    if (this.adjacentEnemies.length > 0) {
      const keepPrev = this.adjacentEnemies.find(
        (e) => e.id === this.targetedEnemyId
      );
      const target = keepPrev ?? this.adjacentEnemies[0];
      this.setTargetEnemy(target.id);
    } else {
      this.targetedEnemyId = null;
      this.aimOffsetRatio = 0;
      this.scene3d.updateSmashAimVisuals(null);
      this.syncGridOverlays();
      this.renderUI();
    }
  }

  private setTargetEnemy(enemyId: string): void {
    const attacker = this.units.find(
      (u) => u.id === this.selectedUnitId && u.alive
    );
    const enemy = this.adjacentEnemies.find((e) => e.id === enemyId);
    if (!attacker || !enemy) return;

    this.targetedEnemyId = enemy.id;
    this.aimOffsetRatio = 0;

    const destPos = cellToWorld(this.destCol, this.destRow);
    this.destYaw = Math.atan2(enemy.x - destPos.x, enemy.z - destPos.z);

    this.refreshSmashAimVisuals();
    this.syncGridOverlays();
    this.renderUI();
  }

  private getScreenRightYawSign(baseYaw: number): number {
    const camPos = this.scene3d.camera.position;
    const camTheta = Math.atan2(camPos.x, camPos.z);
    // Ensures positive aimOffsetRatio (+right on slider) ALWAYS sweeps the dotted line RIGHT on screen!
    return Math.cos(baseYaw - camTheta) >= 0 ? 1 : -1;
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
    const sign = this.getScreenRightYawSign(baseYaw);
    const aimYaw =
      baseYaw + sign * clamp(this.aimOffsetRatio, -1, 1) * fanHalfAngle;

    return { baseYaw, fanHalfAngle, aimYaw };
  }

  private refreshSmashAimVisuals(): void {
    if (this.phase !== 'action' || !this.selectedUnitId || !this.targetedEnemyId) {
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

  private executeSmash(): void {
    if (this.phase !== 'action') return;
    const attacker = this.units.find(
      (u) => u.id === this.selectedUnitId && u.alive
    );
    const enemy = this.units.find(
      (u) => u.id === this.targetedEnemyId && u.alive
    );
    const angles = this.computeSmashAimAngles();
    if (!attacker || !enemy || !angles) return;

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
    this.syncGridOverlays();

    const initEvents = this.physics.initiateSmash(
      attacker,
      enemy,
      angles.aimYaw,
      this.turnCtx
    );
    this.handlePhysicsEvents(initEvents);
    this.renderUI();
  }

  private executeMoveWait(): void {
    if (this.phase !== 'action') return;
    const attacker = this.units.find(
      (u) => u.id === this.selectedUnitId && u.alive
    );
    if (!attacker) return;

    attacker.col = this.destCol;
    attacker.row = this.destRow;
    const pos = cellToWorld(attacker.col, attacker.row);
    attacker.x = pos.x;
    attacker.y = 0;
    attacker.z = pos.z;
    attacker.yaw = this.destYaw;

    this.matchStats.turnsPlayed += 1;
    const nextPlayer: PlayerId = this.activePlayer === 1 ? 2 : 1;
    this.enterBuildPhase(nextPlayer);
  }

  private syncGridOverlays(): void {
    this.scene3d.updateGridHighlights(
      {
        placementPlayer: this.phase === 'placement' ? this.activePlayer : null,
        reachableCells: this.phase === 'action' ? this.reachableCells : [],
        destCell:
          this.phase === 'action' && this.selectedUnitId
            ? { col: this.destCol, row: this.destRow }
            : null,
        adjacentEnemyCells:
          this.phase === 'action'
            ? this.adjacentEnemies.map((e) => ({ col: e.col, row: e.row }))
            : [],
        targetedEnemyCell:
          this.phase === 'action' && this.targetedEnemyId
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
    return FACILITY_TYPE_LIST[
      Math.floor(Math.random() * FACILITY_TYPE_LIST.length)
    ];
  }

  private isCellEmptyForBuild(col: number, row: number): boolean {
    if (!isValidCell(col, row)) return false;
    for (const u of this.units) {
      if (u.alive && u.col === col && u.row === row) return false;
    }
    for (const f of this.facilities) {
      if (f.durability > 0 && f.col === col && f.row === row) return false;
    }
    return true;
  }

  private findNearestValidBuildCell(prefRow: number, prefCol: number): GridCoord {
    if (this.isCellEmptyForBuild(prefCol, prefRow)) {
      return { col: prefCol, row: prefRow };
    }
    let best: GridCoord = { col: prefCol, row: prefRow };
    let bestD = Infinity;
    for (let r = 0; r < GRID.rows; r++) {
      for (let c = 0; c < GRID.cols; c++) {
        if (!this.isCellEmptyForBuild(c, r)) continue;
        const d = Math.hypot(c - prefCol, r - prefRow);
        if (d < bestD) {
          bestD = d;
          best = { col: c, row: r };
        }
      }
    }
    return best;
  }

  private syncBuildGhost(): void {
    if (this.phase !== 'build') {
      this.scene3d.setBuildGhost(null, 0, 0, 0, true);
      return;
    }
    const type = this.hand[this.selectedHandIdx];
    const valid = this.isCellEmptyForBuild(this.ghostCol, this.ghostRow);
    this.scene3d.setBuildGhost(
      type,
      this.ghostCol,
      this.ghostRow,
      this.ghostYaw,
      valid
    );
  }

  private confirmBuild(): void {
    if (this.phase !== 'build') return;
    if (!this.isCellEmptyForBuild(this.ghostCol, this.ghostRow)) return;

    const type = this.hand[this.selectedHandIdx];
    const spec = FACILITY_SPECS[type];
    const maxDur = type === 'spike' ? 2 : 999;
    const pos = cellToWorld(this.ghostCol, this.ghostRow);

    const fac: FacilityState = {
      id: `fac_${this.nextEntitySeq++}`,
      owner: this.activePlayer,
      type,
      col: this.ghostCol,
      row: this.ghostRow,
      x: pos.x,
      z: pos.z,
      yaw: this.ghostYaw,
      height: spec.height,
      blocksMovement: spec.blocksMovement,
      durability: maxDur,
      maxDurability: maxDur,
      animTimer: 0.25,
    };
    this.facilities.push(fac);
    this.enterActionPhase();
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
        // Ignore if unsupported
      }

      if (this.activePointers.size === 2) {
        this.dragMode = 'none';
        this.scene3d.cameraLocked = false;
        const pts = Array.from(this.activePointers.values());
        this.lastPinchDist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
        return;
      }

      if (this.activePointers.size > 1) return;
      this.pointerMovedDist = 0;

      // In Action phase with an active target enemy, dragging inside the Smash Fan steers the dotted line
      if (this.phase === 'action' && this.targetedEnemyId) {
        const g = this.scene3d.screenToGround(e.clientX, e.clientY);
        const enemy = this.units.find(
          (u) => u.id === this.targetedEnemyId && u.alive
        );
        const angles = this.computeSmashAimAngles();
        if (g && enemy && angles) {
          const dx = g.x - enemy.x;
          const dz = g.z - enemy.z;
          const dist = Math.hypot(dx, dz);
          const rawYaw = Math.atan2(dx, dz);
          const diff = Math.abs(normalizeAngleDiff(rawYaw - angles.baseYaw));

          if (
            dist >= GRID.cellSize * 0.55 &&
            dist <= GRID.cellSize * 3.9 &&
            diff <= angles.fanHalfAngle + 0.35
          ) {
            this.dragMode = 'aim_fan';
            this.scene3d.cameraLocked = true;
            return;
          }
        }
      }

      this.dragMode = 'orbit';
      this.scene3d.cameraLocked = false;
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

      if (this.dragMode === 'aim_fan' && this.pointerMovedDist >= 8) {
        const g = this.scene3d.screenToGround(e.clientX, e.clientY);
        if (g) {
          this.updateAimFromGroundPoint(g.x, g.z);
        }
        return;
      }

      if (this.dragMode === 'orbit') {
        this.scene3d.orbitBy(dx, dy);
      }
    });

    const onEnd = (e: PointerEvent) => {
      if (!this.activePointers.has(e.pointerId)) return;
      this.activePointers.delete(e.pointerId);

      if (this.pointerMovedDist < 10) {
        const cell = this.scene3d.screenToGridCell(e.clientX, e.clientY);
        const consumedByCell = cell
          ? this.handleBoardCellTap(cell.col, cell.row)
          : false;

        if (!consumedByCell && this.dragMode === 'aim_fan') {
          const g = this.scene3d.screenToGround(e.clientX, e.clientY);
          if (g) this.updateAimFromGroundPoint(g.x, g.z);
        }
      }

      this.dragMode = 'none';
      this.scene3d.cameraLocked = false;
    };

    el.addEventListener('pointerup', onEnd);
    el.addEventListener('pointercancel', onEnd);
  }

  private updateAimFromGroundPoint(gx: number, gz: number): void {
    const enemy = this.units.find(
      (u) => u.id === this.targetedEnemyId && u.alive
    );
    const angles = this.computeSmashAimAngles();
    if (!enemy || !angles) return;

    const dx = gx - enemy.x;
    const dz = gz - enemy.z;
    if (Math.hypot(dx, dz) < 0.25) return;

    const rawYaw = Math.atan2(dx, dz);
    const diff = normalizeAngleDiff(rawYaw - angles.baseYaw);
    const sign = this.getScreenRightYawSign(angles.baseYaw);
    this.aimOffsetRatio = clamp((diff * sign) / angles.fanHalfAngle, -1, 1);
    this.refreshSmashAimVisuals();

    const slider = document.getElementById('aim-range-slider') as HTMLInputElement | null;
    if (slider) {
      slider.value = String(Math.round(this.aimOffsetRatio * 100));
    }
  }

  private handleBoardCellTap(col: number, row: number): boolean {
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
        return true;
      }

      const validRows =
        this.activePlayer === 1 ? GRID.p1Rows : GRID.p2Rows;
      if (!validRows.includes(row)) return false;

      const occupied = this.units.some(
        (u) => u.alive && u.col === col && u.row === row
      );
      if (occupied) return false;

      const sel = this.units.find(
        (u) => u.id === this.selectedUnitId && u.alive
      );
      if (sel) {
        sel.col = col;
        sel.row = row;
        const p = cellToWorld(col, row);
        sel.x = p.x;
        sel.z = p.z;
        return true;
      }
      return false;
    }

    if (this.phase === 'build') {
      this.ghostCol = col;
      this.ghostRow = row;
      this.syncBuildGhost();
      this.renderUI();
      return true;
    }

    if (this.phase === 'action') {
      // 1. Tap an adjacent enemy -> select/switch target enemy!
      const tappedAdjEnemy = this.adjacentEnemies.find(
        (e) => e.col === col && e.row === row
      );
      if (tappedAdjEnemy) {
        this.setTargetEnemy(tappedAdjEnemy.id);
        return true;
      }

      // 2. Tap another friendly unit -> switch active unit!
      const tappedAlly = this.units.find(
        (u) =>
          u.alive &&
          u.owner === this.activePlayer &&
          u.id !== this.selectedUnitId &&
          u.col === col &&
          u.row === row
      );
      if (tappedAlly) {
        this.selectActionUnit(tappedAlly.id);
        return true;
      }

      // 3. Tap a reachable empty cell -> move preview to that cell!
      const isReachable = this.reachableCells.some(
        (rc) => rc.col === col && rc.row === row
      );
      if (isReachable) {
        this.setActionDestination(col, row);
        return true;
      }

      // 4. Smart Smash Assist: Tap an enemy directly -> move to closest reachable adjacent cell & target it!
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
        let bestDist = Infinity;
        for (const rc of this.reachableCells) {
          const dc = Math.abs(rc.col - tappedEnemy.col);
          const dr = Math.abs(rc.row - tappedEnemy.row);
          if (dc <= 1 && dr <= 1 && !(dc === 0 && dr === 0)) {
            const stepCost =
              Math.hypot(rc.col - curUnit.col, rc.row - curUnit.row) +
              (dc + dr === 2 ? 0.15 : 0);
            if (stepCost < bestDist) {
              bestDist = stepCost;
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
          this.setTargetEnemy(tappedEnemy.id);
          return true;
        }
      }
    }
    return false;
  }

  private tick(dt: number): void {
    if (this.phase === 'physics' && this.turnCtx) {
      if (this.settleTimer >= 0) {
        // Smooth 0.22s glide into exact resting grid cell center (no sudden warp!)
        this.settleTimer += dt;
        const duration = 0.22;
        const t = Math.min(1, this.settleTimer / duration);
        const ease = 1 - (1 - t) ** 3;
        for (const g of this.settleGlides) {
          g.unit.x = g.fromX + (g.toX - g.fromX) * ease;
          g.unit.z = g.fromZ + (g.toZ - g.fromZ) * ease;
        }
        if (t >= 1) {
          this.settleTimer = -1;
          this.settleGlides = [];
          const nextPlayer: PlayerId = this.activePlayer === 1 ? 2 : 1;
          this.enterBuildPhase(nextPlayer);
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
      this.phase === 'action' && this.selectedUnitId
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
    setTimeout(() => div.remove(), 850);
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
        this.popupLayer.appendChild(root);
        tag = { root, fill };
        this.hpTagEls.set(u.id, tag);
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
      case 'build':
        return 'ビルド';
      case 'action':
        return this.targetedEnemyId ? 'スマッシュ照準' : '移動・攻撃';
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

    const topHtml = `
      <div>
        <div class="top-bar">
          <div class="turn-status">
            <span class="turn-pill p${this.activePlayer}">${pCol.label}</span>
            <span class="phase-label">${this.getPhaseTitle()}</span>
          </div>
          <div class="top-actions">
            <button class="icon-btn" id="btn-achievements" title="実績一覧">${ICONS.trophy}</button>
            <button class="icon-btn" id="btn-cam-reset" title="視点リセット">${ICONS.cameraReset}</button>
            <button class="icon-btn" id="btn-match-reset" title="試合リセット">${ICONS.resetMatch}</button>
          </div>
        </div>
        <div style="display:flex;justify-content:center;pointer-events:none;">
          <div id="combo-banner" class="combo-banner ${
            this.displayCombo >= 1 ? 'active' : ''
          }">
            <span class="combo-num">${this.displayCombo}</span>
            <span class="combo-word">COMBO</span>
            <span class="combo-mult">x${mult}</span>
          </div>
        </div>
      </div>
    `;

    let bottomHtml = '';
    if (this.phase === 'placement') {
      const myUnits = this.units.filter(
        (u) => u.owner === this.activePlayer && u.alive
      );
      const selUnit = myUnits.find((u) => u.id === this.selectedUnitId) ?? myUnits[0];
      const selSpec = selUnit ? UNIT_SPECS[selUnit.type] : null;
      bottomHtml = `
        <div class="bottom-dock">
          <div class="context-chip">${
            selSpec ? `${selSpec.name}: 自陣2行のマスをタップで配置・回転で射線設定` : ''
          }</div>
          <div class="card-row">
            ${myUnits
              .map((u) => {
                const spec = UNIT_SPECS[u.type];
                const isSel = u.id === this.selectedUnitId;
                return `
                  <button class="select-card p${this.activePlayer} ${
                  isSel ? 'selected' : ''
                }" data-unit-id="${u.id}" style="color:${pCol.hex}">
                    ${getUnitSvg(u.type)}
                    <span class="card-name">${spec.name}</span>
                    <span class="card-sub">移動 ${spec.moveRange}</span>
                  </button>
                `;
              })
              .join('')}
          </div>
          <div class="control-row">
            <button class="ctrl-btn" id="btn-rot-left" title="左回転">${ICONS.rotateLeft}</button>
            <button class="ctrl-btn" id="btn-rot-right" title="右回転">${ICONS.rotateRight}</button>
            <button class="ctrl-btn primary p${this.activePlayer}" id="btn-confirm-place">
              ${ICONS.check}<span>配置決定</span>
            </button>
          </div>
        </div>
      `;
    } else if (this.phase === 'build') {
      const selType = this.hand[this.selectedHandIdx];
      const selFacSpec = FACILITY_SPECS[selType];
      const valid = this.isCellEmptyForBuild(this.ghostCol, this.ghostRow);
      bottomHtml = `
        <div class="bottom-dock">
          <div class="context-chip">${selFacSpec.name} (1マス) — ${selFacSpec.shortDesc}</div>
          <div class="card-row">
            ${this.hand
              .map((t, idx) => {
                const fSpec = FACILITY_SPECS[t];
                return `
                  <button class="select-card p${this.activePlayer} ${
                  idx === this.selectedHandIdx ? 'selected' : ''
                }" data-hand-idx="${idx}">
                    ${getFacilitySvg(t)}
                    <span class="card-name">${fSpec.name}</span>
                  </button>
                `;
              })
              .join('')}
          </div>
          <div class="control-row">
            <button class="ctrl-btn" id="btn-rot-left" title="左回転">${ICONS.rotateLeft}</button>
            <button class="ctrl-btn" id="btn-rot-right" title="右回転">${ICONS.rotateRight}</button>
            <button class="ctrl-btn" id="btn-skip-build" title="設置スキップ">${ICONS.skip}</button>
            <button class="ctrl-btn primary p${
              this.activePlayer
            }" id="btn-confirm-build" ${valid ? '' : 'disabled'}>
              ${ICONS.check}<span>設置決定</span>
            </button>
          </div>
        </div>
      `;
    } else if (this.phase === 'action') {
      const myUnits = this.units.filter(
        (u) => u.owner === this.activePlayer && u.alive
      );
      const hasTarget = Boolean(this.targetedEnemyId);

      const hintText = hasTarget
        ? '扇形内のドラッグまたはバーで点線軌道を調整してSMASH'
        : '光るマスへ移動（隣接する敵がいれば攻撃可能）';

      const sliderHtml = hasTarget
        ? `
          <div class="aim-slider-wrap">
            <span class="aim-slider-lbl">軌道調整</span>
            <input
              type="range"
              id="aim-range-slider"
              class="aim-slider"
              min="-100"
              max="100"
              value="${Math.round(this.aimOffsetRatio * 100)}"
            />
          </div>
        `
        : '';

      const actionButtonsHtml = hasTarget
        ? `
          <div class="control-row">
            <button class="ctrl-btn" id="btn-move-wait" title="攻撃せず待機">待機</button>
            <button class="ctrl-btn smash-fire" id="btn-smash-fire">
              ${ICONS.smash}<span>SMASH!</span>
            </button>
          </div>
        `
        : `
          <div class="control-row">
            <button class="ctrl-btn" id="btn-rot-left" title="向き左回転">${ICONS.rotateLeft}</button>
            <button class="ctrl-btn" id="btn-rot-right" title="向き右回転">${ICONS.rotateRight}</button>
            <button class="ctrl-btn primary p${this.activePlayer}" id="btn-move-wait">
              ${ICONS.check}<span>移動待機</span>
            </button>
          </div>
        `;

      bottomHtml = `
        <div class="bottom-dock">
          <div class="context-chip">${hintText}</div>
          ${sliderHtml}
          <div class="card-row">
            ${myUnits
              .map((u) => {
                const spec = UNIT_SPECS[u.type];
                const isSel = u.id === this.selectedUnitId;
                return `
                  <button class="select-card p${this.activePlayer} ${
                  isSel ? 'selected' : ''
                }" data-unit-id="${u.id}" style="color:${pCol.hex}">
                    ${getUnitSvg(u.type)}
                    <span class="card-name">${spec.name}</span>
                    <span class="card-sub">移動${spec.moveRange} / HP${u.hp}</span>
                  </button>
                `;
              })
              .join('')}
          </div>
          ${actionButtonsHtml}
        </div>
      `;
    } else {
      bottomHtml = `<div></div>`;
    }

    let modalHtml = '';
    if (this.showAchievementsModal) {
      modalHtml = this.renderAchievementsModalHtml();
    } else if (this.phase === 'team_select') {
      modalHtml = this.renderTeamSelectModalHtml();
    } else if (this.phase === 'game_over' && this.winner) {
      modalHtml = this.renderGameOverModalHtml();
    }

    this.uiRoot.innerHTML = `${topHtml}${bottomHtml}${modalHtml}`;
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

          <div class="context-chip" style="align-self:stretch;text-align:center;">
            ${focusSpec.name} — HP ${focusSpec.maxHp} / ${focusSpec.roleLabel}
          </div>

          <button class="ctrl-btn primary p${p}" id="btn-confirm-team" ${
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

          <button class="ctrl-btn primary p${w}" id="btn-play-again">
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
      this.scene3d.resetCameraForPlayer(this.activePlayer);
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
        if (this.phase === 'action') {
          this.selectActionUnit(uid);
        } else {
          this.selectedUnitId = uid;
          this.renderUI();
        }
      });
    });

    this.uiRoot.querySelectorAll<HTMLElement>('[data-hand-idx]').forEach((el) => {
      el.addEventListener('click', () => {
        this.selectedHandIdx = Number(el.dataset.handIdx);
        this.syncBuildGhost();
        this.renderUI();
      });
    });

    document.getElementById('btn-rot-left')?.addEventListener('click', () => {
      if (this.phase === 'placement' && this.selectedUnitId) {
        const u = this.units.find((x) => x.id === this.selectedUnitId);
        if (u) u.yaw += Math.PI / 4;
      } else if (this.phase === 'build') {
        this.ghostYaw += Math.PI / 4;
        this.syncBuildGhost();
      } else if (this.phase === 'action') {
        this.destYaw += Math.PI / 4;
      }
    });

    document.getElementById('btn-rot-right')?.addEventListener('click', () => {
      if (this.phase === 'placement' && this.selectedUnitId) {
        const u = this.units.find((x) => x.id === this.selectedUnitId);
        if (u) u.yaw -= Math.PI / 4;
      } else if (this.phase === 'build') {
        this.ghostYaw -= Math.PI / 4;
        this.syncBuildGhost();
      } else if (this.phase === 'action') {
        this.destYaw -= Math.PI / 4;
      }
    });

    document.getElementById('btn-confirm-place')?.addEventListener('click', () => {
      if (this.activePlayer === 1) {
        this.enterPlacementPhase(2);
      } else {
        this.enterBuildPhase(1);
      }
    });

    document.getElementById('btn-skip-build')?.addEventListener('click', () => {
      if (this.phase === 'build') {
        this.enterActionPhase();
      }
    });

    document.getElementById('btn-confirm-build')?.addEventListener('click', () => {
      this.confirmBuild();
    });

    const aimSlider = document.getElementById('aim-range-slider') as HTMLInputElement | null;
    aimSlider?.addEventListener('input', () => {
      this.aimOffsetRatio = clamp(Number(aimSlider.value) / 100, -1, 1);
      this.refreshSmashAimVisuals();
    });

    document.getElementById('btn-smash-fire')?.addEventListener('click', () => {
      this.executeSmash();
    });

    document.getElementById('btn-move-wait')?.addEventListener('click', () => {
      this.executeMoveWait();
    });

    document.getElementById('btn-play-again')?.addEventListener('click', () => {
      this.startNewMatch();
    });
  }
}

new SmashBordersGame();
