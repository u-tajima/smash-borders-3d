import {
  cellToWorld,
  FACILITY_SPECS,
  FOLLOW_ZONES,
  GRID,
  isValidCell,
  MAP_BUDGET_MAX,
  PHYSICS,
  UNIT_SPECS,
  worldToCell,
} from './constants';
import {
  FacilityState,
  GridCoord,
  HalfMapPreset,
  PhysicsEvent,
  PlayerId,
  TimingJudgement,
  TrajectoryResult,
  UnitState,
  Vec3,
} from './types';

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

export function normalizeAngleDiff(angle: number): number {
  let a = angle;
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

export function worldToLocalXZ(
  dx: number,
  dz: number,
  yaw: number
): { lx: number; lz: number } {
  const c = Math.cos(yaw);
  const s = Math.sin(yaw);
  return {
    lx: dx * c - dz * s,
    lz: dx * s + dz * c,
  };
}

export function getComboMultiplier(combo: number): number {
  return 1 + Math.max(0, combo - 1) * 0.25;
}

export function getFacilityCells(f: {
  col: number;
  row: number;
  spanCols: number;
  spanRows: number;
}): GridCoord[] {
  const out: GridCoord[] = [];
  for (let dc = 0; dc < f.spanCols; dc++) {
    for (let dr = 0; dr < f.spanRows; dr++) {
      out.push({ col: f.col + dc, row: f.row + dr });
    }
  }
  return out;
}

export function computeHalfMapCost(preset: HalfMapPreset): number {
  return preset.items.reduce((acc, it) => acc + FACILITY_SPECS[it.type].cost, 0);
}

/**
 * Validates an 8x4 half-map: checks bounds, no overlaps, cost <= MAP_BUDGET_MAX,
 * >= 3 walkable spawn cells, and at least 1 walkable path from frontline (localRow 0) to adjacent to HQ!
 */
export function validateHalfMap(preset: HalfMapPreset): {
  valid: boolean;
  reason?: string;
} {
  if (
    preset.hqLocalCol < 0 ||
    preset.hqLocalCol + 2 > GRID.cols ||
    preset.hqLocalRow < 1 ||
    preset.hqLocalRow + 2 > 4
  ) {
    return { valid: false, reason: '本丸は後方エリア内に配置してください' };
  }

  const cost = computeHalfMapCost(preset);
  if (cost > MAP_BUDGET_MAX) {
    return { valid: false, reason: `コスト上限(${MAP_BUDGET_MAX})を超えています` };
  }

  const occupied = new Set<string>();
  const solidBlocked = new Set<string>();
  const hqCells = getFacilityCells({
    col: preset.hqLocalCol,
    row: preset.hqLocalRow,
    spanCols: 2,
    spanRows: 2,
  });
  for (const hc of hqCells) {
    const key = `${hc.col},${hc.row}`;
    occupied.add(key);
    solidBlocked.add(key);
  }

  for (const item of preset.items) {
    const spec = FACILITY_SPECS[item.type];
    if (
      item.localCol < 0 ||
      item.localRow < 0 ||
      item.localCol + spec.spanCols > GRID.cols ||
      item.localRow + spec.spanRows > 4
    ) {
      return { valid: false, reason: '範囲外の施設があります' };
    }
    for (const c of getFacilityCells({
      col: item.localCol,
      row: item.localRow,
      spanCols: spec.spanCols,
      spanRows: spec.spanRows,
    })) {
      const key = `${c.col},${c.row}`;
      if (occupied.has(key)) {
        return { valid: false, reason: '施設同士または本丸が重なっています' };
      }
      occupied.add(key);
      if (spec.blocksMovement) solidBlocked.add(key);
    }
  }

  // Ensure >= 4 empty spawn cells in localRow 1..3
  let emptyBackCells = 0;
  for (let r = 1; r < 4; r++) {
    for (let c = 0; c < GRID.cols; c++) {
      if (!occupied.has(`${c},${r}`)) emptyBackCells++;
    }
  }
  if (emptyBackCells < 4) {
    return { valid: false, reason: 'ユニット配置用の空きマスが不足しています' };
  }

  // BFS from frontline (localRow = 0) to verify HQ isn't 100% walled off
  const queue: GridCoord[] = [];
  const visited = new Set<string>();
  for (let c = 0; c < GRID.cols; c++) {
    const key = `${c},0`;
    if (!solidBlocked.has(key)) {
      visited.add(key);
      queue.push({ col: c, row: 0 });
    }
  }

  const dirs = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ];

  let canTouchHq = false;
  while (queue.length > 0) {
    const cur = queue.shift()!;
    const curKey = `${cur.col},${cur.row}`;
    // Must be an empty stoppable cell 8-adjacent to any HQ cell
    if (
      !occupied.has(curKey) &&
      hqCells.some(
        (hc) => Math.abs(hc.col - cur.col) <= 1 && Math.abs(hc.row - cur.row) <= 1
      )
    ) {
      canTouchHq = true;
      break;
    }
    for (const [dc, dr] of dirs) {
      const nc = cur.col + dc;
      const nr = cur.row + dr;
      if (nc < 0 || nc >= GRID.cols || nr < 0 || nr >= 4) continue;
      const key = `${nc},${nr}`;
      if (visited.has(key) || solidBlocked.has(key)) continue;
      visited.add(key);
      queue.push({ col: nc, row: nr });
    }
  }

  if (!canTouchHq) {
    return { valid: false, reason: '本丸へのルートを完全に塞ぐ配置はできません' };
  }

  return { valid: true };
}

export function computeReachableCells(
  unit: UnitState,
  allUnits: UnitState[],
  facilities: FacilityState[],
  originCol = unit.col,
  originRow = unit.row
): GridCoord[] {
  const blockedPass = new Set<string>();
  const occupiedStop = new Set<string>();

  for (const f of facilities) {
    if (f.durability <= 0) continue;
    for (const c of getFacilityCells(f)) {
      const key = `${c.col},${c.row}`;
      occupiedStop.add(key);
      if (f.blocksMovement) {
        blockedPass.add(key);
      }
    }
  }

  for (const other of allUnits) {
    if (!other.alive || other.id === unit.id) continue;
    const key = `${other.col},${other.row}`;
    occupiedStop.add(key);
    if (other.owner !== unit.owner) {
      blockedPass.add(key);
    }
  }

  const visited = new Map<string, number>();
  const queue: { col: number; row: number; dist: number }[] = [
    { col: originCol, row: originRow, dist: 0 },
  ];
  visited.set(`${originCol},${originRow}`, 0);

  const dirs = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ];

  while (queue.length > 0) {
    const cur = queue.shift()!;
    if (cur.dist >= unit.moveRange) continue;

    for (const [dc, dr] of dirs) {
      const nc = cur.col + dc;
      const nr = cur.row + dr;
      if (!isValidCell(nc, nr)) continue;
      const key = `${nc},${nr}`;
      if (blockedPass.has(key)) continue;
      const nextDist = cur.dist + 1;
      const prevDist = visited.get(key);
      if (prevDist === undefined || nextDist < prevDist) {
        visited.set(key, nextDist);
        queue.push({ col: nc, row: nr, dist: nextDist });
      }
    }
  }

  const result: GridCoord[] = [];
  for (const key of visited.keys()) {
    if (!occupiedStop.has(key)) {
      const [c, r] = key.split(',').map(Number);
      result.push({ col: c, row: r });
    }
  }
  return result;
}

export function getAdjacentEnemies(
  col: number,
  row: number,
  friendlyOwner: PlayerId,
  allUnits: UnitState[]
): UnitState[] {
  return allUnits.filter((u) => {
    if (!u.alive || u.owner === friendlyOwner) return false;
    const dc = Math.abs(u.col - col);
    const dr = Math.abs(u.row - row);
    return dc <= 1 && dr <= 1 && !(dc === 0 && dr === 0);
  });
}

export function isCellAdjacentToFacility(
  col: number,
  row: number,
  fac: FacilityState
): boolean {
  for (const fc of getFacilityCells(fac)) {
    const dc = Math.abs(fc.col - col);
    const dr = Math.abs(fc.row - row);
    if (dc <= 1 && dr <= 1 && !(dc === 0 && dr === 0)) {
      return true;
    }
  }
  return false;
}

