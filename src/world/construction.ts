import * as THREE from 'three';
import { AssetBank } from './assets';
import type { EnemyBuilding, EnemyBuildingsManager } from './enemyBuildings';
import type { FogOfWarSystem } from './fogOfWar';
import { BUILDING_STATS, TOWER_LEVELS } from './gameRules';
import { HEX_R, HEX_SCALE_XZ, hexToWorld } from './mapData';
import type { AnimatedPart } from './propsAndBuildings';
import { PLAYER_TEAM, TEAM_INFO, type UnitTeam, teamAsset } from './teams';
import type { WorldMapData } from './worldMap';

export type BuildingKind = 'farm' | 'barracks' | 'archeryrange' | 'church' | 'smithy' | 'tower' | 'lumbermill';

export interface BuildingBlueprint {
  kind: BuildingKind;
  name: string;
  icon: string;
  asset: string; // See teamAsset
  scale: number;
  woodCost: number;
  stoneCost: number;
  maxHp: number;
  buildTimeSec: number; // For a lone builder
  visionRadius: number;
  foodBonus: number;
  desc: string;
}

export const BUILDING_BLUEPRINTS: Record<BuildingKind, BuildingBlueprint> = {
  farm: {
    kind: 'farm',
    name: 'Väderkvarn',
    icon: '🌾',
    asset: 'buildings/{team}/building_windmill_{team}.gltf',
    scale: 3.65,
    woodCost: 40,
    stoneCost: 0,
    maxHp: BUILDING_STATS.farm.maxHp,
    buildTimeSec: 8,
    visionRadius: 15,
    foodBonus: BUILDING_STATS.farm.foodBonus,
    desc: '+6 Mat',
  },
  barracks: {
    kind: 'barracks',
    name: 'Kasern',
    icon: '⚔️',
    asset: 'buildings/{team}/building_barracks_{team}.gltf',
    scale: 3.85,
    woodCost: 60,
    stoneCost: 30,
    maxHp: BUILDING_STATS.barracks.maxHp,
    buildTimeSec: 11,
    visionRadius: 18,
    foodBonus: BUILDING_STATS.barracks.foodBonus,
    desc: 'Tränar Riddare',
  },
  archeryrange: {
    kind: 'archeryrange',
    name: 'Skyttebana',
    icon: '🏹',
    asset: 'buildings/{team}/building_archeryrange_{team}.gltf',
    scale: 3.65,
    woodCost: 60,
    stoneCost: 0,
    maxHp: BUILDING_STATS.archeryrange.maxHp,
    buildTimeSec: 10,
    visionRadius: 18,
    foodBonus: BUILDING_STATS.archeryrange.foodBonus,
    desc: 'Tränar Bågskyttar',
  },
  church: {
    kind: 'church',
    name: 'Kyrka',
    icon: '⛪',
    asset: 'buildings/{team}/building_church_{team}.gltf',
    scale: 3.65,
    woodCost: 60,
    stoneCost: 60,
    maxHp: BUILDING_STATS.church.maxHp,
    buildTimeSec: 11,
    visionRadius: 18,
    foodBonus: BUILDING_STATS.church.foodBonus,
    desc: 'Tränar Präster',
  },
  smithy: {
    kind: 'smithy',
    name: 'Smedja',
    icon: '🔨',
    asset: 'buildings/{team}/building_blacksmith_{team}.gltf',
    scale: 3.65,
    woodCost: 80,
    stoneCost: 60,
    maxHp: BUILDING_STATS.smithy.maxHp,
    buildTimeSec: 12,
    visionRadius: 18,
    foodBonus: BUILDING_STATS.smithy.foodBonus,
    desc: 'Bygger Katapulter',
  },
  tower: {
    kind: 'tower',
    name: 'Vakttorn',
    icon: '🏰',
    asset: TOWER_LEVELS[0].asset,
    scale: 3.55,
    woodCost: 30,
    stoneCost: 20,
    maxHp: BUILDING_STATS.tower.maxHp,
    buildTimeSec: 7,
    visionRadius: TOWER_LEVELS[0].vision,
    foodBonus: BUILDING_STATS.tower.foodBonus,
    desc: 'Skjuter fiender, stor sikt',
  },
  lumbermill: {
    kind: 'lumbermill',
    name: 'Brädgård',
    icon: '🪓',
    asset: 'buildings/{team}/building_lumbermill_{team}.gltf',
    scale: 3.65,
    woodCost: 50,
    stoneCost: 0,
    maxHp: BUILDING_STATS.lumbermill.maxHp,
    buildTimeSec: 8.5,
    visionRadius: 15,
    foodBonus: BUILDING_STATS.lumbermill.foodBonus,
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
  destroyed: boolean;
  building: EnemyBuilding; // Hit points & combat state
  root: THREE.Group;
  scaffoldingMesh: THREE.Object3D;
  buildingMesh: THREE.Object3D;
  ringMesh: THREE.Mesh;
  hexKeys: string[]; // The ground it takes up, fields included
}

export interface ConstructionSystem {
  group: THREE.Group;
  isPlacing: () => boolean;
  getPlacingKind: () => BuildingKind | null;
  startPlacement: (kind: BuildingKind) => void;
  cancelPlacement: () => void;
  updateGhostAtWorld: (wx: number, wz: number, fogOfWar: FogOfWarSystem) => boolean;
  confirmPlacement: () => ConstructionSite | null;
  /** Where the building being placed stands now, or null when it isn't on the map. */
  getGhost: () => { x: number; y: number; z: number; valid: boolean } | null;
  /** Placement without the ghost UI, for the AI player. */
  canPlaceAt: (q: number, r: number) => boolean;
  placeAt: (kind: BuildingKind, q: number, r: number) => ConstructionSite | null;
  /** Call when a building has been destroyed; ignores buildings that aren't from this system. */
  handleDestroyed: (b: EnemyBuilding) => void;
  /** Call when a ruin has been cleared away: the ground can be built on again. */
  handleCleared: (b: EnemyBuilding) => void;
  advanceConstruction: (site: ConstructionSite, workDt: number) => boolean;
  findNearestIncompleteSite: (fromX: number, fromZ: number) => ConstructionSite | null;
  getExtraLumberDropoffs: () => THREE.Vector3[];
  getSites: () => readonly ConstructionSite[];
  update: (dt: number, fowQuery?: (x: number, z: number) => { explored: number; visible: number }) => void;
}

export function createConstructionSystem(
  team: UnitTeam,
  bank: AssetBank,
  map: WorldMapData,
  buildings: EnemyBuildingsManager,
  animatedParts: AnimatedPart[],
  isObstructed: (x: number, z: number) => boolean,
  isReachable: (x: number, z: number) => boolean,
  onCompleted: (site: ConstructionSite, bp: BuildingBlueprint) => void
): ConstructionSystem {
  const group = new THREE.Group();
  group.name = `${team}_Buildings_${map.id}`;

  const isPlayer = team === PLAYER_TEAM;
  const assetFor = (bp: BuildingBlueprint) => teamAsset(bp.asset, team);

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

  const canBuildOnHex = (q: number, r: number, fogOfWar?: FogOfWarSystem): boolean => {
    const cell = map.getHexCell(q, r);
    if (!cell) return false;
    if (cell.biome !== 'grass' && cell.biome !== 'earth_hill') return false;
    if (cell.level > 2.1) return false;
    const key = `${q},${r}`;
    if (occupiedHexKeys.has(key)) return false;

    // Must be inside explored territory
    if (fogOfWar?.isEnabled() && fogOfWar.getVisibilityAt(cell.cx, cell.cz).explored < 0.35) {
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

  const placeSite = (
    kind: BuildingKind,
    { q, r, x, y, z }: { q: number; r: number; x: number; y: number; z: number }
  ): ConstructionSite => {
    const bp = BUILDING_BLUEPRINTS[kind];
    occupiedHexKeys.add(`${q},${r}`);

    // The enemy's buildings stay hidden until the player has seen them
    const root = new THREE.Group();
    root.visible = isPlayer;
    group.add(root);

    const scaffoldingMesh = bank.clone('buildings/neutral/building_scaffolding.gltf');
    scaffoldingMesh.position.set(x, y - 0.08, z);
    scaffoldingMesh.scale.setScalar(HEX_SCALE_XZ * 0.92);
    root.add(scaffoldingMesh);

    const buildingMesh = bank.clone(assetFor(bp));
    buildingMesh.position.set(x, y - 3.6, z); // Rises smoothly out of ground as workers hammer!
    buildingMesh.rotation.y = 0.55;
    buildingMesh.scale.setScalar(bp.scale * 0.35);
    root.add(buildingMesh);

    const siteRing = new THREE.Mesh(
      new THREE.RingGeometry(2.2, 2.55, 6),
      new THREE.MeshBasicMaterial({
        color: new THREE.Color(isPlayer ? '#facc15' : TEAM_INFO[team].color),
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
    root.add(siteRing);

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
      destroyed: false,
      building: buildings.registerBuilding({
        team,
        name: isPlayer ? bp.name : `Fiendens ${bp.name}`,
        x,
        y,
        z,
        radius: 2.4,
        scale: bp.scale,
        maxHp: bp.maxHp,
        hidden: !isPlayer,
        mesh: buildingMesh,
      }),
      root,
      scaffoldingMesh,
      buildingMesh,
      ringMesh: siteRing,
      hexKeys: [`${q},${r}`],
    };
    sites.push(site);
    return site;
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
      ghostRoot = bank.clone(assetFor(bp));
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
      const site = placeSite(placingKind, ghostHex);
      clearGhost();
      return site;
    },
    getGhost() {
      if (!ghostRoot?.visible || !ghostHex) return null;
      return { x: ghostHex.x, y: ghostHex.y, z: ghostHex.z, valid: ghostValid };
    },
    canPlaceAt(q, r) {
      return canBuildOnHex(q, r);
    },
    placeAt(kind, q, r) {
      const cell = map.getHexCell(q, r);
      if (!cell || !canBuildOnHex(q, r)) return null;
      return placeSite(kind, { q, r, x: cell.cx, y: cell.height, z: cell.cz });
    },
    handleDestroyed(b) {
      const site = sites.find((s) => s.building === b);
      if (!site || site.destroyed) return;
      site.destroyed = true;
      site.root.remove(site.scaffoldingMesh, site.ringMesh);
    },
    handleCleared(b) {
      const index = sites.findIndex((s) => s.building === b);
      if (index < 0) return;
      const [site] = sites.splice(index, 1);
      group.remove(site.root);
      for (const key of site.hexKeys) occupiedHexKeys.delete(key);
    },
    advanceConstruction(site, workDt) {
      if (site.completed || site.destroyed) return true;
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
        site.root.remove(site.scaffoldingMesh, site.ringMesh);
        site.building.foodBonus = bp.foodBonus;
        site.building.isTower = site.kind === 'tower';
        site.building.towerLevel = 1;
        site.building.trains = BUILDING_STATS[site.kind].trains ?? [];

        // Special per-building completion touches!
        if (site.kind === 'farm') {
          const fan = site.buildingMesh.getObjectByName(`building_windmill_top_fan_${team}`);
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
              site.hexKeys.push(k);
              const gp = hexToWorld(nb.q, nb.r);
              const grain = bank.clone('buildings/neutral/building_grain.gltf');
              grain.position.set(gp.x, nb.height - 0.02, gp.z);
              grain.rotation.y = (planted * Math.PI) / 3;
              grain.scale.setScalar(HEX_SCALE_XZ);
              site.root.add(grain);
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
        if (s.completed || s.destroyed) continue;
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
    getExtraLumberDropoffs() {
      return sites
        .filter((s) => s.completed && !s.destroyed && s.kind === 'lumbermill')
        .map((s) => new THREE.Vector3(s.x + 2.5, s.y, s.z + 2.5));
    },
    getSites() {
      return sites;
    },
    update(_dt, fowQuery) {
      // Gentle pulse on active construction site rings
      const t = performance.now() * 0.004;
      for (const s of sites) {
        if (!s.root.visible && (!fowQuery || fowQuery(s.x, s.z).visible > 0.35)) {
          s.root.visible = true;
          s.building.hidden = false;
        }
        if (!s.completed) {
          s.ringMesh.scale.setScalar(1.0 + Math.sin(t + s.id) * 0.04);
        }
      }
    },
  };
}
