import {
  EditableFacilityType,
  FacilitySpec,
  FacilityType,
  GridCoord,
  HalfMapPreset,
  SmashTimingGrade,
  TimingJudgement,
  UnitSpec,
  UnitType,
} from './types';

export const GRID = {
  cols: 8,
  rows: 8,
  cellSize: 2.4,
  boardSize: 8 * 2.4,
  halfBoard: (8 * 2.4) / 2,
  wallHeight: 6.4,
  p1HalfRows: [4, 5, 6, 7] as readonly number[], // P1 half-map (near +Z)
  p2HalfRows: [0, 1, 2, 3] as readonly number[], // P2 half-map (far -Z)
  p1SpawnRows: [5, 6, 7] as readonly number[],
  p2SpawnRows: [0, 1, 2] as readonly number[],
};

export const MAP_BUDGET_MAX = 8;

export function cellToWorld(col: number, row: number): { x: number; z: number } {
  return {
    x: (col - (GRID.cols - 1) * 0.5) * GRID.cellSize,
    z: (row - (GRID.rows - 1) * 0.5) * GRID.cellSize,
  };
}

export function spanToWorldCenter(
  col: number,
  row: number,
  spanCols: number,
  spanRows: number
): { x: number; z: number } {
  const cMid = col + (spanCols - 1) * 0.5;
  const rMid = row + (spanRows - 1) * 0.5;
  return {
    x: (cMid - (GRID.cols - 1) * 0.5) * GRID.cellSize,
    z: (rMid - (GRID.rows - 1) * 0.5) * GRID.cellSize,
  };
}

export function worldToCell(x: number, z: number): GridCoord {
  const col = Math.round(x / GRID.cellSize + (GRID.cols - 1) * 0.5);
  const row = Math.round(z / GRID.cellSize + (GRID.rows - 1) * 0.5);
  return {
    col: Math.max(0, Math.min(GRID.cols - 1, col)),
    row: Math.max(0, Math.min(GRID.rows - 1, row)),
  };
}

export function isValidCell(col: number, row: number): boolean {
  return col >= 0 && col < GRID.cols && row >= 0 && row < GRID.rows;
}

export const PHYSICS = {
  gravity: -28.0,
  groundFrictionExp: 2.35,
  groundFrictionLinear: 4.8,
  airDragPerSec: 0.15,
  stopSpeedThreshold: 0.25,
  minBounceDownSpeed: 2.3,
  comboBounceDownSpeed: 4.5,
  maxTurnDurationSec: 10.5,
  subSteps: 4,
};

export const TEAM_COLORS = {
  1: {
    hex: '#22d3ee',
    num: 0x22d3ee,
    darkNum: 0x083344,
    label: 'P1',
  },
  2: {
    hex: '#fb923c',
    num: 0xfb923c,
    darkNum: 0x431407,
    label: 'P2',
  },
} as const;

export const UNIT_SPECS: Record<UnitType, UnitSpec> = {
  power: {
    type: 'power',
    name: 'POWER',
    roleLabel: '移動3・強吹飛',
    moveRange: 3,
    radius: 0.78,
    height: 1.68,
    mass: 1.45,
    knockbackResist: 0.92,
    isAnchor: false,
    maxHp: 1350,
    smashDamage: 220,
    smashHorizontalSpeed: 22.0,
    smashUpwardVy: 8.2,
    smashFanHalfAngle: (52 * Math.PI) / 180,
    followDamage: 185,
    restitution: 0.58,
  },
  sniper: {
    type: 'sniper',
    name: 'SNIPER',
    roleLabel: '移動4・射線連携',
    moveRange: 4,
    radius: 0.64,
    height: 1.46,
    mass: 1.0,
    knockbackResist: 1.0,
    isAnchor: false,
    maxHp: 950,
    smashDamage: 165,
    smashHorizontalSpeed: 18.2,
    smashUpwardVy: 7.4,
    smashFanHalfAngle: (48 * Math.PI) / 180,
    followDamage: 210,
    restitution: 0.58,
  },
  tricker: {
    type: 'tricker',
    name: 'TRICKER',
    roleLabel: '移動5・高打上＆対空',
    moveRange: 5,
    radius: 0.52,
    height: 1.14,
    mass: 0.82,
    knockbackResist: 1.08,
    isAnchor: false,
    maxHp: 850,
    smashDamage: 150,
    smashHorizontalSpeed: 15.0,
    smashUpwardVy: 17.8,
    smashFanHalfAngle: (62 * Math.PI) / 180,
    followDamage: 250,
    restitution: 0.65,
  },
  tank: {
    type: 'tank',
    name: 'TANK',
    roleLabel: '移動3・不動＆味方受止',
    moveRange: 3,
    radius: 0.86,
    height: 1.76,
    mass: 2.6,
    knockbackResist: 0.34, // Barely moves (~1 cell) even when smashed!
    isAnchor: true, // Catches & stops flying teammates!
    maxHp: 1750,
    smashDamage: 175,
    smashHorizontalSpeed: 16.5,
    smashUpwardVy: 6.8,
    smashFanHalfAngle: (46 * Math.PI) / 180,
    followDamage: 165,
    restitution: 0.42,
  },
};