export interface TurnPhysicsContext {
  activePlayer: PlayerId;
  attackerId: string;
  combo: number;
  turnElapsed: number;
  followUpsThisTurn: number;
}

export class PhysicsWorld {
  public initiateSmash(
    attacker: UnitState,
    targetEnemy: UnitState,
    aimYaw: number,
    timing: TimingJudgement,
    ctx: TurnPhysicsContext,
    silentPreview = false
  ): PhysicsEvent[] {
    const events: PhysicsEvent[] = [];
    const spec = UNIT_SPECS[attacker.type];

    const dirX = Math.sin(aimYaw);
    const dirZ = Math.cos(aimYaw);

    attacker.yaw = Math.atan2(
      targetEnemy.x - attacker.x,
      targetEnemy.z - attacker.z
    );
    if (!silentPreview) {
      attacker.lungeTimer = 0.24;
      attacker.lungeDirX = Math.sin(attacker.yaw);
      attacker.lungeDirZ = Math.cos(attacker.yaw);
    }

    // Apply target's knockbackResist (Tank = 0.34 -> barely knocked back!)
    const kbScale =
      targetEnemy.knockbackResist / Math.pow(targetEnemy.mass, 0.28);
    const hSpeed = spec.smashHorizontalSpeed * kbScale * timing.speedMult;
    const upFactor = targetEnemy.isAnchor ? 0.45 : 1.0;

    targetEnemy.flying = true;
    targetEnemy.vx = dirX * hSpeed;
    targetEnemy.vz = dirZ * hSpeed;
    targetEnemy.vy =
      spec.smashUpwardVy *
      upFactor *
      clamp(0.85 + (timing.speedMult - 1) * 0.5, 0.72, 1.25);
    targetEnemy.yaw = Math.atan2(-dirX, -dirZ);

    ctx.combo = 1;
    const dmg = Math.round(spec.smashDamage * timing.damageMult);
    this.applyDamage(targetEnemy, dmg, events, ctx, {
      kind: 'smash',
      sourcePos: { x: attacker.x, y: 0.9, z: attacker.z },
      label: silentPreview
        ? 'SMASH'
        : targetEnemy.isAnchor
        ? `${timing.grade}! HEAVY`
        : `${timing.grade}!`,
      color: timing.color,
      shakeIntensity: timing.grade === 'PERFECT' ? 0.54 : 0.36,
      hitStopSec: timing.grade === 'PERFECT' ? 0.075 : 0.055,
    });

    return events;
  }

  /**
   * Direct Smash attack against the opponent's 2x2 HQ Core!
   */
  public initiateDirectHqSmash(
    attacker: UnitState,
    enemyHq: FacilityState,
    timing: TimingJudgement,
    ctx: TurnPhysicsContext
  ): PhysicsEvent[] {
    const events: PhysicsEvent[] = [];
    const spec = UNIT_SPECS[attacker.type];

    attacker.yaw = Math.atan2(enemyHq.x - attacker.x, enemyHq.z - attacker.z);
    attacker.lungeTimer = 0.28;
    attacker.lungeDirX = Math.sin(attacker.yaw);
    attacker.lungeDirZ = Math.cos(attacker.yaw);

    ctx.combo = 1;
    const dmg = Math.round(spec.smashDamage * 1.65 * timing.damageMult);
    enemyHq.durability = Math.max(0, enemyHq.durability - dmg);
    enemyHq.animTimer = 0.42;

    events.push({
      kind: 'hq_direct_smash',
      position: { x: enemyHq.x, y: 2.2, z: enemyHq.z },
      sourcePos: { x: attacker.x, y: 0.9, z: attacker.z },
      damage: dmg,
      combo: 1,
      label: `${timing.grade}! CORE HIT`,
      color: timing.color,
      shakeIntensity: timing.grade === 'PERFECT' ? 0.58 : 0.4,
      hitStopSec: 0.075,
      targetFacilityId: enemyHq.id,
    });

    if (enemyHq.durability <= 0) {
      events.push({
        kind: 'hq_destroy',
        position: { x: enemyHq.x, y: 2.0, z: enemyHq.z },
        combo: ctx.combo,
        label: 'CORE BREAK!!',
        color: '#fde047',
        shakeIntensity: 0.85,
        hitStopSec: 0.11,
        targetFacilityId: enemyHq.id,
      });
    }

    return events;
  }

  public step(
    dt: number,
    units: UnitState[],
    facilities: FacilityState[],
    ctx: TurnPhysicsContext
  ): { events: PhysicsEvent[]; allSettled: boolean } {
    const events: PhysicsEvent[] = [];
    const clampedDt = Math.min(dt, 0.033);
    const subDt = clampedDt / PHYSICS.subSteps;

    for (const f of facilities) {
      if (f.animTimer > 0) {
        f.animTimer = Math.max(0, f.animTimer - clampedDt);
      }
    }
    for (const u of units) {
      if (u.lungeTimer > 0) {
        u.lungeTimer = Math.max(0, u.lungeTimer - clampedDt);
      }
    }

    const prevYs = new Map<string, number>();

    for (let stepIdx = 0; stepIdx < PHYSICS.subSteps; stepIdx++) {
      ctx.turnElapsed += subDt;
      const overtimeFactor =
        ctx.turnElapsed > 8.0 ? 1 + (ctx.turnElapsed - 8.0) * 2.0 : 1;

      for (const u of units) {
        if (!u.alive || !u.flying) continue;
        prevYs.set(u.id, u.y);

        if (u.wallHitCooldown > 0) {
          u.wallHitCooldown = Math.max(0, u.wallHitCooldown - subDt);
        }
        if (u.groundBounceCooldown > 0) {
          u.groundBounceCooldown = Math.max(0, u.groundBounceCooldown - subDt);
        }
        for (const key of Object.keys(u.panelCooldowns)) {
          u.panelCooldowns[key] -= subDt;
          if (u.panelCooldowns[key] <= 0) delete u.panelCooldowns[key];
        }
        for (const key of Object.keys(u.unitHitCooldowns)) {
          u.unitHitCooldowns[key] -= subDt;
          if (u.unitHitCooldowns[key] <= 0) delete u.unitHitCooldowns[key];
        }

        if (u.y > 0.001 || Math.abs(u.vy) > 0.001) {
          u.vy += PHYSICS.gravity * subDt;
          const airDamp = Math.exp(-PHYSICS.airDragPerSec * overtimeFactor * subDt);
          u.vx *= airDamp;
          u.vz *= airDamp;
        }

        u.x += u.vx * subDt;
        u.y += u.vy * subDt;
        u.z += u.vz * subDt;

        if (u.y <= 0) {
          u.y = 0;
          if (u.vy < -PHYSICS.minBounceDownSpeed) {
            const impactSpeed = -u.vy;
            const spec = UNIT_SPECS[u.type];
            const rest = u.slamBounceBoost ? 0.80 : spec.restitution;
            const hadSlam = u.slamBounceBoost;
            u.slamBounceBoost = false;
            u.vy = impactSpeed * rest;

            if (
              impactSpeed >= PHYSICS.comboBounceDownSpeed &&
              u.groundBounceCooldown <= 0
            ) {
              u.groundBounceCooldown = 0.14;
              ctx.combo += 1;
              const mult = getComboMultiplier(ctx.combo);
              const bounceBase = hadSlam ? 90 : 38;
              const dmg = Math.round(bounceBase * mult);
              this.applyDamage(u, dmg, events, ctx, {
                kind: 'ground_bounce',
                label: hadSlam ? 'SLAM BOUNCE' : 'BOUNCE',
                color: hadSlam ? '#60a5fa' : '#cbd5e1',
                shakeIntensity: hadSlam ? 0.36 : 0.15,
                hitStopSec: hadSlam ? 0.045 : 0,
              });
            }
          } else {
            u.vy = 0;
            u.slamBounceBoost = false;
            this.applyHorizontalFriction(u, overtimeFactor, subDt);
          }
        }
      }

      // 2. Outer 8x8 board perimeter walls
      const bound = GRID.halfBoard;
      for (const u of units) {
        if (!u.alive || !u.flying) continue;
        const maxCoord = bound - u.radius;
        let hitWall = false;
        let hitNx = 0;
        let hitNz = 0;

        if (u.x > maxCoord) {
          u.x = maxCoord;
          if (u.vx > 0) {
            u.vx = -u.vx * 0.85;
            hitWall = true;
            hitNx = -1;
          }
        } else if (u.x < -maxCoord) {
          u.x = -maxCoord;
          if (u.vx < 0) {
            u.vx = -u.vx * 0.85;
            hitWall = true;
            hitNx = 1;
          }
        }

        if (u.z > maxCoord) {
          u.z = maxCoord;
          if (u.vz > 0) {
            u.vz = -u.vz * 0.85;
            hitWall = true;
            hitNz = -1;
          }
        } else if (u.z < -maxCoord) {
          u.z = -maxCoord;
          if (u.vz < 0) {
            u.vz = -u.vz * 0.85;
            hitWall = true;
            hitNz = 1;
          }
        }

        if (hitWall) {
          const speedAfter = Math.hypot(u.vx, u.vz, u.vy);
          if (u.wallHitCooldown <= 0 && speedAfter > 2.2) {
            u.wallHitCooldown = 0.14;
            ctx.combo += 1;
            const dmg = Math.round(45 * getComboMultiplier(ctx.combo));
            this.applyDamage(u, dmg, events, ctx, {
              kind: 'wall',
              label: u.y > 0.8 ? 'AIR WALL' : 'WALL',
              color: '#94a3b8',
              shakeIntensity: 0.2,
              hitStopSec: 0.03,
              position: {
                x: u.x - hitNx * u.radius,
                y: u.y + u.height * 0.5,
                z: u.z - hitNz * u.radius,
              },
            });
          }
        }
      }

      // 3. Snug Cuboid Facility Side & Top-Roof Collisions (including HQ Core Crash!)
      for (let fi = facilities.length - 1; fi >= 0; fi--) {
        const f = facilities[fi];
        if (f.durability <= 0) continue;

        for (const u of units) {
          if (!u.alive || !u.flying) continue;
          const py = prevYs.get(u.id) ?? u.y;
          this.resolveUnitCuboidFacility(
            u,
            py,
            f,
            facilities,
            units,
            overtimeFactor,
            subDt,
            events,
            ctx
          );
          if (f.durability <= 0) break;
        }
      }

      // Remove destroyed non-HQ facilities (keep HQ at 0 durability briefly so victory triggers cleanly)
      for (let fi = facilities.length - 1; fi >= 0; fi--) {
        if (facilities[fi].durability <= 0 && facilities[fi].type !== 'hq') {
          facilities.splice(fi, 1);
        }
      }

      // 4. Ally Follow-up / Link Zones
      this.checkAllyLinks(units, events, ctx, facilities);

      // 5. Enemy-vs-Enemy Chain Collisions (with TANK Anchor Stop!) & Friendly Solid Rebound
      this.resolveFlyingUnitCollisions(units, events, ctx);
    }

    let allSettled = true;
    if (ctx.turnElapsed >= PHYSICS.maxTurnDurationSec) {
      allSettled = true;
    } else {
      for (const u of units) {
        if (!u.alive || !u.flying) continue;
        if (Math.abs(u.vy) > 0.08 || Math.hypot(u.vx, u.vz) > 0.04) {
          allSettled = false;
          break;
        }
        if (u.y > 0.02 && !this.isSupportedByRoof(u, facilities)) {
          allSettled = false;
          break;
        }
      }
    }

    return { events, allSettled };
  }

