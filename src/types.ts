export type PlayerId = 1 | 2;

export type UnitType = 'power' | 'sniper' | 'tricker';

export type FacilityType = 'bumper' | 'accel' | 'jumppad' | 'spike';

export type GamePhase =
  | 'team_select'
  | 'placement'
  | 'build'
  | 'smash'
  | 'physics'
  | 'game_over';

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface UnitSpec {
  type: UnitType;
  name: string;
  roleLabel: string;
  radius: number;
  height: number;
  mass: number;
  maxHp: number;
  maxLaunchSpeed: number;
  smashDamage: number;
  smashHorizontalSpeed: number;
  smashUpwardVy: number;
  followDamage: number;
  restitution: number;
}

export interface UnitState {
  id: string;
  owner: PlayerId;
  type: UnitType;
  hp: number;
  maxHp: number;
  radius: number;
  height: number;
  mass: number;
  x: number;
  y: number; // Bottom altitude above ground (Y = 0)
  z: number;
  vx: number;
  vy: number;
  vz: number;
  yaw: number; // Facing angle in radians (0 = +Z, Math.PI = -Z)
  alive: boolean;
  knocked: boolean; // Knocked enemy active for combos this turn
  followUpUsed: boolean; // Max 1 follow-up per turn
  slamBounceBoost: boolean; // Boosted next ground bounce after Tricker aerial slam
  wallHitCooldown: number;
  groundBounceCooldown: number;
  panelCooldowns: Record<string, number>;
  lastHitByStrikerTime: number;
}

export interface FacilitySpec {
  type: FacilityType;
  name: string;
  shortDesc: string;
  width: number;
  depth: number;
  height: number;
  radius?: number;
}

export interface FacilityState {
  id: string;
  owner: PlayerId;
  type: FacilityType;
  x: number;
  z: number;
  yaw: number;
  width: number;
  depth: number;
  height: number;
  durability: number;
  maxDurability: number;
  animTimer: number;
}

export interface TrajectoryResult {
  points: Vec3[];
  hitPoint: Vec3 | null;
  reflectPoints: Vec3[];
  enemyArcPoints: Vec3[];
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
    | 'unit_chain'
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
