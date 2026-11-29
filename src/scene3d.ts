import * as THREE from 'three';
import {
  AIM_RANGE,
  cellToWorld,
  FACILITY_SPECS,
  FOLLOW_ZONES,
  GRID,
  isValidCell,
  spanToWorldCenter,
  TEAM_COLORS,
  worldToCell,
} from './constants';
import {
  buildCityEnvironment,
  buildDetailedFacilityModel,
  buildUnitCharacterModel,
  getArenaTileTexture,
} from './models3d';
import {
  FacilityState,
  FacilityType,
  GamePhase,
  GridCoord,
  PhysicsEvent,
  PlayerId,
  TrajectoryResult,
  UnitState,
  Vec3,
} from './types';

interface UnitVisual {
  root: THREE.Group;
  bodyGroup: THREE.Group;
  followGroup: THREE.Group;
  followMaterials: THREE.MeshBasicMaterial[];
  shadowMesh: THREE.Mesh;
  shadowMat: THREE.MeshBasicMaterial;
  altitudeLine: THREE.Line;
  altitudeGeo: THREE.BufferGeometry;
  selectRing: THREE.Mesh;
  targetRing: THREE.Mesh;
  sniperBoxGroup?: THREE.Group;
  accentPart?: THREE.Object3D;
  weaponPart?: THREE.Object3D;
}

interface FacilityVisual {
  type: FacilityType;
  owner: PlayerId | 0;
  shrouded: boolean;
  spanCols: number;
  spanRows: number;
  root: THREE.Group;
  topPlate?: THREE.Group;
  chevrons?: THREE.Mesh[];
  spikeCoreMat?: THREE.MeshStandardMaterial;
  crackWire?: THREE.LineSegments;
  bumperFrontMat?: THREE.MeshStandardMaterial;
  hqCoreOrb?: THREE.Mesh;
  hqRing?: THREE.Mesh;
  shroudBeacon?: THREE.Object3D;
}

interface ActiveVfx {
  mesh: THREE.Object3D;
  age: number;
  duration: number;
  onUpdate: (t: number) => void;
}

export interface GridHighlightState {
  mapEditHalf: boolean;
  reachableCells: GridCoord[];
  destCell: GridCoord | null;
  adjacentEnemyCells: GridCoord[];
  attackableHqCells: GridCoord[];
  targetedCells: GridCoord[];
}

function createShadowTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d')!;
  const grad = ctx.createRadialGradient(64, 64, 8, 64, 64, 60);
  grad.addColorStop(0, 'rgba(0, 0, 0, 0.92)');
  grad.addColorStop(0.65, 'rgba(0, 0, 0, 0.55)');
  grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 128, 128);
  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

export class Scene3D {
  public readonly scene: THREE.Scene;
  public readonly camera: THREE.PerspectiveCamera;
  public readonly renderer: THREE.WebGLRenderer;

  private container: HTMLElement;
  private shadowTex: THREE.CanvasTexture;

  private cameraMode: 'overview' | 'tps' | 'map_edit' = 'overview';
  private theta = 0.05;
  private phi = 0.78;
  private distance = 28;
  private targetTheta = 0.05;
  private targetPhi = 0.78;
  private targetDistance = 28;

  private currentCamPos = new THREE.Vector3(0, 22, 22);
  private currentLookAt = new THREE.Vector3(0, 0.6, 0);
  private tpsTargetPos = new THREE.Vector3(0, 3, 10);
  private tpsTargetLook = new THREE.Vector3(0, 1.2, 0);
  private tpsAttackerPos = new THREE.Vector3();
  private tpsEnemyPos = new THREE.Vector3();
  private tpsPivotPos = new THREE.Vector3();
  private tpsOrbitYaw = 0;
  private tpsOrbitPitch = 0;
  private tpsOrbitZoom = 0;
  public cameraLocked = false;

  private shakeIntensity = 0;

  private wallPanels: { mesh: THREE.Mesh; normal: THREE.Vector3; pos: THREE.Vector3 }[] = [];
  private cellOverlays: THREE.Mesh[][] = [];
  private destFrameMesh!: THREE.LineLoop;
  private centerBorderLine!: THREE.Mesh;
  private floorPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  private raycaster = new THREE.Raycaster();

  private unitVisuals = new Map<string, UnitVisual>();
  private facilityVisuals = new Map<string, FacilityVisual>();
  private ghostGroup: THREE.Group | null = null;
  private ghostType: FacilityType | null = null;

  private aimGroup = new THREE.Group();
  private fanFillMesh!: THREE.Mesh;
  private fanBorderLine!: THREE.Line;
  private fanRangeArcLine!: THREE.Line;
  private sniperSightLine!: THREE.Line;
  private mainDottedLine!: THREE.Line;
  private dotMeshes: THREE.Mesh[] = [];
  private reflectDottedLine!: THREE.Line;
  private hitBullseyeGroup = new THREE.Group();
  private bullseyeOuterMat!: THREE.MeshBasicMaterial;
  private bullseyeInnerMat!: THREE.MeshBasicMaterial;
  private bullseyeTickMat!: THREE.MeshBasicMaterial;
  private bullseyeBaseScale = 1.0;

  private vfxList: ActiveVfx[] = [];
  private elapsed = 0;

  constructor(container: HTMLElement) {
    this.container = container;
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x38bdf8);
    this.scene.fog = new THREE.FogExp2(0x7dd3fc, 0.0042);

    const w = container.clientWidth || window.innerWidth;
    const h = container.clientHeight || window.innerHeight;
    this.camera = new THREE.PerspectiveCamera(46, w / h, 0.4, 240);

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(w, h);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;
    container.appendChild(this.renderer.domElement);

    this.shadowTex = createShadowTexture();

    this.setupLights();
    buildCityEnvironment(this.scene);
    this.buildArenaGrid();
    this.buildSmashAimVisuals();

    this.updateResponsiveDistance(w, h);
    this.distance = this.targetDistance;
    this.applyCameraTransform(0);