  private applyHorizontalFriction(
    u: UnitState,
    overtimeFactor: number,
    subDt: number
  ): void {
    const hs = Math.hypot(u.vx, u.vz);
    if (hs <= 0) return;
    const expDamp = Math.exp(-PHYSICS.groundFrictionExp * overtimeFactor * subDt);
    const nextHs =
      hs * expDamp - PHYSICS.groundFrictionLinear * overtimeFactor * subDt;
    if (nextHs <= PHYSICS.stopSpeedThreshold) {
      u.vx = 0;
      u.vz = 0;
    } else {
      const scale = nextHs / hs;
      u.vx *= scale;
      u.vz *= scale;
    }
  }

  private isSupportedByRoof(u: UnitState, facilities: FacilityState[]): boolean {
    for (const f of facilities) {
      if (f.durability <= 0 || !f.blocksMovement) continue;
      if (Math.abs(u.y - f.height) > 0.08) continue;
      const hw = f.width * 0.5 + u.radius * 0.25;
      const hd = f.depth * 0.5 + u.radius * 0.25;
      if (
        u.x >= f.x - hw &&
        u.x <= f.x + hw &&
        u.z >= f.z - hd &&
        u.z <= f.z + hd
      ) {
        return true;
      }
    }
    return false;
  }

  private hasAdjacentSolidCuboidAt(
    worldX: number,
    worldZ: number,
    minHeight: number,
    ignoreId: string,
    facilities: FacilityState[]
  ): boolean {
    for (const other of facilities) {
      if (other.id === ignoreId || other.durability <= 0 || !other.blocksMovement) {
        continue;
      }
      if (other.height <= minHeight) continue;
      const hw = other.width * 0.5 + 0.05;
      const hd = other.depth * 0.5 + 0.05;
      if (
        worldX >= other.x - hw &&
        worldX <= other.x + hw &&
        worldZ >= other.z - hd &&
        worldZ <= other.z + hd
      ) {
        return true;
      }
    }
    return false;
  }

