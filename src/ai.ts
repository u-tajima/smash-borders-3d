import {
  cellToWorld,
  DEFAULT_HALF_MAPS,
  EDITABLE_FACILITY_LIST,
  evaluateTimingGauge,
  STORY_STAGES,
  UNIT_SPECS,
  UNIT_TYPE_LIST,
} from './constants';
import {
  computeReachableCells,
  computeVisionCells,
  getAttackableTargets,
  getFacilityCells,
  PhysicsWorld,
  validateHalfMap,
} from './physics';
import {
  EditableFacilityType,
  FacilityState,
  HalfMapPlacement,
  HalfMapPreset,
  PlayerId,
  SmashTarget,
  TimingJudgement,
  UnitState,
  UnitType,
} from './types';

export interface CpuTurnPlan {
  unitId: string;
  destCol: number;
  destRow: number;
  destElev: number;
  facingYaw: number;
  attackTarget: SmashTarget | null;
  aimYaw: number;
  timing: TimingJudgement;
}

/**
 * Chooses a complete tactical move + optional Smash/Snipe action for CPU (`cpuPlayer`),
 * strictly obeying Fog of War (`computeVisionCells`), rooftop climbing, and Sniper LoS.
 */
export function chooseCpuAction(
  cpuPlayer: PlayerId,
  difficulty: number, // 1..5
  units: UnitState[],
  facilities: FacilityState[],
  physics: PhysicsWorld
): CpuTurnPlan | null {
  const cpuUnits = units.filter((u) => u.alive && u.owner === cpuPlayer);
  if (cpuUnits.length === 0) return null;

  const baseVision = computeVisionCells(cpuPlayer, units);

  // Simulate what would be visible if `u` moved to `(c, r, elev)`
  const getSimulatedVision = (
    mover: UnitState,
    col: number,
    row: number,
    elev: number
  ): Set<string> => {
    const simUnits = units.map((u) =>
      u.id === mover.id ? { ...u, col, row, y: elev } : u
    );
    return computeVisionCells(cpuPlayer, simUnits);
  };

  let bestPlan: CpuTurnPlan | null = null;
  let bestScore = -Infinity;

  const enemyPlayer: PlayerId = cpuPlayer === 1 ? 2 : 1;
  const knownEnemyHq = facilities.find(
    (f) => f.type === 'hq' && f.owner === enemyPlayer && f.revealedBy[cpuPlayer]
  );

  // Unrevealed enemy buildings are scouting magnets!
  const unknownEnemyFacs = facilities.filter(
    (f) => f.owner === enemyPlayer && !f.revealedBy[cpuPlayer]
  );

  for (const u of cpuUnits) {
    const reach = computeReachableCells(u, units, facilities, baseVision);
    for (const rc of reach) {
      const simVision = getSimulatedVision(u, rc.col, rc.row, rc.elevation);

      // Simulate facilities that would become revealed upon moving to `rc`
      const simFacs = facilities.map((f) => {
        if (f.owner === cpuPlayer || f.revealedBy[cpuPlayer]) return f;
        const seen = getFacilityCells(f).some((fc) =>
          simVision.has(`${fc.col},${fc.row}`)
        );
        if (!seen) return f;
        return {
          ...f,
          revealedBy: { ...f.revealedBy, [cpuPlayer]: true },
        };
      });

      const newlyScoutedCount = simFacs.filter(
        (sf, idx) => sf.revealedBy[cpuPlayer] && !facilities[idx].revealedBy[cpuPlayer]
      ).length;

      const targets = getAttackableTargets(
        u,
        rc.col,
        rc.row,
        rc.elevation,
        units,
        simFacs,
        simVision
      );

      const moveWorld = cellToWorld(rc.col, rc.row);
      const defaultForwardYaw = cpuPlayer === 2 ? 0 : Math.PI;

      // Option 1: Direct HQ Smash/Snipe
      if (targets.enemyHq) {
        const hq = targets.enemyHq;
        const yawToHq = Math.atan2(hq.x - moveWorld.x, hq.z - moveWorld.z);
        let score = 260 + newlyScoutedCount * 18;
        if (hq.durability <= 600) score += 500; // Lethal on HQ!
        if (u.isRanged && rc.elevation > 1.0) score += 28;
        score += (Math.random() - 0.5) * (6 - difficulty) * 8;

        if (score > bestScore) {
          bestScore = score;
          bestPlan = {
            unitId: u.id,
            destCol: rc.col,
            destRow: rc.row,
            destElev: rc.elevation,
            facingYaw: yawToHq,
            attackTarget: { kind: 'hq', facilityId: hq.id },
            aimYaw: yawToHq,
            timing: pickCpuTiming(difficulty),
          };
        }
      }

      // Option 2: Attack an enemy unit & evaluate trajectory
      for (const enemy of targets.units) {
        const baseYaw = Math.atan2(enemy.x - moveWorld.x, enemy.z - moveWorld.z);
        const fanHalf = UNIT_SPECS[u.type].smashFanHalfAngle;
        const sampleSteps = difficulty >= 3 ? 5 : 3;

        for (let si = 0; si < sampleSteps; si++) {
          const ratio = (si / (sampleSteps - 1)) * 2 - 1;
          const candYaw = baseYaw + ratio * fanHalf * 0.88;
          const traj = physics.predictSmashTrajectory(
            u,
            rc.col,
            rc.row,
            rc.elevation,
            enemy,
            candYaw,
            units,
            simFacs
          );

          let score = 140 + newlyScoutedCount * 16;
          if (traj.hitsEnemyHq) score += 240;
          if (enemy.hp <= UNIT_SPECS[u.type].smashDamage * 1.3) score += 160;
          if (u.isRanged && rc.elevation > 1.0) score += 32; // Sniper loves rooftops!
          if (!enemy.isAnchor) score += 22;
          if (traj.reflectPoints.length > 2) score += 25;
          score += (Math.random() - 0.5) * (6 - difficulty) * 10;

          if (score > bestScore) {
            bestScore = score;
            bestPlan = {
              unitId: u.id,
              destCol: rc.col,
              destRow: rc.row,
              destElev: rc.elevation,
              facingYaw: baseYaw,
              attackTarget: { kind: 'unit', unitId: enemy.id },
              aimYaw: candYaw,
              timing: pickCpuTiming(difficulty),
            };
          }
        }
      }

      // Option 3: Pure tactical positioning / scouting / rooftop climbing
      let moveScore = newlyScoutedCount * 38;
      if (u.type === 'sniper' && rc.elevation > 1.0) {
        moveScore += 42; // Sniper prioritizes climbing onto a tower/building!
      }
      if (u.type === 'tricker') {
        moveScore += newlyScoutedCount * 16;
      }

      // Advance toward enemy HQ (if revealed) or nearest unrevealed 2x2 building
      const goalTarget =
        knownEnemyHq ??
        unknownEnemyFacs.find((f) => f.spanCols === 2) ??
        unknownEnemyFacs[0];
      if (goalTarget) {
        const dist = Math.hypot(
          goalTarget.col + (goalTarget.spanCols - 1) * 0.5 - rc.col,
          goalTarget.row + (goalTarget.spanRows - 1) * 0.5 - rc.row
        );
        moveScore += (12 - dist) * 5.5;
      } else {
        // Advance toward enemy half
        const advanceProgress = cpuPlayer === 2 ? rc.row : 7 - rc.row;
        moveScore += advanceProgress * 5.0;
      }

      // Tank likes protecting own HQ or frontline center
      if (u.type === 'tank') {
        const centerBias = 4 - Math.abs(rc.col - 3.5);
        moveScore += centerBias * 3.5;
      }

      if (rc.col === u.col && rc.row === u.row) {
        moveScore -= 8;
      }
      moveScore += (Math.random() - 0.5) * 8;

      if (moveScore > bestScore) {
        bestScore = moveScore;
        bestPlan = {
          unitId: u.id,
          destCol: rc.col,
          destRow: rc.row,
          destElev: rc.elevation,
          facingYaw: defaultForwardYaw,
          attackTarget: null,
          aimYaw: defaultForwardYaw,
          timing: pickCpuTiming(difficulty),
        };
      }
    }
  }

  return bestPlan;
}

