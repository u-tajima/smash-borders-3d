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
  return getOrCreateTexture('sky_dome_v2', 1024, 512, (ctx, w, h) => {
    // Crisp anime daylight-blue sky gradient (Mikado City / Smash Borders vibe)
    const grad = ctx.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0.0, '#1e40af');
    grad.addColorStop(0.24, '#0ea5e9');
    grad.addColorStop(0.45, '#bae6fd');
    grad.addColorStop(0.51, '#f0f9ff');
    grad.addColorStop(0.56, '#64748b');
    grad.addColorStop(1.0, '#1e293b');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);

    // Bright stylized anime cumulus clouds
    ctx.fillStyle = 'rgba(255, 255, 255, 0.86)';
    for (let i = 0; i < 26; i++) {
      const cx = (i * 137) % w;
      const cy = h * (0.26 + ((i * 53) % 16) * 0.011);
      const rw = 38 + ((i * 29) % 48);
      const rh = 11 + ((i * 17) % 10);
      ctx.beginPath();
      ctx.ellipse(cx, cy, rw, rh, 0, 0, Math.PI * 2);
      ctx.ellipse(cx - rw * 0.45, cy + 3, rw * 0.6, rh * 0.78, 0, 0, Math.PI * 2);
      ctx.ellipse(cx + rw * 0.42, cy + 2, rw * 0.56, rh * 0.72, 0, 0, Math.PI * 2);
      ctx.fill();
    }

    // Distant blue-green mountain silhouette
    ctx.fillStyle = '#47657a';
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

export function getArenaTileTexture(
  even: boolean,
  half: 'p1' | 'p2' = 'p1'
): THREE.CanvasTexture {
  return getOrCreateTexture(
    `arena_tile_${half}_${even ? 'e' : 'o'}`,
    256,
    256,
    (ctx, w, h) => {
      if (half === 'p1') {
        ctx.fillStyle = even ? '#24354f' : '#2b3f5e';
      } else {
        ctx.fillStyle = even ? '#362b40' : '#40324c';
      }
      ctx.fillRect(0, 0, w, h);

      // Clean architectural concrete paver edge
      ctx.strokeStyle =
        half === 'p1'
          ? 'rgba(56, 189, 248, 0.24)'
          : 'rgba(251, 146, 60, 0.24)';
      ctx.lineWidth = 4;
      ctx.strokeRect(4, 4, w - 8, h - 8);

      // Subtle inner tactical crosshair
      ctx.strokeStyle = 'rgba(226, 232, 240, 0.1)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(w * 0.5, 22);
      ctx.lineTo(w * 0.5, h - 22);
      ctx.moveTo(22, h * 0.5);
      ctx.lineTo(w - 22, h * 0.5);
      ctx.stroke();

      // Corner bolts
      ctx.fillStyle =
        half === 'p1'
          ? 'rgba(125, 211, 252, 0.34)'
          : 'rgba(253, 186, 116, 0.34)';
      for (const [bx, by] of [
        [18, 18],
        [w - 18, 18],
        [18, h - 18],
        [w - 18, h - 18],
      ]) {
        ctx.fillRect(bx - 3, by - 3, 6, 6);
      }
    }
  );
}

function getBuildingFacadeTexture(
  variant: 'block' | 'tower' | 'hq' | 'city'
): THREE.CanvasTexture {
  return getOrCreateTexture(`facade_v2_${variant}`, 256, 256, (ctx, w, h) => {
    const baseCol =
      variant === 'hq'
        ? '#1e293b'
        : variant === 'tower'
        ? '#263a52'
        : variant === 'city'
        ? '#cbd5e1'
        : '#d8e2ee';
    const trimCol =
      variant === 'hq'
        ? '#334155'
        : variant === 'tower'
        ? '#38bdf8'
        : variant === 'city'
        ? '#94a3b8'
        : '#94a3b8';

    ctx.fillStyle = baseCol;
    ctx.fillRect(0, 0, w, h);

    // Architectural floor bands
    ctx.fillStyle = trimCol;
    const bandH = variant === 'tower' ? 8 : 12;
    for (let y = 0; y < h; y += 64) {
      ctx.fillRect(0, y, w, bandH);
    }

    // Reflective glass windows
    const cols = variant === 'tower' ? 3 : 4;
    const rows = 4;
    const padX = 14;
    const padY = 18;
    const cellW = (w - padX * 2) / cols;
    const cellH = h / rows;

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const wx = padX + c * cellW + 5;
        const wy = r * cellH + padY;
        const ww = cellW - 10;
        const wh = cellH - 28;

        const isLit = (r * 7 + c * 3) % 4 === 0;
        const winGrad = ctx.createLinearGradient(wx, wy, wx, wy + wh);
        if (variant === 'hq') {
          winGrad.addColorStop(0, '#38bdf8');
          winGrad.addColorStop(1, '#0f172a');
        } else if (variant === 'tower') {
          winGrad.addColorStop(0, '#7dd3fc');
          winGrad.addColorStop(1, '#0369a1');
        } else if (isLit) {
          winGrad.addColorStop(0, '#e0f2fe');
          winGrad.addColorStop(1, '#38bdf8');
        } else {
          winGrad.addColorStop(0, '#3b82f6');
          winGrad.addColorStop(1, '#1e3a5f');
        }
        ctx.fillStyle = winGrad;
        ctx.fillRect(wx, wy, ww, wh);

        // Crisp sky reflection highlight
        ctx.fillStyle = 'rgba(255, 255, 255, 0.34)';
        ctx.fillRect(wx + 2, wy + 2, ww * 0.36, wh - 4);
      }
    }
  });
}

