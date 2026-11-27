import {
  ARENA,
  FACILITY_SPECS,
  FOLLOW_ZONES,
  PHYSICS,
  UNIT_SPECS,
} from './constants';
import {
  FacilityState,
  PhysicsEvent,
  PlayerId,
  TrajectoryResult,
  UnitState,
  Vec3,
} from './types';

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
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

export interface TurnPhysicsContext {
  activePlayer: PlayerId;
  strikerId: string;
  combo: number;
  turnElapsed: number;
  followUpsThisTurn: number;
}

export class PhysicsWorld {
  public step(
    dt: number,
    units: UnitState[],
    facilities: FacilityState[],
    ctx: TurnPhysicsContext
  ): { events: PhysicsEvent[]; allSettled: boolean } {
    const events: PhysicsEvent[] = [];
    const clampedDt = Math.min(dt, 0.033);
    const subDt = clampedDt / PHYSICS.subSteps;

    // Tick facility visual timers
    for (const f of facilities) {
      if (f.animTimer > 0) {
        f.animTimer = Math.max(0, f.animTimer - clampedDt);
      }
    }

    for (let stepIdx = 0; stepIdx < PHYSICS.subSteps; stepIdx++) {
      ctx.turnElapsed += subDt;

      // Extra damping safety if turn goes very long (> 8.5s) to prevent endless bumper loops
      const overtimeFactor =
        ctx.turnElapsed > 8.5 ? 1 + (ctx.turnElapsed - 8.5) * 1.8 : 1;

      // 1. Integrate positions, gravity, ground bounce & friction
      for (const u of units) {
        if (!u.alive) continue;

        if (u.wallHitCooldown > 0) u.wallHitCooldown = Math.max(0, u.wallHitCooldown - subDt);
        if (u.groundBounceCooldown > 0) {
          u.groundBounceCooldown = Math.max(0, u.groundBounceCooldown - subDt);
        }
        for (const key of Object.keys(u.panelCooldowns)) {
          u.panelCooldowns[key] -= subDt;
          if (u.panelCooldowns[key] <= 0) {
            delete u.panelCooldowns[key];
          }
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

        // Striker rotates smoothly toward horizontal travel direction
        if (u.id === ctx.strikerId) {
          const hs = Math.hypot(u.vx, u.vz);
          if (hs > 1.2) {
            u.yaw = Math.atan2(u.vx, u.vz);
          }
        }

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
              u.knocked &&
              u.owner !== ctx.activePlayer &&
              impactSpeed >= PHYSICS.comboBounceDownSpeed &&
              u.groundBounceCooldown <= 0
            ) {
              u.groundBounceCooldown = 0.14;
              ctx.combo += 1;
              const mult = getComboMultiplier(ctx.combo);
              const bounceBase = hadSlam ? 85 : 38;
              const dmg = Math.round(bounceBase * mult);
              this.applyDamage(u, dmg, events, ctx, {
                kind: 'ground_bounce',
                label: hadSlam ? 'SLAM BOUNCE' : 'BOUNCE',
                color: hadSlam ? '#60a5fa' : '#cbd5e1',
                shakeIntensity: hadSlam ? 0.34 : 0.15,
                hitStopSec: hadSlam ? 0.04 : 0,
              });
            }
          } else {
            u.vy = 0;
            u.slamBounceBoost = false;
            // Ground sliding friction
            const hs = Math.hypot(u.vx, u.vz);
            if (hs > 0) {
              const expDamp = Math.exp(
                -PHYSICS.groundFrictionExp * overtimeFactor * subDt
              );
              let nextHs =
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

      // 2. Outer perimeter wall collisions (Height = ARENA.wallHeight, plus safety containment above)
      for (const u of units) {
        if (!u.alive) continue;
        const maxX = ARENA.halfWidth - u.radius;
        const maxZ = ARENA.halfDepth - u.radius;
        let hitWall = false;
        let hitNormalX = 0;
        let hitNormalZ = 0;

        if (u.x > maxX) {
          u.x = maxX;
          if (u.vx > 0) {
            u.vx = -u.vx * 0.84;
            hitWall = true;
            hitNormalX = -1;
          }
        } else if (u.x < -maxX) {
          u.x = -maxX;
          if (u.vx < 0) {
            u.vx = -u.vx * 0.84;
            hitWall = true;
            hitNormalX = 1;
          }
        }

        if (u.z > maxZ) {
          u.z = maxZ;
          if (u.vz > 0) {
            u.vz = -u.vz * 0.84;
            hitWall = true;
            hitNormalZ = -1;
          }
        } else if (u.z < -maxZ) {
          u.z = -maxZ;
          if (u.vz < 0) {
            u.vz = -u.vz * 0.84;
            hitWall = true;
            hitNormalZ = 1;
          }
        }

        if (hitWall) {
          const speedAfter = Math.hypot(u.vx, u.vz, u.vy);
          if (
            u.knocked &&
            u.owner !== ctx.activePlayer &&
            u.wallHitCooldown <= 0 &&
            speedAfter > 2.2
          ) {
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
                x: u.x - hitNormalX * u.radius,
                y: u.y + u.height * 0.5,
                z: u.z - hitNormalZ * u.radius,
              },
            });
          }
        }
      }

      // 3. Facility interactions & height-aware 3D collisions
      for (let fi = facilities.length - 1; fi >= 0; fi--) {
        const f = facilities[fi];
        if (f.durability <= 0) continue;

        for (const u of units) {
          if (!u.alive) continue;
          this.resolveUnitFacility(u, f, units, events, ctx);
          if (f.durability <= 0) break;
        }
      }

      // Remove destroyed facilities
      for (let fi = facilities.length - 1; fi >= 0; fi--) {
        if (facilities[fi].durability <= 0) {
          facilities.splice(fi, 1);
        }
      }

      // 4. Unit-vs-Unit 3D height-aware collisions
      for (let i = 0; i < units.length; i++) {
        const a = units[i];
        if (!a.alive) continue;
        for (let j = i + 1; j < units.length; j++) {
          const b = units[j];
          if (!b.alive) continue;
          this.resolveUnitPair(a, b, events, ctx);
        }
      }

      // 5. Ally 3D Follow-up Zones
      this.checkFollowUpZones(units, events, ctx);
    }

