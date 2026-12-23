import * as THREE from 'three';
import { AssetBank } from './assets';
import type { FogOfWarSystem } from './fogOfWar';
import { HEX_R, HEX_SCALE_XZ, hexToWorld } from './mapData';
import type { AnimatedPart } from './propsAndBuildings';
import type { WorldMapData } from './worldMap';

export type BuildingKind = 'farm' | 'barracks' | 'tower' | 'lumbermill';

export interface BuildingBlueprint {
  kind: BuildingKind;
  name: string;
  icon: string;
  asset: string;
  scale: number;
  woodCost: number;
  stoneCost: number;
  buildTimeSec: number;
  visionRadius: number;
  foodBonus: number;
  desc: string;
}

export const BUILDING_BLUEPRINTS: Record<BuildingKind, BuildingBlueprint> = {
  farm: {
    kind: 'farm',
    name: 'Väderkvarn',
    icon: '🌾',
    asset: 'buildings/blue/building_windmill_blue.gltf',
    scale: 3.65,
    woodCost: 40,
    stoneCost: 0,
    buildTimeSec: 4.0,
    visionRadius: 15,
    foodBonus: 6,
    desc: '+6 Mat',
  },
  barracks: {
    kind: 'barracks',
    name: 'Kasern',
    icon: '⚔️',
    asset: 'buildings/blue/building_barracks_blue.gltf',
    scale: 3.85,
    woodCost: 60,
    stoneCost: 30,
    buildTimeSec: 5.5,
    visionRadius: 18,
    foodBonus: 0,
    desc: 'Tränar soldater',
  },
  tower: {
    kind: 'tower',
    name: 'Vakttorn',
    icon: '🏰',
    asset: 'buildings/blue/building_tower_B_blue.gltf',
    scale: 3.55,
    woodCost: 30,
    stoneCost: 40,
    buildTimeSec: 4.5,
    visionRadius: 26,
    foodBonus: 0,
    desc: 'Stor FoW-sikt',
  },
  lumbermill: {
    kind: 'lumbermill',
    name: 'Brädgård',
    icon: '🪓',
    asset: 'buildings/blue/building_lumbermill_blue.gltf',
    scale: 3.65,
    woodCost: 50,
    stoneCost: 0,
    buildTimeSec: 4.2,
    visionRadius: 15,
    foodBonus: 0,
    desc: 'Lämna Trä',
  },
};

export interface ConstructionSite {
  id: number;
  kind: BuildingKind;
  q: number;
  r: number;
  x: number;
  y: number;
  z: number;
  progress: number; // 0..1
  completed: boolean;
  scaffoldingMesh: THREE.Object3D;
  buildingMesh: THREE.Object3D;
  ringMesh: THREE.Mesh;
}

export interface ConstructionSystem {
  group: THREE.Group;
  isPlacing: () => boolean;
  getPlacingKind: () => BuildingKind | null;
  startPlacement: (kind: BuildingKind) => void;
  cancelPlacement: () => void;
  updateGhostAtWorld: (wx: number, wz: number, fogOfWar: FogOfWarSystem) => boolean;
  confirmPlacement: () => ConstructionSite | null;
  advanceConstruction: (site: ConstructionSite, workDt: number) => boolean;
  findNearestIncompleteSite: (fromX: number, fromZ: number) => ConstructionSite | null;
  hasCompletedBarracks: () => boolean;
  getBarracksSpawnPoint: () => THREE.Vector3 | null;
  getExtraLumberDropoffs: () => THREE.Vector3[];
  getSites: () => readonly ConstructionSite[];
  hitTestCompletedBuilding: (wx: number, wz: number) => BuildingKind | null;
  update: (dt: number) => void;
}