  private resolveUnitCuboidFacility(
    u: UnitState,
    prevY: number,
    f: FacilityState,
    allFacilities: FacilityState[],
    allUnits: UnitState[],
    overtimeFactor: number,
    subDt: number,
    events: PhysicsEvent[],
    ctx: TurnPhysicsContext
  ): void {
    const cdKey = `fac_${f.id}`;
    const trigCount = u.facilityTriggerCounts[cdKey] ?? 0;
    const hw = f.width * 0.5;
    const hd = f.depth * 0.5;

    if (f.type === 'accel') {
      const hs = Math.hypot(u.vx, u.vz);
      if (
        u.y > f.height + 0.4 ||
        u.panelCooldowns[cdKey] ||
        trigCount >= 3 ||
        hs <= PHYSICS.stopSpeedThreshold
      ) {
        return;
      }
      if (
        Math.abs(u.x - f.x) <= hw + u.radius * 0.15 &&
        Math.abs(u.z - f.z) <= hd + u.radius * 0.15
      ) {
        u.panelCooldowns[cdKey] = 0.36;
        u.facilityTriggerCounts[cdKey] = trigCount + 1;
        f.animTimer = 0.35;
        const fwdX = Math.sin(f.yaw);
        const fwdZ = Math.cos(f.yaw);
        const align = (u.vx * fwdX + u.vz * fwdZ) / hs;

        if (align >= -0.18) {
          const boostBase = u.isAnchor ? 13.5 : 22.0;
          const targetSpeed = clamp(Math.max(hs * 1.48, boostBase), boostBase, 31.0);
          const blendX = (u.vx / hs) * 0.18 + fwdX * 0.82;
          const blendZ = (u.vz / hs) * 0.18 + fwdZ * 0.82;
          const bLen = Math.hypot(blendX, blendZ) || 1;
          u.vx = (blendX / bLen) * targetSpeed;
          u.vz = (blendZ / bLen) * targetSpeed;

          ctx.combo += 1;
          const dmg = Math.round(35 * getComboMultiplier(ctx.combo));
          this.applyDamage(u, dmg, events, ctx, {
            kind: 'accel',
            label: 'BOOST',
            color: '#facc15',
            shakeIntensity: 0.16,
          });
        } else {
          u.vx *= 0.28;
          u.vz *= 0.28;
          events.push({
            kind: 'accel',
            position: { x: f.x, y: f.height + 0.3, z: f.z },
            label: 'BRAKE',
            color: '#94a3b8',
          });
        }
      }
      return;
    }

    if (f.type === 'jumppad') {
      if (
        u.y > f.height + 0.42 ||
        u.vy > 4.5 ||
        u.panelCooldowns[cdKey] ||
        trigCount >= 3
      ) {
        return;
      }
      if (
        Math.abs(u.x - f.x) <= hw + u.radius * 0.2 &&
        Math.abs(u.z - f.z) <= hd + u.radius * 0.2
      ) {
        u.panelCooldowns[cdKey] = 0.44;
        u.facilityTriggerCounts[cdKey] = trigCount + 1;
        f.animTimer = 0.4;
        u.y = Math.max(u.y, f.height);
        u.vy = u.isAnchor ? 11.5 : 18.2;
        const hs = Math.hypot(u.vx, u.vz);
        const minH = u.isAnchor ? 5.0 : 8.5;
        if (hs < minH) {
          const nx = hs > 0.15 ? u.vx / hs : Math.sin(f.yaw);
          const nz = hs > 0.15 ? u.vz / hs : Math.cos(f.yaw);
          u.vx = nx * minH;
          u.vz = nz * minH;
        }
        ctx.combo += 1;
        const dmg = Math.round(40 * getComboMultiplier(ctx.combo));
        this.applyDamage(u, dmg, events, ctx, {
          kind: 'jumppad',
          label: 'JUMP',
          color: '#38bdf8',
          shakeIntensity: 0.18,
        });
      }
      return;
    }

    // Solid Grid-Flush Cuboids: 'hq', 'bumper', 'spike', 'block'
    if (u.y > f.height + 0.02) {
      return;
    }

    const overRoof =
      u.x >= f.x - hw - u.radius * 0.25 &&
      u.x <= f.x + hw + u.radius * 0.25 &&
      u.z >= f.z - hd - u.radius * 0.25 &&
      u.z <= f.z + hd + u.radius * 0.25;

    if (overRoof && prevY >= f.height - 0.12 && u.vy > 0) {
      return;
    }

    if (overRoof && prevY >= f.height - 0.12 && u.vy <= 0) {
      u.y = f.height;
      const impactDown = -u.vy;

      if (f.type === 'spike') {
        u.vy = Math.max(impactDown * 0.72, 8.8);
        this.triggerSpikeHit(u, f, allUnits, events, ctx, cdKey);
        return;
      }

      if (f.type === 'hq' && f.owner !== ctx.activePlayer && impactDown >= 2.5) {
        u.vy = Math.max(impactDown * 0.68, 7.5);
        this.triggerEnemyHqCrash(u, f, events, ctx, cdKey, {
          x: u.x,
          y: f.height + 0.3,
          z: u.z,
        });
        return;
      }

      if (impactDown >= PHYSICS.minBounceDownSpeed) {
        const rest = u.slamBounceBoost ? 0.80 : UNIT_SPECS[u.type].restitution;
        u.slamBounceBoost = false;
        u.vy = impactDown * rest;

        if (
          impactDown >= PHYSICS.comboBounceDownSpeed &&
          u.groundBounceCooldown <= 0
        ) {
          u.groundBounceCooldown = 0.14;
          ctx.combo += 1;
          const dmg = Math.round(45 * getComboMultiplier(ctx.combo));
          this.applyDamage(u, dmg, events, ctx, {
            kind: 'roof_bounce',
            label: 'ROOF BOUNCE',
            color: '#93c5fd',
            shakeIntensity: 0.18,
            position: { x: u.x, y: f.height + 0.2, z: u.z },
          });
        }
      } else {
        u.vy = 0;
        this.applyHorizontalFriction(u, overtimeFactor, subDt);
      }
      return;
    }

    // Side Wall Collision
    const minX = f.x - hw;
    const maxX = f.x + hw;
    const minZ = f.z - hd;
    const maxZ = f.z + hd;

    const cx = clamp(u.x, minX, maxX);
    const cz = clamp(u.z, minZ, maxZ);
    const dx = u.x - cx;
    const dz = u.z - cz;
    const distSq = dx * dx + dz * dz;

    if (distSq >= u.radius * u.radius) return;

    const penLeft = Math.abs(u.x - minX);
    const penRight = Math.abs(maxX - u.x);
    const penTop = Math.abs(u.z - minZ);
    const penBottom = Math.abs(maxZ - u.z);

    const candidates = [
      { nx: -1, nz: 0, pen: penLeft, targetX: minX - u.radius - 0.008, targetZ: u.z },
      { nx: 1, nz: 0, pen: penRight, targetX: maxX + u.radius + 0.008, targetZ: u.z },
      { nx: 0, nz: -1, pen: penTop, targetX: u.x, targetZ: minZ - u.radius - 0.008 },
      { nx: 0, nz: 1, pen: penBottom, targetX: u.x, targetZ: maxZ + u.radius + 0.008 },
    ];
    candidates.sort((a, b) => a.pen - b.pen);

    let chosen = candidates[0];
    for (const c of candidates) {
      const probeX = cx + c.nx * 0.35;
      const probeZ = cz + c.nz * 0.35;
      if (!this.hasAdjacentSolidCuboidAt(probeX, probeZ, u.y + 0.08, f.id, allFacilities)) {
        chosen = c;
        break;
      }
    }

    const nx = chosen.nx;
    const nz = chosen.nz;
    const maxC = GRID.halfBoard - u.radius;
    u.x = clamp(chosen.targetX, -maxC, maxC);
    u.z = clamp(chosen.targetZ, -maxC, maxC);

    const vn = u.vx * nx + u.vz * nz;

    // Enemy Unit Slammed into Enemy HQ Core! ("本丸への巻き込み激突ダメージ")
    if (f.type === 'hq') {
      if (vn < 0) {
        const outSpd = Math.max(-vn * 0.88, 9.5 * u.knockbackResist);
        const tx = u.vx - vn * nx;
        const tz = u.vz - vn * nz;
        u.vx = tx * 0.9 + nx * outSpd;
        u.vz = tz * 0.9 + nz * outSpd;
        u.vy = Math.max(u.vy, 3.4);

        if (f.owner !== ctx.activePlayer) {
          this.triggerEnemyHqCrash(u, f, events, ctx, cdKey, {
            x: cx,
            y: Math.max(0.9, u.y + u.height * 0.5),
            z: cz,
          });
        }
      }
      return;
    }

    if (f.type === 'bumper') {
      f.animTimer = 0.28;
      const fwdX = Math.sin(f.yaw);
      const fwdZ = Math.cos(f.yaw);
      const faceDot = nx * fwdX + nz * fwdZ;

      if (faceDot > 0.65) {
        const tangX = u.vx - vn * nx;
        const tangZ = u.vz - vn * nz;
        const baseRebound = u.isAnchor ? 12.5 : 20.5;
        const outNormalSpd =
          trigCount < 3
            ? Math.max(Math.abs(vn) * 1.65, baseRebound)
            : Math.abs(vn) * 0.85;
        u.vx = tangX * 1.04 + nx * outNormalSpd;
        u.vz = tangZ * 1.04 + nz * outNormalSpd;
        if (u.y > 0.15) u.vy = Math.max(u.vy, 2.8);

        if (!u.panelCooldowns[cdKey] && trigCount < 3) {
          u.panelCooldowns[cdKey] = 0.14;
          u.facilityTriggerCounts[cdKey] = trigCount + 1;
          ctx.combo += 1;
          const dmg = Math.round(65 * getComboMultiplier(ctx.combo));
          this.applyDamage(u, dmg, events, ctx, {
            kind: 'bumper_front',
            label: 'HYPER REBOUND',
            color: '#00ffa3',
            shakeIntensity: 0.28,
            hitStopSec: 0.04,
            position: { x: cx, y: u.y + u.height * 0.5, z: cz },
          });
        }
      } else if (faceDot < -0.65) {
        u.vx = nx * 0.35 + (u.vx - vn * nx) * 0.08;
        u.vz = nz * 0.35 + (u.vz - vn * nz) * 0.08;
        u.vy = Math.min(u.vy, 0) * 0.22;

        if (!u.panelCooldowns[cdKey]) {
          u.panelCooldowns[cdKey] = 0.2;
          events.push({
            kind: 'bumper_back',
            position: { x: cx, y: u.y + 0.8, z: cz },
            label: 'ABSORB',
            color: '#71717a',
          });
        }
      } else if (vn < 0) {
        u.vx -= 1.85 * vn * nx;
        u.vz -= 1.85 * vn * nz;
        if (!u.panelCooldowns[cdKey] && Math.hypot(u.vx, u.vz) > 2.2) {
          u.panelCooldowns[cdKey] = 0.14;
          ctx.combo += 1;
          const dmg = Math.round(45 * getComboMultiplier(ctx.combo));
          this.applyDamage(u, dmg, events, ctx, {
            kind: 'block_bounce',
            label: 'WALL',
            color: '#94a3b8',
            shakeIntensity: 0.18,
          });
        }
      }
      return;
    }

    if (f.type === 'block') {
      if (vn < 0) {
        u.vx -= 1.88 * vn * nx;
        u.vz -= 1.88 * vn * nz;
        f.animTimer = 0.2;
        if (!u.panelCooldowns[cdKey] && Math.hypot(u.vx, u.vz) > 2.2) {
          u.panelCooldowns[cdKey] = 0.14;
          ctx.combo += 1;
          const dmg = Math.round(50 * getComboMultiplier(ctx.combo));
          this.applyDamage(u, dmg, events, ctx, {
            kind: 'block_bounce',
            label: u.y > 0.8 ? 'AIR REFLECT' : 'BUILDING HIT',
            color: '#cbd5e1',
            shakeIntensity: 0.22,
            hitStopSec: 0.035,
            position: { x: cx, y: u.y + u.height * 0.5, z: cz },
          });
        }
      }
      return;
    }

    if (f.type === 'spike') {
      if (vn < 0) {
        const outSpd = Math.max(-vn * 1.08, 12.0 * u.knockbackResist);
        const tx = u.vx - vn * nx;
        const tz = u.vz - vn * nz;
        u.vx = tx + nx * outSpd;
        u.vz = tz + nz * outSpd;
        u.vy = Math.max(u.vy, 3.8);
      }
      this.triggerSpikeHit(u, f, allUnits, events, ctx, cdKey);
    }
  }

