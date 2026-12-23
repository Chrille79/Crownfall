import type { GameUnit } from './types';
import type { UnitFactory } from './unitFactory';
import type { UnitMovement } from './movement';
import type { UnitWorld } from './world';

/** Keeps units from overlapping each other, buildings, rocks and trees. Returns the per-frame solver. */
export function createCollisionSolver(
  world: UnitWorld,
  { switchUnitAnim }: UnitFactory,
  { stopMoving }: UnitMovement
) {
  const { allSites, economyNodes, getUnitRadius, map, nav, staticColliders, treeManager, units } = world;

  return () => {
    const unitR = getUnitRadius();
    const bulk = (u: GameUnit) => (u.unitType === 'catapult' ? 1.9 : 1);
    const isAnchored = (u: GameUnit) =>
      u.task === 'chopping' ||
      u.task === 'mining_stone' ||
      u.task === 'mining_gold' ||
      u.task === 'building' ||
      u.task === 'picking_up';
    const isMoving = (u: GameUnit) =>
      u.pathQueue.length > 0 || Math.hypot(u.moveTarget.x - u.pos.x, u.moveTarget.z - u.pos.z) > 0.32;

    const tryApplyPush = (u: GameUnit, dx: number, dz: number, forceOut = false) => {
      const nx = Math.max(-map.halfMap + 3.5, Math.min(map.halfMap - 3.5, u.pos.x + dx));
      const nz = Math.max(-map.halfMap + 3.5, Math.min(map.halfMap - 3.5, u.pos.z + dz));
      if (!nav.isDryGround(nx, nz)) return;
      if (forceOut || nav.isWalkablePoint(nx, nz, u.pos.y)) {
        u.pos.x = nx;
        u.pos.z = nz;
      }
    };

    // Pass A: Unit-vs-Unit circle hitbox separation (3 iterations, zero whirlpool spin!)
    for (let iter = 0; iter < 3; iter++) {
      for (let i = 0; i < units.length; i++) {
        const u = units[i];
        if (!u.alive) continue;
        for (let j = i + 1; j < units.length; j++) {
          const v = units[j];
          if (!v.alive) continue;
          let dx = v.pos.x - u.pos.x;
          let dz = v.pos.z - u.pos.z;
          const minUnitDist = unitR * 1.01 * (bulk(u) + bulk(v));
          const dSq = dx * dx + dz * dz;
          if (dSq >= minUnitDist * minUnitDist) continue;

          let dist = Math.sqrt(dSq);
          if (dist < 0.001) {
            const ang = ((u.id * 7 + v.id * 13) % 12) * (Math.PI / 6);
            dx = Math.cos(ang);
            dz = Math.sin(ang);
            dist = 1.0;
          }
          const nx = dx / dist;
          const nz = dz / dist;
          const overlap = (minUnitDist - dist) * 0.85;

          const aU = isAnchored(u);
          const aV = isAnchored(v);
          const mU = isMoving(u);
          const mV = isMoving(v);

          let wU = 0.5;
          let wV = 0.5;
          if (aU && !aV) {
            wU = 0.12;
            wV = 0.88;
          } else if (!aU && aV) {
            wU = 0.88;
            wV = 0.12;
          } else if (!mU && mV) {
            wU = 0.22;
            wV = 0.78;
          } else if (mU && !mV) {
            wU = 0.78;
            wV = 0.22;
          }

          tryApplyPush(u, -nx * overlap * wU, -nz * overlap * wU);
          tryApplyPush(v, nx * overlap * wV, nz * overlap * wV);

          // Only sidestep if units are walking in genuinely OPPOSITE directions (never spin same-goal clusters!)
          if (iter === 0 && mU && mV) {
            const ux = u.moveTarget.x - u.pos.x;
            const uz = u.moveTarget.z - u.pos.z;
            const vx = v.moveTarget.x - v.pos.x;
            const vz = v.moveTarget.z - v.pos.z;
            const uLen = Math.hypot(ux, uz) || 1;
            const vLen = Math.hypot(vx, vz) || 1;
            const headOnDot = (ux * vx + uz * vz) / (uLen * vLen);
            if (headOnDot < -0.35) {
              const side = overlap * 0.18;
              // Deterministic right-hand passing relative to each unit's own forward direction
              tryApplyPush(u, (-uz / uLen) * side, (ux / uLen) * side);
              tryApplyPush(v, (-vz / vLen) * side, (vx / vLen) * side);
            }
          }

          // Classic Warcraft III group arrival: settle cleanly next to an idle buddy at destination
          if (iter === 0) {
            if (
              u.task === 'walk' &&
              u.pathQueue.length === 0 &&
              !mV &&
              Math.hypot(u.moveTarget.x - u.pos.x, u.moveTarget.z - u.pos.z) < minUnitDist * 1.8
            ) {
              stopMoving(u);
              u.task = 'idle';
              switchUnitAnim(u, 'idle');
            }
            if (
              v.task === 'walk' &&
              v.pathQueue.length === 0 &&
              !mU &&
              Math.hypot(v.moveTarget.x - v.pos.x, v.moveTarget.z - v.pos.z) < minUnitDist * 1.8
            ) {
              stopMoving(v);
              v.task = 'idle';
              switchUnitAnim(v, 'idle');
            }
          }
        }
      }
    }

    // Pass B: Solid Obstacle Hitboxes (Buildings, Construction Sites, Stone Quarries, Standing Trees)
    const sites = allSites();
    const pushOutFromCircle = (u: GameUnit, ox: number, oz: number, obsR: number) => {
      const minD = obsR + unitR;
      const dx = u.pos.x - ox;
      const dz = u.pos.z - oz;
      if (Math.abs(dx) >= minD || Math.abs(dz) >= minD) return;
      const dSq = dx * dx + dz * dz;
      if (dSq >= minD * minD) return;

      let dist = Math.sqrt(dSq);
      let nx = 1;
      let nz = 0;
      if (dist > 0.001) {
        nx = dx / dist;
        nz = dz / dist;
      } else {
        const ang = (u.id % 8) * (Math.PI / 4);
        nx = Math.cos(ang);
        nz = Math.sin(ang);
      }
      const push = minD - dist + 0.01;
      // Always push out of a solid building even if current spot was slightly inside blocked hex
      tryApplyPush(u, nx * push, nz * push, true);

      // Smooth corner slide toward moveTarget so units glide cleanly around houses!
      if (isMoving(u)) {
        const gx = u.moveTarget.x - u.pos.x;
        const gz = u.moveTarget.z - u.pos.z;
        const tx = -nz;
        const tz = nx;
        const dir = gx * tx + gz * tz >= 0 ? 1 : -1;
        const slide = Math.min(0.18, push * 0.55);
        tryApplyPush(u, tx * dir * slide, tz * dir * slide);
      }
    };

    for (let iter = 0; iter < 2; iter++) {
      for (let i = 0; i < units.length; i++) {
        const u = units[i];
        if (!u.alive) continue;

        // 1. Map buildings (Keeps, Towers, Mills, Barracks, Houses, Gold Mines, Ruins)
        for (let c = 0; c < staticColliders.length; c++) {
          const col = staticColliders[c];
          pushOutFromCircle(u, col.x, col.z, col.radius);
        }

        // 2. Player-constructed buildings & scaffolding
        for (let s = 0; s < sites.length; s++) {
          const site = sites[s];
          pushOutFromCircle(u, site.x, site.z, 1.85);
        }

        // 3. Stone quarry boulders
        for (let s = 0; s < economyNodes.stoneNodes.length; s++) {
          const st = economyNodes.stoneNodes[s];
          if (st.remaining > 0) pushOutFromCircle(u, st.x, st.z, 1.35);
        }

        // 4. Standing trees (spatial hex lookup: checks only own hex + 6 neighbors!)
        treeManager.forEachNearbyStandingTree(u.pos.x, u.pos.z, (tr) => {
          pushOutFromCircle(u, tr.x, tr.z, 0.72);
        });
      }
    }
  };
}
