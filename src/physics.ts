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

    const massScale = 1 / Math.pow(targetEnemy.mass, 0.45);
    const hSpeed = spec.smashHorizontalSpeed * massScale * timing.speedMult;

    targetEnemy.flying = true;
    targetEnemy.vx = dirX * hSpeed;
    targetEnemy.vz = dirZ * hSpeed;
    targetEnemy.vy = spec.smashUpwardVy * clamp(0.85 + (timing.speedMult - 1) * 0.5, 0.72, 1.25);
    targetEnemy.yaw = Math.atan2(-dirX, -dirZ);

    ctx.combo = 1;
    const dmg = Math.round(spec.smashDamage * timing.damageMult);
    this.applyDamage(targetEnemy, dmg, events, ctx, {
      kind: 'smash',
      sourcePos: { x: attacker.x, y: 0.9, z: attacker.z },
      label: silentPreview ? 'SMASH' : `${timing.grade}!`,
      color: timing.color,
      shakeIntensity: timing.grade === 'PERFECT' ? 0.54 : 0.36,
      hitStopSec: timing.grade === 'PERFECT' ? 0.075 : 0.055,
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

        // Apply gravity whenever above ground (roof support is resolved right after in step 3)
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

      // 3. Snug Cuboid Facility Side & Top-Roof Collisions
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

      for (let fi = facilities.length - 1; fi >= 0; fi--) {
        if (facilities[fi].durability <= 0) {
          facilities.splice(fi, 1);
        }
      }

      // 4. Ally Follow-up / Link Zones
      this.checkAllyLinks(units, events, ctx);

      // 5. Enemy-vs-Enemy Chain Collisions & Friendly Solid Rebound
      this.resolveFlyingUnitCollisions(units, events, ctx);
    }

    let allSettled = true;
    if (ctx.turnElapsed >= PHYSICS.maxTurnDurationSec) {
      allSettled = true;
    } else {
      for (const u of units) {
        if (!u.alive || !u.flying) continue;
        // Settled when horizontal velocity is 0 and vertical velocity is 0 (either on ground or resting on a roof)
        if (Math.abs(u.vy) > 0.08 || Math.hypot(u.vx, u.vz) > 0.04) {
          allSettled = false;
          break;
        }
        // If resting in mid-air NOT supported by a cuboid roof, keep falling!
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

    // Low non-blocking cuboid pads: Accel & JumpPad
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
        u.vy = 18.2;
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

    // Solid Grid-Flush Cuboids: 'bumper', 'spike', 'block'
    if (u.y > f.height + 0.02) {
      return; // Cleanly flying above this cuboid!
    }

    // Case 1: Top Roof Collision / Landing ("施設（直方体）の上面への衝突")
    const overRoof =
      u.x >= f.x - hw - u.radius * 0.25 &&
      u.x <= f.x + hw + u.radius * 0.25 &&
      u.z >= f.z - hd - u.radius * 0.25 &&
      u.z <= f.z + hd + u.radius * 0.25;

    // Just bounced off / resting on this roof (vy > 0): never fall through to side-wall resolution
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

    // Case 2: Vertical Side Wall Collision ("高い施設は空中で側面衝突して反射")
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

    // Determine axis-aligned outward face normal, suppressing internal seams between touching cuboids!
    const penLeft = Math.abs(u.x - minX);
    const penRight = Math.abs(maxX - u.x);
    const penTop = Math.abs(u.z - minZ);
    const penBottom = Math.abs(maxZ - u.z);

    const candidates: { nx: number; nz: number; pen: number; targetX: number; targetZ: number }[] = [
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

    if (f.type === 'bumper') {
      f.animTimer = 0.28;
      const fwdX = Math.sin(f.yaw);
      const fwdZ = Math.cos(f.yaw);
      const faceDot = nx * fwdX + nz * fwdZ;

      if (faceDot > 0.65) {
        // Bright Neon Front Face -> Hyper Rebound!
        const tangX = u.vx - vn * nx;
        const tangZ = u.vz - vn * nz;
        const outNormalSpd =
          trigCount < 3 ? Math.max(Math.abs(vn) * 1.65, 20.5) : Math.abs(vn) * 0.85;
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
        // Dark Absorber Back Face -> Deadens momentum!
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
        // Side faces of bumper cuboid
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
        const outSpd = Math.max(-vn * 1.08, 12.0);
        const tx = u.vx - vn * nx;
        const tz = u.vz - vn * nz;
        u.vx = tx + nx * outSpd;
        u.vz = tz + nz * outSpd;
        u.vy = Math.max(u.vy, 3.8);
      }
      this.triggerSpikeHit(u, f, allUnits, events, ctx, cdKey);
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
            target.vx = bnx * (17.5 / Math.sqrt(target.mass));
            target.vz = bnz * (17.5 / Math.sqrt(target.mass));
            target.vy = Math.max(target.vy, 11.5);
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
      if (f.durability <= 0) continue;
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
    ctx: TurnPhysicsContext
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
            enemy.vy = Math.max(enemy.vy, 8.0);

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
            enemy.vy = Math.max(enemy.vy + 3.8, 5.8);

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
          a.owner !== ctx.activePlayer && b.owner !== ctx.activePlayer ? 0.22 : 0;
        const minDist = a.radius + b.radius + extraHitPad;
        const distSq = dx * dx + dz * dz;
        if (distSq >= minDist * minDist) continue;

        const dist = Math.sqrt(distSq);
        const nx = dist > 1e-4 ? dx / dist : 1;
        const nz = dist > 1e-4 ? dz / dist : 0;
        const overlap = minDist - dist + 0.01;

        if (a.owner !== ctx.activePlayer && b.owner !== ctx.activePlayer) {
          if (a.flying && !b.flying) {
            this.launchChainedEnemy(a, b, nx, nz, overlap, events, ctx);
          } else if (b.flying && !a.flying) {
            this.launchChainedEnemy(b, a, -nx, -nz, overlap, events, ctx);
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
    stationaryEnemy.vy = Math.max(mover.vy * 0.55, 6.8);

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
   * Predicts the 3D parabolic trajectory and exact first impact point (wall, cuboid side/roof, unit, or ground)
   * for State B TPS Smash Aiming!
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
    let hitNormal: Vec3 | null = null;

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
      return { points, hitPoint, hitNormal, reflectPoints, landingCell: null };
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

      // 1. Check facility / wall / roof / unit collision event
      const impactEv = events.find(
        (e) =>
          e.kind === 'wall' ||
          e.kind === 'roof_bounce' ||
          e.kind === 'bumper_front' ||
          e.kind === 'bumper_back' ||
          e.kind === 'block_bounce' ||
          e.kind === 'spike_hit' ||
          e.kind === 'follow_power' ||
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
          this.step(dtStep, simUnits, simFacs, ctx);
          reflectPoints.push({
            x: simEnemy.x,
            y: simEnemy.y + centerOffset,
            z: simEnemy.z,
          });
        }
        break;
      }

      // 2. Check first ground landing of the 3D parabolic arc ("最初に衝突する地点（施設・壁・地面）")
      if (
        i > 4 &&
        ((prevY > 0.02 && simEnemy.y <= 0.01) ||
          (prevVy < -1.0 && simEnemy.vy >= 0 && simEnemy.y < 0.45))
      ) {
        hitPoint = { x: simEnemy.x, y: 0.08, z: simEnemy.z };
        hitNormal = { x: 0, y: 1, z: 0 };

        reflectPoints.push({ ...curPt });
        for (let r = 0; r < 12; r++) {
          this.step(dtStep, simUnits, simFacs, ctx);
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
    return { points, hitPoint, hitNormal, reflectPoints, landingCell };
  }
}
