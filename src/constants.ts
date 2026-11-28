import {
  EditableFacilityType,
  FacilitySpec,
  FacilityType,
  GridCoord,
  HalfMapPreset,
  SmashTimingGrade,
  StoryStageDef,
  TimingJudgement,
  UnitSpec,
  UnitType,
} from './types';

/**
 * 10x12 Tactical Grid (10 cols wide x 12 rows deep = 10x6 per side):
 * - 3 distinct lanes (Left Flank, Center Kill-Zone, Right Flank)
 * - Deep enough for Scouting -> Trap Reading -> Baiting/Flanking -> Breach & Core Crash!
 */
export const GRID = {
  cols: 10,
  rows: 12,
  halfRows: 6,
  cellSize: 2.2,
  boardWidth: 10 * 2.2, // 22.0
  boardDepth: 12 * 2.2, // 26.4
  halfWidth: (10 * 2.2) / 2, // 11.0
  halfDepth: (12 * 2.2) / 2, // 13.2
  wallHeight: 6.4,
  p1HalfRows: [6, 7, 8, 9, 10, 11] as readonly number[],
  p2HalfRows: [0, 1, 2, 3, 4, 5] as readonly number[],
  p1SpawnRows: [9, 10, 11] as readonly number[],
  p2SpawnRows: [0, 1, 2] as readonly number[],
};

export const MAP_BUDGET_MAX = 14;
export const TURN_MAX_AP = 2;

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
  fixedDt: 1 / 60, // Deterministic fixed step shared identically by trajectory preview & live physics!
  gravity: -28.0,
  groundFrictionExp: 11.0, // High ground grip: units barely slide on the ground!
  groundFrictionLinear: 28.0,
  airDragPerSec: 0.14,
  stopSpeedThreshold: 0.45,
  minBounceDownSpeed: 2.3,
  comboBounceDownSpeed: 4.5,
  maxTurnDurationSec: 10.5,
  subSteps: 4,
};

export const AIM_RANGE = {
  min: 0.28,
  max: 1.28,
  default: 0.85,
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
  tank: {
    type: 'tank',
    name: 'TANK',
    roleLabel: '移動3・罠突破＆不動盾',
    detailDesc:
      '罠や敵迎撃を踏んでも重装甲で耐えきり迎撃を消費させる突破役。味方の背後に立てば吹き飛んだ味方を受け止める。',
    moveRange: 3,
    attackRange: 1,
    isRanged: false,
    radius: 0.8,
    height: 1.72,
    mass: 2.8,
    knockbackResist: 0.28,
    isAnchor: true,
    maxHp: 1900,
    smashDamage: 170,
    smashHorizontalSpeed: 16.0,
    smashUpwardVy: 6.5,
    smashFanHalfAngle: (46 * Math.PI) / 180,
    followDamage: 165,
    restitution: 0.42,
  },
  power: {
    type: 'power',
    name: 'POWER',
    roleLabel: '移動4・正面迎撃＆強吹飛',
    detailDesc:
      '正面3マスに侵入した敵を自動で弾き返すカウンター持ち。敵の側面・背面へ回り込んでスマッシュすると裏取りボーナス(+30%)。',
    moveRange: 4,
    attackRange: 1,
    isRanged: false,
    radius: 0.72,
    height: 1.64,
    mass: 1.45,
    knockbackResist: 0.88,
    isAnchor: false,
    maxHp: 1400,
    smashDamage: 225,
    smashHorizontalSpeed: 23.0,
    smashUpwardVy: 8.2,
    smashFanHalfAngle: (52 * Math.PI) / 180,
    followDamage: 190,
    restitution: 0.58,
  },
  sniper: {
    type: 'sniper',
    name: 'SNIPER',
    roleLabel: '移動3・直線迎撃＆狙撃4',
    detailDesc:
      '向いている直線4マス(屋上5マス)を自動迎撃監視し、射線に入った敵を罠や壁へ吹き飛ばす。建物裏からの回り込みに弱い。',
    moveRange: 3,
    attackRange: 4,
    isRanged: true,
    radius: 0.6,
    height: 1.44,
    mass: 1.0,
    knockbackResist: 1.0,
    isAnchor: false,
    maxHp: 950,
    smashDamage: 185,
    smashHorizontalSpeed: 19.5,
    smashUpwardVy: 7.4,
    smashFanHalfAngle: (34 * Math.PI) / 180,
    followDamage: 220,
    restitution: 0.58,
  },
  tricker: {
    type: 'tricker',
    name: 'TRICKER',
    roleLabel: '移動5・斥候＆対空迎撃',
    detailDesc:
      '広い移動と視界で未確認の罠や迎撃ラインを暴く斥候兼裏取り役。バネ罠やジャンプ台で浮いた敵へ自動で対空追撃を決める。',
    moveRange: 5,
    attackRange: 1,
    isRanged: false,
    radius: 0.5,
    height: 1.14,
    mass: 0.82,
    knockbackResist: 1.06,
    isAnchor: false,
    maxHp: 900,
    smashDamage: 155,
    smashHorizontalSpeed: 15.5,
    smashUpwardVy: 18.2,
    smashFanHalfAngle: (62 * Math.PI) / 180,
    followDamage: 260,
    restitution: 0.65,
  },
};

