import './style.css';
import {
  ACHIEVEMENTS,
  evaluateAchievements,
  loadSaveData,
} from './achievements';
import {
  ARENA,
  FACILITY_SPECS,
  FACILITY_TYPE_LIST,
  TEAM_COLORS,
  UNIT_SPECS,
  UNIT_TYPE_LIST,
} from './constants';
import { getFacilitySvg, getUnitSvg, ICONS } from './icons';
import {
  getComboMultiplier,
  PhysicsWorld,
  TurnPhysicsContext,
  worldToLocalXZ,
} from './physics';
import { Scene3D } from './scene3d';
import {
  AchievementDef,
  FacilityState,
  FacilityType,
  GamePhase,
  MatchStats,
  PhysicsEvent,
  PlayerId,
  UnitState,
  UnitType,
} from './types';

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

class SmashGameApp {
  private scene3d: Scene3D;
  private physics = new PhysicsWorld();

  private canvasWrap: HTMLElement;
  private popupLayer: HTMLElement;
  private uiRoot: HTMLElement;
  private hpTagEls = new Map<string, { root: HTMLElement; fill: HTMLElement }>();

  // Game State
  private phase: GamePhase = 'team_select';
  private activePlayer: PlayerId = 1;
  private winner: PlayerId | null = null;

  // Team Select State
  private teamDrafts: Record<PlayerId, UnitType[]> = {
    1: ['power', 'sniper', 'tricker'],
    2: ['power', 'sniper', 'tricker'],
  };
  private focusedRosterType: UnitType = 'power';

  // Entities
  private units: UnitState[] = [];
  private facilities: FacilityState[] = [];
  private nextEntitySeq = 1;

  // Placement & Smash Selection
  private selectedUnitId: string | null = null;

  // Build State
  private hand: FacilityType[] = [];
  private selectedHandIdx = 0;
  private ghostX = 0;
  private ghostZ = 0;
  private ghostYaw = Math.PI;

  // Physics Turn State
  private turnCtx: TurnPhysicsContext | null = null;
  private displayCombo = 0;
  private hitStopRemaining = 0;
  private postKoDelay = -1;

  // Match Stats & UI Modals
  private matchStats: MatchStats = this.freshMatchStats();
  private showAchievementsModal = false;
  private toasts: AchievementDef[] = [];

  // Pointer / Touch State
  private activePointers = new Map<number, { x: number; y: number }>();
  private lastPinchDist = 0;
  private dragMode:
    | 'none'
    | 'orbit'
    | 'place_unit'
    | 'move_ghost'
    | 'pull_smash' = 'none';
  private pointerDownPos = { x: 0, y: 0 };
  private pointerMovedDist = 0;
  private pullStartYaw = 0;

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
    this.displayCombo = 0;
    this.hitStopRemaining = 0;
    this.postKoDelay = -1;
    this.turnCtx = null;
    this.matchStats = this.freshMatchStats();
    this.teamDrafts = {
      1: ['power', 'sniper', 'tricker'],
      2: ['power', 'sniper', 'tricker'],
    };

