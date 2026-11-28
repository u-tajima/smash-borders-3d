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

export const GRID = {
  cols: 8,
  rows: 8,
  cellSize: 2.4,
  boardSize: 8 * 2.4,
  halfBoard: (8 * 2.4) / 2,
  wallHeight: 6.4,
  p1HalfRows: [4, 5, 6, 7] as readonly number[],
  p2HalfRows: [0, 1, 2, 3] as readonly number[],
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
  const row = Math.round(z / GRID.rows - 0.5 + GRID.rows * 0.5); // simplified exact below
  void row;
  const exactRow = Math.round(z / GRID.cellSize + (GRID.rows - 1) * 0.5);
  return {
    col: Math.max(0, Math.min(GRID.cols - 1, col)),
    row: Math.max(0, Math.min(GRID.rows - 1, exactRow)),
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
  tank: {
    type: 'tank',
    name: 'TANK',
    roleLabel: '移動3・不動アンカー',
    detailDesc: '自身がほぼ吹き飛ばず、後方に立つと吹き飛んできた味方を受け止めて止める重装盾役。',
    moveRange: 3,
    attackRange: 1,
    isRanged: false,
    radius: 0.86,
    height: 1.76,
    mass: 2.6,
    knockbackResist: 0.34,
    isAnchor: true,
    maxHp: 1750,
    smashDamage: 175,
    smashHorizontalSpeed: 16.5,
    smashUpwardVy: 6.8,
    smashFanHalfAngle: (46 * Math.PI) / 180,
    followDamage: 165,
    restitution: 0.42,
  },
  power: {
    type: 'power',
    name: 'POWER',
    roleLabel: '移動3・強吹飛アタッカー',
    detailDesc: '高い攻撃力と強烈な水平吹き飛ばしを持ち、敵を本丸や壁へ叩き込む主力近接職。',
    moveRange: 3,
    attackRange: 1,
    isRanged: false,
    radius: 0.78,
    height: 1.68,
    mass: 1.45,
    knockbackResist: 0.92,
    isAnchor: false,
    maxHp: 1350,
    smashDamage: 225,
    smashHorizontalSpeed: 22.0,
    smashUpwardVy: 8.2,
    smashFanHalfAngle: (52 * Math.PI) / 180,
    followDamage: 185,
    restitution: 0.58,
  },
  sniper: {
    type: 'sniper',
    name: 'SNIPER',
    roleLabel: '移動3・遠距離狙撃(射程4)',
    detailDesc: '離れた敵や本丸を遠距離スマッシュ狙撃できる。建物の上に登ると射程+1＆障害物越しに狙撃可能。',
    moveRange: 3,
    attackRange: 4, // Ranged attack! (+1 = 5 when standing on a building roof!)
    isRanged: true,
    radius: 0.64,
    height: 1.46,
    mass: 1.0,
    knockbackResist: 1.0,
    isAnchor: false,
    maxHp: 900,
    smashDamage: 180,
    smashHorizontalSpeed: 18.5,
    smashUpwardVy: 7.2,
    smashFanHalfAngle: (32 * Math.PI) / 180,
    followDamage: 210,
    restitution: 0.58,
  },
  tricker: {
    type: 'tricker',
    name: 'TRICKER',
    roleLabel: '移動5・索敵＆高打上',
    detailDesc: '広い移動距離で敵陣の霧を晴らす斥候役。建物にも素早く登れ、対空リング連携で敵を叩き落とす。',
    moveRange: 5,
    attackRange: 1,
    isRanged: false,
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
    shortDesc: '2×2拠点 / 破壊で勝利・敵激突で特大ダメ',
    spanCols: 2,
    spanRows: 2,
    height: 3.5,
    blocksMovement: true,
    climbable: false,
    cost: 0,
    maxDurability: 2600,
  },
  block: {
    type: 'block',
    name: '大型ビル',
    shortDesc: '2×2登頂可(移動+1) / 2×2擬装＆高台狙撃用',
    spanCols: 2,
    spanRows: 2,
    height: 2.4,
    blocksMovement: true,
    climbable: true, // Units can climb onto roof!
    cost: 2,
    maxDurability: 999999,
  },
  tower: {
    type: 'tower',
    name: '高台ビル',
    shortDesc: '1×1登頂可(移動+1) / 屋上から遠距離狙撃',
    spanCols: 1,
    spanRows: 1,
    height: 2.2,
    blocksMovement: true,
    climbable: true, // 1x1 climbable sniper perch!
    cost: 1,
    maxDurability: 999999,
  },
  bumper: {
    type: 'bumper',
    name: '片面バンパー',
    shortDesc: '高層1×1(登頂不可) / 表面:超反射・裏面:吸収',
    spanCols: 1,
    spanRows: 1,
    height: 4.8,
    blocksMovement: true,
    climbable: false,
    cost: 2,
    maxDurability: 999999,
  },
  spike: {
    type: 'spike',
    name: 'トゲブロック',
    shortDesc: '1×1罠 / 反射ダメ・2回衝突で爆発',
    spanCols: 1,
    spanRows: 1,
    height: 2.35,
    blocksMovement: true,
    climbable: false,
    cost: 1,
    maxDurability: 2,
  },
  jumppad: {
    type: 'jumppad',
    name: 'ジャンプ台',
    shortDesc: '1×1床 / 吹飛通過で上空へ放物線打上',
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
    shortDesc: '1×1床 / 順方向:強加速・逆走:減速',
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
  'bumper',
  'spike',
  'jumppad',
  'accel',
];

// Every preset includes at least one 2x2 'block' so under Fog of War the opponent sees multiple 2x2 [?] silhouettes!
export const DEFAULT_HALF_MAPS: HalfMapPreset[] = [
  {
    id: 'fortress_std',
    name: '要塞フロント',
    hqLocalCol: 5,
    hqLocalRow: 2,
    items: [
      { type: 'block', localCol: 1, localRow: 2, localYaw: 0 }, // Decoy 2x2 building!
      { type: 'tower', localCol: 3, localRow: 1, localYaw: 0 }, // Climbable sniper perch!
      { type: 'spike', localCol: 5, localRow: 0, localYaw: Math.PI },
      { type: 'jumppad', localCol: 6, localRow: 1, localYaw: Math.PI },
      { type: 'bumper', localCol: 0, localRow: 1, localYaw: Math.PI / 2 },
    ],
  },
  {
    id: 'sniper_highground',
    name: '高台スナイプ陣',
    hqLocalCol: 2,
    hqLocalRow: 2,
    items: [
      { type: 'block', localCol: 5, localRow: 2, localYaw: 0 }, // Decoy 2x2 + Sniper roof!
      { type: 'tower', localCol: 1, localRow: 1, localYaw: 0 },
      { type: 'tower', localCol: 4, localRow: 1, localYaw: 0 },
      { type: 'spike', localCol: 2, localRow: 0, localYaw: Math.PI },
      { type: 'accel', localCol: 6, localRow: 0, localYaw: Math.PI },
      { type: 'jumppad', localCol: 0, localRow: 2, localYaw: Math.PI },
    ],
  },
  {
    id: 'corridor_rebound',
    name: 'バンパー回廊',
    hqLocalCol: 5,
    hqLocalRow: 2,
    items: [
      { type: 'block', localCol: 1, localRow: 1, localYaw: 0 },
      { type: 'bumper', localCol: 7, localRow: 1, localYaw: -Math.PI / 2 },
      { type: 'tower', localCol: 4, localRow: 1, localYaw: 0 },
      { type: 'accel', localCol: 3, localRow: 0, localYaw: Math.PI },
      { type: 'spike', localCol: 5, localRow: 1, localYaw: Math.PI },
    ],
  },
  {
    id: 'custom_1',
    name: 'カスタムマップ',
    hqLocalCol: 3,
    hqLocalRow: 2,
    items: [
      { type: 'block', localCol: 0, localRow: 2, localYaw: 0 },
      { type: 'tower', localCol: 5, localRow: 1, localYaw: 0 },
      { type: 'bumper', localCol: 6, localRow: 2, localYaw: -Math.PI / 2 },
      { type: 'jumppad', localCol: 3, localRow: 0, localYaw: Math.PI },
      { type: 'spike', localCol: 4, localRow: 0, localYaw: Math.PI },
    ],
  },
];

export const STORY_STAGES: StoryStageDef[] = [
  {
    id: 'stage_1',
    stageNum: 1,
    title: 'STAGE 1: 市街地偵察戦',
    subtitle: '視界を広げて敵本丸の位置を突き止めろ',
    difficulty: 1,
    enemySquad: ['power', 'sniper', 'tricker'],
    enemyMap: DEFAULT_HALF_MAPS[0],
  },
  {
    id: 'stage_2',
    stageNum: 2,
    title: 'STAGE 2: 不動の重装防衛線',
    subtitle: 'アンカー特性を持つTANKの壁を崩せ',
    difficulty: 2,
    enemySquad: ['tank', 'tank', 'sniper'],
    enemyMap: DEFAULT_HALF_MAPS[2],
  },
  {
    id: 'stage_3',
    stageNum: 3,
    title: 'STAGE 3: 高台スナイパー要塞',
    subtitle: 'ビル屋上からの遠距離狙撃をかいくぐれ',
    difficulty: 3,
    enemySquad: ['tank', 'sniper', 'sniper'],
    enemyMap: DEFAULT_HALF_MAPS[1],
  },
  {
    id: 'stage_4',
    stageNum: 4,
    title: 'STAGE 4: 強襲トリッカー遊撃隊',
    subtitle: '高速移動からの対空連携に注意せよ',
    difficulty: 4,
    enemySquad: ['tricker', 'tricker', 'power'],
    enemyMap: DEFAULT_HALF_MAPS[3],
  },
  {
    id: 'stage_5',
    stageNum: 5,
    title: 'STAGE 5: A級本丸・最終防衛区',
    subtitle: '敵を本丸へ叩き込みコアを粉砕せよ',
    difficulty: 5,
    enemySquad: ['tank', 'power', 'sniper'],
    enemyMap: {
      id: 'boss_map',
      name: '最終要塞',
      hqLocalCol: 3,
      hqLocalRow: 2,
      items: [
        { type: 'block', localCol: 0, localRow: 2, localYaw: 0 },
        { type: 'block', localCol: 6, localRow: 2, localYaw: 0 },
        { type: 'tower', localCol: 2, localRow: 1, localYaw: 0 },
        { type: 'tower', localCol: 5, localRow: 1, localYaw: 0 },
        { type: 'spike', localCol: 3, localRow: 1, localYaw: Math.PI },
        { type: 'spike', localCol: 4, localRow: 1, localYaw: Math.PI },
      ],
    },
  },
];

const MAPS_STORAGE_KEY = 'smash_borders_3d_half_maps_v2';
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