export const FOLLOW_ZONES = {
  allyCellLinkRadius: GRID.cellSize * 0.62,
  power: {
    radius: GRID.cellSize * 0.88,
    maxHeight: 1.9,
  },
  sniper: {
    halfWidth: GRID.cellSize * 0.36,
    length: GRID.cellSize * 5.2,
    minY: 0.0,
    maxY: 3.8,
  },
  tricker: {
    radius: GRID.cellSize * 1.15,
    ringCenterY: 3.1,
    minEnemyBottomY: 0.85,
    maxEnemyBottomY: 5.6,
  },
  tank: {
    radius: GRID.cellSize * 0.85,
    maxHeight: 2.0,
  },
};

export const FACILITY_SPECS: Record<FacilityType, FacilitySpec> = {
  hq: {
    type: 'hq',
    name: '本丸コア',
    shortDesc: '2×2拠点 / 直接攻撃に硬く、敵の激突(CORE CRASH)で装甲粉砕',
    spanCols: 2,
    spanRows: 2,
    height: 3.5,
    blocksMovement: true,
    climbable: false,
    cost: 0,
    maxDurability: 2400,
  },
  block: {
    type: 'block',
    name: '大型ビル',
    shortDesc: '2×2登頂可(移動+1) / 遮蔽＆本丸擬装＆高台拠点',
    spanCols: 2,
    spanRows: 2,
    height: 2.4,
    blocksMovement: true,
    climbable: true,
    cost: 2,
    maxDurability: 999999,
  },
  tower: {
    type: 'tower',
    name: '高台ビル',
    shortDesc: '1×1登頂可(移動+1) / 屋上から射程+1で迎撃監視',
    spanCols: 1,
    spanRows: 1,
    height: 2.2,
    blocksMovement: true,
    climbable: true,
    cost: 1,
    maxDurability: 999999,
  },
  bumper: {
    type: 'bumper',
    name: '片面バンパー',
    shortDesc: '高層1×1 / 表面:超反射・裏面:吸収(キルゾーン壁)',
    spanCols: 1,
    spanRows: 1,
    height: 4.8,
    blocksMovement: true,
    climbable: false,
    cost: 2,
    maxDurability: 999999,
  },
  springtrap: {
    type: 'springtrap',
    name: 'バネ罠',
    shortDesc: '1×1隠密罠 / 敵が踏むと即作動し矢印方向へ弾き飛ばす(耐久2)',
    spanCols: 1,
    spanRows: 1,
    height: 0.34,
    blocksMovement: false,
    climbable: false,
    isFloorTrap: true,
    cost: 2,
    maxDurability: 2,
  },
  spike: {
    type: 'spike',
    name: 'トゲブロック',
    shortDesc: '1×1罠壁 / 反射大ダメ・2回衝突で周囲へ大爆発',
    spanCols: 1,
    spanRows: 1,
    height: 2.35,
    blocksMovement: true,
    climbable: false,
    cost: 2,
    maxDurability: 2,
  },
  jumppad: {
    type: 'jumppad',
    name: 'ジャンプ台',
    shortDesc: '1×1床 / 吹飛通過で上空へ打上(TRICKER対空と連携)',
    spanCols: 1,
    spanRows: 1,
    height: 0.56,
    blocksMovement: false,
    climbable: false,
    cost: 1,
    maxDurability: 999999,
  },
  accel: {
    type: 'accel',
    name: '加速ブロック',
    shortDesc: '1×1床 / 順方向:強加速・逆走:ブレーキ減速',
    spanCols: 1,
    spanRows: 1,
    height: 0.32,
    blocksMovement: false,
    climbable: false,
    cost: 1,
    maxDurability: 999999,
  },
};

