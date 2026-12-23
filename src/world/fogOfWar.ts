import * as THREE from 'three';
import { WATER_Y } from './mapData';
import { FOW_GRID_SIZE } from './tslShaders';
import { PLAYER_TEAM } from './teams';
import type { WorldMapData } from './worldMap';

export interface VisionSource {
  x: number;
  z: number;
  y: number;
  radius: number;
}

export interface FogOfWarSystem {
  texture: THREE.DataTexture;
  gridSize: number;
  setEnabled: (enabled: boolean) => void;
  isEnabled: () => boolean;
  resetStartVision: () => void;
  revealAllExplored: () => void;
  addStaticVisionSource: (src: VisionSource) => void;
  removeStaticVisionAt: (x: number, z: number) => void;
  setDynamicVisionPositions: (positions: { x: number; z: number }[]) => void;
  getVisibilityAt: (x: number, z: number) => { explored: number; visible: number };
  getRawBuffers: () => { explored: Float32Array; visible: Float32Array; gridSize: number };
  update: (dt: number) => void;
  dispose: () => void;
}

export function buildFogOfWarSystem(
  map: WorldMapData,
  sharedTexture: THREE.DataTexture
): FogOfWarSystem {
  let enabled = true;
  const GRID_SIZE = FOW_GRID_SIZE; // Fast unified 128×128 grid (2.6× finer than 4.5m hexes!)
  const mapSize = map.mapSize;
  const halfMap = map.halfMap;

  const terrainHeights = new Float32Array(GRID_SIZE * GRID_SIZE);
  for (let iy = 0; iy < GRID_SIZE; iy++) {
    const wz = (iy / (GRID_SIZE - 1)) * mapSize - halfMap;
    for (let ix = 0; ix < GRID_SIZE; ix++) {
      const wx = (ix / (GRID_SIZE - 1)) * mapSize - halfMap;
      terrainHeights[iy * GRID_SIZE + ix] = map.getTerrainHeight(wx, wz);
    }
  }

  const targetExplored = new Float32Array(GRID_SIZE * GRID_SIZE);
  const currentExplored = new Float32Array(GRID_SIZE * GRID_SIZE);
  const targetVisible = new Float32Array(GRID_SIZE * GRID_SIZE);
  const currentVisible = new Float32Array(GRID_SIZE * GRID_SIZE);

  const texData = sharedTexture.image.data as Uint8Array;

  const staticSources: VisionSource[] = map.staticVisionSources.map((s) => ({ ...s }));
  const startPositions = map.workerSpawns.filter((w) => w.team === PLAYER_TEAM).map((w) => ({ x: w.x, z: w.z }));
  let dynamicPositions: { x: number; z: number }[] = startPositions;
  const UNIT_VISION_RADIUS = 15.5;
  let stampAccum = 0;

  const syncTexture = () => {
    for (let i = 0; i < GRID_SIZE * GRID_SIZE; i++) {
      const o = i * 4;
      texData[o] = Math.round(currentExplored[i] * 255);
      texData[o + 1] = Math.round(currentVisible[i] * 255);
      texData[o + 2] = 0;
      texData[o + 3] = 255;
    }
    sharedTexture.needsUpdate = true;
  };

  const stampSources = (instant: boolean) => {
    targetVisible.fill(0);

    const allSources: VisionSource[] = [...staticSources];
    for (const p of dynamicPositions) {
      allSources.push({
        x: p.x,
        z: p.z,
        y: Math.max(WATER_Y, map.getTerrainHeight(p.x, p.z)) + 1.8,
        radius: UNIT_VISION_RADIUS,
      });
    }

    for (const src of allSources) {
      const rSq = src.radius * src.radius;
      const feather = 4.2;
      const outerR = src.radius + feather;

      const minIx = Math.max(0, Math.floor(((src.x - outerR + halfMap) / mapSize) * (GRID_SIZE - 1)));
      const maxIx = Math.min(GRID_SIZE - 1, Math.ceil(((src.x + outerR + halfMap) / mapSize) * (GRID_SIZE - 1)));
      const minIz = Math.max(0, Math.floor(((src.z - outerR + halfMap) / mapSize) * (GRID_SIZE - 1)));
      const maxIz = Math.min(GRID_SIZE - 1, Math.ceil(((src.z + outerR + halfMap) / mapSize) * (GRID_SIZE - 1)));

      for (let iz = minIz; iz <= maxIz; iz++) {
        const wz = (iz / (GRID_SIZE - 1)) * mapSize - halfMap;
        const dz = wz - src.z;
        for (let ix = minIx; ix <= maxIx; ix++) {
          const wx = (ix / (GRID_SIZE - 1)) * mapSize - halfMap;
          const dx = wx - src.x;
          const dSq = dx * dx + dz * dz;
          if (dSq > outerR * outerR) continue;

          const idx = iz * GRID_SIZE + ix;
          const cellH = terrainHeights[idx];
          const elevPenalty = cellH > src.y + 1.4 ? Math.max(0.22, 1.0 - (cellH - (src.y + 1.4)) * 0.24) : 1.0;

          const dist = Math.sqrt(dSq);
          let v = 1.0;
          if (dSq > rSq) {
            const t = (dist - src.radius) / feather;
            v = Math.max(0, 1 - t * t * (3 - 2 * t));
          }
          v *= elevPenalty;

          if (v > targetVisible[idx]) targetVisible[idx] = v;
          if (v > targetExplored[idx]) targetExplored[idx] = v;
        }
      }
    }

    if (instant) {
      currentVisible.set(targetVisible);
      currentExplored.set(targetExplored);
      syncTexture();
    }
  };

  const resetStartVision = () => {
    targetExplored.fill(0);
    currentExplored.fill(0);
    targetVisible.fill(0);
    currentVisible.fill(0);
    dynamicPositions = startPositions;
    stampSources(true);
  };

  const revealAllExplored = () => {
    targetExplored.fill(1);
    stampSources(false);
  };

  resetStartVision();

  return {
    texture: sharedTexture,
    gridSize: GRID_SIZE,
    setEnabled(val: boolean) {
      enabled = val;
    },
    isEnabled() {
      return enabled;
    },
    resetStartVision,
    revealAllExplored,
    addStaticVisionSource(src: VisionSource) {
      staticSources.push(src);
      stampSources(false);
    },
    removeStaticVisionAt(x: number, z: number) {
      const i = staticSources.findIndex((s) => Math.hypot(s.x - x, s.z - z) < 1);
      if (i >= 0) staticSources.splice(i, 1);
    },
    setDynamicVisionPositions(positions: { x: number; z: number }[]) {
      dynamicPositions = positions;
    },
    getVisibilityAt(x: number, z: number) {
      const u = Math.max(0, Math.min(1, (x + halfMap) / mapSize));
      const v = Math.max(0, Math.min(1, (z + halfMap) / mapSize));
      const ix = Math.round(u * (GRID_SIZE - 1));
      const iz = Math.round(v * (GRID_SIZE - 1));
      const idx = iz * GRID_SIZE + ix;
      return {
        explored: currentExplored[idx],
        visible: currentVisible[idx],
      };
    },
    getRawBuffers() {
      return { explored: currentExplored, visible: currentVisible, gridSize: GRID_SIZE };
    },
    update(dt: number) {
      if (!enabled) return;

      // Stamp vision circles at crisp 15 Hz (zero visual lag, 4× lighter CPU on 220m maps!)
      stampAccum += dt;
      if (stampAccum >= 0.065) {
        stampAccum = 0;
        stampSources(false);
      }

      // Asymmetric FoW timing: snappy reveal ahead, silky ~1.8s fade-back into B&W memory!
      const speedExp = 1 - Math.exp(-dt * 6.5);
      const speedVisIn = 1 - Math.exp(-dt * 6.0);
      const speedVisOut = 1 - Math.exp(-dt * 1.15);
      let changed = false;
      for (let i = 0; i < GRID_SIZE * GRID_SIZE; i++) {
        const de = targetExplored[i] - currentExplored[i];
        if (Math.abs(de) > 0.002) {
          currentExplored[i] += de * speedExp;
          changed = true;
        }
        const dv = targetVisible[i] - currentVisible[i];
        if (Math.abs(dv) > 0.002) {
          currentVisible[i] += dv * (dv > 0 ? speedVisIn : speedVisOut);
          changed = true;
        }
      }
      if (changed) syncTexture();
    },
    dispose() {
      // sharedTexture lives for the app lifetime
    },
  };
}
