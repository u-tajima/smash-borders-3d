import * as THREE from 'three';
import { FACILITY_SPECS, GRID, TEAM_COLORS } from './constants';
import { FacilityType, PlayerId, UnitState } from './types';

// =============================================================================
// Cached Procedural PBR Canvas Textures (Zero Network Overhead, High Detail)
// =============================================================================
const textureCache = new Map<string, THREE.CanvasTexture>();

function getOrCreateTexture(
  key: string,
  width: number,
  height: number,
  draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void,
  repeatX = 1,
  repeatY = 1
): THREE.CanvasTexture {
  const existing = textureCache.get(key);
  if (existing) return existing;

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d')!;
  draw(ctx, width, height);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  if (repeatX !== 1 || repeatY !== 1) {
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(repeatX, repeatY);
  }
  tex.needsUpdate = true;
  textureCache.set(key, tex);
  return tex;
}

export function getSkyDomeTexture(): THREE.CanvasTexture {
  return getOrCreateTexture('sky_dome', 1024, 512, (ctx, w, h) => {
    // Crisp anime daylight-blue sky gradient (Mikado City / Smash Borders vibe)
    const grad = ctx.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0.0, '#1d4ed8');
    grad.addColorStop(0.28, '#38bdf8');
    grad.addColorStop(0.47, '#bae6fd');
    grad.addColorStop(0.52, '#e0f2fe');
    grad.addColorStop(0.56, '#64748b');
    grad.addColorStop(1.0, '#1e293b');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);

    // Stylized anime cloud bands above horizon
    ctx.fillStyle = 'rgba(255, 255, 255, 0.78)';
    for (let i = 0; i < 24; i++) {
      const cx = ((i * 137) % w);
      const cy = h * (0.28 + ((i * 53) % 16) * 0.011);
      const rw = 36 + ((i * 29) % 44);
      const rh = 10 + ((i * 17) % 10);
      ctx.beginPath();
      ctx.ellipse(cx, cy, rw, rh, 0, 0, Math.PI * 2);
      ctx.ellipse(cx - rw * 0.45, cy + 3, rw * 0.6, rh * 0.75, 0, 0, Math.PI * 2);
      ctx.ellipse(cx + rw * 0.42, cy + 2, rw * 0.55, rh * 0.7, 0, 0, Math.PI * 2);
      ctx.fill();
    }

    // Distant blue-green mountain ridge along the horizon
    ctx.fillStyle = '#475569';
    ctx.beginPath();
    ctx.moveTo(0, h * 0.52);
    for (let x = 0; x <= w; x += 32) {
      const peak =
        Math.sin(x * 0.015) * 14 +
        Math.sin(x * 0.041 + 1.2) * 8 +
        Math.cos(x * 0.009) * 10;
      ctx.lineTo(x, h * 0.505 - Math.abs(peak));
    }
    ctx.lineTo(w, h * 0.56);
    ctx.lineTo(0, h * 0.56);
    ctx.closePath();
    ctx.fill();
  });
}

export function getArenaTileTexture(even: boolean): THREE.CanvasTexture {
  return getOrCreateTexture(`arena_tile_${even ? 'e' : 'o'}`, 256, 256, (ctx, w, h) => {
    ctx.fillStyle = even ? '#263248' : '#2d3b54';
    ctx.fillRect(0, 0, w, h);

    // Subtle concrete paver joints
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.16)';
    ctx.lineWidth = 3;
    ctx.strokeRect(4, 4, w - 8, h - 8);

    // Subtle tactical inner grid crosshairs
    ctx.strokeStyle = 'rgba(203, 213, 225, 0.08)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(w * 0.5, 16);
    ctx.lineTo(w * 0.5, h - 16);
    ctx.moveTo(16, h * 0.5);
    ctx.lineTo(w - 16, h * 0.5);
    ctx.stroke();

    // Corner micro-bolts
    ctx.fillStyle = 'rgba(148, 163, 184, 0.24)';
    for (const [bx, by] of [
      [16, 16],
      [w - 16, 16],
      [16, h - 16],
      [w - 16, h - 16],
    ]) {
      ctx.fillRect(bx - 3, by - 3, 6, 6);
    }
  });
}

