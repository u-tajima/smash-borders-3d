import {
  cellToWorld,
  FOLLOW_ZONES,
  GRID,
  isValidCell,
  PHYSICS,
  UNIT_SPECS,
  worldToCell,
} from './constants';
import {
  FacilityState,
  GridCoord,
  PhysicsEvent,
  PlayerId,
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

export function clampAngleAround(
  yaw: number,
  centerYaw: number,
  maxHalfAngle: number
): number {
  const diff = normalizeAngleDiff(yaw - centerYaw);
  return centerYaw + clamp(diff, -maxHalfAngle, maxHalfAngle);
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

export function localToWorldXZ(
  lx: number,
  lz: number,
  yaw: number
): { wx: number; wz: number } {
  const c = Math.cos(yaw);
  const s = Math.sin(yaw);
  return {
    wx: lx * c + lz * s,
    wz: -lx * s + lz * c,
  };
}

export function getComboMultiplier(combo: number): number {
  return 1 + Math.max(0, combo - 1) * 0.25;
}

/**
 * Computes all reachable 8x8 grid cells within unit.moveRange (4-way BFS).
 * Can pass through allies, cannot pass through enemies or solid facilities,
 * and can only stop on empty cells (or unit's own starting cell).
 */
export function computeReachableCells(
  unit: UnitState,
  allUnits: UnitState[],
  facilities: FacilityState[]
): GridCoord[] {
  const blockedPass = new Set<string>();
  const occupiedStop = new Set<string>();

  for (const f of facilities) {
    if (f.durability > 0) {
      const key = `${f.col},${f.row}`;
      // Never stop directly on top of any facility (including jump pads / accel panels)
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
    { col: unit.col, row: unit.row, dist: 0 },
  ];
  visited.set(`${unit.col},${unit.row}`, 0);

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

/**
 * Returns all living enemy units in the 8 cells surrounding (col, row).
 */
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
    return (dc <= 1 && dr <= 1) && !(dc === 0 && dr === 0);
  });
}

export interface TurnPhysicsContext {
  activePlayer: PlayerId;
  attackerId: string;
  combo: number;
  turnElapsed: number;
  followUpsThisTurn: number;
}

export class PhysicsWorld {
  /**
   * Starts a Smash attack from attacker (already moved to dest cell) onto targetEnemy along aimYaw!
   */
  public initiateSmash(
    attacker: UnitState,
    targetEnemy: UnitState,
    aimYaw: number,
    ctx: TurnPhysicsContext
  ): PhysicsEvent[] {
    const events: PhysicsEvent[] = [];
    const spec = UNIT_SPECS[attacker.type];

    const dirX = Math.sin(aimYaw);
    const dirZ = Math.cos(aimYaw);

    attacker.yaw = Math.atan2(
      targetEnemy.x - attacker.x,
      targetEnemy.z - attacker.z
    );
    attacker.lungeTimer = 0.22;
    attacker.lungeDirX = Math.sin(attacker.yaw);
    attacker.lungeDirZ = Math.cos(attacker.yaw);

    const massScale = 1 / Math.pow(targetEnemy.mass, 0.45);
    const hSpeed = spec.smashHorizontalSpeed * massScale;

    targetEnemy.flying = true;
    targetEnemy.vx = dirX * hSpeed;
    targetEnemy.vz = dirZ * hSpeed;
    targetEnemy.vy = spec.smashUpwardVy;
    targetEnemy.yaw = Math.atan2(-dirX, -dirZ);

    ctx.combo = 1;
    const dmg = spec.smashDamage;
    this.applyDamage(targetEnemy, dmg, events, ctx, {
      kind: 'smash',
      sourcePos: { x: attacker.x, y: 0.9, z: attacker.z },
      label: attacker.type === 'tricker' ? 'LIFT SMASH' : 'SMASH',
      color: attacker.type === 'tricker' ? '#60a5fa' : '#fef08a',
      shakeIntensity: attacker.type === 'power' ? 0.44 : 0.32,
      hitStopSec: 0.06,
    });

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

    for (let stepIdx = 0; stepIdx < PHYSICS.subSteps; stepIdx++) {
      ctx.turnElapsed += subDt;
      const overtimeFactor =
        ctx.turnElapsed > 8.0 ? 1 + (ctx.turnElapsed - 8.0) * 2.0 : 1;

      // 1. Integrate ONLY flying units! Stationary units remain anchored at cell centers.
      for (const u of units) {
        if (!u.alive || !u.flying) continue;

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

        const wasAirborne = u.y > 0.001 || Math.abs(u.vy) > 0.001;
        if (wasAirborne) {
          u.vy += PHYSICS.gravity * subDt;
          const airDamp = Math.exp(-PHYSICS.airDragPerSec * overtimeFactor * subDt);
          u.vx *= airDamp;
          u.vz *= airDamp;
        }

        u.x += u.vx * subDt;
        u.y += u.vy * subDt;
        u.z += u.vz * subDt;

        // Ground contact & bounce (Y = 0)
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
            const hs = Math.hypot(u.vx, u.vz);
            if (hs > 0) {
              const expDamp = Math.exp(
                -PHYSICS.groundFrictionExp * overtimeFactor * subDt
              );
              const nextHs =
                hs * expDamp -
                PHYSICS.groundFrictionLinear * overtimeFactor * subDt;
              if (nextHs <= PHYSICS.stopSpeedThreshold) {
                u.vx = 0;
                u.vz = 0;
              } else {
                const scale = nextHs / hs;
                u.vx *= scale;
                u.vz *= scale;
              }
            }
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

      // 3. 1x1 Cell Facility collisions & triggers (on flying units)
      for (let fi = facilities.length - 1; fi >= 0; fi--) {
        const f = facilities[fi];
        if (f.durability <= 0) continue;

        for (const u of units) {
          if (!u.alive || !u.flying) continue;
          this.resolveUnitFacility(u, f, units, events, ctx);
          if (f.durability <= 0) break;
        }
      }

      for (let fi = facilities.length - 1; fi >= 0; fi--) {
        if (facilities[fi].durability <= 0) {
          facilities.splice(fi, 1);
        }
      }

      // 4. Ally Link Attacks (flying enemy hits another cell's ally or their Link zone!)
      this.checkAllyLinks(units, events, ctx);

      // 5. Enemy-vs-Enemy collisions (flying enemy hits another enemy -> launches them too!)
      //    & Solid push-out against stationary friendly units whose Link was already used
      this.resolveFlyingUnitCollisions(units, events, ctx);
    }

    // Check if all flying units have settled
    let allSettled = true;
    if (ctx.turnElapsed >= PHYSICS.maxTurnDurationSec) {
      allSettled = true;
    } else {
      for (const u of units) {
        if (!u.alive || !u.flying) continue;
        if (
          u.y > 0.01 ||
          Math.abs(u.vy) > 0.05 ||
          Math.hypot(u.vx, u.vz) > 0.02
        ) {
          allSettled = false;
          break;
        }
      }
    }

    return { events, allSettled };
  }

  /**
   * Assigns each knocked/flying unit to its nearest valid empty 8x8 grid cell
   * (preferring cells free of all facilities, falling back if needed).
   * If snapImmediate is true, snaps (x,y,z) immediately; otherwise returns start->target pairs for smooth glide!
   */
  public settleFlyingUnitsToGrid(
    units: UnitState[],
    facilities: FacilityState[],
    snapImmediate = true
  ): { unit: UnitState; fromX: number; fromZ: number; toX: number; toZ: number }[] {
    const hardBlocked = new Set<string>();
    const softFacilityCells = new Set<string>();

    for (const f of facilities) {
      if (f.durability <= 0) continue;
      const key = `${f.col},${f.row}`;
      if (f.blocksMovement) {
        hardBlocked.add(key);
      } else {
        softFacilityCells.add(key);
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

      const pickNearest = (avoidSoftFacilities: boolean): GridCoord | null => {
        let best: GridCoord | null = null;
        let bestDistSq = Infinity;
        for (let r = 0; r < GRID.rows; r++) {
          for (let c = 0; c < GRID.cols; c++) {
            const key = `${c},${r}`;
            if (hardBlocked.has(key)) continue;
            if (avoidSoftFacilities && softFacilityCells.has(key)) continue;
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

      const chosen = pickNearest(true) ?? pickNearest(false) ?? { col: u.col, row: u.row };
      const fromX = u.x;
      const fromZ = u.z;

      u.col = chosen.col;
      u.row = chosen.row;
      hardBlocked.add(`${chosen.col},${chosen.row}`);

      const snapped = cellToWorld(chosen.col, chosen.row);
      u.y = 0;
      u.vx = 0;
      u.vy = 0;
      u.vz = 0;
      u.flying = false;
      u.slamBounceBoost = false;

      if (snapImmediate) {
        u.x = snapped.x;
        u.z = snapped.z;
      } else {
        glides.push({
          unit: u,
          fromX,
          fromZ,
          toX: snapped.x,
          toZ: snapped.z,
        });
      }
    }

    return glides;
  }

  private resolveUnitFacility(
    u: UnitState,
    f: FacilityState,
    allUnits: UnitState[],
    events: PhysicsEvent[],
    ctx: TurnPhysicsContext
  ): void {
    const cdKey = `fac_${f.id}`;
    const cellHalf = GRID.cellSize * 0.46;
    const trigCount = u.facilityTriggerCounts[cdKey] ?? 0;

    if (f.type === 'accel') {
      const hs = Math.hypot(u.vx, u.vz);
      if (
        u.y > 0.65 ||
        u.panelCooldowns[cdKey] ||
        trigCount >= 3 ||
        hs <= PHYSICS.stopSpeedThreshold
      ) {
        return;
      }
      if (
        Math.abs(u.x - f.x) <= cellHalf + u.radius * 0.25 &&
        Math.abs(u.z - f.z) <= cellHalf + u.radius * 0.25
      ) {
        u.panelCooldowns[cdKey] = 0.36;
        u.facilityTriggerCounts[cdKey] = trigCount + 1;
        f.animTimer = 0.35;
        const fwdX = Math.sin(f.yaw);
        const fwdZ = Math.cos(f.yaw);
        const align = (u.vx * fwdX + u.vz * fwdZ) / hs;

        if (align >= -0.18) {
          const targetSpeed = clamp(Math.max(hs * 1.48, 22.0), 22.0, 31.0);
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
            position: { x: f.x, y: 0.4, z: f.z },
            label: 'BRAKE',
            color: '#94a3b8',
          });
        }
      }
      return;
    }

    if (f.type === 'jumppad') {
      if (u.y > 0.78 || u.vy > 4.5 || u.panelCooldowns[cdKey] || trigCount >= 3) {
        return;
      }
      const dist = Math.hypot(u.x - f.x, u.z - f.z);
      if (dist <= GRID.cellSize * 0.45 + u.radius * 0.35) {
        u.panelCooldowns[cdKey] = 0.44;
        u.facilityTriggerCounts[cdKey] = trigCount + 1;
        f.animTimer = 0.4;
        u.vy = 17.2;
        const hs = Math.hypot(u.vx, u.vz);
        if (hs < 8.5) {
          const nx = hs > 0.15 ? u.vx / hs : Math.sin(f.yaw);
          const nz = hs > 0.15 ? u.vz / hs : Math.cos(f.yaw);
          u.vx = nx * 8.5;
          u.vz = nz * 8.5;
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

    // Solid height-aware 1-cell facilities: 'bumper' and 'spike'
    if (u.y >= f.height) {
      return; // Vaulted cleanly over!
    }

    const halfW =
      f.type === 'bumper' ? GRID.cellSize * 0.46 : GRID.cellSize * 0.43;
    const halfD =
      f.type === 'bumper' ? GRID.cellSize * 0.18 : GRID.cellSize * 0.43;

    const { lx, lz } = worldToLocalXZ(u.x - f.x, u.z - f.z, f.yaw);
    const cx = clamp(lx, -halfW, halfW);
    const cz = clamp(lz, -halfD, halfD);
    const dlx = lx - cx;
    const dlz = lz - cz;
    const distSq = dlx * dlx + dlz * dlz;

    if (distSq >= u.radius * u.radius) return;

    let nlx = 0;
    let nlz = 1;
    let resolvedLx = lx;
    let resolvedLz = lz;

    if (distSq > 1e-6) {
      const dist = Math.sqrt(distSq);
      nlx = dlx / dist;
      nlz = dlz / dist;
      resolvedLx = cx + nlx * (u.radius + 0.01);
      resolvedLz = cz + nlz * (u.radius + 0.01);
    } else {
      const penX = halfW - Math.abs(lx);
      const penZ = halfD - Math.abs(lz);
      if (penX < penZ) {
        nlx = lx >= 0 ? 1 : -1;
        nlz = 0;
        resolvedLx = nlx * (halfW + u.radius + 0.01);
      } else {
        nlx = 0;
        nlz = lz >= 0 ? 1 : -1;
        resolvedLz = nlz * (halfD + u.radius + 0.01);
      }
    }

    const resolvedWorld = localToWorldXZ(resolvedLx, resolvedLz, f.yaw);
    const maxC = GRID.halfBoard - u.radius;
    u.x = clamp(f.x + resolvedWorld.wx, -maxC, maxC);
    u.z = clamp(f.z + resolvedWorld.wz, -maxC, maxC);

    const localVel = worldToLocalXZ(u.vx, u.vz, f.yaw);
    let lvx = localVel.lx;
    let lvz = localVel.lz;

    if (f.type === 'bumper') {
      f.animTimer = 0.28;
      if (nlz > 0.52) {
        if (trigCount < 3) {
          lvz = Math.max(Math.abs(lvz) * 1.68, 20.5);
          lvx *= 1.05;
        } else {
          lvz = Math.abs(lvz) * 0.85;
        }
        if (u.y > 0.15) u.vy = Math.max(u.vy, 2.8);
        const wVel = localToWorldXZ(lvx, lvz, f.yaw);
        u.vx = wVel.wx;
        u.vz = wVel.wz;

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
          });
        }
      } else if (nlz < -0.52) {
        lvx *= 0.08;
        lvz = -0.3;
        u.vy = Math.min(u.vy, 0) * 0.2;
        const wVel = localToWorldXZ(lvx, lvz, f.yaw);
        u.vx = wVel.wx;
        u.vz = wVel.wz;

        if (!u.panelCooldowns[cdKey]) {
          u.panelCooldowns[cdKey] = 0.2;
          events.push({
            kind: 'bumper_back',
            position: { x: u.x, y: u.y + 0.8, z: u.z },
            label: 'ABSORB',
            color: '#71717a',
          });
        }
      } else {
        const vn = lvx * nlx + lvz * nlz;
        if (vn < 0) {
          lvx -= 1.8 * vn * nlx;
          lvz -= 1.8 * vn * nlz;
          const wVel = localToWorldXZ(lvx, lvz, f.yaw);
          u.vx = wVel.wx;
          u.vz = wVel.wz;
        }
      }
      return;
    }

    if (f.type === 'spike') {
      const vn = lvx * nlx + lvz * nlz;
      if (vn < 0) {
        const outSpeed = Math.max(-vn * 1.08, 12.0);
        const tx = lvx - vn * nlx;
        const tz = lvz - vn * nlz;
        lvx = tx + nlx * outSpeed;
        lvz = tz + nlz * outSpeed;
        const wVel = localToWorldXZ(lvx, lvz, f.yaw);
        u.vx = wVel.wx;
        u.vz = wVel.wz;
        u.vy = Math.max(u.vy, 3.8);
      }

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
          position: { x: f.x, y: 1.1, z: f.z },
          label: 'EXPLODE',
          color: '#f97316',
          shakeIntensity: 0.52,
          hitStopSec: 0.065,
        });

        const blastRadius = GRID.cellSize * 1.65; // Covers surrounding 3x3 cells
        for (const target of allUnits) {
          if (!target.alive || target.y > 4.2) continue;
          const bdx = target.x - f.x;
          const bdz = target.z - f.z;
          const bDist = Math.hypot(bdx, bdz);
          if (bDist <= blastRadius) {
            const nx = bDist > 1e-3 ? bdx / bDist : 1;
            const nz = bDist > 1e-3 ? bdz / bDist : 0;
            if (target.owner !== ctx.activePlayer) {
              target.flying = true;
              ctx.combo += 1;
              const blastDmg = Math.round(220 * getComboMultiplier(ctx.combo));
              target.vx = nx * (17.5 / Math.sqrt(target.mass));
              target.vz = nz * (17.5 / Math.sqrt(target.mass));
              target.vy = Math.max(target.vy, 11.5);
              this.applyDamage(target, blastDmg, events, ctx, {
                kind: 'spike_explode',
                label: 'BLAST',
                color: '#fb923c',
                spikeKo: true,
              });
            } else {
              // Non-lethal blast damage to adjacent allies (stays anchored on cell)
              const allyBlast = Math.min(70, Math.max(0, target.hp - 1));
              if (allyBlast > 0) target.hp -= allyBlast;
            }
          }
        }
      }
    }
  }

  /**
   * Computes a smart Link outgoing direction: biases slightly toward another ready ally
   * or another enemy within a ±60 deg forward cone so Link chains feel genuinely tactical!
   */
  private computeSmartLinkDir(
    ally: UnitState,
    enemy: UnitState,
    allUnits: UnitState[],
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

    for (const cand of allUnits) {
      if (!cand.alive || cand.id === ally.id || cand.id === enemy.id) continue;
      if (cand.owner === ctx.activePlayer && (cand.followUpUsed || cand.id === ctx.attackerId)) {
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

  /**
   * Checks Link attacks from allies in OTHER cells when a flying enemy touches them or their Link zone.
   */
  private checkAllyLinks(
    units: UnitState[],
    events: PhysicsEvent[],
    ctx: TurnPhysicsContext
  ): void {
    // Allow smashed enemy to leave its starting square for ~0.07s before ally Links trigger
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

        if (ally.type === 'power') {
          if (
            horizDist <= FOLLOW_ZONES.power.radius + enemy.radius * 0.35 &&
            enemy.y <= FOLLOW_ZONES.power.maxHeight
          ) {
            ally.followUpUsed = true;
            ctx.followUpsThisTurn += 1;
            ctx.combo += 1;

            const { nx, nz } = this.computeSmartLinkDir(ally, enemy, units, ctx);
            ally.yaw = Math.atan2(nx, nz);
            ally.lungeTimer = 0.2;
            ally.lungeDirX = nx;
            ally.lungeDirZ = nz;

            const launchSpd = 21.5 / Math.sqrt(enemy.mass);
            enemy.vx = nx * launchSpd;
            enemy.vz = nz * launchSpd;
            enemy.vy = Math.max(enemy.vy, 7.6);

            const dmg = Math.round(
              UNIT_SPECS.power.followDamage * getComboMultiplier(ctx.combo)
            );
            this.applyDamage(enemy, dmg, events, ctx, {
              kind: 'follow_power',
              sourcePos: { x: ally.x, y: 0.85, z: ally.z },
              label: 'LINK SMASH',
              color: '#ef4444',
              shakeIntensity: 0.42,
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
            enemy.vx = enemy.vx * 0.65 + fwdX * (13.5 / Math.sqrt(enemy.mass));
            enemy.vz = enemy.vz * 0.65 + fwdZ * (13.5 / Math.sqrt(enemy.mass));
            enemy.vy = Math.max(enemy.vy + 3.8, 5.6);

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
          // Case 1: Airborne enemy inside floating Blue Aerial Ring -> Meteor Slam!
          if (
            horizDist <= FOLLOW_ZONES.tricker.radius + enemy.radius * 0.35 &&
            enemy.y >= FOLLOW_ZONES.tricker.minEnemyBottomY &&
            enemy.y <= FOLLOW_ZONES.tricker.maxEnemyBottomY
          ) {
            ally.followUpUsed = true;
            ctx.followUpsThisTurn += 1;
            ctx.combo += 1;

            const { nx, nz } = this.computeSmartLinkDir(ally, enemy, units, ctx);
            const hs = Math.hypot(enemy.vx, enemy.vz);
            const slamHoriz = Math.max(hs * 1.18, 10.5);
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

          // Case 2: Grounded enemy hits Tricker ally's cell -> Lift Link kicks enemy high up!
          if (
            horizDist <= FOLLOW_ZONES.allyCellLinkRadius + enemy.radius * 0.3 &&
            enemy.y < FOLLOW_ZONES.tricker.minEnemyBottomY
          ) {
            ally.followUpUsed = true;
            ctx.followUpsThisTurn += 1;
            ctx.combo += 1;

            const { nx, nz } = this.computeSmartLinkDir(ally, enemy, units, ctx);
            ally.yaw = Math.atan2(nx, nz);
            ally.lungeTimer = 0.2;
            ally.lungeDirX = nx;
            ally.lungeDirZ = nz;

            const liftHoriz = 15.0 / Math.sqrt(enemy.mass);
            enemy.vx = nx * liftHoriz;
            enemy.vz = nz * liftHoriz;
            enemy.vy = 16.8;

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

  /**
   * Handles:
   * 1. Flying enemy colliding into another enemy -> launches the second enemy too!
   * 2. Flying enemy bumping a stationary friendly unit (after Link used or attacker) -> solid bounce.
   */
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

        // Vertical height overlap check
        if (a.y + a.height <= b.y || b.y + b.height <= a.y) continue;

        const dx = b.x - a.x;
        const dz = b.z - a.z;
        const extraHitPad =
          a.owner !== ctx.activePlayer && b.owner !== ctx.activePlayer ? 0.22 : 0;
        const minDist = a.radius + b.radius + extraHitPad;
        const distSq = dx * dx + dz * dz;
        if (distSq >= minDist * minDist) continue;

        const dist = Math.sqrt(distSq);
        const nx = dist > 1e-4 ? dx / dist : 1;
        const nz = dist > 1e-4 ? dz / dist : 0;
        const overlap = minDist - dist + 0.01;

        // Case A: Enemy hits Enemy! ("相手キャラにぶつかったらそいつも飛ばされる")
        if (a.owner !== ctx.activePlayer && b.owner !== ctx.activePlayer) {
          if (a.flying && !b.flying) {
            this.launchChainedEnemy(a, b, nx, nz, overlap, events, ctx);
          } else if (b.flying && !a.flying) {
            this.launchChainedEnemy(b, a, -nx, -nz, overlap, events, ctx);
          } else {
            // Both already flying -> elastic 3D bounce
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

        // Case B: Flying enemy bumps a stationary friendly unit (whose Link isn't triggering)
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

  private launchChainedEnemy(
    mover: UnitState,
    stationaryEnemy: UnitState,
    nx: number,
    nz: number,
    overlap: number,
    events: PhysicsEvent[],
    ctx: TurnPhysicsContext
  ): void {
    const maxC = GRID.halfBoard;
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
    stationaryEnemy.flying = true;
    const launchSpd =
      Math.max(moverSpeed * 0.92, 16.0) / Math.pow(stationaryEnemy.mass, 0.45);
    stationaryEnemy.vx = nx * launchSpd;
    stationaryEnemy.vz = nz * launchSpd;
    stationaryEnemy.vy = Math.max(mover.vy * 0.55, 6.4);

    // Deflect mover slightly so both scatter dynamically
    const dot = mover.vx * nx + mover.vz * nz;
    const tangX = mover.vx - dot * nx;
    const tangZ = mover.vz - dot * nz;
    mover.vx = tangX * 0.9 - nx * Math.max(moverSpeed * 0.32, 4.5);
    mover.vz = tangZ * 0.9 - nz * Math.max(moverSpeed * 0.32, 4.5);

    mover.unitHitCooldowns[stationaryEnemy.id] = 0.25;
    stationaryEnemy.unitHitCooldowns[mover.id] = 0.25;

    ctx.combo += 1;
    const mult = getComboMultiplier(ctx.combo);
    const dmgTarget = Math.round(125 * mult);
    const dmgMover = Math.round(55 * mult);

    this.applyDamage(stationaryEnemy, dmgTarget, events, ctx, {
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

  /**
   * Predicts the targeted enemy's 3D dotted trajectory when smashed at aimYaw!
   */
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
    const simFacs: FacilityState[] = facilities.map((f) => ({ ...f }));

    const simAttacker = simUnits.find((u) => u.id === attacker.id);
    const simEnemy = simUnits.find((u) => u.id === targetEnemy.id);
    if (!simAttacker || !simEnemy) {
      return { points, hitPoint, reflectPoints, landingCell: null };
    }
    // Keep enemy immortal during preview so trajectory doesn't vanish on lethal preview
    simEnemy.hp = 999999;

    const ctx: TurnPhysicsContext = {
      activePlayer: attacker.owner,
      attackerId: attacker.id,
      combo: 0,
      turnElapsed: 0,
      followUpsThisTurn: 0,
    };

    this.initiateSmash(simAttacker, simEnemy, aimYaw, ctx);

    const yOff = 0.32;
    points.push({
      x: simEnemy.x,
      y: simEnemy.y + yOff,
      z: simEnemy.z,
    });

    const dtStep = 0.016;
    const maxSteps = 120;
    let wasHighAirborne = simEnemy.vy > 8.0;

    for (let i = 0; i < maxSteps; i++) {
      const prevVx = simEnemy.vx;
      const prevVz = simEnemy.vz;
      const prevVy = simEnemy.vy;
      const prevY = simEnemy.y;

      const { events } = this.step(dtStep, simUnits, simFacs, ctx);

      points.push({
        x: simEnemy.x,
        y: simEnemy.y + yOff,
        z: simEnemy.z,
      });

      if (simEnemy.y > 1.2) wasHighAirborne = true;

      // Stop primary dotted arc at Ally Link or Enemy Chain impact!
      const specialHit = events.find(
        (e) =>
          e.kind === 'follow_power' ||
          e.kind === 'follow_sniper' ||
          e.kind === 'follow_tricker' ||
          e.kind === 'enemy_chain'
      );
      if (specialHit) {
        hitPoint = {
          x: simEnemy.x,
          y: simEnemy.y + yOff,
          z: simEnemy.z,
        };
        // Short post-link preview segment
        reflectPoints.push({ ...hitPoint });
        for (let r = 0; r < 14; r++) {
          this.step(dtStep, simUnits, simFacs, ctx);
          reflectPoints.push({
            x: simEnemy.x,
            y: simEnemy.y + yOff,
            z: simEnemy.z,
          });
        }
        break;
      }

      // Stop at first high-parabola landing bounce
      if (
        wasHighAirborne &&
        i > 6 &&
        ((prevY > 0.02 && simEnemy.y <= 0.01) ||
          (prevVy < 0 && simEnemy.vy >= 0 && simEnemy.y < 0.42))
      ) {
        hitPoint = { x: simEnemy.x, y: 0.16, z: simEnemy.z };
        break;
      }

      const prevSpd = Math.hypot(prevVx, prevVz);
      const curSpd = Math.hypot(simEnemy.vx, simEnemy.vz);
      if (curSpd < 0.25 && simEnemy.y <= 0.02) {
        hitPoint = { x: simEnemy.x, y: 0.16, z: simEnemy.z };
        break;
      }

      // Stop at first wall / bumper / spike reflection + show reflected dotted segment
      if (prevSpd > 0.5 && curSpd > 0.2) {
        const cosAng = (prevVx * simEnemy.vx + prevVz * simEnemy.vz) / (prevSpd * curSpd);
        if (cosAng < 0.75) {
          hitPoint = {
            x: simEnemy.x,
            y: simEnemy.y + yOff,
            z: simEnemy.z,
          };
          reflectPoints.push({ ...hitPoint });
          for (let r = 0; r < 16; r++) {
            this.step(dtStep, simUnits, simFacs, ctx);
            reflectPoints.push({
              x: simEnemy.x,
              y: simEnemy.y + yOff,
              z: simEnemy.z,
            });
            if (Math.hypot(simEnemy.vx, simEnemy.vz) < 0.3) break;
          }
          break;
        }
      }
    }

    const landingCell = worldToCell(simEnemy.x, simEnemy.z);
    return { points, hitPoint, reflectPoints, landingCell };
  }
}