    this.clearUnitHpTags();
    this.scene3d.setPlacementZoneVisible(null);
    this.scene3d.setBuildGhost(null, 0, 0, 0, true);
    this.scene3d.updateTrajectory(null);
    this.scene3d.cameraLocked = false;
    this.scene3d.resetCameraForPlayer(1, true);
    this.renderUI();
  }

  private spawnPlayerSquad(player: PlayerId, types: UnitType[]): void {
    const zBase = player === 1 ? 6.8 : -6.8;
    const defaultYaw = player === 1 ? Math.PI : 0;
    const xs = [-4.2, 0, 4.2];

    for (let i = 0; i < 3; i++) {
      const t = types[i];
      const spec = UNIT_SPECS[t];
      const u: UnitState = {
        id: `u_p${player}_${this.nextEntitySeq++}`,
        owner: player,
        type: t,
        hp: spec.maxHp,
        maxHp: spec.maxHp,
        radius: spec.radius,
        height: spec.height,
        mass: spec.mass,
        x: xs[i],
        y: 0,
        z: zBase,
        vx: 0,
        vy: 0,
        vz: 0,
        yaw: defaultYaw,
        alive: true,
        knocked: false,
        followUpUsed: false,
        slamBounceBoost: false,
        wallHitCooldown: 0,
        groundBounceCooldown: 0,
        panelCooldowns: {},
        lastHitByStrikerTime: -10,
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
    this.scene3d.setPlacementZoneVisible(player);
    this.scene3d.resetCameraForPlayer(player);
    this.renderUI();
  }

  private enterBuildPhase(player: PlayerId): void {
    this.phase = 'build';
    this.activePlayer = player;
    this.displayCombo = 0;
    this.scene3d.setPlacementZoneVisible(null);
    this.scene3d.updateTrajectory(null);
    this.scene3d.resetCameraForPlayer(player);

    // Reset per-turn states on all units
    for (const u of this.units) {
      u.knocked = false;
      u.followUpUsed = false;
      u.slamBounceBoost = false;
      u.panelCooldowns = {};
      u.lastHitByStrikerTime = -10;
    }

    // Draw 3 random facility cards (guarantee at least 2 distinct types)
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

    // Pick a clean initial ghost position near center
    const freeSpot = this.findNearestValidFacilitySpot(
      this.hand[0],
      0,
      player === 1 ? 1.5 : -1.5,
      this.ghostYaw
    );
    this.ghostX = freeSpot.x;
    this.ghostZ = freeSpot.z;
    this.selectedUnitId = null;
    this.syncBuildGhost();
    this.renderUI();
  }

  private enterSmashPhase(): void {
    this.phase = 'smash';
    this.scene3d.setBuildGhost(null, 0, 0, 0, true);
    const livingAllies = this.units.filter(
      (u) => u.owner === this.activePlayer && u.alive
    );
    this.selectedUnitId = livingAllies[0]?.id ?? null;
    this.renderUI();
  }

  private launchSmash(striker: UnitState, vx: number, vz: number): void {
    striker.vx = vx;
    striker.vz = vz;
    striker.vy = 0;
    striker.yaw = Math.atan2(vx, vz);

    this.phase = 'physics';
    this.displayCombo = 0;
    this.postKoDelay = -1;
    this.matchStats.turnsPlayed += 1;
    this.matchStats.currentTurnFollowUps = 0;

    this.turnCtx = {
      activePlayer: this.activePlayer,
      strikerId: striker.id,
      combo: 0,
      turnElapsed: 0,
      followUpsThisTurn: 0,
    };

    this.scene3d.cameraLocked = false;
    this.scene3d.updateTrajectory(null);
    this.renderUI();
  }

  private randomFacility(): FacilityType {
    return FACILITY_TYPE_LIST[
      Math.floor(Math.random() * FACILITY_TYPE_LIST.length)
    ];
  }

  private getFacilityRotatedExtents(
    type: FacilityType,
    yaw: number
  ): { extX: number; extZ: number } {
    const spec = FACILITY_SPECS[type];
    const hw = spec.width * 0.5;
    const hd = spec.depth * 0.5;
    const c = Math.abs(Math.cos(yaw));
    const s = Math.abs(Math.sin(yaw));
    return {
      extX: c * hw + s * hd,
      extZ: s * hw + c * hd,
    };
  }

  private obb2DOverlap(
    ax: number,
    az: number,
    ahw: number,
    ahd: number,
    ayaw: number,
    bx: number,
    bz: number,
    bhw: number,
    bhd: number,
    byaw: number
  ): boolean {
    const axes = [
      { x: Math.cos(ayaw), z: -Math.sin(ayaw) },
      { x: Math.sin(ayaw), z: Math.cos(ayaw) },
      { x: Math.cos(byaw), z: -Math.sin(byaw) },
      { x: Math.sin(byaw), z: Math.cos(byaw) },
    ];
    const dx = bx - ax;
    const dz = bz - az;

    const aAxis0 = axes[0];
    const aAxis1 = axes[1];
    const bAxis0 = axes[2];
    const bAxis1 = axes[3];

    for (const axis of axes) {
      const distProj = Math.abs(dx * axis.x + dz * axis.z);
      const rA =
        ahw * Math.abs(aAxis0.x * axis.x + aAxis0.z * axis.z) +
        ahd * Math.abs(aAxis1.x * axis.x + aAxis1.z * axis.z);
      const rB =
        bhw * Math.abs(bAxis0.x * axis.x + bAxis0.z * axis.z) +
        bhd * Math.abs(bAxis1.x * axis.x + bAxis1.z * axis.z);
      if (distProj > rA + rB) {
        return false;
      }
    }
    return true;
  }

  private isValidFacilityPlacement(
    type: FacilityType,
    x: number,
    z: number,
    yaw: number
  ): boolean {
    const spec = FACILITY_SPECS[type];
    const { extX, extZ } = this.getFacilityRotatedExtents(type, yaw);
    if (
      Math.abs(x) > ARENA.halfWidth - extX - 0.35 ||
      Math.abs(z) > ARENA.halfDepth - extZ - 0.35
    ) {
      return false;
    }

    const hw = spec.width * 0.5;
    const hd = spec.depth * 0.5;
    const unitMargin = 0.3;

    for (const u of this.units) {
      if (!u.alive) continue;
      const { lx, lz } = worldToLocalXZ(u.x - x, u.z - z, yaw);
      const cx = clamp(lx, -hw, hw);
      const cz = clamp(lz, -hd, hd);
      const dist = Math.hypot(lx - cx, lz - cz);
      if (dist < u.radius + unitMargin) {
        return false;
      }
    }

    const facMargin = 0.22;
    for (const f of this.facilities) {
      if (f.durability <= 0) continue;
      if (
        this.obb2DOverlap(
          x,
          z,
          hw + facMargin,
          hd + facMargin,
          yaw,
          f.x,
          f.z,
          f.width * 0.5,
          f.depth * 0.5,
          f.yaw
        )
      ) {
        return false;
      }
    }
    return true;
  }

  private findNearestValidFacilitySpot(
    type: FacilityType,
    prefX: number,
    prefZ: number,
    yaw: number
  ): { x: number; z: number } {
    if (this.isValidFacilityPlacement(type, prefX, prefZ, yaw)) {
      return { x: prefX, z: prefZ };
    }
    for (let r = 1.2; r <= 9.0; r += 1.2) {
      for (let a = 0; a < 12; a++) {
        const ang = (a / 12) * Math.PI * 2;
        const tx = prefX + Math.cos(ang) * r;
        const tz = prefZ + Math.sin(ang) * r;
        if (this.isValidFacilityPlacement(type, tx, tz, yaw)) {
          return { x: tx, z: tz };
        }
      }
    }
    return { x: prefX, z: prefZ };
  }

  private syncBuildGhost(): void {
    if (this.phase !== 'build') {
      this.scene3d.setBuildGhost(null, 0, 0, 0, true);
      return;
    }
    const type = this.hand[this.selectedHandIdx];
    const { extX, extZ } = this.getFacilityRotatedExtents(type, this.ghostYaw);
    const mx = extX + 0.36;
    const mz = extZ + 0.36;
    this.ghostX = clamp(this.ghostX, -(ARENA.halfWidth - mx), ARENA.halfWidth - mx);
    this.ghostZ = clamp(this.ghostZ, -(ARENA.halfDepth - mz), ARENA.halfDepth - mz);
    const valid = this.isValidFacilityPlacement(
      type,
      this.ghostX,
      this.ghostZ,
      this.ghostYaw
    );
    this.scene3d.setBuildGhost(type, this.ghostX, this.ghostZ, this.ghostYaw, valid);
  }

  private confirmBuild(): void {
    if (this.phase !== 'build') return;
    const type = this.hand[this.selectedHandIdx];
    if (
      !this.isValidFacilityPlacement(type, this.ghostX, this.ghostZ, this.ghostYaw)
    ) {
      return;
    }
    const spec = FACILITY_SPECS[type];
    const maxDur = type === 'spike' ? 2 : 999;
    const fac: FacilityState = {
      id: `fac_${this.nextEntitySeq++}`,
      owner: this.activePlayer,
      type,
      x: this.ghostX,
      z: this.ghostZ,
      yaw: this.ghostYaw,
      width: spec.width,
      depth: spec.depth,
      height: spec.height,
      durability: maxDur,
      maxDurability: maxDur,
      animTimer: 0.25,
    };
    this.facilities.push(fac);
    this.enterSmashPhase();
  }

  private tryMovePlacementUnit(unit: UnitState, rawX: number, rawZ: number): void {
    const zMin = unit.owner === 1 ? ARENA.p1ZoneZMin : ARENA.p2ZoneZMin;
    const zMax = unit.owner === 1 ? ARENA.p1ZoneZMax : ARENA.p2ZoneZMax;
    const xBound = ARENA.halfWidth - unit.radius - 0.45;
    const nx = clamp(rawX, -xBound, xBound);
    const nz = clamp(rawZ, zMin, zMax);

    for (const other of this.units) {
      if (!other.alive || other.id === unit.id) continue;
      if (Math.hypot(other.x - nx, other.z - nz) < unit.radius + other.radius + 0.4) {
        return;
      }
    }
    unit.x = nx;
    unit.z = nz;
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
        // Ignore if pointer capture is unsupported on synthetic/legacy events
      }

      if (this.activePointers.size === 2) {
        // Restore yaw if switching from pull_smash to 2-finger pinch zoom
        if (this.dragMode === 'pull_smash' && this.selectedUnitId) {
          const striker = this.units.find((x) => x.id === this.selectedUnitId);
          if (striker) striker.yaw = this.pullStartYaw;
        }
        this.dragMode = 'none';
        this.scene3d.cameraLocked = false;
        this.scene3d.updateTrajectory(null);
        const pts = Array.from(this.activePointers.values());
        this.lastPinchDist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
        return;
      }

      if (this.activePointers.size > 1) return;

      this.pointerDownPos = { x: e.clientX, y: e.clientY };
      this.pointerMovedDist = 0;

      if (this.phase === 'placement') {
        const picked = this.scene3d.pickUnitAtScreen(
          e.clientX,
          e.clientY,
          this.units,
          this.activePlayer
        );
        if (picked) {
          this.selectedUnitId = picked.id;
          this.dragMode = 'place_unit';
          this.scene3d.cameraLocked = true;
          this.renderUI();
          return;
        }
        this.dragMode = 'orbit';
        this.scene3d.cameraLocked = false;
        return;
      }

      if (this.phase === 'build') {
        const g = this.scene3d.screenToGround(e.clientX, e.clientY);
        if (g && Math.hypot(g.x - this.ghostX, g.z - this.ghostZ) < 2.6) {
          this.dragMode = 'move_ghost';
          this.scene3d.cameraLocked = true;
          return;
        }
        this.dragMode = 'orbit';
        this.scene3d.cameraLocked = false;
        return;
      }

      if (this.phase === 'smash') {
        // Check screen proximity or ground proximity to any living friendly unit
        let picked = this.scene3d.pickUnitAtScreen(
          e.clientX,
          e.clientY,
          this.units,
          this.activePlayer
        );
        if (!picked) {
          for (const u of this.units) {
            if (!u.alive || u.owner !== this.activePlayer) continue;
            const scr = this.scene3d.projectToScreen({
              x: u.x,
              y: u.radius,
              z: u.z,
            });
            if (scr.visible && Math.hypot(scr.x - e.clientX, scr.y - e.clientY) <= 46) {
              picked = u;
              break;
            }
          }
        }

        if (picked) {
          this.selectedUnitId = picked.id;
          this.pullStartYaw = picked.yaw;
          this.dragMode = 'pull_smash';
          this.scene3d.cameraLocked = true;
          this.renderUI();
          return;
        }

        this.dragMode = 'orbit';
        this.scene3d.cameraLocked = false;
        return;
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

      if (this.dragMode === 'orbit') {
        this.scene3d.orbitBy(dx, dy);
        return;
      }

      if (this.dragMode === 'place_unit' && this.selectedUnitId) {
        const u = this.units.find((x) => x.id === this.selectedUnitId);
        const g = this.scene3d.screenToGround(e.clientX, e.clientY);
        if (u && g) {
          this.tryMovePlacementUnit(u, g.x, g.z);
        }
        return;
      }

      if (this.dragMode === 'move_ghost' && this.phase === 'build') {
        const g = this.scene3d.screenToGround(e.clientX, e.clientY);
        if (g) {
          const type = this.hand[this.selectedHandIdx];
          const { extX, extZ } = this.getFacilityRotatedExtents(type, this.ghostYaw);
          const mx = extX + 0.36;
          const mz = extZ + 0.36;
          this.ghostX = clamp(g.x, -(ARENA.halfWidth - mx), ARENA.halfWidth - mx);
          this.ghostZ = clamp(g.z, -(ARENA.halfDepth - mz), ARENA.halfDepth - mz);
          this.syncBuildGhost();
          this.updateConfirmBuildButtonState();
        }
        return;
      }

      if (this.dragMode === 'pull_smash' && this.selectedUnitId) {
        const striker = this.units.find((x) => x.id === this.selectedUnitId);
        if (!striker || !striker.alive) return;

        const { launchVx, launchVz, pullRatio, pullWorldPos } =
          this.computeSlingshotFromScreen(striker, e.clientX, e.clientY);

        if (pullRatio < 0.12) {
          striker.yaw = this.pullStartYaw;
          this.scene3d.updateTrajectory(null);
        } else {
          striker.yaw = Math.atan2(launchVx, launchVz);
          const traj = this.physics.predictTrajectory(
            striker,
            launchVx,
            launchVz,
            this.units,
            this.facilities
          );
          this.scene3d.updateTrajectory(traj, striker, pullWorldPos);
        }
      }
    });

    const onEnd = (e: PointerEvent) => {
      if (!this.activePointers.has(e.pointerId)) return;
      this.activePointers.delete(e.pointerId);

      if (this.dragMode === 'pull_smash' && this.selectedUnitId) {
        const striker = this.units.find((x) => x.id === this.selectedUnitId);
        if (striker && striker.alive) {
          const { launchVx, launchVz, pullRatio } = this.computeSlingshotFromScreen(
            striker,
            e.clientX,
            e.clientY
          );
          if (pullRatio >= 0.14) {
            this.dragMode = 'none';
            this.launchSmash(striker, launchVx, launchVz);
            return;
          }
          striker.yaw = this.pullStartYaw;
        }
        this.scene3d.updateTrajectory(null);
      } else if (this.pointerMovedDist < 10) {
        // Clean tap on arena floor!
        const g = this.scene3d.screenToGround(e.clientX, e.clientY);
        if (g) {
          if (this.phase === 'placement' && this.selectedUnitId) {
            const u = this.units.find((x) => x.id === this.selectedUnitId);
            if (u) this.tryMovePlacementUnit(u, g.x, g.z);
          } else if (this.phase === 'build') {
            const type = this.hand[this.selectedHandIdx];
            const { extX, extZ } = this.getFacilityRotatedExtents(
              type,
              this.ghostYaw
            );
            const mx = extX + 0.36;
            const mz = extZ + 0.36;
            if (Math.abs(g.x) <= ARENA.halfWidth && Math.abs(g.z) <= ARENA.halfDepth) {
              this.ghostX = clamp(g.x, -(ARENA.halfWidth - mx), ARENA.halfWidth - mx);
              this.ghostZ = clamp(g.z, -(ARENA.halfDepth - mz), ARENA.halfDepth - mz);
              this.syncBuildGhost();
              this.renderUI();
            }
          }
        }
      }

      this.dragMode = 'none';
      this.scene3d.cameraLocked = false;
    };

    el.addEventListener('pointerup', onEnd);
    el.addEventListener('pointercancel', onEnd);
  }

  private computeSlingshotFromScreen(
    striker: UnitState,
    clientX: number,
    clientY: number
  ): {
    launchVx: number;
    launchVz: number;
    pullRatio: number;
    pullWorldPos: { x: number; y: number; z: number };
  } {
    const dxPx = clientX - this.pointerDownPos.x;
    const dyPx = clientY - this.pointerDownPos.y;
    const distPx = Math.hypot(dxPx, dyPx);
    const maxPullPx = Math.max(95, Math.min(window.innerWidth, window.innerHeight) * 0.28);
    const pullRatio = clamp(distPx / maxPullPx, 0, 1);

    // Camera horizontal basis on XZ plane
    const camPos = this.scene3d.camera.position;
    const theta = Math.atan2(camPos.x, camPos.z);
    const rightX = Math.cos(theta);
    const rightZ = -Math.sin(theta);
    const backX = Math.sin(theta);
    const backZ = Math.cos(theta);

    const nxPx = distPx > 0.001 ? dxPx / distPx : 0;
    const nyPx = distPx > 0.001 ? dyPx / distPx : 1;

    // Pull vector in world XZ
    const pullDirX = nxPx * rightX + nyPx * backX;
    const pullDirZ = nxPx * rightZ + nyPx * backZ;

    const spec = UNIT_SPECS[striker.type];
    const launchSpeed = spec.maxLaunchSpeed * pullRatio;
    const launchVx = -pullDirX * launchSpeed;
    const launchVz = -pullDirZ * launchSpeed;

    const visualLen = pullRatio * 3.4;
    return {
      launchVx,
      launchVz,
      pullRatio,
      pullWorldPos: {
        x: striker.x + pullDirX * visualLen,
        y: 0.2,
        z: striker.z + pullDirZ * visualLen,
      },
    };
  }

  private tick(dt: number): void {
    if (this.phase === 'physics' && this.turnCtx) {
      if (this.hitStopRemaining > 0) {
        this.hitStopRemaining = Math.max(0, this.hitStopRemaining - dt);
      } else {
        const { events, allSettled } = this.physics.step(
          dt,
          this.units,
          this.facilities,
          this.turnCtx
        );

        this.handlePhysicsEvents(events);

        // Check team wipeout
        const p1Alive = this.units.some((u) => u.owner === 1 && u.alive);
        const p2Alive = this.units.some((u) => u.owner === 2 && u.alive);

        if (!p1Alive || !p2Alive) {
          if (this.postKoDelay < 0) {
            this.postKoDelay = 0.65;
          } else {
            this.postKoDelay -= dt;
            if (this.postKoDelay <= 0) {
              this.finishMatch(!p2Alive ? 1 : 2);
            }
          }
        } else if (allSettled) {
          const nextPlayer: PlayerId = this.activePlayer === 1 ? 2 : 1;
          this.enterBuildPhase(nextPlayer);
        }
      }
    }

    this.scene3d.syncAndRender(
      dt,
      this.units,
      this.facilities,
      this.activePlayer,
      this.selectedUnitId,
      this.phase
    );
    this.syncUnitHpTags();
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
    setTimeout(() => {
      div.remove();
    }, 850);
  }

  private clearUnitHpTags(): void {
    for (const item of this.hpTagEls.values()) {
      item.root.remove();
    }
    this.hpTagEls.clear();
  }

  private syncUnitHpTags(): void {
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

      const scr = this.scene3d.projectToScreen({
        x: u.x,
        y: u.y + u.height + 0.48,
        z: u.z,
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
      case 'smash':
        return 'スマッシュ';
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

  private updateConfirmBuildButtonState(): void {
    const btn = document.getElementById('btn-confirm-build') as HTMLButtonElement | null;
    if (!btn || this.phase !== 'build') return;
    const type = this.hand[this.selectedHandIdx];
    btn.disabled = !this.isValidFacilityPlacement(
      type,
      this.ghostX,
      this.ghostZ,
      this.ghostYaw
    );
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
            selSpec ? `${selSpec.name}: ${selSpec.roleLabel} (ドラッグで位置調整)` : ''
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
      const valid = this.isValidFacilityPlacement(
        selType,
        this.ghostX,
        this.ghostZ,
        this.ghostYaw
      );
      bottomHtml = `
        <div class="bottom-dock">
          <div class="context-chip">${selFacSpec.name} — ${selFacSpec.shortDesc}</div>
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
    } else if (this.phase === 'smash') {
      const myUnits = this.units.filter(
        (u) => u.owner === this.activePlayer && u.alive
      );
      bottomHtml = `
        <div class="bottom-dock">
          <div class="context-chip">自ユニットを引っ張って発射</div>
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
                    <span class="card-sub">HP ${u.hp}</span>
                  </button>
                `;
              })
              .join('')}
          </div>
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

    // Team Select events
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

    // Unit Selection Cards (Placement & Smash)
    this.uiRoot.querySelectorAll<HTMLElement>('[data-unit-id]').forEach((el) => {
      el.addEventListener('click', () => {
        this.selectedUnitId = el.dataset.unitId ?? null;
        this.renderUI();
      });
    });

    // Hand Cards (Build)
    this.uiRoot.querySelectorAll<HTMLElement>('[data-hand-idx]').forEach((el) => {
      el.addEventListener('click', () => {
        this.selectedHandIdx = Number(el.dataset.handIdx);
        this.syncBuildGhost();
        this.renderUI();
      });
    });

    // Rotate buttons
    document.getElementById('btn-rot-left')?.addEventListener('click', () => {
      if (this.phase === 'placement' && this.selectedUnitId) {
        const u = this.units.find((x) => x.id === this.selectedUnitId);
        if (u) u.yaw += Math.PI / 8;
      } else if (this.phase === 'build') {
        this.ghostYaw += Math.PI / 4;
        this.syncBuildGhost();
        this.updateConfirmBuildButtonState();
      }
    });

    document.getElementById('btn-rot-right')?.addEventListener('click', () => {
      if (this.phase === 'placement' && this.selectedUnitId) {
        const u = this.units.find((x) => x.id === this.selectedUnitId);
        if (u) u.yaw -= Math.PI / 8;
      } else if (this.phase === 'build') {
        this.ghostYaw -= Math.PI / 4;
        this.syncBuildGhost();
        this.updateConfirmBuildButtonState();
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
        this.enterSmashPhase();
      }
    });

    document.getElementById('btn-confirm-build')?.addEventListener('click', () => {
      this.confirmBuild();
    });

    document.getElementById('btn-play-again')?.addEventListener('click', () => {
      this.startNewMatch();
    });
  }
}

new SmashGameApp();
