import * as THREE from 'three';
import { AssetBank } from './assets';
import { PLAYER_TEAM, type UnitTeam } from './teams';
import type { UnitType } from './units/types';

/** Any destructible building. Both teams' buildings live in the same manager; check `team`. */
export interface EnemyBuilding {
  id: number;
  team: UnitTeam;
  name: string;
  x: number;
  y: number;
  z: number;
  radius: number;
  scale: number;
  hp: number;
  maxHp: number;
  isKeep: boolean;
  isTower: boolean;
  destroyed: boolean;
  mesh: THREE.Object3D;
  ruinMesh: THREE.Object3D | null;
  shakeTimer: number;
  towerCooldown: number;
  bountyGold: number;
  foodBonus: number; // Food capacity the owner loses if it falls
  trains: UnitType | null; // Set once the building is finished
  rallyPoint: { x: number; z: number } | null; // Where newly trained units march / gather
  hidden: boolean; // Built out of the player's sight and not discovered yet
}

export interface EnemyBuildingsManager {
  group: THREE.Group;
  buildings: EnemyBuilding[];
  registerBuilding: (params: {
    team: UnitTeam;
    name: string;
    x: number;
    y: number;
    z: number;
    radius: number;
    scale: number;
    maxHp: number;
    isKeep?: boolean;
    isTower?: boolean;
    bountyGold?: number;
    foodBonus?: number;
    trains?: UnitType;
    hidden?: boolean;
    mesh: THREE.Object3D;
  }) => EnemyBuilding;
  findAtPoint: (x: number, z: number, extraPad?: number, accept?: (b: EnemyBuilding) => boolean) => EnemyBuilding | null;
  findNearestAlive: (x: number, z: number, maxDist?: number, accept?: (b: EnemyBuilding) => boolean) => EnemyBuilding | null;
  damageBuilding: (b: EnemyBuilding, damage: number) => { destroyedNow: boolean };
  update: (
    dt: number,
    fowQuery?: (x: number, z: number) => { explored: number; visible: number }
  ) => void;
}

export function createEnemyBuildingsManager(bank: AssetBank): EnemyBuildingsManager {
  const group = new THREE.Group();
  group.name = 'EnemyBuildingRuinsGroup';

  const buildings: EnemyBuilding[] = [];
  let nextId = 1;

  return {
    group,
    buildings,

    registerBuilding(params) {
      const b: EnemyBuilding = {
        id: nextId++,
        team: params.team,
        name: params.name,
        x: params.x,
        y: params.y,
        z: params.z,
        radius: params.radius,
        scale: params.scale,
        hp: params.maxHp,
        maxHp: params.maxHp,
        isKeep: Boolean(params.isKeep),
        isTower: Boolean(params.isTower),
        destroyed: false,
        mesh: params.mesh,
        ruinMesh: null,
        shakeTimer: 0,
        towerCooldown: 0.4,
        bountyGold: params.bountyGold ?? (params.isKeep ? 150 : 40),
        foodBonus: params.foodBonus ?? 0,
        trains: params.trains ?? null,
        rallyPoint: null,
        hidden: params.hidden ?? false,
      };
      buildings.push(b);
      return b;
    },

    findAtPoint(x, z, extraPad = 1.4, accept) {
      let best: EnemyBuilding | null = null;
      let bestDist = Infinity;
      for (const b of buildings) {
        if (b.destroyed) continue;
        const d = Math.hypot(b.x - x, b.z - z);
        if (d <= b.radius + extraPad && d < bestDist && (!accept || accept(b))) {
          bestDist = d;
          best = b;
        }
      }
      return best;
    },

    findNearestAlive(x, z, maxDist = Infinity, accept) {
      let best: EnemyBuilding | null = null;
      let bestDistSq = maxDist * maxDist;
      for (const b of buildings) {
        if (b.destroyed) continue;
        const dx = b.x - x;
        const dz = b.z - z;
        const dSq = dx * dx + dz * dz;
        if (dSq < bestDistSq && (!accept || accept(b))) {
          bestDistSq = dSq;
          best = b;
        }
      }
      return best;
    },

    damageBuilding(b, damage) {
      if (b.destroyed) return { destroyedNow: false };
      b.hp = Math.max(0, b.hp - damage);
      b.shakeTimer = 0.22;

      if (b.hp <= 0) {
        b.destroyed = true;
        b.mesh.visible = false;

        // Replace destroyed enemy building cleanly with official KayKit smoking ruin!
        const ruin = bank.clone('buildings/neutral/building_destroyed.gltf');
        ruin.position.set(b.x, b.y - 0.12, b.z);
        ruin.rotation.y = b.mesh.rotation.y;
        ruin.scale.setScalar(Math.max(3.2, b.scale * 0.92));
        group.add(ruin);
        b.ruinMesh = ruin;
        return { destroyedNow: true };
      }

      return { destroyedNow: false };
    },

    update(dt, fowQuery) {
      for (const b of buildings) {
        if (b.towerCooldown > 0) b.towerCooldown = Math.max(0, b.towerCooldown - dt);

        // Keep unexplored enemy buildings hidden so their silhouette never spoils the enemy base in Fog of War!
        if (!b.destroyed && b.team !== PLAYER_TEAM) {
          if (fowQuery) {
            const exp = fowQuery(b.x, b.z).explored;
            if (exp >= 0.25) {
              b.hidden = false;
              b.mesh.visible = true;
            } else {
              b.mesh.visible = false;
            }
          } else {
            b.mesh.visible = true;
          }
        }

        if (b.destroyed || b.shakeTimer <= 0) continue;
        b.shakeTimer = Math.max(0, b.shakeTimer - dt);
        if (b.shakeTimer <= 0) {
          b.mesh.position.x = b.x;
          b.mesh.position.z = b.z;
        } else {
          const amp = (b.shakeTimer / 0.22) * 0.16;
          b.mesh.position.x = b.x + Math.sin(b.shakeTimer * 72) * amp;
          b.mesh.position.z = b.z + Math.cos(b.shakeTimer * 60) * amp;
        }
      }
    },
  };
}