export const UNIT_TYPE_LIST: UnitType[] = ['tank', 'power', 'sniper', 'tricker'];

export const EDITABLE_FACILITY_LIST: EditableFacilityType[] = [
  'block',
  'tower',
  'springtrap',
  'bumper',
  'spike',
  'jumppad',
  'accel',
];

/**
 * 10x6 Half-Map Presets (localCol 0..9, localRow 0..5):
 * Every map features a deliberate Kill-Zone Trap + Decoy 2x2 + Flanking Route!
 */
export const DEFAULT_HALF_MAPS: HalfMapPreset[] = [
  {
    id: 'crossfire_trap',
    name: '十字トラップ',
    hqLocalCol: 6,
    hqLocalRow: 3,
    items: [
      { type: 'block', localCol: 1, localRow: 3, localYaw: 0 }, // Decoy 2x2 & Left Flank Cover (cost 2)
      { type: 'tower', localCol: 4, localRow: 2, localYaw: 0 }, // Center Sniper Perch (cost 1)
      { type: 'springtrap', localCol: 5, localRow: 1, localYaw: Math.PI / 2 }, // Flings intruder right into Spike/Bumper! (cost 2)
      { type: 'bumper', localCol: 8, localRow: 1, localYaw: -Math.PI / 2 }, // Rebounds back into center! (cost 2)
      { type: 'spike', localCol: 7, localRow: 2, localYaw: Math.PI }, // Center-Right Spike (cost 2)
      { type: 'springtrap', localCol: 2, localRow: 1, localYaw: Math.PI / 2 }, // Left-approach trap (cost 2)
      { type: 'jumppad', localCol: 4, localRow: 0, localYaw: Math.PI }, // Front aerial launcher (cost 1)
      { type: 'tower', localCol: 0, localRow: 1, localYaw: 0 }, // Left wing watchtower (cost 1)
    ], // Total cost = 13 / 14
  },
  {
    id: 'sniper_citadel',
    name: '高台スナイプ要塞',
    hqLocalCol: 4,
    hqLocalRow: 4,
    items: [
      { type: 'block', localCol: 7, localRow: 3, localYaw: 0 }, // Right decoy 2x2 (cost 2)
      { type: 'block', localCol: 1, localRow: 2, localYaw: 0 }, // Left cover 2x2 (cost 2)
      { type: 'tower', localCol: 3, localRow: 1, localYaw: 0 }, // Left-center Sniper Tower (cost 1)
      { type: 'tower', localCol: 6, localRow: 1, localYaw: 0 }, // Right-center Sniper Tower (cost 1)
      { type: 'springtrap', localCol: 4, localRow: 1, localYaw: -Math.PI / 2 }, // Flings into Left Tower/Spike (cost 2)
      { type: 'springtrap', localCol: 5, localRow: 1, localYaw: Math.PI / 2 }, // Flings into Right Tower/Spike (cost 2)
      { type: 'spike', localCol: 4, localRow: 2, localYaw: Math.PI }, // Mid Spike (cost 2)
      { type: 'accel', localCol: 0, localRow: 1, localYaw: Math.PI }, // Left flank booster (cost 1)
    ], // Total cost = 13 / 14
  },
  {
    id: 'pinball_labyrinth',
    name: 'バンパー迷宮',
    hqLocalCol: 2,
    hqLocalRow: 3,
    items: [
      { type: 'block', localCol: 7, localRow: 3, localYaw: 0 }, // Right decoy 2x2 (cost 2)
      { type: 'bumper', localCol: 1, localRow: 1, localYaw: Math.PI / 2 }, // Left pinball bumper (cost 2)
      { type: 'bumper', localCol: 5, localRow: 1, localYaw: -Math.PI / 2 }, // Mid pinball bumper (cost 2)
      { type: 'springtrap', localCol: 3, localRow: 0, localYaw: Math.PI / 2 }, // Launches into bumper corridor! (cost 2)
      { type: 'spike', localCol: 3, localRow: 2, localYaw: Math.PI }, // Corridor Spike (cost 2)
      { type: 'accel', localCol: 4, localRow: 1, localYaw: -Math.PI / 2 }, // Accelerates across corridor (cost 1)
      { type: 'tower', localCol: 6, localRow: 2, localYaw: 0 }, // Overwatch tower (cost 1)
      { type: 'jumppad', localCol: 8, localRow: 1, localYaw: -Math.PI / 2 }, // Right ambush launcher (cost 1)
    ], // Total cost = 13 / 14
  },
  {
    id: 'custom_1',
    name: 'カスタム防衛陣',
    hqLocalCol: 4,
    hqLocalRow: 3,
    items: [
      { type: 'block', localCol: 0, localRow: 3, localYaw: 0 }, // cost 2
      { type: 'tower', localCol: 3, localRow: 1, localYaw: 0 }, // cost 1
      { type: 'tower', localCol: 6, localRow: 1, localYaw: 0 }, // cost 1
      { type: 'springtrap', localCol: 4, localRow: 1, localYaw: Math.PI / 2 }, // cost 2
      { type: 'bumper', localCol: 8, localRow: 2, localYaw: -Math.PI / 2 }, // cost 2
      { type: 'spike', localCol: 5, localRow: 2, localYaw: Math.PI }, // cost 2
      { type: 'jumppad', localCol: 2, localRow: 1, localYaw: Math.PI }, // cost 1
    ], // Total cost = 11 / 14
  },
];

