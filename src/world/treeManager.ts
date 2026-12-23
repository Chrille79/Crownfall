import * as THREE from 'three';
import { AssetBank } from './assets';
import { HEX_NEIGHBOR_DIRS, HEX_R } from './mapData';

export interface HarvestableTree {
  id: number;
  kind: 'oak' | 'pine';
  mesh: THREE.InstancedMesh;
  instanceIdx: number;
  x: number;
  y: number;
  z: number;
  sx: number;
  sy: number;
  sz: number;
  rotY: number;
  leanX: number;
  leanZ: number;
  state: 'standing' | 'falling' | 'felled';
  hits: number;
  maxHits: number;
  shakeTimer: number;
  fallTimer: number;
  fallDirX: number;
  fallDirZ: number;
  claimedBy: number | null;
}

export interface GroundLog {
  id: number;
  x: number;
  y: number;
  z: number;
  mesh: THREE.Object3D;
  pickedUp: boolean;
}

interface ActiveStump {
  mesh: THREE.Object3D;
  age: number;
  maxAge: number;
  baseScale: THREE.Vector3;
  baseY: number;
}

export interface InteractiveTreeManager {
  group: THREE.Group;
  trees: HarvestableTree[];
  registerInstancedTrees: (
    kind: 'oak' | 'pine',
    mesh: THREE.InstancedMesh,
    entries: {
      x: number;
      y: number;
      z: number;
      sx: number;
      sy: number;
      sz: number;
      rotY: number;
      leanX: number;
      leanZ: number;
    }[]
  ) => void;
  findNearestStandingTree: (
    fromX: number,
    fromZ: number,
    workerId: number,
    maxHeightDiff: number,
    unitY: number,
    allowClaimed?: boolean,
    accept?: (tree: HarvestableTree) => boolean
  ) => HarvestableTree | null;
  claimTree: (tree: HarvestableTree, workerId: number) => void;
  releaseClaim: (workerId: number) => void;
  hitTree: (
    tree: HarvestableTree,
    swingDirX: number,
    swingDirZ: number
  ) => { felled: boolean; log: GroundLog | null };
  setOnTreeFelled: (cb: ((tree: HarvestableTree) => void) | null) => void;
  forEachNearbyStandingTree: (x: number, z: number, visitor: (tree: HarvestableTree) => void) => void;
  pickupLog: (log: GroundLog) => void;
  update: (dt: number) => void;
}

const STUMP_LIFETIME_SEC = 60.0; // Stumps remain ~1 minute then gently sink away!
const STUMP_FADE_SEC = 2.6;
const HITS_TO_FELL = 4; // Crisp 4-swing chop cycle (~4.5s) so harvesting feels snappy and rewarding!

