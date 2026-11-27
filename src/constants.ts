import { FacilitySpec, FacilityType, UnitSpec, UnitType } from './types';

export const ARENA = {
  halfWidth: 9.5, // Total X = 19.0 (-9.5 .. +9.5)
  halfDepth: 12.5, // Total Z = 25.0 (-12.5 .. +12.5)
  wallHeight: 6.2,
  p1ZoneZMin: 2.8,
  p1ZoneZMax: 10.8,
  p2ZoneZMin: -10.8,
  p2ZoneZMax: -2.8,
};

export const PHYSICS = {
  gravity: -28.0,
  groundFrictionExp: 2.35,
  groundFrictionLinear: 4.8,
  airDragPerSec: 0.18,
  stopSpeedThreshold: 0.22,
  minBounceDownSpeed: 2.3,
  comboBounceDownSpeed: 4.6,
  maxTurnDurationSec: 11.0,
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
    roleLabel: '重装・強吹飛',
    radius: 0.92,
    height: 1.84,
    mass: 1.85,
    maxHp: 1400,
    maxLaunchSpeed: 21.5,
    smashDamage: 180,
    smashHorizontalSpeed: 20.5,
    smashUpwardVy: 6.2,
    followDamage: 165,
    restitution: 0.56,
  },
  sniper: {
    type: 'sniper',
    name: 'SNIPER',
    roleLabel: '射線狙撃',
    radius: 0.68,
    height: 1.48,
    mass: 1.05,
    maxHp: 950,
    maxLaunchSpeed: 23.0,
    smashDamage: 135,
    smashHorizontalSpeed: 16.5,
    smashUpwardVy: 4.5,
    followDamage: 195,
    restitution: 0.58,
  },
  tricker: {
    type: 'tricker',
    name: 'TRICKER',
    roleLabel: '打上・対空叩落',
    radius: 0.54,
    height: 1.12,
    mass: 0.72,
    maxHp: 850,
    maxLaunchSpeed: 25.5,
    smashDamage: 120,
    smashHorizontalSpeed: 13.5,
    smashUpwardVy: 16.8,
    followDamage: 245,
    restitution: 0.64,
  },
};

export const FOLLOW_ZONES = {
  power: {
    radius: 2.45,
    maxHeight: 1.6,
  },
  sniper: {
    halfWidth: 0.72,
    length: 16.5,
    minY: 0.0,
    maxY: 3.8,
  },
  tricker: {
    radius: 2.95,
    ringCenterY: 3.1,
    minEnemyBottomY: 0.95,
    maxEnemyBottomY: 5.3,
  },
};

export const FACILITY_SPECS: Record<FacilityType, FacilitySpec> = {
  bumper: {
    type: 'bumper',
    name: '片面バンパー',
    shortDesc: '表面:超反射 / 裏面:吸収停止',
    width: 3.8,
    depth: 0.72,
    height: 5.4,
  },
  accel: {
    type: 'accel',
    name: '加速パネル',
    shortDesc: '順方向:強加速 / 逆方向:減速',
    width: 2.7,
    depth: 3.3,
    height: 0.14,
  },
  jumppad: {
    type: 'jumppad',
    name: 'ジャンプ台',
    shortDesc: '地上進入で上空へ放物線打上',
    width: 2.7,
    depth: 2.7,
    height: 0.42,
    radius: 1.35,
  },
  spike: {
    type: 'spike',
    name: 'トゲブロック',
    shortDesc: '反射ダメージ / 2回衝突で爆発',
    width: 2.1,
    depth: 2.1,
    height: 2.15,
  },
};

export const UNIT_TYPE_LIST: UnitType[] = ['power', 'sniper', 'tricker'];
export const FACILITY_TYPE_LIST: FacilityType[] = [
  'bumper',
  'accel',
  'jumppad',
  'spike',
];