function getRooftopTexture(variant: 'block' | 'tower'): THREE.CanvasTexture {
  return getOrCreateTexture(`rooftop_v2_${variant}`, 256, 256, (ctx, w, h) => {
    ctx.fillStyle = variant === 'tower' ? '#0f2942' : '#475569';
    ctx.fillRect(0, 0, w, h);

    // Outer parapet accent
    ctx.strokeStyle = variant === 'tower' ? '#38bdf8' : '#e2e8f0';
    ctx.lineWidth = 14;
    ctx.strokeRect(8, 8, w - 16, h - 16);

    // Helipad / Sniper landing circle
    ctx.strokeStyle = variant === 'tower' ? '#7dd3fc' : '#fde047';
    ctx.lineWidth = 7;
    ctx.beginPath();
    ctx.arc(w * 0.5, h * 0.5, w * 0.29, 0, Math.PI * 2);
    ctx.stroke();

    if (variant === 'tower') {
      // Sniper scope reticle on tower roof
      ctx.strokeStyle = '#34d399';
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.moveTo(w * 0.25, h * 0.5);
      ctx.lineTo(w * 0.75, h * 0.5);
      ctx.moveTo(w * 0.5, h * 0.25);
      ctx.lineTo(w * 0.5, h * 0.75);
      ctx.stroke();
    } else {
      // Bold "H" helipad emblem on climbable block roof
      ctx.strokeStyle = '#fef08a';
      ctx.lineWidth = 10;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(w * 0.38, h * 0.34);
      ctx.lineTo(w * 0.38, h * 0.66);
      ctx.moveTo(w * 0.62, h * 0.34);
      ctx.lineTo(w * 0.62, h * 0.66);
      ctx.moveTo(w * 0.38, h * 0.5);
      ctx.lineTo(w * 0.62, h * 0.5);
      ctx.stroke();
    }
  });
}

