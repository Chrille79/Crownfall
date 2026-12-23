import * as THREE from 'three';
import { AssetBank } from './assets';
import { CLEAR_RUIN_SECONDS, MAP_TOWER_LEVEL, TOWER_LEVELS } from './gameRules';
import { PLAYER_TEAM, type UnitTeam, teamAsset } from './teams';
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
  ruinMesh: THREE.Object3D | null; // Until somebody has cleared it away
  clearProgress: number; // 0..1
  shakeTimer: number;
  towerLevel: number; // From 1, see TOWER_LEVELS
  upgradeProgress: number | null; // 0..1 while the tower is being upgraded
  towerCooldown: number;
  bountyGold: number;
  foodBonus: number; // Food capacity the owner loses if it falls
  trains: UnitType[]; // Set once the building is finished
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
    trains?: UnitType[];
    hidden?: boolean;
    mesh: THREE.Object3D;
  }) => EnemyBuilding;
  findAtPoint: (x: number, z: number, extraPad?: number, accept?: (b: EnemyBuilding) => boolean) => EnemyBuilding | null;
  findNearestAlive: (x: number, z: number, maxDist?: number, accept?: (b: EnemyBuilding) => boolean) => EnemyBuilding | null;
  /** What the next level costs, or null if there is none or work on it has already begun. */
  nextTowerUpgrade: (b: EnemyBuilding) => { wood: number; stone: number; gold: number; seconds: number } | null;
  /** The tower keeps shooting as before until it is done. Paying is up to the caller. */
  startTowerUpgrade: (b: EnemyBuilding) => void;
  onTowerUpgraded: ((b: EnemyBuilding) => void) | null;
  /** Workers of `by` spend `workDt` seconds clearing a ruin away. */
  clearRuin: (b: EnemyBuilding, workDt: number, by: UnitTeam) => void;
  onRuinCleared: ((b: EnemyBuilding, by: UnitTeam) => void) | null;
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

  const nextTowerUpgrade: EnemyBuildingsManager['nextTowerUpgrade'] = (b) =>
    b.isTower && !b.destroyed && b.upgradeProgress === null ? (TOWER_LEVELS[b.towerLevel]?.upgrade ?? null) : null;

  const finishTowerUpgrade = (b: EnemyBuilding) => {
    const next = TOWER_LEVELS[b.towerLevel++];
    b.upgradeProgress = null;
    b.hp += next.maxHp - b.maxHp;
    b.maxHp = next.maxHp;
    // The tower stays the same object, since others hold on to it
    b.mesh.clear();
    b.mesh.add(...bank.clone(teamAsset(next.asset, b.team)).children);
    manager.onTowerUpgraded?.(b);
  };

  const manager: EnemyBuildingsManager = {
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
        clearProgress: 0,
        shakeTimer: 0,
        towerLevel: MAP_TOWER_LEVEL,
        upgradeProgress: null,
        towerCooldown: 0.4,
        bountyGold: params.bountyGold ?? (params.isKeep ? 150 : 40),
        foodBonus: params.foodBonus ?? 0,
        trains: params.trains ?? [],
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

    nextTowerUpgrade,
    startTowerUpgrade(b) {
      if (nextTowerUpgrade(b)) b.upgradeProgress = 0;
    },
    onTowerUpgraded: null,

    clearRuin(b, workDt, by) {
      if (!b.ruinMesh) return;
      b.clearProgress = Math.min(1, b.clearProgress + workDt / CLEAR_RUIN_SECONDS);
      b.ruinMesh.scale.y = b.ruinMesh.scale.x * (1 - 0.85 * b.clearProgress);
      if (b.clearProgress < 1) return;
      group.remove(b.ruinMesh);
      b.ruinMesh = null;
      manager.onRuinCleared?.(b, by);
    },
    onRuinCleared: null,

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
        if (b.upgradeProgress !== null && !b.destroyed) {
          b.upgradeProgress += dt / TOWER_LEVELS[b.towerLevel].upgrade.seconds;
          if (b.upgradeProgress >= 1) finishTowerUpgrade(b);
        }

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
  return manager;
}
