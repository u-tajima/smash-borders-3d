import * as THREE from 'three';
import {
  ARENA,
  FACILITY_SPECS,
  FOLLOW_ZONES,
  TEAM_COLORS,
} from './constants';
import {
  FacilityState,
  FacilityType,
  GamePhase,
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
  dirArrow: THREE.Mesh;
  sniperBoxGroup?: THREE.Group;
}

interface FacilityVisual {
  type: FacilityType;
  root: THREE.Group;
  topPlate?: THREE.Group;
  chevrons?: THREE.Mesh[];
  spikeCoreMat?: THREE.MeshStandardMaterial;
  spikeConeMat?: THREE.MeshStandardMaterial;
  crackWire?: THREE.LineSegments;
  bumperFrontMat?: THREE.MeshStandardMaterial;
}

interface ActiveVfx {
  mesh: THREE.Object3D;
  age: number;
  duration: number;
  onUpdate: (t: number) => void;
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

  // Camera spherical coordinates
  private theta = 0.22;
  private phi = 0.84;
  private distance = 31;
  private targetTheta = 0.22;
  private targetPhi = 0.84;
  private targetDistance = 31;
  private lookTarget = new THREE.Vector3(0, 0.8, 0);
  public cameraLocked = false;

  // Shake state
  private shakeIntensity = 0;

  // Arena visuals
  private wallPanels: { mesh: THREE.Mesh; normal: THREE.Vector3 }[] = [];
  private p1ZoneHighlight!: THREE.Mesh;
  private p2ZoneHighlight!: THREE.Mesh;
  private floorPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  private raycaster = new THREE.Raycaster();

  // Dynamic visuals
  private unitVisuals = new Map<string, UnitVisual>();
  private facilityVisuals = new Map<string, FacilityVisual>();
  private ghostGroup: THREE.Group | null = null;
  private ghostValid = true;
  private ghostType: FacilityType | null = null;

  // Trajectory visuals
  private trajGroup = new THREE.Group();
  private mainTrajLine: THREE.Line;
  private reflectTrajLine: THREE.Line;
  private enemyArcLine: THREE.Line;
  private hitMarkerRing: THREE.Mesh;
  private slingshotBandLine: THREE.Line;

  // VFX
  private vfxList: ActiveVfx[] = [];
  private elapsed = 0;

  constructor(container: HTMLElement) {
    this.container = container;
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x070b14);
    this.scene.fog = new THREE.FogExp2(0x070b14, 0.011);

    const w = container.clientWidth || window.innerWidth;
    const h = container.clientHeight || window.innerHeight;
    this.camera = new THREE.PerspectiveCamera(44, w / h, 0.5, 160);

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(w, h);
    container.appendChild(this.renderer.domElement);

    this.shadowTex = createShadowTexture();

    this.setupLights();
    this.buildArena();

