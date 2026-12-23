import { soundManager } from '../../audio/soundManager';
import type { UnitEffects } from './effects';
import type { UnitMovement } from './movement';
import type { GameUnit } from './types';
import type { UnitFactory } from './unitFactory';
import { SOLDIER_SPEED, type UnitWorld } from './world';

const HEAL_AMOUNT = 8; // Per cast. Less than a knight deals, so that a priest never decides a duel
const LOOK_RANGE = 15; // How far an idle priest looks for wounded
const LEASH = 22; // How far from its post it follows one that it picked itself
const FIGHT_RANGE = 14; // A priest on the move stays behind a fight this close

export type UnitHealing = ReturnType<typeof createUnitHealing>;

/** Priests: they never fight, but heal wounded friends one at a time. */
export function createUnitHealing(
  world: UnitWorld,
  { switchUnitAnim }: UnitFactory,
  { spawnHealGlow }: UnitEffects,
  { assignUnitPath, clearUnitTargets, faceToward, followPath, stopMoving }: UnitMovement
) {
  const { nav, units } = world;

  const distance = (a: GameUnit, b: GameUnit) => Math.hypot(a.pos.x - b.pos.x, a.pos.z - b.pos.z);
  // Catapults are repaired by workers
  const isWounded = (u: GameUnit) => u.alive && u.hp < u.maxHp && u.unitType !== 'catapult';
  const healerOf = (patient: GameUnit) => units.find((o) => o.alive && o.targetPatient === patient);
  const canTreat = (u: GameUnit, patient: GameUnit) =>
    distance(u, patient) <= u.attackRange || nav.isReachable(u.pos.x, u.pos.z, patient.pos.x, patient.pos.z);

  const findPatient = (u: GameUnit): GameUnit | null => {
    const post = u.guardPos ?? u.pos;
    let best: GameUnit | null = null;
    let bestDist = LOOK_RANGE;
    for (const o of units) {
      if (o === u || o.team !== u.team || !isWounded(o)) continue;
      const d = distance(u, o);
      if (d >= bestDist || Math.hypot(o.pos.x - post.x, o.pos.z - post.z) > LEASH) continue;
      // Two priests on the same patient would make it all but immortal
      if (healerOf(o) || !canTreat(u, o)) continue;
      bestDist = d;
      best = o;
    }
    return best;
  };

  const startHealing = (u: GameUnit, patient: GameUnit, ordered: boolean) => {
    const post = u.guardPos ?? { x: u.pos.x, z: u.pos.z };
    clearUnitTargets(u);
    u.targetPatient = patient;
    u.healOrdered = ordered;
    u.guardPos = ordered ? null : post;
    u.task = 'heal';
    stopMoving(u);
  };

  /** The player's order. Takes over from a priest that already treats the same patient. */
  const orderHeal = (u: GameUnit, patient: GameUnit): boolean => {
    if (u === patient || !isWounded(patient) || !canTreat(u, patient)) return false;
    const other = healerOf(patient);
    if (other && other !== u) endHealing(other);
    startHealing(u, patient, true);
    return true;
  };

  const lookForPatient = (u: GameUnit): boolean => {
    const patient = findPatient(u);
    if (patient) startHealing(u, patient, false);
    return patient !== null;
  };

  /** Back to the post, or on along the way that was interrupted. */
  const endHealing = (u: GameUnit) => {
    clearUnitTargets(u);
    const post = u.guardPos;
    if (post && Math.hypot(post.x - u.pos.x, post.z - u.pos.z) > 1.5) {
      u.task = 'walk';
      assignUnitPath(u, post.x, post.z);
    } else {
      u.task = 'idle';
      stopMoving(u);
      switchUnitAnim(u, 'idle');
    }
  };

  const heal = (u: GameUnit, dt: number) => {
    const patient = u.targetPatient;
    const post = u.guardPos;
    const strayed =
      !u.healOrdered && patient && post && Math.hypot(patient.pos.x - post.x, patient.pos.z - post.z) > LEASH;
    if (!patient || !isWounded(patient) || strayed) {
      u.targetPatient = null;
      if (!lookForPatient(u)) endHealing(u);
      return;
    }

    if (distance(u, patient) > u.attackRange) {
      u.repathTimer -= dt;
      const moved = Math.hypot(patient.pos.x - u.chaseGoal.x, patient.pos.z - u.chaseGoal.z) > 1.5;
      if (u.chasedUnit !== patient || (moved && u.repathTimer <= 0)) {
        assignUnitPath(u, patient.pos.x, patient.pos.z);
        u.chasedUnit = patient;
        u.chaseGoal = { x: patient.pos.x, z: patient.pos.z };
        u.repathTimer = 0.4;
      }
      switchUnitAnim(u, 'run');
      if (followPath(u, SOLDIER_SPEED, dt)) return;
      if (canTreat(u, patient)) u.chasedUnit = null;
      else endHealing(u);
      return;
    }

    if (u.chasedUnit) {
      u.chasedUnit = null;
      stopMoving(u);
    }
    faceToward(u, patient.pos.x, patient.pos.z, dt);
    switchUnitAnim(u, 'heal');
    if (u.attackCooldown > 0) return;
    u.attackCooldown = u.attackInterval;
    patient.hp = Math.min(patient.maxHp, patient.hp + HEAL_AMOUNT);
    if (patient.root.visible) {
      spawnHealGlow(patient.pos.x, patient.pos.y, patient.pos.z);
      soundManager.playAt('heal', patient.pos.x, patient.pos.z);
    }
  };

  /** Stops a priest from walking past its own soldiers into a fight. True while it holds back. */
  const holdBehindFight = (u: GameUnit): boolean => {
    const goal = u.guardPos ?? u.moveTarget;
    const fightAhead = units.some((o) => {
      if (!o.alive || o.team !== u.team || distance(u, o) > FIGHT_RANGE) return false;
      const foe = o.targetEnemyUnit?.pos ?? o.targetEnemyBuilding;
      if (!foe) return false;
      const dx = foe.x - u.pos.x;
      const dz = foe.z - u.pos.z;
      // Walking away from it is a retreat, and must not be interrupted
      return Math.hypot(dx, dz) < FIGHT_RANGE && dx * (goal.x - u.pos.x) + dz * (goal.z - u.pos.z) > 0;
    });
    if (!fightAhead) return false;
    if (!lookForPatient(u)) switchUnitAnim(u, 'idle');
    return true;
  };

  return { orderHeal, lookForPatient, heal, holdBehindFight };
}