  private triggerEnemyHqCrash(
    u: UnitState,
    hq: FacilityState,
    events: PhysicsEvent[],
    ctx: TurnPhysicsContext,
    cdKey: string,
    impactPos: Vec3
  ): void {
    if (u.panelCooldowns[cdKey]) return;
    u.panelCooldowns[cdKey] = 0.24;
    hq.animTimer = 0.45;

    ctx.combo += 1;
    const mult = getComboMultiplier(ctx.combo);
    const unitDmg = Math.round(90 * mult);
    const hqCrashDmg = Math.round(480 * mult);

    hq.durability = Math.max(0, hq.durability - hqCrashDmg);

    // Huge HQ Core Crash event!
    events.push({
      kind: 'hq_crash',
      position: { x: hq.x, y: 2.3, z: hq.z },
      damage: hqCrashDmg,
      combo: ctx.combo,
      label: 'CORE CRASH!!',
      color: '#fde047',
      shakeIntensity: 0.56,
      hitStopSec: 0.08,
      targetFacilityId: hq.id,
    });

    this.applyDamage(u, unitDmg, events, ctx, {
      kind: 'block_bounce',
      color: '#fb923c',
      position: impactPos,
    });

    if (hq.durability <= 0) {
      events.push({
        kind: 'hq_destroy',
        position: { x: hq.x, y: 2.1, z: hq.z },
        combo: ctx.combo,
        label: 'CORE BREAK!!',
        color: '#fde047',
        shakeIntensity: 0.88,
        hitStopSec: 0.12,
        targetFacilityId: hq.id,
      });
    }
  }

  private triggerSpikeHit(
    u: UnitState,
    f: FacilityState,
    allUnits: UnitState[],
    events: PhysicsEvent[],
    ctx: TurnPhysicsContext,
    cdKey: string
  ): void {
    if (u.panelCooldowns[cdKey]) return;
    u.panelCooldowns[cdKey] = 0.18;
    f.animTimer = 0.35;
    f.durability -= 1;

    ctx.combo += 1;
    const dmg = Math.round(145 * getComboMultiplier(ctx.combo));
    this.applyDamage(u, dmg, events, ctx, {
      kind: 'spike_hit',
      label: 'SPIKE',
      color: '#ef4444',
      shakeIntensity: 0.28,
      hitStopSec: 0.045,
      spikeKo: true,
    });

    if (f.durability <= 0) {
      events.push({
        kind: 'spike_explode',
        position: { x: f.x, y: 1.2, z: f.z },
        label: 'EXPLODE',
        color: '#f97316',
        shakeIntensity: 0.52,
        hitStopSec: 0.065,
      });

      const blastRadius = GRID.cellSize * 1.65;
      for (const target of allUnits) {
        if (!target.alive || target.y > 4.2) continue;
        const bdx = target.x - f.x;
        const bdz = target.z - f.z;
        const bDist = Math.hypot(bdx, bdz);
        if (bDist <= blastRadius) {
          const bnx = bDist > 1e-3 ? bdx / bDist : 1;
          const bnz = bDist > 1e-3 ? bdz / bDist : 0;
          if (target.owner !== ctx.activePlayer) {
            target.flying = true;
            ctx.combo += 1;
            const blastDmg = Math.round(220 * getComboMultiplier(ctx.combo));
            const kb = 17.5 * target.knockbackResist;
            target.vx = bnx * kb;
            target.vz = bnz * kb;
            target.vy = Math.max(target.vy, 11.5 * (target.isAnchor ? 0.45 : 1));
            this.applyDamage(target, blastDmg, events, ctx, {
              kind: 'spike_explode',
              label: 'BLAST',
              color: '#fb923c',
              spikeKo: true,
            });
          } else {
            const allyBlast = Math.min(70, Math.max(0, target.hp - 1));
            if (allyBlast > 0) target.hp -= allyBlast;
          }
        }
      }
    }
  }

  public settleFlyingUnitsToGrid(
    units: UnitState[],
    facilities: FacilityState[],
    snapImmediate = true
  ): {
    unit: UnitState;
    fromX: number;
    fromY: number;
    fromZ: number;
    toX: number;
    toZ: number;
  }[] {
    const hardBlocked = new Set<string>();
    const softFacilityCells = new Set<string>();

    for (const f of facilities) {
      if (f.durability <= 0 && f.type !== 'hq') continue;
      for (const c of getFacilityCells(f)) {
        const key = `${c.col},${c.row}`;
        if (f.blocksMovement) {
          hardBlocked.add(key);
        } else {
          softFacilityCells.add(key);
        }
      }
    }
    for (const u of units) {
      if (u.alive && !u.flying) {
        hardBlocked.add(`${u.col},${u.row}`);
      }
    }

    const glides: {
      unit: UnitState;
      fromX: number;
      fromY: number;
      fromZ: number;
      toX: number;
      toZ: number;
    }[] = [];

    for (const u of units) {
      if (!u.alive) continue;
      if (!u.flying) {
        const pos = cellToWorld(u.col, u.row);
        u.x = pos.x;
        u.y = 0;
        u.z = pos.z;
        u.vx = 0;
        u.vy = 0;
        u.vz = 0;
        continue;
      }

      const pickNearest = (avoidSoft: boolean): GridCoord | null => {
        let best: GridCoord | null = null;
        let bestDistSq = Infinity;
        for (let r = 0; r < GRID.rows; r++) {
          for (let c = 0; c < GRID.cols; c++) {
            const key = `${c},${r}`;
            if (hardBlocked.has(key)) continue;
            if (avoidSoft && softFacilityCells.has(key)) continue;
            const center = cellToWorld(c, r);
            const dSq = (center.x - u.x) ** 2 + (center.z - u.z) ** 2;
            if (dSq < bestDistSq) {
              bestDistSq = dSq;
              best = { col: c, row: r };
            }
          }
        }
        return best;
      };

      const chosen =
        pickNearest(true) ?? pickNearest(false) ?? { col: u.col, row: u.row };
      const fromX = u.x;
      const fromY = u.y;
      const fromZ = u.z;

      u.col = chosen.col;
      u.row = chosen.row;
      hardBlocked.add(`${chosen.col},${chosen.row}`);

      const snapped = cellToWorld(chosen.col, chosen.row);
      u.vx = 0;
      u.vy = 0;
      u.vz = 0;
      u.flying = false;
      u.slamBounceBoost = false;

      if (snapImmediate) {
        u.x = snapped.x;
        u.y = 0;
        u.z = snapped.z;
      } else {
        glides.push({
          unit: u,
          fromX,
          fromY,
          fromZ,
          toX: snapped.x,
          toZ: snapped.z,
        });
      }
    }

    return glides;
  }

