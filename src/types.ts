export type PlayerId = 1 | 2;

export type UnitType = 'power' | 'sniper' | 'tricker';

export type FacilityType = 'bumper' | 'accel' | 'jumppad' | 'spike';

export type GamePhase =
  | 'team_select'
  | 'placement'
  | 'build'
  | 'action' // Move within range -> Select adjacent enemy -> Adjust dotted trajectory inside fan -> Smash (or Wait)
  | 'physics'
  | 'game_over';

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
  moveRange: number; // Max Manhattan steps on 8x8 grid
  radius: number;
  height: number;
  mass: number;
  maxHp: number;
  smashDamage: number;
  smashHorizontalSpeed: number;
  smashUpwardVy: number;
  smashFanHalfAngle: number; // Allowed half-angle (radians) for smash sector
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
  // Authoritative 8x8 grid cell when stationary
  col: number;
  row: number;
  // World coordinates (center of cell when stationary; dynamic during knockback flight)
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  yaw: number;
  alive: boolean;
  flying: boolean; // True when knocked/blown away in 3D physics
  followUpUsed: boolean; // Max 1 ally Link per turn
  slamBounceBoost: boolean;
  wallHitCooldown: number;
  groundBounceCooldown: number;
  panelCooldowns: Record<string, number>;
  facilityTriggerCounts: Record<string, number>;
  unitHitCooldowns: Record<string, number>;
  lungeTimer: number; // Short visual lunge animation for attacker
  lungeDirX: number;
  lungeDirZ: number;
}

export interface FacilitySpec {
  type: FacilityType;
  name: string;
  shortDesc: string;
  height: number;
  blocksMovement: boolean;
}

export interface FacilityState {
  id: string;
  owner: PlayerId;
  type: FacilityType;
  col: number;
  row: number;
  x: number;
  z: number;
  yaw: number;
  height: number;
  blocksMovement: boolean;
  durability: number;
  maxDurability: number;
  animTimer: number;
}

export interface TrajectoryResult {
  points: Vec3[];
  hitPoint: Vec3 | null;
  reflectPoints: Vec3[];
  landingCell: GridCoord | null;
}

export interface PhysicsEvent {
  kind:
    | 'smash'
    | 'wall'
    | 'ground_bounce'
    | 'bumper_front'
    | 'bumper_back'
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
