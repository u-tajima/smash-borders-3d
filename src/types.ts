export type PlayerId = 1 | 2;

export type UnitType = 'tank' | 'power' | 'sniper' | 'tricker';

export type FacilityType =
  | 'hq'
  | 'block'
  | 'tower'
  | 'bumper'
  | 'springtrap'
  | 'accel'
  | 'jumppad'
  | 'spike';

export type EditableFacilityType = Exclude<FacilityType, 'hq'>;

export type LobbyTab = 'story' | 'map' | 'chara' | 'online' | 'local';

export type BattleMode = 'story' | 'online_rank' | 'online_code' | 'local';

/**
 * Game Flow:
 * - lobby       : Pre-battle Home UI with 5 bottom tabs (Map, Chara, Story, Online, Local)
 * - handoff     : Turn privacy curtain for Local 2P Pass & Play (protects Fog of War)
 * - tactics     : State A — 10x12 2D Tactical Map View (2 AP, Overwatch Zones, Blue/Red Circles, Fog)
 * - smash_aim   : State B — Fullscreen 3D TPS Smash/Snipe View (Fan, swipe angle, parabola + reticle, timing gauge)
 * - physics     : State C — Fullscreen 3D Physics & Chain View (also runs when Trap or Overwatch triggers!)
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
  decayMult: number; // < 1.0 reduces post-impact friction & drag (keeps combo flying!)
  bounceBonus: number; // extra restitution retention on post-impact bounces
  damageMult: number;
  color: string;
}

export interface GridCoord {
  col: number; // 0..9
  row: number; // 0..11
}

export interface MoveStepCell extends GridCoord {
  elevation: number;
}

export interface ReachableCell extends GridCoord {
  cost: number;
  elevation: number;
  isClimb: boolean;
  path: MoveStepCell[];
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
  attackRange: number; // 1 = melee (8-adjacent), 4 = Sniper ranged (+1 on roof)!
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
  y: number; // Ground = 0, Rooftop = facility.height
  z: number;
  vx: number;
  vy: number;
  vz: number;
  yaw: number;
  alive: boolean;
  flying: boolean;
  followUpUsed: boolean;
  overwatchReady: boolean; // Fires once per opponent turn when enemy steps into watch zone!
  movedThisTurn: boolean;
  slamBounceBoost: boolean;
  hasImpactedOnce: boolean; // Exact trajectory invariant until first impact; timing decay applies after!
  postImpactDecayScale: number;
  postImpactBounceBonus: number;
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
  climbable: boolean;
  isFloorTrap?: boolean;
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
  revealedBy: Record<PlayerId, boolean>;
}

export interface HalfMapPlacement {
  type: EditableFacilityType;
  localCol: number; // 0..9
  localRow: number; // 0..5
  localYaw: number;
}

export interface HalfMapPreset {
  id: string;
  name: string;
  hqLocalCol: number; // 0..8
  hqLocalRow: number; // 2..4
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

export type TrajectoryTriggerKind = 'none' | 'facility' | 'combo' | 'hq_crash';

export interface TrajectoryResult {
  points: Vec3[];
  hitPoint: Vec3 | null;
  hitNormal: Vec3 | null;
  reflectPoints: Vec3[];
  hitsEnemyHq: boolean;
  triggerKind: TrajectoryTriggerKind;
  triggerLabel: string | null;
  landingCell: GridCoord | null;
}

export interface OverwatchTile {
  col: number;
  row: number;
  watcherId: string;
  watcherOwner: PlayerId;
  watcherType: UnitType;
}

export interface PhysicsEvent {
  kind:
    | 'smash'
    | 'snipe_shot'
    | 'overwatch_snipe'
    | 'overwatch_counter'
    | 'spring_trap'
    | 'hq_direct_smash'
    | 'hq_crash'
    | 'hq_shock'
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
