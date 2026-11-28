export type PlayerId = 1 | 2;

export type UnitType = 'power' | 'sniper' | 'tricker' | 'tank';

export type FacilityType = 'hq' | 'bumper' | 'accel' | 'jumppad' | 'spike' | 'block';

export type EditableFacilityType = Exclude<FacilityType, 'hq'>;

/**
 * Game Flow & Explicit State Separation:
 * - setup       : P1 / P2 select pre-built half-map (or open map_edit) & 3-unit squad
 * - map_edit    : 3D 8x4 Half-Map Editor saved to localStorage
 * - placement   : P1 / P2 place 3 units onto their assembled half-map
 * - tactics     : State A (Overview camera: move unit, tap attackable enemy OR enemy HQ -> State B, or Wait)
 * - smash_aim   : State B (TPS camera behind attacker, swipe angle, 3D parabola + hit reticle, timing gauge + SMASH! / Cancel)
 * - physics     : State C (3D flight, Tank anchor stop, HQ crash damage, cuboid side/roof bounce, ally follow-ups -> next turn State A)
 * - game_over   : Victory by Enemy Annihilation OR HQ Destruction
 */
export type GamePhase =
  | 'setup'
  | 'map_edit'
  | 'placement'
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

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface UnitSpec {
  type: UnitType;
  name: string;
  roleLabel: string;
  moveRange: number;
  radius: number;
  height: number;
  mass: number;
  knockbackResist: number; // 1.0 = normal, 0.34 = Tank heavy knockback resistance!
  isAnchor: boolean; // Catches & stops flying teammates!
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
  radius: number;
  height: number;
  mass: number;
  knockbackResist: number;
  isAnchor: boolean;
  col: number;
  row: number;
  x: number;
  y: number;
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
  durability: number;
  maxDurability: number;
  animTimer: number;
}

/**
 * Half-board map blueprint (8 cols x 4 localRows: localRow 0 = center frontline, localRow 3 = back wall).
 */
export interface HalfMapPlacement {
  type: EditableFacilityType;
  localCol: number; // 0..7
  localRow: number; // 0..3
  localYaw: number; // Multiples of PI/2 (Math.PI = facing opponent in P1 view)
}

export interface HalfMapPreset {
  id: string;
  name: string;
  hqLocalCol: number; // 2x2 HQ occupies localCol..localCol+1, localRow..localRow+1
  hqLocalRow: number; // 1 or 2 (so 2x2 stays inside 0..3)
  items: HalfMapPlacement[];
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
}
