import {
  AIM_RANGE,
  cellToWorld,
  DEFAULT_HALF_MAPS,
  EDITABLE_FACILITY_LIST,
  evaluateTimingGauge,
  GRID,
  STORY_STAGES,
  UNIT_SPECS,
  UNIT_TYPE_LIST,
} from './constants';
import {
  computeReachableCells,
  computeTeamOverwatchMap,
  computeVisionCells,
  getAttackableTargets,
  getFacilityAtCell,
  getFacilityCells,
  isFlankAttack,
  PhysicsWorld,
  reconstructMovePath,
  validateHalfMap,
} from './physics';
import {
  EditableFacilityType,
  FacilityState,
  HalfMapPlacement,
  HalfMapPreset,
  MoveStepCell,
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
  stepPath: MoveStepCell[];
  facingYaw: number;
  attackTarget: SmashTarget | null;
  aimYaw: number;
  aimRangeRatio: number;
  timing: TimingJudgement;
}

/**
 * Chooses one tactical AP action for CPU (`cpuPlayer`) among unmoved units:
 * - Respects Fog of War (`computeVisionCells`)
 * - Evaluates stepping hazards (fragile units avoid visible enemy Overwatch/SpringTraps; TANK can soak them!)
 * - Values Flank attacks (+30%), CORE CRASH!! trajectories, Sniper rooftop Overwatch positioning, and scouting.
 */