function getBuildingFacadeTexture(
  variant: 'block' | 'tower' | 'hq'
): THREE.CanvasTexture {
  return getOrCreateTexture(`facade_${variant}`, 256, 256, (ctx, w, h) => {
    const baseCol =
      variant === 'hq' ? '#1e293b' : variant === 'tower' ? '#334155' : '#475569';
    const trimCol =
      variant === 'hq' ? '#334155' : variant === 'tower' ? '#475569' : '#64748b';
    ctx.fillStyle = baseCol;
    ctx.fillRect(0, 0, w, h);

    // Architectural concrete floor bands
    ctx.fillStyle = trimCol;
    for (let y = 0; y < h; y += 64) {
      ctx.fillRect(0, y, w, 12);
    }

    // Reflective glass windows
    const cols = variant === 'tower' ? 3 : 4;
    const rows = 4;
    const padX = 16;
    const padY = 18;
    const cellW = (w - padX * 2) / cols;
    const cellH = h / rows;

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const wx = padX + c * cellW + 5;
        const wy = r * cellH + padY;
        const ww = cellW - 10;
        const wh = cellH - 28;

        const isLit = (r * 7 + c * 3) % 5 === 0;
        const winGrad = ctx.createLinearGradient(wx, wy, wx, wy + wh);
        if (variant === 'hq') {
          winGrad.addColorStop(0, '#0284c7');
          winGrad.addColorStop(1, '#0f172a');
        } else if (isLit) {
          winGrad.addColorStop(0, '#bae6fd');
          winGrad.addColorStop(1, '#38bdf8');
        } else {
          winGrad.addColorStop(0, '#1e3a5f');
          winGrad.addColorStop(1, '#0f172a');
        }
        ctx.fillStyle = winGrad;
        ctx.fillRect(wx, wy, ww, wh);

        // Window reflection sheen
        ctx.fillStyle = 'rgba(255, 255, 255, 0.22)';
        ctx.fillRect(wx + 2, wy + 2, ww * 0.35, wh - 4);
      }
    }
  });
}

function getRooftopTexture(variant: 'block' | 'tower'): THREE.CanvasTexture {
  return getOrCreateTexture(`rooftop_${variant}`, 256, 256, (ctx, w, h) => {
    ctx.fillStyle = variant === 'tower' ? '#1e3a5f' : '#3b4a62';
    ctx.fillRect(0, 0, w, h);

    // Outer parapet border
    ctx.strokeStyle = variant === 'tower' ? '#38bdf8' : '#94a3b8';
    ctx.lineWidth = 12;
    ctx.strokeRect(8, 8, w - 16, h - 16);

    // Helipad / Sniper landing circle marking
    ctx.strokeStyle = 'rgba(125, 211, 252, 0.65)';
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.arc(w * 0.5, h * 0.5, w * 0.28, 0, Math.PI * 2);
    ctx.stroke();

    // Inner crosshair
    ctx.strokeStyle = 'rgba(254, 240, 138, 0.6)';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(w * 0.36, h * 0.5);
    ctx.lineTo(w * 0.64, h * 0.5);
    ctx.moveTo(w * 0.5, h * 0.36);
    ctx.lineTo(w * 0.5, h * 0.64);
    ctx.stroke();
  });
}

function getHazardTexture(): THREE.CanvasTexture {
  return getOrCreateTexture('hazard_stripes', 128, 128, (ctx, w, h) => {
    ctx.fillStyle = '#18181b';
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = '#eab308';
    for (let i = -h; i < w + h; i += 32) {
      ctx.beginPath();
      ctx.moveTo(i, 0);
      ctx.lineTo(i + 16, 0);
      ctx.lineTo(i - h + 16, h);
      ctx.lineTo(i - h, h);
      ctx.closePath();
      ctx.fill();
    }
  });
}

