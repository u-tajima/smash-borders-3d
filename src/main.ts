import './style.css';
import {
  ACHIEVEMENTS,
  evaluateAchievements,
  loadSaveData,
  recordStageClear,
  updateTrophies,
} from './achievements';
import {
  chooseCpuAction,
  CpuTurnPlan,
  decodeDefenseCode,
  encodeDefenseCode,
  generateRankedOpponent,
} from './ai';
import {
  AIM_RANGE,
  cellToWorld,
  DEFAULT_HALF_MAPS,
  EDITABLE_FACILITY_LIST,
  evaluateTimingGauge,
  FACILITY_SPECS,
  GRID,
  loadPlayerConfig,
  loadSavedHalfMaps,
  MAP_BUDGET_MAX,
  PHYSICS,
  saveHalfMaps,
  savePlayerConfig,
  spanToWorldCenter,
  STORY_STAGES,
  TEAM_COLORS,
  TURN_MAX_AP,
  UNIT_SPECS,
  UNIT_TYPE_LIST,
} from './constants';
import {
  getFacilitySvg,
  getHeroBannerUrl,
  getUnitAvatarHtml,
  getUnknownFacilitySvg,
  ICONS,
} from './icons';
import {
  computeHalfMapCost,
  computeReachableCells,
  computeTeamOverwatchMap,
  computeUnitOverwatchTiles,
  computeVisionCells,
  evaluateMovementInterrupt,
  getAttackableTargets,
  getComboMultiplier,
  getFacilityCells,
  isEnemyUnitVisible,
  isFlankAttack,
  PhysicsWorld,
  reconstructMovePath,
  TurnPhysicsContext,
  updateFogOfWar,
  validateHalfMap,
} from './physics';
import { Scene3D } from './scene3d';
import {
  AchievementDef,
  BattleMode,
  FacilityState,
  FacilityType,
  GamePhase,
  HalfMapPreset,
  LobbyTab,
  MatchStats,
  MoveStepCell,
  PhysicsEvent,
  PlayerId,
  ReachableCell,
  SmashTarget,
  StoryStageDef,
  TrajectoryTriggerKind,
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

  // Pre-Battle Home Lobby & Battle Mode State
  private phase: GamePhase = 'lobby';
  private activeLobbyTab: LobbyTab = 'story';
  private battleMode: BattleMode = 'story';
  private currentStoryStage: StoryStageDef = STORY_STAGES[0];
  private cpuDifficulty = 2;
  private rivalLabel = 'CPU';
  private lastTrophyDelta: number | null = null;
  private isMatchmaking = false;
  private friendCodeInput = '';
  private statusNotice = '';

  private activePlayer: PlayerId = 1;
  private apRemaining = TURN_MAX_AP;
  private winner: PlayerId | null = null;
  private victoryReason: VictoryReason = 'annihilation';

  // Saved Pre-Built 10x6 Half-Maps & Player Deck
  private savedMaps: HalfMapPreset[] = loadSavedHalfMaps();
  private playerMapIdx = 0;
  private playerSquad: UnitType[] = ['tank', 'sniper', 'tricker'];
  private activeDeckSlotIdx = 0;
  private inspectedUnitType: UnitType = 'sniper';

  // Local 1v1 Pass & Play Config
  private localEditPlayer: PlayerId = 1;
  private localMaps: Record<PlayerId, number> = { 1: 0, 2: 1 };
  private localSquads: Record<PlayerId, UnitType[]> = {
    1: ['tank', 'sniper', 'tricker'],
    2: ['tank', 'power', 'sniper'],
  };
  private localSlotIdx = 0;

  // Map Tab Editor State (10x6 Half-Board)
  private editingPreset: HalfMapPreset = structuredClone(this.savedMaps[0]);
  private editorTool: MapEditTool = 'springtrap';
  private editorYaw = Math.PI;
  private editorError = '';

  // Entities
  private units: UnitState[] = [];
  private facilities: FacilityState[] = [];
  private nextEntitySeq = 1;

  // State A: 10x12 2D Tactical Map View (2 AP, Overwatch Zones, Fog, Blue/Red Circles)
  private selectedUnitId: string | null = null;
  private reachableCells: ReachableCell[] = [];
  private attackableEnemies: UnitState[] = [];
  private attackableHq: FacilityState | null = null;
  private visionCells: Set<string> = new Set();
  private cpuThinkTimer = -1;
  private cpuStage: 'idle' | 'think' | 'move_done' | 'telegraph_attack' | 'end_wait' =
    'idle';
  private cpuPendingPlan: CpuTurnPlan | null = null;
  private cpuHighlightCell: { col: number; row: number } | null = null;
  private cpuTargetCells: Set<string> = new Set();
  private cpuActionCaption = '';

  // State B: Fullscreen 3D TPS Smash Screen
  private smashTarget: SmashTarget | null = null;
  private aimOffsetRatio = 0;
  private swipeStartRatio = 0;
  private aimRangeRatio = AIM_RANGE.default;
  private swipeStartRange = AIM_RANGE.default;
  private timingPhase = 0;
  private timingVal01 = 0.5;
  private smashFiredLock = false;
  private aimIsFlank = false;
  private aimTriggerKind: TrajectoryTriggerKind = 'none';
  private aimTriggerLabel: string | null = null;
  private smashDragMode: 'aim' | 'camera' = 'aim';

  // State C: Fullscreen 3D Physics & Chain (from Smash OR Trap/Overwatch Interrupt!)
  private turnCtx: TurnPhysicsContext | null = null;
  private physicsAccum = 0;
  private physicsEndsTurn = true;
  private physicsBannerLabel = 'チェイン中';
  private displayCombo = 0;
  private hitStopRemaining = 0;
  private postKoDelay = -1;
  private settleGlides: {
    unit: UnitState;
    fromX: number;
    fromY: number;
    fromZ: number;
    toX: number;
    toY: number;
    toZ: number;
  }[] = [];
  private settleTimer = -1;

  private matchStats: MatchStats = this.freshMatchStats();
  private showAchievementsModal = false;
  private toasts: AchievementDef[] = [];

  // Pointer State for 3D Smash Screen
  private activePointers = new Map<number, { x: number; y: number }>();
  private dragPointerId: number | null = null;
  private rightMouseOrbiting = false;
  private lastTwoFingerCenter: { x: number; y: number } | null = null;
  private lastPinchDist = 0;
  private pointerStartX = 0;
  private pointerStartY = 0;

  constructor() {
    this.canvasWrap = document.getElementById('canvas-wrap')!;
    this.popupLayer = document.getElementById('popup-layer')!;
    this.uiRoot = document.getElementById('ui-root')!;

    const cfg = loadPlayerConfig();
    this.playerMapIdx = cfg.mapIdx;
    this.playerSquad = [...cfg.squad];
    this.localMaps[1] = cfg.mapIdx;
    this.localSquads[1] = [...cfg.squad];
    this.editingPreset = structuredClone(this.savedMaps[this.playerMapIdx]);

    this.scene3d = new Scene3D(this.canvasWrap);
    this.bindCanvasPointers();
    this.enterLobby();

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

  private isCpuMatch(): boolean {
    return this.battleMode !== 'local';
  }

  private getViewerPlayer(): PlayerId {
    return this.isCpuMatch() ? 1 : this.activePlayer;
  }

  private enterLobby(tab?: LobbyTab): void {
    if (tab) this.activeLobbyTab = tab;
    this.phase = 'lobby';
    this.isMatchmaking = false;
    this.cpuThinkTimer = -1;
    this.cpuStage = 'idle';
    this.cpuPendingPlan = null;
    this.cpuHighlightCell = null;
    this.cpuTargetCells.clear();
    this.cpuActionCaption = '';
    this.selectedUnitId = null;
    this.smashTarget = null;
    this.turnCtx = null;
    this.clearOverlayTags();
    this.scene3d.updateSmashAimVisuals(null);
    this.scene3d.setBuildGhost(null, 0, 0, 0, true);

    this.refreshLobby3DBackdrop();
    this.renderUI();
  }

  private refreshLobby3DBackdrop(): void {
    this.units = [];
    this.facilities = [];
    const activeMap =
      this.activeLobbyTab === 'map'
        ? this.editingPreset
        : this.savedMaps[this.playerMapIdx];
    this.spawnHalfMapForPlayer(1, activeMap);
    this.spawnHalfMapForPlayer(2, DEFAULT_HALF_MAPS[1]);
    for (const f of this.facilities) {
      f.revealedBy[1] = true;
      f.revealedBy[2] = true;
    }
    if (this.activeLobbyTab === 'map') {
      this.scene3d.setMapEditMode();
    } else {
      this.scene3d.setOverviewMode(1, false);
    }
  }

  // ===========================================================================
  // Battle Initialization (10x12 Dual Maps + Squads + Overwatch + Fog)
  // ===========================================================================
  private startBattle(opts: {
    mode: BattleMode;
    p1Squad: UnitType[];
    p1Map: HalfMapPreset;
    p2Squad: UnitType[];
    p2Map: HalfMapPreset;
    cpuDifficulty?: number;
    rivalLabel?: string;
    stage?: StoryStageDef;
  }): void {
    this.battleMode = opts.mode;
    if (opts.stage) this.currentStoryStage = opts.stage;
    this.cpuDifficulty = opts.cpuDifficulty ?? 2;
    this.rivalLabel = opts.rivalLabel ?? 'CPU';
    this.lastTrophyDelta = null;

    this.activePlayer = 1;
    this.apRemaining = TURN_MAX_AP;
    this.winner = null;
    this.units = [];
    this.facilities = [];
    this.selectedUnitId = null;
    this.smashTarget = null;
    this.reachableCells = [];
    this.attackableEnemies = [];
    this.attackableHq = null;
    this.displayCombo = 0;
    this.hitStopRemaining = 0;
    this.postKoDelay = -1;
    this.settleGlides = [];
    this.settleTimer = -1;
    this.cpuThinkTimer = -1;
    this.cpuStage = 'idle';
    this.cpuPendingPlan = null;
    this.cpuHighlightCell = null;
    this.cpuTargetCells.clear();
    this.cpuActionCaption = '';
    this.turnCtx = null;
    this.matchStats = this.freshMatchStats();

    this.clearOverlayTags();
    this.spawnHalfMapForPlayer(1, opts.p1Map);
    this.spawnHalfMapForPlayer(2, opts.p2Map);
    this.autoDeploySquad(1, opts.p1Squad);
    this.autoDeploySquad(2, opts.p2Squad);

    updateFogOfWar(1, this.units, this.facilities);
    updateFogOfWar(2, this.units, this.facilities);

    this.scene3d.updateSmashAimVisuals(null);
    this.scene3d.setOverviewMode(1, true);

    if (this.battleMode === 'local') {
      this.phase = 'handoff';
      this.renderUI();
    } else {
      this.beginTurnFor(1);
    }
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
        player === 1 ? localCol : GRID.cols - spec.spanCols - localCol;
      const row =
        player === 1
          ? GRID.halfRows + localRow
          : GRID.halfRows - spec.spanRows - localRow;
      const yaw = player === 1 ? localYaw : localYaw + Math.PI;
      const center = spanToWorldCenter(col, row, spec.spanCols, spec.spanRows);

      this.facilities.push({
        id: `fac_${this.nextEntitySeq++}`,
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
        climbable: spec.climbable,
        durability: spec.maxDurability,
        maxDurability: spec.maxDurability,
        animTimer: 0,
        revealedBy: {
          1: player === 1,
          2: player === 2,
        },
      });
    };

    pushFac('hq', preset.hqLocalCol, preset.hqLocalRow, player === 1 ? Math.PI : 0);
    for (const it of preset.items) {
      pushFac(it.type, it.localCol, it.localRow, it.localYaw);
    }
  }

  private autoDeploySquad(player: PlayerId, squad: UnitType[]): void {
    const occupied = new Set<string>();
    for (const f of this.facilities) {
      for (const c of getFacilityCells(f)) {
        occupied.add(`${c.col},${c.row}`);
      }
    }
    for (const u of this.units) {
      occupied.add(`${u.col},${u.row}`);
    }

    // Backline-first deployment across 10 columns so enemy traps & 2x2 HQ stay hidden in Fog of War!
    const preferredCols = [4, 5, 3, 6, 2, 7, 1, 8, 0, 9];
    const candidateRows = player === 1 ? [11, 10, 9] : [0, 1, 2];

    for (const uType of squad) {
      let chosenCol = 0;
      let chosenRow = candidateRows[0];
      let found = false;

      for (const r of candidateRows) {
        for (const c of preferredCols) {
          const key = `${c},${r}`;
          if (!occupied.has(key)) {
            chosenCol = c;
            chosenRow = r;
            occupied.add(key);
            found = true;
            break;
          }
        }
        if (found) break;
      }

      const spec = UNIT_SPECS[uType];
      const world = cellToWorld(chosenCol, chosenRow);
      this.units.push({
        id: `u_p${player}_${this.nextEntitySeq++}`,
        owner: player,
        type: uType,
        hp: spec.maxHp,
        maxHp: spec.maxHp,
        moveRange: spec.moveRange,
        attackRange: spec.attackRange,
        isRanged: spec.isRanged,
        radius: spec.radius,
        height: spec.height,
        mass: spec.mass,
        knockbackResist: spec.knockbackResist,
        isAnchor: spec.isAnchor,
        col: chosenCol,
        row: chosenRow,
        x: world.x,
        y: 0,
        z: world.z,
        vx: 0,
        vy: 0,
        vz: 0,
        yaw: player === 1 ? Math.PI : 0,
        alive: true,
        flying: false,
        followUpUsed: false,
        overwatchReady: true,
        movedThisTurn: false,
        slamBounceBoost: false,
        wallHitCooldown: 0,
        groundBounceCooldown: 0,
        hasImpactedOnce: false,
        postImpactDecayScale: 1.0,
        postImpactBounceBonus: 0,
        panelCooldowns: {},
        facilityTriggerCounts: {},
        unitHitCooldowns: {},
        lungeTimer: 0,
        lungeDirX: 0,
        lungeDirZ: 0,
      });
    }
  }

  private beginTurnFor(player: PlayerId): void {
    this.activePlayer = player;
    this.apRemaining = TURN_MAX_AP;
    this.phase = 'tactics';
    this.smashTarget = null;
    this.displayCombo = 0;
    this.scene3d.updateSmashAimVisuals(null);

    const enemyPlayer: PlayerId = player === 1 ? 2 : 1;
    for (const u of this.units) {
      u.followUpUsed = false;
      u.flying = false;
      u.movedThisTurn = false;
      u.slamBounceBoost = false;
      u.wallHitCooldown = 0;
      u.groundBounceCooldown = 0;
      u.hasImpactedOnce = false;
      u.postImpactDecayScale = 1.0;
      u.postImpactBounceBonus = 0;
      u.panelCooldowns = {};
      u.facilityTriggerCounts = {};
      u.unitHitCooldowns = {};
      // Arm enemy Overwatch reactions once per turn (consumable by Tank baiting!)
      if (u.owner === enemyPlayer && u.alive) {
        u.overwatchReady = true;
      }
    }

    updateFogOfWar(player, this.units, this.facilities);
    const viewer = this.getViewerPlayer();
    this.visionCells = computeVisionCells(viewer, this.units);

    if (this.isCpuMatch() && player === 2) {
      this.selectedUnitId = null;
      this.reachableCells = [];
      this.attackableEnemies = [];
      this.attackableHq = null;
      this.cpuStage = 'think';
      this.cpuPendingPlan = null;
      this.cpuHighlightCell = null;
      this.cpuTargetCells.clear();
      this.cpuActionCaption = `${this.rivalLabel} のターン — 敵部隊が展開中...`;
      this.cpuThinkTimer = 0.85;
      this.renderUI();
      return;
    }

    this.cpuStage = 'idle';
    this.cpuPendingPlan = null;
    this.cpuHighlightCell = null;
    this.cpuTargetCells.clear();
    this.cpuActionCaption = '';

    const firstUnit = this.units.find((u) => u.alive && u.owner === player);
    if (firstUnit) {
      this.selectFriendlyUnit(firstUnit.id);
    } else {
      this.renderUI();
    }
  }

  // ===========================================================================
  // State A: 10x12 2D Tactical Map Interactions (2 AP, Blue/Red Circles, Trap/Overwatch)
  // ===========================================================================
  private selectFriendlyUnit(unitId: string): void {
    const u = this.units.find(
      (x) => x.id === unitId && x.alive && x.owner === this.activePlayer
    );
    if (!u) return;

    this.selectedUnitId = u.id;
    const playerVision = computeVisionCells(this.activePlayer, this.units);
    this.visionCells = computeVisionCells(this.getViewerPlayer(), this.units);

    const canMoveThisUnit = this.apRemaining > 0 && !u.movedThisTurn;
    this.reachableCells = canMoveThisUnit
      ? computeReachableCells(u, this.units, this.facilities, playerVision)
      : [];

    const targets = getAttackableTargets(
      u,
      u.col,
      u.row,
      u.y,
      this.units,
      this.facilities,
      playerVision
    );
    this.attackableEnemies = targets.units;
    this.attackableHq = targets.enemyHq;
    this.renderUI();
  }

  private handle2DMapCellTap(col: number, row: number): void {
    if (this.phase !== 'tactics') return;
    if (this.isCpuMatch() && this.activePlayer === 2) return;

    // 1. Tap on Attackable Enemy Unit (Red Circle!) -> Enter 3D TPS Smash Screen!
    const redEnemy = this.attackableEnemies.find(
      (e) => e.col === col && e.row === row
    );
    if (redEnemy) {
      this.enterSmashAimScreen({ kind: 'unit', unitId: redEnemy.id });
      return;
    }

    // 2. Tap on Attackable Enemy HQ (Red Circle!) -> Enter 3D TPS Smash Screen!
    if (
      this.attackableHq &&
      col >= this.attackableHq.col &&
      col < this.attackableHq.col + this.attackableHq.spanCols &&
      row >= this.attackableHq.row &&
      row < this.attackableHq.row + this.attackableHq.spanRows
    ) {
      this.enterSmashAimScreen({ kind: 'hq', facilityId: this.attackableHq.id });
      return;
    }

    // 3. Tap on any Friendly Unit -> Select that unit (to move with remaining AP, rotate facing, or attack!)
    const friendlyAt = this.units.find(
      (u) =>
        u.alive &&
        u.owner === this.activePlayer &&
        u.col === col &&
        u.row === row
    );
    if (friendlyAt) {
      this.selectFriendlyUnit(friendlyAt.id);
      return;
    }

    // 4. Tap on a Reachable Blue Circle -> Move along Dijkstra path (checking Spring Traps & Enemy Overwatch!)
    if (this.apRemaining > 0 && this.selectedUnitId) {
      const mover = this.units.find((u) => u.id === this.selectedUnitId && u.alive);
      if (!mover || mover.movedThisTurn) return;

      const rc = this.reachableCells.find(
        (c) => c.cost > 0 && c.col === col && c.row === row
      );
      if (!rc) return;

      const stepPath = reconstructMovePath(rc.col, rc.row, this.reachableCells);
      this.executeUnitMoveWithInterrupts(mover, rc, stepPath, false);
    }
  }

  private executeUnitMoveWithInterrupts(
    mover: UnitState,
    destCell: ReachableCell,
    stepPath: MoveStepCell[],
    isCpu: boolean,
    explicitYaw?: number
  ): boolean {
    const interrupt = evaluateMovementInterrupt(
      mover,
      stepPath,
      this.units,
      this.facilities
    );

    const finalStep = interrupt ? interrupt.cell : destCell;
    const prevW = cellToWorld(mover.col, mover.row);
    const nextW = cellToWorld(finalStep.col, finalStep.row);

    mover.col = finalStep.col;
    mover.row = finalStep.row;
    mover.x = nextW.x;
    mover.y = finalStep.elevation;
    mover.z = nextW.z;
    if (explicitYaw !== undefined && !interrupt) {
      mover.yaw = explicitYaw;
    } else if (
      Math.hypot(nextW.x - prevW.x, nextW.z - prevW.z) > 0.05
    ) {
      mover.yaw = Math.atan2(nextW.x - prevW.x, nextW.z - prevW.z);
    }

    mover.movedThisTurn = true;
    this.apRemaining = Math.max(0, this.apRemaining - 1);

    const fogRes = updateFogOfWar(mover.owner, this.units, this.facilities);
    updateFogOfWar(this.getViewerPlayer(), this.units, this.facilities);
    this.visionCells = computeVisionCells(this.getViewerPlayer(), this.units);

    if (!interrupt) {
      if (!isCpu && fogRes.newlyRevealed > 0) {
        this.pushSimpleNotice(`敵施設 ${fogRes.newlyRevealed} 件を特定!`);
      }
      if (!isCpu) {
        this.selectFriendlyUnit(mover.id);
      }
      return false; // No interrupt
    }

    // TRAP OR OVERWATCH TRIGGERED!! Enter 3D Physics with Defender as `ctx.activePlayer`!
    const defenderPlayer: PlayerId = mover.owner === 1 ? 2 : 1;
    // Reset defender's ally followUpUsed so defender teammates (Tricker aerial / Sniper laser) can chain off the trap!
    for (const u of this.units) {
      if (u.owner === defenderPlayer) u.followUpUsed = false;
    }

    this.turnCtx = {
      activePlayer: defenderPlayer,
      attackerId:
        interrupt.kind === 'overwatch' ? interrupt.watcher.id : 'trap_trigger',
      combo: 0,
      turnElapsed: 0,
      followUpsThisTurn: 0,
    };

    let initEvents: PhysicsEvent[] = [];
    const viewer = this.getViewerPlayer();
    if (interrupt.kind === 'spring_trap') {
      this.physicsBannerLabel = mover.isAnchor
        ? '重装甲でバネ罠を耐えた!'
        : interrupt.trap.owner === viewer
        ? '味方のバネ罠が作動!!'
        : '敵のバネ罠が作動!!';
      initEvents = this.physics.triggerSpringTrapOnMover(
        mover,
        interrupt.trap,
        this.facilities,
        this.turnCtx
      );
    } else {
      const watcherIsFriendly = interrupt.watcher.owner === viewer;
      this.physicsBannerLabel = mover.isAnchor
        ? '重装甲で迎撃を受け止めた!'
        : watcherIsFriendly
        ? interrupt.watcher.type === 'sniper'
          ? '味方スナイパー迎撃!!'
          : '味方パワー正面カウンター!!'
        : interrupt.watcher.type === 'sniper'
        ? '敵スナイパー迎撃!!'
        : '敵パワー正面カウンター!!';
      initEvents = this.physics.triggerOverwatchOnMover(
        interrupt.watcher,
        mover,
        this.facilities,
        this.turnCtx
      );
    }

    // Trap/Overwatch interrupt does NOT prematurely end the turn — player/CPU keeps remaining AP!
    this.physicsEndsTurn = false;
    this.physicsAccum = 0;
    this.phase = 'physics';
    this.displayCombo = 0;
    this.scene3d.updateSmashAimVisuals(null);
    this.scene3d.cameraLocked = false;
    this.scene3d.setOverviewMode(this.getViewerPlayer(), false);

    this.handlePhysicsEvents(initEvents);
    this.renderUI();
    return true;
  }

  private rotateSelectedUnit(deltaRad: number): void {
    if (this.phase !== 'tactics' || !this.selectedUnitId) return;
    const u = this.units.find((x) => x.id === this.selectedUnitId && x.alive);
    if (!u) return;
    u.yaw += deltaRad;
    this.renderUI();
  }

  private executeWaitEndTurn(): void {
    if (this.phase !== 'tactics') return;
    this.matchStats.turnsPlayed += 1;
    const nextPlayer: PlayerId = this.activePlayer === 1 ? 2 : 1;
    if (this.battleMode === 'local') {
      this.activePlayer = nextPlayer;
      this.phase = 'handoff';
      this.renderUI();
    } else {
      this.beginTurnFor(nextPlayer);
    }
  }

  // ===========================================================================
  // CPU 2-AP Turn Execution (Readable Step-by-Step Choreography)
  // ===========================================================================
  private executeCpuStep(): void {
    // Stage 4: Clean end-of-turn pause before handing control back to P1
    if (this.cpuStage === 'end_wait') {
      this.cpuStage = 'idle';
      this.cpuPendingPlan = null;
      this.cpuHighlightCell = null;
      this.cpuTargetCells.clear();
      this.cpuActionCaption = '';
      this.matchStats.turnsPlayed += 1;
      this.beginTurnFor(1);
      return;
    }

    // Stage 2: After moving, telegraph the upcoming attack clearly on the 2D map!
    if (this.cpuStage === 'move_done' && this.cpuPendingPlan) {
      const plan = this.cpuPendingPlan;
      const cpuUnit = this.units.find((u) => u.id === plan.unitId && u.alive);
      if (!cpuUnit || !plan.attackTarget) {
        this.cpuPendingPlan = null;
        this.cpuStage = this.apRemaining > 0 ? 'think' : 'end_wait';
        this.cpuThinkTimer = 0.75;
        this.renderUI();
        return;
      }

      this.cpuTargetCells.clear();
      const atk = plan.attackTarget;
      const attackerName = UNIT_SPECS[cpuUnit.type].name;
      if (atk.kind === 'hq') {
        const hq = this.facilities.find((f) => f.id === atk.facilityId);
        if (hq) {
          for (const hc of getFacilityCells(hq)) {
            this.cpuTargetCells.add(`${hc.col},${hc.row}`);
          }
        }
        this.cpuActionCaption = `${this.rivalLabel}: 敵${attackerName} が本丸を狙っている!!`;
      } else {
        const targetUnit = this.units.find((u) => u.id === atk.unitId && u.alive);
        if (targetUnit) {
          this.cpuTargetCells.add(`${targetUnit.col},${targetUnit.row}`);
          this.cpuActionCaption = `${this.rivalLabel}: 敵${attackerName} → 味方${UNIT_SPECS[targetUnit.type].name} へ攻撃!!`;
        } else {
          this.cpuActionCaption = `${this.rivalLabel}: 敵${attackerName} が攻撃態勢!!`;
        }
      }

      this.cpuStage = 'telegraph_attack';
      this.cpuThinkTimer = 0.95;
      this.renderUI();
      return;
    }

    // Stage 3: Execute the telegraphed Smash / Snipe -> Fullscreen 3D Physics!
    if (this.cpuStage === 'telegraph_attack' && this.cpuPendingPlan) {
      const plan = this.cpuPendingPlan;
      this.cpuPendingPlan = null;
      this.cpuHighlightCell = null;
      this.cpuTargetCells.clear();
      this.cpuStage = 'idle';

      const cpuUnit = this.units.find((u) => u.id === plan.unitId && u.alive);
      if (!cpuUnit || !plan.attackTarget) {
        this.matchStats.turnsPlayed += 1;
        this.beginTurnFor(1);
        return;
      }

      this.selectedUnitId = cpuUnit.id;
      this.smashTarget = plan.attackTarget;
      this.physicsEndsTurn = true;
      this.physicsAccum = 0;
      this.physicsBannerLabel = `${this.rivalLabel} アタック!`;
      for (const u of this.units) {
        u.panelCooldowns = {};
        u.facilityTriggerCounts = {};
        u.unitHitCooldowns = {};
        u.wallHitCooldown = 0;
        u.groundBounceCooldown = 0;
        u.slamBounceBoost = false;
        u.hasImpactedOnce = false;
        u.postImpactDecayScale = 1.0;
        u.postImpactBounceBonus = 0;
      }
      this.turnCtx = {
        activePlayer: 2,
        attackerId: cpuUnit.id,
        combo: 0,
        turnElapsed: 0,
        followUpsThisTurn: 0,
      };

      let initEvents: PhysicsEvent[] = [];
      const cpuAtk = plan.attackTarget;
      if (cpuAtk.kind === 'hq') {
        const hq = this.facilities.find((f) => f.id === cpuAtk.facilityId);
        if (hq) {
          initEvents = this.physics.initiateDirectHqSmash(
            cpuUnit,
            hq,
            plan.timing,
            this.turnCtx
          );
        }
      } else {
        const targetEnemy = this.units.find(
          (u) => u.id === cpuAtk.unitId && u.alive
        );
        if (targetEnemy) {
          initEvents = this.physics.initiateSmash(
            cpuUnit,
            targetEnemy,
            plan.aimYaw,
            plan.aimRangeRatio,
            plan.timing,
            this.turnCtx,
            this.units,
            this.facilities,
            false
          );
        }
      }

      this.phase = 'physics';
      this.scene3d.updateSmashAimVisuals(null);
      this.scene3d.setOverviewMode(1, false);
      this.handlePhysicsEvents(initEvents);
      this.renderUI();
      return;
    }

    // Stage 1 ('think'): Pick next CPU AP action and perform its movement with readable pause!
    if (this.apRemaining <= 0) {
      this.cpuStage = 'end_wait';
      this.cpuHighlightCell = null;
      this.cpuTargetCells.clear();
      this.cpuActionCaption = `${this.rivalLabel} 行動終了`;
      this.cpuThinkTimer = 0.6;
      this.renderUI();
      return;
    }

    const plan = chooseCpuAction(
      2,
      this.cpuDifficulty,
      this.units,
      this.facilities,
      this.physics,
      true
    );
    if (!plan) {
      this.cpuStage = 'end_wait';
      this.cpuHighlightCell = null;
      this.cpuTargetCells.clear();
      this.cpuActionCaption = `${this.rivalLabel} 待機`;
      this.cpuThinkTimer = 0.6;
      this.renderUI();
      return;
    }

    const cpuUnit = this.units.find((u) => u.id === plan.unitId && u.alive);
    if (!cpuUnit) {
      this.cpuStage = 'end_wait';
      this.cpuThinkTimer = 0.5;
      return;
    }

    const prevCol = cpuUnit.col;
    const prevRow = cpuUnit.row;
    const destRc: ReachableCell = {
      col: plan.destCol,
      row: plan.destRow,
      cost: plan.stepPath.length,
      elevation: plan.destElev,
      isClimb: plan.destElev > 0.5,
      path: plan.stepPath,
    };

    const interrupted = this.executeUnitMoveWithInterrupts(
      cpuUnit,
      destRc,
      plan.stepPath,
      true,
      plan.facingYaw
    );
    if (interrupted) {
      // 3D Physics is now playing P1's trap/Overwatch hit on CPU!
      this.cpuPendingPlan = null;
      this.cpuHighlightCell = null;
      this.cpuTargetCells.clear();
      this.cpuStage = 'idle';
      return;
    }

    const viewer = this.getViewerPlayer();
    const isNowVisible = isEnemyUnitVisible(cpuUnit, viewer, this.visionCells);
    const didMove = prevCol !== cpuUnit.col || prevRow !== cpuUnit.row;
    this.cpuHighlightCell = isNowVisible
      ? { col: cpuUnit.col, row: cpuUnit.row }
      : null;
    this.cpuTargetCells.clear();

    if (isNowVisible) {
      const uName = UNIT_SPECS[cpuUnit.type].name;
      this.cpuActionCaption = didMove
        ? `${this.rivalLabel}: 敵${uName} が移動!`
        : `${this.rivalLabel}: 敵${uName} が照準を合わせた!`;
    } else {
      this.cpuActionCaption = `${this.rivalLabel}: 霧の奥で敵部隊が移動中...`;
    }

    if (plan.attackTarget) {
      this.cpuPendingPlan = plan;
      this.cpuStage = 'move_done';
      this.cpuThinkTimer = 0.85;
      this.renderUI();
      return;
    }

    // Pure positioning / scouting AP spent: pause cleanly before 2nd AP or P1's turn!
    this.cpuPendingPlan = null;
    if (this.apRemaining > 0) {
      this.cpuStage = 'think';
      this.cpuThinkTimer = 0.95;
    } else {
      this.cpuStage = 'end_wait';
      this.cpuThinkTimer = 0.8;
    }
    this.renderUI();
  }

  // ===========================================================================
  // State B: Fullscreen 3D TPS Smash Screen
  // ===========================================================================
  private enterSmashAimScreen(target: SmashTarget): void {
    const attacker = this.units.find((u) => u.id === this.selectedUnitId && u.alive);
    if (!attacker) return;

    this.smashTarget = target;
    this.phase = 'smash_aim';
    this.aimOffsetRatio = 0;
    this.aimRangeRatio = AIM_RANGE.default;
    this.timingPhase = -Math.PI * 0.35;
    this.timingVal01 = 0.3;
    this.smashFiredLock = false;
    this.aimIsFlank = false;
    this.aimTriggerKind = 'none';
    this.aimTriggerLabel = null;
    this.smashDragMode = 'aim';
    this.scene3d.resetTpsOrbit();

    if (target.kind === 'unit') {
      const enemy = this.units.find((u) => u.id === target.unitId);
      if (enemy) {
        this.aimIsFlank = isFlankAttack(attacker.x, attacker.z, enemy);
      }
    }

    this.scene3d.cameraLocked = true;
    this.refreshSmashAimVisuals();
    this.renderUI();
  }

  private cancelSmashAimScreen(): void {
    if (this.phase !== 'smash_aim') return;
    this.phase = 'tactics';
    this.smashTarget = null;
    this.smashDragMode = 'aim';
    this.scene3d.resetTpsOrbit();
    this.scene3d.updateSmashAimVisuals(null);
    this.scene3d.cameraLocked = false;
    if (this.selectedUnitId) {
      this.selectFriendlyUnit(this.selectedUnitId);
    } else {
      this.renderUI();
    }
  }

  private computeCurrentAimAngles(): {
    baseYaw: number;
    fanHalfAngle: number;
    aimYaw: number;
  } | null {
    const attacker = this.units.find((u) => u.id === this.selectedUnitId);
    const st = this.smashTarget;
    if (!attacker || !st) return null;

    let tx = 0;
    let tz = 0;
    if (st.kind === 'unit') {
      const target = this.units.find((u) => u.id === st.unitId);
      if (!target) return null;
      tx = target.x;
      tz = target.z;
    } else {
      const hq = this.facilities.find((f) => f.id === st.facilityId);
      if (!hq) return null;
      tx = hq.x;
      tz = hq.z;
    }

    const baseYaw = Math.atan2(tx - attacker.x, tz - attacker.z);
    const fanHalfAngle = UNIT_SPECS[attacker.type].smashFanHalfAngle;
    const aimYaw = baseYaw + this.aimOffsetRatio * fanHalfAngle;
    return { baseYaw, fanHalfAngle, aimYaw };
  }

  private refreshSmashAimVisuals(): void {
    const attacker = this.units.find((u) => u.id === this.selectedUnitId);
    const st = this.smashTarget;
    const angles = this.computeCurrentAimAngles();
    if (!attacker || !st || !angles) {
      this.scene3d.updateSmashAimVisuals(null);
      return;
    }

    const attackerPos = { x: attacker.x, y: attacker.y, z: attacker.z };

    if (st.kind === 'hq') {
      const hq = this.facilities.find((f) => f.id === st.facilityId);
      if (!hq) return;
      attacker.yaw = angles.baseYaw;
      this.aimTriggerKind = 'hq_crash';
      this.aimTriggerLabel = null;
      this.scene3d.setTpsCameraTarget(
        attackerPos,
        { x: hq.x, y: 1.5, z: hq.z },
        angles.baseYaw
      );
      this.scene3d.updateSmashAimVisuals({
        attackerPos,
        enemyPos: { x: hq.x, y: 0, z: hq.z },
        baseYaw: angles.baseYaw,
        fanHalfAngle: 0,
        traj: null,
        directHqMode: true,
      });
      return;
    }

    const target = this.units.find((u) => u.id === st.unitId);
    if (!target) return;
    attacker.yaw = angles.baseYaw;

    const traj = this.physics.predictSmashTrajectory(
      attacker,
      attacker.col,
      attacker.row,
      attacker.y,
      target,
      angles.aimYaw,
      this.units,
      this.facilities,
      this.aimRangeRatio
    );

    const prevTriggerKind = this.aimTriggerKind;
    const prevTriggerLabel = this.aimTriggerLabel;
    this.aimTriggerKind = traj.triggerKind;
    this.aimTriggerLabel = traj.triggerLabel;

    if (
      (prevTriggerKind !== this.aimTriggerKind ||
        prevTriggerLabel !== this.aimTriggerLabel) &&
      this.phase === 'smash_aim'
    ) {
      const badge = this.uiRoot.querySelector('.phase-label');
      if (badge) {
        badge.textContent = this.computeSmashAimPhaseLabel(attacker);
        badge.className = `phase-label ${this.computeSmashAimBadgeClass()}`;
      }
    }

    const enemyPos = { x: target.x, y: target.y, z: target.z };
    this.scene3d.setTpsCameraTarget(
      attackerPos,
      enemyPos,
      angles.aimYaw,
      this.aimRangeRatio,
      traj.hitPoint
    );
    this.scene3d.updateSmashAimVisuals({
      attackerPos,
      enemyPos,
      baseYaw: angles.baseYaw,
      fanHalfAngle: angles.fanHalfAngle,
      aimRangeRatio: this.aimRangeRatio,
      traj,
      directHqMode: false,
    });
  }

  private computeSmashAimPhaseLabel(attacker?: UnitState): string {
    if (this.smashTarget?.kind === 'hq') return '本丸ダイレクト攻撃(装甲硬)';
    if (this.aimTriggerLabel) return this.aimTriggerLabel;
    if (this.aimIsFlank) return '裏取り FLANK +30%!';
    if (attacker?.isRanged) return '遠距離スナイプ調整';
    return 'ドラッグで角度・飛距離調整';
  }

  private computeSmashAimBadgeClass(): string {
    if (this.phase !== 'smash_aim') return '';
    if (this.aimTriggerKind === 'hq_crash') return 'trig-hq';
    if (this.aimTriggerKind === 'combo') return 'trig-combo';
    if (this.aimTriggerKind === 'facility') return 'trig-facility';
    return '';
  }

  private firePlayerSmash(): void {
    if (this.phase !== 'smash_aim' || this.smashFiredLock) return;
    const attacker = this.units.find((u) => u.id === this.selectedUnitId);
    const st = this.smashTarget;
    const angles = this.computeCurrentAimAngles();
    if (!attacker || !st || !angles) return;

    this.smashFiredLock = true;
    const timing = evaluateTimingGauge(this.timingVal01);

    this.physicsEndsTurn = true;
    this.physicsAccum = 0;
    this.physicsBannerLabel = 'チェイン中';
    for (const u of this.units) {
      u.panelCooldowns = {};
      u.facilityTriggerCounts = {};
      u.unitHitCooldowns = {};
      u.wallHitCooldown = 0;
      u.groundBounceCooldown = 0;
      u.slamBounceBoost = false;
      u.hasImpactedOnce = false;
      u.postImpactDecayScale = 1.0;
      u.postImpactBounceBonus = 0;
    }
    this.turnCtx = {
      activePlayer: this.activePlayer,
      attackerId: attacker.id,
      combo: 0,
      turnElapsed: 0,
      followUpsThisTurn: 0,
    };

    let initEvents: PhysicsEvent[] = [];
    if (st.kind === 'hq') {
      const hq = this.facilities.find((f) => f.id === st.facilityId);
      if (!hq) return;
      initEvents = this.physics.initiateDirectHqSmash(
        attacker,
        hq,
        timing,
        this.turnCtx
      );
    } else {
      const target = this.units.find((u) => u.id === st.unitId);
      if (!target) return;
      initEvents = this.physics.initiateSmash(
        attacker,
        target,
        angles.aimYaw,
        this.aimRangeRatio,
        timing,
        this.turnCtx,
        this.units,
        this.facilities,
        false
      );
    }

    this.phase = 'physics';
    this.smashDragMode = 'aim';
    this.scene3d.resetTpsOrbit();
    this.matchStats.currentTurnFollowUps = 0;
    this.scene3d.updateSmashAimVisuals(null);
    this.scene3d.cameraLocked = false;
    this.scene3d.setOverviewMode(this.getViewerPlayer(), false);

    this.handlePhysicsEvents(initEvents);
    this.renderUI();
  }

  // ===========================================================================
  // Canvas 2D Drag & Camera Orbit Input (State B: Aim OR 360° View Orbit!)
  // ===========================================================================
  private bindCanvasPointers(): void {
    const el = this.canvasWrap;

    el.addEventListener('contextmenu', (e) => {
      if (this.phase === 'smash_aim') e.preventDefault();
    });

    el.addEventListener(
      'wheel',
      (e: WheelEvent) => {
        if (this.phase === 'smash_aim') {
          e.preventDefault();
          this.scene3d.zoomTpsBy(e.deltaY * 0.008);
        }
      },
      { passive: false }
    );

    el.addEventListener('pointerdown', (e: PointerEvent) => {
      const isRightMouse = e.button === 2 && e.pointerType === 'mouse';
      if (e.button !== 0 && !isRightMouse && e.pointerType === 'mouse') return;

      this.activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

      if (isRightMouse && this.phase === 'smash_aim') {
        this.rightMouseOrbiting = true;
        this.dragPointerId = e.pointerId;
        return;
      }

      if (this.activePointers.size === 1) {
        this.rightMouseOrbiting = false;
        this.dragPointerId = e.pointerId;
        this.pointerStartX = e.clientX;
        this.pointerStartY = e.clientY;
        if (this.phase === 'smash_aim') {
          this.swipeStartRatio = this.aimOffsetRatio;
          this.swipeStartRange = this.aimRangeRatio;
        }
      } else if (this.activePointers.size === 2 && this.phase === 'smash_aim') {
        const pts = Array.from(this.activePointers.values());
        this.lastTwoFingerCenter = {
          x: (pts[0].x + pts[1].x) * 0.5,
          y: (pts[0].y + pts[1].y) * 0.5,
        };
        this.lastPinchDist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
      }
    });

    window.addEventListener('pointermove', (e: PointerEvent) => {
      const prev = this.activePointers.get(e.pointerId);
      if (!prev) return;
      const dx = e.clientX - prev.x;
      const dy = e.clientY - prev.y;
      this.activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

      if (this.phase !== 'smash_aim') return;

      // Two-finger touch drag/pinch: always orbit & zoom camera around the dotted trajectory!
      if (this.activePointers.size === 2) {
        const pts = Array.from(this.activePointers.values());
        const cx = (pts[0].x + pts[1].x) * 0.5;
        const cy = (pts[0].y + pts[1].y) * 0.5;
        const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
        if (this.lastTwoFingerCenter) {
          this.scene3d.orbitTpsBy(
            (cx - this.lastTwoFingerCenter.x) * 1.15,
            (cy - this.lastTwoFingerCenter.y) * 1.15
          );
        }
        if (this.lastPinchDist > 10) {
          this.scene3d.zoomTpsBy((this.lastPinchDist - dist) * 0.032);
        }
        this.lastTwoFingerCenter = { x: cx, y: cy };
        this.lastPinchDist = dist;
        return;
      }

      if (this.activePointers.size === 1 && e.pointerId === this.dragPointerId) {
        if (this.rightMouseOrbiting || this.smashDragMode === 'camera') {
          this.scene3d.orbitTpsBy(dx, dy);
          return;
        }
        const totalDx = e.clientX - this.pointerStartX;
        const totalDy = e.clientY - this.pointerStartY;
        const w = Math.max(260, window.innerWidth * 0.52);
        const h = Math.max(300, window.innerHeight * 0.44);
        this.aimOffsetRatio = clamp(
          this.swipeStartRatio - totalDx / (w * 0.5),
          -1,
          1
        );
        this.aimRangeRatio = clamp(
          this.swipeStartRange - totalDy / h,
          AIM_RANGE.min,
          AIM_RANGE.max
        );
        this.refreshSmashAimVisuals();
      }
    });

    const onUp = (e: PointerEvent) => {
      this.activePointers.delete(e.pointerId);
      if (this.activePointers.size < 2) {
        this.lastTwoFingerCenter = null;
        this.lastPinchDist = 0;
      }
      if (this.activePointers.size === 1) {
        const [remId, remPos] = Array.from(this.activePointers.entries())[0];
        this.dragPointerId = remId;
        this.pointerStartX = remPos.x;
        this.pointerStartY = remPos.y;
        this.swipeStartRatio = this.aimOffsetRatio;
        this.swipeStartRange = this.aimRangeRatio;
      } else if (this.activePointers.size === 0) {
        this.dragPointerId = null;
        this.rightMouseOrbiting = false;
      }
    };
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  }

  // ===========================================================================
  // Main Simulation & Render Loop
  // ===========================================================================
  private tick(dt: number): void {
    for (const f of this.facilities) {
      if (f.animTimer > 0) f.animTimer = Math.max(0, f.animTimer - dt);
    }
    for (const u of this.units) {
      if (u.lungeTimer > 0) u.lungeTimer = Math.max(0, u.lungeTimer - dt);
    }

    if (this.phase === 'lobby' && this.activeLobbyTab !== 'map') {
      this.scene3d.orbitBy(dt * 10, 0);
    }

    if (this.phase === 'tactics' && this.cpuThinkTimer >= 0) {
      this.cpuThinkTimer -= dt;
      if (this.cpuThinkTimer < 0) {
        this.executeCpuStep();
      }
    }

    if (this.phase === 'smash_aim') {
      this.timingPhase += dt * 4.4;
      this.timingVal01 = Math.pow(Math.sin(this.timingPhase) * 0.5 + 0.5, 0.92);
      this.updateTimingGaugeDOM();
    } else if (this.phase === 'physics' && this.turnCtx) {
      this.stepPhysicsPhase(dt);
    }

    const viewer = this.getViewerPlayer();
    const targetedUnitId =
      this.phase === 'smash_aim' && this.smashTarget?.kind === 'unit'
        ? this.smashTarget.unitId
        : null;

    const forceVisibleUnitIds = new Set<string>();
    if (this.phase === 'physics') {
      if (this.turnCtx?.attackerId) forceVisibleUnitIds.add(this.turnCtx.attackerId);
      for (const g of this.settleGlides) forceVisibleUnitIds.add(g.unit.id);
    }

    this.scene3d.syncAndRender(
      dt,
      this.units,
      this.facilities,
      viewer,
      this.turnCtx?.activePlayer ?? this.activePlayer,
      this.visionCells,
      this.selectedUnitId,
      targetedUnitId,
      null,
      this.phase,
      forceVisibleUnitIds
    );

    this.updateWorldHpTags(forceVisibleUnitIds);
  }

  private updateTimingGaugeDOM(): void {
    const maskEl = document.getElementById('timing-gauge-mask');
    const cursorEl = document.getElementById('timing-gauge-cursor');
    const pct = clamp(this.timingVal01 * 100, 0, 100);
    if (maskEl) maskEl.style.height = `${100 - pct}%`;
    if (cursorEl) cursorEl.style.bottom = `${pct}%`;
  }

  private stepPhysicsPhase(dt: number): void {
    if (!this.turnCtx) return;

    if (this.settleTimer >= 0) {
      this.settleTimer += dt;
      const dur = 0.22;
      const t = Math.min(1, this.settleTimer / dur);
      const ease = 1 - (1 - t) * (1 - t);
      for (const g of this.settleGlides) {
        g.unit.x = g.fromX + (g.toX - g.fromX) * ease;
        g.unit.y = g.fromY + (g.toY - g.fromY) * ease;
        g.unit.z = g.fromZ + (g.toZ - g.fromZ) * ease;
      }
      if (t >= 1) {
        this.settleTimer = -1;
        this.settleGlides = [];
        this.finishPhysicsTurn();
      }
      return;
    }

    if (this.hitStopRemaining > 0) {
      this.hitStopRemaining = Math.max(0, this.hitStopRemaining - dt);
      return;
    }

    // Deterministic fixed-timestep accumulator matching predictSmashTrajectory's PHYSICS.fixedDt!
    this.physicsAccum += Math.min(dt, 0.05);
    let allSettled = false;
    let stepped = false;
    while (this.physicsAccum >= PHYSICS.fixedDt) {
      this.physicsAccum -= PHYSICS.fixedDt;
      stepped = true;
      const stepRes = this.physics.step(
        PHYSICS.fixedDt,
        this.units,
        this.facilities,
        this.turnCtx
      );
      allSettled = stepRes.allSettled;
      this.handlePhysicsEvents(stepRes.events);
      if (this.hitStopRemaining > 0 || this.checkVictoryState()) {
        this.physicsAccum = 0;
        break;
      }
    }

    const check = this.checkVictoryState();
    if (check) {
      if (this.postKoDelay < 0) {
        this.postKoDelay = 0.88;
      } else {
        this.postKoDelay -= dt;
        if (this.postKoDelay <= 0) {
          this.physics.settleFlyingUnitsToGrid(this.units, this.facilities, true);
          this.onBattleOver(check.winner, check.reason);
          return;
        }
      }
      return;
    }

    // Ensure at least 0.95s of 3D impact showcase even on direct HQ hits or 1-hit KOs
    if (stepped && allSettled && this.turnCtx.turnElapsed >= 0.95) {
      this.settleGlides = this.physics.settleFlyingUnitsToGrid(
        this.units,
        this.facilities,
        false
      );
      if (this.settleGlides.length === 0) {
        this.finishPhysicsTurn();
      } else {
        this.settleTimer = 0;
      }
    }
  }

  private checkVictoryState(): { winner: PlayerId; reason: VictoryReason } | null {
    const p1Hq = this.facilities.find((f) => f.type === 'hq' && f.owner === 1);
    const p2Hq = this.facilities.find((f) => f.type === 'hq' && f.owner === 2);

    if (p2Hq && p2Hq.durability <= 0) {
      return { winner: 1, reason: 'hq_destroyed' };
    }
    if (p1Hq && p1Hq.durability <= 0) {
      return { winner: 2, reason: 'hq_destroyed' };
    }

    const p1Alive = this.units.filter((u) => u.owner === 1 && u.alive).length;
    const p2Alive = this.units.filter((u) => u.owner === 2 && u.alive).length;
    if (p2Alive === 0) return { winner: 1, reason: 'annihilation' };
    if (p1Alive === 0) return { winner: 2, reason: 'annihilation' };

    return null;
  }

  private handlePhysicsEvents(events: PhysicsEvent[]): void {
    if (events.length === 0) return;

    let comboChanged = false;
    const ctxPlayer = this.turnCtx?.activePlayer ?? this.activePlayer;
    const viewer = this.getViewerPlayer();
    for (const ev of events) {
      // Fog protection: never leak an unrevealed enemy HQ's 3D world position via CORE SHOCK!
      let hideWorldEffect = false;
      if (ev.kind === 'hq_shock' && ev.targetFacilityId) {
        const hq = this.facilities.find((f) => f.id === ev.targetFacilityId);
        if (hq && hq.owner !== viewer && !hq.revealedBy[viewer]) {
          hideWorldEffect = true;
          this.pushSimpleNotice(`撃破連動で敵本丸に衝撃 -${ev.damage ?? 350}!`);
        }
      }

      if (!hideWorldEffect) {
        this.scene3d.spawnEventVfx(ev);
      }
      if (ev.hitStopSec && ev.hitStopSec > this.hitStopRemaining) {
        this.hitStopRemaining = ev.hitStopSec;
      }
      if (ev.combo && ev.combo > this.displayCombo) {
        this.displayCombo = ev.combo;
        comboChanged = true;
        if (ctxPlayer === 1 && ev.combo > this.matchStats.maxCombo) {
          this.matchStats.maxCombo = ev.combo;
        }
      }
      if (ctxPlayer === 1) {
        if (ev.kind === 'hq_crash') {
          this.matchStats.hqCrashHits += 1;
        }
        if (ev.kind === 'ko') {
          if (ev.aerialKo) this.matchStats.aerialKos += 1;
          if (ev.spikeKo) this.matchStats.spikeKos += 1;
        }
      }
      if (!hideWorldEffect && (ev.label || ev.damage !== undefined)) {
        this.spawnPopup(ev);
      }
    }

    if (this.turnCtx && ctxPlayer === 1) {
      this.matchStats.currentTurnFollowUps = this.turnCtx.followUpsThisTurn;
      if (this.turnCtx.followUpsThisTurn > this.matchStats.totalFollowUpsInBestTurn) {
        this.matchStats.totalFollowUpsInBestTurn = this.turnCtx.followUpsThisTurn;
      }
    }

    const unlocked = evaluateAchievements(this.matchStats, { matchFinished: false });
    if (unlocked.length > 0) this.pushAchievementToasts(unlocked);

    if (comboChanged) this.updateComboBannerDOM();
  }

  private finishPhysicsTurn(): void {
    updateFogOfWar(1, this.units, this.facilities);
    updateFogOfWar(2, this.units, this.facilities);
    this.visionCells = computeVisionCells(this.getViewerPlayer(), this.units);
    this.turnCtx = null;

    const check = this.checkVictoryState();
    if (check) {
      this.onBattleOver(check.winner, check.reason);
      return;
    }

    // If this 3D physics sequence was a Trap / Overwatch interrupt mid-turn, resume current player's turn!
    if (!this.physicsEndsTurn) {
      this.phase = 'tactics';
      this.displayCombo = 0;
      for (const u of this.units) {
        u.panelCooldowns = {};
        u.facilityTriggerCounts = {};
        u.unitHitCooldowns = {};
        u.followUpUsed = false;
      }

      if (this.isCpuMatch() && this.activePlayer === 2) {
        if (this.apRemaining > 0) {
          this.cpuStage = 'think';
          this.cpuActionCaption = `${this.rivalLabel} 次の行動を検討中...`;
          this.cpuThinkTimer = 0.95;
          this.renderUI();
        } else {
          this.cpuStage = 'end_wait';
          this.cpuActionCaption = `${this.rivalLabel} 行動終了`;
          this.cpuThinkTimer = 0.7;
          this.renderUI();
        }
        return;
      }

      // Human player resumes with remaining AP (e.g., Tank soaked Overwatch, now flank with 2nd unit!)
      const nextUnmoved =
        this.units.find(
          (u) => u.alive && u.owner === this.activePlayer && !u.movedThisTurn
        ) ?? this.units.find((u) => u.alive && u.owner === this.activePlayer);
      if (nextUnmoved) {
        this.selectFriendlyUnit(nextUnmoved.id);
      } else {
        this.renderUI();
      }
      return;
    }

    // Normal Smash Attack ended the turn
    this.matchStats.turnsPlayed += 1;
    const nextPlayer: PlayerId = this.activePlayer === 1 ? 2 : 1;
    if (this.battleMode === 'local') {
      this.activePlayer = nextPlayer;
      this.phase = 'handoff';
      this.renderUI();
    } else {
      this.beginTurnFor(nextPlayer);
    }
  }

  private onBattleOver(winner: PlayerId, reason: VictoryReason): void {
    this.winner = winner;
    this.victoryReason = reason;
    this.phase = 'game_over';
    this.postKoDelay = -1;

    for (const f of this.facilities) {
      f.revealedBy[1] = true;
      f.revealedBy[2] = true;
    }

    const playerWon = this.battleMode === 'local' ? true : winner === 1;
    if (this.battleMode === 'story' && winner === 1) {
      recordStageClear(this.currentStoryStage.id);
    }
    if (this.battleMode === 'online_rank') {
      const delta = winner === 1 ? 28 : -12;
      updateTrophies(delta);
      this.lastTrophyDelta = delta;
    }

    const winnerAlive = this.units.filter(
      (u) => u.owner === winner && u.alive
    ).length;
    const unlocked = evaluateAchievements(this.matchStats, {
      matchFinished: true,
      playerWon,
      flawlessWinner: playerWon && winnerAlive === 3,
    });
    if (unlocked.length > 0) this.pushAchievementToasts(unlocked);

    this.renderUI();
  }

  // ===========================================================================
  // Popups & Fog-Aware 3D HP Bars
  // ===========================================================================
  private spawnPopup(ev: PhysicsEvent): void {
    const screen = this.scene3d.projectToScreen(ev.position);
    if (!screen.visible) return;

    const div = document.createElement('div');
    div.className = 'popup-item';
    div.style.left = `${screen.x}px`;
    div.style.top = `${screen.y}px`;
    div.style.color = ev.color ?? '#ffffff';

    const labelHtml = ev.label ? `<span class="pop-label">${ev.label}</span>` : '';
    const dmgHtml =
      ev.damage !== undefined ? `<span class="pop-dmg">-${ev.damage}</span>` : '';
    div.innerHTML = `${labelHtml}${dmgHtml}`;

    this.popupLayer.appendChild(div);
    window.setTimeout(() => div.remove(), 880);
  }

  private clearOverlayTags(): void {
    for (const item of this.hpTagEls.values()) item.root.remove();
    this.hpTagEls.clear();
    for (const item of this.hqTagEls.values()) item.root.remove();
    this.hqTagEls.clear();
  }

  private updateWorldHpTags(forceVisibleUnitIds: Set<string> = new Set()): void {
    const show3DTags = this.phase === 'smash_aim' || this.phase === 'physics';
    const viewer = this.getViewerPlayer();

    if (!show3DTags) {
      for (const item of this.hpTagEls.values()) item.root.style.display = 'none';
      for (const item of this.hqTagEls.values()) item.root.style.display = 'none';
      return;
    }

    const targetedUnitId =
      this.phase === 'smash_aim' && this.smashTarget?.kind === 'unit'
        ? this.smashTarget.unitId
        : null;

    const liveUnitIds = new Set<string>();
    for (const u of this.units) {
      if (!u.alive) continue;
      liveUnitIds.add(u.id);

      let tag = this.hpTagEls.get(u.id);
      if (!tag) {
        const root = document.createElement('div');
        root.className = `unit-hp-tag p${u.owner}`;
        root.innerHTML = `<div class="unit-hp-bar"><div class="unit-hp-fill"></div></div>`;
        const fill = root.querySelector('.unit-hp-fill') as HTMLElement;
        this.popupLayer.appendChild(root);
        tag = { root, fill };
        this.hpTagEls.set(u.id, tag);
      }

      const visibleToViewer =
        u.owner === viewer ||
        u.flying ||
        u.lungeTimer > 0 ||
        u.id === targetedUnitId ||
        forceVisibleUnitIds.has(u.id) ||
        this.visionCells.has(`${u.col},${u.row}`);

      if (!visibleToViewer) {
        tag.root.style.display = 'none';
        continue;
      }

      const proj = this.scene3d.projectToScreen({
        x: u.x,
        y: u.y + u.height + 0.55,
        z: u.z,
      });

      if (!proj.visible) {
        tag.root.style.display = 'none';
      } else {
        tag.root.style.display = 'flex';
        tag.root.style.left = `${proj.x}px`;
        tag.root.style.top = `${proj.y}px`;
        const pct = Math.max(0, Math.min(100, (u.hp / u.maxHp) * 100));
        tag.fill.style.width = `${pct}%`;
      }
    }

    for (const [id, tag] of this.hpTagEls.entries()) {
      if (!liveUnitIds.has(id)) {
        tag.root.remove();
        this.hpTagEls.delete(id);
      }
    }

    const liveHqIds = new Set<string>();
    for (const f of this.facilities) {
      if (f.type !== 'hq' || f.durability <= 0) continue;
      liveHqIds.add(f.id);

      let htag = this.hqTagEls.get(f.id);
      if (!htag) {
        const root = document.createElement('div');
        root.className = `hq-hp-tag p${f.owner}`;
        root.innerHTML = `
          <span class="hq-hp-lbl"></span>
          <div class="hq-hp-bar"><div class="hq-hp-fill"></div></div>
        `;
        const fill = root.querySelector('.hq-hp-fill') as HTMLElement;
        const lbl = root.querySelector('.hq-hp-lbl') as HTMLElement;
        this.popupLayer.appendChild(root);
        htag = { root, fill, lbl };
        this.hqTagEls.set(f.id, htag);
      }

      const isRevealed = f.owner === viewer || f.revealedBy[viewer];
      if (!isRevealed) {
        htag.root.style.display = 'none';
        continue;
      }

      const proj = this.scene3d.projectToScreen({
        x: f.x,
        y: f.height + 0.65,
        z: f.z,
      });

      if (!proj.visible) {
        htag.root.style.display = 'none';
      } else {
        htag.root.style.display = 'flex';
        htag.root.style.left = `${proj.x}px`;
        htag.root.style.top = `${proj.y}px`;
        htag.lbl.textContent = `P${f.owner} 本丸 ${f.durability}`;
        const pct = clamp((f.durability / f.maxDurability) * 100, 0, 100);
        htag.fill.style.width = `${pct}%`;
      }
    }

    for (const [id, htag] of this.hqTagEls.entries()) {
      if (!liveHqIds.has(id)) {
        htag.root.remove();
        this.hqTagEls.delete(id);
      }
    }
  }

  private pushAchievementToasts(defs: AchievementDef[]): void {
    this.toasts.push(...defs);
    this.renderToastStack();
    window.setTimeout(() => {
      this.toasts.splice(0, defs.length);
      this.renderToastStack();
    }, 2800);
  }

  private pushSimpleNotice(msg: string): void {
    this.statusNotice = msg;
    window.setTimeout(() => {
      if (this.statusNotice === msg) {
        this.statusNotice = '';
        if (this.phase === 'tactics' || this.phase === 'lobby') {
          this.renderUI();
        }
      }
    }, 2200);
  }

  private renderToastStack(): void {
    let stack = this.uiRoot.querySelector('.toast-stack') as HTMLElement | null;
    if (!stack) {
      stack = document.createElement('div');
      stack.className = 'toast-stack';
      this.uiRoot.appendChild(stack);
    }
    stack.innerHTML = this.toasts
      .map(
        (a) =>
          `<div class="ach-toast">${ICONS.trophy}<span>実績解除: ${a.title}</span></div>`
      )
      .join('');
  }

  private updateComboBannerDOM(): void {
    const banner = this.uiRoot.querySelector('.combo-banner');
    if (!banner) return;
    if (this.displayCombo >= 2) {
      banner.classList.add('active');
      const numEl = banner.querySelector('.combo-num');
      const multEl = banner.querySelector('.combo-mult');
      if (numEl) numEl.textContent = String(this.displayCombo);
      if (multEl) {
        multEl.textContent = `x${getComboMultiplier(this.displayCombo).toFixed(2)}`;
      }
    } else {
      banner.classList.remove('active');
    }
  }

  // ===========================================================================
  // UI Rendering
  // ===========================================================================
  private renderUI(): void {
    if (this.phase === 'lobby') {
      this.renderLobbyUI();
      this.renderToastStack();
      return;
    }

    if (this.phase === 'handoff') {
      this.renderHandoffUI();
      this.renderToastStack();
      return;
    }

    if (this.phase === 'tactics') {
      this.renderTactics2DMapUI();
      this.renderToastStack();
      return;
    }

    this.render3DBattleOverlayUI();
    this.renderToastStack();
  }

  private renderLobbyUI(): void {
    const save = loadSaveData();
    const activeMap = this.savedMaps[this.playerMapIdx];

    let tabBodyHtml = '';
    if (this.activeLobbyTab === 'story') {
      tabBodyHtml = `
        <div class="lobby-panel">
          <div class="deck-summary-strip">
            <img class="hero-banner-bg" src="${getHeroBannerUrl()}" alt="SMASH BORDERS ARENA" />
            <div class="hero-banner-scrim"></div>
            <div class="hero-banner-content">
              <div class="dss-units">
                ${this.playerSquad
                  .map(
                    (ut) =>
                      `<div class="dss-unit-icon" title="${UNIT_SPECS[ut].name}">${getUnitAvatarHtml(ut)}</div>`
                  )
                  .join('')}
              </div>
              <div class="dss-map">${activeMap.name}</div>
            </div>
          </div>

          <div class="stage-list">
            ${STORY_STAGES.map((st) => {
              const cleared = save.clearedStages.includes(st.id);
              const stars = Array.from({ length: st.difficulty })
                .map(() => ICONS.starFill)
                .join('');
              return `
                <div class="stage-card ${cleared ? 'cleared' : ''}">
                  <div class="stage-left">
                    <div class="stage-head-row">
                      <span class="stage-title">${st.title}</span>
                      ${cleared ? `<span class="stage-clear-tag">CLEAR</span>` : ''}
                    </div>
                    <div class="stage-sub">${st.subtitle}</div>
                    <div class="stage-meta-row">
                      <span class="stars-row">${stars}</span>
                      <span class="enemy-mini-icons">
                        ${st.enemySquad
                          .map((eu) => `<span class="enemy-mini-avatar">${getUnitAvatarHtml(eu)}</span>`)
                          .join('')}
                      </span>
                    </div>
                  </div>
                  <button
                    class="battle-go-btn"
                    data-act="start-story"
                    data-stage="${st.id}"
                    aria-label="${st.title}に出撃"
                  >
                    出撃
                  </button>
                </div>
              `;
            }).join('')}
          </div>
        </div>
      `;
    } else if (this.activeLobbyTab === 'map') {
      const cost = computeHalfMapCost(this.editingPreset);
      const val = validateHalfMap(this.editingPreset);

      const facOverlays: string[] = [];
      const pushOverlay = (
        type: FacilityType,
        lc: number,
        lr: number,
        lyaw: number
      ) => {
        const spec = FACILITY_SPECS[type];
        const leftPct = (lc / GRID.cols) * 100;
        const topPct = (lr / GRID.halfRows) * 100;
        const wPct = (spec.spanCols / GRID.cols) * 100;
        const hPct = (spec.spanRows / GRID.halfRows) * 100;
        const deg = Math.round(((Math.PI - lyaw) * 180) / Math.PI);
        const rotStyle =
          type === 'bumper' || type === 'accel' || type === 'springtrap'
            ? `transform: rotate(${deg}deg);`
            : '';
        facOverlays.push(`
          <div class="hm-fac-overlay" style="left:${leftPct}%;top:${topPct}%;width:${wPct}%;height:${hPct}%;">
            <div class="hm-fac-box ${type === 'hq' ? 'hq' : ''} ${spec.climbable ? 'climbable' : ''}">
              <div style="width:100%;height:100%;display:flex;align-items:center;justify-content:center;${rotStyle}">
                ${getFacilitySvg(type)}
              </div>
            </div>
          </div>
        `);
      };

      pushOverlay('hq', this.editingPreset.hqLocalCol, this.editingPreset.hqLocalRow, Math.PI);
      for (const it of this.editingPreset.items) {
        pushOverlay(it.type, it.localCol, it.localRow, it.localYaw);
      }

      const gridCells: string[] = [];
      for (let lr = 0; lr < GRID.halfRows; lr++) {
        for (let lc = 0; lc < GRID.cols; lc++) {
          gridCells.push(`
            <button
              class="hm-cell ${lr === 0 ? 'front-row' : ''}"
              data-act="hm-cell"
              data-lc="${lc}"
              data-lr="${lr}"
              aria-label="陣地マス ${lc},${lr}"
            ></button>
          `);
        }
      }

      tabBodyHtml = `
        <div class="lobby-panel">
          <div class="slot-tabs-row">
            ${this.savedMaps
              .map(
                (m, idx) => `
                  <button
                    class="slot-tab-btn ${idx === this.playerMapIdx ? 'active' : ''}"
                    data-act="select-map-slot"
                    data-idx="${idx}"
                  >
                    ${m.name.slice(0, 6)}
                  </button>
                `
              )
              .join('')}
          </div>

          <div class="editor-status-bar">
            <span>10×6 陣地コスト <strong style="color:${cost > MAP_BUDGET_MAX ? '#f87171' : '#38bdf8'}">${cost} / ${MAP_BUDGET_MAX}</strong></span>
            <span style="color:${val.valid ? '#34d399' : '#f87171'}">${
              this.editorError || (val.valid ? '自動保存済・出撃可' : val.reason)
            }</span>
          </div>

          <div class="half-map-board">
            ${facOverlays.join('')}
            <div class="half-map-cells">
              ${gridCells.join('')}
            </div>
          </div>

          <div style="display:flex;justify-content:space-between;align-items:center;">
            <span style="font-size:11px;color:var(--text-sub);font-weight:700;">同じ施設を再タップで90°回転</span>
            <button class="float-btn" style="height:34px;padding:0 10px;" data-act="editor-rotate">
              ${ICONS.rotateRight}<span>配置向き回転</span>
            </button>
          </div>

          <div class="editor-palette">
            <button class="tool-card-btn ${this.editorTool === 'hq' ? 'selected' : ''}" data-act="editor-tool" data-tool="hq">
              ${getFacilitySvg('hq')}<span>本丸</span>
            </button>
            ${EDITABLE_FACILITY_LIST.map((ft) => {
              const sp = FACILITY_SPECS[ft];
              return `
                <button class="tool-card-btn ${this.editorTool === ft ? 'selected' : ''}" data-act="editor-tool" data-tool="${ft}">
                  ${getFacilitySvg(ft)}<span>${sp.name.slice(0, 3)}(${sp.cost})</span>
                </button>
              `;
            }).join('')}
            <button class="tool-card-btn ${this.editorTool === 'erase' ? 'selected' : ''}" data-act="editor-tool" data-tool="erase">
              ${ICONS.erase}<span>削除</span>
            </button>
          </div>
        </div>
      `;
    } else if (this.activeLobbyTab === 'chara') {
      const uSpec = UNIT_SPECS[this.inspectedUnitType];
      tabBodyHtml = `
        <div class="lobby-panel">
          <div class="deck-slots-row">
            ${this.playerSquad
              .map(
                (ut, sIdx) => `
                  <button
                    class="deck-slot-card ${sIdx === this.activeDeckSlotIdx ? 'active' : ''}"
                    data-act="select-deck-slot"
                    data-slot="${sIdx}"
                    aria-label="編成枠${sIdx + 1} ${UNIT_SPECS[ut].name}"
                  >
                    <span class="deck-slot-idx">SLOT ${sIdx + 1}</span>
                    <div class="deck-slot-avatar">${getUnitAvatarHtml(ut)}</div>
                    <span class="deck-slot-name">${UNIT_SPECS[ut].name}</span>
                  </button>
                `
              )
              .join('')}
          </div>

          <div class="roster-grid">
            ${UNIT_TYPE_LIST.map((ut) => {
              const sp = UNIT_SPECS[ut];
              return `
                <button
                  class="roster-btn ${this.inspectedUnitType === ut ? 'selected' : ''}"
                  data-act="assign-chara"
                  data-unit="${ut}"
                  aria-label="${sp.name}を編成"
                >
                  <div class="roster-avatar">${getUnitAvatarHtml(ut)}</div>
                  <div class="roster-name">${sp.name}</div>
                  <div class="roster-role">${sp.roleLabel}</div>
                </button>
              `;
            }).join('')}
          </div>

          <div class="unit-Inspect-card">
            <div style="display:flex;align-items:center;gap:10px;">
              <div class="inspect-avatar">${getUnitAvatarHtml(this.inspectedUnitType)}</div>
              <div style="flex:1;min-width:0;">
                <div class="uic-head">
                  <span class="uic-name">${uSpec.name}</span>
                  <span class="uic-role">${uSpec.roleLabel}</span>
                </div>
                <p class="uic-desc" style="margin-top:3px;">${uSpec.detailDesc}</p>
              </div>
            </div>
            <div class="stat-row">
              <div class="stat-box">
                <div class="stat-val">${uSpec.maxHp}</div>
                <div class="stat-lbl">HP</div>
              </div>
              <div class="stat-box">
                <div class="stat-val">${uSpec.moveRange}</div>
                <div class="stat-lbl">移動・視界</div>
              </div>
              <div class="stat-box">
                <div class="stat-val">${uSpec.isRanged ? `${uSpec.attackRange}(高台+1)` : '近接1'}</div>
                <div class="stat-lbl">攻撃射程</div>
              </div>
            </div>
          </div>
        </div>
      `;
    } else if (this.activeLobbyTab === 'online') {
      const myCode = encodeDefenseCode(
        this.playerSquad,
        this.savedMaps[this.playerMapIdx]
      );
      tabBodyHtml = `
        <div class="lobby-panel">
          <div class="online-card">
            <div class="online-rank-banner">
              <div>
                <div class="orb-title">ランクマッチ対戦</div>
                <div class="orb-sub">勝利 +28 / 敗北 -12 トロフィー</div>
              </div>
              <div class="trophy-chip">${ICONS.trophy}<span>${save.trophies}</span></div>
            </div>
            <button
              class="battle-go-btn"
              style="width:100%;height:46px;"
              data-act="start-online-rank"
              ${this.isMatchmaking ? 'disabled' : ''}
            >
              ${this.isMatchmaking ? '対戦相手を検索中...' : 'ランク戦マッチング開始'}
            </button>
          </div>

          <div class="online-card">
            <div>
              <div class="orb-title">防衛コード共有対戦</div>
              <div class="orb-sub">自分の10×6マップ＆編成をコード化してフレンドと対戦</div>
            </div>
            <div class="code-box-row">
              <input name="my-defense-code" class="code-input" type="text" readonly value="${myCode}" aria-label="自分の防衛コード" />
              <button class="float-btn" style="height:40px;" data-act="copy-code" data-code="${myCode}">
                ${ICONS.copy}<span>コピー</span>
              </button>
            </div>
            <div class="code-box-row">
              <input
                id="friend-code-input"
                name="friend-defense-code"
                class="code-input"
                type="text"
                placeholder="相手の防衛コード (SB4-...)"
                value="${this.friendCodeInput}"
                aria-label="相手の防衛コード入力"
              />
              <button class="float-btn primary" style="height:40px;" data-act="start-online-code">
                <span>挑戦</span>
              </button>
            </div>
            ${
              this.statusNotice
                ? `<div style="font-size:11px;font-weight:800;color:#38bdf8;">${this.statusNotice}</div>`
                : ''
            }
          </div>
        </div>
      `;
    } else {
      const p = this.localEditPlayer;
      const curSquad = this.localSquads[p];
      const curMapIdx = this.localMaps[p];

      tabBodyHtml = `
        <div class="lobby-panel">
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
            <button
              class="slot-tab-btn ${p === 1 ? 'active' : ''}"
              style="height:40px;"
              data-act="local-switch-p"
              data-p="1"
            >
              P1 編成設定
            </button>
            <button
              class="slot-tab-btn ${p === 2 ? 'active' : ''}"
              style="height:40px;${p === 2 ? 'border-color:var(--p2);background:rgba(67,20,7,0.9);' : ''}"
              data-act="local-switch-p"
              data-p="2"
            >
              P2 編成設定
            </button>
          </div>

          <div class="slot-tabs-row">
            ${this.savedMaps
              .map(
                (m, idx) => `
                  <button
                    class="slot-tab-btn ${idx === curMapIdx ? 'active' : ''}"
                    data-act="local-map"
                    data-idx="${idx}"
                  >
                    ${m.name.slice(0, 6)}
                  </button>
                `
              )
              .join('')}
          </div>

          <div class="deck-slots-row">
            ${curSquad
              .map(
                (ut, sIdx) => `
                  <button
                    class="deck-slot-card ${sIdx === this.localSlotIdx ? 'active' : ''}"
                    style="color:${p === 1 ? 'var(--p1)' : 'var(--p2)'}"
                    data-act="local-slot"
                    data-slot="${sIdx}"
                  >
                    <span class="deck-slot-idx">P${p} SLOT ${sIdx + 1}</span>
                    <div class="deck-slot-avatar">${getUnitAvatarHtml(ut)}</div>
                    <span class="deck-slot-name">${UNIT_SPECS[ut].name}</span>
                  </button>
                `
              )
              .join('')}
          </div>

          <div class="roster-grid">
            ${UNIT_TYPE_LIST.map((ut) => {
              const sp = UNIT_SPECS[ut];
              return `
                <button class="roster-btn" data-act="local-unit" data-unit="${ut}">
                  <div class="roster-avatar" style="border-color:${p === 1 ? 'var(--p1)' : 'var(--p2)'};">${getUnitAvatarHtml(ut)}</div>
                  <div class="roster-name">${sp.name}</div>
                  <div class="roster-role">${sp.roleLabel}</div>
                </button>
              `;
            }).join('')}
          </div>

          <button
            class="battle-go-btn"
            style="width:100%;height:48px;"
            data-act="start-local-match"
          >
            ローカル1vs1 対戦開始
          </button>
        </div>
      `;
    }

    const achModalHtml = this.showAchievementsModal
      ? this.buildAchievementsModalHtml()
      : '';

    this.uiRoot.innerHTML = `
      <div class="lobby-shell">
        <div class="lobby-topbar">
          <div class="brand-group">
            <div class="brand-mark"></div>
            <span class="brand-title">SMASH BORDERS</span>
          </div>
          <div class="top-right-stats">
            <div class="trophy-chip">${ICONS.trophy}<span>${save.trophies}</span></div>
            <button class="icon-btn" data-act="open-ach" aria-label="実績一覧">${ICONS.check}</button>
          </div>
        </div>

        <div class="lobby-body">
          ${tabBodyHtml}
        </div>

        <nav class="bottom-tab-bar" aria-label="メインメニュー">
          <button class="nav-tab-btn ${this.activeLobbyTab === 'map' ? 'active' : ''}" data-act="tab" data-tab="map">
            ${ICONS.tabMap}<span>マップ</span>
          </button>
          <button class="nav-tab-btn ${this.activeLobbyTab === 'chara' ? 'active' : ''}" data-act="tab" data-tab="chara">
            ${ICONS.tabChara}<span>キャラ</span>
          </button>
          <button class="nav-tab-btn ${this.activeLobbyTab === 'story' ? 'active' : ''}" data-act="tab" data-tab="story">
            ${ICONS.tabStory}<span>ストーリー</span>
          </button>
          <button class="nav-tab-btn ${this.activeLobbyTab === 'online' ? 'active' : ''}" data-act="tab" data-tab="online">
            ${ICONS.tabOnline}<span>オンライン</span>
          </button>
          <button class="nav-tab-btn ${this.activeLobbyTab === 'local' ? 'active' : ''}" data-act="tab" data-tab="local">
            ${ICONS.tabLocal}<span>ローカル</span>
          </button>
        </nav>
      </div>
      ${achModalHtml}
    `;

    this.bindLobbyEvents();
  }

  private bindLobbyEvents(): void {
    this.uiRoot.querySelectorAll<HTMLElement>('[data-act]').forEach((el) => {
      el.addEventListener('click', () => {
        const act = el.dataset.act;
        if (act === 'tab') {
          const nextTab = el.dataset.tab as LobbyTab;
          this.activeLobbyTab = nextTab;
          this.editorError = '';
          this.editingPreset = structuredClone(this.savedMaps[this.playerMapIdx]);
          this.refreshLobby3DBackdrop();
          this.renderUI();
        } else if (act === 'open-ach') {
          this.showAchievementsModal = true;
          this.renderUI();
        } else if (act === 'close-ach') {
          this.showAchievementsModal = false;
          this.renderUI();
        } else if (act === 'start-story') {
          const st =
            STORY_STAGES.find((s) => s.id === el.dataset.stage) ?? STORY_STAGES[0];
          this.startBattle({
            mode: 'story',
            p1Squad: [...this.playerSquad],
            p1Map: this.savedMaps[this.playerMapIdx],
            p2Squad: [...st.enemySquad],
            p2Map: st.enemyMap,
            cpuDifficulty: st.difficulty,
            rivalLabel: `STAGE ${st.stageNum}`,
            stage: st,
          });
        } else if (act === 'select-map-slot') {
          this.playerMapIdx = Number(el.dataset.idx);
          savePlayerConfig(this.playerMapIdx, this.playerSquad);
          this.editingPreset = structuredClone(this.savedMaps[this.playerMapIdx]);
          this.editorError = '';
          this.refreshLobby3DBackdrop();
          this.renderUI();
        } else if (act === 'editor-tool') {
          this.editorTool = el.dataset.tool as MapEditTool;
          this.renderUI();
        } else if (act === 'editor-rotate') {
          this.editorYaw += Math.PI / 2;
          this.renderUI();
        } else if (act === 'hm-cell') {
          const lc = Number(el.dataset.lc);
          const lr = Number(el.dataset.lr);
          this.applyHalfMapEdit(lc, lr);
        } else if (act === 'select-deck-slot') {
          this.activeDeckSlotIdx = Number(el.dataset.slot);
          this.inspectedUnitType = this.playerSquad[this.activeDeckSlotIdx];
          this.renderUI();
        } else if (act === 'assign-chara') {
          const ut = el.dataset.unit as UnitType;
          this.inspectedUnitType = ut;
          this.playerSquad[this.activeDeckSlotIdx] = ut;
          this.activeDeckSlotIdx = (this.activeDeckSlotIdx + 1) % 3;
          savePlayerConfig(this.playerMapIdx, this.playerSquad);
          this.renderUI();
        } else if (act === 'start-online-rank') {
          if (this.isMatchmaking) return;
          this.isMatchmaking = true;
          this.renderUI();
          const save = loadSaveData();
          window.setTimeout(() => {
            if (this.phase !== 'lobby') return;
            this.isMatchmaking = false;
            const rival = generateRankedOpponent(save.trophies);
            this.startBattle({
              mode: 'online_rank',
              p1Squad: [...this.playerSquad],
              p1Map: this.savedMaps[this.playerMapIdx],
              p2Squad: rival.squad,
              p2Map: rival.map,
              cpuDifficulty: rival.difficulty,
              rivalLabel: rival.rivalName,
            });
          }, 700);
        } else if (act === 'copy-code') {
          const code = el.dataset.code ?? '';
          this.friendCodeInput = code;
          if (navigator.clipboard?.writeText) {
            navigator.clipboard.writeText(code).catch(() => {});
          }
          this.pushSimpleNotice('防衛コードをコピーしました');
          this.renderUI();
        } else if (act === 'start-online-code') {
          const inputEl = document.getElementById(
            'friend-code-input'
          ) as HTMLInputElement | null;
          const raw = inputEl ? inputEl.value : this.friendCodeInput;
          this.friendCodeInput = raw;
          const decoded = decodeDefenseCode(raw);
          if (!decoded) {
            this.pushSimpleNotice('有効な防衛コードを入力してください');
            this.renderUI();
            return;
          }
          this.startBattle({
            mode: 'online_code',
            p1Squad: [...this.playerSquad],
            p1Map: this.savedMaps[this.playerMapIdx],
            p2Squad: decoded.squad,
            p2Map: decoded.map,
            cpuDifficulty: 4,
            rivalLabel: 'CODE RIVAL',
          });
        } else if (act === 'local-switch-p') {
          this.localEditPlayer = Number(el.dataset.p) as PlayerId;
          this.localSlotIdx = 0;
          this.renderUI();
        } else if (act === 'local-map') {
          this.localMaps[this.localEditPlayer] = Number(el.dataset.idx);
          this.renderUI();
        } else if (act === 'local-slot') {
          this.localSlotIdx = Number(el.dataset.slot);
          this.renderUI();
        } else if (act === 'local-unit') {
          const ut = el.dataset.unit as UnitType;
          this.localSquads[this.localEditPlayer][this.localSlotIdx] = ut;
          this.localSlotIdx = (this.localSlotIdx + 1) % 3;
          this.renderUI();
        } else if (act === 'start-local-match') {
          this.startBattle({
            mode: 'local',
            p1Squad: [...this.localSquads[1]],
            p1Map: this.savedMaps[this.localMaps[1]],
            p2Squad: [...this.localSquads[2]],
            p2Map: this.savedMaps[this.localMaps[2]],
            rivalLabel: 'P2',
          });
        }
      });
    });

    const inputEl = document.getElementById(
      'friend-code-input'
    ) as HTMLInputElement | null;
    if (inputEl) {
      inputEl.addEventListener('input', () => {
        this.friendCodeInput = inputEl.value;
      });
    }
  }

  private applyHalfMapEdit(lc: number, lr: number): void {
    this.editorError = '';
    const candidate = structuredClone(this.editingPreset);

    if (this.editorTool === 'erase') {
      const idx = candidate.items.findIndex((it) => {
        const sp = FACILITY_SPECS[it.type];
        return (
          lc >= it.localCol &&
          lc < it.localCol + sp.spanCols &&
          lr >= it.localRow &&
          lr < it.localRow + sp.spanRows
        );
      });
      if (idx >= 0) {
        candidate.items.splice(idx, 1);
      }
    } else if (this.editorTool === 'hq') {
      const hqC = clamp(lc, 0, GRID.cols - 2);
      const hqR = clamp(lr, 2, GRID.halfRows - 2);
      candidate.items = candidate.items.filter((it) => {
        const sp = FACILITY_SPECS[it.type];
        const overlapC = it.localCol < hqC + 2 && it.localCol + sp.spanCols > hqC;
        const overlapR = it.localRow < hqR + 2 && it.localRow + sp.spanRows > hqR;
        return !(overlapC && overlapR);
      });
      candidate.hqLocalCol = hqC;
      candidate.hqLocalRow = hqR;
    } else {
      const spec = FACILITY_SPECS[this.editorTool];
      const placeC = clamp(lc, 0, GRID.cols - spec.spanCols);
      const placeR = clamp(lr, 0, GRID.halfRows - spec.spanRows);

      const existingSame = candidate.items.find(
        (it) =>
          it.type === this.editorTool &&
          it.localCol === placeC &&
          it.localRow === placeR
      );
      if (existingSame) {
        existingSame.localYaw += Math.PI / 2;
      } else {
        candidate.items = candidate.items.filter((it) => {
          const sp = FACILITY_SPECS[it.type];
          const ovC =
            it.localCol < placeC + spec.spanCols &&
            it.localCol + sp.spanCols > placeC;
          const ovR =
            it.localRow < placeR + spec.spanRows &&
            it.localRow + sp.spanRows > placeR;
          return !(ovC && ovR);
        });
        candidate.items.push({
          type: this.editorTool,
          localCol: placeC,
          localRow: placeR,
          localYaw: this.editorYaw,
        });
      }
    }

    const check = validateHalfMap(candidate);
    if (!check.valid) {
      this.editorError = check.reason ?? '配置できません';
      this.renderUI();
      return;
    }

    this.editingPreset = candidate;
    this.savedMaps[this.playerMapIdx] = structuredClone(candidate);
    saveHalfMaps(this.savedMaps);
    this.refreshLobby3DBackdrop();
    this.renderUI();
  }

  private renderHandoffUI(): void {
    const p = this.activePlayer;
    this.uiRoot.innerHTML = `
      <div class="modal-backdrop handoff-backdrop">
        <div class="modal-card" style="text-align:center;align-items:center;">
          <div class="turn-pill p${p}" style="font-size:14px;padding:4px 14px;">PLAYER ${p}</div>
          <div class="modal-title" style="font-size:20px;">P${p} のターン</div>
          <p style="font-size:12px;color:var(--text-sub);">
            戦場の霧を保護するため画面を伏せています。端末を P${p} に渡して開始してください。
          </p>
          <button class="battle-go-btn" style="width:100%;height:48px;" id="btn-handoff-ready">
            マップ画面を開く
          </button>
        </div>
      </div>
    `;
    document
      .getElementById('btn-handoff-ready')
      ?.addEventListener('click', () => this.beginTurnFor(this.activePlayer));
  }

  // ---------------------------------------------------------------------------
  // State A: 10x12 2D Tactical Map View (2 AP, Overwatch Zones, Blue/Red Circles)
  // ---------------------------------------------------------------------------
  private renderTactics2DMapUI(): void {
    const viewer = this.getViewerPlayer();
    const enemyOfViewer: PlayerId = viewer === 1 ? 2 : 1;
    const flip = viewer === 2;

    const toDisplayCoord = (col: number, row: number) => ({
      dc: flip ? GRID.cols - 1 - col : col,
      dr: flip ? GRID.rows - 1 - row : row,
    });

    const p1Hq = this.facilities.find((f) => f.type === 'hq' && f.owner === 1);
    const p2Hq = this.facilities.find((f) => f.type === 'hq' && f.owner === 2);

    // Compute visible Enemy Overwatch Threat Zones & Selected Ally Overwatch Preview!
    const enemyOwMap = computeTeamOverwatchMap(
      enemyOfViewer,
      this.units,
      this.facilities,
      { viewer, visionCells: this.visionCells }
    );
    const allyOwPreviewKeys = new Set<string>();
    const selUnit = this.units.find(
      (u) => u.id === this.selectedUnitId && u.alive && u.owner === viewer
    );
    if (selUnit && (selUnit.type === 'sniper' || selUnit.type === 'power')) {
      const previewUnit = { ...selUnit, overwatchReady: true };
      for (const t of computeUnitOverwatchTiles(previewUnit, this.facilities, viewer)) {
        allyOwPreviewKeys.add(`${t.col},${t.row}`);
      }
    }

    // Build 2D Facility Overlays
    const facHtmlList: string[] = [];
    for (const f of this.facilities) {
      if (f.durability <= 0 && f.type !== 'hq') continue;
      const isKnown = f.owner === viewer || f.revealedBy[viewer];

      const topLeftCol = flip ? GRID.cols - (f.col + f.spanCols) : f.col;
      const topLeftRow = flip ? GRID.rows - (f.row + f.spanRows) : f.row;
      const leftPct = (topLeftCol / GRID.cols) * 100;
      const topPct = (topLeftRow / GRID.rows) * 100;
      const wPct = (f.spanCols / GRID.cols) * 100;
      const hPct = (f.spanRows / GRID.rows) * 100;

      if (!isKnown) {
        facHtmlList.push(`
          <div class="map2d-fac" style="left:${leftPct}%;top:${topPct}%;width:${wPct}%;height:${hPct}%;">
            <div class="map2d-fac-inner unknown">
              ${getUnknownFacilitySvg(f.spanCols === 2)}
            </div>
          </div>
        `);
      } else {
        const viewYaw = flip ? f.yaw + Math.PI : f.yaw;
        const deg = Math.round(((Math.PI - viewYaw) * 180) / Math.PI);
        const rotStyle =
          f.type === 'bumper' || f.type === 'accel' || f.type === 'springtrap'
            ? `transform: rotate(${deg}deg);`
            : '';
        const hqHpBar =
          f.type === 'hq'
            ? `<div class="map2d-hq-hp"><div class="map2d-hq-hp-fill" style="width:${clamp((f.durability / f.maxDurability) * 100, 0, 100)}%"></div></div>`
            : '';
        facHtmlList.push(`
          <div class="map2d-fac" style="left:${leftPct}%;top:${topPct}%;width:${wPct}%;height:${hPct}%;">
            <div class="map2d-fac-inner fac-${f.type} ${f.type === 'hq' ? `hq p${f.owner}` : ''} ${f.climbable ? 'climbable' : ''}">
              <div style="width:100%;height:100%;display:flex;align-items:center;justify-content:center;${rotStyle}">
                ${getFacilitySvg(f.type)}
              </div>
              ${hqHpBar}
            </div>
          </div>
        `);
      }
    }

    // Build 2D Unit Icons
    const unitHtmlList: string[] = [];
    for (const u of this.units) {
      if (!u.alive) continue;
      if (!isEnemyUnitVisible(u, viewer, this.visionCells)) continue;

      const { dc, dr } = toDisplayCoord(u.col, u.row);
      const hpPct = clamp((u.hp / u.maxHp) * 100, 0, 100);
      const isSelected = u.id === this.selectedUnitId;
      const onRoof = u.y > 1.0;
      const viewUnitYaw = flip ? u.yaw + Math.PI : u.yaw;
      const unitDeg = Math.round(((Math.PI - viewUnitYaw) * 180) / Math.PI);

      unitHtmlList.push(`
        <div
          class="map2d-unit p${u.owner} role-${u.type} ${isSelected ? 'selected' : ''}"
          style="left:${(dc / GRID.cols) * 100}%;top:${(dr / GRID.rows) * 100}%;"
        >
          <div class="map2d-unit-badge">
            <div class="map2d-unit-dir" style="transform: rotate(${unitDeg}deg);"></div>
            <div class="map2d-unit-avatar-clip">${getUnitAvatarHtml(u.type)}</div>
            <span class="map2d-role-pip"></span>
            ${onRoof ? `<span class="map2d-elev-tag">屋上</span>` : ''}
          </div>
          <div class="map2d-unit-hp">
            <div class="map2d-unit-hp-fill" style="width:${hpPct}%"></div>
          </div>
        </div>
      `);
    }

    // Build 120 Interactive Grid Cells (10x12)
    const reachMap = new Map<string, ReachableCell>();
    for (const rc of this.reachableCells) {
      if (rc.cost > 0) reachMap.set(`${rc.col},${rc.row}`, rc);
    }

    const redTargetKeys = new Set<string>();
    for (const e of this.attackableEnemies) {
      redTargetKeys.add(`${e.col},${e.row}`);
    }
    if (this.attackableHq) {
      for (const hc of getFacilityCells(this.attackableHq)) {
        redTargetKeys.add(`${hc.col},${hc.row}`);
      }
    }

    const cellBtns: string[] = [];
    for (let dr = 0; dr < GRID.rows; dr++) {
      for (let dc = 0; dc < GRID.cols; dc++) {
        const col = flip ? GRID.cols - 1 - dc : dc;
        const row = flip ? GRID.rows - 1 - dr : dr;
        const key = `${col},${row}`;
        const inVision = this.visionCells.has(key);
        const blue = reachMap.get(key);
        const isRed = redTargetKeys.has(key);

        const enemyOw = enemyOwMap.get(key);
        const owClass = enemyOw
          ? enemyOw.some((o) => o.watcherType === 'sniper')
            ? 'ow-enemy-sniper'
            : 'ow-enemy-power'
          : allyOwPreviewKeys.has(key)
          ? 'ow-ally-preview'
          : '';

        let markerHtml = '';
        let labelDesc = `マップマス ${col},${row}`;
        const isCpuTarget = this.cpuTargetCells.has(key);
        const isCpuMoved =
          this.cpuHighlightCell !== null &&
          this.cpuHighlightCell.col === col &&
          this.cpuHighlightCell.row === row;

        if (isRed || isCpuTarget) {
          markerHtml = `<div class="map-red-circle"></div>`;
          labelDesc = `攻撃対象マス ${col},${row} (赤丸)`;
        } else if (isCpuMoved) {
          markerHtml = `<div class="map-cpu-move-ring"></div>`;
          labelDesc = `敵移動先マス ${col},${row}`;
        } else if (blue) {
          markerHtml = `<div class="map-blue-circle ${blue.isClimb ? 'climb' : ''}">${
            blue.isClimb ? ICONS.climb : ''
          }</div>`;
          labelDesc = blue.isClimb
            ? `屋上へ登頂移動 ${col},${row} (青丸)`
            : `移動可能マス ${col},${row} (青丸)`;
        }

        const halfClass = dr < GRID.halfRows ? 'enemy-half' : 'ally-half';
        cellBtns.push(`
          <button
            class="map2d-cell-btn ${halfClass} ${(col + row) % 2 === 0 ? 'even' : ''} ${inVision ? 'in-vision' : 'fogged'} ${owClass}"
            data-map-col="${col}"
            data-map-row="${row}"
            aria-label="${labelDesc}"
          >
            ${markerHtml}
          </button>
        `);
      }
    }

    const isCpuThinking = this.isCpuMatch() && this.activePlayer === 2;
    const friendlyUnits = this.units.filter(
      (u) => u.alive && u.owner === this.activePlayer
    );

    const apPipsHtml = isCpuThinking
      ? ''
      : `<div class="ap-pips" aria-label="残り行動ポイント ${this.apRemaining}">
          <span>AP</span>
          <span class="ap-dot ${this.apRemaining >= 1 ? 'filled' : ''}"></span>
          <span class="ap-dot ${this.apRemaining >= 2 ? 'filled' : ''}"></span>
        </div>`;

    const hintMsg = this.statusNotice
      ? this.statusNotice
      : isCpuThinking
      ? this.cpuActionCaption || `${this.rivalLabel} 思考中...`
      : redTargetKeys.size > 0
      ? '赤丸タップで3Dスマッシュ! 側面・背面ならFLANK +30%'
      : this.apRemaining > 0
      ? '2体まで移動可 / 敵の赤枠(迎撃)はタンクで踏むか裏へ回り込め'
      : '移動AP消費済 — 迎撃向きを整えて待機でターン終了';

    this.uiRoot.innerHTML = `
      <div class="tactics-2d-screen">
        <div class="tactics-topbar">
          <div style="display:flex;align-items:center;gap:5px;">
            <div class="turn-pill p${this.activePlayer}">
              ${isCpuThinking ? this.rivalLabel : `P${this.activePlayer}`}
            </div>
            ${apPipsHtml}
          </div>
          <div class="hq-versus-pill">
            <span style="color:var(--p1)">P1 ${
              p1Hq && (viewer === 1 || p1Hq.revealedBy[viewer]) ? p1Hq.durability : '???'
            }</span>
            <span style="color:#64748b">/</span>
            <span style="color:var(--p2)">${this.isCpuMatch() ? '敵' : 'P2'} ${
              p2Hq && (viewer === 2 || p2Hq.revealedBy[viewer]) ? p2Hq.durability : '???'
            }</span>
          </div>
          <button class="icon-btn" id="btn-retreat-lobby" aria-label="ロビーへ戻る">
            ${ICONS.retreat}
          </button>
        </div>

        <div class="tactics-board-frame">
          <div class="tactics-center-line"></div>
          <div class="tactics-fac-layer">${facHtmlList.join('')}</div>
          <div class="tactics-unit-layer">${unitHtmlList.join('')}</div>
          <div class="tactics-grid-cells">${cellBtns.join('')}</div>
        </div>

        <div class="tactics-bottom-bar">
          <div class="tactics-hint-strip">${hintMsg}</div>
          <div class="tactics-controls-row">
            <div class="chip-group">
              ${
                isCpuThinking
                  ? ''
                  : friendlyUnits
                      .map((u) => {
                        const sel = u.id === this.selectedUnitId;
                        return `
                          <button
                            class="unit-pill ${sel ? `selected p${this.activePlayer}` : ''} ${u.movedThisTurn ? 'moved-done' : ''}"
                            data-sel-unit="${u.id}"
                            aria-label="${UNIT_SPECS[u.type].name}を選択"
                          >
                            <div class="unit-pill-avatar" style="color:${TEAM_COLORS[this.activePlayer].hex};">${getUnitAvatarHtml(u.type)}</div>
                            <span class="up-lbl">${UNIT_SPECS[u.type].name.slice(0, 5)}</span>
                          </button>
                        `;
                      })
                      .join('')
              }
            </div>

            <div class="chip-group">
              ${
                !isCpuThinking && this.selectedUnitId
                  ? `
                    <button class="icon-btn" id="btn-rot-unit" aria-label="ユニット向き回転">${ICONS.rotateRight}</button>
                    <button class="float-btn primary ${this.activePlayer === 2 ? 'p2' : ''}" id="btn-wait-turn">
                      ${ICONS.wait}<span>待機</span>
                    </button>
                  `
                  : ''
              }
            </div>
          </div>
        </div>
      </div>
    `;

    this.uiRoot
      .querySelectorAll<HTMLButtonElement>('[data-map-col]')
      .forEach((btn) => {
        btn.addEventListener('click', () => {
          const c = Number(btn.dataset.mapCol);
          const r = Number(btn.dataset.mapRow);
          this.handle2DMapCellTap(c, r);
        });
      });

    this.uiRoot
      .querySelectorAll<HTMLButtonElement>('[data-sel-unit]')
      .forEach((btn) => {
        btn.addEventListener('click', () => {
          if (btn.dataset.selUnit) this.selectFriendlyUnit(btn.dataset.selUnit);
        });
      });

    document
      .getElementById('btn-rot-unit')
      ?.addEventListener('click', () => this.rotateSelectedUnit(Math.PI / 4));

    document
      .getElementById('btn-wait-turn')
      ?.addEventListener('click', () => this.executeWaitEndTurn());

    document
      .getElementById('btn-retreat-lobby')
      ?.addEventListener('click', () => this.enterLobby());
  }

  private render3DBattleOverlayUI(): void {
    const p = this.turnCtx?.activePlayer ?? this.activePlayer;
    const attacker = this.units.find((u) => u.id === this.selectedUnitId);

    const phaseLabel =
      this.phase === 'smash_aim'
        ? this.computeSmashAimPhaseLabel(attacker)
        : this.phase === 'physics'
        ? this.physicsBannerLabel
        : '決着';
    const phaseBadgeClass = this.computeSmashAimBadgeClass();

    const topRightHtml =
      this.phase === 'smash_aim'
        ? `<button class="cancel-smash-btn" id="btn-cancel-smash">${ICONS.close}<span>マップへ戻る</span></button>`
        : `<button class="icon-btn" id="btn-retreat-3d" aria-label="ロビーへ戻る">${ICONS.retreat}</button>`;

    const smashHudHtml =
      this.phase === 'smash_aim'
        ? `
          ${
            this.smashTarget?.kind === 'unit'
              ? `
                <div class="smash-left-controls">
                  <div class="smash-mode-row">
                    <div class="smash-mode-toggle" role="group" aria-label="操作切替">
                      <button
                        class="smt-btn ${this.smashDragMode === 'aim' ? 'active-aim' : ''}"
                        id="btn-mode-aim"
                      >軌道</button>
                      <button
                        class="smt-btn ${this.smashDragMode === 'camera' ? 'active-cam' : ''}"
                        id="btn-mode-camera"
                      >${ICONS.rotateRight}<span>視点回転</span></button>
                    </div>
                    <button
                      class="icon-btn smt-reset-btn"
                      id="btn-reset-tps-cam"
                      aria-label="視点を元に戻す"
                    >${ICONS.cameraReset}</button>
                  </div>
                  <div class="smash-bottom-hint">
                    ${
                      this.smashDragMode === 'camera'
                        ? 'ドラッグで視界360°回転（点線固定）'
                        : 'ドラッグで角度・飛距離調整'
                    }
                  </div>
                </div>
              `
              : ''
          }
          <div class="smash-right-hud">
            <div class="gauge-row">
              <div class="gauge-labels">
                <span class="gl-perfect">PERFECT</span>
                <span class="gl-great">GREAT</span>
                <span class="gl-good">GOOD</span>
                <span class="gl-bad">BAD</span>
              </div>
              <div class="timing-gauge-track">
                <div class="tg-zone tg-perfect"></div>
                <div class="tg-zone tg-great"></div>
                <div class="tg-zone tg-good"></div>
                <div class="tg-zone tg-bad"></div>
                <div id="timing-gauge-mask" class="timing-gauge-mask"></div>
                <div id="timing-gauge-cursor" class="timing-gauge-cursor"></div>
              </div>
            </div>
            <button class="smash-round-btn" id="btn-fire-smash" aria-label="スマッシュ発射">
              ${ICONS.smash}
              <span>smash!</span>
            </button>
          </div>
        `
        : '';

    const gameOverModalHtml =
      this.phase === 'game_over' && this.winner
        ? `
          <div class="modal-backdrop">
            <div class="modal-card">
              <div class="modal-header">
                <div class="modal-title">${
                  this.battleMode === 'local'
                    ? `PLAYER ${this.winner} WIN`
                    : this.winner === 1
                    ? 'VICTORY!!'
                    : 'DEFEAT...'
                }</div>
                <span class="turn-pill p${this.winner}">${
                  this.victoryReason === 'hq_destroyed' ? '本丸撃破' : '敵部隊殲滅'
                }</span>
              </div>
              ${
                this.lastTrophyDelta !== null
                  ? `<div style="text-align:center;font-size:15px;font-weight:900;color:${
                      this.lastTrophyDelta >= 0 ? 'var(--gold)' : '#f87171'
                    };">トロフィー ${this.lastTrophyDelta >= 0 ? `+${this.lastTrophyDelta}` : this.lastTrophyDelta}</div>`
                  : ''
              }
              <div class="stat-row">
                <div class="stat-box">
                  <div class="stat-val" style="color:var(--gold)">${this.matchStats.maxCombo}</div>
                  <div class="stat-lbl">最大コンボ</div>
                </div>
                <div class="stat-box">
                  <div class="stat-val" style="color:var(--p2)">${this.matchStats.hqCrashHits}</div>
                  <div class="stat-lbl">本丸激突</div>
                </div>
                <div class="stat-box">
                  <div class="stat-val">${this.matchStats.turnsPlayed}</div>
                  <div class="stat-lbl">総ターン</div>
                </div>
              </div>
              <button class="battle-go-btn" style="width:100%;height:46px;" id="btn-back-lobby">
                ホーム画面へ戻る
              </button>
            </div>
          </div>
        `
        : '';

    this.uiRoot.innerHTML = `
      <div class="float-top-left">
        <div class="turn-badge">
          <span class="turn-pill p${p}">${this.isCpuMatch() && p === 2 ? this.rivalLabel : `P${p}`}</span>
          <span class="phase-label ${phaseBadgeClass}">${phaseLabel}</span>
        </div>
        <div class="combo-banner ${this.displayCombo >= 2 ? 'active' : ''}">
          <span class="combo-num">${this.displayCombo}</span>
          <span class="combo-word">COMBO</span>
          <span class="combo-mult">x${getComboMultiplier(this.displayCombo).toFixed(2)}</span>
        </div>
      </div>

      <div class="float-top-right">
        ${topRightHtml}
      </div>

      ${smashHudHtml}
      ${gameOverModalHtml}
    `;

    document
      .getElementById('btn-cancel-smash')
      ?.addEventListener('click', () => this.cancelSmashAimScreen());
    document
      .getElementById('btn-mode-aim')
      ?.addEventListener('click', () => {
        this.smashDragMode = 'aim';
        this.renderUI();
      });
    document
      .getElementById('btn-mode-camera')
      ?.addEventListener('click', () => {
        this.smashDragMode = 'camera';
        this.renderUI();
      });
    document
      .getElementById('btn-reset-tps-cam')
      ?.addEventListener('click', () => {
        this.scene3d.resetTpsOrbit();
      });
    document
      .getElementById('btn-fire-smash')
      ?.addEventListener('click', () => this.firePlayerSmash());
    document
      .getElementById('btn-retreat-3d')
      ?.addEventListener('click', () => this.enterLobby());
    document
      .getElementById('btn-back-lobby')
      ?.addEventListener('click', () => this.enterLobby());

    if (this.phase === 'smash_aim') {
      this.updateTimingGaugeDOM();
    }
  }

  private buildAchievementsModalHtml(): string {
    const save = loadSaveData();
    return `
      <div class="modal-backdrop">
        <div class="modal-card">
          <div class="modal-header">
            <div class="modal-title">実績 (${save.unlockedAchievements.length}/${ACHIEVEMENTS.length})</div>
            <button class="icon-btn" data-act="close-ach" aria-label="閉じる">${ICONS.close}</button>
          </div>
          <div class="ach-list">
            ${ACHIEVEMENTS.map((a) => {
              const unlocked = save.unlockedAchievements.includes(a.id);
              return `
                <div class="ach-item ${unlocked ? 'unlocked' : ''}">
                  <div class="ach-info">
                    <span class="ach-title">${a.title}</span>
                    <span class="ach-cond">${a.conditionText}</span>
                  </div>
                  <span class="ach-badge">${unlocked ? '達成' : '未達成'}</span>
                </div>
              `;
            }).join('')}
          </div>
        </div>
      </div>
    `;
  }
}

new SmashBordersGame();
