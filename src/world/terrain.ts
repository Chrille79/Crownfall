import * as THREE from 'three/webgpu';
import {
  HALF_MAP,
  HEX_R,
  HexBiome,
  HexCell,
  LEVEL_TO_METERS,
  MAP_SIZE,
  getRoadMask,
  getTerrainHeight,
} from './mapData';
import { type SharedWorldUniforms, applyCrownfallMaterialNodes } from './tslShaders';
import type { WorldMapData } from './worldMap';

export type { SharedWorldUniforms };

export interface TerrainResult {
  group: THREE.Group;
  terrainMesh: THREE.Mesh;
  heightMapTex: THREE.DataTexture;
}

const PALETTE: Record<
  HexBiome,
  { top: THREE.Color; lip: THREE.Color; wall: THREE.Color; allowRoad: boolean }
> = {
  // Matched to KayKit's richer, slightly darker emerald grass (harmonizes seamlessly with pine trees & river/coast tiles!)
  grass: {
    top: new THREE.Color('#479938'),
    lip: new THREE.Color('#3c872f'),
    wall: new THREE.Color('#317226'),
    allowRoad: true,
  },
  earth_hill: {
    top: new THREE.Color('#479938'),
    lip: new THREE.Color('#3c872f'),
    wall: new THREE.Color('#9e523a'),
    allowRoad: true,
  },
  stone_cliff: {
    top: new THREE.Color('#9ea6b0'),
    lip: new THREE.Color('#8e96a0'),
    wall: new THREE.Color('#868d96'),
    allowRoad: true,
  },
  stone_peak: {
    top: new THREE.Color('#afa091'),
    lip: new THREE.Color('#9e8f80'),
    wall: new THREE.Color('#8e7f71'),
    allowRoad: false,
  },
  stone_grass_peak: {
    top: new THREE.Color('#479938'),
    lip: new THREE.Color('#3c872f'),
    wall: new THREE.Color('#968779'),
    allowRoad: false,
  },
  citadel: {
    top: new THREE.Color('#bcc3cb'),
    lip: new THREE.Color('#a7afb8'),
    wall: new THREE.Color('#868d96'),
    allowRoad: false,
  },
  // River, coast, road & water cells are rendered directly by KayKit's official .gltf models!
  road: {
    top: new THREE.Color('#479938'),
    lip: new THREE.Color('#3c872f'),
    wall: new THREE.Color('#317226'),
    allowRoad: false,
  },
  river: {
    top: new THREE.Color('#479938'),
    lip: new THREE.Color('#3c872f'),
    wall: new THREE.Color('#317226'),
    allowRoad: false,
  },
  coast: {
    top: new THREE.Color('#479938'),
    lip: new THREE.Color('#3c872f'),
    wall: new THREE.Color('#317226'),
    allowRoad: false,
  },
  water: {
    top: new THREE.Color('#2b87eb'),
    lip: new THREE.Color('#2b87eb'),
    wall: new THREE.Color('#1d6bc7'),
    allowRoad: false,
  },
};

const HEX_UNIT_CORNERS: [number, number][] = Array.from({ length: 6 }, (_, i) => {
  const a = (Math.PI / 180) * (60 * i + 30);
  return [Math.cos(a), Math.sin(a)];
});

function createWorldTextures(size = 512): {
  roadTex: THREE.DataTexture;
  heightTex: THREE.DataTexture;
} {
  const roadData = new Uint8Array(size * size * 4);
  const heightData = new Float32Array(size * size * 4);

  for (let iy = 0; iy < size; iy++) {
    const vz = (iy / (size - 1)) * MAP_SIZE - HALF_MAP;
    for (let ix = 0; ix < size; ix++) {
      const vx = (ix / (size - 1)) * MAP_SIZE - HALF_MAP;
      const road = getRoadMask(vx, vz);
      const h = getTerrainHeight(vx, vz);

      const idx = (iy * size + ix) * 4;
      roadData[idx] = Math.round(Math.min(1, Math.max(0, road)) * 255);
      roadData[idx + 1] = 0;
      roadData[idx + 2] = 0;
      roadData[idx + 3] = 255;

      heightData[idx] = h;
      heightData[idx + 1] = 0;
      heightData[idx + 2] = 1;
      heightData[idx + 3] = 1;
    }
  }

  const roadTex = new THREE.DataTexture(roadData, size, size, THREE.RGBAFormat);
  roadTex.wrapS = THREE.ClampToEdgeWrapping;
  roadTex.wrapT = THREE.ClampToEdgeWrapping;
  roadTex.magFilter = THREE.LinearFilter;
  roadTex.minFilter = THREE.LinearMipmapLinearFilter;
  roadTex.generateMipmaps = true;
  roadTex.needsUpdate = true;

  const heightTex = new THREE.DataTexture(
    heightData,
    size,
    size,
    THREE.RGBAFormat,
    THREE.FloatType
  );
  heightTex.wrapS = THREE.ClampToEdgeWrapping;
  heightTex.wrapT = THREE.ClampToEdgeWrapping;
  heightTex.magFilter = THREE.LinearFilter;
  heightTex.minFilter = THREE.LinearFilter;
  heightTex.needsUpdate = true;

  return { roadTex, heightTex };
}