  private computeSmartLinkDir(
    ally: UnitState,
    enemy: UnitState,
    allUnits: UnitState[],
    facilities: FacilityState[],
    ctx: TurnPhysicsContext
  ): { nx: number; nz: number } {
    const rawDx = enemy.x - ally.x;
    const rawDz = enemy.z - ally.z;
    const rawDist = Math.hypot(rawDx, rawDz);
    const hs = Math.hypot(enemy.vx, enemy.vz);

    let baseX =
      hs > 1.0
        ? (enemy.vx / hs) * 0.55 + (rawDist > 0.05 ? (rawDx / rawDist) * 0.45 : 0)
        : rawDist > 0.05
        ? rawDx / rawDist
        : Math.sin(ally.yaw);
    let baseZ =
      hs > 1.0
        ? (enemy.vz / hs) * 0.55 + (rawDist > 0.05 ? (rawDz / rawDist) * 0.45 : 0)
        : rawDist > 0.05
        ? rawDz / rawDist
        : Math.cos(ally.yaw);
    const bLen = Math.hypot(baseX, baseZ) || 1;
    baseX /= bLen;
    baseZ /= bLen;

    let bestTargetDir: { x: number; z: number } | null = null;
    let bestScore = Infinity;

    // Bias smart link toward Enemy HQ if within forward cone!
    const enemyHq = facilities.find(
      (f) => f.type === 'hq' && f.owner !== ctx.activePlayer && f.durability > 0
    );
    if (enemyHq) {
      const hx = enemyHq.x - enemy.x;
      const hz = enemyHq.z - enemy.z;
      const hd = Math.hypot(hx, hz);
      if (hd > 1.0 && hd < 13.5) {
        const dirX = hx / hd;
        const dirZ = hz / hd;
        const dot = baseX * dirX + baseZ * dirZ;
        if (dot >= 0.4) {
          bestScore = hd * (1.35 - dot);
          bestTargetDir = { x: dirX, z: dirZ };
        }
      }
    }

    for (const cand of allUnits) {
      if (!cand.alive || cand.id === ally.id || cand.id === enemy.id) continue;
      if (
        cand.owner === ctx.activePlayer &&
        (cand.followUpUsed || cand.id === ctx.attackerId)
      ) {
        continue;
      }
      const tx = cand.x - enemy.x;
      const tz = cand.z - enemy.z;
      const td = Math.hypot(tx, tz);
      if (td < 1.2 || td > 14.0) continue;
      const dirX = tx / td;
      const dirZ = tz / td;
      const dot = baseX * dirX + baseZ * dirZ;
      if (dot >= 0.45) {
        const score = td * (1.5 - dot);
        if (score < bestScore) {
          bestScore = score;
          bestTargetDir = { x: dirX, z: dirZ };
        }
      }
    }

    if (bestTargetDir) {
      const mx = baseX * 0.3 + bestTargetDir.x * 0.7;
      const mz = baseZ * 0.3 + bestTargetDir.z * 0.7;
      const mLen = Math.hypot(mx, mz) || 1;
      return { nx: mx / mLen, nz: mz / mLen };
    }

    return { nx: baseX, nz: baseZ };
  }

  private checkAllyLinks(
    units: UnitState[],
    events: PhysicsEvent[],
    ctx: TurnPhysicsContext,
    facilities: FacilityState[] = []
  ): void {
    if (ctx.turnElapsed < 0.07) return;

    for (const ally of units) {
      if (
        !ally.alive ||
        ally.owner !== ctx.activePlayer ||
        ally.id === ctx.attackerId ||
        ally.followUpUsed
      ) {
        continue;
      }

      for (const enemy of units) {
        if (!enemy.alive || !enemy.flying || enemy.owner === ctx.activePlayer) {
          continue;
        }

        const dx = enemy.x - ally.x;
        const dz = enemy.z - ally.z;
        const horizDist = Math.hypot(dx, dz);

        if (ally.type === 'power' || ally.type === 'tank') {
          const maxR =
            ally.type === 'power'
              ? FOLLOW_ZONES.power.radius
              : FOLLOW_ZONES.tank.radius;
          const maxH =
            ally.type === 'power'
              ? FOLLOW_ZONES.power.maxHeight
              : FOLLOW_ZONES.tank.maxHeight;

          if (horizDist <= maxR + enemy.radius * 0.35 && enemy.y <= maxH) {
            ally.followUpUsed = true;
            ctx.followUpsThisTurn += 1;
            ctx.combo += 1;

            const { nx, nz } = this.computeSmartLinkDir(
              ally,
              enemy,
              units,
              facilities,
              ctx
            );
            ally.yaw = Math.atan2(nx, nz);
            ally.lungeTimer = 0.2;
            ally.lungeDirX = nx;
            ally.lungeDirZ = nz;

            const baseSpd = ally.type === 'power' ? 21.5 : 17.5;
            const launchSpd = baseSpd * enemy.knockbackResist;
            enemy.vx = nx * launchSpd;
            enemy.vz = nz * launchSpd;
            enemy.vy = Math.max(enemy.vy, (ally.type === 'power' ? 8.0 : 6.5) * (enemy.isAnchor ? 0.5 : 1));

            const dmg = Math.round(
              UNIT_SPECS[ally.type].followDamage * getComboMultiplier(ctx.combo)
            );
            this.applyDamage(enemy, dmg, events, ctx, {
              kind: ally.type === 'power' ? 'follow_power' : 'follow_tank',
              sourcePos: { x: ally.x, y: 0.85, z: ally.z },
              label: ally.type === 'power' ? 'LINK SMASH' : 'SHIELD BASH',
              color: ally.type === 'power' ? '#ef4444' : '#f59e0b',
              shakeIntensity: 0.4,
              hitStopSec: 0.055,
            });
            break;
          }
        } else if (ally.type === 'sniper') {
          let inLaser = false;
          if (enemy.y <= FOLLOW_ZONES.sniper.maxY) {
            const { lx, lz } = worldToLocalXZ(dx, dz, ally.yaw);
            if (
              lz >= ally.radius * 0.4 &&
              lz <= FOLLOW_ZONES.sniper.length &&
              Math.abs(lx) <= FOLLOW_ZONES.sniper.halfWidth + enemy.radius * 0.55
            ) {
              inLaser = true;
            }
          }
          const inCell =
            horizDist <= FOLLOW_ZONES.allyCellLinkRadius + enemy.radius * 0.3 &&
            enemy.y <= ally.height + 0.4;

          if (inLaser || inCell) {
            ally.followUpUsed = true;
            ctx.followUpsThisTurn += 1;
            ctx.combo += 1;

            const fwdX = Math.sin(ally.yaw);
            const fwdZ = Math.cos(ally.yaw);
            const boost = 13.5 * enemy.knockbackResist;
            enemy.vx = enemy.vx * 0.65 + fwdX * boost;
            enemy.vz = enemy.vz * 0.65 + fwdZ * boost;
            enemy.vy = Math.max(enemy.vy + 3.8, 5.8 * (enemy.isAnchor ? 0.5 : 1));

            const dmg = Math.round(
              UNIT_SPECS.sniper.followDamage * getComboMultiplier(ctx.combo)
            );
            this.applyDamage(enemy, dmg, events, ctx, {
              kind: 'follow_sniper',
              sourcePos: { x: ally.x, y: 0.95, z: ally.z },
              label: 'SNIPE LINK',
              color: '#34d399',
              shakeIntensity: 0.34,
              hitStopSec: 0.055,
            });
            break;
          }
        } else if (ally.type === 'tricker') {
          if (
            horizDist <= FOLLOW_ZONES.tricker.radius + enemy.radius * 0.35 &&
            enemy.y >= FOLLOW_ZONES.tricker.minEnemyBottomY &&
            enemy.y <= FOLLOW_ZONES.tricker.maxEnemyBottomY
          ) {
            ally.followUpUsed = true;
            ctx.followUpsThisTurn += 1;
            ctx.combo += 1;

            const { nx, nz } = this.computeSmartLinkDir(
              ally,
              enemy,
              units,
              facilities,
              ctx
            );
            const hs = Math.hypot(enemy.vx, enemy.vz);
            const slamHoriz = Math.max(hs * 1.18, 10.5 * enemy.knockbackResist);
            enemy.vx = nx * slamHoriz;
            enemy.vz = nz * slamHoriz;
            enemy.vy = -24.0;
            enemy.slamBounceBoost = true;

            const dmg = Math.round(
              UNIT_SPECS.tricker.followDamage * getComboMultiplier(ctx.combo)
            );
            this.applyDamage(enemy, dmg, events, ctx, {
              kind: 'follow_tricker',
              sourcePos: {
                x: ally.x,
                y: FOLLOW_ZONES.tricker.ringCenterY,
                z: ally.z,
              },
              label: 'AERIAL LINK',
              color: '#60a5fa',
              shakeIntensity: 0.5,
              hitStopSec: 0.065,
              aerialKo: true,
            });
            break;
          }

          if (
            horizDist <= FOLLOW_ZONES.allyCellLinkRadius + enemy.radius * 0.3 &&
            enemy.y < FOLLOW_ZONES.tricker.minEnemyBottomY
          ) {
            ally.followUpUsed = true;
            ctx.followUpsThisTurn += 1;
            ctx.combo += 1;

            const { nx, nz } = this.computeSmartLinkDir(
              ally,
              enemy,
              units,
              facilities,
              ctx
            );
            ally.yaw = Math.atan2(nx, nz);
            ally.lungeTimer = 0.2;
            ally.lungeDirX = nx;
            ally.lungeDirZ = nz;

            const liftHoriz = 15.0 * enemy.knockbackResist;
            enemy.vx = nx * liftHoriz;
            enemy.vz = nz * liftHoriz;
            enemy.vy = enemy.isAnchor ? 8.5 : 16.8;

            const dmg = Math.round(180 * getComboMultiplier(ctx.combo));
            this.applyDamage(enemy, dmg, events, ctx, {
              kind: 'follow_tricker',
              sourcePos: { x: ally.x, y: 0.7, z: ally.z },
              label: 'LIFT LINK',
              color: '#38bdf8',
              shakeIntensity: 0.34,
              hitStopSec: 0.05,
            });
            break;
          }
        }
      }
    }
  }