// =============================================================================
// 1. Surrounding 3D Japanese City Skyline & Sky Dome Environment
// =============================================================================
export function buildCityEnvironment(scene: THREE.Scene): void {
  // Bright Sky Dome
  const skyDome = new THREE.Mesh(
    new THREE.SphereGeometry(132, 32, 20),
    new THREE.MeshBasicMaterial({
      map: getSkyDomeTexture(),
      side: THREE.BackSide,
      fog: false,
    })
  );
  scene.add(skyDome);

  // Outer Urban Ground Terrain around the Arena
  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(240, 240),
    new THREE.MeshStandardMaterial({
      color: 0x2c4239,
      roughness: 0.92,
      metalness: 0.05,
    })
  );
  ground.rotation.x = -Math.PI / 2;
  ground.position.y = -0.68;
  scene.add(ground);

  // Concrete Urban Plaza Ring right around the 10x12 Arena
  const plaza = new THREE.Mesh(
    new THREE.PlaneGeometry(GRID.boardWidth + 18, GRID.boardDepth + 18),
    new THREE.MeshStandardMaterial({
      color: 0x334155,
      roughness: 0.85,
    })
  );
  plaza.rotation.x = -Math.PI / 2;
  plaza.position.y = -0.62;
  scene.add(plaza);

  // Scenic Blue River Canal running past the northern horizon (Mikado City vibe)
  const river = new THREE.Mesh(
    new THREE.PlaneGeometry(240, 14),
    new THREE.MeshStandardMaterial({
      color: 0x0ea5e9,
      emissive: 0x0369a1,
      emissiveIntensity: 0.25,
      roughness: 0.22,
      metalness: 0.4,
    })
  );
  river.rotation.x = -Math.PI / 2;
  river.position.set(0, -0.58, -36);
  scene.add(river);

  // Stylized Distant 3D City Skyline Buildings (outside arena perimeter)
  const cityTex = getBuildingFacadeTexture('block');
  const cityMatLight = new THREE.MeshStandardMaterial({
    map: cityTex,
    color: 0xcbd5e1,
    roughness: 0.72,
  });
  const cityMatWarm = new THREE.MeshStandardMaterial({
    map: cityTex,
    color: 0xe2e8f0,
    roughness: 0.76,
  });

  const ringRadiusMin = Math.max(GRID.halfWidth, GRID.halfDepth) + 26;
  for (let i = 0; i < 40; i++) {
    const ang = (i / 40) * Math.PI * 2 + (i % 2) * 0.06;
    const dist = ringRadiusMin + ((i * 19) % 26);
    const bx = Math.cos(ang) * dist;
    const bz = Math.sin(ang) * dist;

    // Keep river strip clear
    if (bz > -44 && bz < -28) continue;

    const bw = 4.2 + ((i * 13) % 5);
    const bd = 4.2 + ((i * 17) % 5);
    const bh = 4.8 + ((i * 17) % 9);

    const bMesh = new THREE.Mesh(
      new THREE.BoxGeometry(bw, bh, bd),
      i % 2 === 0 ? cityMatLight : cityMatWarm
    );
    bMesh.position.set(bx, bh * 0.5 - 0.65, bz);
    scene.add(bMesh);
  }
}

// =============================================================================
// 2. Articulated 3D Tactical Agent Character Models (TANK / POWER / SNIPER / TRICKER)
// =============================================================================
export interface CharacterRig {
  bodyRoot: THREE.Group;
  weaponPart?: THREE.Object3D;
  accentPart?: THREE.Object3D;
}