export const FOLLOW_ZONES = {
  allyCellLinkRadius: GRID.cellSize * 0.6,
  power: {
    radius: GRID.cellSize * 0.85,
    maxHeight: 1.9,
  },
  sniper: {
    halfWidth: GRID.cellSize * 0.36,
    length: GRID.boardSize,
    minY: 0.0,
    maxY: 3.8,
  },
  tricker: {
    radius: GRID.cellSize * 0.95,
    ringCenterY: 3.1,
    minEnemyBottomY: 0.9,
    maxEnemyBottomY: 5.4,
  },
  tank: {
    radius: GRID.cellSize * 0.82,
    maxHeight: 2.0,
  },
};

export const FACILITY_SPECS: Record<FacilityType, FacilitySpec> = {
  hq: {
    type: 'hq',
    name: '本丸コア',
    shortDesc: '2×2拠点 / 破壊で勝利・敵激突で大ダメージ',
    spanCols: 2,
    spanRows: 2,
    height: 3.5,
    blocksMovement: true,
    cost: 0,
    maxDurability: 2600, // HQ HP!
  },
  bumper: {
    type: 'bumper',
    name: '片面バンパー',
    shortDesc: '高層1×1 / 表面:超反射・裏面:吸収',
    spanCols: 1,
    spanRows: 1,
    height: 4.8,
    blocksMovement: true,
    cost: 2,
    maxDurability: 999999,
  },
  accel: {
    type: 'accel',
    name: '加速ブロック',
    shortDesc: '低層1×1 / 順方向:強加速・逆走:減速',
    spanCols: 1,
    spanRows: 1,
    height: 0.32,
    blocksMovement: false,
    cost: 1,
    maxDurability: 999999,
  },
  jumppad: {
    type: 'jumppad',
    name: 'ジャンプ台',
    shortDesc: '低層1×1 / 踏むと上空へ放物線打上',
    spanCols: 1,
    spanRows: 1,
    height: 0.56,
    blocksMovement: false,
    cost: 1,
    maxDurability: 999999,
  },
  spike: {
    type: 'spike',
    name: 'トゲブロック',
    shortDesc: '中層1×1 / 反射ダメ・2回衝突で爆発',
    spanCols: 1,
    spanRows: 1,
    height: 2.35,
    blocksMovement: true,
    cost: 1,
    maxDurability: 2,
  },
  block: {
    type: 'block',
    name: '大型ビル',
    shortDesc: '中層2×2 / 壁面反射・屋上バウンド',
    spanCols: 2,
    spanRows: 2,
    height: 2.6,
    blocksMovement: true,
    cost: 2,
    maxDurability: 999999,
  },
};

export const UNIT_TYPE_LIST: UnitType[] = ['tank', 'power', 'sniper', 'tricker'];

export const EDITABLE_FACILITY_LIST: EditableFacilityType[] = [
  'block',
  'bumper',
  'spike',
  'jumppad',
  'accel',
];