export function createInteractiveTreeManager(bank: AssetBank): InteractiveTreeManager {
  const group = new THREE.Group();
  group.name = 'InteractiveStumpsAndLogsGroup';

  const trees: HarvestableTree[] = [];
  const hexBuckets = new Map<string, HarvestableTree[]>();
  const fallingTrees: HarvestableTree[] = [];
  const shakingTrees: HarvestableTree[] = [];
  const stumps: ActiveStump[] = [];
  const groundLogs: GroundLog[] = [];
  let onTreeFelledCb: ((tree: HarvestableTree) => void) | null = null;

  const worldToHexCoords = (wx: number, wz: number): [number, number] => {
    const qf = ((Math.sqrt(3) / 3) * wx - (1 / 3) * wz) / HEX_R;
    const rf = ((2 / 3) * wz) / HEX_R;
    const sf = -qf - rf;
    let q = Math.round(qf);
    let r = Math.round(rf);
    const s = Math.round(sf);
    const dq = Math.abs(q - qf);
    const dr = Math.abs(r - rf);
    const ds = Math.abs(s - sf);
    if (dq > dr && dq > ds) q = -r - s;
    else if (dr > ds) r = -q - s;
    return [q, r];
  };

  let nextTreeId = 1;
  let nextLogId = 1;

  const dummy = new THREE.Object3D();
  const upVec = new THREE.Vector3(0, 1, 0);
  const fallAxis = new THREE.Vector3();
  const baseQuat = new THREE.Quaternion();
  const tiltQuat = new THREE.Quaternion();
  const euler = new THREE.Euler();

  const applyTreeMatrix = (t: HarvestableTree, extraTiltAxis?: THREE.Vector3, extraTiltAngle = 0, hidden = false) => {
    if (hidden) {
      dummy.position.set(t.x, -999, t.z);
      dummy.scale.set(0.0001, 0.0001, 0.0001);
      dummy.rotation.set(0, 0, 0);
      dummy.updateMatrix();
      t.mesh.setMatrixAt(t.instanceIdx, dummy.matrix);
      t.mesh.instanceMatrix.needsUpdate = true;
      return;
    }

    dummy.position.set(t.x, t.y, t.z);
    euler.set(t.leanX, t.rotY, t.leanZ);
    baseQuat.setFromEuler(euler);
    if (extraTiltAxis && Math.abs(extraTiltAngle) > 1e-4) {
      tiltQuat.setFromAxisAngle(extraTiltAxis, extraTiltAngle);
      dummy.quaternion.copy(tiltQuat).multiply(baseQuat);
    } else {
      dummy.quaternion.copy(baseQuat);
    }
    dummy.scale.set(t.sx, t.sy, t.sz);
    dummy.updateMatrix();
    t.mesh.setMatrixAt(t.instanceIdx, dummy.matrix);
    t.mesh.instanceMatrix.needsUpdate = true;
  };

  const spawnStump = (t: HarvestableTree) => {
    const stumpAsset =
      t.kind === 'oak'
        ? 'decoration/nature/tree_single_A_cut.gltf'
        : 'decoration/nature/tree_single_B_cut.gltf';
    const stumpMesh = bank.clone(stumpAsset);
    stumpMesh.position.set(t.x, t.y, t.z);
    stumpMesh.rotation.y = t.rotY;
    stumpMesh.scale.set(t.sx, t.sy, t.sz);
    group.add(stumpMesh);

    stumps.push({
      mesh: stumpMesh,
      age: 0,
      maxAge: STUMP_LIFETIME_SEC,
      baseScale: new THREE.Vector3(t.sx, t.sy, t.sz),
      baseY: t.y,
    });
  };

  const spawnGroundLog = (t: HarvestableTree, dirX: number, dirZ: number): GroundLog => {
    const logMesh = bank.clone('decoration/props/resource_lumber.gltf');
    const offset = 1.05;
    const lx = t.x + dirX * offset;
    const lz = t.z + dirZ * offset;
    const ly = t.y + 0.12;
    logMesh.position.set(lx, ly, lz);
    logMesh.rotation.y = Math.atan2(dirX, dirZ) + Math.PI * 0.5;
    logMesh.scale.setScalar(2.65);
    group.add(logMesh);

    const log: GroundLog = {
      id: nextLogId++,
      x: lx,
      y: ly,
      z: lz,
      mesh: logMesh,
      pickedUp: false,
    };
    groundLogs.push(log);
    return log;
  };

  return {
    group,
    trees,
    registerInstancedTrees(kind, mesh, entries) {
      for (let i = 0; i < entries.length; i++) {
        const e = entries[i];
        const entry: HarvestableTree = {
          id: nextTreeId++,
          kind,
          mesh,
          instanceIdx: i,
          x: e.x,
          y: e.y,
          z: e.z,
          sx: e.sx,
          sy: e.sy,
          sz: e.sz,
          rotY: e.rotY,
          leanX: e.leanX,
          leanZ: e.leanZ,
          state: 'standing',
          hits: 0,
          maxHits: HITS_TO_FELL,
          shakeTimer: 0,
          fallTimer: 0,
          fallDirX: 1,
          fallDirZ: 0,
          claimedBy: null,
        };
        trees.push(entry);
        const [hq, hr] = worldToHexCoords(e.x, e.z);
        const key = `${hq},${hr}`;
        let bucket = hexBuckets.get(key);
        if (!bucket) {
          bucket = [];
          hexBuckets.set(key, bucket);
        }
        bucket.push(entry);
      }
    },

    setOnTreeFelled(cb) {
      onTreeFelledCb = cb;
    },

    forEachNearbyStandingTree(x, z, visitor) {
      const [hq, hr] = worldToHexCoords(x, z);
      const center = hexBuckets.get(`${hq},${hr}`);
      if (center) {
        for (let i = 0; i < center.length; i++) {
          if (center[i].state === 'standing') visitor(center[i]);
        }
      }
      for (let e = 0; e < 6; e++) {
        const [dq, dr] = HEX_NEIGHBOR_DIRS[e];
        const nb = hexBuckets.get(`${hq + dq},${hr + dr}`);
        if (!nb) continue;
        for (let i = 0; i < nb.length; i++) {
          if (nb[i].state === 'standing') visitor(nb[i]);
        }
      }
    },

    findNearestStandingTree(fromX, fromZ, workerId, maxHeightDiff, unitY, allowClaimed = false, accept) {
      let best: HarvestableTree | null = null;
      let bestDistSq = Infinity;
      for (let i = 0; i < trees.length; i++) {
        const t = trees[i];
        if (t.state !== 'standing') continue;
        if (!allowClaimed && t.claimedBy !== null && t.claimedBy !== workerId) continue;
        if (Math.abs(t.y - unitY) > maxHeightDiff) continue;
        const dx = t.x - fromX;
        const dz = t.z - fromZ;
        const dSq = dx * dx + dz * dz;
        if (dSq < bestDistSq && (!accept || accept(t))) {
          bestDistSq = dSq;
          best = t;
        }
      }
      return best;
    },

    claimTree(tree, workerId) {
      for (let i = 0; i < trees.length; i++) {
        if (trees[i].claimedBy === workerId) trees[i].claimedBy = null;
      }
      tree.claimedBy = workerId;
    },

    releaseClaim(workerId) {
      for (let i = 0; i < trees.length; i++) {
        if (trees[i].claimedBy === workerId) trees[i].claimedBy = null;
      }
    },

    hitTree(tree, swingDirX, swingDirZ) {
      if (tree.state !== 'standing') return { felled: false, log: null };
      tree.hits++;

      const len = Math.hypot(swingDirX, swingDirZ) || 1;
      const dx = swingDirX / len;
      const dz = swingDirZ / len;

      if (tree.hits >= tree.maxHits) {
        // Tree is felled! Tip it over, spawn KayKit stump immediately, and drop a collectible wooden log!
        tree.state = 'falling';
        tree.fallTimer = 0;
        tree.fallDirX = dx;
        tree.fallDirZ = dz;
        tree.claimedBy = null;
        fallingTrees.push(tree);
        spawnStump(tree);
        const log = spawnGroundLog(tree, dx, dz);
        onTreeFelledCb?.(tree);
        return { felled: true, log };
      }

      // Crisp recoil shake on every axe impact
      tree.shakeTimer = 0.28;
      tree.fallDirX = dx;
      tree.fallDirZ = dz;
      if (!shakingTrees.includes(tree)) shakingTrees.push(tree);
      return { felled: false, log: null };
    },

    pickupLog(log) {
      if (log.pickedUp) return;
      log.pickedUp = true;
      group.remove(log.mesh);
    },

    update(dt) {
      // 1. Animate hit-recoil wobbling trees
      for (let i = shakingTrees.length - 1; i >= 0; i--) {
        const t = shakingTrees[i];
        if (t.state !== 'standing') {
          shakingTrees.splice(i, 1);
          continue;
        }
        t.shakeTimer -= dt;
        if (t.shakeTimer <= 0) {
          applyTreeMatrix(t);
          shakingTrees.splice(i, 1);
        } else {
          const p = t.shakeTimer / 0.28;
          const wobble = Math.sin(p * Math.PI * 3.0) * 0.11 * p;
          fallAxis.set(-t.fallDirZ, 0, t.fallDirX).normalize();
          applyTreeMatrix(t, fallAxis, wobble);
        }
      }

      // 2. Animate felled trees tipping over cleanly and disappearing once down
      for (let i = fallingTrees.length - 1; i >= 0; i--) {
        const t = fallingTrees[i];
        t.fallTimer += dt;
        const fallDur = 0.62;
        if (t.fallTimer >= fallDur + 0.18) {
          t.state = 'felled';
          applyTreeMatrix(t, undefined, 0, true);
          fallingTrees.splice(i, 1);
          continue;
        }
        const frac = Math.min(1, t.fallTimer / fallDur);
        const angle = frac * frac * (Math.PI * 0.48); // Accelerating gravity fall to ~86°!
        fallAxis.set(t.fallDirZ, 0, -t.fallDirX).normalize();
        // Slight shrink near the very end so felled canopy melts cleanly into the spawned log
        const fade = t.fallTimer > fallDur ? 1 - (t.fallTimer - fallDur) / 0.18 : 1;
        dummy.position.set(t.x, t.y, t.z);
        euler.set(t.leanX, t.rotY, t.leanZ);
        baseQuat.setFromEuler(euler);
        tiltQuat.setFromAxisAngle(fallAxis, angle);
        dummy.quaternion.copy(tiltQuat).multiply(baseQuat);
        dummy.scale.set(t.sx * fade, t.sy * fade, t.sz * fade);
        dummy.updateMatrix();
        t.mesh.setMatrixAt(t.instanceIdx, dummy.matrix);
        t.mesh.instanceMatrix.needsUpdate = true;
      }

      // 3. Age tree stumps -> smoothly sink & disappear after ~60 seconds!
      for (let i = stumps.length - 1; i >= 0; i--) {
        const s = stumps[i];
        s.age += dt;
        if (s.age >= s.maxAge) {
          group.remove(s.mesh);
          stumps.splice(i, 1);
        } else if (s.age > s.maxAge - STUMP_FADE_SEC) {
          const rem = (s.maxAge - s.age) / STUMP_FADE_SEC; // 1 -> 0
          const smooth = rem * rem * (3 - 2 * rem);
          s.mesh.scale.copy(s.baseScale).multiplyScalar(Math.max(0.01, smooth));
          s.mesh.position.y = s.baseY - (1 - smooth) * 0.45;
        }
      }

      void upVec;
    },
  };
}