export function buildUnitCharacterModel(u: UnitState): CharacterRig {
  const bodyRoot = new THREE.Group();
  const teamCol = TEAM_COLORS[u.owner].num;
  const H = u.height;
  const R = u.radius;

  const armorMat = new THREE.MeshStandardMaterial({
    color: 0x1e293b,
    roughness: 0.42,
    metalness: 0.48,
  });
  const teamMat = new THREE.MeshStandardMaterial({
    color: teamCol,
    emissive: teamCol,
    emissiveIntensity: 0.28,
    roughness: 0.3,
    metalness: 0.42,
  });
  const whiteMat = new THREE.MeshStandardMaterial({
    color: 0xf1f5f9,
    roughness: 0.35,
    metalness: 0.3,
  });
  const skinMat = new THREE.MeshStandardMaterial({
    color: 0xfde6d8,
    roughness: 0.65,
  });

  // Base pedestal ring for crisp ground readability
  const basePlate = new THREE.Mesh(
    new THREE.CylinderGeometry(R * 0.78, R * 0.86, 0.1, 20),
    teamMat
  );
  basePlate.position.y = 0.05;
  bodyRoot.add(basePlate);

  // Legs (left + right tactical boots)
  const legH = H * 0.36;
  const legGeo = new THREE.CapsuleGeometry(R * 0.19, legH * 0.55, 6, 10);
  for (const sx of [-1, 1]) {
    const leg = new THREE.Mesh(legGeo, armorMat);
    leg.position.set(sx * R * 0.25, 0.08 + legH * 0.5, 0);
    bodyRoot.add(leg);
  }

  // Torso (Armored Tactical Jacket)
  const torsoH = H * 0.34;
  const torsoY = 0.08 + legH + torsoH * 0.45;
  const torso = new THREE.Mesh(
    new THREE.BoxGeometry(R * 0.92, torsoH, R * 0.58),
    armorMat
  );
  torso.position.y = torsoY;
  bodyRoot.add(torso);

  // Glowing Team Chest Core / Tactical Scarf
  const chestPlate = new THREE.Mesh(
    new THREE.BoxGeometry(R * 0.76, torsoH * 0.55, R * 0.64),
    teamMat
  );
  chestPlate.position.y = torsoY + torsoH * 0.1;
  bodyRoot.add(chestPlate);

  // Head + Visor Helmet
  const headR = R * 0.38;
  const headY = torsoY + torsoH * 0.52 + headR * 0.9;
  const head = new THREE.Mesh(new THREE.SphereGeometry(headR, 18, 16), skinMat);
  head.position.y = headY;
  bodyRoot.add(head);

  const helmet = new THREE.Mesh(
    new THREE.SphereGeometry(headR * 1.07, 18, 12, 0, Math.PI * 2, 0, Math.PI * 0.64),
    teamMat
  );
  helmet.position.y = headY + headR * 0.06;
  bodyRoot.add(helmet);

  const visorColor =
    u.type === 'sniper'
      ? 0x34d399
      : u.type === 'tank'
      ? 0xfacc15
      : u.type === 'power'
      ? 0xf87171
      : 0x38bdf8;

  const visor = new THREE.Mesh(
    new THREE.BoxGeometry(headR * 1.45, headR * 0.42, headR * 0.55),
    new THREE.MeshStandardMaterial({
      color: visorColor,
      emissive: visorColor,
      emissiveIntensity: 0.75,
      roughness: 0.15,
    })
  );
  visor.position.set(0, headY + headR * 0.02, headR * 0.76);
  bodyRoot.add(visor);

  let weaponPart: THREE.Object3D | undefined;
  let accentPart: THREE.Object3D | undefined;

  if (u.type === 'tank') {
    // Broad Armored Shoulder Pauldrons
    for (const sx of [-1, 1]) {
      const pauldron = new THREE.Mesh(
        new THREE.BoxGeometry(R * 0.44, torsoH * 0.62, R * 0.72),
        whiteMat
      );
      pauldron.position.set(sx * R * 0.62, torsoY + torsoH * 0.18, 0);
      bodyRoot.add(pauldron);
    }

    // Massive Front Hexagonal Golden Energy Riot Shield
    const shieldGroup = new THREE.Group();
    const shieldFrame = new THREE.Mesh(
      new THREE.CylinderGeometry(R * 0.85, R * 0.85, 0.14, 6),
      new THREE.MeshStandardMaterial({
        color: 0xf59e0b,
        emissive: 0xd97706,
        emissiveIntensity: 0.45,
        roughness: 0.25,
        metalness: 0.7,
      })
    );
    shieldFrame.rotation.x = Math.PI / 2;
    const shieldGlass = new THREE.Mesh(
      new THREE.CylinderGeometry(R * 0.68, R * 0.68, 0.17, 6),
      new THREE.MeshBasicMaterial({
        color: 0xfef08a,
        transparent: true,
        opacity: 0.62,
      })
    );
    shieldGlass.rotation.x = Math.PI / 2;
    shieldGroup.add(shieldFrame, shieldGlass);
    shieldGroup.position.set(0, torsoY, R * 0.76);
    bodyRoot.add(shieldGroup);
    weaponPart = shieldGroup;
  } else if (u.type === 'power') {
    // Twin Crimson-Orange Energy Gauntlets & Forward Plasma Blade
    const bladeMat = new THREE.MeshStandardMaterial({
      color: 0xf87171,
      emissive: 0xef4444,
      emissiveIntensity: 0.75,
      roughness: 0.15,
    });
    const armsGroup = new THREE.Group();
    for (const sx of [-1, 1]) {
      const gaunt = new THREE.Mesh(
        new THREE.BoxGeometry(R * 0.36, R * 0.36, R * 0.72),
        bladeMat
      );
      gaunt.position.set(sx * R * 0.62, torsoY, R * 0.34);
      armsGroup.add(gaunt);
    }
    // Signature glowing plasma katana/blade
    const blade = new THREE.Mesh(
      new THREE.BoxGeometry(0.1, 0.16, R * 1.45),
      new THREE.MeshBasicMaterial({ color: 0xfef08a })
    );
    blade.position.set(R * 0.62, torsoY + 0.04, R * 0.95);
    armsGroup.add(blade);
    bodyRoot.add(armsGroup);
    weaponPart = armsGroup;
  } else if (u.type === 'sniper') {
    // Recon Cape/Pack + Long Precision Emerald Railgun Sniper Rifle
    const pack = new THREE.Mesh(
      new THREE.BoxGeometry(R * 0.65, torsoH * 0.85, R * 0.32),
      whiteMat
    );
    pack.position.set(0, torsoY, -R * 0.42);
    bodyRoot.add(pack);

    const rifleGroup = new THREE.Group();
    const stock = new THREE.Mesh(
      new THREE.BoxGeometry(0.16, 0.22, R * 1.4),
      armorMat
    );
    const rail = new THREE.Mesh(
      new THREE.BoxGeometry(0.1, 0.1, R * 2.1),
      new THREE.MeshStandardMaterial({
        color: 0x34d399,
        emissive: 0x10b981,
        emissiveIntensity: 0.8,
        roughness: 0.2,
      })
    );
    rail.position.set(0, 0.06, R * 0.55);
    const scope = new THREE.Mesh(
      new THREE.CylinderGeometry(0.06, 0.06, 0.38, 10),
      whiteMat
    );
    scope.rotation.x = Math.PI / 2;
    scope.position.set(0, 0.18, 0.1);
    rifleGroup.add(stock, rail, scope);
    rifleGroup.position.set(R * 0.38, torsoY + 0.05, R * 0.42);
    bodyRoot.add(rifleGroup);
    weaponPart = rifleGroup;
  } else {
    // TRICKER: Twin Swept-Back Glowing Sky-Blue Hover Wings + Floating Halo Ring
    const wingsGroup = new THREE.Group();
    const wingMat = new THREE.MeshStandardMaterial({
      color: 0x38bdf8,
      emissive: 0x0ea5e9,
      emissiveIntensity: 0.7,
      roughness: 0.2,
      transparent: true,
      opacity: 0.9,
    });
    for (const sx of [-1, 1]) {
      const wing = new THREE.Mesh(
        new THREE.BoxGeometry(R * 1.1, 0.08, R * 0.48),
        wingMat
      );
      wing.position.set(sx * R * 0.72, torsoY + 0.12, -R * 0.35);
      wing.rotation.z = sx * 0.38;
      wing.rotation.y = -sx * 0.32;
      wingsGroup.add(wing);
    }
    bodyRoot.add(wingsGroup);
    accentPart = wingsGroup;
  }

  return { bodyRoot, weaponPart, accentPart };
}