function pushTri(
  positions: number[],
  normals: number[],
  colors: number[],
  roadFlags: number[],
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  cx: number,
  cy: number,
  cz: number,
  col: THREE.Color,
  allowRoad: number
): void {
  const abx = bx - ax;
  const aby = by - ay;
  const abz = bz - az;
  const acx = cx - ax;
  const acy = cy - ay;
  const acz = cz - az;
  let nx = aby * acz - abz * acy;
  let ny = abz * acx - abx * acz;
  let nz = abx * acy - aby * acx;
  const len = Math.hypot(nx, ny, nz) || 1;
  nx /= len;
  ny /= len;
  nz /= len;

  positions.push(ax, ay, az, bx, by, bz, cx, cy, cz);
  normals.push(nx, ny, nz, nx, ny, nz, nx, ny, nz);
  colors.push(col.r, col.g, col.b, col.r, col.g, col.b, col.r, col.g, col.b);
  roadFlags.push(allowRoad, allowRoad, allowRoad);
}

function computeConnectedCornerHeight(
  map: WorldMapData,
  cell: HexCell,
  cornerIdx: number
): {
  y: number;
  hasCliffEdge: boolean;
  isHigherThanCliff: boolean;
} {
  const nPrev = map.getHexNeighbor(cell, (cornerIdx + 5) % 6);
  const nCurr = map.getHexNeighbor(cell, cornerIdx);

  const connPrev = nPrev !== undefined && Math.abs(nPrev.level - cell.level) <= 0.5;
  const connCurr = nCurr !== undefined && Math.abs(nCurr.level - cell.level) <= 0.5;
  const connPrevToCurr =
    nPrev !== undefined && nCurr !== undefined && Math.abs(nPrev.level - nCurr.level) <= 0.5;

  const members: HexCell[] = [cell];
  if (connPrev && nPrev) members.push(nPrev);
  if (connCurr && nCurr) members.push(nCurr);
  if (connPrev && !connCurr && connPrevToCurr && nCurr) members.push(nCurr);
  if (connCurr && !connPrev && connPrevToCurr && nPrev) members.push(nPrev);

  let sum = 0;
  for (const m of members) sum += m.level;
  const avgLevel = sum / members.length;

  const prevDisconnectedDrop =
    nPrev === undefined || (!members.includes(nPrev) && avgLevel - nPrev.level >= 1.0);
  const currDisconnectedDrop =
    nCurr === undefined || (!members.includes(nCurr) && avgLevel - nCurr.level >= 1.0);

  return {
    y: avgLevel * LEVEL_TO_METERS,
    hasCliffEdge: prevDisconnectedDrop || currDisconnectedDrop,
    isHigherThanCliff: prevDisconnectedDrop || currDisconnectedDrop,
  };
}