function getHazardTexture(): THREE.CanvasTexture {
  return getOrCreateTexture('hazard_stripes_v2', 128, 128, (ctx, w, h) => {
    ctx.fillStyle = '#18181b';
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = '#facc15';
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

function getQuestionSpriteTexture(): THREE.CanvasTexture {
  return getOrCreateTexture('question_holo_v2', 128, 128, (ctx, w, h) => {
    ctx.clearRect(0, 0, w, h);
    // Glowing cyan hex badge
    ctx.fillStyle = 'rgba(15, 23, 42, 0.88)';
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.arc(w * 0.5, h * 0.5, w * 0.4, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // Crisp "?" mark
    ctx.fillStyle = '#e0f2fe';
    ctx.font = '900 72px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('?', w * 0.5, h * 0.54);
  });
}

// =============================================================================
// 1. Surrounding Daylight Japanese City Skyline & Sky Dome Environment
// =============================================================================
export function buildCityEnvironment(scene: THREE.Scene): void {
  const skyDome = new THREE.Mesh(
    new THREE.SphereGeometry(136, 32, 20),
    new THREE.MeshBasicMaterial({
      map: getSkyDomeTexture(),
      side: THREE.BackSide,
      fog: false,
    })
  );
  scene.add(skyDome);

  // Sunlit urban park turf around the city
  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(250, 250),
    new THREE.MeshStandardMaterial({
      color: 0x3b6e52,
      roughness: 0.9,
      metalness: 0.04,
    })
  );
  ground.rotation.x = -Math.PI / 2;
  ground.position.y = -0.68;
  scene.add(ground);

  // Clean concrete urban plaza border surrounding the 10x12 Arena
  const plaza = new THREE.Mesh(
    new THREE.PlaneGeometry(GRID.boardWidth + 16, GRID.boardDepth + 16),
    new THREE.MeshStandardMaterial({
      color: 0x475569,
      roughness: 0.82,
    })
  );
  plaza.rotation.x = -Math.PI / 2;
  plaza.position.y = -0.62;
  scene.add(plaza);

  // Scenic sparkling blue river canal along northern horizon
  const river = new THREE.Mesh(
    new THREE.PlaneGeometry(250, 15),
    new THREE.MeshStandardMaterial({
      color: 0x38bdf8,
      emissive: 0x0284c7,
      emissiveIntensity: 0.24,
      roughness: 0.18,
      metalness: 0.45,
    })
  );
  river.rotation.x = -Math.PI / 2;
  river.position.set(0, -0.56, -36);
  scene.add(river);

  // Bright daylight architectural skyline buildings
  const cityTex = getBuildingFacadeTexture('city');
  const cityMatLight = new THREE.MeshStandardMaterial({
    map: cityTex,
    color: 0xf1f5f9,
    roughness: 0.62,
  });
  const cityMatWarm = new THREE.MeshStandardMaterial({
    map: cityTex,
    color: 0xe2e8f0,
    roughness: 0.68,
  });

  const ringRadiusMin = Math.max(GRID.halfWidth, GRID.halfDepth) + 25;
  for (let i = 0; i < 42; i++) {
    const ang = (i / 42) * Math.PI * 2 + (i % 2) * 0.06;
    const dist = ringRadiusMin + ((i * 19) % 26);
    const bx = Math.cos(ang) * dist;
    const bz = Math.sin(ang) * dist;

    if (bz > -45 && bz < -27) continue;

    const bw = 4.2 + ((i * 13) % 5);
    const bd = 4.2 + ((i * 17) % 5);
    const bh = 5.2 + ((i * 17) % 10);

    const bMesh = new THREE.Mesh(
      new THREE.BoxGeometry(bw, bh, bd),
      i % 2 === 0 ? cityMatLight : cityMatWarm
    );
    bMesh.position.set(bx, bh * 0.5 - 0.65, bz);
    scene.add(bMesh);
  }
}

// =============================================================================
// 2. Heroic Sci-Fi Tactical Agent Character Models (TANK / POWER / SNIPER / TRICKER)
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

  const roleAccentHex =
    u.type === 'tank'
      ? 0xf59e0b
      : u.type === 'power'
      ? 0xef4444
      : u.type === 'sniper'
      ? 0x10b981
      : 0x38bdf8;

  const darkArmorMat = new THREE.MeshStandardMaterial({
    color: 0x162033,
    roughness: 0.36,
    metalness: 0.62,
  });
  const slateArmorMat = new THREE.MeshStandardMaterial({
    color: 0x334155,
    roughness: 0.42,
    metalness: 0.48,
  });
  const whiteTrimMat = new THREE.MeshStandardMaterial({
    color: 0xf1f5f9,
    roughness: 0.28,
    metalness: 0.35,
  });
  const teamMat = new THREE.MeshStandardMaterial({
    color: teamCol,
    emissive: teamCol,
    emissiveIntensity: 0.38,
    roughness: 0.24,
    metalness: 0.48,
  });
  const roleGlowMat = new THREE.MeshStandardMaterial({
    color: roleAccentHex,
    emissive: roleAccentHex,
    emissiveIntensity: 0.78,
    roughness: 0.16,
    metalness: 0.3,
  });

  // 1. Sleek Glowing Pedestal Ring (crisp team readability on ground & rooftops)
  const baseOuter = new THREE.Mesh(
    new THREE.CylinderGeometry(R * 0.84, R * 0.92, 0.08, 24),
    darkArmorMat
  );
  baseOuter.position.y = 0.04;
  bodyRoot.add(baseOuter);

  const baseRing = new THREE.Mesh(
    new THREE.TorusGeometry(R * 0.86, 0.045, 8, 24),
    teamMat
  );
  baseRing.rotation.x = Math.PI / 2;
  baseRing.position.y = 0.075;
  bodyRoot.add(baseRing);

  // 2. Dynamic Athletic Combat Stance Legs (thigh + knee guard + greave boot)
  const legH = H * 0.38;
  const hipY = 0.08 + legH;
  for (const sx of [-1, 1]) {
    const legGroup = new THREE.Group();
    legGroup.position.set(sx * R * 0.27, 0.08, sx === 1 ? 0.04 : -0.04);
    legGroup.rotation.z = -sx * 0.08;

    const boot = new THREE.Mesh(
      new THREE.BoxGeometry(R * 0.26, legH * 0.38, R * 0.36),
      darkArmorMat
    );
    boot.position.set(0, legH * 0.19, 0.04);

    const shin = new THREE.Mesh(
      new THREE.CylinderGeometry(R * 0.15, R * 0.13, legH * 0.5, 8),
      whiteTrimMat
    );
    shin.position.set(0, legH * 0.46, 0);

    const knee = new THREE.Mesh(
      new THREE.BoxGeometry(R * 0.22, R * 0.18, R * 0.22),
      teamMat
    );
    knee.position.set(0, legH * 0.62, R * 0.1);

    const thigh = new THREE.Mesh(
      new THREE.CylinderGeometry(R * 0.17, R * 0.14, legH * 0.44, 8),
      slateArmorMat
    );
    thigh.position.set(0, legH * 0.82, 0);

    legGroup.add(boot, shin, knee, thigh);
    bodyRoot.add(legGroup);
  }

  // 3. Layered V-Tapered Tactical Jacket Torso + Glowing Spine Core (Awesome from behind in TPS!)
  const waist = new THREE.Mesh(
    new THREE.CylinderGeometry(R * 0.34, R * 0.4, H * 0.11, 8),
    darkArmorMat
  );
  waist.position.y = hipY + H * 0.04;
  bodyRoot.add(waist);

  const belt = new THREE.Mesh(
    new THREE.BoxGeometry(R * 0.78, H * 0.06, R * 0.54),
    teamMat
  );
  belt.position.y = hipY + H * 0.02;
  bodyRoot.add(belt);

  const torsoH = H * 0.31;
  const torsoY = hipY + H * 0.08 + torsoH * 0.5;

  // V-shaped upper chest chassis
  const upperTorso = new THREE.Mesh(
    new THREE.CylinderGeometry(R * 0.56, R * 0.38, torsoH, 6),
    darkArmorMat
  );
  upperTorso.scale.set(1.0, 1.0, 0.68);
  upperTorso.position.y = torsoY;
  bodyRoot.add(upperTorso);

  // Layered white & team armor chest plate
  const chestPlate = new THREE.Mesh(
    new THREE.BoxGeometry(R * 0.86, torsoH * 0.64, R * 0.58),
    whiteTrimMat
  );
  chestPlate.position.set(0, torsoY + torsoH * 0.1, 0.02);
  bodyRoot.add(chestPlate);

  // Glowing Front Chest Core + Glowing Back Spine Reactor (Heroic TPS view!)
  const chestCore = new THREE.Mesh(
    new THREE.OctahedronGeometry(R * 0.17, 0),
    roleGlowMat
  );
  chestCore.position.set(0, torsoY + torsoH * 0.12, R * 0.34);
  bodyRoot.add(chestCore);

  const spinePlate = new THREE.Mesh(
    new THREE.BoxGeometry(R * 0.34, torsoH * 0.78, R * 0.16),
    teamMat
  );
  spinePlate.position.set(0, torsoY + torsoH * 0.06, -R * 0.32);
  bodyRoot.add(spinePlate);

  const spineGlow = new THREE.Mesh(
    new THREE.BoxGeometry(R * 0.12, torsoH * 0.62, R * 0.12),
    roleGlowMat
  );
  spineGlow.position.set(0, torsoY + torsoH * 0.08, -R * 0.38);
  bodyRoot.add(spineGlow);

  // High armored tactical collar
  const collar = new THREE.Mesh(
    new THREE.CylinderGeometry(R * 0.34, R * 0.42, H * 0.08, 8),
    teamMat
  );
  collar.position.y = torsoY + torsoH * 0.54;
  bodyRoot.add(collar);

  // 4. Articulated Arms (shoulders + forearms)
  for (const sx of [-1, 1]) {
    const shBall = new THREE.Mesh(
      new THREE.OctahedronGeometry(R * 0.22, 1),
      teamMat
    );
    shBall.position.set(sx * R * 0.56, torsoY + torsoH * 0.28, 0);
    bodyRoot.add(shBall);

    const forearm = new THREE.Mesh(
      new THREE.BoxGeometry(R * 0.22, torsoH * 0.58, R * 0.24),
      slateArmorMat
    );
    forearm.position.set(sx * R * 0.62, torsoY - torsoH * 0.08, R * 0.12);
    forearm.rotation.x = -0.38;
    bodyRoot.add(forearm);
  }

  // 5. Sleek Angular Anime Tactical Helmet (NOT a plain sphere!)
  const headR = R * 0.34;
  const headY = torsoY + torsoH * 0.54 + headR * 1.05;
  const headGroup = new THREE.Group();
  headGroup.position.y = headY;

  const skull = new THREE.Mesh(
    new THREE.OctahedronGeometry(headR, 2),
    whiteTrimMat
  );
  skull.scale.set(0.92, 1.02, 1.08);
  headGroup.add(skull);

  // Swept armored helmet crown + back spoiler
  const crown = new THREE.Mesh(
    new THREE.BoxGeometry(headR * 1.55, headR * 0.72, headR * 1.85),
    teamMat
  );
  crown.position.set(0, headR * 0.42, -headR * 0.08);
  crown.rotation.x = -0.14;
  headGroup.add(crown);

  // Center helmet blade crest
  const crest = new THREE.Mesh(
    new THREE.BoxGeometry(headR * 0.22, headR * 0.62, headR * 1.65),
    roleGlowMat
  );
  crest.position.set(0, headR * 0.85, -headR * 0.1);
  crest.rotation.x = -0.22;
  headGroup.add(crest);

  // Glowing wrap-around cyber visor
  const visor = new THREE.Mesh(
    new THREE.BoxGeometry(headR * 1.62, headR * 0.42, headR * 0.92),
    roleGlowMat
  );
  visor.position.set(0, headR * 0.04, headR * 0.52);
  headGroup.add(visor);

  // Swept side ear-fins / tactical comms antennas
  for (const sx of [-1, 1]) {
    const fin = new THREE.Mesh(
      new THREE.BoxGeometry(headR * 0.16, headR * 0.52, headR * 0.85),
      darkArmorMat
    );
    fin.position.set(sx * headR * 0.96, headR * 0.24, -headR * 0.24);
    fin.rotation.x = 0.42;
    fin.rotation.z = -sx * 0.22;
    headGroup.add(fin);
  }

  bodyRoot.add(headGroup);

  // 6. Iconic Role Gear & Heroic Silhouettes
  let weaponPart: THREE.Object3D | undefined;
  let accentPart: THREE.Object3D | undefined;

  if (u.type === 'tank') {
    // Broad Layered Fortress Pauldrons + Dual Heavy Back Thrusters
    for (const sx of [-1, 1]) {
      const pauldron = new THREE.Mesh(
        new THREE.BoxGeometry(R * 0.52, torsoH * 0.76, R * 0.86),
        whiteTrimMat
      );
      pauldron.position.set(sx * R * 0.7, torsoY + torsoH * 0.22, 0);
      pauldron.rotation.z = -sx * 0.18;
      bodyRoot.add(pauldron);

      const pTrim = new THREE.Mesh(
        new THREE.BoxGeometry(R * 0.56, torsoH * 0.16, R * 0.9),
        roleGlowMat
      );
      pTrim.position.set(sx * R * 0.7, torsoY + torsoH * 0.46, 0);
      pTrim.rotation.z = -sx * 0.18;
      bodyRoot.add(pTrim);

      const thruster = new THREE.Mesh(
        new THREE.CylinderGeometry(R * 0.16, R * 0.22, torsoH * 0.65, 8),
        darkArmorMat
      );
      thruster.position.set(sx * R * 0.34, torsoY + torsoH * 0.08, -R * 0.46);
      thruster.rotation.x = 0.25;
      bodyRoot.add(thruster);
    }

    // Massive Layered Hexagonal Golden Aegis Riot Shield
    const shieldGroup = new THREE.Group();
    const shieldRim = new THREE.Mesh(
      new THREE.CylinderGeometry(R * 0.96, R * 0.96, 0.16, 6),
      new THREE.MeshStandardMaterial({
        color: 0xf59e0b,
        emissive: 0xd97706,
        emissiveIntensity: 0.55,
        roughness: 0.22,
        metalness: 0.75,
      })
    );
    shieldRim.rotation.x = Math.PI / 2;

    const shieldGlass = new THREE.Mesh(
      new THREE.CylinderGeometry(R * 0.76, R * 0.76, 0.2, 6),
      new THREE.MeshBasicMaterial({
        color: 0xfef08a,
        transparent: true,
        opacity: 0.68,
      })
    );
    shieldGlass.rotation.x = Math.PI / 2;

    const shieldBoss = new THREE.Mesh(
      new THREE.OctahedronGeometry(R * 0.26, 0),
      teamMat
    );
    shieldBoss.position.z = 0.12;

    shieldGroup.add(shieldRim, shieldGlass, shieldBoss);
    shieldGroup.position.set(-R * 0.12, torsoY, R * 0.82);
    bodyRoot.add(shieldGroup);
    weaponPart = shieldGroup;
  } else if (u.type === 'power') {
    // Flowing Twin-Tail Energy Scarf (Looks heroic from TPS behind!) + Plasma Katana
    const scarfGroup = new THREE.Group();
    scarfGroup.position.set(0, torsoY + torsoH * 0.4, -R * 0.36);
    for (const sx of [-1, 1]) {
      const tail = new THREE.Mesh(
        new THREE.BoxGeometry(R * 0.26, 0.07, R * 1.15),
        roleGlowMat
      );
      tail.position.set(sx * R * 0.24, -0.1, -R * 0.48);
      tail.rotation.x = -0.35;
      tail.rotation.y = sx * 0.22;
      scarfGroup.add(tail);
    }
    bodyRoot.add(scarfGroup);
    accentPart = scarfGroup;

    // Crimson Energy Gauntlets + Long Curved Glowing Plasma Blade
    const armsGroup = new THREE.Group();
    for (const sx of [-1, 1]) {
      const gaunt = new THREE.Mesh(
        new THREE.BoxGeometry(R * 0.36, R * 0.34, R * 0.72),
        roleGlowMat
      );
      gaunt.position.set(sx * R * 0.64, torsoY, R * 0.36);
      armsGroup.add(gaunt);
    }

    const bladeGroup = new THREE.Group();
    bladeGroup.position.set(R * 0.66, torsoY + 0.06, R * 0.62);
    bladeGroup.rotation.y = -0.12;
    const hilt = new THREE.Mesh(
      new THREE.BoxGeometry(0.14, 0.36, 0.16),
      darkArmorMat
    );
    const bladeCore = new THREE.Mesh(
      new THREE.BoxGeometry(0.08, 0.2, R * 1.85),
      new THREE.MeshBasicMaterial({ color: 0xfef08a })
    );
    bladeCore.position.z = R * 0.92;
    const bladeEdge = new THREE.Mesh(
      new THREE.BoxGeometry(0.12, 0.26, R * 1.7),
      new THREE.MeshBasicMaterial({
        color: 0xf87171,
        transparent: true,
        opacity: 0.65,
      })
    );
    bladeEdge.position.z = R * 0.88;
    bladeGroup.add(hilt, bladeCore, bladeEdge);
    armsGroup.add(bladeGroup);
    bodyRoot.add(armsGroup);
    weaponPart = armsGroup;
  } else if (u.type === 'sniper') {
    // Asymmetric Recon Cloak + Sensor Pack w/ Tall Whip Antenna + Sleek Railgun Rifle
    const cloakGroup = new THREE.Group();
    const cloak = new THREE.Mesh(
      new THREE.BoxGeometry(R * 0.78, torsoH * 1.15, 0.09),
      slateArmorMat
    );
    cloak.position.set(-R * 0.22, torsoY - 0.04, -R * 0.44);
    cloak.rotation.x = 0.22;
    cloak.rotation.z = 0.14;

    const cloakTrim = new THREE.Mesh(
      new THREE.BoxGeometry(R * 0.8, 0.1, 0.11),
      roleGlowMat
    );
    cloakTrim.position.set(-R * 0.22, torsoY - torsoH * 0.52, -R * 0.54);
    cloakTrim.rotation.z = 0.14;

    const pack = new THREE.Mesh(
      new THREE.BoxGeometry(R * 0.44, torsoH * 0.72, R * 0.3),
      whiteTrimMat
    );
    pack.position.set(R * 0.22, torsoY + 0.04, -R * 0.42);

    const antenna = new THREE.Mesh(
      new THREE.CylinderGeometry(0.025, 0.04, H * 0.48, 6),
      roleGlowMat
    );
    antenna.position.set(R * 0.34, torsoY + torsoH * 0.62, -R * 0.45);
    cloakGroup.add(cloak, cloakTrim, pack, antenna);
    bodyRoot.add(cloakGroup);
    accentPart = cloakGroup;

    const rifleGroup = new THREE.Group();
    const stock = new THREE.Mesh(
      new THREE.BoxGeometry(0.16, 0.24, R * 1.45),
      darkArmorMat
    );
    const upperRail = new THREE.Mesh(
      new THREE.BoxGeometry(0.09, 0.07, R * 2.45),
      roleGlowMat
    );
    upperRail.position.set(0, 0.09, R * 0.72);
    const lowerRail = new THREE.Mesh(
      new THREE.BoxGeometry(0.09, 0.06, R * 2.15),
      whiteTrimMat
    );
    lowerRail.position.set(0, -0.02, R * 0.6);
    const scope = new THREE.Mesh(
      new THREE.CylinderGeometry(0.065, 0.065, 0.44, 10),
      teamMat
    );
    scope.rotation.x = Math.PI / 2;
    scope.position.set(0, 0.2, 0.15);
    rifleGroup.add(stock, upperRail, lowerRail, scope);
    rifleGroup.position.set(R * 0.42, torsoY + 0.06, R * 0.48);
    bodyRoot.add(rifleGroup);
    weaponPart = rifleGroup;
  } else {
    // TRICKER: Multi-Layered 6-Blade Holographic Cyber Wings + Floating Halo + Twin Daggers
    const wingsGroup = new THREE.Group();
    const wingMat = new THREE.MeshStandardMaterial({
      color: 0x38bdf8,
      emissive: 0x0ea5e9,
      emissiveIntensity: 0.85,
      roughness: 0.15,
      transparent: true,
      opacity: 0.88,
    });
    for (const sx of [-1, 1]) {
      for (let b = 0; b < 3; b++) {
        const bladeLen = R * (1.25 - b * 0.22);
        const wingBlade = new THREE.Mesh(
          new THREE.BoxGeometry(bladeLen, 0.06, R * 0.26),
          wingMat
        );
        wingBlade.position.set(
          sx * (R * 0.45 + bladeLen * 0.42),
          torsoY + 0.26 - b * 0.18,
          -R * 0.36 - b * 0.08
        );
        wingBlade.rotation.z = sx * (0.48 - b * 0.24);
        wingBlade.rotation.y = -sx * 0.34;
        wingsGroup.add(wingBlade);
      }
    }
    const halo = new THREE.Mesh(
      new THREE.TorusGeometry(R * 0.56, 0.045, 8, 24),
      new THREE.MeshBasicMaterial({ color: 0x7dd3fc })
    );
    halo.position.set(0, torsoY + torsoH * 0.35, -R * 0.46);
    wingsGroup.add(halo);
    bodyRoot.add(wingsGroup);
    accentPart = wingsGroup;

    // Twin glowing cyber daggers on forearms
    const daggersGroup = new THREE.Group();
    for (const sx of [-1, 1]) {
      const dag = new THREE.Mesh(
        new THREE.BoxGeometry(0.08, 0.12, R * 0.95),
        new THREE.MeshBasicMaterial({ color: 0x7dd3fc })
      );
      dag.position.set(sx * R * 0.64, torsoY - 0.04, R * 0.45);
      daggersGroup.add(dag);
    }
    bodyRoot.add(daggersGroup);
    weaponPart = daggersGroup;
  }

  return { bodyRoot, weaponPart, accentPart };
}

// =============================================================================
// 3. Unmistakable, Crisp 3D Facility Models (Exact Grid-Flush Cuboid Bounds)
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
  shroudBeacon?: THREE.Object3D;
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

  // Unrevealed Enemy Facility: Holographic Stealth Cube + Crisp "?" Billboard Sprite
  if (shrouded) {
    const shroudH = 2.5;
    const shroudGeo = new THREE.BoxGeometry(W, shroudH, D);
    const shroudMat = new THREE.MeshStandardMaterial({
      color: 0x172554,
      emissive: 0x1e3a8a,
      emissiveIntensity: 0.42,
      roughness: 0.5,
      metalness: 0.35,
      transparent: true,
      opacity: 0.92,
    });
    const shroudBox = new THREE.Mesh(shroudGeo, shroudMat);
    shroudBox.position.y = shroudH * 0.5;
    root.add(shroudBox);

    const edges = new THREE.LineSegments(
      new THREE.EdgesGeometry(shroudGeo),
      new THREE.LineBasicMaterial({
        color: 0x38bdf8,
        transparent: true,
        opacity: 0.92,
      })
    );
    edges.position.y = shroudH * 0.5;
    root.add(edges);

    const beaconGroup = new THREE.Group();
    beaconGroup.position.y = shroudH + 0.72;
    const qSprite = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: getQuestionSpriteTexture(),
        transparent: true,
        depthWrite: false,
      })
    );
    const spriteScale = spec.spanCols === 2 ? 1.5 : 1.05;
    qSprite.scale.set(spriteScale, spriteScale, 1);
    beaconGroup.add(qSprite);
    root.add(beaconGroup);

    return { root, shroudBeacon: beaconGroup };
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

    const baseBox = new THREE.Mesh(
      new THREE.BoxGeometry(W, baseH, D),
      new THREE.MeshStandardMaterial({
        map: facadeTex,
        color: 0x94a3b8,
        roughness: 0.42,
        metalness: 0.48,
        transparent: isGhost,
        opacity: isGhost ? 0.6 : 1,
      })
    );
    baseBox.position.y = baseH * 0.5;
    root.add(baseBox);

    // 4 Corner Armored Pylons w/ Glowing Team Caps
    const pillarMat = new THREE.MeshStandardMaterial({
      color: 0x0f172a,
      roughness: 0.35,
      metalness: 0.68,
    });
    const capMat = new THREE.MeshStandardMaterial({
      color: teamNum,
      emissive: teamNum,
      emissiveIntensity: 0.85,
      roughness: 0.18,
    });
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const pil = new THREE.Mesh(
          new THREE.BoxGeometry(0.58, baseH + 0.38, 0.58),
          pillarMat
        );
        pil.position.set(
          sx * (W * 0.5 - 0.29),
          (baseH + 0.38) * 0.5,
          sz * (D * 0.5 - 0.29)
        );
        root.add(pil);

        const cap = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.18, 0.62), capMat);
        cap.position.set(
          sx * (W * 0.5 - 0.29),
          baseH + 0.46,
          sz * (D * 0.5 - 0.29)
        );
        root.add(cap);
      }
    }

    // Dual Glowing Team Energy Bands
    const band = new THREE.Mesh(
      new THREE.BoxGeometry(W * 1.02, 0.3, D * 1.02),
      capMat
    );
    band.position.y = baseH - 0.2;
    root.add(band);

    // Rotating Golden Reactor Core + Dual Energy Halo Rings
    const hqCoreOrb = new THREE.Mesh(
      new THREE.OctahedronGeometry(1.05, 1),
      new THREE.MeshStandardMaterial({
        color: 0xfef08a,
        emissive: 0xf59e0b,
        emissiveIntensity: 0.95,
        roughness: 0.12,
        metalness: 0.4,
      })
    );
    hqCoreOrb.position.y = baseH + 0.78;
    root.add(hqCoreOrb);

    const hqRing = new THREE.Mesh(
      new THREE.TorusGeometry(1.62, 0.12, 10, 32),
      new THREE.MeshBasicMaterial({ color: teamNum })
    );
    hqRing.rotation.x = Math.PI / 2;
    hqRing.position.y = baseH + 0.78;
    root.add(hqRing);

    const innerRing = new THREE.Mesh(
      new THREE.TorusGeometry(1.26, 0.08, 8, 28),
      new THREE.MeshBasicMaterial({ color: 0xfde047 })
    );
    innerRing.rotation.x = Math.PI / 3;
    hqRing.add(innerRing);

    return { root, hqCoreOrb, hqRing };
  }

  if (type === 'block' || type === 'tower') {
    const isTower = type === 'tower';
    const sideTex = getBuildingFacadeTexture(isTower ? 'tower' : 'block');
    const roofTex = getRooftopTexture(isTower ? 'tower' : 'block');

    const sideMat = new THREE.MeshStandardMaterial({
      map: sideTex,
      color: isTower ? 0xcffafe : 0xf1f5f9,
      roughness: 0.52,
      metalness: 0.24,
      transparent: isGhost,
      opacity: isGhost ? 0.6 : 1,
    });
    const roofMat = new THREE.MeshStandardMaterial({
      map: roofTex,
      roughness: 0.5,
      metalness: 0.2,
      transparent: isGhost,
      opacity: isGhost ? 0.6 : 1,
    });

    const box = new THREE.Mesh(new THREE.BoxGeometry(W, H, D), [
      sideMat,
      sideMat,
      roofMat,
      sideMat,
      sideMat,
      sideMat,
    ]);
    box.position.y = H * 0.5;
    root.add(box);

    // Glowing Rooftop Parapet Rim (signals climbable rooftop clearly!)
    const curbMat = new THREE.MeshStandardMaterial({
      color: isTower ? 0x38bdf8 : 0xfef08a,
      emissive: isTower ? 0x0284c7 : 0xca8a04,
      emissiveIntensity: isTower ? 0.55 : 0.28,
      roughness: 0.35,
    });
    const curbH = 0.16;
    const curbT = 0.13;
    const northCurb = new THREE.Mesh(new THREE.BoxGeometry(W, curbH, curbT), curbMat);
    northCurb.position.set(0, H + curbH * 0.5, -D * 0.5 + curbT * 0.5);
    const southCurb = northCurb.clone();
    southCurb.position.z = D * 0.5 - curbT * 0.5;
    const eastCurb = new THREE.Mesh(new THREE.BoxGeometry(curbT, curbH, D), curbMat);
    eastCurb.position.set(W * 0.5 - curbT * 0.5, H + curbH * 0.5, 0);
    const westCurb = eastCurb.clone();
    westCurb.position.x = -W * 0.5 + curbT * 0.5;
    root.add(northCurb, southCurb, eastCurb, westCurb);

    // Tall Tower Extra Silhouette: Corner Steel Struts + Rooftop Sensor Mast
    if (isTower) {
      const strutMat = new THREE.MeshStandardMaterial({
        color: 0x0f172a,
        roughness: 0.4,
        metalness: 0.7,
      });
      for (const sx of [-1, 1]) {
        for (const sz of [-1, 1]) {
          const strut = new THREE.Mesh(
            new THREE.BoxGeometry(0.18, H + 0.2, 0.18),
            strutMat
          );
          strut.position.set(sx * (W * 0.5 - 0.06), H * 0.5, sz * (D * 0.5 - 0.06));
          root.add(strut);
        }
      }
      const mast = new THREE.Mesh(
        new THREE.CylinderGeometry(0.05, 0.08, 1.0, 8),
        curbMat
      );
      mast.position.set(-W * 0.35, H + 0.52, -D * 0.35);
      root.add(mast);
    }

    // Golden Climbing Ladders on BOTH front & back faces (instantly reads "Climbable!")
    const rungMat = new THREE.MeshStandardMaterial({
      color: 0xfde047,
      emissive: 0xca8a04,
      emissiveIntensity: 0.45,
      roughness: 0.25,
    });
    for (const sideZ of [D * 0.5 + 0.03, -D * 0.5 - 0.03]) {
      for (let ry = 0.35; ry < H; ry += 0.46) {
        const rung = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.08, 0.07), rungMat);
        rung.position.set(0, ry, sideZ);
        root.add(rung);
      }
    }

    return { root };
  }

  if (type === 'bumper') {
    const frontThick = 0.24;
    const bodyD = D - frontThick;

    // Armored dark-steel + hazard rear backing (clearly shows back = ABSORB!)
    const backMat = new THREE.MeshStandardMaterial({
      color: 0x1e293b,
      roughness: 0.65,
      metalness: 0.52,
      transparent: isGhost,
      opacity: isGhost ? 0.55 : 1,
    });
    const bodyMesh = new THREE.Mesh(new THREE.BoxGeometry(W, H, bodyD), backMat);
    bodyMesh.position.set(0, H * 0.5, -frontThick * 0.5);
    root.add(bodyMesh);

    const rearHazard = new THREE.Mesh(
      new THREE.BoxGeometry(W * 1.01, 0.34, bodyD * 1.01),
      new THREE.MeshStandardMaterial({ map: getHazardTexture(), roughness: 0.5 })
    );
    rearHazard.position.set(0, 0.17, -frontThick * 0.5);
    root.add(rearHazard);

    // Bright Neon-Emerald Kinetic Bounce Shield on Front Face!
    const frontMat = new THREE.MeshStandardMaterial({
      color: 0x00ffa3,
      emissive: 0x10b981,
      emissiveIntensity: 0.85,
      roughness: 0.16,
      transparent: isGhost,
      opacity: isGhost ? 0.72 : 1,
    });
    const frontMesh = new THREE.Mesh(
      new THREE.BoxGeometry(W, H, frontThick),
      frontMat
    );
    frontMesh.position.set(0, H * 0.5, bodyD * 0.5);
    root.add(frontMesh);

    // Bold White/Emerald Kinetic Bumper Bars across the rebound face
    const coilMat = new THREE.MeshBasicMaterial({ color: 0xecfdf5 });
    for (let cy = 0.65; cy < H - 0.35; cy += 0.82) {
      const bar = new THREE.Mesh(new THREE.BoxGeometry(W * 0.88, 0.15, 0.14), coilMat);
      bar.position.set(0, cy, bodyD * 0.5 + frontThick * 0.46);
      root.add(bar);
    }

    // Crisp Glowing Directional Bounce Arrow on Top
    const roofArrowGeo = new THREE.ConeGeometry(0.56, 0.92, 3);
    roofArrowGeo.rotateX(Math.PI / 2);
    const roofArrow = new THREE.Mesh(
      roofArrowGeo,
      new THREE.MeshBasicMaterial({ color: 0x00ffa3 })
    );
    roofArrow.position.set(0, H + 0.12, 0.22);
    root.add(roofArrow);

    return { root, bumperFrontMat: frontMat };
  }

  if (type === 'springtrap') {
    // Unmistakable Crimson Ambush Spring-Catapult (Visible Metallic Coils + Clamp Teeth!)
    const baseH = H * 0.34;
    const baseMesh = new THREE.Mesh(
      new THREE.BoxGeometry(W, baseH, D),
      new THREE.MeshStandardMaterial({
        color: 0x18181b,
        roughness: 0.5,
        metalness: 0.6,
        transparent: isGhost,
        opacity: isGhost ? 0.55 : 1,
      })
    );
    baseMesh.position.y = baseH * 0.5;
    root.add(baseMesh);

    // 4 Corner Metallic Hazard Clamp Teeth
    const toothMat = new THREE.MeshStandardMaterial({
      color: 0xf43f5e,
      emissive: 0xbe123c,
      emissiveIntensity: 0.55,
      metalness: 0.5,
    });
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const tooth = new THREE.Mesh(new THREE.ConeGeometry(0.18, 0.36, 4), toothMat);
        tooth.position.set(sx * (W * 0.42), baseH + 0.14, sz * (D * 0.42));
        root.add(tooth);
      }
    }

    // Visible Coiled Metallic Spring Rings in Center
    const springMat = new THREE.MeshStandardMaterial({
      color: 0xe2e8f0,
      metalness: 0.85,
      roughness: 0.2,
    });
    for (let si = 0; si < 2; si++) {
      const coil = new THREE.Mesh(
        new THREE.TorusGeometry(W * 0.28, 0.065, 8, 20),
        springMat
      );
      coil.rotation.x = Math.PI / 2;
      coil.position.y = baseH + 0.12 + si * 0.14;
      root.add(coil);
    }

    const topPlate = new THREE.Group();
    const springPlate = new THREE.Mesh(
      new THREE.BoxGeometry(W * 0.86, H * 0.28, D * 0.86),
      new THREE.MeshStandardMaterial({
        color: 0xe11d48,
        emissive: 0xf43f5e,
        emissiveIntensity: 0.65,
        roughness: 0.24,
        transparent: isGhost,
        opacity: isGhost ? 0.68 : 1,
      })
    );
    springPlate.position.y = H * 0.82;
    topPlate.add(springPlate);

    // Bold White/Gold Directional Launch Arrow
    const arrowGeo = new THREE.ConeGeometry(0.56, 0.94, 3);
    arrowGeo.rotateX(Math.PI / 2);
    const arrowMesh = new THREE.Mesh(
      arrowGeo,
      new THREE.MeshBasicMaterial({ color: 0xfef08a })
    );
    arrowMesh.position.set(0, H + 0.1, 0.18);
    topPlate.add(arrowMesh);

    root.add(topPlate);
    return { root, topPlate };
  }

  if (type === 'accel') {
    // High-Tech Golden-Amber Speedway Boost Pad (Zero confusion with crimson SpringTrap!)
    const plate = new THREE.Mesh(
      new THREE.BoxGeometry(W, H, D),
      new THREE.MeshStandardMaterial({
        color: 0x0f172a,
        roughness: 0.4,
        metalness: 0.55,
        transparent: isGhost,
        opacity: isGhost ? 0.55 : 1,
      })
    );
    plate.position.y = H * 0.5;
    root.add(plate);

    // Glowing Golden Side Guide Rails
    const railMat = new THREE.MeshStandardMaterial({
      color: 0xfacc15,
      emissive: 0xeab308,
      emissiveIntensity: 0.72,
      roughness: 0.2,
    });
    for (const sx of [-1, 1]) {
      const rail = new THREE.Mesh(new THREE.BoxGeometry(0.18, H + 0.12, D), railMat);
      rail.position.set(sx * (W * 0.5 - 0.09), (H + 0.12) * 0.5, 0);
      root.add(rail);
    }

    const chevrons: THREE.Mesh[] = [];
    const chevShape = new THREE.Shape();
    chevShape.moveTo(-0.82, -0.26);
    chevShape.lineTo(0, 0.34);
    chevShape.lineTo(0.82, -0.26);
    chevShape.lineTo(0.54, -0.42);
    chevShape.lineTo(0, 0.02);
    chevShape.lineTo(-0.54, -0.42);
    chevShape.closePath();
    const chevGeo = new THREE.ShapeGeometry(chevShape);
    chevGeo.rotateX(-Math.PI / 2);
    chevGeo.rotateY(Math.PI);

    for (let i = 0; i < 3; i++) {
      const cMat = new THREE.MeshBasicMaterial({
        color: 0xfde047,
        transparent: true,
        opacity: isGhost ? 0.65 : 0.96,
        side: THREE.DoubleSide,
      });
      const cMesh = new THREE.Mesh(chevGeo, cMat);
      cMesh.position.set(0, H + 0.03, -0.66 + i * 0.66);
      root.add(cMesh);
      chevrons.push(cMesh);
    }

    return { root, chevrons };
  }

  if (type === 'jumppad') {
    // Mechanical Sky-Blue Vertical Catapult Pad w/ Hydraulic Pistons & Floating Upward Rings
    const baseH = H * 0.56;
    const baseMesh = new THREE.Mesh(
      new THREE.BoxGeometry(W, baseH, D),
      new THREE.MeshStandardMaterial({
        map: getHazardTexture(),
        roughness: 0.52,
        transparent: isGhost,
        opacity: isGhost ? 0.55 : 1,
      })
    );
    baseMesh.position.y = baseH * 0.5;
    root.add(baseMesh);

    // 4 Chrome Corner Pistons
    const pistonMat = new THREE.MeshStandardMaterial({
      color: 0xe2e8f0,
      metalness: 0.82,
      roughness: 0.2,
    });
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const pist = new THREE.Mesh(
          new THREE.CylinderGeometry(0.1, 0.12, H * 0.72, 8),
          pistonMat
        );
        pist.position.set(sx * (W * 0.38), baseH + 0.08, sz * (D * 0.38));
        root.add(pist);
      }
    }

    const topPlate = new THREE.Group();
    const topSlab = new THREE.Mesh(
      new THREE.BoxGeometry(W * 0.88, H * 0.32, D * 0.88),
      new THREE.MeshStandardMaterial({
        color: 0x0284c7,
        emissive: 0x38bdf8,
        emissiveIntensity: 0.75,
        roughness: 0.2,
        transparent: isGhost,
        opacity: isGhost ? 0.68 : 1,
      })
    );
    topSlab.position.y = baseH + H * 0.24;
    topPlate.add(topSlab);

    // Concentric Glowing Launch Ring on Pad Surface
    const padRing = new THREE.Mesh(
      new THREE.TorusGeometry(W * 0.32, 0.06, 8, 24),
      new THREE.MeshBasicMaterial({ color: 0xe0f2fe })
    );
    padRing.rotation.x = Math.PI / 2;
    padRing.position.y = H + 0.04;
    topPlate.add(padRing);

    // Stacked Glowing Upward Launch Chevrons (instantly reads "UP!" from any angle)
    for (let k = 0; k < 2; k++) {
      const upCone = new THREE.Mesh(
        new THREE.ConeGeometry(0.42 - k * 0.08, 0.36, 4),
        new THREE.MeshBasicMaterial({
          color: k === 0 ? 0x38bdf8 : 0xe0f2fe,
          transparent: true,
          opacity: isGhost ? 0.55 : 0.92,
        })
      );
      upCone.position.y = H + 0.34 + k * 0.34;
      topPlate.add(upCone);
    }

    root.add(topPlate);
    return { root, topPlate };
  }

  // Spike Trap Block: Armored Crimson-Black Mine w/ Chrome Spikes on ALL 4 SIDES + TOP!
  const spikeCoreMat = new THREE.MeshStandardMaterial({
    color: 0xb91c1c,
    emissive: 0xef4444,
    emissiveIntensity: 0.58,
    roughness: 0.3,
    metalness: 0.45,
    transparent: isGhost,
    opacity: isGhost ? 0.6 : 1,
  });
  const cubeGeo = new THREE.BoxGeometry(W * 0.92, H, D * 0.92);
  const cube = new THREE.Mesh(cubeGeo, spikeCoreMat);
  cube.position.y = H * 0.5;
  root.add(cube);

  const hazardTrim = new THREE.Mesh(
    new THREE.BoxGeometry(W, 0.34, D),
    new THREE.MeshStandardMaterial({ map: getHazardTexture(), roughness: 0.5 })
  );
  hazardTrim.position.y = 0.17;
  root.add(hazardTrim);

  const spikeMetalMat = new THREE.MeshStandardMaterial({
    color: 0xf8fafc,
    emissive: 0xfca5a5,
    emissiveIntensity: 0.35,
    roughness: 0.18,
    metalness: 0.78,
    transparent: isGhost,
    opacity: isGhost ? 0.6 : 1,
  });

  // Top 5 Spikes
  const topConeGeo = new THREE.ConeGeometry(0.24, 0.56, 4);
  for (const [ox, oz] of [
    [-0.54, -0.54],
    [0.54, -0.54],
    [-0.54, 0.54],
    [0.54, 0.54],
    [0, 0],
  ]) {
    const c = new THREE.Mesh(topConeGeo, spikeMetalMat);
    c.position.set(ox, H + 0.25, oz);
    root.add(c);
  }

  // Side Wall Spikes on all 4 vertical faces (instantly screams "DON'T HIT THIS!")
  const sideConeGeo = new THREE.ConeGeometry(0.18, 0.42, 4);
  const sideOffsets = [H * 0.48, H * 0.8];
  for (const sy of sideOffsets) {
    for (const [nx, nz, rotX, rotZ] of [
      [0, 1, Math.PI / 2, 0],
      [0, -1, -Math.PI / 2, 0],
      [1, 0, 0, -Math.PI / 2],
      [-1, 0, 0, Math.PI / 2],
    ]) {
      const sc = new THREE.Mesh(sideConeGeo, spikeMetalMat);
      sc.position.set(nx * (W * 0.48 + 0.16), sy, nz * (D * 0.48 + 0.16));
      sc.rotation.set(rotX, 0, rotZ);
      root.add(sc);
    }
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