export const DEFAULT_HALF_MAPS: HalfMapPreset[] = [
  {
    id: 'fortress_std',
    name: '要塞フロント',
    hqLocalCol: 3,
    hqLocalRow: 2, // Back-center (rows 6..7 for P1, rows 0..1 for P2)
    items: [
      { type: 'block', localCol: 1, localRow: 0, localYaw: Math.PI },
      { type: 'spike', localCol: 5, localRow: 1, localYaw: Math.PI },
      { type: 'jumppad', localCol: 6, localRow: 1, localYaw: Math.PI },
      { type: 'bumper', localCol: 0, localRow: 2, localYaw: Math.PI / 2 },
    ],
  },
  {
    id: 'corridor_rebound',
    name: 'バンパー回廊',
    hqLocalCol: 5,
    hqLocalRow: 2, // Offset right HQ with angled rebound corridor
    items: [
      { type: 'bumper', localCol: 1, localRow: 1, localYaw: Math.PI },
      { type: 'bumper', localCol: 7, localRow: 1, localYaw: -Math.PI / 2 },
      { type: 'accel', localCol: 3, localRow: 0, localYaw: Math.PI },
      { type: 'spike', localCol: 4, localRow: 1, localYaw: Math.PI },
      { type: 'jumppad', localCol: 2, localRow: 2, localYaw: Math.PI },
    ],
  },
  {
    id: 'assault_jump',
    name: '急襲ジャンプ陣',
    hqLocalCol: 2,
    hqLocalRow: 2,
    items: [
      { type: 'jumppad', localCol: 1, localRow: 1, localYaw: Math.PI },
      { type: 'jumppad', localCol: 6, localRow: 1, localYaw: Math.PI },
      { type: 'accel', localCol: 4, localRow: 0, localYaw: Math.PI },
      { type: 'block', localCol: 5, localRow: 2, localYaw: 0 },
      { type: 'spike', localCol: 2, localRow: 0, localYaw: Math.PI },
      { type: 'spike', localCol: 3, localRow: 0, localYaw: Math.PI },
    ],
  },
  {
    id: 'custom_1',
    name: 'カスタムマップ',
    hqLocalCol: 3,
    hqLocalRow: 2,
    items: [
      { type: 'block', localCol: 5, localRow: 0, localYaw: 0 },
      { type: 'bumper', localCol: 1, localRow: 1, localYaw: Math.PI },
      { type: 'jumppad', localCol: 3, localRow: 0, localYaw: Math.PI },
      { type: 'accel', localCol: 2, localRow: 1, localYaw: Math.PI },
    ],
  },
];

const MAPS_STORAGE_KEY = 'smash_borders_3d_half_maps_v1';

export function loadSavedHalfMaps(): HalfMapPreset[] {
  try {
    const raw = localStorage.getItem(MAPS_STORAGE_KEY);
    if (!raw) return structuredClone(DEFAULT_HALF_MAPS);
    const parsed = JSON.parse(raw) as HalfMapPreset[];
    if (!Array.isArray(parsed) || parsed.length !== DEFAULT_HALF_MAPS.length) {
      return structuredClone(DEFAULT_HALF_MAPS);
    }
    return parsed;
  } catch {
    return structuredClone(DEFAULT_HALF_MAPS);
  }
}

export function saveHalfMaps(maps: HalfMapPreset[]): void {
  try {
    localStorage.setItem(MAPS_STORAGE_KEY, JSON.stringify(maps));
  } catch {
    // Ignore storage quota errors
  }
}

export const TIMING_ZONES: {
  minVal: number;
  grade: SmashTimingGrade;
  speedMult: number;
  damageMult: number;
  color: string;
}[] = [
  {
    minVal: 0.88,
    grade: 'PERFECT',
    speedMult: 1.32,
    damageMult: 1.45,
    color: '#ef4444',
  },
  {
    minVal: 0.66,
    grade: 'GREAT',
    speedMult: 1.15,
    damageMult: 1.22,
    color: '#facc15',
  },
  {
    minVal: 0.34,
    grade: 'GOOD',
    speedMult: 1.0,
    damageMult: 1.0,
    color: '#38bdf8',
  },
  {
    minVal: 0.0,
    grade: 'BAD',
    speedMult: 0.76,
    damageMult: 0.8,
    color: '#cbd5e1',
  },
];

export function evaluateTimingGauge(val01: number): TimingJudgement {
  for (const z of TIMING_ZONES) {
    if (val01 >= z.minVal) {
      return {
        grade: z.grade,
        speedMult: z.speedMult,
        damageMult: z.damageMult,
        color: z.color,
      };
    }
  }
  const last = TIMING_ZONES[TIMING_ZONES.length - 1];
  return {
    grade: last.grade,
    speedMult: last.speedMult,
    damageMult: last.damageMult,
    color: last.color,
  };
}