function pickCpuTiming(difficulty: number): TimingJudgement {
  const r = Math.random();
  if (difficulty >= 5) {
    return evaluateTimingGauge(r < 0.52 ? 0.94 : r < 0.88 ? 0.76 : 0.5);
  }
  if (difficulty >= 3) {
    return evaluateTimingGauge(r < 0.28 ? 0.92 : r < 0.72 ? 0.74 : 0.48);
  }
  return evaluateTimingGauge(r < 0.14 ? 0.91 : r < 0.52 ? 0.72 : 0.46);
}

export interface RankedOpponentProfile {
  rivalName: string;
  rivalTrophies: number;
  difficulty: number;
  squad: UnitType[];
  map: HalfMapPreset;
}

const RIVAL_NAMES = [
  'MIKUMO_SQ',
  'ARASHIYAMA_4',
  'KAGEURA_DEF',
  'TAMAKOMA_II',
  'NINOMIYA_8',
  'AZUMA_SNIPE',
  'IKOMA_EDGE',
  'YUBA_STRIKE',
];

export function generateRankedOpponent(playerTrophies: number): RankedOpponentProfile {
  const idx = Math.floor(Math.random() * RIVAL_NAMES.length);
  const offset = Math.floor((Math.random() - 0.45) * 44);
  const rivalTrophies = Math.max(20, playerTrophies + offset);
  const difficulty =
    playerTrophies >= 260
      ? 5
      : playerTrophies >= 190
      ? 4
      : playerTrophies >= 135
      ? 3
      : 2;

  const stagePool = STORY_STAGES.map((s) => s.enemyMap).concat(DEFAULT_HALF_MAPS);
  const pickedMap = structuredClone(
    stagePool[Math.floor(Math.random() * stagePool.length)]
  );

  const squadPresets: UnitType[][] = [
    ['tank', 'sniper', 'tricker'],
    ['tank', 'power', 'sniper'],
    ['power', 'sniper', 'tricker'],
    ['tank', 'sniper', 'sniper'],
    ['tank', 'power', 'tricker'],
  ];
  const squad = squadPresets[Math.floor(Math.random() * squadPresets.length)];

  return {
    rivalName: RIVAL_NAMES[idx],
    rivalTrophies,
    difficulty,
    squad,
    map: pickedMap,
  };
}

