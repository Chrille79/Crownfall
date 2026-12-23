import * as THREE from 'three/webgpu';
import { AssetBank, enhanceStylizedMaterial } from './assets';
import { BUILDING_BLUEPRINTS } from './construction';
import { createEconomyNodesManager } from './economyNodes';
import { EnemyBuilding, createEnemyBuildingsManager } from './enemyBuildings';
import {
  BUILDING_STATS,
  GOLD_PER_MINE,
  MAP_BUILDINGS,
  MINE_MODELS,
  STARTING_FOOD_CAPACITY,
  MAP_TOWER_LEVEL,
  STONE_PER_DEPOSIT,
  TOWER_LEVELS,
  mapBuildingName,
} from './gameRules';
import { createRng } from './mapData';
import { addMapDecor, buildTrees, TreeInstance } from './mapDecor';
import type { MapFile } from './mapFile';
import type { AnimatedPart, BuildBlocker, TorchAnchor, WorldPropsResult } from './propsAndBuildings';
import { TEAMS, type UnitTeam, teamAsset } from './teams';
import type { SharedWorldUniforms } from './terrain';
import { createInteractiveTreeManager } from './treeManager';
import { CATAPULT_MODEL, CATAPULT_STONE } from './units/catapult';
import { StaticCollider, WorldMapData, computeBuildingColliderRadius } from './worldMap';

/** Everything a team can own, from the start or by building it. */
export const teamModels = (team: UnitTeam): string[] => [
  ...[...Object.values(MAP_BUILDINGS), ...Object.values(BUILDING_BLUEPRINTS), ...TOWER_LEVELS].map((b) => teamAsset(b.asset, team)),
  MINE_MODELS[team].asset,
  teamAsset(CATAPULT_MODEL, team),
  CATAPULT_STONE,
];

export function modelsInMapFile(file: MapFile): string[] {
  const teams = TEAMS.filter((t) => file.buildings.some((b) => b.team === t) || file.goldMines.some((m) => m.owner === t));
  return [...teams.flatMap(teamModels), MINE_MODELS.neutral.asset, ...file.props.map((p) => p.model)];
}