// =============================================================================
// 3. Detailed 3D Architectural Facility Models (Exact Grid-Flush Cuboid Bounds)
// =============================================================================
export interface DetailedFacilityParts {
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

export function buildDetailedFacilityModel(
  type: FacilityType,
  owner: PlayerId | 0,
  isGhost: boolean,
  shrouded: boolean
): DetailedFacilityParts {
  const root = new THREE.Group();
  const spec = FACILITY_SPECS[type];
  const W = spec.spanCols * GRID.cellSize;
  const D = spec.spanRows * GRID.cellSize;

  // Unrevealed Enemy Facility: Stealth Hologram Monolith (Exact footprint, uniform 2.5m height)
  if (shrouded) {
    const shroudH = 2.5;
    const shroudGeo = new THREE.BoxGeometry(W, shroudH, D);
    const shroudMat = new THREE.MeshStandardMaterial({
      color: 0x1e293b,
      emissive: 0x0f172a,
      emissiveIntensity: 0.42,
      roughness: 0.65,
      metalness: 0.3,
    });
    const shroudBox = new THREE.Mesh(shroudGeo, shroudMat);
    shroudBox.position.y = shroudH * 0.5;
    root.add(shroudBox);

    const edges = new THREE.LineSegments(
      new THREE.EdgesGeometry(shroudGeo),
      new THREE.LineBasicMaterial({
        color: 0x94a3b8,
        transparent: true,
        opacity: 0.85,
      })
    );
    edges.position.y = shroudH * 0.5;
    root.add(edges);

    const shroudBeacon = new THREE.Mesh(
      new THREE.OctahedronGeometry(spec.spanCols === 2 ? 0.58 : 0.38, 0),
      new THREE.MeshBasicMaterial({ color: 0x38bdf8, wireframe: true })
    );
    shroudBeacon.position.y = shroudH + 0.58;
    root.add(shroudBeacon);

    return { root, shroudBeacon };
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
    const facadeTex = getBuildingFacadeTexture('hq');

    const baseGeo = new THREE.BoxGeometry(W, baseH, D);
    const baseBox = new THREE.Mesh(
      baseGeo,
      new THREE.MeshStandardMaterial({
        map: facadeTex,
        color: 0x94a3b8,
        roughness: 0.5,
        metalness: 0.4,
        transparent: isGhost,
        opacity: isGhost ? 0.6 : 1,
      })
    );
    baseBox.position.y = baseH * 0.5;
    root.add(baseBox);

    // 4 Armored Corner Buttress Pillars
    const pillarMat = new THREE.MeshStandardMaterial({
      color: 0x0f172a,
      roughness: 0.4,
      metalness: 0.6,
    });
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const pil = new THREE.Mesh(
          new THREE.BoxGeometry(0.52, baseH + 0.25, 0.52),
          pillarMat
        );
        pil.position.set(sx * (W * 0.5 - 0.26), (baseH + 0.25) * 0.5, sz * (D * 0.5 - 0.26));
        root.add(pil);
      }
    }