export function chooseCpuAction(
  cpuPlayer: PlayerId,
  difficulty: number, // 1..5
  units: UnitState[],
  facilities: FacilityState[],
  physics: PhysicsWorld,
  allowAttack = true
): CpuTurnPlan | null {
  const cpuUnits = units.filter(
    (u) => u.alive && u.owner === cpuPlayer && !u.movedThisTurn
  );
  if (cpuUnits.length === 0) return null;

  const enemyPlayer: PlayerId = cpuPlayer === 1 ? 2 : 1;
  const baseVision = computeVisionCells(cpuPlayer, units);
  const visibleEnemyOw = computeTeamOverwatchMap(enemyPlayer, units, facilities, {
    viewer: cpuPlayer,
    visionCells: baseVision,
  });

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

  const knownEnemyHq = facilities.find(
    (f) => f.type === 'hq' && f.owner === enemyPlayer && f.revealedBy[cpuPlayer]
  );
  const unknownEnemyFacs = facilities.filter(
    (f) => f.owner === enemyPlayer && !f.revealedBy[cpuPlayer]
  );

  // Locate nearest visible enemy to orient Sniper/Power Overwatch toward them!
  const visibleEnemies = units.filter(
    (u) => u.alive && u.owner === enemyPlayer && baseVision.has(`${u.col},${u.row}`)
  );

  for (const u of cpuUnits) {
    const reach = computeReachableCells(u, units, facilities, baseVision);
    for (const rc of reach) {
      const stepPath = reconstructMovePath(rc.col, rc.row, reach);

      // Evaluate known hazard penalty along path (fragile units avoid Overwatch/SpringTraps, Tank shrugs them off!)
      let pathDangerPenalty = 0;
      for (const st of stepPath) {
        const fac = getFacilityAtCell(st.col, st.row, facilities);
        if (
          fac &&
          fac.type === 'springtrap' &&
          fac.owner !== cpuPlayer &&
          fac.revealedBy[cpuPlayer]
        ) {
          pathDangerPenalty += u.isAnchor ? -15 : 130;
        }
        if (visibleEnemyOw.has(`${st.col},${st.row}`)) {
          pathDangerPenalty += u.isAnchor ? -10 : 115;
        }
      }

      const simVision = getSimulatedVision(u, rc.col, rc.row, rc.elevation);
      const simFacs = facilities.map((f) => {
        if (f.owner === cpuPlayer || f.revealedBy[cpuPlayer]) return f;
        const seen = getFacilityCells(f).some((fc) =>
          simVision.has(`${fc.col},${fc.row}`)
        );
        if (!seen) return f;
        return { ...f, revealedBy: { ...f.revealedBy, [cpuPlayer]: true } };
      });

      const newlyScoutedCount = simFacs.filter(
        (sf, idx) => sf.revealedBy[cpuPlayer] && !facilities[idx].revealedBy[cpuPlayer]
      ).length;

      const moveWorld = cellToWorld(rc.col, rc.row);

      // Compute smart defensive Overwatch facing yaw toward nearest visible enemy or main lane
      let smartWatchYaw = cpuPlayer === 2 ? 0 : Math.PI;
      if (visibleEnemies.length > 0) {
        let nearest = visibleEnemies[0];
        let bestD = Infinity;
        for (const ve of visibleEnemies) {
          const d = Math.hypot(ve.col - rc.col, ve.row - rc.row);
          if (d < bestD) {
            bestD = d;
            nearest = ve;
          }
        }
        smartWatchYaw = Math.atan2(nearest.x - moveWorld.x, nearest.z - moveWorld.z);
      }

      if (allowAttack) {
        const targets = getAttackableTargets(
          u,
          rc.col,
          rc.row,
          rc.elevation,
          units,
          simFacs,
          simVision
        );

        // Option 1: Direct HQ Smash/Snipe (lower priority than CORE CRASH unless HQ is lethal!)
        if (targets.enemyHq) {
          const hq = targets.enemyHq;
          const yawToHq = Math.atan2(hq.x - moveWorld.x, hq.z - moveWorld.z);
          let score = 165 + newlyScoutedCount * 15 - pathDangerPenalty;
          if (hq.durability <= 320) score += 600;
          score += (Math.random() - 0.5) * (6 - difficulty) * 8;

          if (score > bestScore) {
            bestScore = score;
            bestPlan = {
              unitId: u.id,
              destCol: rc.col,
              destRow: rc.row,
              destElev: rc.elevation,
              stepPath,
              facingYaw: yawToHq,
              attackTarget: { kind: 'hq', facilityId: hq.id },
              aimYaw: yawToHq,
              aimRangeRatio: AIM_RANGE.default,
              timing: pickCpuTiming(difficulty),
            };
          }
        }

        // Option 2: Attack visible enemy unit (prizes Flank +30%, Core Crash, Combos & Facility traps!)
        for (const enemy of targets.units) {
          const baseYaw = Math.atan2(enemy.x - moveWorld.x, enemy.z - moveWorld.z);
          const fanHalf = UNIT_SPECS[u.type].smashFanHalfAngle;
          const flanked = isFlankAttack(moveWorld.x, moveWorld.z, enemy);

          // Compact curated (angleRatio, rangeRatio) probes: max 5 calls per target (zero mobile frame stutter!)
          const probes: [number, number][] =
            difficulty >= 3
              ? [
                  [-0.78, AIM_RANGE.default],
                  [0, 0.52],
                  [0, AIM_RANGE.default],
                  [0, 1.2],
                  [0.78, AIM_RANGE.default],
                ]
              : [
                  [-0.72, AIM_RANGE.default],
                  [0, AIM_RANGE.default],
                  [0.72, AIM_RANGE.default],
                ];

          for (const [ratio, candRange] of probes) {
            const candYaw = baseYaw + ratio * fanHalf;
            const traj = physics.predictSmashTrajectory(
              u,
              rc.col,
              rc.row,
              rc.elevation,
              enemy,
              candYaw,
              units,
              simFacs,
              candRange
            );

            let score = 175 + newlyScoutedCount * 16 - pathDangerPenalty;
            if (flanked) score += 48; // Loves flanking!
            if (traj.hitsEnemyHq) score += 310; // Huge reward for CORE CRASH!!
            if (traj.triggerKind === 'combo') score += 115; // Loves ally link & enemy chain combos!
            if (traj.triggerKind === 'facility') score += 75; // Loves bumper/spike/jump/boost traps!
            if (enemy.hp <= UNIT_SPECS[u.type].smashDamage * (flanked ? 1.5 : 1.25)) {
              score += 190;
            }
            if (u.isRanged && rc.elevation > 1.0) score += 35;
            if (!enemy.isAnchor) score += 20;
            if (traj.reflectPoints.length > 2) score += 24;
            score += (Math.random() - 0.5) * (6 - difficulty) * 9;

            if (score > bestScore) {
              bestScore = score;
              bestPlan = {
                unitId: u.id,
                destCol: rc.col,
                destRow: rc.row,
                destElev: rc.elevation,
                stepPath,
                facingYaw: baseYaw,
                attackTarget: { kind: 'unit', unitId: enemy.id },
                aimYaw: candYaw,
                aimRangeRatio: candRange,
                timing: pickCpuTiming(difficulty),
              };
            }
          }
        }
      }

      // Option 3: Strategic Positioning / Rooftop Overwatch / Flanking / Scouting
      let moveScore = newlyScoutedCount * 36 - pathDangerPenalty;

      if (u.type === 'sniper' && rc.elevation > 1.0) {
        moveScore += 62; // Sniper strongly prefers rooftop Overwatch towers!
      }
      if (u.type === 'tricker') {
        moveScore += newlyScoutedCount * 18;
        // Tricker likes outer flanks (`col <= 2` or `col >= 7`)!
        if (rc.col <= 2 || rc.col >= GRID.cols - 3) moveScore += 18;
      }

      const goalTarget =
        knownEnemyHq ??
        unknownEnemyFacs.find((f) => f.spanCols === 2) ??
        unknownEnemyFacs[0];
      if (goalTarget) {
        const dist = Math.hypot(
          goalTarget.col + (goalTarget.spanCols - 1) * 0.5 - rc.col,
          goalTarget.row + (goalTarget.spanRows - 1) * 0.5 - rc.row
        );
        moveScore += (15 - dist) * 5.0;
      } else {
        const advanceProgress = cpuPlayer === 2 ? rc.row : GRID.rows - 1 - rc.row;
        moveScore += advanceProgress * 4.5;
      }

      if (u.type === 'tank') {
        const centerBias = 5 - Math.abs(rc.col - (GRID.cols - 1) * 0.5);
        moveScore += centerBias * 3.5;
      }

      if (rc.col === u.col && rc.row === u.row) {
        moveScore -= 14;
      }
      moveScore += (Math.random() - 0.5) * 9;

      if (moveScore > bestScore) {
        bestScore = moveScore;
        bestPlan = {
          unitId: u.id,
          destCol: rc.col,
          destRow: rc.row,
          destElev: rc.elevation,
          stepPath,
          facingYaw: smartWatchYaw,
          attackTarget: null,
          aimYaw: smartWatchYaw,
          aimRangeRatio: AIM_RANGE.default,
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
 * Encodes a player's 3-unit Squad + 10x6 Half-Map into a compact URL-safe Defense Code (`SB4-...`).
 */
export function encodeDefenseCode(squad: UnitType[], preset: HalfMapPreset): string {
  const uChars = squad
    .slice(0, 3)
    .map((u) => Math.max(0, UNIT_TYPE_LIST.indexOf(u)).toString(36))
    .join('');

  const hqPart = `${preset.hqLocalCol.toString(36)}${preset.hqLocalRow.toString(36)}`;
  const itemParts = preset.items.map((it) => {
    const fIdx = Math.max(0, EDITABLE_FACILITY_LIST.indexOf(it.type)).toString(36);
    const yawStep = (((Math.round(it.localYaw / (Math.PI / 2)) % 4) + 4) % 4).toString(36);
    return `${fIdx}${it.localCol.toString(36)}${it.localRow.toString(36)}${yawStep}`;
  });

  const payload = `${uChars}.${hqPart}.${itemParts.join('-')}`;
  const b64 = btoa(payload)
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
  return `SB4-${b64}`;
}

export function decodeDefenseCode(
  rawCode: string
): { squad: UnitType[]; map: HalfMapPreset } | null {
  try {
    const trimmed = rawCode.trim();
    if (!trimmed.startsWith('SB4-')) return null;
    const stripped = trimmed.slice(4);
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

    const hqLocalCol = parseInt(hqStr[0], 36);
    const hqLocalRow = parseInt(hqStr[1], 36);
    if (Number.isNaN(hqLocalCol) || Number.isNaN(hqLocalRow)) return null;

    const items: HalfMapPlacement[] = [];
    if (itemsStr.length > 0) {
      for (const token of itemsStr.split('-')) {
        if (token.length !== 4) return null;
        const fIdx = parseInt(token[0], 36);
        const lc = parseInt(token[1], 36);
        const lr = parseInt(token[2], 36);
        const yStep = parseInt(token[3], 36);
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