/**
 * Encodes a player's 3-unit Squad + 4x8 Half-Map into a compact URL-safe Defense Code (`SB3-...`)
 * so players can share & challenge each other's defense layouts in the Online tab!
 */
export function encodeDefenseCode(squad: UnitType[], preset: HalfMapPreset): string {
  const uChars = squad
    .slice(0, 3)
    .map((u) => Math.max(0, UNIT_TYPE_LIST.indexOf(u)).toString(36))
    .join('');

  const hqPart = `${preset.hqLocalCol}${preset.hqLocalRow}`;
  const itemParts = preset.items.map((it) => {
    const fIdx = Math.max(0, EDITABLE_FACILITY_LIST.indexOf(it.type));
    const yawStep =
      (((Math.round(it.localYaw / (Math.PI / 2)) % 4) + 4) % 4);
    return `${fIdx}${it.localCol}${it.localRow}${yawStep}`;
  });

  const payload = `${uChars}.${hqPart}.${itemParts.join('-')}`;
  const b64 = btoa(payload)
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
  return `SB3-${b64}`;
}

export function decodeDefenseCode(
  rawCode: string
): { squad: UnitType[]; map: HalfMapPreset } | null {
  try {
    const trimmed = rawCode.trim();
    const stripped = trimmed.startsWith('SB3-') ? trimmed.slice(4) : trimmed;
    if (!stripped) return null;

    let b64 = stripped.replace(/-/g, '+').replace(/_/g, '/');
    while (b64.length % 4 !== 0) b64 += '=';
    const decoded = atob(b64);

    const parts = decoded.split('.');
    if (parts.length < 2) return null;

    const [uStr, hqStr, itemsStr = ''] = parts;
    if (uStr.length !== 3 || hqStr.length !== 2) return null;

    const squad: UnitType[] = [];
    for (let i = 0; i < 3; i++) {
      const uIdx = parseInt(uStr[i], 36);
      if (Number.isNaN(uIdx) || uIdx < 0 || uIdx >= UNIT_TYPE_LIST.length) {
        return null;
      }
      squad.push(UNIT_TYPE_LIST[uIdx]);
    }

    const hqLocalCol = parseInt(hqStr[0], 10);
    const hqLocalRow = parseInt(hqStr[1], 10);
    if (Number.isNaN(hqLocalCol) || Number.isNaN(hqLocalRow)) return null;

    const items: HalfMapPlacement[] = [];
    if (itemsStr.length > 0) {
      for (const token of itemsStr.split('-')) {
        if (token.length !== 4) return null;
        const fIdx = parseInt(token[0], 10);
        const lc = parseInt(token[1], 10);
        const lr = parseInt(token[2], 10);
        const yStep = parseInt(token[3], 10);
        if (
          Number.isNaN(fIdx) ||
          fIdx < 0 ||
          fIdx >= EDITABLE_FACILITY_LIST.length ||
          Number.isNaN(lc) ||
          Number.isNaN(lr) ||
          Number.isNaN(yStep)
        ) {
          return null;
        }
        const type: EditableFacilityType = EDITABLE_FACILITY_LIST[fIdx];
        items.push({
          type,
          localCol: lc,
          localRow: lr,
          localYaw: yStep * (Math.PI / 2),
        });
      }
    }

    const map: HalfMapPreset = {
      id: 'imported_defense',
      name: 'フレンド防衛陣',
      hqLocalCol,
      hqLocalRow,
      items,
    };

    const check = validateHalfMap(map);
    if (!check.valid) return null;

    return { squad, map };
  } catch {
    return null;
  }
}