    // Glowing Team Trim Band
    const band = new THREE.Mesh(
      new THREE.BoxGeometry(W * 1.01, 0.28, D * 1.01),
      new THREE.MeshStandardMaterial({
        color: teamNum,
        emissive: teamNum,
        emissiveIntensity: 0.7,
        roughness: 0.22,
      })
    );
    band.position.y = baseH - 0.2;
    root.add(band);

    // Rotating Golden Energy Reactor Core & Holographic Ring
    const hqCoreOrb = new THREE.Mesh(
      new THREE.OctahedronGeometry(0.95, 2),
      new THREE.MeshStandardMaterial({
        color: 0xfef08a,
        emissive: teamNum,
        emissiveIntensity: 0.95,
        roughness: 0.14,
      })
    );
    hqCoreOrb.position.y = baseH + 0.68;
    root.add(hqCoreOrb);

    const hqRing = new THREE.Mesh(
      new THREE.TorusGeometry(1.5, 0.11, 10, 32),
      new THREE.MeshBasicMaterial({ color: teamNum })
    );
    hqRing.rotation.x = Math.PI / 2;
    hqRing.position.y = baseH + 0.68;
    root.add(hqRing);

    return { root, hqCoreOrb, hqRing };
  }

  if (type === 'block' || type === 'tower') {
    const isTower = type === 'tower';
    const sideTex = getBuildingFacadeTexture(isTower ? 'tower' : 'block');
    const roofTex = getRooftopTexture(isTower ? 'tower' : 'block');

    const sideMat = new THREE.MeshStandardMaterial({
      map: sideTex,
      color: isTower ? 0xbfe6ff : 0xe2e8f0,
      roughness: 0.58,
      metalness: 0.24,
      transparent: isGhost,
      opacity: isGhost ? 0.6 : 1,
    });
    const roofMat = new THREE.MeshStandardMaterial({
      map: roofTex,
      roughness: 0.55,
      metalness: 0.2,
      transparent: isGhost,
      opacity: isGhost ? 0.6 : 1,
    });

    const boxGeo = new THREE.BoxGeometry(W, H, D);
    const box = new THREE.Mesh(boxGeo, [
      sideMat,
      sideMat,
      roofMat,
      sideMat,
      sideMat,
      sideMat,
    ]);
    box.position.y = H * 0.5;
    root.add(box);

    // Rooftop low parapet curb (visual architectural detail, sits flush on roof edge)
    const curbMat = new THREE.MeshStandardMaterial({
      color: isTower ? 0x38bdf8 : 0x94a3b8,
      emissive: isTower ? 0x0284c7 : 0x000000,
      emissiveIntensity: isTower ? 0.35 : 0,
      roughness: 0.45,
    });
    const curbH = 0.14;
    const curbT = 0.12;
    const northCurb = new THREE.Mesh(new THREE.BoxGeometry(W, curbH, curbT), curbMat);
    northCurb.position.set(0, H + curbH * 0.5, -D * 0.5 + curbT * 0.5);
    const southCurb = northCurb.clone();
    southCurb.position.z = D * 0.5 - curbT * 0.5;
    const eastCurb = new THREE.Mesh(new THREE.BoxGeometry(curbT, curbH, D), curbMat);
    eastCurb.position.set(W * 0.5 - curbT * 0.5, H + curbH * 0.5, 0);
    const westCurb = eastCurb.clone();
    westCurb.position.x = -W * 0.5 + curbT * 0.5;
    root.add(northCurb, southCurb, eastCurb, westCurb);

    // Side metallic climbing ladder rungs (signals climbable rooftop!)
    const rungMat = new THREE.MeshStandardMaterial({
      color: 0xfef08a,
      emissive: 0xca8a04,
      emissiveIntensity: 0.3,
      roughness: 0.3,
    });
    for (let ry = 0.35; ry < H; ry += 0.45) {
      const rung = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.07, 0.08), rungMat);
      rung.position.set(0, ry, D * 0.5 + 0.03);
      root.add(rung);
    }

    return { root };
  }

  if (type === 'bumper') {
    const frontThick = 0.18;
    const bodyD = D - frontThick;

    const backMat = new THREE.MeshStandardMaterial({
      color: 0x27272a,
      roughness: 0.8,
      metalness: 0.32,
      transparent: isGhost,
      opacity: isGhost ? 0.55 : 1,
    });
    const bodyMesh = new THREE.Mesh(new THREE.BoxGeometry(W, H, bodyD), backMat);
    bodyMesh.position.set(0, H * 0.5, -frontThick * 0.5);
    root.add(bodyMesh);

    const frontMat = new THREE.MeshStandardMaterial({
      color: 0x00ffa3,
      emissive: 0x00ffa3,
      emissiveIntensity: 0.72,
      roughness: 0.2,
      transparent: isGhost,
      opacity: isGhost ? 0.72 : 1,
    });
    const frontMesh = new THREE.Mesh(
      new THREE.BoxGeometry(W, H, frontThick),
      frontMat
    );
    frontMesh.position.set(0, H * 0.5, bodyD * 0.5);
    root.add(frontMesh);

    // Kinetic Coil Bars across front reflection face
    const coilMat = new THREE.MeshStandardMaterial({
      color: 0xecfdf5,
      emissive: 0x34d399,
      emissiveIntensity: 0.5,
      roughness: 0.2,
    });
    for (let cy = 0.8; cy < H - 0.4; cy += 1.0) {
      const bar = new THREE.Mesh(new THREE.BoxGeometry(W * 0.86, 0.14, 0.12), coilMat);
      bar.position.set(0, cy, bodyD * 0.5 + frontThick * 0.45);
      root.add(bar);
    }

    const roofArrowGeo = new THREE.ConeGeometry(0.42, 0.72, 3);
    roofArrowGeo.rotateX(Math.PI / 2);
    const roofArrow = new THREE.Mesh(
      roofArrowGeo,
      new THREE.MeshBasicMaterial({ color: 0x00ffa3 })
    );
    roofArrow.position.set(0, H + 0.08, 0.25);
    root.add(roofArrow);

    return { root, bumperFrontMat: frontMat };
  }

  if (type === 'springtrap') {
    const baseH = H * 0.52;
    const baseMesh = new THREE.Mesh(
      new THREE.BoxGeometry(W, baseH, D),
      new THREE.MeshStandardMaterial({
        color: 0x27272a,
        roughness: 0.55,
        metalness: 0.45,
        transparent: isGhost,
        opacity: isGhost ? 0.55 : 1,
      })
    );
    baseMesh.position.y = baseH * 0.5;
    root.add(baseMesh);

    const topPlate = new THREE.Group();
    const springPlate = new THREE.Mesh(
      new THREE.BoxGeometry(W * 0.88, H * 0.44, D * 0.88),
      new THREE.MeshStandardMaterial({
        color: 0xe11d48,
        emissive: 0xf43f5e,
        emissiveIntensity: 0.55,
        roughness: 0.25,
        transparent: isGhost,
        opacity: isGhost ? 0.65 : 1,
      })
    );
    springPlate.position.y = baseH + H * 0.22;
    topPlate.add(springPlate);

    const arrowGeo = new THREE.ConeGeometry(0.45, 0.72, 3);
    arrowGeo.rotateX(Math.PI / 2);
    const arrowMesh = new THREE.Mesh(
      arrowGeo,
      new THREE.MeshBasicMaterial({ color: 0xfef08a })
    );
    arrowMesh.position.set(0, H + 0.08, 0.22);
    topPlate.add(arrowMesh);

    root.add(topPlate);
    return { root, topPlate };
  }

  if (type === 'accel') {
    const boxGeo = new THREE.BoxGeometry(W, H, D);
    const plate = new THREE.Mesh(
      boxGeo,
      new THREE.MeshStandardMaterial({
        color: 0x1e293b,
        roughness: 0.48,
        metalness: 0.4,
        transparent: isGhost,
        opacity: isGhost ? 0.55 : 1,
      })
    );
    plate.position.y = H * 0.5;
    root.add(plate);

    // Side booster guide rails
    const railMat = new THREE.MeshStandardMaterial({
      color: 0xfacc15,
      emissive: 0xca8a04,
      emissiveIntensity: 0.35,
    });
    for (const sx of [-1, 1]) {
      const rail = new THREE.Mesh(new THREE.BoxGeometry(0.14, H + 0.08, D), railMat);
      rail.position.set(sx * (W * 0.5 - 0.07), (H + 0.08) * 0.5, 0);
      root.add(rail);
    }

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
        opacity: isGhost ? 0.65 : 0.94,
        side: THREE.DoubleSide,
      });
      const cMesh = new THREE.Mesh(chevGeo, cMat);
      cMesh.position.set(0, H + 0.02, -0.64 + i * 0.64);
      root.add(cMesh);
      chevrons.push(cMesh);
    }

    return { root, chevrons };
  }

  if (type === 'jumppad') {
    const baseH = H * 0.62;
    const baseMesh = new THREE.Mesh(
      new THREE.BoxGeometry(W, baseH, D),
      new THREE.MeshStandardMaterial({
        map: getHazardTexture(),
        roughness: 0.6,
        transparent: isGhost,
        opacity: isGhost ? 0.55 : 1,
      })
    );
    baseMesh.position.y = baseH * 0.5;
    root.add(baseMesh);

    const topPlate = new THREE.Group();
    const topSlab = new THREE.Mesh(
      new THREE.BoxGeometry(W * 0.9, H * 0.38, D * 0.9),
      new THREE.MeshStandardMaterial({
        color: 0x0ea5e9,
        emissive: 0x38bdf8,
        emissiveIntensity: 0.6,
        roughness: 0.22,
        transparent: isGhost,
        opacity: isGhost ? 0.68 : 1,
      })
    );
    topSlab.position.y = baseH + H * 0.19;
    topPlate.add(topSlab);

    const upCone = new THREE.Mesh(
      new THREE.ConeGeometry(0.38, 0.58, 16),
      new THREE.MeshBasicMaterial({
        color: 0x7dd3fc,
        transparent: true,
        opacity: isGhost ? 0.55 : 0.88,
      })
    );
    upCone.position.y = H + 0.44;
    topPlate.add(upCone);

    root.add(topPlate);
    return { root, topPlate };
  }

  // Spike Trap Block: Hazard base + Crimson armored core + Metallic pyramid spikes
  const spikeCoreMat = new THREE.MeshStandardMaterial({
    color: 0xdc2626,
    emissive: 0xef4444,
    emissiveIntensity: 0.42,
    roughness: 0.35,
    metalness: 0.35,
    transparent: isGhost,
    opacity: isGhost ? 0.6 : 1,
  });
  const cubeGeo = new THREE.BoxGeometry(W, H, D);
  const cube = new THREE.Mesh(cubeGeo, spikeCoreMat);
  cube.position.y = H * 0.5;
  root.add(cube);

  const hazardTrim = new THREE.Mesh(
    new THREE.BoxGeometry(W * 1.01, 0.32, D * 1.01),
    new THREE.MeshStandardMaterial({ map: getHazardTexture(), roughness: 0.55 })
  );
  hazardTrim.position.y = 0.16;
  root.add(hazardTrim);

  const roofConeMat = new THREE.MeshStandardMaterial({
    color: 0xfca5a5,
    emissive: 0xf87171,
    emissiveIntensity: 0.38,
    roughness: 0.22,
    metalness: 0.55,
    transparent: isGhost,
    opacity: isGhost ? 0.6 : 1,
  });
  const coneGeo = new THREE.ConeGeometry(0.26, 0.5, 4);
  for (const [ox, oz] of [
    [-0.55, -0.55],
    [0.55, -0.55],
    [-0.55, 0.55],
    [0.55, 0.55],
  ]) {
    const c = new THREE.Mesh(coneGeo, roofConeMat);
    c.position.set(ox, H + 0.22, oz);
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

  return { root, spikeCoreMat, crackWire };
}
