import * as THREE from 'three';
import type { HexCell } from '../world/mapData';
import type { FogOfWarSystem } from '../world/fogOfWar';
import { PLAYER_TEAM, TEAM_INFO } from '../world/teams';
import { FOREST_BLOCK_TREE_COUNT, type WorldMapData } from '../world/worldMap';

export interface MinimapController {
  setMap: (map: WorldMapData, getTreeCountForCell?: (cell: HexCell) => number) => void;
  refreshTerrain: () => void;
  update: (
    fogOfWar: FogOfWarSystem,
    unitPositions: THREE.Vector3[],
    enemies: { color: string; positions: THREE.Vector3[] }[],
    camTarget: THREE.Vector3,
    camDist: number
  ) => void;
}

const BIOME_MINIMAP_COLOR: Record<string, string> = {
  grass: '#3b8430',
  earth_hill: '#4e8a38',
  stone_cliff: '#7c8590',
  stone_peak: '#9b8e80',
  stone_grass_peak: '#356d2c',
  citadel: '#a6b0bc',
  road: '#c9a675',
  river: '#2e86de',
  coast: '#d8ba84',
  water: '#2475cb',
};

/** Paints the ground seen from above, filling a square of `size` pixels. */
export function drawMapTerrain(
  ctx: CanvasRenderingContext2D,
  size: number,
  map: WorldMapData,
  treeCount: ((cell: HexCell) => number) | null
): void {
  ctx.fillStyle = '#164d85';
  ctx.fillRect(0, 0, size, size);

  const hexPxR = Math.max(2.2, (2.6 / map.mapSize) * size * 1.15);
  for (const cell of map.hexCells) {
    const px = ((cell.cx + map.halfMap) / map.mapSize) * size;
    const py = ((cell.cz + map.halfMap) / map.mapSize) * size;
    let fill = BIOME_MINIMAP_COLOR[cell.biome] ?? '#3b8430';
    if (cell.biome === 'grass' && treeCount) {
      const tc = treeCount(cell);
      if (tc >= FOREST_BLOCK_TREE_COUNT) fill = '#1d4f1f';
      else if (tc > 0) fill = '#2b6b28';
    }
    ctx.fillStyle = fill;
    ctx.beginPath();
    for (let i = 0; i < 6; i++) {
      const a = (Math.PI / 180) * (60 * i + 30);
      const vx = px + Math.cos(a) * hexPxR;
      const vy = py + Math.sin(a) * hexPxR;
      if (i === 0) ctx.moveTo(vx, vy);
      else ctx.lineTo(vx, vy);
    }
    ctx.closePath();
    ctx.fill();
  }
}