  private resolveFlyingUnitCollisions(
    units: UnitState[],
    events: PhysicsEvent[],
    ctx: TurnPhysicsContext
  ): void {
    const maxC = GRID.halfBoard;

    for (let i = 0; i < units.length; i++) {
      const a = units[i];
      if (!a.alive) continue;

      for (let j = i + 1; j < units.length; j++) {
        const b = units[j];
        if (!b.alive) continue;
        if (!a.flying && !b.flying) continue;

        if (a.y + a.height <= b.y || b.y + b.height <= a.y) continue;

        const dx = b.x - a.x;
        const dz = b.z - a.z;
        const extraHitPad =
          a.owner !== ctx.activePlayer && b.owner !== ctx.activePlayer ? 0.25 : 0;
        const minDist = a.radius + b.radius + extraHitPad;
        const distSq = dx * dx + dz * dz;
        if (distSq >= minDist * minDist) continue;

        const dist = Math.sqrt(distSq);
        const nx = dist > 1e-4 ? dx / dist : 1;
        const nz = dist > 1e-4 ? dz / dist : 0;
        const overlap = minDist - dist + 0.01;

        if (a.owner !== ctx.activePlayer && b.owner !== ctx.activePlayer) {
          if (a.flying && !b.flying) {
            this.resolveTeammateCrash(a, b, nx, nz, overlap, events, ctx);
          } else if (b.flying && !a.flying) {
            this.resolveTeammateCrash(b, a, -nx, -nz, overlap, events, ctx);
          } else {
            a.x = clamp(a.x - nx * overlap * 0.5, -(maxC - a.radius), maxC - a.radius);
            a.z = clamp(a.z - nz * overlap * 0.5, -(maxC - a.radius), maxC - a.radius);
            b.x = clamp(b.x + nx * overlap * 0.5, -(maxC - b.radius), maxC - b.radius);
            b.z = clamp(b.z + nz * overlap * 0.5, -(maxC - b.radius), maxC - b.radius);

            const rvx = b.vx - a.vx;
            const rvz = b.vz - a.vz;
            const vn = rvx * nx + rvz * nz;
            if (vn < 0) {
              const invA = 1 / a.mass;
              const invB = 1 / b.mass;
              const jImp = (-(1 + 0.88) * vn) / (invA + invB);
              a.vx -= jImp * nx * invA;
              a.vz -= jImp * nz * invA;
              b.vx += jImp * nx * invB;
              b.vz += jImp * nz * invB;

              if (vn < -2.0 && !a.unitHitCooldowns[b.id]) {
                a.unitHitCooldowns[b.id] = 0.22;
                b.unitHitCooldowns[a.id] = 0.22;
                ctx.combo += 1;
                const dmg = Math.round(95 * getComboMultiplier(ctx.combo));
                this.applyDamage(b, dmg, events, ctx, {
                  kind: 'enemy_chain',
                  label: 'CRASH',
                  color: '#e879f9',
                  shakeIntensity: 0.28,
                  hitStopSec: 0.04,
                });
              }
            }
          }
          continue;
        }

        const flyingEnemy = a.flying ? a : b;
        const outNx = a.flying ? -nx : nx;
        const outNz = a.flying ? -nz : nz;

        flyingEnemy.x = clamp(
          flyingEnemy.x + outNx * overlap,
          -(maxC - flyingEnemy.radius),
          maxC - flyingEnemy.radius
        );
        flyingEnemy.z = clamp(
          flyingEnemy.z + outNz * overlap,
          -(maxC - flyingEnemy.radius),
          maxC - flyingEnemy.radius
        );

        const vn = flyingEnemy.vx * outNx + flyingEnemy.vz * outNz;
        if (vn < 0) {
          flyingEnemy.vx -= 1.82 * vn * outNx;
          flyingEnemy.vz -= 1.82 * vn * outNz;
        }
      }
    }
  }

  /**
   * Handles a flying unit crashing into a stationary teammate:
   * - If stationaryUnit.isAnchor (TANK): ANCHOR STOP! Tank stays unmoved & catches/halts the flying teammate!
   * - Otherwise: CHAIN SMASH launches the stationary teammate flying too!
   */
  private resolveTeammateCrash(
    mover: UnitState,
    stationaryTeammate: UnitState,
    nx: number,
    nz: number,
    overlap: number,
    events: PhysicsEvent[],
    ctx: TurnPhysicsContext
  ): void {
    const maxC = GRID.halfBoard;

    if (stationaryTeammate.isAnchor) {
      // Push mover cleanly outside minDist (radiusA + radiusB + 0.25) & halt its momentum!
      const safeSep = mover.radius + stationaryTeammate.radius + 0.32;
      mover.x = clamp(
        stationaryTeammate.x - nx * safeSep,
        -(maxC - mover.radius),
        maxC - mover.radius
      );
      mover.z = clamp(
        stationaryTeammate.z - nz * safeSep,
        -(maxC - mover.radius),
        maxC - mover.radius
      );
      mover.vx = 0;
      mover.vz = 0;
      mover.vy = 0;
      mover.y = 0;

      if (!mover.unitHitCooldowns[stationaryTeammate.id]) {
        mover.unitHitCooldowns[stationaryTeammate.id] = 0.5;
        stationaryTeammate.lungeTimer = 0.18;
        stationaryTeammate.lungeDirX = -nx;
        stationaryTeammate.lungeDirZ = -nz;

        const braceDmg = Math.round(45 * getComboMultiplier(ctx.combo));
        this.applyDamage(stationaryTeammate, braceDmg, events, ctx, {
          kind: 'anchor_stop',
          label: 'ANCHOR STOP!',
          color: '#f59e0b',
          shakeIntensity: 0.28,
          hitStopSec: 0.055,
        });
      }
      return;
    }

    mover.x = clamp(
      mover.x - nx * overlap * 0.5,
      -(maxC - mover.radius),
      maxC - mover.radius
    );
    mover.z = clamp(
      mover.z - nz * overlap * 0.5,
      -(maxC - mover.radius),
      maxC - mover.radius
    );

    const moverSpeed = Math.hypot(mover.vx, mover.vz);
    stationaryTeammate.flying = true;
    const launchSpd =
      Math.max(moverSpeed * 0.92, 16.0) * stationaryTeammate.knockbackResist;
    stationaryTeammate.vx = nx * launchSpd;
    stationaryTeammate.vz = nz * launchSpd;
    stationaryTeammate.vy = Math.max(mover.vy * 0.55, 6.8);

    const dot = mover.vx * nx + mover.vz * nz;
    const tangX = mover.vx - dot * nx;
    const tangZ = mover.vz - dot * nz;
    mover.vx = tangX * 0.9 - nx * Math.max(moverSpeed * 0.32, 4.5);
    mover.vz = tangZ * 0.9 - nz * Math.max(moverSpeed * 0.32, 4.5);

    mover.unitHitCooldowns[stationaryTeammate.id] = 0.25;
    stationaryTeammate.unitHitCooldowns[mover.id] = 0.25;

    ctx.combo += 1;
    const mult = getComboMultiplier(ctx.combo);
    const dmgTarget = Math.round(125 * mult);
    const dmgMover = Math.round(55 * mult);

    this.applyDamage(stationaryTeammate, dmgTarget, events, ctx, {
      kind: 'enemy_chain',
      label: 'CHAIN SMASH',
      color: '#e879f9',
      shakeIntensity: 0.35,
      hitStopSec: 0.05,
    });
    if (mover.alive) {
      this.applyDamage(mover, dmgMover, events, ctx, {
        kind: 'enemy_chain',
        color: '#f0abfc',
      });
    }
  }