    // Setup trajectory group
    this.scene.add(this.trajGroup);
    this.mainTrajLine = new THREE.Line(
      new THREE.BufferGeometry(),
      new THREE.LineBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.95 })
    );
    this.reflectTrajLine = new THREE.Line(
      new THREE.BufferGeometry(),
      new THREE.LineDashedMaterial({
        color: 0x7dd3fc,
        dashSize: 0.45,
        gapSize: 0.3,
        transparent: true,
        opacity: 0.7,
      })
    );
    this.enemyArcLine = new THREE.Line(
      new THREE.BufferGeometry(),
      new THREE.LineDashedMaterial({
        color: 0xfde047,
        dashSize: 0.5,
        gapSize: 0.3,
        transparent: true,
        opacity: 0.85,
      })
    );
    this.hitMarkerRing = new THREE.Mesh(
      new THREE.RingGeometry(0.32, 0.58, 24),
      new THREE.MeshBasicMaterial({
        color: 0xfef08a,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.9,
      })
    );
    this.hitMarkerRing.rotation.x = -Math.PI / 2;
    this.hitMarkerRing.visible = false;

    this.slingshotBandLine = new THREE.Line(
      new THREE.BufferGeometry(),
      new THREE.LineBasicMaterial({ color: 0xf43f5e, transparent: true, opacity: 0.85 })
    );

    this.trajGroup.add(
      this.mainTrajLine,
      this.reflectTrajLine,
      this.enemyArcLine,
      this.hitMarkerRing,
      this.slingshotBandLine
    );
    this.trajGroup.visible = false;

    this.updateResponsiveDistance();
    this.distance = this.targetDistance;
    this.applyCameraTransform(0);

    window.addEventListener('resize', () => this.onResize());
  }

  private setupLights(): void {
    const hemi = new THREE.HemisphereLight(0x93c5fd, 0x1e293b, 1.15);
    this.scene.add(hemi);

    const dir = new THREE.DirectionalLight(0xffffff, 1.35);
    dir.position.set(12, 26, 14);
    this.scene.add(dir);

    const rim = new THREE.DirectionalLight(0x38bdf8, 0.5);
    rim.position.set(-14, 12, -16);
    this.scene.add(rim);
  }

  private buildArena(): void {
    const W = ARENA.halfWidth * 2;
    const D = ARENA.halfDepth * 2;

    // Floor base slab
    const slabGeo = new THREE.BoxGeometry(W + 0.6, 0.6, D + 0.6);
    const slabMat = new THREE.MeshStandardMaterial({
      color: 0x0f172a,
      roughness: 0.78,
      metalness: 0.22,
    });
    const slab = new THREE.Mesh(slabGeo, slabMat);
    slab.position.y = -0.31;
    this.scene.add(slab);

    // Tactical grid lines on Y = 0.005
    const gridPoints: THREE.Vector3[] = [];
    for (let x = -ARENA.halfWidth + 1.5; x < ARENA.halfWidth; x += 2.0) {
      gridPoints.push(
        new THREE.Vector3(x, 0.006, -ARENA.halfDepth),
        new THREE.Vector3(x, 0.006, ARENA.halfDepth)
      );
    }
    for (let z = -ARENA.halfDepth + 1.5; z < ARENA.halfDepth; z += 2.0) {
      gridPoints.push(
        new THREE.Vector3(-ARENA.halfWidth, 0.006, z),
        new THREE.Vector3(ARENA.halfWidth, 0.006, z)
      );
    }
    const gridGeo = new THREE.BufferGeometry().setFromPoints(gridPoints);
    const gridLine = new THREE.LineSegments(
      gridGeo,
      new THREE.LineBasicMaterial({
        color: 0x1e293b,
        transparent: true,
        opacity: 0.9,
      })
    );
    this.scene.add(gridLine);

    // Center line Z = 0
    const centerLineGeo = new THREE.PlaneGeometry(W - 0.2, 0.08);
    const centerLine = new THREE.Mesh(
      centerLineGeo,
      new THREE.MeshBasicMaterial({
        color: 0x475569,
        transparent: true,
        opacity: 0.7,
      })
    );
    centerLine.rotation.x = -Math.PI / 2;
    centerLine.position.y = 0.008;
    this.scene.add(centerLine);

    // P1 (+Z) and P2 (-Z) edge accent strips & placement highlights
    const zoneDepth = ARENA.p1ZoneZMax - ARENA.p1ZoneZMin;
    const zoneGeo = new THREE.PlaneGeometry(W - 1.2, zoneDepth);

    this.p1ZoneHighlight = new THREE.Mesh(
      zoneGeo,
      new THREE.MeshBasicMaterial({
        color: TEAM_COLORS[1].num,
        transparent: true,
        opacity: 0.14,
        side: THREE.DoubleSide,
      })
    );
    this.p1ZoneHighlight.rotation.x = -Math.PI / 2;
    this.p1ZoneHighlight.position.set(
      0,
      0.012,
      (ARENA.p1ZoneZMin + ARENA.p1ZoneZMax) * 0.5
    );
    this.p1ZoneHighlight.visible = false;
    this.scene.add(this.p1ZoneHighlight);

    this.p2ZoneHighlight = new THREE.Mesh(
      zoneGeo,
      new THREE.MeshBasicMaterial({
        color: TEAM_COLORS[2].num,
        transparent: true,
        opacity: 0.14,
        side: THREE.DoubleSide,
      })
    );
    this.p2ZoneHighlight.rotation.x = -Math.PI / 2;
    this.p2ZoneHighlight.position.set(
      0,
      0.012,
      (ARENA.p2ZoneZMin + ARENA.p2ZoneZMax) * 0.5
    );
    this.p2ZoneHighlight.visible = false;
    this.scene.add(this.p2ZoneHighlight);

    // Endzone team color bars
    const p1Bar = new THREE.Mesh(
      new THREE.PlaneGeometry(W, 0.28),
      new THREE.MeshBasicMaterial({ color: TEAM_COLORS[1].num, transparent: true, opacity: 0.65 })
    );
    p1Bar.rotation.x = -Math.PI / 2;
    p1Bar.position.set(0, 0.01, ARENA.halfDepth - 0.2);
    this.scene.add(p1Bar);

    const p2Bar = new THREE.Mesh(
      new THREE.PlaneGeometry(W, 0.28),
      new THREE.MeshBasicMaterial({ color: TEAM_COLORS[2].num, transparent: true, opacity: 0.65 })
    );
    p2Bar.rotation.x = -Math.PI / 2;
    p2Bar.position.set(0, 0.01, -ARENA.halfDepth + 0.2);
    this.scene.add(p2Bar);

    // Outer perimeter tall force-field walls (Height = ARENA.wallHeight)
    const wallDefs = [
      {
        w: W,
        pos: new THREE.Vector3(0, ARENA.wallHeight * 0.5, ARENA.halfDepth),
        rotY: Math.PI,
        normal: new THREE.Vector3(0, 0, -1),
      },
      {
        w: W,
        pos: new THREE.Vector3(0, ARENA.wallHeight * 0.5, -ARENA.halfDepth),
        rotY: 0,
        normal: new THREE.Vector3(0, 0, 1),
      },
      {
        w: D,
        pos: new THREE.Vector3(ARENA.halfWidth, ARENA.wallHeight * 0.5, 0),
        rotY: -Math.PI / 2,
        normal: new THREE.Vector3(-1, 0, 0),
      },
      {
        w: D,
        pos: new THREE.Vector3(-ARENA.halfWidth, ARENA.wallHeight * 0.5, 0),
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
        new THREE.PlaneGeometry(wd.w, ARENA.wallHeight),
        mat
      );
      mesh.position.copy(wd.pos);
      mesh.rotation.y = wd.rotY;
      this.scene.add(mesh);
      this.wallPanels.push({ mesh, normal: wd.normal });

      // Low solid curb rim
      const curb = new THREE.Mesh(
        new THREE.BoxGeometry(wd.w + 0.3, 0.32, 0.26),
        new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.5 })
      );
      curb.position.set(wd.pos.x, 0.16, wd.pos.z);
      curb.rotation.y = wd.rotY;
      this.scene.add(curb);
    }

    // Corner posts + horizontal height reference rails at y = 3.0 and y = ARENA.wallHeight
    for (const railY of [3.0, ARENA.wallHeight]) {
      const railPts = [
        new THREE.Vector3(-ARENA.halfWidth, railY, -ARENA.halfDepth),
        new THREE.Vector3(ARENA.halfWidth, railY, -ARENA.halfDepth),
        new THREE.Vector3(ARENA.halfWidth, railY, ARENA.halfDepth),
        new THREE.Vector3(-ARENA.halfWidth, railY, ARENA.halfDepth),
        new THREE.Vector3(-ARENA.halfWidth, railY, -ARENA.halfDepth),
      ];
      const rail = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints(railPts),
        new THREE.LineBasicMaterial({
          color: railY === ARENA.wallHeight ? 0x38bdf8 : 0x1e3a8a,
          transparent: true,
          opacity: railY === ARENA.wallHeight ? 0.42 : 0.25,
        })
      );
      this.scene.add(rail);
    }
  }

  public onResize(): void {
    const w = this.container.clientWidth || window.innerWidth;
    const h = this.container.clientHeight || window.innerHeight;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
    this.updateResponsiveDistance();
  }

  private updateResponsiveDistance(): void {
    const aspect = this.camera.aspect;
    // Scale pull-back smoothly for narrow portrait screens (e.g. 390x844 aspect ~0.462 -> ~51)
    if (aspect < 0.85) {
      this.targetDistance = Math.min(62, 24.0 / Math.max(aspect, 0.38));
    } else {
      this.targetDistance = 28.5;
    }
  }

  public resetCameraForPlayer(player: PlayerId, instant = false): void {
    this.targetTheta = player === 1 ? 0.20 : Math.PI + 0.20;
    this.targetPhi = 0.84;
    this.updateResponsiveDistance();
    if (instant) {
      this.theta = this.targetTheta;
      this.phi = this.targetPhi;
      this.distance = this.targetDistance;
    }
  }

  public orbitBy(deltaX: number, deltaY: number): void {
    if (this.cameraLocked) return;
    this.targetTheta -= deltaX * 0.0075;
    this.targetPhi = Math.max(0.42, Math.min(1.26, this.targetPhi - deltaY * 0.006));
  }

  public zoomBy(delta: number): void {
    if (this.cameraLocked) return;
    this.targetDistance = Math.max(18, Math.min(68, this.targetDistance + delta));
  }

  public triggerShake(intensity: number): void {
    this.shakeIntensity = Math.max(this.shakeIntensity, intensity);
  }

  public setPlacementZoneVisible(player: PlayerId | null): void {
    this.p1ZoneHighlight.visible = player === 1;
    this.p2ZoneHighlight.visible = player === 2;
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

  public projectToScreen(worldPos: Vec3): { x: number; y: number; visible: boolean } {
    const v = new THREE.Vector3(worldPos.x, worldPos.y, worldPos.z);
    v.project(this.camera);
    const rect = this.renderer.domElement.getBoundingClientRect();
    return {
      x: (v.x * 0.5 + 0.5) * rect.width + rect.left,
      y: (-v.y * 0.5 + 0.5) * rect.height + rect.top,
      visible: v.z < 1,
    };
  }

  public pickUnitAtScreen(
    clientX: number,
    clientY: number,
    units: UnitState[],
    ownerFilter?: PlayerId
  ): UnitState | null {
    const g = this.screenToGround(clientX, clientY);
    if (!g) return null;

    let best: UnitState | null = null;
    let bestDist = Infinity;
    for (const u of units) {
      if (!u.alive) continue;
      if (ownerFilter && u.owner !== ownerFilter) continue;
      const d = Math.hypot(u.x - g.x, u.z - g.z);
      const pickRadius = Math.max(u.radius + 0.85, 1.55);
      if (d <= pickRadius && d < bestDist) {
        best = u;
        bestDist = d;
      }
    }
    return best;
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
      metalness: 0.35,
      emissive: teamCol,
      emissiveIntensity: 0.22,
    });
    const accentMat = new THREE.MeshStandardMaterial({
      color: 0xf8fafc,
      roughness: 0.25,
      metalness: 0.5,
    });

    let sniperBoxGroup: THREE.Group | undefined;

    if (u.type === 'power') {
      // Large heavy sphere + equatorial armor band
      const sphere = new THREE.Mesh(
        new THREE.SphereGeometry(u.radius, 24, 20),
        bodyMat
      );
      sphere.position.y = u.radius;
      bodyGroup.add(sphere);

      const belt = new THREE.Mesh(
        new THREE.TorusGeometry(u.radius * 0.96, 0.11, 10, 28),
        accentMat
      );
      belt.rotation.x = Math.PI / 2;
      belt.position.y = u.radius;
      bodyGroup.add(belt);

      // Red circular follow-up area at feet
      const zoneFillMat = new THREE.MeshBasicMaterial({
        color: 0xef4444,
        transparent: true,
        opacity: 0.2,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const zoneDisk = new THREE.Mesh(
        new THREE.CircleGeometry(FOLLOW_ZONES.power.radius, 36),
        zoneFillMat
      );
      zoneDisk.rotation.x = -Math.PI / 2;
      zoneDisk.position.y = 0.04;

      const zoneRimMat = new THREE.MeshBasicMaterial({
        color: 0xf87171,
        transparent: true,
        opacity: 0.55,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const zoneRim = new THREE.Mesh(
        new THREE.CylinderGeometry(
          FOLLOW_ZONES.power.radius,
          FOLLOW_ZONES.power.radius,
          0.65,
          36,
          1,
          true
        ),
        zoneRimMat
      );
      zoneRim.position.y = 0.33;

      followGroup.add(zoneDisk, zoneRim);
      followMaterials.push(zoneFillMat, zoneRimMat);
    } else if (u.type === 'sniper') {
      // Medium cylinder capsule + forward scope barrel
      const cyl = new THREE.Mesh(
        new THREE.CylinderGeometry(u.radius * 0.85, u.radius, u.height, 20),
        bodyMat
      );
      cyl.position.y = u.height * 0.5;
      bodyGroup.add(cyl);

      const barrel = new THREE.Mesh(
        new THREE.BoxGeometry(0.24, 0.24, u.radius + 0.65),
        accentMat
      );
      barrel.position.set(0, u.height * 0.66, u.radius * 0.65);
      bodyGroup.add(barrel);

      // Long semi-transparent forward laser sight box (ground to mid-air)
      sniperBoxGroup = new THREE.Group();
      const laserBoxMat = new THREE.MeshBasicMaterial({
        color: 0x34d399,
        transparent: true,
        opacity: 0.14,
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
        opacity: 0.65,
        depthWrite: false,
      });
      const coreGeo = new THREE.BoxGeometry(0.1, 0.1, 1);
      coreGeo.translate(0, 0.95, 0.5);
      const coreBeam = new THREE.Mesh(coreGeo, coreBeamMat);

      sniperBoxGroup.add(laserBox, coreBeam);
      followGroup.add(sniperBoxGroup);
      followMaterials.push(laserBoxMat, coreBeamMat);
    } else {
      // Tricker: Small agile octahedron/sphere core + floating BLUE ring in mid-air
      const core = new THREE.Mesh(
        new THREE.OctahedronGeometry(u.radius * 1.05, 1),
        bodyMat
      );
      core.position.y = u.radius + 0.06;
      bodyGroup.add(core);

      const halo = new THREE.Mesh(
        new THREE.TorusGeometry(u.radius * 1.15, 0.06, 8, 24),
        accentMat
      );
      halo.rotation.x = Math.PI / 2;
      halo.position.y = u.radius + 0.06;
      bodyGroup.add(halo);

      // Floating Blue Ring (anti-air dedicated follow-up zone!)
      const ringY = FOLLOW_ZONES.tricker.ringCenterY;
      const torusMat = new THREE.MeshBasicMaterial({
        color: 0x3b82f6,
        transparent: true,
        opacity: 0.68,
        depthWrite: false,
      });
      const blueRing = new THREE.Mesh(
        new THREE.TorusGeometry(FOLLOW_ZONES.tricker.radius, 0.12, 12, 42),
        torusMat
      );
      blueRing.rotation.x = Math.PI / 2;
      blueRing.position.y = ringY;

      const aerialCylinderMat = new THREE.MeshBasicMaterial({
        color: 0x60a5fa,
        transparent: true,
        opacity: 0.12,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const bandH = 2.6;
      const aerialCyl = new THREE.Mesh(
        new THREE.CylinderGeometry(
          FOLLOW_ZONES.tricker.radius,
          FOLLOW_ZONES.tricker.radius,
          bandH,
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

    // Forward direction indicator triangle at base
    const dirGeo = new THREE.ConeGeometry(0.24, 0.48, 4);
    dirGeo.rotateX(Math.PI / 2);
    const dirArrow = new THREE.Mesh(
      dirGeo,
      new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.85 })
    );
    dirArrow.position.set(0, 0.14, u.radius + 0.32);
    bodyGroup.add(dirArrow);

    // Selection highlight ring
    const selectRing = new THREE.Mesh(
      new THREE.RingGeometry(u.radius + 0.25, u.radius + 0.44, 32),
      new THREE.MeshBasicMaterial({
        color: 0xfef08a,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.92,
      })
    );
    selectRing.rotation.x = -Math.PI / 2;
    selectRing.position.y = 0.03;
    selectRing.visible = false;

    // Ground Y=0 drop shadow (independent of unit.y!)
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

    // Vertical altitude guide line from (x, 0, z) to (x, y, z)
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

    root.add(bodyGroup, followGroup, selectRing);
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
      dirArrow,
      sniperBoxGroup,
    };
  }

  private computeClippedSniperLength(u: UnitState): number {
    const fwdX = Math.sin(u.yaw);
    const fwdZ = Math.cos(u.yaw);
    let maxT = FOLLOW_ZONES.sniper.length;

    if (Math.abs(fwdX) > 1e-4) {
      const tx =
        fwdX > 0
          ? (ARENA.halfWidth - u.x) / fwdX
          : (-ARENA.halfWidth - u.x) / fwdX;
      if (tx > 0) maxT = Math.min(maxT, tx);
    }
    if (Math.abs(fwdZ) > 1e-4) {
      const tz =
        fwdZ > 0
          ? (ARENA.halfDepth - u.z) / fwdZ
          : (-ARENA.halfDepth - u.z) / fwdZ;
      if (tz > 0) maxT = Math.min(maxT, tz);
    }
    return Math.max(1.0, maxT);
  }

  private buildFacilityMesh(type: FacilityType, isGhost = false): FacilityVisual {
    const root = new THREE.Group();
    const spec = FACILITY_SPECS[type];

    if (type === 'bumper') {
      // Dark absorber body (-Z back & frame) + Bright Neon Front (+Z)
      const backDepth = spec.depth * 0.72;
      const frontDepth = spec.depth * 0.28;

      const backMat = new THREE.MeshStandardMaterial({
        color: 0x27272a,
        roughness: 0.88,
        metalness: 0.15,
        transparent: isGhost,
        opacity: isGhost ? 0.55 : 1,
      });
      const backMesh = new THREE.Mesh(
        new THREE.BoxGeometry(spec.width, spec.height, backDepth),
        backMat
      );
      backMesh.position.set(0, spec.height * 0.5, -frontDepth * 0.5);
      root.add(backMesh);

      const frontMat = new THREE.MeshStandardMaterial({
        color: 0x00ffa3,
        emissive: 0x00ffa3,
        emissiveIntensity: 0.65,
        roughness: 0.2,
        transparent: isGhost,
        opacity: isGhost ? 0.7 : 1,
      });
      const frontMesh = new THREE.Mesh(
        new THREE.BoxGeometry(spec.width * 0.98, spec.height * 0.96, frontDepth),
        frontMat
      );
      frontMesh.position.set(0, spec.height * 0.5, backDepth * 0.5);
      root.add(frontMesh);

      // Floor directional bounce indicator in front (+Z) so orientation is unmistakable from above
      const floorArrowGeo = new THREE.ConeGeometry(0.45, 0.7, 3);
      floorArrowGeo.rotateX(Math.PI / 2);
      const floorArrow = new THREE.Mesh(
        floorArrowGeo,
        new THREE.MeshBasicMaterial({
          color: 0x00ffa3,
          transparent: true,
          opacity: isGhost ? 0.65 : 0.85,
        })
      );
      floorArrow.position.set(0, 0.05, spec.depth * 0.5 + 0.52);
      root.add(floorArrow);

      return { type, root, bumperFrontMat: frontMat };
    }

    if (type === 'accel') {
      const baseMat = new THREE.MeshStandardMaterial({
        color: 0x1e293b,
        roughness: 0.5,
        transparent: true,
        opacity: isGhost ? 0.5 : 0.88,
      });
      const plate = new THREE.Mesh(
        new THREE.BoxGeometry(spec.width, spec.height, spec.depth),
        baseMat
      );
      plate.position.y = spec.height * 0.5;
      root.add(plate);

      // Border frame
      const borderEdges = new THREE.EdgesGeometry(
        new THREE.BoxGeometry(spec.width, spec.height + 0.02, spec.depth)
      );
      const border = new THREE.LineSegments(
        borderEdges,
        new THREE.LineBasicMaterial({ color: 0xfacc15 })
      );
      border.position.y = spec.height * 0.5;
      root.add(border);

      // Three glowing directional chevrons pointing toward +Z
      const chevrons: THREE.Mesh[] = [];
      const chevShape = new THREE.Shape();
      chevShape.moveTo(-0.85, -0.32);
      chevShape.lineTo(0, 0.36);
      chevShape.lineTo(0.85, -0.32);
      chevShape.lineTo(0.58, -0.46);
      chevShape.lineTo(0, 0.02);
      chevShape.lineTo(-0.58, -0.46);
      chevShape.closePath();
      const chevGeo = new THREE.ShapeGeometry(chevShape);
      chevGeo.rotateX(-Math.PI / 2);
      // Note: after rotateX(-PI/2), shape +Y maps to -Z, so rotateY(PI) points toward +Z!
      chevGeo.rotateY(Math.PI);

      for (let i = 0; i < 3; i++) {
        const cMat = new THREE.MeshBasicMaterial({
          color: 0xfacc15,
          transparent: true,
          opacity: isGhost ? 0.65 : 0.9,
          side: THREE.DoubleSide,
        });
        const cMesh = new THREE.Mesh(chevGeo, cMat);
        cMesh.position.set(0, spec.height + 0.02, -0.88 + i * 0.88);
        root.add(cMesh);
        chevrons.push(cMesh);
      }

      return { type, root, chevrons };
    }

    if (type === 'jumppad') {
      const r = spec.radius ?? 1.35;
      const base = new THREE.Mesh(
        new THREE.CylinderGeometry(r, r * 1.08, 0.16, 24),
        new THREE.MeshStandardMaterial({
          color: 0x334155,
          roughness: 0.4,
          transparent: isGhost,
          opacity: isGhost ? 0.55 : 1,
        })
      );
      base.position.y = 0.08;
      root.add(base);

      const topPlate = new THREE.Group();
      const padTop = new THREE.Mesh(
        new THREE.CylinderGeometry(r * 0.86, r * 0.9, 0.14, 24),
        new THREE.MeshStandardMaterial({
          color: 0x0ea5e9,
          emissive: 0x38bdf8,
          emissiveIntensity: 0.55,
          roughness: 0.25,
          transparent: isGhost,
          opacity: isGhost ? 0.65 : 1,
        })
      );
      padTop.position.y = 0.34;
      topPlate.add(padTop);

      // Upward floating spring rings & upward cone marker
      const upCone = new THREE.Mesh(
        new THREE.ConeGeometry(0.42, 0.68, 16),
        new THREE.MeshBasicMaterial({
          color: 0x7dd3fc,
          transparent: true,
          opacity: isGhost ? 0.55 : 0.82,
        })
      );
      upCone.position.y = 0.95;
      topPlate.add(upCone);

      const springRing = new THREE.Mesh(
        new THREE.TorusGeometry(r * 0.68, 0.05, 8, 24),
        new THREE.MeshBasicMaterial({
          color: 0x38bdf8,
          transparent: true,
          opacity: 0.7,
        })
      );
      springRing.rotation.x = Math.PI / 2;
      springRing.position.y = 0.62;
      topPlate.add(springRing);

      root.add(topPlate);
      return { type, root, topPlate };
    }

    // Spike Block ('spike')
    const spikeCoreMat = new THREE.MeshStandardMaterial({
      color: 0xdc2626,
      emissive: 0xef4444,
      emissiveIntensity: 0.42,
      roughness: 0.35,
      transparent: isGhost,
      opacity: isGhost ? 0.6 : 1,
    });
    const cubeGeo = new THREE.BoxGeometry(
      spec.width * 0.78,
      spec.height * 0.78,
      spec.depth * 0.78
    );
    const cube = new THREE.Mesh(cubeGeo, spikeCoreMat);
    cube.position.y = spec.height * 0.45;
    root.add(cube);

    const spikeConeMat = new THREE.MeshStandardMaterial({
      color: 0xfca5a5,
      emissive: 0xf87171,
      emissiveIntensity: 0.35,
      roughness: 0.25,
      transparent: isGhost,
      opacity: isGhost ? 0.6 : 1,
    });
    const coneGeo = new THREE.ConeGeometry(0.24, 0.52, 6);
    const halfSpan = spec.width * 0.39 + 0.2;
    const midY = spec.height * 0.45;

    const dirs = [
      { pos: [halfSpan, midY, 0], rot: [0, 0, -Math.PI / 2] },
      { pos: [-halfSpan, midY, 0], rot: [0, 0, Math.PI / 2] },
      { pos: [0, midY, halfSpan], rot: [Math.PI / 2, 0, 0] },
      { pos: [0, midY, -halfSpan], rot: [-Math.PI / 2, 0, 0] },
      { pos: [0, spec.height * 0.84 + 0.16, 0], rot: [0, 0, 0] },
    ];
    for (const d of dirs) {
      const c = new THREE.Mesh(coneGeo, spikeConeMat);
      c.position.set(d.pos[0], d.pos[1], d.pos[2]);
      c.rotation.set(d.rot[0], d.rot[1], d.rot[2]);
      root.add(c);
    }

    const crackWire = new THREE.LineSegments(
      new THREE.EdgesGeometry(cubeGeo),
      new THREE.LineBasicMaterial({ color: 0xfef08a, transparent: true, opacity: 0.95 })
    );
    crackWire.position.copy(cube.position);
    crackWire.visible = false;
    root.add(crackWire);

    return {
      type,
      root,
      spikeCoreMat,
      spikeConeMat,
      crackWire,
    };
  }

  public setBuildGhost(
    type: FacilityType | null,
    x: number,
    z: number,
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

    if (this.ghostType !== type || !this.ghostGroup) {
      if (this.ghostGroup) this.scene.remove(this.ghostGroup);
      const vis = this.buildFacilityMesh(type, true);
      // Add footprint validity ring
      const spec = FACILITY_SPECS[type];
      const footRadius = Math.max(spec.width, spec.depth) * 0.62;
      const validRing = new THREE.Mesh(
        new THREE.RingGeometry(footRadius, footRadius + 0.16, 32),
        new THREE.MeshBasicMaterial({
          color: 0x22d3ee,
          side: THREE.DoubleSide,
          transparent: true,
          opacity: 0.85,
        })
      );
      validRing.name = 'validRing';
      validRing.rotation.x = -Math.PI / 2;
      validRing.position.y = 0.03;
      vis.root.add(validRing);

      this.ghostGroup = vis.root;
      this.ghostType = type;
      this.scene.add(this.ghostGroup);
    }

    this.ghostGroup.position.set(x, 0, z);
    this.ghostGroup.rotation.y = yaw;

    if (this.ghostValid !== valid) {
      this.ghostValid = valid;
    }
    const ring = this.ghostGroup.getObjectByName('validRing') as THREE.Mesh | undefined;
    if (ring) {
      (ring.material as THREE.MeshBasicMaterial).color.setHex(
        valid ? 0x22d3ee : 0xef4444
      );
    }
  }

  public updateTrajectory(
    traj: TrajectoryResult | null,
    striker?: UnitState,
    pullWorldPos?: Vec3 | null
  ): void {
    if (!traj || traj.points.length < 2) {
      this.trajGroup.visible = false;
      return;
    }

    this.trajGroup.visible = true;
    this.mainTrajLine.geometry.dispose();
    this.mainTrajLine.geometry = new THREE.BufferGeometry().setFromPoints(
      traj.points.map((p) => new THREE.Vector3(p.x, p.y, p.z))
    );

    if (traj.reflectPoints.length >= 2) {
      this.reflectTrajLine.visible = true;
      this.reflectTrajLine.geometry.dispose();
      this.reflectTrajLine.geometry = new THREE.BufferGeometry().setFromPoints(
        traj.reflectPoints.map((p) => new THREE.Vector3(p.x, p.y, p.z))
      );
      this.reflectTrajLine.computeLineDistances();
    } else {
      this.reflectTrajLine.visible = false;
    }

    if (traj.enemyArcPoints.length >= 2) {
      this.enemyArcLine.visible = true;
      this.enemyArcLine.geometry.dispose();
      this.enemyArcLine.geometry = new THREE.BufferGeometry().setFromPoints(
        traj.enemyArcPoints.map((p) => new THREE.Vector3(p.x, p.y, p.z))
      );
      this.enemyArcLine.computeLineDistances();
    } else {
      this.enemyArcLine.visible = false;
    }

    if (traj.hitPoint) {
      this.hitMarkerRing.visible = true;
      this.hitMarkerRing.position.set(
        traj.hitPoint.x,
        Math.max(0.05, traj.hitPoint.y),
        traj.hitPoint.z
      );
    } else {
      this.hitMarkerRing.visible = false;
    }

    if (striker && pullWorldPos) {
      this.slingshotBandLine.visible = true;
      this.slingshotBandLine.geometry.dispose();
      this.slingshotBandLine.geometry = new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(striker.x, 0.22, striker.z),
        new THREE.Vector3(pullWorldPos.x, 0.22, pullWorldPos.z),
      ]);
    } else {
      this.slingshotBandLine.visible = false;
    }
  }

  public spawnEventVfx(ev: PhysicsEvent): void {
    if (ev.shakeIntensity) {
      this.triggerShake(ev.shakeIntensity);
    }

    if (ev.kind === 'follow_sniper' && ev.sourcePos) {
      // Bright laser beam flash from Sniper to Enemy
      const pts = [
        new THREE.Vector3(ev.sourcePos.x, ev.sourcePos.y, ev.sourcePos.z),
        new THREE.Vector3(ev.position.x, ev.position.y, ev.position.z),
      ];
      const mat = new THREE.LineBasicMaterial({
        color: 0x6ee7b7,
        transparent: true,
        opacity: 1,
      });
      const beam = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), mat);
      this.scene.add(beam);
      this.vfxList.push({
        mesh: beam,
        age: 0,
        duration: 0.32,
        onUpdate: (t) => {
          mat.opacity = 1 - t;
        },
      });
    }

    if (ev.kind === 'follow_tricker' && ev.sourcePos) {
      // Aerial ring slam shockwave + downward energy pillar
      const pillarMat = new THREE.MeshBasicMaterial({
        color: 0x60a5fa,
        transparent: true,
        opacity: 0.7,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const pillar = new THREE.Mesh(
        new THREE.CylinderGeometry(0.9, 1.4, ev.position.y + 0.5, 20, 1, true),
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
          pillarMat.opacity = 0.7 * (1 - t);
        },
      });
    }

    if (ev.kind === 'spike_explode' && ev.label === 'EXPLODE') {
      const sphereMat = new THREE.MeshBasicMaterial({
        color: 0xf97316,
        transparent: true,
        opacity: 0.75,
        depthWrite: false,
      });
      const sphere = new THREE.Mesh(new THREE.SphereGeometry(1, 20, 16), sphereMat);
      sphere.position.set(ev.position.x, ev.position.y, ev.position.z);
      this.scene.add(sphere);
      this.vfxList.push({
        mesh: sphere,
        age: 0,
        duration: 0.42,
        onUpdate: (t) => {
          const s = 0.8 + t * 4.2;
          sphere.scale.setScalar(s);
          sphereMat.opacity = 0.75 * (1 - t);
        },
      });
      return;
    }

    // Standard expanding impact ring for hits, bounces & KOs
    const colHex = ev.color ? new THREE.Color(ev.color).getHex() : 0xffffff;
    const ringMat = new THREE.MeshBasicMaterial({
      color: colHex,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.88,
      depthWrite: false,
    });
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.25, 0.52, 24), ringMat);
    ring.position.set(ev.position.x, Math.max(0.06, ev.position.y * 0.6), ev.position.z);
    ring.rotation.x = -Math.PI / 2;
    this.scene.add(ring);
    const maxScale = ev.kind === 'ko' ? 4.2 : ev.kind === 'follow_power' ? 3.5 : 2.3;
    this.vfxList.push({
      mesh: ring,
      age: 0,
      duration: ev.kind === 'ko' ? 0.48 : 0.28,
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
    activePlayer: PlayerId,
    selectedUnitId: string | null,
    phase: GamePhase
  ): void {
    this.elapsed += dt;

    // 1. Sync units
    const liveUnitIds = new Set<string>();
    for (const u of units) {
      if (!u.alive) continue;
      liveUnitIds.add(u.id);
      let vis = this.unitVisuals.get(u.id);
      if (!vis) {
        vis = this.createUnitVisual(u);
        this.unitVisuals.set(u.id, vis);
      }

      vis.root.position.set(u.x, u.y, u.z);
      vis.bodyGroup.rotation.y = u.yaw;
      vis.followGroup.rotation.y = u.yaw;

      // Clip Sniper's forward laser box neatly against arena walls
      if (u.type === 'sniper' && vis.sniperBoxGroup) {
        const len = this.computeClippedSniperLength(u);
        vis.sniperBoxGroup.scale.set(1, 1, len);
      }

      // Highlight selected unit
      vis.selectRing.visible = u.id === selectedUnitId;
      if (vis.selectRing.visible) {
        const pulse = 1 + Math.sin(this.elapsed * 6) * 0.08;
        vis.selectRing.scale.setScalar(pulse);
      }

      // Adjust follow-up zone visibility (constant semi-transparent display; brighter for active ready allies)
      const isFriendlyTurn = u.owner === activePlayer;
      const readyFactor =
        phase === 'placement'
          ? 1.05
          : isFriendlyTurn && !u.followUpUsed
          ? 1.0 + Math.sin(this.elapsed * 4.5) * 0.12
          : isFriendlyTurn && u.followUpUsed
          ? 0.22
          : 0.42;

      for (let mi = 0; mi < vis.followMaterials.length; mi++) {
        const mat = vis.followMaterials[mi];
        const baseOp =
          u.type === 'power'
            ? mi === 0
              ? 0.22
              : 0.5
            : u.type === 'sniper'
            ? mi === 0
              ? 0.16
              : 0.65
            : mi === 0
            ? 0.68
            : 0.13;
        mat.opacity = baseOp * readyFactor;
      }

      // Update ground Y=0 drop shadow based on altitude u.y!
      vis.shadowMesh.position.set(u.x, 0.022, u.z);
      const baseShadowSize = u.radius * 2.45;
      const shrink = 1 / (1 + u.y * 0.15);
      vis.shadowMesh.scale.setScalar(baseShadowSize * shrink);
      vis.shadowMat.opacity = Math.max(0.14, 0.76 / (1 + u.y * 0.26));

      // Vertical altitude tether line when airborne
      if (u.y > 0.25) {
        vis.altitudeLine.visible = true;
        const posAttr = vis.altitudeGeo.getAttribute('position') as THREE.BufferAttribute;
        posAttr.setXYZ(0, u.x, 0.03, u.z);
        posAttr.setXYZ(1, u.x, u.y, u.z);
        posAttr.needsUpdate = true;
      } else {
        vis.altitudeLine.visible = false;
      }
    }

    // Cleanup dead/removed unit visuals
    for (const [id, vis] of this.unitVisuals.entries()) {
      if (!liveUnitIds.has(id)) {
        this.scene.remove(vis.root);
        this.scene.remove(vis.shadowMesh);
        this.scene.remove(vis.altitudeLine);
        this.unitVisuals.delete(id);
      }
    }

    // 2. Sync facilities
    const liveFacIds = new Set<string>();
    for (const f of facilities) {
      if (f.durability <= 0) continue;
      liveFacIds.add(f.id);
      let fvis = this.facilityVisuals.get(f.id);
      if (!fvis) {
        fvis = this.buildFacilityMesh(f.type, false);
        this.scene.add(fvis.root);
        this.facilityVisuals.set(f.id, fvis);
      }
      fvis.root.position.set(f.x, 0, f.z);
      fvis.root.rotation.y = f.yaw;

      // Facility animations & state visuals
      if (f.type === 'accel' && fvis.chevrons) {
        for (let i = 0; i < fvis.chevrons.length; i++) {
          const wave = Math.sin(this.elapsed * 7 - i * 1.4) * 0.5 + 0.5;
          const mat = fvis.chevrons[i].material as THREE.MeshBasicMaterial;
          mat.opacity = 0.35 + wave * 0.65;
        }
      } else if (f.type === 'jumppad' && fvis.topPlate) {
        const springKick = f.animTimer > 0 ? Math.sin((f.animTimer / 0.4) * Math.PI) * 0.45 : 0;
        const idleBob = Math.sin(this.elapsed * 3.5) * 0.04;
        fvis.topPlate.position.y = springKick + idleBob;
      } else if (f.type === 'bumper' && fvis.bumperFrontMat) {
        fvis.bumperFrontMat.emissiveIntensity = f.animTimer > 0 ? 1.5 : 0.65;
      } else if (f.type === 'spike' && fvis.spikeCoreMat && fvis.spikeConeMat && fvis.crackWire) {
        if (f.durability === 1) {
          // Damaged state (1 hit left before explosion!)
          const pulse = 0.65 + Math.sin(this.elapsed * 14) * 0.35;
          fvis.spikeCoreMat.color.setHex(0xf97316);
          fvis.spikeCoreMat.emissive.setHex(0xfacc15);
          fvis.spikeCoreMat.emissiveIntensity = pulse;
          fvis.spikeConeMat.color.setHex(0xfef08a);
          fvis.crackWire.visible = true;
          fvis.root.scale.setScalar(1.0 + Math.sin(this.elapsed * 18) * 0.03);
        } else {
          fvis.spikeCoreMat.color.setHex(0xdc2626);
          fvis.spikeCoreMat.emissive.setHex(0xef4444);
          fvis.spikeCoreMat.emissiveIntensity = 0.42;
          fvis.crackWire.visible = false;
          fvis.root.scale.setScalar(1);
        }
      }
    }

    for (const [id, fvis] of this.facilityVisuals.entries()) {
      if (!liveFacIds.has(id)) {
        this.scene.remove(fvis.root);
        this.facilityVisuals.delete(id);
      }
    }

    // 3. Update active VFX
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

    // 4. Smooth camera & shake
    this.applyCameraTransform(dt);

    // 5. Fade near-side outer walls so they never block camera view
    const camDir = new THREE.Vector3()
      .subVectors(this.lookTarget, this.camera.position)
      .normalize();
    for (const wp of this.wallPanels) {
      const dot = camDir.dot(wp.normal);
      // If wall's inward normal points away from camera (dot < 0), it's on the far side -> more visible;
      // if dot > 0, wall is between camera and arena -> very faint!
      const mat = wp.mesh.material as THREE.MeshBasicMaterial;
      mat.opacity = dot > 0.15 ? 0.035 : 0.15;
    }

    this.renderer.render(this.scene, this.camera);
  }

  private applyCameraTransform(dt: number): void {
    // Shortest angular interpolation for theta
    let dTheta = this.targetTheta - this.theta;
    while (dTheta > Math.PI) dTheta -= Math.PI * 2;
    while (dTheta < -Math.PI) dTheta += Math.PI * 2;

    const smooth = dt > 0 ? 1 - Math.exp(-9 * dt) : 1;
    this.theta += dTheta * smooth;
    this.phi += (this.targetPhi - this.phi) * smooth;
    this.distance += (this.targetDistance - this.distance) * smooth;

    const sinPhi = Math.sin(this.phi);
    const cosPhi = Math.cos(this.phi);
    const cx = this.lookTarget.x + this.distance * sinPhi * Math.sin(this.theta);
    const cy = this.lookTarget.y + this.distance * cosPhi;
    const cz = this.lookTarget.z + this.distance * sinPhi * Math.cos(this.theta);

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

    this.camera.position.set(cx + sx, cy + sy, cz + sz);
    this.camera.lookAt(this.lookTarget);
  }
}