    window.addEventListener('resize', () => this.onResize());
  }

  private setupLights(): void {
    const hemi = new THREE.HemisphereLight(0xf0f9ff, 0x334155, 1.55);
    this.scene.add(hemi);

    const sun = new THREE.DirectionalLight(0xfffbeb, 1.75);
    sun.position.set(16, 34, 18);
    this.scene.add(sun);

    const rim = new THREE.DirectionalLight(0x38bdf8, 0.82);
    rim.position.set(-18, 16, -16);
    this.scene.add(rim);
  }

  private buildSmashAimVisuals(): void {
    this.scene.add(this.aimGroup);

    this.fanFillMesh = new THREE.Mesh(
      new THREE.BufferGeometry(),
      new THREE.MeshBasicMaterial({
        color: 0xf97316,
        transparent: true,
        opacity: 0.32,
        side: THREE.DoubleSide,
        depthWrite: false,
      })
    );
    this.fanBorderLine = new THREE.Line(
      new THREE.BufferGeometry(),
      new THREE.LineBasicMaterial({
        color: 0xfb923c,
        transparent: true,
        opacity: 0.92,
      })
    );
    this.fanRangeArcLine = new THREE.Line(
      new THREE.BufferGeometry(),
      new THREE.LineBasicMaterial({
        color: 0xfef08a,
        transparent: true,
        opacity: 0.9,
      })
    );

    this.sniperSightLine = new THREE.Line(
      new THREE.BufferGeometry(),
      new THREE.LineDashedMaterial({
        color: 0x34d399,
        dashSize: 0.35,
        gapSize: 0.2,
        transparent: true,
        opacity: 0.85,
      })
    );
    this.sniperSightLine.visible = false;

    this.mainDottedLine = new THREE.Line(
      new THREE.BufferGeometry(),
      new THREE.LineDashedMaterial({
        color: 0x38bdf8,
        dashSize: 0.28,
        gapSize: 0.24,
        transparent: true,
        opacity: 0.94,
      })
    );

    this.reflectDottedLine = new THREE.Line(
      new THREE.BufferGeometry(),
      new THREE.LineDashedMaterial({
        color: 0x93c5fd,
        dashSize: 0.26,
        gapSize: 0.2,
        transparent: true,
        opacity: 0.88,
      })
    );

    const dotGeo = new THREE.SphereGeometry(0.125, 10, 8);
    const dotMat = new THREE.MeshBasicMaterial({ color: 0x38bdf8 });
    for (let i = 0; i < 32; i++) {
      const dm = new THREE.Mesh(dotGeo, dotMat);
      dm.visible = false;
      this.dotMeshes.push(dm);
      this.aimGroup.add(dm);
    }

    this.bullseyeOuterMat = new THREE.MeshBasicMaterial({
      color: 0xf97316,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.96,
      depthTest: false,
    });
    this.bullseyeInnerMat = new THREE.MeshBasicMaterial({
      color: 0xfef08a,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.98,
      depthTest: false,
    });
    this.bullseyeTickMat = new THREE.MeshBasicMaterial({
      color: 0xfb923c,
      side: THREE.DoubleSide,
      depthTest: false,
    });

    const outerRing = new THREE.Mesh(
      new THREE.RingGeometry(0.52, 0.68, 32),
      this.bullseyeOuterMat
    );
    const innerRing = new THREE.Mesh(
      new THREE.RingGeometry(0.18, 0.3, 24),
      this.bullseyeInnerMat
    );
    for (let k = 0; k < 4; k++) {
      const tick = new THREE.Mesh(
        new THREE.PlaneGeometry(0.12, 0.34),
        this.bullseyeTickMat
      );
      const ang = (k * Math.PI) / 2 + Math.PI / 4;
      tick.position.set(Math.cos(ang) * 0.72, Math.sin(ang) * 0.72, 0);
      tick.rotation.z = ang;
      this.hitBullseyeGroup.add(tick);
    }
    this.hitBullseyeGroup.add(outerRing, innerRing);
    this.hitBullseyeGroup.renderOrder = 10;
    this.hitBullseyeGroup.visible = false;

    this.aimGroup.add(
      this.fanFillMesh,
      this.fanBorderLine,
      this.fanRangeArcLine,
      this.sniperSightLine,
      this.mainDottedLine,
      this.reflectDottedLine,
      this.hitBullseyeGroup
    );
    this.aimGroup.visible = false;
  }

  private buildArenaGrid(): void {
    const W = GRID.boardWidth;
    const D = GRID.boardDepth;
    const halfW = GRID.halfWidth;
    const halfD = GRID.halfDepth;
    const cs = GRID.cellSize;

    const slab = new THREE.Mesh(
      new THREE.BoxGeometry(W + 0.4, 0.6, D + 0.4),
      new THREE.MeshStandardMaterial({
        color: 0x0b1222,
        roughness: 0.82,
        metalness: 0.18,
      })
    );
    slab.position.y = -0.31;
    this.scene.add(slab);

    const baseTileGeo = new THREE.PlaneGeometry(cs, cs);
    const p1EvenMat = new THREE.MeshStandardMaterial({
      map: getArenaTileTexture(true, 'p1'),
      roughness: 0.72,
      metalness: 0.16,
    });
    const p1OddMat = new THREE.MeshStandardMaterial({
      map: getArenaTileTexture(false, 'p1'),
      roughness: 0.72,
      metalness: 0.16,
    });
    const p2EvenMat = new THREE.MeshStandardMaterial({
      map: getArenaTileTexture(true, 'p2'),
      roughness: 0.72,
      metalness: 0.16,
    });
    const p2OddMat = new THREE.MeshStandardMaterial({
      map: getArenaTileTexture(false, 'p2'),
      roughness: 0.72,
      metalness: 0.16,
    });
    const overlayGeo = new THREE.PlaneGeometry(cs * 0.94, cs * 0.94);

    for (let c = 0; c < GRID.cols; c++) {
      this.cellOverlays[c] = [];
      for (let r = 0; r < GRID.rows; r++) {
        const pos = cellToWorld(c, r);
        const isP1Half = r >= GRID.halfRows;
        const isEven = (c + r) % 2 === 0;
        const tileMat = isP1Half
          ? isEven
            ? p1EvenMat
            : p1OddMat
          : isEven
          ? p2EvenMat
          : p2OddMat;
        const tile = new THREE.Mesh(baseTileGeo, tileMat);
        tile.rotation.x = -Math.PI / 2;
        tile.position.set(pos.x, 0.004, pos.z);
        this.scene.add(tile);

        const ovMat = new THREE.MeshBasicMaterial({
          color: 0x38bdf8,
          transparent: true,
          opacity: 0.26,
          side: THREE.DoubleSide,
          depthWrite: false,
        });
        const ovMesh = new THREE.Mesh(overlayGeo, ovMat);
        ovMesh.rotation.x = -Math.PI / 2;
        ovMesh.position.set(pos.x, 0.016, pos.z);
        ovMesh.visible = false;
        this.scene.add(ovMesh);
        this.cellOverlays[c][r] = ovMesh;
      }
    }

    const gridPts: THREE.Vector3[] = [];
    for (let i = 0; i <= GRID.cols; i++) {
      const x = -halfW + i * cs;
      gridPts.push(
        new THREE.Vector3(x, 0.012, -halfD),
        new THREE.Vector3(x, 0.012, halfD)
      );
    }
    for (let j = 0; j <= GRID.rows; j++) {
      const z = -halfD + j * cs;
      gridPts.push(
        new THREE.Vector3(-halfW, 0.012, z),
        new THREE.Vector3(halfW, 0.012, z)
      );
    }
    const gridLines = new THREE.LineSegments(
      new THREE.BufferGeometry().setFromPoints(gridPts),
      new THREE.LineBasicMaterial({
        color: 0x334155,
        transparent: true,
        opacity: 0.9,
      })
    );
    this.scene.add(gridLines);

    this.centerBorderLine = new THREE.Mesh(
      new THREE.PlaneGeometry(W, 0.18),
      new THREE.MeshBasicMaterial({
        color: 0xfde047,
        transparent: true,
        opacity: 0.82,
      })
    );
    this.centerBorderLine.rotation.x = -Math.PI / 2;
    this.centerBorderLine.position.set(0, 0.015, 0);
    this.scene.add(this.centerBorderLine);

    const fh = cs * 0.48;
    const framePts = [
      new THREE.Vector3(-fh, 0.03, -fh),
      new THREE.Vector3(fh, 0.03, -fh),
      new THREE.Vector3(fh, 0.03, fh),
      new THREE.Vector3(-fh, 0.03, fh),
    ];
    this.destFrameMesh = new THREE.LineLoop(
      new THREE.BufferGeometry().setFromPoints(framePts),
      new THREE.LineBasicMaterial({ color: 0xfef08a })
    );
    this.destFrameMesh.visible = false;
    this.scene.add(this.destFrameMesh);

    const p1Bar = new THREE.Mesh(
      new THREE.PlaneGeometry(W, 0.22),
      new THREE.MeshBasicMaterial({
        color: TEAM_COLORS[1].num,
        transparent: true,
        opacity: 0.72,
      })
    );
    p1Bar.rotation.x = -Math.PI / 2;
    p1Bar.position.set(0, 0.014, halfD - 0.12);
    this.scene.add(p1Bar);

    const p2Bar = new THREE.Mesh(
      new THREE.PlaneGeometry(W, 0.22),
      new THREE.MeshBasicMaterial({
        color: TEAM_COLORS[2].num,
        transparent: true,
        opacity: 0.72,
      })
    );
    p2Bar.rotation.x = -Math.PI / 2;
    p2Bar.position.set(0, 0.014, -halfD + 0.12);
    this.scene.add(p2Bar);

    const wallDefs = [
      {
        w: W,
        pos: new THREE.Vector3(0, GRID.wallHeight * 0.5, halfD),
        rotY: Math.PI,
        normal: new THREE.Vector3(0, 0, -1),
      },
      {
        w: W,
        pos: new THREE.Vector3(0, GRID.wallHeight * 0.5, -halfD),
        rotY: 0,
        normal: new THREE.Vector3(0, 0, 1),
      },
      {
        w: D,
        pos: new THREE.Vector3(halfW, GRID.wallHeight * 0.5, 0),
        rotY: -Math.PI / 2,
        normal: new THREE.Vector3(-1, 0, 0),
      },
      {
        w: D,
        pos: new THREE.Vector3(-halfW, GRID.wallHeight * 0.5, 0),
        rotY: Math.PI / 2,
        normal: new THREE.Vector3(1, 0, 0),
      },
    ];

    for (const wd of wallDefs) {
      const mat = new THREE.MeshBasicMaterial({
        color: 0x38bdf8,
        transparent: true,
        opacity: 0.12,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const mesh = new THREE.Mesh(
        new THREE.PlaneGeometry(wd.w, GRID.wallHeight),
        mat
      );
      mesh.position.copy(wd.pos);
      mesh.rotation.y = wd.rotY;
      this.scene.add(mesh);
      this.wallPanels.push({ mesh, normal: wd.normal, pos: wd.pos });

      const curb = new THREE.Mesh(
        new THREE.BoxGeometry(wd.w + 0.24, 0.26, 0.22),
        new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.5 })
      );
      curb.position.set(wd.pos.x, 0.13, wd.pos.z);
      curb.rotation.y = wd.rotY;
      this.scene.add(curb);
    }

    for (const railY of [3.0, GRID.wallHeight]) {
      const railPts = [
        new THREE.Vector3(-halfW, railY, -halfD),
        new THREE.Vector3(halfW, railY, -halfD),
        new THREE.Vector3(halfW, railY, halfD),
        new THREE.Vector3(-halfW, railY, halfD),
        new THREE.Vector3(-halfW, railY, -halfD),
      ];
      const rail = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints(railPts),
        new THREE.LineBasicMaterial({
          color: railY === GRID.wallHeight ? 0x38bdf8 : 0x1e3a8a,
          transparent: true,
          opacity: railY === GRID.wallHeight ? 0.42 : 0.22,
        })
      );
      this.scene.add(rail);
    }
  }

  public onResize(): void {
    const w = this.container.clientWidth || window.innerWidth;
    const h = this.container.clientHeight || window.innerHeight;
    this.camera.aspect = w / h;
    this.updateResponsiveDistance(w, h);
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
  }

  private updateResponsiveDistance(
    w = this.container.clientWidth || window.innerWidth,
    h = this.container.clientHeight || window.innerHeight
  ): void {
    const aspect = w / Math.max(h, 1);
    if (aspect < 0.85) {
      this.targetDistance = Math.min(72, 29.0 / Math.max(aspect, 0.38));
    } else {
      this.targetDistance = 31.0;
    }
    this.camera.clearViewOffset();
    this.camera.updateProjectionMatrix();
  }

  public setOverviewMode(player?: PlayerId, instant = false): void {
    this.cameraMode = 'overview';
    this.camera.fov = 46;
    this.camera.updateProjectionMatrix();
    if (player !== undefined) {
      const isPortrait = this.camera.aspect < 0.85;
      const baseTilt = isPortrait ? 0.05 : 0.14;
      this.targetTheta = player === 1 ? baseTilt : Math.PI + baseTilt;
      this.targetPhi = 0.78;
      this.updateResponsiveDistance();
      if (instant) {
        this.theta = this.targetTheta;
        this.phi = this.targetPhi;
        this.distance = this.targetDistance;
        const sinPhi = Math.sin(this.phi);
        const cosPhi = Math.cos(this.phi);
        this.currentCamPos.set(
          this.distance * sinPhi * Math.sin(this.theta),
          0.5 + this.distance * cosPhi,
          this.distance * sinPhi * Math.cos(this.theta)
        );
        this.currentLookAt.set(0, 0.5, 0);
      }
    }
  }

  public setMapEditMode(): void {
    this.cameraMode = 'map_edit';
    this.camera.fov = 46;
    this.camera.clearViewOffset();
    this.camera.updateProjectionMatrix();
    this.targetTheta = 0;
    this.targetPhi = 0.68;
  }

  public setTpsCameraTarget(
    attackerPos: Vec3,
    targetPos: Vec3,
    aimYaw: number,
    aimRangeRatio: number = AIM_RANGE.default,
    hitPivot?: Vec3 | null
  ): void {
    this.cameraMode = 'tps';
    const isPortrait = this.camera.aspect < 0.75;
    const tpsFov = isPortrait ? 68 : 54;
    if (this.camera.fov !== tpsFov) {
      this.camera.fov = tpsFov;
      this.camera.clearViewOffset();
      this.camera.updateProjectionMatrix();
    }

    this.tpsAttackerPos.set(attackerPos.x, attackerPos.y, attackerPos.z);
    this.tpsEnemyPos.set(targetPos.x, targetPos.y, targetPos.z);

    const baseDx = targetPos.x - attackerPos.x;
    const baseDz = targetPos.z - attackerPos.z;
    const horizDist = Math.hypot(baseDx, baseDz);
    const baseLen = horizDist || 1;
    const bnx = baseDx / baseLen;
    const bnz = baseDz / baseLen;

    const aimX = Math.sin(aimYaw);
    const aimZ = Math.cos(aimYaw);

    let fwdX = bnx * 0.68 + aimX * 0.32;
    let fwdZ = bnz * 0.68 + aimZ * 0.32;
    const fLen = Math.hypot(fwdX, fwdZ) || 1;
    fwdX /= fLen;
    fwdZ /= fLen;

    const rangeNorm = Math.max(
      0,
      Math.min(1, (aimRangeRatio - AIM_RANGE.min) / (AIM_RANGE.max - AIM_RANGE.min))
    );
    const lookAhead = 3.2 + rangeNorm * 3.4;
    const extraHeight = rangeNorm * 0.85;

    const scopeBack = isPortrait ? 5.8 : 5.4;
    if (horizDist > scopeBack + 2.6) {
      // Far Sniper scope TPS: always safely in front of attacker regardless of drag yaw (zero camera snap!)
      const camX = targetPos.x - fwdX * scopeBack;
      const camZ = targetPos.z - fwdZ * scopeBack;
      const scopeHeight = targetPos.y + (isPortrait ? 4.3 : 3.9) + extraHeight;

      this.tpsTargetPos.set(camX, scopeHeight, camZ);
      this.tpsTargetLook.set(
        targetPos.x + fwdX * lookAhead,
        targetPos.y + 0.9,
        targetPos.z + fwdZ * lookAhead
      );
    } else if (horizDist > 4.2) {
      // Mid-range Sniper TPS: frame cleanly from behind attacker so dragging never snaps past attacker!
      const midBack = isPortrait ? 4.8 : 4.4;
      const midHeight =
        Math.max(attackerPos.y, targetPos.y) +
        (isPortrait ? 4.8 : 4.3) +
        extraHeight;
      this.tpsTargetPos.set(
        attackerPos.x - fwdX * midBack,
        midHeight,
        attackerPos.z - fwdZ * midBack
      );
      this.tpsTargetLook.set(
        targetPos.x + fwdX * lookAhead,
        targetPos.y + 0.9,
        targetPos.z + fwdZ * lookAhead
      );
    } else {
      const backDist = (isPortrait ? 6.8 : 6.2) + rangeNorm * 0.6;
      const camHeight =
        Math.max(attackerPos.y, targetPos.y) +
        (isPortrait ? 4.2 : 3.8) +
        extraHeight;
      this.tpsTargetPos.set(
        attackerPos.x - fwdX * backDist,
        camHeight,
        attackerPos.z - fwdZ * backDist
      );
      this.tpsTargetLook.set(
        targetPos.x + fwdX * (lookAhead + 0.4),
        targetPos.y + 0.95,
        targetPos.z + fwdZ * (lookAhead + 0.4)
      );
    }

    if (hitPivot) {
      this.tpsPivotPos.set(
        targetPos.x * 0.45 + hitPivot.x * 0.55,
        Math.max(0.8, targetPos.y * 0.5 + hitPivot.y * 0.5),
        targetPos.z * 0.45 + hitPivot.z * 0.55
      );
    } else {
      this.tpsPivotPos.set(
        targetPos.x * 0.65 + this.tpsTargetLook.x * 0.35,
        targetPos.y + 0.9,
        targetPos.z * 0.65 + this.tpsTargetLook.z * 0.35
      );
    }
  }

  public resetTpsOrbit(): void {
    this.tpsOrbitYaw = 0;
    this.tpsOrbitPitch = 0;
    this.tpsOrbitZoom = 0;
  }

  public hasTpsOrbitOffset(): boolean {
    return (
      Math.abs(this.tpsOrbitYaw) > 0.02 ||
      Math.abs(this.tpsOrbitPitch) > 0.02 ||
      Math.abs(this.tpsOrbitZoom) > 0.05
    );
  }

  public orbitTpsBy(deltaX: number, deltaY: number): void {
    if (this.cameraMode !== 'tps') return;
    this.tpsOrbitYaw -= deltaX * 0.0085;
    this.tpsOrbitPitch = Math.max(
      -0.24,
      Math.min(0.95, this.tpsOrbitPitch + deltaY * 0.0065)
    );
  }

  public zoomTpsBy(delta: number): void {
    if (this.cameraMode !== 'tps') return;
    this.tpsOrbitZoom = Math.max(-3.0, Math.min(13.0, this.tpsOrbitZoom + delta));
  }

  public orbitBy(deltaX: number, deltaY: number): void {
    if (this.cameraLocked || this.cameraMode === 'tps') return;
    this.targetTheta -= deltaX * 0.0075;
    this.targetPhi = Math.max(0.42, Math.min(1.25, this.targetPhi - deltaY * 0.006));
  }

  public zoomBy(delta: number): void {
    if (this.cameraLocked || this.cameraMode === 'tps') return;
    this.targetDistance = Math.max(17, Math.min(68, this.targetDistance + delta));
  }

  public triggerShake(intensity: number): void {
    this.shakeIntensity = Math.max(this.shakeIntensity, intensity);
  }

  public updateGridHighlights(hl: GridHighlightState, activePlayer: PlayerId): void {
    for (let c = 0; c < GRID.cols; c++) {
      for (let r = 0; r < GRID.rows; r++) {
        this.cellOverlays[c][r].visible = false;
      }
    }
    this.destFrameMesh.visible = false;

    if (hl.mapEditHalf) {
      for (let c = 0; c < GRID.cols; c++) {
        for (let r = GRID.halfRows; r < GRID.rows; r++) {
          const m = this.cellOverlays[c][r];
          m.visible = true;
          const mat = m.material as THREE.MeshBasicMaterial;
          mat.color.setHex(r === GRID.halfRows ? 0x38bdf8 : 0x22d3ee);
          mat.opacity = r === GRID.halfRows ? 0.14 : 0.22;
        }
      }
      return;
    }

    const moveHex = TEAM_COLORS[activePlayer].num;
    for (const cell of hl.reachableCells) {
      if (!isValidCell(cell.col, cell.row)) continue;
      const m = this.cellOverlays[cell.col][cell.row];
      m.visible = true;
      const mat = m.material as THREE.MeshBasicMaterial;
      mat.color.setHex(moveHex);
      mat.opacity = 0.22;
    }

    for (const tCell of hl.targetedCells) {
      if (!isValidCell(tCell.col, tCell.row)) continue;
      const m = this.cellOverlays[tCell.col][tCell.row];
      m.visible = true;
      const mat = m.material as THREE.MeshBasicMaterial;
      mat.color.setHex(0xef4444);
      mat.opacity = 0.52;
    }

    if (hl.destCell && isValidCell(hl.destCell.col, hl.destCell.row)) {
      const p = cellToWorld(hl.destCell.col, hl.destCell.row);
      this.destFrameMesh.position.set(p.x, 0, p.z);
      this.destFrameMesh.visible = true;
    }
  }

  public screenToGround(clientX: number, clientY: number): Vec3 | null {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndcX = ((clientX - rect.left) / rect.width) * 2 - 1;
    const ndcY = -((clientY - rect.top) / rect.height) * 2 + 1;
    this.raycaster.setFromCamera(new THREE.Vector2(ndcX, ndcY), this.camera);
    const out = new THREE.Vector3();
    const hit = this.raycaster.ray.intersectPlane(this.floorPlane, out);
    if (!hit) return null;
    return { x: out.x, y: 0, z: out.z };
  }

  public screenToGridCell(clientX: number, clientY: number): GridCoord | null {
    const g = this.screenToGround(clientX, clientY);
    if (!g) return null;
    if (
      Math.abs(g.x) > GRID.halfWidth + 0.2 ||
      Math.abs(g.z) > GRID.halfDepth + 0.2
    ) {
      return null;
    }
    return worldToCell(g.x, g.z);
  }

  public projectToScreen(worldPos: Vec3): { x: number; y: number; visible: boolean } {
    const v = new THREE.Vector3(worldPos.x, worldPos.y, worldPos.z);
    v.project(this.camera);
    const rect = this.renderer.domElement.getBoundingClientRect();
    return {
      x: (v.x * 0.5 + 0.5) * rect.width + rect.left,
      y: (-v.y * 0.5 + 0.5) * rect.height + rect.top,
      visible: v.z < 1 && v.z > -1,
    };
  }

  private createUnitVisual(u: UnitState): UnitVisual {
    const root = new THREE.Group();
    const bodyGroup = new THREE.Group();
    const followGroup = new THREE.Group();
    const followMaterials: THREE.MeshBasicMaterial[] = [];

    // Articulated 3D Tactical Agent Model (from models3d.ts)
    const rig = buildUnitCharacterModel(u);
    bodyGroup.add(rig.bodyRoot);

    let sniperBoxGroup: THREE.Group | undefined;

    if (u.type === 'tank') {
      const hexFillMat = new THREE.MeshBasicMaterial({
        color: 0xf59e0b,
        transparent: true,
        opacity: 0.2,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const hexDisk = new THREE.Mesh(
        new THREE.CircleGeometry(FOLLOW_ZONES.tank.radius, 6),
        hexFillMat
      );
      hexDisk.rotation.x = -Math.PI / 2;
      hexDisk.position.y = 0.036;

      const hexRimMat = new THREE.MeshBasicMaterial({
        color: 0xfbbf24,
        transparent: true,
        opacity: 0.55,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const hexRim = new THREE.Mesh(
        new THREE.CylinderGeometry(
          FOLLOW_ZONES.tank.radius,
          FOLLOW_ZONES.tank.radius,
          0.48,
          6,
          1,
          true
        ),
        hexRimMat
      );
      hexRim.position.y = 0.26;

      followGroup.add(hexDisk, hexRim);
      followMaterials.push(hexFillMat, hexRimMat);
    } else if (u.type === 'power') {
      const zoneFillMat = new THREE.MeshBasicMaterial({
        color: 0xef4444,
        transparent: true,
        opacity: 0.18,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const zoneDisk = new THREE.Mesh(
        new THREE.CircleGeometry(FOLLOW_ZONES.power.radius, 36),
        zoneFillMat
      );
      zoneDisk.rotation.x = -Math.PI / 2;
      zoneDisk.position.y = 0.035;

      const zoneRimMat = new THREE.MeshBasicMaterial({
        color: 0xf87171,
        transparent: true,
        opacity: 0.5,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const zoneRim = new THREE.Mesh(
        new THREE.CylinderGeometry(
          FOLLOW_ZONES.power.radius,
          FOLLOW_ZONES.power.radius,
          0.55,
          36,
          1,
          true
        ),
        zoneRimMat
      );
      zoneRim.position.y = 0.29;

      followGroup.add(zoneDisk, zoneRim);
      followMaterials.push(zoneFillMat, zoneRimMat);
    } else if (u.type === 'sniper') {
      sniperBoxGroup = new THREE.Group();
      const laserBoxMat = new THREE.MeshBasicMaterial({
        color: 0x34d399,
        transparent: true,
        opacity: 0.13,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const boxH = FOLLOW_ZONES.sniper.maxY;
      const boxGeo = new THREE.BoxGeometry(
        FOLLOW_ZONES.sniper.halfWidth * 2,
        boxH,
        1
      );
      boxGeo.translate(0, boxH * 0.5, 0.5);
      const laserBox = new THREE.Mesh(boxGeo, laserBoxMat);

      const coreBeamMat = new THREE.MeshBasicMaterial({
        color: 0x6ee7b7,
        transparent: true,
        opacity: 0.62,
        depthWrite: false,
      });
      const coreGeo = new THREE.BoxGeometry(0.09, 0.09, 1);
      coreGeo.translate(0, 0.92, 0.5);
      const coreBeam = new THREE.Mesh(coreGeo, coreBeamMat);

      sniperBoxGroup.add(laserBox, coreBeam);
      followGroup.add(sniperBoxGroup);
      followMaterials.push(laserBoxMat, coreBeamMat);
    } else {
      const ringY = FOLLOW_ZONES.tricker.ringCenterY;
      const torusMat = new THREE.MeshBasicMaterial({
        color: 0x3b82f6,
        transparent: true,
        opacity: 0.66,
        depthWrite: false,
      });
      const blueRing = new THREE.Mesh(
        new THREE.TorusGeometry(FOLLOW_ZONES.tricker.radius, 0.1, 12, 40),
        torusMat
      );
      blueRing.rotation.x = Math.PI / 2;
      blueRing.position.y = ringY;

      const aerialCylinderMat = new THREE.MeshBasicMaterial({
        color: 0x60a5fa,
        transparent: true,
        opacity: 0.11,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const aerialCyl = new THREE.Mesh(
        new THREE.CylinderGeometry(
          FOLLOW_ZONES.tricker.radius,
          FOLLOW_ZONES.tricker.radius,
          2.4,
          36,
          1,
          true
        ),
        aerialCylinderMat
      );
      aerialCyl.position.y = ringY;

      followGroup.add(blueRing, aerialCyl);
      followMaterials.push(torusMat, aerialCylinderMat);
    }

    const dirGeo = new THREE.ConeGeometry(0.22, 0.44, 4);
    dirGeo.rotateX(Math.PI / 2);
    const dirArrow = new THREE.Mesh(
      dirGeo,
      new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.85 })
    );
    dirArrow.position.set(0, 0.13, u.radius + 0.28);
    bodyGroup.add(dirArrow);

    const selectRing = new THREE.Mesh(
      new THREE.RingGeometry(u.radius + 0.22, u.radius + 0.38, 32),
      new THREE.MeshBasicMaterial({
        color: 0xfef08a,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.92,
      })
    );
    selectRing.rotation.x = -Math.PI / 2;
    selectRing.position.y = 0.032;
    selectRing.visible = false;

    const targetRing = new THREE.Mesh(
      new THREE.RingGeometry(u.radius + 0.28, u.radius + 0.48, 32),
      new THREE.MeshBasicMaterial({
        color: 0xef4444,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.95,
      })
    );
    targetRing.rotation.x = -Math.PI / 2;
    targetRing.position.y = 0.036;
    targetRing.visible = false;

    const shadowMat = new THREE.MeshBasicMaterial({
      map: this.shadowTex,
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
    });
    const shadowMesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), shadowMat);
    shadowMesh.rotation.x = -Math.PI / 2;
    shadowMesh.position.y = 0.02;
    this.scene.add(shadowMesh);

    const altitudeGeo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(0, 1, 0),
    ]);
    const altitudeLine = new THREE.Line(
      altitudeGeo,
      new THREE.LineBasicMaterial({
        color: TEAM_COLORS[u.owner].num,
        transparent: true,
        opacity: 0.45,
      })
    );
    altitudeLine.visible = false;
    this.scene.add(altitudeLine);

    root.add(bodyGroup, followGroup, selectRing, targetRing);
    this.scene.add(root);

    return {
      root,
      bodyGroup,
      followGroup,
      followMaterials,
      shadowMesh,
      shadowMat,
      altitudeLine,
      altitudeGeo,
      selectRing,
      targetRing,
      sniperBoxGroup,
      accentPart: rig.accentPart,
      weaponPart: rig.weaponPart,
    };
  }

  private computeClippedSniperLength(x: number, z: number, yaw: number): number {
    const fwdX = Math.sin(yaw);
    const fwdZ = Math.cos(yaw);
    let maxT = FOLLOW_ZONES.sniper.length;

    if (Math.abs(fwdX) > 1e-4) {
      const tx = fwdX > 0 ? (GRID.halfWidth - x) / fwdX : (-GRID.halfWidth - x) / fwdX;
      if (tx > 0) maxT = Math.min(maxT, tx);
    }
    if (Math.abs(fwdZ) > 1e-4) {
      const tz = fwdZ > 0 ? (GRID.halfDepth - z) / fwdZ : (-GRID.halfDepth - z) / fwdZ;
      if (tz > 0) maxT = Math.min(maxT, tz);
    }
    return Math.max(0.8, maxT);
  }

  private buildFacilityMesh(
    type: FacilityType,
    owner: PlayerId | 0 = 0,
    isGhost = false,
    shrouded = false
  ): FacilityVisual {
    const spec = FACILITY_SPECS[type];
    const parts = buildDetailedFacilityModel(type, owner, isGhost, shrouded);
    return {
      type,
      owner,
      shrouded,
      spanCols: spec.spanCols,
      spanRows: spec.spanRows,
      ...parts,
    };
  }

  public setBuildGhost(
    type: FacilityType | null,
    col: number,
    row: number,
    yaw: number,
    valid: boolean
  ): void {
    if (!type) {
      if (this.ghostGroup) {
        this.scene.remove(this.ghostGroup);
        this.ghostGroup = null;
        this.ghostType = null;
      }
      return;
    }

    const spec = FACILITY_SPECS[type];
    if (this.ghostType !== type || !this.ghostGroup) {
      if (this.ghostGroup) this.scene.remove(this.ghostGroup);
      const vis = this.buildFacilityMesh(type, 1, true, false);
      const W = spec.spanCols * GRID.cellSize;
      const D = spec.spanRows * GRID.cellSize;
      const validPlane = new THREE.Mesh(
        new THREE.PlaneGeometry(W, D),
        new THREE.MeshBasicMaterial({
          color: 0x22d3ee,
          side: THREE.DoubleSide,
          transparent: true,
          opacity: 0.34,
          depthTest: false,
        })
      );
      validPlane.name = 'validPlane';
      validPlane.rotation.x = -Math.PI / 2;
      validPlane.position.y = spec.height + 0.05;
      vis.root.add(validPlane);

      this.ghostGroup = vis.root;
      this.ghostType = type;
      this.scene.add(this.ghostGroup);
    }

    const pos = spanToWorldCenter(col, row, spec.spanCols, spec.spanRows);
    this.ghostGroup.position.set(pos.x, 0, pos.z);
    this.ghostGroup.rotation.y = yaw;

    const plane = this.ghostGroup.getObjectByName('validPlane') as THREE.Mesh | undefined;
    if (plane) {
      (plane.material as THREE.MeshBasicMaterial).color.setHex(
        valid ? 0x22d3ee : 0xef4444
      );
    }
  }

  public updateSmashAimVisuals(
    opts: {
      attackerPos?: Vec3;
      enemyPos: Vec3;
      baseYaw: number;
      fanHalfAngle: number;
      aimRangeRatio?: number;
      traj: TrajectoryResult | null;
      directHqMode?: boolean;
    } | null
  ): void {
    if (!opts) {
      this.aimGroup.visible = false;
      return;
    }

    this.aimGroup.visible = true;
    const {
      attackerPos,
      enemyPos,
      baseYaw,
      fanHalfAngle,
      aimRangeRatio = AIM_RANGE.default,
      traj,
      directHqMode,
    } = opts;

    // Show Sniper Sight Line when aiming from afar (> 1.5 cells)
    if (
      attackerPos &&
      Math.hypot(enemyPos.x - attackerPos.x, enemyPos.z - attackerPos.z) >
        GRID.cellSize * 1.55
    ) {
      this.sniperSightLine.visible = true;
      this.sniperSightLine.geometry.dispose();
      this.sniperSightLine.geometry = new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(attackerPos.x, attackerPos.y + 1.05, attackerPos.z),
        new THREE.Vector3(enemyPos.x, enemyPos.y + 0.9, enemyPos.z),
      ]);
      this.sniperSightLine.computeLineDistances();
    } else {
      this.sniperSightLine.visible = false;
    }

    if (directHqMode) {
      this.fanFillMesh.visible = false;
      this.fanBorderLine.visible = false;
      this.fanRangeArcLine.visible = false;
      this.mainDottedLine.visible = false;
      this.reflectDottedLine.visible = false;
      for (const dm of this.dotMeshes) dm.visible = false;
      this.bullseyeOuterMat.color.setHex(0xf59e0b);
      this.bullseyeInnerMat.color.setHex(0xfef9c3);
      this.bullseyeTickMat.color.setHex(0xfde047);
      this.bullseyeBaseScale = 1.1;
      this.hitBullseyeGroup.scale.setScalar(this.bullseyeBaseScale);
      this.hitBullseyeGroup.visible = true;
      this.hitBullseyeGroup.position.set(enemyPos.x, 2.1, enemyPos.z);
      return;
    }

    this.fanFillMesh.visible = true;
    this.fanBorderLine.visible = true;
    this.fanRangeArcLine.visible = true;

    const fanRadius = GRID.cellSize * 4.2;
    const rangeNorm = Math.max(
      0.08,
      Math.min(1, (aimRangeRatio - AIM_RANGE.min) / (AIM_RANGE.max - AIM_RANGE.min))
    );
    const curArcRadius = fanRadius * (0.18 + rangeNorm * 0.82);

    const segs = 32;
    const fanPositions: number[] = [];
    const borderPts: THREE.Vector3[] = [];
    const arcPts: THREE.Vector3[] = [];
    const yFan = enemyPos.y + 0.08;

    borderPts.push(new THREE.Vector3(enemyPos.x, yFan + 0.01, enemyPos.z));

    for (let i = 0; i <= segs; i++) {
      const a0 = baseYaw - fanHalfAngle + (i / segs) * (fanHalfAngle * 2);
      const px = enemyPos.x + Math.sin(a0) * fanRadius;
      const pz = enemyPos.z + Math.cos(a0) * fanRadius;
      borderPts.push(new THREE.Vector3(px, yFan + 0.01, pz));

      const ax = enemyPos.x + Math.sin(a0) * curArcRadius;
      const az = enemyPos.z + Math.cos(a0) * curArcRadius;
      arcPts.push(new THREE.Vector3(ax, yFan + 0.025, az));

      if (i < segs) {
        const a1 = baseYaw - fanHalfAngle + ((i + 1) / segs) * (fanHalfAngle * 2);
        const nx = enemyPos.x + Math.sin(a1) * fanRadius;
        const nz = enemyPos.z + Math.cos(a1) * fanRadius;
        fanPositions.push(
          enemyPos.x,
          yFan,
          enemyPos.z,
          px,
          yFan,
          pz,
          nx,
          yFan,
          nz
        );
      }
    }
    borderPts.push(new THREE.Vector3(enemyPos.x, yFan + 0.01, enemyPos.z));

    this.fanFillMesh.geometry.dispose();
    const fanGeo = new THREE.BufferGeometry();
    fanGeo.setAttribute(
      'position',
      new THREE.Float32BufferAttribute(fanPositions, 3)
    );
    this.fanFillMesh.geometry = fanGeo;

    this.fanBorderLine.geometry.dispose();
    this.fanBorderLine.geometry = new THREE.BufferGeometry().setFromPoints(borderPts);

    this.fanRangeArcLine.geometry.dispose();
    this.fanRangeArcLine.geometry = new THREE.BufferGeometry().setFromPoints(arcPts);

    // Color-code trajectory when HQ crash, Ally/Enemy Combo, or Facility Effect triggers within preview!
    const triggerKind = traj?.triggerKind ?? 'none';
    const theme =
      triggerKind === 'hq_crash'
        ? {
            main: 0xfde047,
            reflect: 0xfef08a,
            dot: 0xfde047,
            bullOuter: 0xf59e0b,
            bullInner: 0xfef9c3,
            tick: 0xfde047,
            arc: 0xfde047,
            bullScale: 1.24,
          }
        : triggerKind === 'combo'
        ? {
            main: 0xe879f9,
            reflect: 0xf5d0fe,
            dot: 0xf0abfc,
            bullOuter: 0xd946ef,
            bullInner: 0xfae8ff,
            tick: 0xe879f9,
            arc: 0xe879f9,
            bullScale: 1.2,
          }
        : triggerKind === 'facility'
        ? {
            main: 0x00ffa3,
            reflect: 0x6ee7b7,
            dot: 0x34d399,
            bullOuter: 0x10b981,
            bullInner: 0xd1fae5,
            tick: 0x34d399,
            arc: 0x34d399,
            bullScale: 1.18,
          }
        : {
            main: 0x38bdf8,
            reflect: 0x93c5fd,
            dot: 0x38bdf8,
            bullOuter: 0xf97316,
            bullInner: 0xfef08a,
            tick: 0xfb923c,
            arc: 0xfef08a,
            bullScale: 1.0,
          };

    (this.mainDottedLine.material as THREE.LineDashedMaterial).color.setHex(
      theme.main
    );
    (this.reflectDottedLine.material as THREE.LineDashedMaterial).color.setHex(
      theme.reflect
    );
    (this.fanRangeArcLine.material as THREE.LineBasicMaterial).color.setHex(
      theme.arc
    );
    this.bullseyeOuterMat.color.setHex(theme.bullOuter);
    this.bullseyeInnerMat.color.setHex(theme.bullInner);
    this.bullseyeTickMat.color.setHex(theme.tick);
    this.bullseyeBaseScale = theme.bullScale;
    this.hitBullseyeGroup.scale.setScalar(this.bullseyeBaseScale);

    if (traj && traj.points.length >= 2) {
      const combinedDots: Vec3[] = [...traj.points, ...traj.reflectPoints.slice(1)];
      this.mainDottedLine.visible = true;
      this.mainDottedLine.geometry.dispose();
      this.mainDottedLine.geometry = new THREE.BufferGeometry().setFromPoints(
        traj.points.map((p) => new THREE.Vector3(p.x, p.y, p.z))
      );
      this.mainDottedLine.computeLineDistances();

      if (this.dotMeshes.length > 0) {
        (this.dotMeshes[0].material as THREE.MeshBasicMaterial).color.setHex(
          theme.dot
        );
      }

      const stepStride = Math.max(
        1,
        Math.floor(combinedDots.length / this.dotMeshes.length)
      );
      let dotIdx = 0;
      for (
        let pi = 1;
        pi < combinedDots.length && dotIdx < this.dotMeshes.length;
        pi += stepStride
      ) {
        const pt = combinedDots[pi];
        const dm = this.dotMeshes[dotIdx++];
        dm.visible = true;
        dm.position.set(pt.x, pt.y, pt.z);
      }
      for (; dotIdx < this.dotMeshes.length; dotIdx++) {
        this.dotMeshes[dotIdx].visible = false;
      }

      if (traj.reflectPoints.length >= 2) {
        this.reflectDottedLine.visible = true;
        this.reflectDottedLine.geometry.dispose();
        this.reflectDottedLine.geometry = new THREE.BufferGeometry().setFromPoints(
          traj.reflectPoints.map((p) => new THREE.Vector3(p.x, p.y, p.z))
        );
        this.reflectDottedLine.computeLineDistances();
      } else {
        this.reflectDottedLine.visible = false;
      }

      if (traj.hitPoint) {
        this.hitBullseyeGroup.visible = true;
        this.hitBullseyeGroup.position.set(
          traj.hitPoint.x,
          Math.max(0.45, traj.hitPoint.y),
          traj.hitPoint.z
        );
      } else {
        this.hitBullseyeGroup.visible = false;
      }
    } else {
      this.mainDottedLine.visible = false;
      this.reflectDottedLine.visible = false;
      this.hitBullseyeGroup.visible = false;
      for (const dm of this.dotMeshes) dm.visible = false;
    }
  }

  public spawnEventVfx(ev: PhysicsEvent): void {
    if (ev.shakeIntensity) {
      this.triggerShake(ev.shakeIntensity);
    }

    if ((ev.kind === 'follow_sniper' || ev.kind === 'snipe_shot') && ev.sourcePos) {
      const start = new THREE.Vector3(ev.sourcePos.x, ev.sourcePos.y, ev.sourcePos.z);
      const end = new THREE.Vector3(ev.position.x, ev.position.y, ev.position.z);
      const dir = new THREE.Vector3().subVectors(end, start);
      const len = Math.max(0.2, dir.length());

      const beamMat = new THREE.MeshBasicMaterial({
        color: ev.kind === 'snipe_shot' ? 0x34d399 : 0x6ee7b7,
        transparent: true,
        opacity: 0.95,
        depthWrite: false,
      });
      const cylGeo = new THREE.CylinderGeometry(
        ev.kind === 'snipe_shot' ? 0.14 : 0.1,
        ev.kind === 'snipe_shot' ? 0.14 : 0.1,
        len,
        10
      );
      cylGeo.rotateX(Math.PI / 2);
      const beamMesh = new THREE.Mesh(cylGeo, beamMat);
      beamMesh.position.copy(start).addScaledVector(dir, 0.5);
      beamMesh.lookAt(end);
      this.scene.add(beamMesh);

      this.vfxList.push({
        mesh: beamMesh,
        age: 0,
        duration: ev.kind === 'snipe_shot' ? 0.42 : 0.34,
        onUpdate: (t) => {
          beamMat.opacity = 0.95 * (1 - t);
          const s = 1 - t * 0.65;
          beamMesh.scale.set(s, s, 1);
        },
      });

      if (ev.kind === 'snipe_shot') return;
    }

    if (ev.kind === 'follow_tricker' && ev.label === 'AERIAL LINK') {
      const pillarMat = new THREE.MeshBasicMaterial({
        color: 0x60a5fa,
        transparent: true,
        opacity: 0.72,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const pillar = new THREE.Mesh(
        new THREE.CylinderGeometry(0.85, 1.35, ev.position.y + 0.5, 20, 1, true),
        pillarMat
      );
      pillar.position.set(ev.position.x, (ev.position.y + 0.5) * 0.5, ev.position.z);
      this.scene.add(pillar);
      this.vfxList.push({
        mesh: pillar,
        age: 0,
        duration: 0.35,
        onUpdate: (t) => {
          pillar.scale.set(1 + t * 0.8, 1, 1 + t * 0.8);
          pillarMat.opacity = 0.72 * (1 - t);
        },
      });
    }

    if (
      (ev.kind === 'spike_explode' && ev.label === 'EXPLODE') ||
      ev.kind === 'hq_destroy' ||
      ev.kind === 'hq_crash'
    ) {
      const sphereMat = new THREE.MeshBasicMaterial({
        color: ev.kind === 'hq_destroy' ? 0xfde047 : 0xf97316,
        transparent: true,
        opacity: 0.78,
        depthWrite: false,
      });
      const sphere = new THREE.Mesh(new THREE.SphereGeometry(1, 20, 16), sphereMat);
      sphere.position.set(ev.position.x, ev.position.y, ev.position.z);
      this.scene.add(sphere);
      const maxS = ev.kind === 'hq_destroy' ? 6.5 : 3.8;
      this.vfxList.push({
        mesh: sphere,
        age: 0,
        duration: ev.kind === 'hq_destroy' ? 0.62 : 0.42,
        onUpdate: (t) => {
          sphere.scale.setScalar(0.8 + t * maxS);
          sphereMat.opacity = 0.78 * (1 - t);
        },
      });
      return;
    }

    const colHex = ev.color ? new THREE.Color(ev.color).getHex() : 0xffffff;
    const ringMat = new THREE.MeshBasicMaterial({
      color: colHex,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.88,
      depthWrite: false,
    });
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(0.24, 0.5, ev.kind === 'anchor_stop' ? 6 : 24),
      ringMat
    );
    ring.position.set(ev.position.x, Math.max(0.06, ev.position.y * 0.6), ev.position.z);
    ring.rotation.x = -Math.PI / 2;
    this.scene.add(ring);
    const maxScale = ev.kind === 'ko' ? 4.0 : ev.kind === 'anchor_stop' ? 3.4 : 2.3;
    this.vfxList.push({
      mesh: ring,
      age: 0,
      duration: ev.kind === 'ko' ? 0.48 : 0.3,
      onUpdate: (t) => {
        ring.scale.setScalar(0.6 + t * maxScale);
        ringMat.opacity = 0.88 * (1 - t);
      },
    });
  }

  public syncAndRender(
    dt: number,
    units: UnitState[],
    facilities: FacilityState[],
    viewerPlayer: PlayerId,
    activePlayer: PlayerId,
    visionCells: Set<string>,
    selectedUnitId: string | null,
    targetedUnitId: string | null,
    previewDest: {
      unitId: string;
      col: number;
      row: number;
      elev: number;
      yaw: number;
    } | null,
    phase: GamePhase,
    forceVisibleUnitIds: Set<string> = new Set()
  ): void {
    this.elapsed += dt;

    const liveUnitIds = new Set<string>();
    for (const u of units) {
      if (!u.alive) continue;
      liveUnitIds.add(u.id);
      let vis = this.unitVisuals.get(u.id);
      if (!vis) {
        vis = this.createUnitVisual(u);
        this.unitVisuals.set(u.id, vis);
      }

      // Fog of War: Hide all units during local handoff, and hide unseen stationary enemy units!
      const isVisibleToViewer =
        phase !== 'handoff' &&
        (phase === 'lobby' ||
          phase === 'game_over' ||
          u.owner === viewerPlayer ||
          u.flying ||
          u.lungeTimer > 0 ||
          u.id === targetedUnitId ||
          forceVisibleUnitIds.has(u.id) ||
          visionCells.has(`${u.col},${u.row}`));

      if (!isVisibleToViewer) {
        vis.root.visible = false;
        vis.shadowMesh.visible = false;
        vis.altitudeLine.visible = false;
        continue;
      }

      vis.root.visible = true;
      vis.shadowMesh.visible = true;

      let drawX = u.x;
      let drawY = u.y;
      let drawZ = u.z;
      let drawYaw = u.yaw;

      if (
        previewDest &&
        previewDest.unitId === u.id &&
        (phase === 'tactics' || phase === 'smash_aim')
      ) {
        const p = cellToWorld(previewDest.col, previewDest.row);
        drawX = p.x;
        drawY = previewDest.elev;
        drawZ = p.z;
        drawYaw = previewDest.yaw;
      }

      if (u.lungeTimer > 0) {
        const kick = Math.sin((u.lungeTimer / 0.24) * Math.PI) * 0.76;
        drawX += u.lungeDirX * kick;
        drawZ += u.lungeDirZ * kick;
      }

      vis.root.position.set(drawX, drawY, drawZ);
      vis.bodyGroup.rotation.y = drawYaw;
      vis.followGroup.rotation.y = drawYaw;

      // Subtle heroic idle breathing & wing/scarf motion (keeps characters alive in 3D!)
      const phaseSeed = (u.col * 1.7 + u.row * 2.3) % 6.28;
      if (!u.flying) {
        vis.bodyGroup.position.y = Math.sin(this.elapsed * 3.4 + phaseSeed) * 0.028;
      } else {
        vis.bodyGroup.position.y = 0;
      }
      if (vis.accentPart) {
        vis.accentPart.rotation.x = Math.sin(this.elapsed * 4.5 + phaseSeed) * 0.06;
      }

      if (u.type === 'sniper' && vis.sniperBoxGroup) {
        const len = this.computeClippedSniperLength(drawX, drawZ, drawYaw);
        vis.sniperBoxGroup.scale.set(1, 1, len);
      }

      vis.selectRing.visible = u.id === selectedUnitId;
      if (vis.selectRing.visible) {
        vis.selectRing.scale.setScalar(1 + Math.sin(this.elapsed * 6) * 0.08);
      }

      vis.targetRing.visible = u.id === targetedUnitId;
      if (vis.targetRing.visible) {
        vis.targetRing.scale.setScalar(1 + Math.sin(this.elapsed * 8) * 0.1);
      }

      const isFriendly = u.owner === activePlayer;
      const isSelectedAttacker =
        (phase === 'tactics' || phase === 'smash_aim') && u.id === selectedUnitId;
      const readyFactor = isSelectedAttacker
        ? 0.18
        : isFriendly && !u.followUpUsed
        ? 1.0 + Math.sin(this.elapsed * 4.5) * 0.12
        : isFriendly && u.followUpUsed
        ? 0.2
        : u.isAnchor
        ? 0.75
        : 0.34;

      for (let mi = 0; mi < vis.followMaterials.length; mi++) {
        const mat = vis.followMaterials[mi];
        const baseOp =
          u.type === 'power' || u.type === 'tank'
            ? mi === 0
              ? 0.2
              : 0.5
            : u.type === 'sniper'
            ? mi === 0
              ? 0.15
              : 0.62
            : mi === 0
            ? 0.66
            : 0.12;
        mat.opacity = baseOp * readyFactor;
      }

      vis.shadowMesh.position.set(drawX, 0.022, drawZ);
      const baseShadowSize = u.radius * 2.4;
      const shrink = 1 / (1 + drawY * 0.15);
      vis.shadowMesh.scale.setScalar(baseShadowSize * shrink);
      vis.shadowMat.opacity = Math.max(0.14, 0.76 / (1 + drawY * 0.26));

      if (drawY > 0.25) {
        vis.altitudeLine.visible = true;
        const posAttr = vis.altitudeGeo.getAttribute('position') as THREE.BufferAttribute;
        posAttr.setXYZ(0, drawX, 0.03, drawZ);
        posAttr.setXYZ(1, drawX, drawY, drawZ);
        posAttr.needsUpdate = true;
      } else {
        vis.altitudeLine.visible = false;
      }
    }

    for (const [id, vis] of this.unitVisuals.entries()) {
      if (!liveUnitIds.has(id)) {
        this.scene.remove(vis.root);
        this.scene.remove(vis.shadowMesh);
        this.scene.remove(vis.altitudeLine);
        this.unitVisuals.delete(id);
      }
    }

    const liveFacIds = new Set<string>();
    for (const f of facilities) {
      if (f.durability <= 0 && f.type !== 'hq') continue;
      if (f.type === 'hq' && f.durability <= 0 && phase === 'game_over') continue;
      liveFacIds.add(f.id);

      const shouldShroud =
        phase === 'handoff' ||
        (phase !== 'lobby' &&
          phase !== 'game_over' &&
          f.owner !== viewerPlayer &&
          !f.revealedBy[viewerPlayer]);

      let fvis = this.facilityVisuals.get(f.id);
      if (
        !fvis ||
        fvis.type !== f.type ||
        fvis.owner !== f.owner ||
        fvis.shrouded !== shouldShroud
      ) {
        if (fvis) this.scene.remove(fvis.root);
        fvis = this.buildFacilityMesh(f.type, f.owner, false, shouldShroud);
        this.scene.add(fvis.root);
        this.facilityVisuals.set(f.id, fvis);
      }
      fvis.root.position.set(f.x, 0, f.z);
      fvis.root.rotation.y = shouldShroud ? 0 : f.yaw;

      if (shouldShroud && fvis.shroudBeacon) {
        fvis.shroudBeacon.rotation.y = this.elapsed * 1.1;
      } else if (f.type === 'hq' && fvis.hqCoreOrb && fvis.hqRing) {
        fvis.hqCoreOrb.rotation.y = this.elapsed * 1.4;
        fvis.hqRing.rotation.z = this.elapsed * 0.9;
        const hitJitter =
          f.animTimer > 0 ? Math.sin(this.elapsed * 45) * 0.14 : 0;
        fvis.root.position.x = f.x + hitJitter;
      } else if (f.type === 'accel' && fvis.chevrons) {
        for (let i = 0; i < fvis.chevrons.length; i++) {
          const wave = Math.sin(this.elapsed * 7 - i * 1.4) * 0.5 + 0.5;
          const mat = fvis.chevrons[i].material as THREE.MeshBasicMaterial;
          mat.opacity = 0.35 + wave * 0.65;
        }
      } else if ((f.type === 'jumppad' || f.type === 'springtrap') && fvis.topPlate) {
        const kick =
          f.animTimer > 0 ? Math.sin((f.animTimer / 0.45) * Math.PI) * 0.42 : 0;
        const bob = f.type === 'jumppad' ? Math.sin(this.elapsed * 3.5) * 0.03 : 0;
        fvis.topPlate.position.y = kick + bob;
      } else if (f.type === 'bumper' && fvis.bumperFrontMat) {
        fvis.bumperFrontMat.emissiveIntensity = f.animTimer > 0 ? 1.5 : 0.65;
      } else if (f.type === 'spike' && fvis.spikeCoreMat && fvis.crackWire) {
        if (f.durability === 1) {
          const pulse = 0.65 + Math.sin(this.elapsed * 14) * 0.35;
          fvis.spikeCoreMat.color.setHex(0xf97316);
          fvis.spikeCoreMat.emissive.setHex(0xfacc15);
          fvis.spikeCoreMat.emissiveIntensity = pulse;
          fvis.crackWire.visible = true;
        } else {
          fvis.spikeCoreMat.color.setHex(0xdc2626);
          fvis.spikeCoreMat.emissive.setHex(0xef4444);
          fvis.spikeCoreMat.emissiveIntensity = 0.4;
          fvis.crackWire.visible = false;
        }
      }
    }

    for (const [id, fvis] of this.facilityVisuals.entries()) {
      if (!liveFacIds.has(id)) {
        this.scene.remove(fvis.root);
        this.facilityVisuals.delete(id);
      }
    }

    for (let i = this.vfxList.length - 1; i >= 0; i--) {
      const v = this.vfxList[i];
      v.age += dt;
      const t = Math.min(1, v.age / v.duration);
      v.onUpdate(t);
      if (t >= 1) {
        this.scene.remove(v.mesh);
        this.vfxList.splice(i, 1);
      }
    }

    this.applyCameraTransform(dt);
    this.updateTpsOcclusion(facilities);

    if (this.hitBullseyeGroup.visible) {
      this.hitBullseyeGroup.quaternion.copy(this.camera.quaternion);
      const s = this.bullseyeBaseScale * (1 + Math.sin(this.elapsed * 7) * 0.08);
      this.hitBullseyeGroup.scale.setScalar(s);
    }

    const camDir = new THREE.Vector3()
      .subVectors(this.currentLookAt, this.camera.position)
      .normalize();
    for (const wp of this.wallPanels) {
      const dot = camDir.dot(wp.normal);
      const distToWall = this.camera.position.distanceTo(wp.pos);
      const mat = wp.mesh.material as THREE.MeshBasicMaterial;
      if (dot > 0.1 || (this.cameraMode === 'tps' && distToWall < 9.5 && dot > -0.25)) {
        mat.opacity = 0.02;
      } else {
        mat.opacity = 0.16;
      }
    }

    this.renderer.render(this.scene, this.camera);
  }

  private updateTpsOcclusion(facilities: FacilityState[]): void {
    const cam = this.camera.position;
    const camFwdX = this.currentLookAt.x - cam.x;
    const camFwdZ = this.currentLookAt.z - cam.z;
    const camFwdLen = Math.hypot(camFwdX, camFwdZ) || 1;
    const fnx = camFwdX / camFwdLen;
    const fnz = camFwdZ / camFwdLen;

    const checkPoints = [this.tpsAttackerPos, this.tpsEnemyPos];
    const distCamToAttacker = Math.hypot(
      this.tpsAttackerPos.x - cam.x,
      this.tpsAttackerPos.z - cam.z
    );

    for (const f of facilities) {
      const fvis = this.facilityVisuals.get(f.id);
      if (!fvis) continue;
      if (!f.blocksMovement && !fvis.shrouded) continue;

      let occluding = false;
      const effHeight = fvis.shrouded ? 2.5 : f.height;
      if (this.cameraMode === 'tps' && effHeight > 1.0) {
        const reach = Math.hypot(f.width * 0.5, f.depth * 0.5) + 0.55;

        // Don't hide a rooftop that the attacker or target is currently standing on
        const standingOnRoof = checkPoints.some(
          (pt) =>
            Math.abs(pt.x - f.x) <= f.width * 0.5 + 0.2 &&
            Math.abs(pt.z - f.z) <= f.depth * 0.5 + 0.2 &&
            pt.y >= effHeight - 0.35
        );

        if (!standingOnRoof) {
          // 1. Check sightline segments from TPS camera -> attacker AND camera -> target enemy
          for (const pt of checkPoints) {
            const sx = pt.x - cam.x;
            const sz = pt.z - cam.z;
            const segLen2 = sx * sx + sz * sz;
            if (segLen2 <= 0.01) continue;
            const t = Math.max(
              0,
              Math.min(1, ((f.x - cam.x) * sx + (f.z - cam.z) * sz) / segLen2)
            );
            const px = cam.x + sx * t;
            const pz = cam.z + sz * t;
            const nearSeg = Math.hypot(f.x - px, f.z - pz) < reach;
            const isPointItself = Math.hypot(f.x - pt.x, f.z - pt.z) < 0.5;
            if (nearSeg && t < 0.96 && !isPointItself) {
              occluding = true;
              break;
            }
          }

          // 2. Also fade tall foreground buildings intruding near the camera lens before the attacker
          if (!occluding) {
            const relX = f.x - cam.x;
            const relZ = f.z - cam.z;
            const along = relX * fnx + relZ * fnz;
            const lateral = Math.abs(-relX * fnz + relZ * fnx);
            if (
              along > -0.8 &&
              along < distCamToAttacker + 1.0 &&
              lateral < reach + 1.15
            ) {
              occluding = true;
            }
          }
        }
      }

      fvis.root.traverse((obj) => {
        const anyObj = obj as THREE.Mesh | THREE.Line;
        if (!anyObj.material) return;
        const mats = Array.isArray(anyObj.material)
          ? anyObj.material
          : [anyObj.material];
        for (const mat of mats) {
          if (mat.userData.baseOpacity === undefined) {
            mat.userData.baseOpacity = mat.opacity;
            mat.userData.baseTransparent = mat.transparent;
            mat.userData.baseDepthWrite = mat.depthWrite;
          }
          const baseOp = mat.userData.baseOpacity as number;
          const baseTrans = mat.userData.baseTransparent as boolean;
          const baseDw = mat.userData.baseDepthWrite as boolean;

          const nextTrans = occluding ? true : baseTrans;
          const nextOp = occluding ? Math.min(baseOp, 0.18) : baseOp;
          const nextDw = occluding ? false : baseDw;

          if (mat.transparent !== nextTrans) {
            mat.transparent = nextTrans;
            mat.needsUpdate = true;
          }
          mat.opacity = nextOp;
          mat.depthWrite = nextDw;
        }
      });
    }
  }

  private applyCameraTransform(dt: number): void {
    const smooth = dt > 0 ? 1 - Math.exp(-10.5 * dt) : 1;

    if (this.cameraMode === 'overview' || this.cameraMode === 'map_edit') {
      let dTheta = this.targetTheta - this.theta;
      while (dTheta > Math.PI) dTheta -= Math.PI * 2;
      while (dTheta < -Math.PI) dTheta += Math.PI * 2;

      const desiredDist =
        this.cameraMode === 'map_edit' ? this.targetDistance * 0.78 : this.targetDistance;

      this.theta += dTheta * smooth;
      this.phi += (this.targetPhi - this.phi) * smooth;
      this.distance += (desiredDist - this.distance) * smooth;

      const lookZ = this.cameraMode === 'map_edit' ? GRID.halfDepth * 0.5 : 0;
      const sinPhi = Math.sin(this.phi);
      const cosPhi = Math.cos(this.phi);
      const desiredPos = new THREE.Vector3(
        this.distance * sinPhi * Math.sin(this.theta),
        0.5 + this.distance * cosPhi,
        lookZ + this.distance * sinPhi * Math.cos(this.theta)
      );
      const desiredLook = new THREE.Vector3(0, 0.5, lookZ);

      this.currentCamPos.lerp(desiredPos, smooth);
      this.currentLookAt.lerp(desiredLook, smooth);
    } else {
      if (this.hasTpsOrbitOffset()) {
        const rel = new THREE.Vector3().subVectors(
          this.tpsTargetPos,
          this.tpsPivotPos
        );
        const baseRadius = Math.max(4.0, rel.length());
        const baseHoriz = Math.max(0.01, Math.hypot(rel.x, rel.z));
        const baseYaw = Math.atan2(rel.x, rel.z);
        const baseElev = Math.atan2(rel.y, baseHoriz);

        const orbitYaw = baseYaw + this.tpsOrbitYaw;
        const orbitElev = Math.max(
          0.14,
          Math.min(1.38, baseElev + this.tpsOrbitPitch)
        );
        const orbitRadius = Math.max(
          4.5,
          Math.min(24.0, baseRadius + this.tpsOrbitZoom)
        );

        const horizR = orbitRadius * Math.cos(orbitElev);
        const orbitedPos = new THREE.Vector3(
          this.tpsPivotPos.x + horizR * Math.sin(orbitYaw),
          Math.max(1.8, this.tpsPivotPos.y + orbitRadius * Math.sin(orbitElev)),
          this.tpsPivotPos.z + horizR * Math.cos(orbitYaw)
        );

        this.currentCamPos.lerp(orbitedPos, smooth);
        this.currentLookAt.lerp(this.tpsPivotPos, smooth);
      } else {
        this.currentCamPos.lerp(this.tpsTargetPos, smooth);
        this.currentLookAt.lerp(this.tpsTargetLook, smooth);
      }
    }

    let sx = 0;
    let sy = 0;
    let sz = 0;
    if (this.shakeIntensity > 0.005) {
      sx = (Math.random() - 0.5) * 2 * this.shakeIntensity;
      sy = (Math.random() - 0.5) * 1.5 * this.shakeIntensity;
      sz = (Math.random() - 0.5) * 2 * this.shakeIntensity;
      this.shakeIntensity *= Math.exp(-14 * Math.max(dt, 0.016));
      if (this.shakeIntensity < 0.01) this.shakeIntensity = 0;
    }

    this.camera.position.set(
      this.currentCamPos.x + sx,
      this.currentCamPos.y + sy,
      this.currentCamPos.z + sz
    );
    this.camera.lookAt(this.currentLookAt);
  }
}
