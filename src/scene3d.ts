import * as THREE from 'three';
import {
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
  shroudBeacon?: THREE.Mesh;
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
  private tpsEnemyPos = new THREE.Vector3();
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
  private sniperSightLine!: THREE.Line;
  private mainDottedLine!: THREE.Line;
  private dotMeshes: THREE.Mesh[] = [];
  private reflectDottedLine!: THREE.Line;
  private hitBullseyeGroup = new THREE.Group();

  private vfxList: ActiveVfx[] = [];
  private elapsed = 0;

  constructor(container: HTMLElement) {
    this.container = container;
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x080e1a);
    this.scene.fog = new THREE.FogExp2(0x080e1a, 0.009);

    const w = container.clientWidth || window.innerWidth;
    const h = container.clientHeight || window.innerHeight;
    this.camera = new THREE.PerspectiveCamera(46, w / h, 0.4, 180);

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(w, h);
    container.appendChild(this.renderer.domElement);

    this.shadowTex = createShadowTexture();

    this.setupLights();
    this.buildArena8x8();
    this.buildSmashAimVisuals();

    this.updateResponsiveDistance(w, h);
    this.distance = this.targetDistance;
    this.applyCameraTransform(0);

    window.addEventListener('resize', () => this.onResize());
  }

  private setupLights(): void {
    const hemi = new THREE.HemisphereLight(0xbfe0ff, 0x1e293b, 1.2);
    this.scene.add(hemi);

    const dir = new THREE.DirectionalLight(0xffffff, 1.4);
    dir.position.set(14, 28, 16);
    this.scene.add(dir);

    const rim = new THREE.DirectionalLight(0x38bdf8, 0.55);
    rim.position.set(-16, 14, -14);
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
        opacity: 0.9,
      })
    );

    this.reflectDottedLine = new THREE.Line(
      new THREE.BufferGeometry(),
      new THREE.LineDashedMaterial({
        color: 0x93c5fd,
        dashSize: 0.22,
        gapSize: 0.26,
        transparent: true,
        opacity: 0.55,
      })
    );

    const dotGeo = new THREE.SphereGeometry(0.12, 10, 8);
    const dotMat = new THREE.MeshBasicMaterial({ color: 0x38bdf8 });
    for (let i = 0; i < 32; i++) {
      const dm = new THREE.Mesh(dotGeo, dotMat);
      dm.visible = false;
      this.dotMeshes.push(dm);
      this.aimGroup.add(dm);
    }

    const outerRing = new THREE.Mesh(
      new THREE.RingGeometry(0.52, 0.68, 32),
      new THREE.MeshBasicMaterial({
        color: 0xf97316,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.96,
        depthTest: false,
      })
    );
    const innerRing = new THREE.Mesh(
      new THREE.RingGeometry(0.18, 0.3, 24),
      new THREE.MeshBasicMaterial({
        color: 0xfef08a,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.98,
        depthTest: false,
      })
    );
    const tickMat = new THREE.MeshBasicMaterial({
      color: 0xfb923c,
      side: THREE.DoubleSide,
      depthTest: false,
    });
    for (let k = 0; k < 4; k++) {
      const tick = new THREE.Mesh(new THREE.PlaneGeometry(0.12, 0.34), tickMat);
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
      this.sniperSightLine,
      this.mainDottedLine,
      this.reflectDottedLine,
      this.hitBullseyeGroup
    );
    this.aimGroup.visible = false;
  }

  private buildArena8x8(): void {
    const S = GRID.boardSize;
    const half = GRID.halfBoard;
    const cs = GRID.cellSize;

    const slab = new THREE.Mesh(
      new THREE.BoxGeometry(S + 0.4, 0.6, S + 0.4),
      new THREE.MeshStandardMaterial({
        color: 0x0b1222,
        roughness: 0.82,
        metalness: 0.18,
      })
    );
    slab.position.y = -0.31;
    this.scene.add(slab);

    const baseTileGeo = new THREE.PlaneGeometry(cs, cs);
    const evenMat = new THREE.MeshStandardMaterial({
      color: 0x0f172a,
      roughness: 0.86,
    });
    const oddMat = new THREE.MeshStandardMaterial({
      color: 0x162238,
      roughness: 0.86,
    });
    const overlayGeo = new THREE.PlaneGeometry(cs * 0.94, cs * 0.94);

    for (let c = 0; c < GRID.cols; c++) {
      this.cellOverlays[c] = [];
      for (let r = 0; r < GRID.rows; r++) {
        const pos = cellToWorld(c, r);
        const tile = new THREE.Mesh(
          baseTileGeo,
          (c + r) % 2 === 0 ? evenMat : oddMat
        );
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
      const coord = -half + i * cs;
      gridPts.push(
        new THREE.Vector3(coord, 0.012, -half),
        new THREE.Vector3(coord, 0.012, half),
        new THREE.Vector3(-half, 0.012, coord),
        new THREE.Vector3(half, 0.012, coord)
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
      new THREE.PlaneGeometry(S, 0.1),
      new THREE.MeshBasicMaterial({
        color: 0x94a3b8,
        transparent: true,
        opacity: 0.55,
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
      new THREE.PlaneGeometry(S, 0.22),
      new THREE.MeshBasicMaterial({
        color: TEAM_COLORS[1].num,
        transparent: true,
        opacity: 0.72,
      })
    );
    p1Bar.rotation.x = -Math.PI / 2;
    p1Bar.position.set(0, 0.014, half - 0.12);
    this.scene.add(p1Bar);

    const p2Bar = new THREE.Mesh(
      new THREE.PlaneGeometry(S, 0.22),
      new THREE.MeshBasicMaterial({
        color: TEAM_COLORS[2].num,
        transparent: true,
        opacity: 0.72,
      })
    );
    p2Bar.rotation.x = -Math.PI / 2;
    p2Bar.position.set(0, 0.014, -half + 0.12);
    this.scene.add(p2Bar);

    const wallDefs = [
      {
        w: S,
        pos: new THREE.Vector3(0, GRID.wallHeight * 0.5, half),
        rotY: Math.PI,
        normal: new THREE.Vector3(0, 0, -1),
      },
      {
        w: S,
        pos: new THREE.Vector3(0, GRID.wallHeight * 0.5, -half),
        rotY: 0,
        normal: new THREE.Vector3(0, 0, 1),
      },
      {
        w: S,
        pos: new THREE.Vector3(half, GRID.wallHeight * 0.5, 0),
        rotY: -Math.PI / 2,
        normal: new THREE.Vector3(-1, 0, 0),
      },
      {
        w: S,
        pos: new THREE.Vector3(-half, GRID.wallHeight * 0.5, 0),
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
        new THREE.Vector3(-half, railY, -half),
        new THREE.Vector3(half, railY, -half),
        new THREE.Vector3(half, railY, half),
        new THREE.Vector3(-half, railY, half),
        new THREE.Vector3(-half, railY, -half),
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
      this.targetDistance = Math.min(64, 24.2 / Math.max(aspect, 0.38));
    } else {
      this.targetDistance = 25.5;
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
    aimYaw: number
  ): void {
    this.cameraMode = 'tps';
    const isPortrait = this.camera.aspect < 0.75;
    const tpsFov = isPortrait ? 68 : 54;
    if (this.camera.fov !== tpsFov) {
      this.camera.fov = tpsFov;
      this.camera.clearViewOffset();
      this.camera.updateProjectionMatrix();
    }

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

    if (horizDist > 4.2) {
      // Sniper long-range scope TPS: frame target & its orange sector fan without hovering inside attacker!
      const scopeBack = isPortrait ? 5.8 : 5.4;
      let camX = targetPos.x - fwdX * scopeBack;
      let camZ = targetPos.z - fwdZ * scopeBack;
      let scopeHeight = targetPos.y + (isPortrait ? 4.4 : 4.0);

      if (Math.hypot(camX - attackerPos.x, camZ - attackerPos.z) < 2.3) {
        camX = attackerPos.x - fwdX * 5.2;
        camZ = attackerPos.z - fwdZ * 5.2;
        scopeHeight = Math.max(scopeHeight, attackerPos.y + 3.9);
      }

      this.tpsTargetPos.set(camX, scopeHeight, camZ);
      this.tpsTargetLook.set(
        targetPos.x + fwdX * 4.6,
        targetPos.y + 0.9,
        targetPos.z + fwdZ * 4.6
      );
    } else {
      const backDist = isPortrait ? 6.8 : 6.2;
      const camHeight =
        Math.max(attackerPos.y, targetPos.y) + (isPortrait ? 4.3 : 3.9);
      this.tpsTargetPos.set(
        attackerPos.x - fwdX * backDist,
        camHeight,
        attackerPos.z - fwdZ * backDist
      );
      this.tpsTargetLook.set(
        targetPos.x + fwdX * 5.0,
        targetPos.y + 0.95,
        targetPos.z + fwdZ * 5.0
      );
    }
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
        for (let r = 4; r < 8; r++) {
          const m = this.cellOverlays[c][r];
          m.visible = true;
          const mat = m.material as THREE.MeshBasicMaterial;
          mat.color.setHex(r === 4 ? 0x38bdf8 : 0x22d3ee);
          mat.opacity = r === 4 ? 0.14 : 0.22;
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
      Math.abs(g.x) > GRID.halfBoard + 0.2 ||
      Math.abs(g.z) > GRID.halfBoard + 0.2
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

    const teamCol = TEAM_COLORS[u.owner].num;
    const bodyMat = new THREE.MeshStandardMaterial({
      color: teamCol,
      roughness: 0.3,
      metalness: 0.38,
      emissive: teamCol,
      emissiveIntensity: 0.22,
    });
    const accentMat = new THREE.MeshStandardMaterial({
      color: 0xf8fafc,
      roughness: 0.25,
      metalness: 0.55,
    });

    let sniperBoxGroup: THREE.Group | undefined;

    if (u.type === 'tank') {
      const hexCore = new THREE.Mesh(
        new THREE.CylinderGeometry(u.radius * 0.92, u.radius * 1.02, u.height, 6),
        bodyMat
      );
      hexCore.position.y = u.height * 0.5;
      bodyGroup.add(hexCore);

      const shieldMat = new THREE.MeshStandardMaterial({
        color: 0xfef08a,
        emissive: 0xf59e0b,
        emissiveIntensity: 0.32,
        roughness: 0.28,
        metalness: 0.6,
      });
      for (const sz of [1, -1]) {
        const shield = new THREE.Mesh(
          new THREE.BoxGeometry(u.radius * 1.35, u.height * 0.72, 0.18),
          shieldMat
        );
        shield.position.set(0, u.height * 0.52, sz * (u.radius * 0.88));
        bodyGroup.add(shield);
      }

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
      const sphere = new THREE.Mesh(
        new THREE.SphereGeometry(u.radius, 24, 20),
        bodyMat
      );
      sphere.position.y = u.radius;
      bodyGroup.add(sphere);

      const belt = new THREE.Mesh(
        new THREE.TorusGeometry(u.radius * 0.96, 0.1, 10, 28),
        accentMat
      );
      belt.rotation.x = Math.PI / 2;
      belt.position.y = u.radius;
      bodyGroup.add(belt);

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
      const cyl = new THREE.Mesh(
        new THREE.CylinderGeometry(u.radius * 0.85, u.radius, u.height, 20),
        bodyMat
      );
      cyl.position.y = u.height * 0.5;
      bodyGroup.add(cyl);

      const barrel = new THREE.Mesh(
        new THREE.BoxGeometry(0.22, 0.22, u.radius + 0.65),
        accentMat
      );
      barrel.position.set(0, u.height * 0.66, u.radius * 0.65);
      bodyGroup.add(barrel);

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
      const core = new THREE.Mesh(
        new THREE.OctahedronGeometry(u.radius * 1.05, 1),
        bodyMat
      );
      core.position.y = u.radius + 0.06;
      bodyGroup.add(core);

      const halo = new THREE.Mesh(
        new THREE.TorusGeometry(u.radius * 1.15, 0.055, 8, 24),
        accentMat
      );
      halo.rotation.x = Math.PI / 2;
      halo.position.y = u.radius + 0.06;
      bodyGroup.add(halo);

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
    };
  }

  private computeClippedSniperLength(x: number, z: number, yaw: number): number {
    const fwdX = Math.sin(yaw);
    const fwdZ = Math.cos(yaw);
    let maxT = FOLLOW_ZONES.sniper.length;
    const bound = GRID.halfBoard;

    if (Math.abs(fwdX) > 1e-4) {
      const tx = fwdX > 0 ? (bound - x) / fwdX : (-bound - x) / fwdX;
      if (tx > 0) maxT = Math.min(maxT, tx);
    }
    if (Math.abs(fwdZ) > 1e-4) {
      const tz = fwdZ > 0 ? (bound - z) / fwdZ : (-bound - z) / fwdZ;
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
    const root = new THREE.Group();
    const spec = FACILITY_SPECS[type];
    const W = spec.spanCols * GRID.cellSize;
    const D = spec.spanRows * GRID.cellSize;

    // Unrevealed Enemy Facility: Uniform Mysterious Hologram Shroud Cuboid (presence known, type hidden!)
    if (shrouded) {
      const shroudH = 2.5;
      const shroudGeo = new THREE.BoxGeometry(W, shroudH, D);
      const shroudMat = new THREE.MeshStandardMaterial({
        color: 0x1e293b,
        emissive: 0x0f172a,
        emissiveIntensity: 0.4,
        roughness: 0.72,
        metalness: 0.25,
      });
      const shroudBox = new THREE.Mesh(shroudGeo, shroudMat);
      shroudBox.position.y = shroudH * 0.5;
      root.add(shroudBox);

      const edges = new THREE.LineSegments(
        new THREE.EdgesGeometry(shroudGeo),
        new THREE.LineBasicMaterial({
          color: 0x64748b,
          transparent: true,
          opacity: 0.85,
        })
      );
      edges.position.y = shroudH * 0.5;
      root.add(edges);

      const shroudBeacon = new THREE.Mesh(
        new THREE.OctahedronGeometry(spec.spanCols === 2 ? 0.55 : 0.36, 0),
        new THREE.MeshBasicMaterial({
          color: 0x94a3b8,
          wireframe: true,
        })
      );
      shroudBeacon.position.y = shroudH + 0.55;
      root.add(shroudBeacon);

      return {
        type,
        owner,
        shrouded: true,
        spanCols: spec.spanCols,
        spanRows: spec.spanRows,
        root,
        shroudBeacon,
      };
    }

    const H = spec.height;

    if (type === 'hq') {
      const teamNum =
        owner === 1
          ? TEAM_COLORS[1].num
          : owner === 2
          ? TEAM_COLORS[2].num
          : 0xfde047;

      const baseH = H * 0.72;
      const baseGeo = new THREE.BoxGeometry(W, baseH, D);
      const baseMat = new THREE.MeshStandardMaterial({
        color: 0x1e293b,
        roughness: 0.55,
        metalness: 0.35,
        transparent: isGhost,
        opacity: isGhost ? 0.6 : 1,
      });
      const baseBox = new THREE.Mesh(baseGeo, baseMat);
      baseBox.position.y = baseH * 0.5;
      root.add(baseBox);

      const band = new THREE.Mesh(
        new THREE.BoxGeometry(W * 1.005, 0.28, D * 1.005),
        new THREE.MeshStandardMaterial({
          color: teamNum,
          emissive: teamNum,
          emissiveIntensity: 0.65,
          roughness: 0.25,
        })
      );
      band.position.y = baseH - 0.22;
      root.add(band);

      const hqCoreOrb = new THREE.Mesh(
        new THREE.OctahedronGeometry(0.92, 2),
        new THREE.MeshStandardMaterial({
          color: 0xfef08a,
          emissive: teamNum,
          emissiveIntensity: 0.95,
          roughness: 0.15,
        })
      );
      hqCoreOrb.position.y = baseH + 0.65;
      root.add(hqCoreOrb);

      const hqRing = new THREE.Mesh(
        new THREE.TorusGeometry(1.45, 0.1, 10, 32),
        new THREE.MeshBasicMaterial({ color: teamNum })
      );
      hqRing.rotation.x = Math.PI / 2;
      hqRing.position.y = baseH + 0.65;
      root.add(hqRing);

      const edges = new THREE.LineSegments(
        new THREE.EdgesGeometry(baseGeo),
        new THREE.LineBasicMaterial({ color: teamNum, transparent: true, opacity: 0.8 })
      );
      edges.position.y = baseH * 0.5;
      root.add(edges);

      return {
        type,
        owner,
        shrouded: false,
        spanCols: spec.spanCols,
        spanRows: spec.spanRows,
        root,
        hqCoreOrb,
        hqRing,
      };
    }

    if (type === 'bumper') {
      const frontThick = 0.16;
      const bodyD = D - frontThick;

      const backMat = new THREE.MeshStandardMaterial({
        color: 0x27272a,
        roughness: 0.85,
        metalness: 0.18,
        transparent: isGhost,
        opacity: isGhost ? 0.55 : 1,
      });
      const bodyMesh = new THREE.Mesh(new THREE.BoxGeometry(W, H, bodyD), backMat);
      bodyMesh.position.set(0, H * 0.5, -frontThick * 0.5);
      root.add(bodyMesh);

      const frontMat = new THREE.MeshStandardMaterial({
        color: 0x00ffa3,
        emissive: 0x00ffa3,
        emissiveIntensity: 0.65,
        roughness: 0.22,
        transparent: isGhost,
        opacity: isGhost ? 0.72 : 1,
      });
      const frontMesh = new THREE.Mesh(
        new THREE.BoxGeometry(W, H, frontThick),
        frontMat
      );
      frontMesh.position.set(0, H * 0.5, bodyD * 0.5);
      root.add(frontMesh);

      const wire = new THREE.LineSegments(
        new THREE.EdgesGeometry(new THREE.BoxGeometry(W, H, D)),
        new THREE.LineBasicMaterial({ color: 0x52525b, transparent: true, opacity: 0.7 })
      );
      wire.position.y = H * 0.5;
      root.add(wire);

      const roofArrowGeo = new THREE.ConeGeometry(0.42, 0.7, 3);
      roofArrowGeo.rotateX(Math.PI / 2);
      const roofArrow = new THREE.Mesh(
        roofArrowGeo,
        new THREE.MeshBasicMaterial({ color: 0x00ffa3 })
      );
      roofArrow.position.set(0, H + 0.06, 0.25);
      root.add(roofArrow);

      return {
        type,
        owner,
        shrouded: false,
        spanCols: spec.spanCols,
        spanRows: spec.spanRows,
        root,
        bumperFrontMat: frontMat,
      };
    }

    if (type === 'block' || type === 'tower') {
      const isTower = type === 'tower';
      const blockMat = new THREE.MeshStandardMaterial({
        color: isTower ? 0x1e3a5f : 0x334155,
        roughness: 0.64,
        metalness: 0.28,
        emissive: isTower ? 0x0c4a6e : 0x0f172a,
        emissiveIntensity: 0.32,
        transparent: isGhost,
        opacity: isGhost ? 0.58 : 1,
      });
      const boxGeo = new THREE.BoxGeometry(W, H, D);
      const box = new THREE.Mesh(boxGeo, blockMat);
      box.position.y = H * 0.5;
      root.add(box);

      // Walkable Rooftop Platform Pad (clearly signals climbable rooftop!)
      const roofPad = new THREE.Mesh(
        new THREE.BoxGeometry(W * 0.88, 0.1, D * 0.88),
        new THREE.MeshStandardMaterial({
          color: isTower ? 0x0ea5e9 : 0x475569,
          emissive: 0x38bdf8,
          emissiveIntensity: isTower ? 0.28 : 0.14,
          roughness: 0.45,
        })
      );
      roofPad.position.y = H + 0.03;
      root.add(roofPad);

      const edges = new THREE.LineSegments(
        new THREE.EdgesGeometry(boxGeo),
        new THREE.LineBasicMaterial({
          color: isTower ? 0x38bdf8 : 0x94a3b8,
          transparent: true,
          opacity: 0.72,
        })
      );
      edges.position.y = H * 0.5;
      root.add(edges);

      return {
        type,
        owner,
        shrouded: false,
        spanCols: spec.spanCols,
        spanRows: spec.spanRows,
        root,
      };
    }

    if (type === 'accel') {
      const boxGeo = new THREE.BoxGeometry(W, H, D);
      const plate = new THREE.Mesh(
        boxGeo,
        new THREE.MeshStandardMaterial({
          color: 0x1e293b,
          roughness: 0.55,
          transparent: isGhost,
          opacity: isGhost ? 0.55 : 1,
        })
      );
      plate.position.y = H * 0.5;
      root.add(plate);

      const edges = new THREE.LineSegments(
        new THREE.EdgesGeometry(boxGeo),
        new THREE.LineBasicMaterial({ color: 0xfacc15 })
      );
      edges.position.y = H * 0.5;
      root.add(edges);

      const chevrons: THREE.Mesh[] = [];
      const chevShape = new THREE.Shape();
      chevShape.moveTo(-0.76, -0.25);
      chevShape.lineTo(0, 0.3);
      chevShape.lineTo(0.76, -0.25);
      chevShape.lineTo(0.52, -0.38);
      chevShape.lineTo(0, 0.02);
      chevShape.lineTo(-0.52, -0.38);
      chevShape.closePath();
      const chevGeo = new THREE.ShapeGeometry(chevShape);
      chevGeo.rotateX(-Math.PI / 2);
      chevGeo.rotateY(Math.PI);

      for (let i = 0; i < 3; i++) {
        const cMat = new THREE.MeshBasicMaterial({
          color: 0xfacc15,
          transparent: true,
          opacity: isGhost ? 0.65 : 0.92,
          side: THREE.DoubleSide,
        });
        const cMesh = new THREE.Mesh(chevGeo, cMat);
        cMesh.position.set(0, H + 0.015, -0.64 + i * 0.64);
        root.add(cMesh);
        chevrons.push(cMesh);
      }

      return {
        type,
        owner,
        shrouded: false,
        spanCols: spec.spanCols,
        spanRows: spec.spanRows,
        root,
        chevrons,
      };
    }

    if (type === 'jumppad') {
      const baseH = H * 0.62;
      const baseMesh = new THREE.Mesh(
        new THREE.BoxGeometry(W, baseH, D),
        new THREE.MeshStandardMaterial({
          color: 0x1e293b,
          roughness: 0.6,
          transparent: isGhost,
          opacity: isGhost ? 0.55 : 1,
        })
      );
      baseMesh.position.y = baseH * 0.5;
      root.add(baseMesh);

      const topPlate = new THREE.Group();
      const topSlab = new THREE.Mesh(
        new THREE.BoxGeometry(W * 0.92, H * 0.38, D * 0.92),
        new THREE.MeshStandardMaterial({
          color: 0x0ea5e9,
          emissive: 0x38bdf8,
          emissiveIntensity: 0.55,
          roughness: 0.25,
          transparent: isGhost,
          opacity: isGhost ? 0.68 : 1,
        })
      );
      topSlab.position.y = baseH + H * 0.19;
      topPlate.add(topSlab);

      const upCone = new THREE.Mesh(
        new THREE.ConeGeometry(0.36, 0.56, 16),
        new THREE.MeshBasicMaterial({
          color: 0x7dd3fc,
          transparent: true,
          opacity: isGhost ? 0.55 : 0.85,
        })
      );
      upCone.position.y = H + 0.42;
      topPlate.add(upCone);

      root.add(topPlate);
      return {
        type,
        owner,
        shrouded: false,
        spanCols: spec.spanCols,
        spanRows: spec.spanRows,
        root,
        topPlate,
      };
    }

    const spikeCoreMat = new THREE.MeshStandardMaterial({
      color: 0xdc2626,
      emissive: 0xef4444,
      emissiveIntensity: 0.4,
      roughness: 0.38,
      transparent: isGhost,
      opacity: isGhost ? 0.6 : 1,
    });
    const cubeGeo = new THREE.BoxGeometry(W, H, D);
    const cube = new THREE.Mesh(cubeGeo, spikeCoreMat);
    cube.position.y = H * 0.5;
    root.add(cube);

    const roofConeMat = new THREE.MeshStandardMaterial({
      color: 0xfca5a5,
      emissive: 0xf87171,
      emissiveIntensity: 0.35,
      roughness: 0.25,
      transparent: isGhost,
      opacity: isGhost ? 0.6 : 1,
    });
    const coneGeo = new THREE.ConeGeometry(0.24, 0.44, 4);
    for (const [ox, oz] of [
      [-0.52, -0.52],
      [0.52, -0.52],
      [-0.52, 0.52],
      [0.52, 0.52],
    ]) {
      const c = new THREE.Mesh(coneGeo, roofConeMat);
      c.position.set(ox, H + 0.2, oz);
      root.add(c);
    }

    const crackWire = new THREE.LineSegments(
      new THREE.EdgesGeometry(cubeGeo),
      new THREE.LineBasicMaterial({
        color: 0xfef08a,
        transparent: true,
        opacity: 0.95,
      })
    );
    crackWire.position.y = H * 0.5;
    crackWire.visible = false;
    root.add(crackWire);

    const darkEdges = new THREE.LineSegments(
      new THREE.EdgesGeometry(cubeGeo),
      new THREE.LineBasicMaterial({ color: 0x7f1d1d })
    );
    darkEdges.position.y = H * 0.5;
    root.add(darkEdges);

    return {
      type,
      owner,
      shrouded: false,
      spanCols: spec.spanCols,
      spanRows: spec.spanRows,
      root,
      spikeCoreMat,
      crackWire,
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
      traj: TrajectoryResult | null;
      directHqMode?: boolean;
    } | null
  ): void {
    if (!opts) {
      this.aimGroup.visible = false;
      return;
    }

    this.aimGroup.visible = true;
    const { attackerPos, enemyPos, baseYaw, fanHalfAngle, traj, directHqMode } = opts;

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
      this.mainDottedLine.visible = false;
      this.reflectDottedLine.visible = false;
      for (const dm of this.dotMeshes) dm.visible = false;
      this.hitBullseyeGroup.visible = true;
      this.hitBullseyeGroup.position.set(enemyPos.x, 2.1, enemyPos.z);
      return;
    }

    this.fanFillMesh.visible = true;
    this.fanBorderLine.visible = true;

    const fanRadius = GRID.cellSize * 4.2;
    const segs = 32;
    const fanPositions: number[] = [];
    const borderPts: THREE.Vector3[] = [];
    const yFan = enemyPos.y + 0.08;

    borderPts.push(new THREE.Vector3(enemyPos.x, yFan + 0.01, enemyPos.z));

    for (let i = 0; i <= segs; i++) {
      const a0 = baseYaw - fanHalfAngle + (i / segs) * (fanHalfAngle * 2);
      const px = enemyPos.x + Math.sin(a0) * fanRadius;
      const pz = enemyPos.z + Math.cos(a0) * fanRadius;
      borderPts.push(new THREE.Vector3(px, yFan + 0.01, pz));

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

    if (traj && traj.points.length >= 2) {
      const combinedDots: Vec3[] = [...traj.points, ...traj.reflectPoints.slice(1)];
      this.mainDottedLine.visible = true;
      this.mainDottedLine.geometry.dispose();
      this.mainDottedLine.geometry = new THREE.BufferGeometry().setFromPoints(
        traj.points.map((p) => new THREE.Vector3(p.x, p.y, p.z))
      );
      this.mainDottedLine.computeLineDistances();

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
        (dm.material as THREE.MeshBasicMaterial).color.setHex(
          traj.hitsEnemyHq ? 0xfde047 : 0x38bdf8
        );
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
    phase: GamePhase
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
          u.id === targetedUnitId ||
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
      } else if (f.type === 'jumppad' && fvis.topPlate) {
        const kick =
          f.animTimer > 0 ? Math.sin((f.animTimer / 0.4) * Math.PI) * 0.38 : 0;
        const bob = Math.sin(this.elapsed * 3.5) * 0.03;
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
      const s = 1 + Math.sin(this.elapsed * 7) * 0.08;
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
    for (const f of facilities) {
      const fvis = this.facilityVisuals.get(f.id);
      if (!fvis) continue;
      if (!f.blocksMovement && !fvis.shrouded) continue;

      let occluding = false;
      const effHeight = fvis.shrouded ? 2.5 : f.height;
      if (this.cameraMode === 'tps' && effHeight > 1.2) {
        const sx = this.tpsEnemyPos.x - cam.x;
        const sz = this.tpsEnemyPos.z - cam.z;
        const segLen2 = sx * sx + sz * sz;
        if (segLen2 > 0.01) {
          let t = ((f.x - cam.x) * sx + (f.z - cam.z) * sz) / segLen2;
          t = Math.max(0, Math.min(1, t));
          const px = cam.x + sx * t;
          const pz = cam.z + sz * t;
          const reach = Math.max(f.width, f.depth) * 0.5 + 0.55;
          const nearSeg = Math.hypot(f.x - px, f.z - pz) < reach;
          const isTargetItself =
            Math.hypot(f.x - this.tpsEnemyPos.x, f.z - this.tpsEnemyPos.z) < 0.5;
          occluding = nearSeg && t < 0.94 && !isTargetItself;
        }
      }

      const targetOpacity = occluding ? 0.22 : 1;
      fvis.root.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (!mesh.isMesh) return;
        const mat = mesh.material as THREE.MeshStandardMaterial;
        if (!mat || mat.type !== 'MeshStandardMaterial') return;
        mat.transparent = occluding;
        mat.opacity = targetOpacity;
        mat.depthWrite = !occluding;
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

      const lookZ = this.cameraMode === 'map_edit' ? 4.2 : 0;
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
      this.currentCamPos.lerp(this.tpsTargetPos, smooth);
      this.currentLookAt.lerp(this.tpsTargetLook, smooth);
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