/** Puts everything in a map file on the ground, for any map. */
export function buildMapProps(
  bank: AssetBank,
  map: WorldMapData,
  file: MapFile,
  sharedUniforms: SharedWorldUniforms
): WorldPropsResult {
  const group = new THREE.Group();
  group.name = `Props_${map.id}`;

  const chimneyPositions: THREE.Vector3[] = [];
  const windowGlowMeshes: THREE.Mesh[] = [];
  const animatedParts: AnimatedPart[] = [];
  const buildBlockers: BuildBlocker[] = [];
  const colliders: StaticCollider[] = [];
  const clearings: BuildBlocker[] = file.clearings.map(([x, z, r]) => ({ x, z, r }));
  for (const w of map.workerSpawns) clearings.push({ x: w.x, z: w.z, r: 4.0 });

  const economyNodes = createEconomyNodesManager(bank);
  group.add(economyNodes.group);
  const enemyBuildings = createEnemyBuildingsManager(bank);
  group.add(enemyBuildings.group);

  const placeModel = (asset: string, x: number, z: number, scale: number, yaw: number, clearance: number, sink = 0.14) => {
    const obj = bank.clone(asset);
    const y = map.getTerrainHeight(x, z);
    obj.position.set(x, y - sink, z);
    obj.rotation.y = yaw;
    obj.scale.setScalar(scale);
    group.add(obj);
    if (clearance > 0) {
      clearings.push({ x, z, r: clearance });
      if (asset.startsWith('buildings/')) buildBlockers.push({ x, z, r: clearance });
    }
    const radius = computeBuildingColliderRadius(asset, scale);
    if (radius > 0) colliders.push({ x, z, radius });
    return { obj, y };
  };

  // Buildings
  const windowMat = new THREE.MeshStandardMaterial({
    name: 'window_glow',
    color: new THREE.Color('#2b2016'),
    emissive: new THREE.Color('#ffaa38'),
    emissiveIntensity: 0,
    roughness: 0.3,
    toneMapped: false,
  });
  type Placed = { building: EnemyBuilding; dropoff: THREE.Vector3 };
  const keeps: Partial<Record<UnitTeam, Placed>> = {};
  const lumberMills: Partial<Record<UnitTeam, Placed>> = {};
  for (const { kind, team, x, z, yaw, dropoff } of file.buildings) {
    const rules = MAP_BUILDINGS[kind];
    const stats = BUILDING_STATS[kind];
    const { obj, y } = placeModel(teamAsset(rules.asset, team), x, z, rules.scale, yaw, rules.clearance);
    const building = enemyBuildings.registerBuilding({
      team,
      name: mapBuildingName(kind, team),
      x,
      y,
      z,
      radius: rules.radius,
      scale: rules.scale,
      maxHp: kind === 'tower' ? TOWER_LEVELS[MAP_TOWER_LEVEL - 1].maxHp : stats.maxHp,
      isKeep: kind === 'keep',
      isTower: kind === 'tower',
      bountyGold: rules.bountyGold,
      foodBonus: stats.foodBonus,
      trains: stats.trains,
      mesh: obj,
    });
    const inFront = (dist: number, height: number) =>
      new THREE.Vector3(x + Math.sin(yaw) * dist, y + height, z + Math.cos(yaw) * dist);
    const placed: Placed = {
      building,
      dropoff: dropoff ? new THREE.Vector3(dropoff[0], y, dropoff[1]) : inFront(rules.radius + 0.6, 0),
    };
    if (kind === 'lumbermill') lumberMills[team] = placed;
    if (kind === 'keep') {
      keeps[team] = placed;
      const pane = new THREE.Mesh(new THREE.BoxGeometry(1.1, 1.7, 0.14), windowMat);
      pane.position.copy(inFront(3.25, 4.0));
      pane.rotation.y = yaw;
      pane.visible = false;
      group.add(pane);
      windowGlowMeshes.push(pane);
      chimneyPositions.push(inFront(-2.83, 8.5));
    }
    const fan = obj.getObjectByName(`building_windmill_top_fan_${team}`);
    if (fan) animatedParts.push({ mesh: fan, axis: 'z', speed: 1.5 });
  }

  // Resources
  for (const { owner, x, z, yaw, entrance } of file.goldMines) {
    const model = MINE_MODELS[owner];
    const { y } = placeModel(model.asset, x, z, model.scale, yaw, model.clearance);
    economyNodes.addGoldMine(x, y, z, entrance[0], entrance[1], GOLD_PER_MINE);
  }
  for (const { x, z, size, yaw } of file.stones) {
    economyNodes.addStoneNode(x, map.getTerrainHeight(x, z), z, size, yaw, STONE_PER_DEPOSIT);
    clearings.push({ x, z, r: 2.9 });
  }

  // Scenery
  for (const { model, x, z, scale, yaw, clearance = 0, sink } of file.props) {
    const { obj } = placeModel(model, x, z, scale, yaw, clearance, sink);
    if (!model.includes('/flag_')) continue;
    obj.traverse((o) => {
      const mesh = o as THREE.Mesh;
      const mat = mesh.material as THREE.MeshStandardMaterial | undefined;
      if (!mesh.isMesh || !mat?.isMeshStandardMaterial) return;
      mesh.material = enhanceStylizedMaterial(mat, sharedUniforms, { windSway: true, windAmp: 0.09, roughness: 0.68 });
      mesh.material.name = 'flag';
    });
  }
  const torchAnchors: TorchAnchor[] = file.torches.map(({ x, z, light, campfire }) => ({
    pos: new THREE.Vector3(x, map.getTerrainHeight(x, z) + 0.1, z),
    hasPointLight: light,
    isCampfire: campfire,
  }));

  // Trees: the file has position and size, the rest is variation that follows from the position
  const treeManager = createInteractiveTreeManager(bank);
  group.add(treeManager.group);
  const growTree = ([x, z, size]: [number, number, number]): TreeInstance => {
    const rng = createRng(Math.round(x * 100) * 73856093 + Math.round(z * 100) * 19349663);
    return {
      x,
      y: map.getTerrainHeight(x, z) - 0.12,
      z,
      sx: size,
      sy: size * (0.92 + rng() * 0.24),
      sz: size,
      rotY: rng() * Math.PI * 2,
      leanX: (rng() - 0.5) * 0.07,
      leanZ: (rng() - 0.5) * 0.07,
      color: new THREE.Color('#ffffff').offsetHSL(0, 0, (rng() - 0.5) * 0.06),
    };
  };
  const oaks = file.trees.oak.map(growTree);
  const pines = file.trees.pine.map(growTree);
  const oakInst = buildTrees(bank, sharedUniforms, 'oak', oaks, group);
  const pineInst = buildTrees(bank, sharedUniforms, 'pine', pines, group);
  if (oakInst) treeManager.registerInstancedTrees('oak', oakInst, oaks);
  if (pineInst) treeManager.registerInstancedTrees('pine', pineInst, pines);

  const mountainPinesGroup = new THREE.Group();
  mountainPinesGroup.name = `MountainPines_${map.id}`;
  group.add(mountainPinesGroup);
  addMapDecor(bank, map, file, sharedUniforms, clearings, group, mountainPinesGroup);

  const bases: WorldPropsResult['bases'] = {};
  for (const team of TEAMS) {
    const keep = keeps[team];
    if (!keep) continue;
    const mill = lumberMills[team];
    bases[team] = { keepDropoffPos: keep.dropoff, lumberDropoffPos: (mill ?? keep).dropoff, lumberMill: mill?.building };
  }
  return {
    buildBlockers,
    colliders,
    group,
    mountainPinesGroup,
    chimneyPositions,
    torchAnchors,
    windowGlowMeshes,
    animatedParts,
    treeTargets: [...oaks, ...pines].map(({ x, y, z }) => ({ x, y, z })),
    treeManager,
    economyNodes,
    enemyBuildings,
    bases,
    foodCapacity: STARTING_FOOD_CAPACITY,
  };
}