export const STORY_STAGES: StoryStageDef[] = [
  {
    id: 'stage_1',
    stageNum: 1,
    title: 'STAGE 1: 十字トラップ偵察戦',
    subtitle: '中央のバネ罠と監視線を読み、左翼ビルから裏をかけ',
    difficulty: 1,
    enemySquad: ['power', 'sniper', 'tricker'],
    enemyMap: DEFAULT_HALF_MAPS[0],
  },
  {
    id: 'stage_2',
    stageNum: 2,
    title: 'STAGE 2: バンパー迷宮の重装壁',
    subtitle: 'タンクで迎撃を受け止め、迷宮の側面ルートを突破せよ',
    difficulty: 2,
    enemySquad: ['tank', 'power', 'sniper'],
    enemyMap: DEFAULT_HALF_MAPS[2],
  },
  {
    id: 'stage_3',
    stageNum: 3,
    title: 'STAGE 3: 双塔スナイパー監視網',
    subtitle: '2本の高台から張られた狙撃ラインを遮蔽物で切り抜けろ',
    difficulty: 3,
    enemySquad: ['tank', 'sniper', 'sniper'],
    enemyMap: DEFAULT_HALF_MAPS[1],
  },
  {
    id: 'stage_4',
    stageNum: 4,
    title: 'STAGE 4: 伏兵トリッカー迎撃陣',
    subtitle: 'バネ罠からの対空連携を回避し、本丸へ敵を叩き込め',
    difficulty: 4,
    enemySquad: ['tricker', 'tricker', 'power'],
    enemyMap: DEFAULT_HALF_MAPS[3],
  },
  {
    id: 'stage_5',
    stageNum: 5,
    title: 'STAGE 5: A級本丸・最終要塞区',
    subtitle: '複合トラップと鉄壁迎撃の裏をかき、敵コアを粉砕せよ',
    difficulty: 5,
    enemySquad: ['tank', 'power', 'sniper'],
    enemyMap: {
      id: 'boss_map',
      name: '最終要塞',
      hqLocalCol: 4,
      hqLocalRow: 4,
      items: [
        { type: 'block', localCol: 0, localRow: 3, localYaw: 0 }, // cost 2
        { type: 'block', localCol: 8, localRow: 3, localYaw: 0 }, // cost 2
        { type: 'tower', localCol: 3, localRow: 2, localYaw: 0 }, // cost 1
        { type: 'tower', localCol: 6, localRow: 2, localYaw: 0 }, // cost 1
        { type: 'springtrap', localCol: 4, localRow: 1, localYaw: Math.PI / 2 }, // cost 2
        { type: 'springtrap', localCol: 5, localRow: 1, localYaw: -Math.PI / 2 }, // cost 2
        { type: 'spike', localCol: 2, localRow: 1, localYaw: Math.PI }, // cost 2
        { type: 'bumper', localCol: 7, localRow: 1, localYaw: -Math.PI / 2 }, // cost 2
      ], // Total cost = 14 / 14
    },
  },
];