export function createMinimap(
  canvas: HTMLCanvasElement,
  onNavigate: (worldX: number, worldZ: number) => void
): MinimapController {
  const SIZE = 168;
  canvas.width = SIZE;
  canvas.height = SIZE;
  const ctx = canvas.getContext('2d')!;

  const baseCanvas = document.createElement('canvas');
  baseCanvas.width = SIZE;
  baseCanvas.height = SIZE;
  const baseCtx = baseCanvas.getContext('2d')!;

  const fowCanvas = document.createElement('canvas');
  fowCanvas.width = 64;
  fowCanvas.height = 64;
  const fowCtx = fowCanvas.getContext('2d')!;
  const fowImg = fowCtx.createImageData(64, 64);

  let currentMap: WorldMapData | null = null;
  let treeCountFn: ((cell: HexCell) => number) | null = null;
  let dragging = false;

  const worldToPx = (wx: number, wz: number): [number, number] => {
    if (!currentMap) return [SIZE * 0.5, SIZE * 0.5];
    const u = (wx + currentMap.halfMap) / currentMap.mapSize;
    const v = (wz + currentMap.halfMap) / currentMap.mapSize;
    return [u * SIZE, v * SIZE];
  };

  const handlePointer = (e: PointerEvent) => {
    if (!currentMap) return;
    const rect = canvas.getBoundingClientRect();
    const u = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const v = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
    const wx = u * currentMap.mapSize - currentMap.halfMap;
    const wz = v * currentMap.mapSize - currentMap.halfMap;
    onNavigate(wx, wz);
  };

  canvas.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    dragging = true;
    canvas.setPointerCapture(e.pointerId);
    handlePointer(e);
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    handlePointer(e);
  });
  canvas.addEventListener('pointercancel', () => {
    dragging = false;
  });
  canvas.addEventListener('pointerup', (e) => {
    dragging = false;
    if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
  });

  const bakeTerrainBase = (map: WorldMapData) => drawMapTerrain(baseCtx, SIZE, map, treeCountFn);

  let frameSkip = 0;

  return {
    setMap(map: WorldMapData, getTreeCountForCell?: (cell: HexCell) => number) {
      currentMap = map;
      treeCountFn = getTreeCountForCell ?? null;
      bakeTerrainBase(map);
      frameSkip = 0;
    },
    refreshTerrain() {
      if (currentMap) bakeTerrainBase(currentMap);
    },
    update(fogOfWar, unitPositions, enemies, camTarget, camDist) {
      if (!currentMap) return;
      frameSkip++;
      if (frameSkip % 3 !== 1) return; // Smooth ~30–40 Hz minimap update with near-zero CPU cost

      ctx.drawImage(baseCanvas, 0, 0);

      // Composite live Fog of War shroud & explored dimness over minimap
      if (fogOfWar.isEnabled()) {
        const { explored, visible, gridSize } = fogOfWar.getRawBuffers();
        const data = fowImg.data;
        for (let py = 0; py < 64; py++) {
          const iz = Math.round((py / 63) * (gridSize - 1));
          for (let px = 0; px < 64; px++) {
            const ix = Math.round((px / 63) * (gridSize - 1));
            const idx = iz * gridSize + ix;
            const exp = explored[idx];
            const vis = visible[idx];
            const o = (py * 64 + px) * 4;
            data[o] = 6;
            data[o + 1] = 8;
            data[o + 2] = 11;
            if (exp < 0.25) {
              data[o + 3] = 232; // Unexplored dark shroud
            } else if (vis < 0.3) {
              data[o + 3] = 128; // Explored dim memory
            } else {
              data[o + 3] = 0; // Active full vision
            }
          }
        }
        fowCtx.putImageData(fowImg, 0, 0);
        // The sea around the map is no secret, so its shape shows from the start
        ctx.save();
        ctx.beginPath();
        for (const [x, z] of currentMap.outline) ctx.lineTo(...worldToPx(x, z));
        ctx.clip();
        ctx.drawImage(fowCanvas, 0, 0, SIZE, SIZE);
        ctx.restore();
      }

      // Draw bases & gold mines (enemy landmarks stay hidden until explored!)
      for (const lm of currentMap.minimapLandmarks) {
        if (fogOfWar.isEnabled() && lm.requiresExplored) {
          if (fogOfWar.getVisibilityAt(lm.x, lm.z).explored < 0.35) continue;
        }
        const [px, py] = worldToPx(lm.x, lm.z);
        const s = lm.size;
        ctx.fillStyle = lm.color;
        ctx.strokeStyle = 'rgba(0,0,0,0.85)';
        ctx.lineWidth = 1.2;
        if (lm.shape === 'diamond') {
          ctx.beginPath();
          ctx.moveTo(px, py - s * 0.65);
          ctx.lineTo(px + s * 0.65, py);
          ctx.lineTo(px, py + s * 0.65);
          ctx.lineTo(px - s * 0.65, py);
          ctx.closePath();
          ctx.fill();
          ctx.stroke();
        } else {
          ctx.fillRect(px - s * 0.5, py - s * 0.5, s, s);
          ctx.strokeRect(px - s * 0.5, py - s * 0.5, s, s);
        }
      }

      // Draw visible enemies, then the player's units
      ctx.strokeStyle = '#071420';
      ctx.lineWidth = 1.2;
      const drawDots = (positions: THREE.Vector3[], color: string) => {
        ctx.fillStyle = color;
        for (const u of positions) {
          const [ux, uy] = worldToPx(u.x, u.z);
          ctx.beginPath();
          ctx.arc(ux, uy, 2.9, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        }
      };
      for (const { color, positions } of enemies) {
        drawDots(
          positions.filter((p) => !fogOfWar.isEnabled() || fogOfWar.getVisibilityAt(p.x, p.z).visible > 0.35),
          color
        );
      }
      drawDots(unitPositions, TEAM_INFO[PLAYER_TEAM].dotColor);

      // Draw current RTS camera viewport box
      const [cx, cy] = worldToPx(camTarget.x, camTarget.z);
      const boxW = Math.max(18, Math.min(SIZE - 8, (camDist * 0.85 / currentMap.mapSize) * SIZE));
      const boxH = boxW * 0.68;
      ctx.strokeStyle = 'rgba(255, 244, 212, 0.9)';
      ctx.lineWidth = 1.4;
      ctx.strokeRect(cx - boxW * 0.5, cy - boxH * 0.5, boxW, boxH);
    },
  };
}
