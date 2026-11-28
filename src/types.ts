export type PlayerId = 1 | 2;

export type UnitType = 'power' | 'sniper' | 'tricker';

export type FacilityType = 'bumper' | 'accel' | 'jumppad' | 'spike' | 'block';

/**
 * Explicit State Machine:
 * - team_select / placement : Match setup
 * - tactics (State A)       : Bird's-eye grid movement, 1-per-turn cuboid facility build, tap attackable enemy -> State B, or Wait
 * - smash_aim (State B)     : TPS camera behind attacker, 3D fan sector, horizontal swipe aim, 3D parabola + hit reticle, oscillating timing gauge + SMASH! / Cancel
 * - physics (State C)       : 3D knockback flight, cuboid side & roof collisions, ground bounce, ally follow-ups, enemy chains -> settle -> next turn State A
 * - game_over               : Match result
 */
export type GamePhase =
  | 'team_select'
  | 'placement'
  | 'tactics'
  | 'smash_aim'
  | 'physics'
  | 'game_over';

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
  spanCols: number; // 1 or 2
  spanRows: number; // 1 or 2
  height: number;
  blocksMovement: boolean;
}

export interface FacilityState {
  id: string;
  owner: PlayerId | 0; // 0 = neutral map structure
  type: FacilityType;
  col: number; // Anchor top-left col (occupies col .. col + spanCols - 1)
  row: number; // Anchor top-left row (occupies row .. row + spanRows - 1)
  spanCols: number;
  spanRows: number;
  x: number; // World center X of occupied cells
  z: number; // World center Z of occupied cells
  width: number; // Exact snug width = spanCols * cellSize
  depth: number; // Exact snug depth = spanRows * cellSize
  yaw: number; // Multiples of PI/2 so cuboids stay 100% flush with grid
  height: number;
  blocksMovement: boolean;
  durability: number;
  maxDurability: number;
  animTimer: number;
}

export interface TrajectoryResult {
  points: Vec3[];
  hitPoint: Vec3 | null;
  hitNormal: Vec3 | null;
  reflectPoints: Vec3[];
  landingCell: GridCoord | null;
}

export interface PhysicsEvent {
  kind:
    | 'smash'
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
  aerialKo?: boolean;
  spikeKo?: boolean;
}

export interface MatchStats {
  maxCombo: number;
  totalFollowUpsInBestTurn: number;
  currentTurnFollowUps: number;
  aerialKos: number;
  spikeKos: number;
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