  private applyDamage(
    target: UnitState,
    damage: number,
    events: PhysicsEvent[],
    ctx: TurnPhysicsContext,
    meta: {
      kind: PhysicsEvent['kind'];
      label?: string;
      color?: string;
      shakeIntensity?: number;
      hitStopSec?: number;
      sourcePos?: Vec3;
      position?: Vec3;
      aerialKo?: boolean;
      spikeKo?: boolean;
    }
  ): void {
    if (!target.alive) return;
    target.hp = Math.max(0, target.hp - damage);
    const pos = meta.position ?? {
      x: target.x,
      y: target.y + target.height * 0.85,
      z: target.z,
    };

    events.push({
      kind: meta.kind,
      position: pos,
      sourcePos: meta.sourcePos,
      damage,
      combo: ctx.combo,
      label: meta.label,
      color: meta.color,
      shakeIntensity: meta.shakeIntensity,
      hitStopSec: meta.hitStopSec,
      targetUnitId: target.id,
    });

    if (target.hp <= 0) {
      target.alive = false;
      target.flying = false;
      const isAerial = Boolean(meta.aerialKo || target.y >= 0.8);
      events.push({
        kind: 'ko',
        position: { x: target.x, y: target.y + 1.0, z: target.z },
        combo: ctx.combo,
        label: isAerial ? 'AERIAL KO' : 'BAIL OUT',
        color: '#fde047',
        shakeIntensity: 0.58,
        hitStopSec: 0.08,
        targetUnitId: target.id,
        aerialKo: isAerial,
        spikeKo: Boolean(meta.spikeKo),
      });
    }
  }

  public predictSmashTrajectory(
    attacker: UnitState,
    destCol: number,
    destRow: number,
    targetEnemy: UnitState,
    aimYaw: number,
    allUnits: UnitState[],
    facilities: FacilityState[]
  ): TrajectoryResult {
    const points: Vec3[] = [];
    const reflectPoints: Vec3[] = [];
    let hitPoint: Vec3 | null = null;
    let hitNormal: Vec3 | null = null;
    let hitsEnemyHq = false;

    const simUnits: UnitState[] = allUnits.map((u) => {
      if (u.id === attacker.id) {
        const p = cellToWorld(destCol, destRow);
        return {
          ...u,
          col: destCol,
          row: destRow,
          x: p.x,
          y: 0,
          z: p.z,
          panelCooldowns: {},
          facilityTriggerCounts: {},
          unitHitCooldowns: {},
        };
      }
      return {
        ...u,
        panelCooldowns: {},
        facilityTriggerCounts: {},
        unitHitCooldowns: {},
      };
    });
    const simFacs: FacilityState[] = facilities.map((f) => ({
      ...f,
      durability: f.type === 'hq' ? 999999 : f.durability,
    }));

    const simAttacker = simUnits.find((u) => u.id === attacker.id);
    const simEnemy = simUnits.find((u) => u.id === targetEnemy.id);
    if (!simAttacker || !simEnemy) {
      return {
        points,
        hitPoint,
        hitNormal,
        reflectPoints,
        hitsEnemyHq: false,
        landingCell: null,
      };
    }
    simEnemy.hp = 999999;

    const ctx: TurnPhysicsContext = {
      activePlayer: attacker.owner,
      attackerId: attacker.id,
      combo: 0,
      turnElapsed: 0,
      followUpsThisTurn: 0,
    };

    const previewTiming: TimingJudgement = {
      grade: 'GOOD',
      speedMult: 1.0,
      damageMult: 1.0,
      color: '#38bdf8',
    };
    this.initiateSmash(simAttacker, simEnemy, aimYaw, previewTiming, ctx, true);

    const centerOffset = simEnemy.height * 0.5;
    points.push({
      x: simEnemy.x,
      y: simEnemy.y + centerOffset,
      z: simEnemy.z,
    });

    const dtStep = 0.015;
    const maxSteps = 120;

    for (let i = 0; i < maxSteps; i++) {
      const prevVx = simEnemy.vx;
      const prevVz = simEnemy.vz;
      const prevVy = simEnemy.vy;
      const prevY = simEnemy.y;

      const { events } = this.step(dtStep, simUnits, simFacs, ctx);

      const curPt = {
        x: simEnemy.x,
        y: simEnemy.y + centerOffset,
        z: simEnemy.z,
      };
      points.push(curPt);

      if (events.some((e) => e.kind === 'hq_crash')) {
        hitsEnemyHq = true;
      }

      const impactEv = events.find(
        (e) =>
          e.kind === 'hq_crash' ||
          e.kind === 'anchor_stop' ||
          e.kind === 'wall' ||
          e.kind === 'roof_bounce' ||
          e.kind === 'bumper_front' ||
          e.kind === 'bumper_back' ||
          e.kind === 'block_bounce' ||
          e.kind === 'spike_hit' ||
          e.kind === 'follow_power' ||
          e.kind === 'follow_tank' ||
          e.kind === 'follow_sniper' ||
          e.kind === 'follow_tricker' ||
          e.kind === 'enemy_chain'
      );

      if (impactEv) {
        hitPoint = impactEv.position
          ? { ...impactEv.position }
          : { ...curPt };
        hitNormal =
          impactEv.kind === 'roof_bounce'
            ? { x: 0, y: 1, z: 0 }
            : { x: -(prevVx || 0), y: 0, z: -(prevVz || 1) };

        reflectPoints.push({ ...curPt });
        for (let r = 0; r < 14; r++) {
          const res = this.step(dtStep, simUnits, simFacs, ctx);
          if (res.events.some((e) => e.kind === 'hq_crash')) hitsEnemyHq = true;
          reflectPoints.push({
            x: simEnemy.x,
            y: simEnemy.y + centerOffset,
            z: simEnemy.z,
          });
        }
        break;
      }

      if (
        i > 4 &&
        ((prevY > 0.02 && simEnemy.y <= 0.01) ||
          (prevVy < -1.0 && simEnemy.vy >= 0 && simEnemy.y < 0.45))
      ) {
        hitPoint = { x: simEnemy.x, y: 0.08, z: simEnemy.z };
        hitNormal = { x: 0, y: 1, z: 0 };

        reflectPoints.push({ ...curPt });
        for (let r = 0; r < 12; r++) {
          const res = this.step(dtStep, simUnits, simFacs, ctx);
          if (res.events.some((e) => e.kind === 'hq_crash')) hitsEnemyHq = true;
          reflectPoints.push({
            x: simEnemy.x,
            y: simEnemy.y + centerOffset,
            z: simEnemy.z,
          });
        }
        break;
      }

      if (Math.hypot(simEnemy.vx, simEnemy.vz) < 0.25 && simEnemy.y <= 0.02) {
        hitPoint = { x: simEnemy.x, y: 0.08, z: simEnemy.z };
        hitNormal = { x: 0, y: 1, z: 0 };
        break;
      }
    }

    const landingCell = worldToCell(simEnemy.x, simEnemy.z);
    return { points, hitPoint, hitNormal, reflectPoints, hitsEnemyHq, landingCell };
  }
}
