import {
  FacilitySpec,
  FacilityType,
  GridCoord,
  SmashTimingGrade,
  TimingJudgement,
  UnitSpec,
  UnitType,
} from './types';

export const GRID = {
  cols: 8,
  rows: 8,
  cellSize: 2.4, // 8 * 2.4 = 19.2
  boardSize: 8 * 2.4,
  halfBoard: (8 * 2.4) / 2,
  wallHeight: 6.4,
  p1Rows: [6, 7] as readonly number[],
  p2Rows: [0, 1] as readonly number[],
};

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
    mass: 1.75,
    maxHp: 1400,
    smashDamage: 210,
    smashHorizontalSpeed: 21.5,
    smashUpwardVy: 8.2, // Clear 3D parabolic arc that vaults low blocks & hits mid/tall walls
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
    mass: 1.05,
    maxHp: 950,
    smashDamage: 155,
    smashHorizontalSpeed: 18.0,
    smashUpwardVy: 7.4,
    smashFanHalfAngle: (48 * Math.PI) / 180,
    followDamage: 205,
    restitution: 0.58,
  },
  tricker: {
    type: 'tricker',
    name: 'TRICKER',
    roleLabel: '移動5・高打上＆対空',
    moveRange: 5,
    radius: 0.52,
    height: 1.14,
    mass: 0.78,
    maxHp: 850,
    smashDamage: 145,
    smashHorizontalSpeed: 14.5,
    smashUpwardVy: 17.8, // High 3D parabola clearing medium buildings into aerial rings
    smashFanHalfAngle: (62 * Math.PI) / 180,
    followDamage: 250,
    restitution: 0.65,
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
};

/**
 * Flush grid-filling cuboid facilities (1x1 or 2x2 cells, zero gap between adjacent cuboids!).
 */
export const FACILITY_SPECS: Record<FacilityType, FacilitySpec> = {
  bumper: {
    type: 'bumper',
    name: '片面バンパー',
    shortDesc: '高層1×1 / 表面:超反射・裏面:吸収',
    spanCols: 1,
    spanRows: 1,
    height: 4.8,
    blocksMovement: true,
  },
  accel: {
    type: 'accel',
    name: '加速ブロック',
    shortDesc: '低層1×1 / 順方向:強加速・逆走:減速',
    spanCols: 1,
    spanRows: 1,
    height: 0.32,
    blocksMovement: false,
  },
  jumppad: {
    type: 'jumppad',
    name: 'ジャンプ台',
    shortDesc: '低層1×1 / 踏むと上空へ放物線打上',
    spanCols: 1,
    spanRows: 1,
    height: 0.56,
    blocksMovement: false,
  },
  spike: {
    type: 'spike',
    name: 'トゲブロック',
    shortDesc: '中層1×1 / 反射ダメ・2回衝突で爆発',
    spanCols: 1,
    spanRows: 1,
    height: 2.35,
    blocksMovement: true,
  },
  block: {
    type: 'block',
    name: '大型ビル',
    shortDesc: '中層2×2 / 壁面反射・屋上バウンド',
    spanCols: 2,
    spanRows: 2,
    height: 2.6,
    blocksMovement: true,
  },
};

export const UNIT_TYPE_LIST: UnitType[] = ['power', 'sniper', 'tricker'];

// Player buildable hand includes the 4 core types + 2x2 building cuboid!
export const BUILDABLE_FACILITY_LIST: FacilityType[] = [
  'bumper',
  'accel',
  'jumppad',
  'spike',
  'block',
];

export const TIMING_ZONES: {
  minVal: number; // 0..1 from bottom to top of gauge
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
