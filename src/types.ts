export type PlayerId = 1 | 2;

export type UnitType = 'tank' | 'power' | 'sniper' | 'tricker';

export type FacilityType =
  | 'hq'
  | 'block'
  | 'tower'
  | 'bumper'
  | 'accel'
  | 'jumppad'
  | 'spike';

export type EditableFacilityType = Exclude<FacilityType, 'hq'>;

export type LobbyTab = 'story' | 'map' | 'chara' | 'online' | 'local';

export type BattleMode = 'story' | 'online_rank' | 'online_code' | 'local';

/**
 * Game Flow:
 * - lobby       : Pre-battle Home UI with 5 bottom tabs (Story, Map, Chara, Online, Local)
 * - handoff     : Turn privacy curtain for Local 2P Pass & Play (protects Fog of War)
 * - tactics     : State A — 2D Tactical Map View (Blue circles = move range, Red circles = attack targets, Fog of War)
 * - smash_aim   : State B — Fullscreen 3D TPS Smash/Snipe View (Fan, swipe angle, parabola + reticle, timing gauge)
 * - physics     : State C — Fullscreen 3D Physics & Chain View -> returns to State A
 * - game_over   : Battle Result (Story clear / Online trophy gain / Local winner)
 */
export type GamePhase =
  | 'lobby'
  | 'handoff'
  | 'tactics'
  | 'smash_aim'
  | 'physics'
  | 'game_over';

export type VictoryReason = 'hq_destroyed' | 'annihilation';

export type SmashTimingGrade = 'PERFECT' | 'GREAT' | 'GOOD' | 'BAD';

export interface TimingJudgement {
  grade: SmashTimingGrade;
  speedMult: number;
  damageMult: number;
  color: string;
}

export interface GridCoord {
  col: number; // 0..7
  row: number; // 0..7
}

export interface ReachableCell extends GridCoord {
  cost: number;
  elevation: number;
  isClimb: boolean;
}

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface UnitSpec {
  type: UnitType;
  name: string;
  roleLabel: string;
  detailDesc: string;
  moveRange: number;
  attackRange: number; // 1 = melee (8-adjacent), 4 = Sniper ranged!
  isRanged: boolean;
  radius: number;
  height: number;
  mass: number;
  knockbackResist: number;
  isAnchor: boolean;
  maxHp: number;
  smashDamage: number;
  smashHorizontalSpeed: number;
  smashUpwardVy: number;
  smashFanHalfAngle: number;
  followDamage: number;
  restitution: number;
}

export interface UnitState {
  id: string;
  owner: PlayerId;
  type: UnitType;
  hp: number;
  maxHp: number;
  moveRange: number;
  attackRange: number;
  isRanged: boolean;
  radius: number;
  height: number;
  mass: number;
  knockbackResist: number;
  isAnchor: boolean;
  col: number;
  row: number;
  x: number;
  y: number; // Ground = 0, Rooftop = facility.height!
  z: number;
  vx: number;
  vy: number;
  vz: number;
  yaw: number;
  alive: boolean;
  flying: boolean;
  followUpUsed: boolean;
  slamBounceBoost: boolean;
  wallHitCooldown: number;
  groundBounceCooldown: number;
  panelCooldowns: Record<string, number>;
  facilityTriggerCounts: Record<string, number>;
  unitHitCooldowns: Record<string, number>;
  lungeTimer: number;
  lungeDirX: number;
  lungeDirZ: number;
}

export interface FacilitySpec {
  type: FacilityType;
  name: string;
  shortDesc: string;
  spanCols: number;
  spanRows: number;
  height: number;
  blocksMovement: boolean;
  climbable: boolean; // Units can climb onto roof by spending +1 extra move cost!
  cost: number;
  maxDurability: number;
}

export interface FacilityState {
  id: string;
  owner: PlayerId | 0;
  type: FacilityType;
  col: number;
  row: number;
  spanCols: number;
  spanRows: number;
  x: number;
  z: number;
  width: number;
  depth: number;
  yaw: number;
  height: number;
  blocksMovement: boolean;
  climbable: boolean;
  durability: number;
  maxDurability: number;
  animTimer: number;
  revealedBy: Record<PlayerId, boolean>; // Fog of war: presence known, type unknown until scouted!
}

export interface HalfMapPlacement {
  type: EditableFacilityType;
  localCol: number;
  localRow: number;
  localYaw: number;
}

export interface HalfMapPreset {
  id: string;
  name: string;
  hqLocalCol: number;
  hqLocalRow: number;
  items: HalfMapPlacement[];
}

export interface StoryStageDef {
  id: string;
  stageNum: number;
  title: string;
  subtitle: string;
  difficulty: number; // 1..5
  enemySquad: UnitType[];
  enemyMap: HalfMapPreset;
}

export type SmashTarget =
  | { kind: 'unit'; unitId: string }
  | { kind: 'hq'; facilityId: string };

export interface TrajectoryResult {
  points: Vec3[];
  hitPoint: Vec3 | null;
  hitNormal: Vec3 | null;
  reflectPoints: Vec3[];
  hitsEnemyHq: boolean;
  landingCell: GridCoord | null;
}

export interface PhysicsEvent {
  kind:
    | 'smash'
    | 'snipe_shot'
    | 'hq_direct_smash'
    | 'hq_crash'
    | 'hq_destroy'
    | 'anchor_stop'
    | 'wall'
    | 'roof_bounce'
    | 'ground_bounce'
    | 'bumper_front'
    | 'bumper_back'
    | 'block_bounce'
    | 'accel'
    | 'jumppad'
    | 'spike_hit'
    | 'spike_explode'
    | 'follow_power'
    | 'follow_sniper'
    | 'follow_tricker'
    | 'follow_tank'
    | 'enemy_chain'
    | 'ko';
  position: Vec3;
  sourcePos?: Vec3;
  damage?: number;
  combo?: number;
  label?: string;
  color?: string;
  shakeIntensity?: number;
  hitStopSec?: number;
  targetUnitId?: string;
  targetFacilityId?: string;
  aerialKo?: boolean;
  spikeKo?: boolean;
}

export interface MatchStats {
  maxCombo: number;
  totalFollowUpsInBestTurn: number;
  currentTurnFollowUps: number;
  aerialKos: number;
  spikeKos: number;
  hqCrashHits: number;
  turnsPlayed: number;
}

export interface AchievementDef {
  id: string;
  title: string;
  conditionText: string;
  unlockHint: string;
}

export interface SaveData {
  unlockedAchievements: string[];
  bestComboEver: number;
  totalMatches: number;
  totalAerialKos: number;
  clearedStages: string[];
  trophies: number;
}