const MAPS_STORAGE_KEY = 'smash_borders_3d_half_maps_v3_10x6';
const DECK_STORAGE_KEY = 'smash_borders_3d_deck_v1';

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
    // Ignore
  }
}

export function loadPlayerConfig(): { mapIdx: number; squad: UnitType[] } {
  try {
    const raw = localStorage.getItem(DECK_STORAGE_KEY);
    if (!raw) return { mapIdx: 0, squad: ['tank', 'sniper', 'tricker'] };
    const p = JSON.parse(raw) as { mapIdx?: number; squad?: UnitType[] };
    const mapIdx =
      typeof p.mapIdx === 'number' && p.mapIdx >= 0 && p.mapIdx < 4
        ? p.mapIdx
        : 0;
    const squad =
      Array.isArray(p.squad) && p.squad.length === 3
        ? p.squad
        : (['tank', 'sniper', 'tricker'] as UnitType[]);
    return { mapIdx, squad };
  } catch {
    return { mapIdx: 0, squad: ['tank', 'sniper', 'tricker'] };
  }
}

export function savePlayerConfig(mapIdx: number, squad: UnitType[]): void {
  try {
    localStorage.setItem(DECK_STORAGE_KEY, JSON.stringify({ mapIdx, squad }));
  } catch {
    // Ignore
  }
}

export const TIMING_ZONES: {
  minVal: number;
  grade: SmashTimingGrade;
  decayMult: number;
  bounceBonus: number;
  damageMult: number;
  color: string;
}[] = [
  {
    minVal: 0.88,
    grade: 'PERFECT',
    decayMult: 0.52,
    bounceBonus: 0.11,
    damageMult: 1.45,
    color: '#ef4444',
  },
  {
    minVal: 0.66,
    grade: 'GREAT',
    decayMult: 0.74,
    bounceBonus: 0.05,
    damageMult: 1.22,
    color: '#facc15',
  },
  {
    minVal: 0.34,
    grade: 'GOOD',
    decayMult: 1.0,
    bounceBonus: 0.0,
    damageMult: 1.0,
    color: '#38bdf8',
  },
  {
    minVal: 0.0,
    grade: 'BAD',
    decayMult: 1.42,
    bounceBonus: -0.06,
    damageMult: 0.78,
    color: '#cbd5e1',
  },
];

export function evaluateTimingGauge(val01: number): TimingJudgement {
  for (const z of TIMING_ZONES) {
    if (val01 >= z.minVal) {
      return {
        grade: z.grade,
        decayMult: z.decayMult,
        bounceBonus: z.bounceBonus,
        damageMult: z.damageMult,
        color: z.color,
      };
    }
  }
  const last = TIMING_ZONES[TIMING_ZONES.length - 1];
  return {
    grade: last.grade,
    decayMult: last.decayMult,
    bounceBonus: last.bounceBonus,
    damageMult: last.damageMult,
    color: last.color,
  };
}