    // Check if all living units have completely settled on the ground
    let allSettled = true;
    if (ctx.turnElapsed >= PHYSICS.maxTurnDurationSec) {
      for (const u of units) {
        if (!u.alive) continue;
        u.vx = 0;
        u.vy = 0;
        u.vz = 0;
        u.y = 0;
      }
      allSettled = true;
    } else {
      for (const u of units) {
        if (!u.alive) continue;
        if (
          u.y > 0.01 ||
          Math.abs(u.vy) > 0.05 ||
          Math.hypot(u.vx, u.vz) > 0.01
        ) {
          allSettled = false;
          break;
        }
      }
    }

    return { events, allSettled };
  }

  private resolveUnitFacility(
    u: UnitState,
    f: FacilityState,
    allUnits: UnitState[],
    events: PhysicsEvent[],
    ctx: TurnPhysicsContext
  ): void {
    const cdKey = `fac_${f.id}`;

    if (f.type === 'accel') {
      // Floor plate: only affects low-altitude units
      if (u.y > 0.65 || u.panelCooldowns[cdKey]) return;
      const { lx, lz } = worldToLocalXZ(u.x - f.x, u.z - f.z, f.yaw);
      const halfW = f.width * 0.5 + u.radius * 0.35;
      const halfD = f.depth * 0.5 + u.radius * 0.35;
      if (Math.abs(lx) <= halfW && Math.abs(lz) <= halfD) {
        u.panelCooldowns[cdKey] = 0.38;
        f.animTimer = 0.35;
        const fwdX = Math.sin(f.yaw);
        const fwdZ = Math.cos(f.yaw);
        const hs = Math.hypot(u.vx, u.vz);
        const align = hs > 0.15 ? (u.vx * fwdX + u.vz * fwdZ) / hs : 1.0;

        if (align >= -0.18) {
          const targetSpeed = clamp(Math.max(hs * 1.48, 22.5), 22.5, 32.0);
          const blendX = hs > 0.2 ? (u.vx / hs) * 0.2 + fwdX * 0.8 : fwdX;
          const blendZ = hs > 0.2 ? (u.vz / hs) * 0.2 + fwdZ * 0.8 : fwdZ;
          const bLen = Math.hypot(blendX, blendZ) || 1;
          u.vx = (blendX / bLen) * targetSpeed;
          u.vz = (blendZ / bLen) * targetSpeed;

          if (u.knocked && u.owner !== ctx.activePlayer) {
            ctx.combo += 1;
            const dmg = Math.round(35 * getComboMultiplier(ctx.combo));
            this.applyDamage(u, dmg, events, ctx, {
              kind: 'accel',
              label: 'BOOST',
              color: '#facc15',
              shakeIntensity: 0.16,
            });
          } else {
            events.push({
              kind: 'accel',
              position: { x: f.x, y: 0.4, z: f.z },
              label: 'BOOST',
              color: '#facc15',
            });
          }
        } else {
          // Reverse direction -> strong brake
          u.vx *= 0.3;
          u.vz *= 0.3;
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
      const padRadius = FACILITY_SPECS.jumppad.radius ?? 1.35;
      if (u.y > 0.78 || u.vy > 4.5 || u.panelCooldowns[cdKey]) return;
      const dist = Math.hypot(u.x - f.x, u.z - f.z);
      if (dist <= padRadius + u.radius * 0.45) {
        u.panelCooldowns[cdKey] = 0.45;
        f.animTimer = 0.4;
        u.vy = 17.2;
        const hs = Math.hypot(u.vx, u.vz);
        if (hs > 0.1 && hs < 8.5) {
          const s = 8.5 / hs;
          u.vx *= s;
          u.vz *= s;
        }
        if (u.knocked && u.owner !== ctx.activePlayer) {
          ctx.combo += 1;
          const dmg = Math.round(40 * getComboMultiplier(ctx.combo));
          this.applyDamage(u, dmg, events, ctx, {
            kind: 'jumppad',
            label: 'JUMP',
            color: '#38bdf8',
            shakeIntensity: 0.18,
          });
        } else {
          events.push({
            kind: 'jumppad',
            position: { x: f.x, y: 0.6, z: f.z },
            label: 'JUMP',
            color: '#38bdf8',
          });
        }
      }
      return;
    }

    // Solid height-aware OBB facilities: 'bumper' and 'spike'
    if (u.y >= f.height) {
      // Flying cleanly over this facility!
      return;
    }

    const halfW = f.width * 0.5;
    const halfD = f.depth * 0.5;
    const { lx, lz } = worldToLocalXZ(u.x - f.x, u.z - f.z, f.yaw);
    const cx = clamp(lx, -halfW, halfW);
    const cz = clamp(lz, -halfD, halfD);
    const dlx = lx - cx;
    const dlz = lz - cz;
    const distSq = dlx * dlx + dlz * dlz;

    if (distSq >= u.radius * u.radius) return;

    // Compute local collision normal & push unit outside OBB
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
    u.x = clamp(
      f.x + resolvedWorld.wx,
      -(ARENA.halfWidth - u.radius),
      ARENA.halfWidth - u.radius
    );
    u.z = clamp(
      f.z + resolvedWorld.wz,
      -(ARENA.halfDepth - u.radius),
      ARENA.halfDepth - u.radius
    );

    const localVel = worldToLocalXZ(u.vx, u.vz, f.yaw);
    let lvx = localVel.lx;
    let lvz = localVel.lz;

    if (f.type === 'bumper') {
      f.animTimer = 0.28;
      if (nlz > 0.55) {
        // Bright neon FRONT face: super-accelerated reflection!
        lvz = Math.max(Math.abs(lvz) * 1.68, 20.0);
        lvx *= 1.06;
        if (u.y > 0.15) {
          u.vy = Math.max(u.vy, 2.8);
        }
        const newWorldVel = localToWorldXZ(lvx, lvz, f.yaw);
        u.vx = newWorldVel.wx;
        u.vz = newWorldVel.wz;

        if (!u.panelCooldowns[cdKey]) {
          u.panelCooldowns[cdKey] = 0.14;
          if (u.knocked && u.owner !== ctx.activePlayer) {
            ctx.combo += 1;
            const dmg = Math.round(65 * getComboMultiplier(ctx.combo));
            this.applyDamage(u, dmg, events, ctx, {
              kind: 'bumper_front',
              label: 'HYPER REBOUND',
              color: '#00ffa3',
              shakeIntensity: 0.28,
              hitStopSec: 0.04,
            });
          } else {
            events.push({
              kind: 'bumper_front',
              position: { x: u.x, y: u.y + 0.8, z: u.z },
              label: 'REBOUND',
              color: '#00ffa3',
              shakeIntensity: 0.18,
            });
          }
        }
      } else if (nlz < -0.55) {
        // Dark matte BACK face: absorbs momentum and nearly stops!
        lvx *= 0.08;
        lvz = -0.35;
        u.vy = Math.min(u.vy, 0) * 0.2;
        const newWorldVel = localToWorldXZ(lvx, lvz, f.yaw);
        u.vx = newWorldVel.wx;
        u.vz = newWorldVel.wz;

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
        // Thin side edge bounce
        const vn = lvx * nlx + lvz * nlz;
        if (vn < 0) {
          lvx -= 1.8 * vn * nlx;
          lvz -= 1.8 * vn * nlz;
          const newWorldVel = localToWorldXZ(lvx, lvz, f.yaw);
          u.vx = newWorldVel.wx;
          u.vz = newWorldVel.wz;
        }
      }
      return;
    }

    if (f.type === 'spike') {
      const vn = lvx * nlx + lvz * nlz;
      if (vn < 0) {
        const outSpeed = Math.max(-vn * 1.08, 11.5);
        const tx = lvx - vn * nlx;
        const tz = lvz - vn * nlz;
        lvx = tx + nlx * outSpeed;
        lvz = tz + nlz * outSpeed;
        const newWorldVel = localToWorldXZ(lvx, lvz, f.yaw);
        u.vx = newWorldVel.wx;
        u.vz = newWorldVel.wz;
        u.vy = Math.max(u.vy, 3.6);
      }

      if (u.panelCooldowns[cdKey]) return;
      u.panelCooldowns[cdKey] = 0.18;
      f.animTimer = 0.35;
      f.durability -= 1;

      if (u.owner !== ctx.activePlayer) {
        u.knocked = true;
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
      } else {
        // Light non-lethal recoil on friendly unit touching spikes
        const recoil = Math.min(60, Math.max(0, u.hp - 1));
        if (recoil > 0) {
          u.hp -= recoil;
          events.push({
            kind: 'spike_hit',
            position: { x: u.x, y: u.y + u.height, z: u.z },
            damage: recoil,
            label: 'SPIKE',
            color: '#f87171',
            shakeIntensity: 0.18,
          });
        }
      }

      // 2nd hit -> Explosion!
      if (f.durability <= 0) {
        events.push({
          kind: 'spike_explode',
          position: { x: f.x, y: 1.1, z: f.z },
          label: 'EXPLODE',
          color: '#f97316',
          shakeIntensity: 0.52,
          hitStopSec: 0.065,
        });

        const blastRadius = 4.6;
        for (const target of allUnits) {
          if (!target.alive || target.y > 4.2) continue;
          const bdx = target.x - f.x;
          const bdz = target.z - f.z;
          const bDist = Math.hypot(bdx, bdz);
          if (bDist <= blastRadius) {
            const nx = bDist > 0.05 ? bdx / bDist : 0;
            const nz = bDist > 0.05 ? bdz / bDist : 1;
            if (target.owner !== ctx.activePlayer) {
              target.knocked = true;
              ctx.combo += 1;
              const blastDmg = Math.round(220 * getComboMultiplier(ctx.combo));
              target.vx = nx * (17.0 / Math.sqrt(target.mass));
              target.vz = nz * (17.0 / Math.sqrt(target.mass));
              target.vy = Math.max(target.vy, 11.5);
              this.applyDamage(target, blastDmg, events, ctx, {
                kind: 'spike_explode',
                label: 'BLAST',
                color: '#fb923c',
                spikeKo: true,
              });
            } else {
              target.vx = nx * 10.5;
              target.vz = nz * 10.5;
              target.vy = Math.max(target.vy, 7.0);
              const allyBlast = Math.min(65, Math.max(0, target.hp - 1));
              if (allyBlast > 0) target.hp -= allyBlast;
            }
          }
        }
      }
    }
  }

  private resolveUnitPair(
    a: UnitState,
    b: UnitState,
    events: PhysicsEvent[],
    ctx: TurnPhysicsContext
  ): void {
    // Vertical height overlap check (units can fly over each other!)
    if (a.y + a.height <= b.y || b.y + b.height <= a.y) {
      return;
    }

    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const minDist = a.radius + b.radius;
    const distSq = dx * dx + dz * dz;
    if (distSq >= minDist * minDist) return;

    const dist = Math.sqrt(distSq);
    const nx = dist > 1e-4 ? dx / dist : 1;
    const nz = dist > 1e-4 ? dz / dist : 0;

    // Separate horizontally weighted by inverse mass
    const invMassA = 1 / a.mass;
    const invMassB = 1 / b.mass;
    const totalInvMass = invMassA + invMassB;
    const overlap = minDist - dist + 0.01;

    a.x = clamp(
      a.x - nx * overlap * (invMassA / totalInvMass),
      -(ARENA.halfWidth - a.radius),
      ARENA.halfWidth - a.radius
    );
    a.z = clamp(
      a.z - nz * overlap * (invMassA / totalInvMass),
      -(ARENA.halfDepth - a.radius),
      ARENA.halfDepth - a.radius
    );
    b.x = clamp(
      b.x + nx * overlap * (invMassB / totalInvMass),
      -(ARENA.halfWidth - b.radius),
      ARENA.halfWidth - b.radius
    );
    b.z = clamp(
      b.z + nz * overlap * (invMassB / totalInvMass),
      -(ARENA.halfDepth - b.radius),
      ARENA.halfDepth - b.radius
    );

    const rvx = b.vx - a.vx;
    const rvz = b.vz - a.vz;
    const velAlongNormal = rvx * nx + rvz * nz;
    if (velAlongNormal > 0) return;

    // Check if Striker is hitting an Enemy directly!
    const aIsStriker = a.id === ctx.strikerId && b.owner !== ctx.activePlayer;
    const bIsStriker = b.id === ctx.strikerId && a.owner !== ctx.activePlayer;

    if (aIsStriker || bIsStriker) {
      const striker = aIsStriker ? a : b;
      const enemy = aIsStriker ? b : a;
      const strikerSpeed = Math.hypot(striker.vx, striker.vz);
      const canDirectSmash =
        strikerSpeed >= 2.2 &&
        ctx.turnElapsed - enemy.lastHitByStrikerTime >= 0.28;

      if (canDirectSmash) {
        const hitNx = aIsStriker ? nx : -nx;
        const hitNz = aIsStriker ? nz : -nz;

        const strikerSpec = UNIT_SPECS[striker.type];
        const powerRatio = clamp(
          strikerSpeed / strikerSpec.maxLaunchSpeed,
          0.45,
          1.35
        );
        const massScale = 1 / Math.pow(enemy.mass, 0.55);

        // Apply signature 3D knockback vector (vx, vy, vz)
        const kbHoriz = strikerSpec.smashHorizontalSpeed * powerRatio * massScale;
        enemy.vx = hitNx * kbHoriz;
        enemy.vz = hitNz * kbHoriz;
        enemy.vy = Math.max(
          enemy.vy,
          strikerSpec.smashUpwardVy * clamp(powerRatio + 0.15, 0.7, 1.25)
        );
        enemy.knocked = true;
        enemy.lastHitByStrikerTime = ctx.turnElapsed;

        // Striker reaction after impact
        const reboundFactor =
          striker.type === 'power'
            ? 0.52
            : striker.type === 'sniper'
            ? 0.35
            : 0.22;
        striker.vx =
          striker.vx * reboundFactor - hitNx * 3.2 * (enemy.mass / striker.mass);
        striker.vz =
          striker.vz * reboundFactor - hitNz * 3.2 * (enemy.mass / striker.mass);

        ctx.combo += 1;
        const dmg = Math.round(
          strikerSpec.smashDamage * getComboMultiplier(ctx.combo)
        );
        this.applyDamage(enemy, dmg, events, ctx, {
          kind: 'smash',
          label: striker.type === 'tricker' ? 'LIFT SMASH' : 'SMASH',
          color: striker.type === 'tricker' ? '#60a5fa' : '#f8fafc',
          shakeIntensity: striker.type === 'power' ? 0.42 : 0.3,
          hitStopSec: 0.055,
        });
        return;
      }
    }

    // Standard elastic impulse (ally-ally, knocked enemy hitting another enemy, etc.)
    const restitution = 0.86;
    const jImpulse = (-(1 + restitution) * velAlongNormal) / totalInvMass;
    const impX = jImpulse * nx;
    const impZ = jImpulse * nz;
    a.vx -= impX * invMassA;
    a.vz -= impZ * invMassA;
    b.vx += impX * invMassB;
    b.vz += impZ * invMassB;

    // Billiard chain: knocked enemy collides into another enemy at meaningful speed!
    if (
      velAlongNormal < -1.8 &&
      a.owner !== ctx.activePlayer &&
      b.owner !== ctx.activePlayer &&
      (a.knocked || b.knocked)
    ) {
      const newlyHit = !a.knocked ? a : !b.knocked ? b : b;
      a.knocked = true;
      b.knocked = true;
      newlyHit.vy = Math.max(newlyHit.vy, 4.8);
      ctx.combo += 1;
      const dmg = Math.round(85 * getComboMultiplier(ctx.combo));
      this.applyDamage(newlyHit, dmg, events, ctx, {
        kind: 'unit_chain',
        label: 'CHAIN HIT',
        color: '#e879f9',
        shakeIntensity: 0.26,
        hitStopSec: 0.04,
      });
    }
  }

  private checkFollowUpZones(
    units: UnitState[],
    events: PhysicsEvent[],
    ctx: TurnPhysicsContext
  ): void {
    for (const ally of units) {
      if (!ally.alive || ally.owner !== ctx.activePlayer || ally.followUpUsed) {
        continue;
      }

      for (const enemy of units) {
        if (!enemy.alive || enemy.owner === ctx.activePlayer || !enemy.knocked) {
          continue;
        }

        // Prevent striker from instantly double-hitting at frame 0 of direct smash
        if (
          ally.id === ctx.strikerId &&
          ctx.turnElapsed - enemy.lastHitByStrikerTime < 0.45
        ) {
          continue;
        }

        const relY = enemy.y - ally.y;

        if (ally.type === 'power') {
          const dist = Math.hypot(enemy.x - ally.x, enemy.z - ally.z);
          if (
            dist <= FOLLOW_ZONES.power.radius + enemy.radius * 0.45 &&
            relY >= -enemy.height &&
            relY <= FOLLOW_ZONES.power.maxHeight
          ) {
            ally.followUpUsed = true;
            ctx.followUpsThisTurn += 1;
            ctx.combo += 1;

            const dx = enemy.x - ally.x;
            const dz = enemy.z - ally.z;
            const d = Math.hypot(dx, dz);
            const nx = d > 0.05 ? dx / d : Math.sin(ally.yaw);
            const nz = d > 0.05 ? dz / d : Math.cos(ally.yaw);
            const launchSpd = 21.5 / Math.sqrt(enemy.mass);
            enemy.vx = nx * launchSpd;
            enemy.vz = nz * launchSpd;
            enemy.vy = Math.max(enemy.vy, 7.8);

            const dmg = Math.round(
              UNIT_SPECS.power.followDamage * getComboMultiplier(ctx.combo)
            );
            this.applyDamage(enemy, dmg, events, ctx, {
              kind: 'follow_power',
              sourcePos: { x: ally.x, y: ally.y + 0.8, z: ally.z },
              label: 'HEAVY FOLLOW',
              color: '#ef4444',
              shakeIntensity: 0.42,
              hitStopSec: 0.055,
            });
            break;
          }
        } else if (ally.type === 'sniper') {
          if (relY >= -enemy.height && relY <= FOLLOW_ZONES.sniper.maxY) {
            const { lx, lz } = worldToLocalXZ(
              enemy.x - ally.x,
              enemy.z - ally.z,
              ally.yaw
            );
            if (
              lz >= ally.radius * 0.5 &&
              lz <= FOLLOW_ZONES.sniper.length &&
              Math.abs(lx) <= FOLLOW_ZONES.sniper.halfWidth + enemy.radius * 0.65
            ) {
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
                sourcePos: { x: ally.x, y: ally.y + 0.9, z: ally.z },
                label: 'SNIPE',
                color: '#34d399',
                shakeIntensity: 0.34,
                hitStopSec: 0.055,
              });
              break;
            }
          }
        } else if (ally.type === 'tricker') {
          // Strict aerial ring follow-up!
          const dist = Math.hypot(enemy.x - ally.x, enemy.z - ally.z);
          if (
            dist <= FOLLOW_ZONES.tricker.radius + enemy.radius * 0.4 &&
            enemy.y >= 0.85 &&
            relY >= FOLLOW_ZONES.tricker.minEnemyBottomY &&
            relY <= FOLLOW_ZONES.tricker.maxEnemyBottomY
          ) {
            ally.followUpUsed = true;
            ctx.followUpsThisTurn += 1;
            ctx.combo += 1;

            // Slam airborne enemy violently into ground + boost rebound!
            const hs = Math.hypot(enemy.vx, enemy.vz);
            if (hs < 7.5) {
              const dx = enemy.x - ally.x;
              const dz = enemy.z - ally.z;
              const d = Math.hypot(dx, dz);
              const nx = d > 1e-4 ? dx / d : Math.sin(ally.yaw);
              const nz = d > 1e-4 ? dz / d : Math.cos(ally.yaw);
              enemy.vx = nx * 9.0;
              enemy.vz = nz * 9.0;
            } else {
              enemy.vx *= 1.18;
              enemy.vz *= 1.18;
            }
            enemy.vy = -23.5;
            enemy.slamBounceBoost = true;

            const dmg = Math.round(
              UNIT_SPECS.tricker.followDamage * getComboMultiplier(ctx.combo)
            );
            this.applyDamage(enemy, dmg, events, ctx, {
              kind: 'follow_tricker',
              sourcePos: {
                x: ally.x,
                y: ally.y + FOLLOW_ZONES.tricker.ringCenterY,
                z: ally.z,
              },
              label: 'AERIAL SLAM',
              color: '#60a5fa',
              shakeIntensity: 0.5,
              hitStopSec: 0.065,
              aerialKo: true,
            });
            break;
          }
        }
      }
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
      const isAerial = Boolean(meta.aerialKo || target.y >= 0.8);
      events.push({
        kind: 'ko',
        position: { x: target.x, y: target.y + 1.0, z: target.z },
        combo: ctx.combo,
        label: isAerial ? 'AERIAL KO' : 'BREAK',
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
   * Simulates the 3D trajectory preview up to the first reflection or airborne landing,
   * plus a short post-reflection guide and predicted enemy knockback arc if hitting an enemy.
   */
  public predictTrajectory(
    striker: UnitState,
    launchVx: number,
    launchVz: number,
    allUnits: UnitState[],
    facilities: FacilityState[]
  ): TrajectoryResult {
    const points: Vec3[] = [];
    const reflectPoints: Vec3[] = [];
    const enemyArcPoints: Vec3[] = [];
    let hitPoint: Vec3 | null = null;

    // Clone units & facilities for dry-run simulation
    const simUnits: UnitState[] = allUnits.map((u) => ({
      ...u,
      panelCooldowns: {},
    }));
    const simFacs: FacilityState[] = facilities.map((f) => ({ ...f }));
    const simStriker = simUnits.find((u) => u.id === striker.id);
    if (!simStriker) {
      return { points, hitPoint, reflectPoints, enemyArcPoints };
    }

    simStriker.vx = launchVx;
    simStriker.vz = launchVz;
    simStriker.vy = 0;
    simStriker.yaw = Math.atan2(launchVx, launchVz);

    const ctx: TurnPhysicsContext = {
      activePlayer: striker.owner,
      strikerId: striker.id,
      combo: 0,
      turnElapsed: 0,
      followUpsThisTurn: 0,
    };

    const yOffset = 0.25;
    points.push({
      x: simStriker.x,
      y: simStriker.y + yOffset,
      z: simStriker.z,
    });

    let wasLaunchedAirborne = false;
    let hitEnemyId: string | null = null;
    const dtStep = 0.016;
    const maxSteps = 140;

    for (let i = 0; i < maxSteps; i++) {
      const prevVx = simStriker.vx;
      const prevVz = simStriker.vz;
      const prevVy = simStriker.vy;
      const prevY = simStriker.y;

      const { events } = this.step(dtStep, simUnits, simFacs, ctx);

      points.push({
        x: simStriker.x,
        y: simStriker.y + yOffset,
        z: simStriker.z,
      });

      if (simStriker.y > 0.35) {
        wasLaunchedAirborne = true;
      }

      // Check if airborne parabola landed back on Y = 0 (including mid-substep bounce!)
      if (
        wasLaunchedAirborne &&
        ((prevY > 0.02 && simStriker.y <= 0.01) ||
          (prevVy < 0 && simStriker.vy >= 0 && simStriker.y < 0.42))
      ) {
        hitPoint = { x: simStriker.x, y: 0.15, z: simStriker.z };
        break;
      }

      // Check if striker hit a wall, bumper, spike, or unit!
      const smashEv = events.find((e) => e.kind === 'smash');
      if (smashEv && smashEv.targetUnitId) {
        hitPoint = {
          x: simStriker.x,
          y: simStriker.y + yOffset,
          z: simStriker.z,
        };
        hitEnemyId = smashEv.targetUnitId;
        break;
      }

      const dirDot =
        prevVx * simStriker.vx + prevVz * simStriker.vz;
      const prevSpd = Math.hypot(prevVx, prevVz);
      const curSpd = Math.hypot(simStriker.vx, simStriker.vz);

      if (curSpd < 0.25) {
        break;
      }

      // Detect reflection (wall / bumper / spike / ally collision changed velocity vector sharply)
      if (prevSpd > 0.5 && curSpd > 0.2) {
        const cosAngle = dirDot / (prevSpd * curSpd);
        if (cosAngle < 0.75) {
          hitPoint = {
            x: simStriker.x,
            y: simStriker.y + yOffset,
            z: simStriker.z,
          };
          // Trace a short post-reflection preview stub (14 frames)
          reflectPoints.push({ ...hitPoint });
          for (let r = 0; r < 14; r++) {
            this.step(dtStep, simUnits, simFacs, ctx);
            reflectPoints.push({
              x: simStriker.x,
              y: simStriker.y + yOffset,
              z: simStriker.z,
            });
            if (Math.hypot(simStriker.vx, simStriker.vz) < 0.3) break;
          }
          break;
        }
      }
    }

    // If first hit is an enemy, trace the enemy's initial 3D parabolic launch arc!
    if (hitEnemyId) {
      const simEnemy = simUnits.find((u) => u.id === hitEnemyId);
      if (simEnemy && simEnemy.alive) {
        enemyArcPoints.push({
          x: simEnemy.x,
          y: simEnemy.y + simEnemy.radius,
          z: simEnemy.z,
        });
        for (let k = 0; k < 42; k++) {
          this.step(dtStep, simUnits, simFacs, ctx);
          enemyArcPoints.push({
            x: simEnemy.x,
            y: simEnemy.y + simEnemy.radius,
            z: simEnemy.z,
          });
          if (!simEnemy.alive) break;
          if (k > 4 && simEnemy.y <= 0.02 && Math.hypot(simEnemy.vx, simEnemy.vz) < 1.0) {
            break;
          }
        }
      }
    }

    return { points, hitPoint, reflectPoints, enemyArcPoints };
  }
}