function buildAdaptiveHexGeometry(map: WorldMapData): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const colors: number[] = [];
  const roadFlags: number[] = [];

  const bottomY = -5.5;
  const bevelW = 0.16;
  const miterDist = bevelW / (Math.sqrt(3) * 0.5);
  const bevelDrop = 0.16;
  const lipThickness = 0.44;

  for (const cell of map.hexCells) {
    // Official KayKit hex_road_*, hex_river_*, hex_coast_* and hex_water tiles slot straight into these hex cells!
    if (
      cell.biome === 'road' ||
      cell.biome === 'river' ||
      cell.biome === 'coast' ||
      cell.biome === 'water'
    ) {
      continue;
    }

    const pal = PALETTE[cell.biome];
    const allowRoad = pal.allowRoad ? 1.0 : 0.0;

    const edgeIsDrop = new Array<boolean>(6);
    for (let i = 0; i < 6; i++) {
      const nb = map.getHexNeighbor(cell, i);
      edgeIsDrop[i] =
        nb === undefined ||
        cell.level - nb.level >= 1.0 ||
        nb.biome === 'water'; // island grass hex bordering open water gets crisp rim!
    }

    const cornerY = new Array<number>(6);
    const cornerDrop = new Array<number>(6);
    let sumCornerY = 0;
    let minCornerY = Infinity;
    let maxCornerY = -Infinity;

    for (let i = 0; i < 6; i++) {
      const info = computeConnectedCornerHeight(map, cell, i);
      cornerY[i] = info.y;
      const nbPrev = map.getHexNeighbor(cell, (i + 5) % 6);
      const nbCurr = map.getHexNeighbor(cell, i);
      const touchesWaterEdge =
        (nbPrev !== undefined && nbPrev.biome === 'water') ||
        (nbCurr !== undefined && nbCurr.biome === 'water');
      cornerDrop[i] = info.isHigherThanCliff || touchesWaterEdge ? bevelDrop : 0;
      sumCornerY += info.y;
      if (info.y < minCornerY) minCornerY = info.y;
      if (info.y > maxCornerY) maxCornerY = info.y;
    }

    const isTiltedPlate = maxCornerY - minCornerY > 0.04;
    const centerY = isTiltedPlate ? sumCornerY / 6 : cell.height;

    const topEdgePts: [number, number, number][] = new Array(6);
    const outerPts: [number, number, number][] = new Array(6);

    for (let i = 0; i < 6; i++) {
      const prevEdge = (i + 5) % 6;
      const nextCorner = (i + 1) % 6;
      const [uxi, uzi] = HEX_UNIT_CORNERS[i];
      const cxOuter = cell.cx + uxi * HEX_R;
      const czOuter = cell.cz + uzi * HEX_R;

      const prevDrop = edgeIsDrop[prevEdge];
      const currDrop = edgeIsDrop[i];
      const localMiter = cornerDrop[i] > 0 ? miterDist : 0;

      if (localMiter > 0 && prevDrop && currDrop) {
        const tx = cell.cx + uxi * (HEX_R - localMiter);
        const tz = cell.cz + uzi * (HEX_R - localMiter);
        const t = (HEX_R - localMiter) / HEX_R;
        const ty = centerY + (cornerY[i] - centerY) * t;
        topEdgePts[i] = [tx, ty, tz];
        outerPts[i] = [cxOuter, cornerY[i] - cornerDrop[i], czOuter];
      } else if (localMiter > 0 && currDrop && !prevDrop) {
        const [uxp, uzp] = HEX_UNIT_CORNERS[prevEdge];
        const tx = cxOuter + (uxp - uxi) * localMiter;
        const tz = czOuter + (uzp - uzi) * localMiter;
        const t = localMiter / HEX_R;
        const ty = cornerY[i] + (cornerY[prevEdge] - cornerY[i]) * t;
        topEdgePts[i] = [tx, ty, tz];
        outerPts[i] = [cxOuter, cornerY[i] - cornerDrop[i], czOuter];
      } else if (localMiter > 0 && prevDrop && !currDrop) {
        const [uxn, uzn] = HEX_UNIT_CORNERS[nextCorner];
        const tx = cxOuter + (uxn - uxi) * localMiter;
        const tz = czOuter + (uzn - uzi) * localMiter;
        const t = localMiter / HEX_R;
        const ty = cornerY[i] + (cornerY[nextCorner] - cornerY[i]) * t;
        topEdgePts[i] = [tx, ty, tz];
        outerPts[i] = [cxOuter, cornerY[i] - cornerDrop[i], czOuter];
      } else {
        topEdgePts[i] = [cxOuter, cornerY[i], czOuter];
        outerPts[i] = topEdgePts[i];
      }
    }

    for (let i = 0; i < 6; i++) {
      const n = (i + 1) % 6;
      const isDropCliff = edgeIsDrop[i];

      pushTri(
        positions,
        normals,
        colors,
        roadFlags,
        cell.cx,
        centerY,
        cell.cz,
        topEdgePts[n][0],
        topEdgePts[n][1],
        topEdgePts[n][2],
        topEdgePts[i][0],
        topEdgePts[i][1],
        topEdgePts[i][2],
        pal.top,
        allowRoad
      );

      // 2. Clean 45° Bevel & Vertical Cliff Wall ONLY on genuine cliff edges (Δlevel >= 1.0)!
      // Also emit a tiny hidden vertical seal skirt where Egen Hex meets a KayKit road/river/coast tile
      // so zero sky-blue hairline slits can ever peek through!
      const nb = map.getHexNeighbor(cell, i);
      const bordersKayKitTile =
        !isDropCliff &&
        nb !== undefined &&
        (nb.biome === 'road' || nb.biome === 'river' || nb.biome === 'coast');

      if (bordersKayKitTile) {
        const ti = topEdgePts[i];
        const tn = topEdgePts[n];
        const sealY = Math.min(ti[1], tn[1]) - 0.65;
        pushTri(
          positions,
          normals,
          colors,
          roadFlags,
          ti[0],
          ti[1],
          ti[2],
          tn[0],
          tn[1],
          tn[2],
          ti[0],
          sealY,
          ti[2],
          pal.lip,
          0.0
        );
        pushTri(
          positions,
          normals,
          colors,
          roadFlags,
          tn[0],
          tn[1],
          tn[2],
          tn[0],
          sealY,
          tn[2],
          ti[0],
          sealY,
          ti[2],
          pal.lip,
          0.0
        );
      }

      if (isDropCliff) {
        const bevelRoadFactor = allowRoad * 0.4;
        pushTri(
          positions,
          normals,
          colors,
          roadFlags,
          topEdgePts[i][0],
          topEdgePts[i][1],
          topEdgePts[i][2],
          topEdgePts[n][0],
          topEdgePts[n][1],
          topEdgePts[n][2],
          outerPts[i][0],
          outerPts[i][1],
          outerPts[i][2],
          pal.top,
          bevelRoadFactor
        );
        pushTri(
          positions,
          normals,
          colors,
          roadFlags,
          topEdgePts[n][0],
          topEdgePts[n][1],
          topEdgePts[n][2],
          outerPts[n][0],
          outerPts[n][1],
          outerPts[n][2],
          outerPts[i][0],
          outerPts[i][1],
          outerPts[i][2],
          pal.top,
          bevelRoadFactor
        );

        const ri = outerPts[i];
        const rn = outerPts[n];
        const liY = ri[1] - lipThickness;
        const lnY = rn[1] - lipThickness;

        pushTri(
          positions,
          normals,
          colors,
          roadFlags,
          ri[0],
          ri[1],
          ri[2],
          rn[0],
          rn[1],
          rn[2],
          ri[0],
          liY,
          ri[2],
          pal.lip,
          0.0
        );
        pushTri(
          positions,
          normals,
          colors,
          roadFlags,
          rn[0],
          rn[1],
          rn[2],
          rn[0],
          lnY,
          rn[2],
          ri[0],
          liY,
          ri[2],
          pal.lip,
          0.0
        );

        pushTri(
          positions,
          normals,
          colors,
          roadFlags,
          ri[0],
          liY,
          ri[2],
          rn[0],
          lnY,
          rn[2],
          ri[0],
          bottomY,
          ri[2],
          pal.wall,
          0.0
        );
        pushTri(
          positions,
          normals,
          colors,
          roadFlags,
          rn[0],
          lnY,
          rn[2],
          rn[0],
          bottomY,
          rn[2],
          ri[0],
          bottomY,
          ri[2],
          pal.wall,
          0.0
        );
      }
    }
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geom.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geom.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geom.setAttribute('aAllowRoad', new THREE.Float32BufferAttribute(roadFlags, 1));
  geom.computeBoundingSphere();
  return geom;
}

export function buildTerrain(
  sharedUniforms: SharedWorldUniforms,
  map: WorldMapData
): TerrainResult {
  const group = new THREE.Group();
  group.name = `HexTerrainGroup_${map.id}`;

  const geom = buildAdaptiveHexGeometry(map);
  const { heightTex } = createWorldTextures(128);

  const terrainMat = new THREE.MeshStandardNodeMaterial({
    color: 0xffffff,
    vertexColors: true,
    roughness: 0.72,
    metalness: 0.03,
  });
  applyCrownfallMaterialNodes(terrainMat, sharedUniforms);

  const terrainMesh = new THREE.Mesh(geom, terrainMat);
  terrainMesh.name = 'LordaeronHexTerrain';
  terrainMesh.receiveShadow = true;
  terrainMesh.castShadow = true;
  group.add(terrainMesh);

  return { group, terrainMesh, heightMapTex: heightTex };
}
