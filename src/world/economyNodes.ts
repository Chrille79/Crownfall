import * as THREE from 'three';
import { AssetBank } from './assets';

export interface StoneQuarryNode {
  id: number;
  x: number;
  y: number;
  z: number;
  mesh: THREE.Object3D;
  baseScale: number;
  remaining: number;
  maxAmount: number;
  shakeTimer: number;
}

export interface GoldMineNode {
  id: number;
  x: number;
  y: number;
  z: number;
  entranceX: number;
  entranceZ: number;
  remaining: number;
  maxAmount: number;
}

export interface EconomyNodesManager {
  group: THREE.Group;
  stoneNodes: StoneQuarryNode[];
  goldMines: GoldMineNode[];
  addStoneNode: (x: number, y: number, z: number, scale: number, rotY: number, amount?: number) => void;
  addGoldMine: (x: number, y: number, z: number, entranceX: number, entranceZ: number, amount?: number) => void;
  findNearestStone: (fromX: number, fromZ: number, maxDist?: number, accept?: (node: StoneQuarryNode) => boolean) => StoneQuarryNode | null;
  findNearestGoldMine: (fromX: number, fromZ: number, maxDist?: number, accept?: (mine: GoldMineNode) => boolean) => GoldMineNode | null;
  hitStone: (node: StoneQuarryNode, amount?: number) => { harvested: number; depleted: boolean };
  mineGold: (mine: GoldMineNode, amount?: number) => { harvested: number; depleted: boolean };
  update: (dt: number) => void;
}

const STONE_ROCK_ASSETS = [
  'decoration/nature/rock_single_A.gltf',
  'decoration/nature/rock_single_B.gltf',
  'decoration/nature/rock_single_C.gltf',
  'decoration/nature/rock_single_D.gltf',
];

export function createEconomyNodesManager(bank: AssetBank): EconomyNodesManager {
  const group = new THREE.Group();
  group.name = 'EconomyNodesGroup';

  const stoneNodes: StoneQuarryNode[] = [];
  const goldMines: GoldMineNode[] = [];
  let nextId = 1;

  return {
    group,
    stoneNodes,
    goldMines,

    addStoneNode(x, y, z, scale, rotY, amount = 120) {
      const asset = STONE_ROCK_ASSETS[stoneNodes.length % STONE_ROCK_ASSETS.length];
      const mesh = bank.clone(asset);
      mesh.position.set(x, y - 0.12, z);
      mesh.rotation.y = rotY;
      mesh.scale.setScalar(scale);
      group.add(mesh);

      stoneNodes.push({
        id: nextId++,
        x,
        y,
        z,
        mesh,
        baseScale: scale,
        remaining: amount,
        maxAmount: amount,
        shakeTimer: 0,
      });
    },

    addGoldMine(x, y, z, entranceX, entranceZ, amount = 1200) {
      goldMines.push({
        id: nextId++,
        x,
        y,
        z,
        entranceX,
        entranceZ,
        remaining: amount,
        maxAmount: amount,
      });
    },

    findNearestStone(fromX, fromZ, maxDist = Infinity, accept) {
      let best: StoneQuarryNode | null = null;
      let bestDistSq = maxDist * maxDist;
      for (const s of stoneNodes) {
        if (s.remaining <= 0) continue;
        const dx = s.x - fromX;
        const dz = s.z - fromZ;
        const dSq = dx * dx + dz * dz;
        if (dSq < bestDistSq && (!accept || accept(s))) {
          bestDistSq = dSq;
          best = s;
        }
      }
      return best;
    },

    findNearestGoldMine(fromX, fromZ, maxDist = Infinity, accept) {
      let best: GoldMineNode | null = null;
      let bestDistSq = maxDist * maxDist;
      for (const m of goldMines) {
        if (m.remaining <= 0) continue;
        const dx = m.x - fromX;
        const dz = m.z - fromZ;
        const dSq = dx * dx + dz * dz;
        if (dSq < bestDistSq && (!accept || accept(m))) {
          bestDistSq = dSq;
          best = m;
        }
      }
      return best;
    },

    hitStone(node, amount = 10) {
      if (node.remaining <= 0) return { harvested: 0, depleted: true };
      const harvested = Math.min(amount, node.remaining);
      node.remaining -= harvested;
      node.shakeTimer = 0.25;

      if (node.remaining <= 0) {
        node.mesh.visible = false;
        return { harvested, depleted: true };
      }

      // Gently shrink boulder as quarry stone is extracted
      const frac = 0.45 + 0.55 * (node.remaining / node.maxAmount);
      node.mesh.scale.setScalar(node.baseScale * frac);
      return { harvested, depleted: false };
    },

    mineGold(mine, amount = 10) {
      if (mine.remaining <= 0) return { harvested: 0, depleted: true };
      const harvested = Math.min(amount, mine.remaining);
      mine.remaining -= harvested;
      return { harvested, depleted: mine.remaining <= 0 };
    },

    update(dt) {
      for (const s of stoneNodes) {
        if (s.shakeTimer <= 0 || !s.mesh.visible) continue;
        s.shakeTimer = Math.max(0, s.shakeTimer - dt);
        if (s.shakeTimer <= 0) {
          s.mesh.position.x = s.x;
          s.mesh.position.z = s.z;
        } else {
          const amp = (s.shakeTimer / 0.25) * 0.14;
          s.mesh.position.x = s.x + Math.sin(s.shakeTimer * 65) * amp;
          s.mesh.position.z = s.z + Math.cos(s.shakeTimer * 55) * amp;
        }
      }
    },
  };
}
