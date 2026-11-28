import { FacilitySpec, FacilityType, GridCoord, UnitSpec, UnitType } from './types';

export const GRID = {
  cols: 8,
  rows: 8,
  cellSize: 2.4, // Each cell is 2.4 x 2.4 -> Total board = 19.2 x 19.2
  boardSize: 8 * 2.4, // 19.2
  halfBoard: (8 * 2.4) / 2, // 9.6
  wallHeight: 6.2,
  p1Rows: [6, 7] as readonly number[], // Near side (+Z)
  p2Rows: [0, 1] as readonly number[], // Far side (-Z)
};

export function cellToWorld(col: number, row: number): { x: number; z: number } {
  return {
    x: (col - (GRID.cols - 1) * 0.5) * GRID.cellSize,
    z: (row - (GRID.rows - 1) * 0.5) * GRID.cellSize,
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
  airDragPerSec: 0.16,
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
    radius: 0.82,
    height: 1.72,
    mass: 1.75,
    maxHp: 1400,
    smashDamage: 210,
    smashHorizontalSpeed: 22.5,
    smashUpwardVy: 6.5,
    smashFanHalfAngle: (55 * Math.PI) / 180,
    followDamage: 185,
    restitution: 0.58,
  },
  sniper: {
    type: 'sniper',
    name: 'SNIPER',
    roleLabel: '移動4・射線連携',
    moveRange: 4,
    radius: 0.66,
    height: 1.48,
    mass: 1.05,
    maxHp: 950,
    smashDamage: 155,
    smashHorizontalSpeed: 18.0,
    smashUpwardVy: 4.8,
    smashFanHalfAngle: (50 * Math.PI) / 180,
    followDamage: 205,
    restitution: 0.58,
  },
  tricker: {
    type: 'tricker',
    name: 'TRICKER',
    roleLabel: '移動5・打上＆対空',
    moveRange: 5,
    radius: 0.54,
    height: 1.15,
    mass: 0.78,
    maxHp: 850,
    smashDamage: 145,
    smashHorizontalSpeed: 15.0,
    smashUpwardVy: 17.2,
    smashFanHalfAngle: (65 * Math.PI) / 180,
    followDamage: 250,
    restitution: 0.65,
  },
};

export const FOLLOW_ZONES = {
  // Body/cell Link collision radius for any ally in another cell
  allyCellLinkRadius: GRID.cellSize * 0.62, // ~1.49m around cell center
  power: {
    radius: GRID.cellSize * 0.85, // ~2.04m red cleave circle
    maxHeight: 1.8,
  },
  sniper: {
    halfWidth: GRID.cellSize * 0.36, // Covers cells along laser line
    length: GRID.boardSize,
    minY: 0.0,
    maxY: 3.8,
  },
  tricker: {
    radius: GRID.cellSize * 0.95, // ~2.28m floating blue aerial ring
    ringCenterY: 3.0,
    minEnemyBottomY: 0.9,
    maxEnemyBottomY: 5.2,
  },
};

// Every facility occupies exactly 1 grid cell (CELL_SIZE x CELL_SIZE)
export const FACILITY_SPECS: Record<FacilityType, FacilitySpec> = {
  bumper: {
    type: 'bumper',
    name: '片面バンパー',
    shortDesc: '表面:超反射 / 裏面:吸収停止',
    height: 5.4,
    blocksMovement: true,
  },
  accel: {
    type: 'accel',
    name: '加速パネル',
    shortDesc: '順方向:強加速 / 逆方向:減速',
    height: 0.14,
    blocksMovement: false,
  },
  jumppad: {
    type: 'jumppad',
    name: 'ジャンプ台',
    shortDesc: '地上通過で上空へ放物線打上',
    height: 0.38,
    blocksMovement: false,
  },
  spike: {
    type: 'spike',
    name: 'トゲブロック',
    shortDesc: '反射ダメ / 2回衝突で周囲爆発',
    height: 2.15,
    blocksMovement: true,
  },
};

export const UNIT_TYPE_LIST: UnitType[] = ['power', 'sniper', 'tricker'];
export const FACILITY_TYPE_LIST: FacilityType[] = [
  'bumper',
  'accel',
  'jumppad',
  'spike',
];
