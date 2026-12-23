import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { AssetBank } from '../assets';
import { type UnitTeam, teamAsset } from '../teams';
import type { AnimKey } from './types';

// KayKit's catapult stands on a turntable on top of a tower. Here it gets wheels instead.

export const CATAPULT_MODEL = 'buildings/{team}/building_tower_catapult_{team}.gltf'; // See teamAsset
export const CATAPULT_STONE = 'buildings/neutral/projectile_catapult.gltf';
export const CATAPULT_SPEED = 4.4;
/** Foes closer than this are safe from it. */
export const CATAPULT_MIN_RANGE = 8;
export const CATAPULT_BUILDING_DAMAGE = 160;
export const CATAPULT_SPLASH_RADIUS = 3.2;

/** Compared to a soldier's model. */
export const CATAPULT_SCALE = 3.9;
/** From the start of the throw until the stone leaves the cup. */
export const CATAPULT_RELEASE_TIME = 0.13;

const AXLE_Y = 0.113; // The model already has two axles
const AXLE_Z = 0.213;
const WHEEL_X = 0.262;
const WHEEL_RADIUS = 0.15;
const ARM_PIVOT = new THREE.Vector3(0, 0.4, -0.07);
const CUP = new THREE.Vector3(0, 0.03, -0.53);

// Where the colours are in KayKit's texture
const WOOD: [number, number] = [0.808, 0.09];
const LIGHT_WOOD: [number, number] = [0.69, 0.05];
const IRON: [number, number] = [0.306, 0.065];
const DARK_IRON: [number, number] = [0.306, 0.18];

const painted = (geometry: THREE.BufferGeometry, [u, v]: [number, number]) => {
  const flat = geometry.index ? geometry.toNonIndexed() : geometry;
  const uv = flat.attributes.uv;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, u, v);
  return flat;
};

/** A pair of wheels, around the origin with the axle along x. */
function createWheels(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const disc = (radius: number, width: number) => new THREE.CylinderGeometry(radius, radius, width, 14).rotateZ(Math.PI / 2);
  for (const side of [-1, 1]) {
    const rimProfile = [
      [0.116, -0.034],
      [WHEEL_RADIUS, -0.034],
      [WHEEL_RADIUS, 0.034],
      [0.116, 0.034],
      [0.116, -0.034],
    ].map(([r, y]) => new THREE.Vector2(r, y));
    const wheel = [
      painted(disc(0.12, 0.044), WOOD),
      painted(new THREE.LatheGeometry(rimProfile, 14).rotateZ(Math.PI / 2), IRON),
      painted(new THREE.BoxGeometry(0.056, 0.225, 0.05), LIGHT_WOOD),
      painted(disc(0.042, 0.092), DARK_IRON),
    ];
    parts.push(...wheel.map((part) => part.translate(side * WHEEL_X, 0, 0)));
  }
  const wheels = mergeGeometries(parts)!;
  wheels.computeVertexNormals(); // Not indexed, so every face gets its own: the same flat look as the rest
  return wheels;
}

/** The frame without turntable, cogwheels and crank. */
function withoutTurret(source: THREE.BufferGeometry): THREE.BufferGeometry {
  const geometry = source.toNonIndexed();
  const pos = geometry.attributes.position;
  const kept: number[] = [];
  for (let i = 0; i < pos.count; i += 3) {
    const corners = [i, i + 1, i + 2];
    const isTurntable = corners.every((k) => pos.getY(k) < 0.0701);
    const isMachinery = corners.every((k) => pos.getX(k) < -0.2065) || corners.every((k) => pos.getX(k) > 0.2095);
    if (!isTurntable && !isMachinery) kept.push(...corners);
  }
  geometry.setIndex(kept);
  return geometry.toNonIndexed();
}

const templates = new WeakMap<AssetBank, Map<UnitTeam, THREE.Group>>();

/** Faces +z like the soldiers. The parts that move are called Chassis, Arm, Stone, FrontAxle and RearAxle. */
export function createCatapult(bank: AssetBank, team: UnitTeam): THREE.Group {
  let perTeam = templates.get(bank);
  if (!perTeam) templates.set(bank, (perTeam = new Map()));
  let template = perTeam.get(team);
  if (!template) {
    const source = bank.clone(teamAsset(CATAPULT_MODEL, team));
    const turret = source.getObjectByName(`catapult_turret_${team}`) as THREE.Mesh;
    const arm = source.getObjectByName(`catapult_arm_${team}`) as THREE.Mesh;
    const part = (name: string, geometry: THREE.BufferGeometry, position: THREE.Vector3) => {
      const mesh = new THREE.Mesh(geometry, turret.material);
      mesh.name = name;
      mesh.position.copy(position);
      mesh.castShadow = mesh.receiveShadow = true;
      return mesh;
    };
    const chassis = part('Chassis', withoutTurret(turret.geometry), new THREE.Vector3(0, WHEEL_RADIUS - AXLE_Y, 0));
    const armPart = part('Arm', arm.geometry, ARM_PIVOT);
    const stone = bank.clone(CATAPULT_STONE);
    stone.name = 'Stone';
    stone.position.copy(CUP);
    armPart.add(stone);
    const wheels = createWheels();
    chassis.add(
      armPart,
      part('FrontAxle', wheels, new THREE.Vector3(0, AXLE_Y, AXLE_Z)),
      part('RearAxle', wheels, new THREE.Vector3(0, AXLE_Y, -AXLE_Z))
    );
    const inner = new THREE.Group();
    inner.scale.setScalar(CATAPULT_SCALE);
    inner.add(chassis);
    template = new THREE.Group();
    template.add(inner);
    perTeam.set(team, template);
  }
  return template.clone(true);
}

const turn = (angle: number) => new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), angle).toArray();
const FIRE_TIMES = [0, 0.16, 0.24, 0.7, 3.3];
const FIRE_ANGLES = [0, 1.75, 1.6, 1.62, 0];

export const CATAPULT_CLIPS: Partial<Record<AnimKey, THREE.AnimationClip>> & { idle: THREE.AnimationClip } = (() => {
  const quarters = [0, 1, 2, 3, 4];
  const lap = (2 * Math.PI * WHEEL_RADIUS * CATAPULT_SCALE * 1.32) / CATAPULT_SPEED;
  const rolling = ['FrontAxle', 'RearAxle'].map(
    (axle) =>
      new THREE.QuaternionKeyframeTrack(
        `${axle}.quaternion`,
        quarters.map((q) => (q / 4) * lap),
        quarters.flatMap((q) => turn((q * Math.PI) / 2))
      )
  );
  const tilt = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.12, 0, 0.42)).toArray();
  return {
    idle: new THREE.AnimationClip('CatapultIdle', 1, []),
    run: new THREE.AnimationClip('CatapultRoll', lap, rolling),
    // Up in a flash, then slowly wound back with a new stone in the cup
    bow: new THREE.AnimationClip('CatapultFire', 3.6, [
      new THREE.QuaternionKeyframeTrack('Arm.quaternion', FIRE_TIMES, FIRE_ANGLES.flatMap(turn)),
      new THREE.VectorKeyframeTrack('Stone.scale', [0, CATAPULT_RELEASE_TIME - 0.01, CATAPULT_RELEASE_TIME, 3.3, 3.5], [1, 0.001, 0.001, 0.001, 1].flatMap((s) => [s, s, s])),
    ]),
    death: new THREE.AnimationClip('CatapultBreak', 0.5, [
      new THREE.QuaternionKeyframeTrack('Chassis.quaternion', [0, 0.45], [0, 0, 0, 1, ...tilt]),
    ]),
  };
})();