export function createConstructionSystem(
  bank: AssetBank,
  map: WorldMapData,
  animatedParts: AnimatedPart[],
  isObstructed: (x: number, z: number) => boolean,
  isReachable: (x: number, z: number) => boolean,
  onCompleted: (site: ConstructionSite, bp: BuildingBlueprint) => void
): ConstructionSystem {
  const group = new THREE.Group();
  group.name = `PlayerBuildings_${map.id}`;

  const sites: ConstructionSite[] = [];
  const occupiedHexKeys = new Set<string>();
  let nextSiteId = 1;

  // Placement ghost state
  let placingKind: BuildingKind | null = null;
  let ghostRoot: THREE.Group | null = null;
  let ghostValid = false;
  let ghostHex: { q: number; r: number; x: number; y: number; z: number } | null = null;

  const validGhostMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color('#4ade80'),
    transparent: true,
    opacity: 0.55,
    depthWrite: false,
  });
  const invalidGhostMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color('#f87171'),
    transparent: true,
    opacity: 0.55,
    depthWrite: false,
  });

  const ghostRingGeom = new THREE.RingGeometry(2.1, 2.5, 6);
  const ghostRingMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color('#4ade80'),
    transparent: true,
    opacity: 0.78,
    side: THREE.DoubleSide,
    depthWrite: false,
    toneMapped: false,
  });
  const ghostRing = new THREE.Mesh(ghostRingGeom, ghostRingMat);
  ghostRing.rotation.x = -Math.PI / 2;
  ghostRing.rotation.z = Math.PI / 6; // Pointy-top hex alignment!
  ghostRing.visible = false;
  group.add(ghostRing);

  const worldToAxial = (wx: number, wz: number): [number, number] => {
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

  const clearGhost = () => {
    if (ghostRoot) {
      group.remove(ghostRoot);
      ghostRoot = null;
    }
    ghostRing.visible = false;
    placingKind = null;
    ghostValid = false;
    ghostHex = null;
  };

  const applyGhostMaterial = (root: THREE.Object3D, mat: THREE.Material) => {
    root.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        (obj as THREE.Mesh).material = mat;
        (obj as THREE.Mesh).castShadow = false;
      }
    });
  };

  const canBuildOnHex = (q: number, r: number, fogOfWar: FogOfWarSystem): boolean => {
    const cell = map.getHexCell(q, r);
    if (!cell) return false;
    if (cell.biome !== 'grass' && cell.biome !== 'earth_hill') return false;
    if (cell.level > 2.1) return false;
    const key = `${q},${r}`;
    if (occupiedHexKeys.has(key)) return false;

    // Must be inside explored territory
    if (fogOfWar.isEnabled() && fogOfWar.getVisibilityAt(cell.cx, cell.cz).explored < 0.35) {
      return false;
    }

    // Keep clear of existing landmarks (keeps, mines) & other placed buildings
    for (const lm of map.minimapLandmarks) {
      if (Math.hypot(cell.cx - lm.x, cell.cz - lm.z) < 7.2) return false;
    }
    for (const s of sites) {
      if (Math.hypot(cell.cx - s.x, cell.cz - s.z) < 5.5) return false;
    }
    return !isObstructed(cell.cx, cell.cz) && isReachable(cell.cx, cell.cz);
  };

  return {
    group,
    isPlacing() {
      return placingKind !== null;
    },
    getPlacingKind() {
      return placingKind;
    },
    startPlacement(kind) {
      clearGhost();
      placingKind = kind;
      const bp = BUILDING_BLUEPRINTS[kind];
      ghostRoot = bank.clone(bp.asset);
      ghostRoot.scale.setScalar(bp.scale);
      ghostRoot.rotation.y = 0.55;
      ghostRoot.visible = false;
      applyGhostMaterial(ghostRoot, validGhostMat);
      group.add(ghostRoot);
    },
    cancelPlacement() {
      clearGhost();
    },
    updateGhostAtWorld(wx, wz, fogOfWar) {
      if (!placingKind || !ghostRoot) return false;
      const [q, r] = worldToAxial(wx, wz);
      const cell = map.getHexCell(q, r);
      if (!cell) {
        ghostRoot.visible = false;
        ghostRing.visible = false;
        ghostValid = false;
        return false;
      }
      const valid = canBuildOnHex(q, r, fogOfWar);
      ghostValid = valid;
      ghostHex = { q, r, x: cell.cx, y: cell.height, z: cell.cz };

      ghostRoot.visible = true;
      ghostRoot.position.set(cell.cx, cell.height - 0.1, cell.cz);
      applyGhostMaterial(ghostRoot, valid ? validGhostMat : invalidGhostMat);

      ghostRing.visible = true;
      ghostRing.position.set(cell.cx, cell.height + 0.12, cell.cz);
      ghostRingMat.color.set(valid ? '#4ade80' : '#f87171');
      return valid;
    },
    confirmPlacement() {
      if (!placingKind || !ghostValid || !ghostHex) return null;
      const kind = placingKind;
      const bp = BUILDING_BLUEPRINTS[kind];
      const { q, r, x, y, z } = ghostHex;

      occupiedHexKeys.add(`${q},${r}`);

      const scaffoldingMesh = bank.clone('buildings/neutral/building_scaffolding.gltf');
      scaffoldingMesh.position.set(x, y - 0.08, z);
      scaffoldingMesh.scale.setScalar(HEX_SCALE_XZ * 0.92);
      group.add(scaffoldingMesh);

      const buildingMesh = bank.clone(bp.asset);
      buildingMesh.position.set(x, y - 3.6, z); // Rises smoothly out of ground as workers hammer!
      buildingMesh.rotation.y = 0.55;
      buildingMesh.scale.setScalar(bp.scale * 0.35);
      group.add(buildingMesh);

      const siteRing = new THREE.Mesh(
        new THREE.RingGeometry(2.2, 2.55, 6),
        new THREE.MeshBasicMaterial({
          color: new THREE.Color('#facc15'),
          transparent: true,
          opacity: 0.72,
          side: THREE.DoubleSide,
          depthWrite: false,
          toneMapped: false,
        })
      );
      siteRing.rotation.x = -Math.PI / 2;
      siteRing.rotation.z = Math.PI / 6;
      siteRing.position.set(x, y + 0.1, z);
      group.add(siteRing);

      const site: ConstructionSite = {
        id: nextSiteId++,
        kind,
        q,
        r,
        x,
        y,
        z,
        progress: 0,
        completed: false,
        scaffoldingMesh,
        buildingMesh,
        ringMesh: siteRing,
      };
      sites.push(site);
      clearGhost();
      return site;
    },
    advanceConstruction(site, workDt) {
      if (site.completed) return true;
      const bp = BUILDING_BLUEPRINTS[site.kind];
      site.progress = Math.min(1, site.progress + workDt / bp.buildTimeSec);

      // Smoothly raise the building inside the scaffolding from 0% -> 100%!
      const p = site.progress;
      site.buildingMesh.position.y = site.y - 3.4 * (1 - p) - 0.14;
      site.buildingMesh.scale.setScalar(bp.scale * (0.35 + 0.65 * p));

      if (site.progress >= 1) {
        site.completed = true;
        site.buildingMesh.position.y = site.y - 0.14;
        site.buildingMesh.scale.setScalar(bp.scale);
        group.remove(site.scaffoldingMesh);
        group.remove(site.ringMesh);

        // Special per-building completion touches!
        if (site.kind === 'farm') {
          const fan = site.buildingMesh.getObjectByName('building_windmill_top_fan_blue');
          if (fan) animatedParts.push({ mesh: fan, axis: 'z', speed: 1.5 });
          // Auto-plant up to 2 hex-snapped golden wheat fields on adjacent open grass hexes!
          const cell = map.getHexCell(site.q, site.r);
          if (cell) {
            let planted = 0;
            for (let e = 0; e < 6 && planted < 2; e++) {
              const nb = map.getHexNeighbor(cell, e);
              if (!nb || nb.biome !== 'grass' || Math.abs(nb.level - cell.level) > 0.1) continue;
              const k = `${nb.q},${nb.r}`;
              if (occupiedHexKeys.has(k) || isObstructed(nb.cx, nb.cz)) continue;
              occupiedHexKeys.add(k);
              const gp = hexToWorld(nb.q, nb.r);
              const grain = bank.clone('buildings/neutral/building_grain.gltf');
              grain.position.set(gp.x, nb.height - 0.02, gp.z);
              grain.rotation.y = (planted * Math.PI) / 3;
              grain.scale.setScalar(HEX_SCALE_XZ);
              group.add(grain);
              planted++;
            }
          }
        }

        onCompleted(site, bp);
        return true;
      }
      return false;
    },
    findNearestIncompleteSite(fromX, fromZ) {
      let best: ConstructionSite | null = null;
      let bestDistSq = Infinity;
      for (const s of sites) {
        if (s.completed) continue;
        const dx = s.x - fromX;
        const dz = s.z - fromZ;
        const dSq = dx * dx + dz * dz;
        if (dSq < bestDistSq) {
          bestDistSq = dSq;
          best = s;
        }
      }
      return best;
    },
    hasCompletedBarracks() {
      return sites.some((s) => s.completed && s.kind === 'barracks');
    },
    getBarracksSpawnPoint() {
      for (let i = sites.length - 1; i >= 0; i--) {
        const s = sites[i];
        if (s.completed && s.kind === 'barracks') {
          return new THREE.Vector3(s.x + 3.8, s.y, s.z + 3.2);
        }
      }
      return null;
    },
    getExtraLumberDropoffs() {
      return sites
        .filter((s) => s.completed && s.kind === 'lumbermill')
        .map((s) => new THREE.Vector3(s.x + 2.5, s.y, s.z + 2.5));
    },
    getSites() {
      return sites;
    },
    hitTestCompletedBuilding(wx, wz) {
      for (const s of sites) {
        if (!s.completed) continue;
        if (Math.hypot(s.x - wx, s.z - wz) < 4.2) return s.kind;
      }
      return null;
    },
    update(_dt) {
      // Gentle pulse on active construction site rings
      const t = performance.now() * 0.004;
      for (const s of sites) {
        if (!s.completed) {
          s.ringMesh.scale.setScalar(1.0 + Math.sin(t + s.id) * 0.04);
        }
      }
    },
  };
}
