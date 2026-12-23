import * as THREE from 'three';
import { AssetBank, enhanceStylizedMaterial } from './assets';
import {
  BRIDGE_POS,
  BRIDGE_YAW,
  CITADEL_CENTER,
  CITADEL_GATE_SEG_INDEX,
  CITADEL_TOWERS,
  CITADEL_Y,
  FARM_CENTER,
  HALF_MAP,
  HEX_CELLS,
  HEX_R,
  HEX_SCALE_XZ,
  HEX_SCALE_Y,
  ISLAND_HEX,
  MAP_SIZE,
  OUTPOST_CENTER,
  OUTPOST_Y,
  RIVER_WATER_Y,
  VALLEY_Y,
  WATERFALL_TOP,
  WATER_Y,
  createRng,
  getTerrainHeight,
  getTerrainNormal,
  hexToWorld,
  isAreaClearForFoliage,
  registerExclusion,
  sampleRiver,
} from './mapData';
import type { SharedWorldUniforms } from './terrain';
import { EconomyNodesManager, createEconomyNodesManager } from './economyNodes';
import { BUILDING_STATS } from './gameRules';
import { EnemyBuilding, EnemyBuildingsManager, createEnemyBuildingsManager } from './enemyBuildings';
import { InteractiveTreeManager, createInteractiveTreeManager } from './treeManager';
import { StaticCollider, computeBuildingColliderRadius } from './worldMap';

export interface AnimatedPart {
  mesh: THREE.Object3D;
  axis: 'x' | 'y' | 'z';
  speed: number;
}

export interface TorchAnchor {
  pos: THREE.Vector3;
  isCampfire?: boolean;
  hasPointLight?: boolean;
}

export interface TreeTarget {
  x: number;
  y: number;
  z: number;
}

/** Footprint of a structure that is part of the map from the start. */
export interface BuildBlocker {
  x: number;
  z: number;
  r: number;
}

export interface WorldPropsResult {
  buildBlockers: BuildBlocker[];
  colliders: StaticCollider[];
  group: THREE.Group;
  mountainPinesGroup: THREE.Group;
  chimneyPositions: THREE.Vector3[];
  torchAnchors: TorchAnchor[];
  windowGlowMeshes: THREE.Mesh[];
  animatedParts: AnimatedPart[];
  treeTargets: TreeTarget[];
  treeManager: InteractiveTreeManager;
  economyNodes: EconomyNodesManager;
  enemyBuildings: EnemyBuildingsManager;
  lumberDropoffPos: THREE.Vector3;
  keepDropoffPos: THREE.Vector3;
  lumberMill?: EnemyBuilding; // Set where the starter lumber mill can be destroyed
  /** Set on maps where red is a full AI player instead of just an outpost. */
  redBase?: {
    lumberDropoffPos: THREE.Vector3;
    keepDropoffPos: THREE.Vector3;
    lumberMill?: EnemyBuilding;
  };
  foodCapacity: number; // Per team
}

export const REQUIRED_ASSETS: string[] = [
  // Blue Citadel & Valley Village
  'buildings/blue/building_castle_blue.gltf',
  'buildings/blue/building_tower_A_blue.gltf',
  'buildings/blue/building_tower_B_blue.gltf',
  'buildings/blue/building_tower_catapult_blue.gltf',
  'buildings/blue/building_barracks_blue.gltf',
  'buildings/blue/building_blacksmith_blue.gltf',
  'buildings/blue/building_church_blue.gltf',
  'buildings/blue/building_archeryrange_blue.gltf',
  'buildings/blue/building_home_A_blue.gltf',
  'buildings/blue/building_home_B_blue.gltf',
  'buildings/blue/building_lumbermill_blue.gltf',
  'buildings/blue/building_tavern_blue.gltf',
  'buildings/blue/building_market_blue.gltf',
  'buildings/blue/building_watermill_blue.gltf',
  'buildings/blue/building_windmill_blue.gltf',
  'buildings/blue/building_mine_blue.gltf',
  'buildings/blue/building_well_blue.gltf',
  // Red Outpost across the river
  'buildings/red/building_tower_A_red.gltf',
  'buildings/red/building_tower_base_red.gltf',
  'buildings/red/building_tower_catapult_red.gltf',
  'buildings/red/building_barracks_red.gltf',
  'buildings/red/building_blacksmith_red.gltf',
  'buildings/red/building_lumbermill_red.gltf',
  'buildings/red/building_home_A_red.gltf',
  // Neutral Walls, Bridges, Fences & Grain
  'buildings/neutral/wall_straight.gltf',
  'buildings/neutral/wall_straight_gate.gltf',
  'buildings/neutral/building_bridge_A.gltf',
  'buildings/neutral/fence_wood_straight.gltf',
  'buildings/neutral/fence_wood_straight_gate.gltf',
  'buildings/neutral/fence_stone_straight.gltf',
  'buildings/neutral/building_grain.gltf',
  'buildings/neutral/building_scaffolding.gltf',
  // Nature
  'decoration/nature/tree_single_A.gltf',
  'decoration/nature/tree_single_B.gltf',
  'decoration/nature/tree_single_A_cut.gltf',
  'decoration/nature/tree_single_B_cut.gltf',
  'decoration/nature/rock_single_A.gltf',
  'decoration/nature/rock_single_B.gltf',
  'decoration/nature/rock_single_C.gltf',
  'decoration/nature/rock_single_D.gltf',
  'decoration/nature/rock_single_E.gltf',
  'decoration/nature/waterlily_A.gltf',
  'decoration/nature/waterlily_B.gltf',
  'decoration/nature/waterplant_A.gltf',
  'decoration/nature/waterplant_B.gltf',
  // Props
  'decoration/props/flag_blue.gltf',
  'decoration/props/flag_red.gltf',
  'decoration/props/tent.gltf',
  'decoration/props/barrel.gltf',
  'decoration/props/crate_A_big.gltf',
  'decoration/props/resource_lumber.gltf',
  'decoration/props/resource_stone.gltf',
  'decoration/props/weaponrack.gltf',
  'decoration/props/wheelbarrow.gltf',
  'decoration/props/target.gltf',
];

function createWindowGlowMaterial(): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({
    color: new THREE.Color('#2b2016'),
    emissive: new THREE.Color('#ffaa38'),
    emissiveIntensity: 0.0,
    roughness: 0.3,
    metalness: 0.0,
    toneMapped: false,
  });
}

// Create soft, painterly stylized grass tuft geometry (3 wider crossed meadow blades)
function createGrassTuftGeometry(): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  let v = 0;

  const bladeAngles = [0, Math.PI / 3, (2 * Math.PI) / 3];
  for (const ang of bladeAngles) {
    const c = Math.cos(ang);
    const s = Math.sin(ang);
    const w = 0.19;
    const h = 0.38;
    const tipLean = 0.09;

    positions.push(-w * c, 0, -w * s);
    positions.push(w * c, 0, w * s);
    positions.push(tipLean * s, h, -tipLean * c);

    normals.push(0, 1, 0, 0, 1, 0, 0, 1, 0);
    indices.push(v, v + 1, v + 2);
    v += 3;
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geom.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geom.setIndex(indices);
  return geom;
}

export function buildWorldPropsAndBuildings(
  bank: AssetBank,
  sharedUniforms: SharedWorldUniforms
): WorldPropsResult {
  const group = new THREE.Group();
  group.name = 'WorldStructuresAndNature';

  const chimneyPositions: THREE.Vector3[] = [];
  const torchAnchors: TorchAnchor[] = [];
  const windowGlowMeshes: THREE.Mesh[] = [];
  const animatedParts: AnimatedPart[] = [];

  const windowMat = createWindowGlowMaterial();
  const windowGeom = new THREE.BoxGeometry(0.32, 0.52, 0.14);

  const addWindowGlow = (x: number, y: number, z: number, rotY = 0, sx = 1, sy = 1) => {
    const m = new THREE.Mesh(windowGeom, windowMat);
    m.position.set(x, y, z);
    m.rotation.y = rotY;
    m.scale.set(sx, sy, 1);
    m.castShadow = false;
    m.receiveShadow = false;
    group.add(m);
    windowGlowMeshes.push(m);
  };

  const buildBlockers: BuildBlocker[] = [];
  const colliders: StaticCollider[] = [];
  const placeModel = (
    relPath: string,
    x: number,
    z: number,
    scale: number | [number, number, number],
    rotY = 0,
    yOverride?: number,
    sink = 0.12,
    exclusionRadius = 0
  ): THREE.Group => {
    const obj = bank.clone(relPath);
    const y = (yOverride !== undefined ? yOverride : getTerrainHeight(x, z)) - sink;
    obj.position.set(x, y, z);
    const avgScale = Array.isArray(scale) ? (scale[0] + scale[2]) * 0.5 : scale;
    if (Array.isArray(scale)) {
      obj.scale.set(scale[0], scale[1], scale[2]);
    } else {
      obj.scale.setScalar(scale);
    }
    obj.rotation.y = rotY;
    group.add(obj);
    if (exclusionRadius > 0) {
      registerExclusion(x, z, exclusionRadius);
      if (relPath.startsWith('buildings/')) buildBlockers.push({ x, z, r: exclusionRadius });
    }
    const colR = computeBuildingColliderRadius(relPath, avgScale);
    if (colR > 0) colliders.push({ x, z, radius: colR });
    return obj;
  };

  // ==========================================================================
  // 1. CITADEL 360° TOWER-TO-TOWER CLIFF-EDGE WALLS (NW High Plateau)
  // ==========================================================================
  const towerCount = CITADEL_TOWERS.length;
  for (let i = 0; i < towerCount; i++) {
    const t = CITADEL_TOWERS[i];
    const isGateFlank = i === CITADEL_GATE_SEG_INDEX || i === (CITADEL_GATE_SEG_INDEX + 1) % towerCount;
    const isCatapult = i === 2 || i === 3; // Overlooking river & waterfall valley!

    const asset = isGateFlank
      ? 'buildings/blue/building_tower_B_blue.gltf'
      : isCatapult
        ? 'buildings/blue/building_tower_catapult_blue.gltf'
        : i % 2 === 0
          ? 'buildings/blue/building_tower_B_blue.gltf'
          : 'buildings/blue/building_tower_A_blue.gltf';

    // Face outward away from citadel center
    const outYaw = Math.atan2(t.x - CITADEL_CENTER.x, t.z - CITADEL_CENTER.z);
    const towerScale = isGateFlank ? 3.85 : isCatapult ? 3.65 : 3.55;
    placeModel(asset, t.x, t.z, towerScale, outYaw, CITADEL_Y, 0.25, 3.0);

    // Warm glowing arched-style rectangular window pane on tower upper face
    const nx = Math.sin(outYaw);
    const nz = Math.cos(outYaw);
    if (!isCatapult) {
      addWindowGlow(t.x + nx * 1.46, CITADEL_Y + 4.95, t.z + nz * 1.46, outYaw, 1.05, 1.35);
    }

    // Gatehouse flanking torches
    if (isGateFlank) {
      torchAnchors.push({
        pos: new THREE.Vector3(t.x + nx * 2.4, CITADEL_Y + 0.1, t.z + nz * 2.4),
        hasPointLight: true,
      });
    } else if (i === 1 || i === 6) {
      torchAnchors.push({
        pos: new THREE.Vector3(t.x - nx * 2.3, CITADEL_Y + 0.1, t.z - nz * 2.3),
        hasPointLight: false,
      });
    }

    // Span wall cleanly from tower i to tower (i + 1) % towerCount
    const next = CITADEL_TOWERS[(i + 1) % towerCount];
    const dx = next.x - t.x;
    const dz = next.z - t.z;
    const dist = Math.hypot(dx, dz);
    const midX = (t.x + next.x) * 0.5;
    const midZ = (t.z + next.z) * 0.5;
    // Local +X points along (dx, dz): ry = atan2(-dz, dx)
    const wallYaw = Math.atan2(-dz, dx);

    if (i === CITADEL_GATE_SEG_INDEX) {
      // Grand stone gatehouse spanning flush between the two flanking Tower B bastions
      const gateScaleX = (dist / 2.0) * 0.88;
      placeModel(
        'buildings/neutral/wall_straight_gate.gltf',
        midX,
        midZ,
        [gateScaleX, 3.65, 3.65],
        wallYaw + Math.PI, // Local +Z faces outward SE down the ramp!
        CITADEL_Y,
        0.12,
        2.5
      );
      // Subtle warm gate lantern under stone arch
      addWindowGlow(midX + 0.55, CITADEL_Y + 3.05, midZ + 0.55, wallYaw + Math.PI, 1.6, 0.7);
    } else {
      // Tile straight stone wall segments seamlessly from tower core to tower core
      const segs = Math.max(1, Math.round(dist / 6.2));
      const segLen = dist / segs;
      const segScaleX = (segLen / 2.0) * 1.06; // slight overlap so stone masonry seals into towers
      for (let s = 0; s < segs; s++) {
        const frac = (s + 0.5) / segs;
        const sx = t.x + dx * frac;
        const sz = t.z + dz * frac;
        placeModel(
          'buildings/neutral/wall_straight.gltf',
          sx,
          sz,
          [segScaleX, 3.6, 3.6],
          wallYaw + Math.PI,
          CITADEL_Y,
          0.22,
          2.0
        );
      }
    }
  }

  // ==========================================================================
  // 2. CITADEL KEEP & INNER COURTYARD (Alliance Blue)
  // ==========================================================================
  const keepYaw = Math.atan2(1, 1); // Face SE toward main gate & river valley
  const castle = placeModel('buildings/blue/building_castle_blue.gltf', -24.5, -20.0, 4.35, keepYaw, undefined, 0.15, 5.8);
  // Crisp rectangular glowing castle lancet windows aligned with keep masonry
  addWindowGlow(-22.15, CITADEL_Y + 4.15, -17.65, keepYaw, 1.15, 1.85);
  addWindowGlow(-22.55, CITADEL_Y + 9.45, -18.05, keepYaw, 1.05, 1.65);
  addWindowGlow(-26.35, CITADEL_Y + 6.35, -17.75, keepYaw - Math.PI * 0.5, 0.95, 1.45);
  addWindowGlow(-22.15, CITADEL_Y + 6.35, -22.05, keepYaw + Math.PI * 0.5, 0.95, 1.45);
  // Courtyard hero torchlight
  torchAnchors.push({ pos: new THREE.Vector3(-19.2, CITADEL_Y + 0.35, -14.8), hasPointLight: true });
  torchAnchors.push({ pos: new THREE.Vector3(-25.8, CITADEL_Y + 0.25, -12.6), hasPointLight: false });

  // Supporting Lordaeron Citadel Buildings
  placeModel('buildings/blue/building_barracks_blue.gltf', -14.0, -23.5, 3.7, -0.55, undefined, 0.14, 4.2);
  addWindowGlow(-15.35, CITADEL_Y + 2.35, -21.45, -0.55 + Math.PI, 1.15, 1.1);

  placeModel('buildings/blue/building_church_blue.gltf', -32.0, -24.0, 3.75, 0.85, undefined, 0.14, 3.8);
  addWindowGlow(-30.15, CITADEL_Y + 2.65, -22.55, 0.85, 0.95, 1.65);

  placeModel('buildings/blue/building_blacksmith_blue.gltf', -32.2, -13.0, 3.6, 1.25, undefined, 0.14, 3.8);
  chimneyPositions.push(new THREE.Vector3(-33.4, CITADEL_Y + 3.8, -12.4));
  torchAnchors.push({ pos: new THREE.Vector3(-29.4, CITADEL_Y + 0.1, -12.8), hasPointLight: true });

  placeModel('buildings/blue/building_archeryrange_blue.gltf', -23.0, -6.6, 3.5, 2.75, undefined, 0.14, 4.0);
  placeModel('buildings/blue/building_well_blue.gltf', -19.2, -12.2, 3.2, 0.4, undefined, 0.1, 1.8);
  placeModel('buildings/blue/building_home_A_blue.gltf', -10.5, -16.5, 3.5, -1.9, undefined, 0.14, 2.8);
  addWindowGlow(-11.65, CITADEL_Y + 1.55, -15.95, -1.9, 1.0, 1.0);

  // Citadel Courtyard Props & Flags
  placeModel('decoration/props/flag_blue.gltf', -19.8, -15.6, 4.4, 0.7, undefined, 0.05);
  placeModel('decoration/props/flag_blue.gltf', -21.6, -13.8, 4.4, 0.7, undefined, 0.05);
  placeModel('decoration/props/weaponrack.gltf', -17.5, -20.5, 3.8, 0.4, undefined, 0.05);
  placeModel('decoration/props/target.gltf', -20.2, -9.2, 3.8, -0.5, undefined, 0.05);
  placeModel('decoration/props/barrel.gltf', -29.8, -14.8, 3.8, 0.2, undefined, 0.05);
  placeModel('decoration/props/crate_A_big.gltf', -29.0, -15.3, 3.8, 0.6, undefined, 0.05);

  // ==========================================================================
  // 3. STONE BRIDGE SNAPPED 1:1 ONTO hex_river_crossing_A [1, 1]
  // ==========================================================================
  placeModel(
    'buildings/neutral/building_bridge_A.gltf',
    BRIDGE_POS.x,
    BRIDGE_POS.z,
    [HEX_SCALE_XZ, HEX_SCALE_Y, HEX_SCALE_XZ],
    BRIDGE_YAW,
    VALLEY_Y,
    0.0,
    4.6
  );
  // Bridgehead torches (warm glow reflecting on water at night!)
  const bDirX = Math.sin(BRIDGE_YAW);
  const bDirZ = Math.cos(BRIDGE_YAW);
  const bSideX = Math.cos(BRIDGE_YAW);
  const bSideZ = -Math.sin(BRIDGE_YAW);
  torchAnchors.push({
    pos: new THREE.Vector3(
      BRIDGE_POS.x - bDirX * 6.4 + bSideX * 2.7,
      getTerrainHeight(BRIDGE_POS.x - bDirX * 6.4 + bSideX * 2.7, BRIDGE_POS.z - bDirZ * 6.4 + bSideZ * 2.7),
      BRIDGE_POS.z - bDirZ * 6.4 + bSideZ * 2.7
    ),
    hasPointLight: true,
  });
  torchAnchors.push({
    pos: new THREE.Vector3(
      BRIDGE_POS.x + bDirX * 6.4 - bSideX * 2.7,
      getTerrainHeight(BRIDGE_POS.x + bDirX * 6.4 - bSideX * 2.7, BRIDGE_POS.z + bDirZ * 6.4 - bSideZ * 2.7),
      BRIDGE_POS.z + bDirZ * 6.4 - bSideZ * 2.7
    ),
    hasPointLight: true,
  });

  // ==========================================================================
  // 4. VALLEY RIVERSIDE VILLAGE & SW WINDMILL FARM (Alliance Blue)
  // ==========================================================================
  // Tavern near bridge & road fork
  const tavY = getTerrainHeight(-9.2, 8.8);
  placeModel('buildings/blue/building_tavern_blue.gltf', -9.2, 8.8, 3.7, 0.65, undefined, 0.14, 4.2);
  addWindowGlow(-7.85, tavY + 1.85, 10.0, 0.65, 1.2, 1.1);
  chimneyPositions.push(new THREE.Vector3(-10.1, tavY + 4.9, 8.2));
  torchAnchors.push({ pos: new THREE.Vector3(-6.4, tavY + 0.05, 9.8), hasPointLight: true });

  // Market stalls, Riverside homes & Alliance Lumber Mill (Brädgård) right by the West Grove!
  placeModel('buildings/blue/building_market_blue.gltf', -16.8, 7.6, 3.55, 0.35, undefined, 0.14, 4.2);
  const h1Y = getTerrainHeight(-14.2, 14.8);
  placeModel('buildings/blue/building_home_B_blue.gltf', -14.2, 14.8, 3.65, 1.05, undefined, 0.14, 3.4);
  addWindowGlow(-12.95, h1Y + 1.75, 15.45, 1.05, 1.0, 1.1);
  chimneyPositions.push(new THREE.Vector3(-14.6, h1Y + 4.5, 14.5));

  const lmDemoY = getTerrainHeight(-21.8, 16.2);
  placeModel('buildings/blue/building_lumbermill_blue.gltf', -21.8, 16.2, 3.5, -2.55, undefined, 0.14, 4.2);
  const lumberDropoffPos = new THREE.Vector3(-21.0, lmDemoY, 13.6);
  const keepDropoffPos = new THREE.Vector3(-12.5, tavY, 10.8);

  const economyNodes = createEconomyNodesManager(bank);
  group.add(economyNodes.group);
  const enemyBuildings = createEnemyBuildingsManager(bank);
  group.add(enemyBuildings.group);
  enemyBuildings.registerBuilding({
    team: 'blue',
    name: 'Slottet',
    x: -24.5,
    y: CITADEL_Y,
    z: -20.0,
    radius: 5.8,
    scale: 4.35,
    maxHp: BUILDING_STATS.keep.maxHp,
    isKeep: true,
    trains: BUILDING_STATS.keep.trains,
    mesh: castle,
  });
  // Demo quarry stones beside the West Grove & Gold Mine on SW Farm
  const demoStones: [number, number, number][] = [
    [-28.5, 6.2, 9.6],
    [-31.2, 8.2, 10.8],
    [-29.5, 9.8, 9.0],
  ];
  for (let i = 0; i < demoStones.length; i++) {
    const [sx, sz, sc] = demoStones[i];
    economyNodes.addStoneNode(sx, getTerrainHeight(sx, sz), sz, sc, i * 1.4, 120);
    registerExclusion(sx, sz, 2.8);
  }
  economyNodes.addGoldMine(-46.0, getTerrainHeight(-46.0, 41.0), 41.0, -43.2, 39.0, 1200);

  // Animated Watermill perched on the NW bank of river hex [2, 0]:
  // House (+Z) sits solidly on dry grass; wheel (-Z, lying in XY plane) dips straight into the blue stream
  // and spins around its Z-axle so the bottom paddles sweep downstream (NE -> SW)!
  const riverHexPos = hexToWorld(2, 0);
  const wmX = riverHexPos.x - 0.866 * 1.35;
  const wmZ = riverHexPos.z - 0.5 * 1.35;
  const wmYaw = Math.atan2(-0.866, -0.5); // +Z points NW onto dry grass; +X aligns with NE->SW flow!
  const watermill = placeModel(
    'buildings/blue/building_watermill_blue.gltf',
    wmX,
    wmZ,
    3.45,
    wmYaw,
    VALLEY_Y + 0.02,
    0.0,
    3.4
  );
  const wheelNode = watermill.getObjectByName('building_watermill_wheel_blue');
  if (wheelNode) {
    animatedParts.push({ mesh: wheelNode, axis: 'z', speed: 1.45 });
  }
  addWindowGlow(wmX - 0.4, VALLEY_Y + 1.65, wmZ - 0.4, wmYaw, 0.95, 1.0);

  // Charming island pines & rocks right on the green bay island [-4, 8] (classic KayKit touch!)
  const islPos = hexToWorld(ISLAND_HEX[0], ISLAND_HEX[1]);
  placeModel('decoration/nature/tree_single_B.gltf', islPos.x - 0.6, islPos.z - 0.5, 3.4, 0.4, VALLEY_Y, 0.08);
  placeModel('decoration/nature/tree_single_B.gltf', islPos.x + 0.9, islPos.z + 0.4, 2.7, 1.8, VALLEY_Y, 0.08);
  placeModel('decoration/nature/rock_single_C.gltf', islPos.x + 0.2, islPos.z + 1.1, 3.4, 0.7, VALLEY_Y, 0.05);

  // SW Farm Terrace — Spinning Windmill, Grain Fields, Farmhouse & Mine
  const windY = getTerrainHeight(FARM_CENTER.x - 1.5, FARM_CENTER.z - 1.0);
  const windmill = placeModel(
    'buildings/blue/building_windmill_blue.gltf',
    FARM_CENTER.x - 1.5,
    FARM_CENTER.z - 1.0,
    4.0,
    0.75,
    undefined,
    0.15,
    4.2
  );
  const fanNode = windmill.getObjectByName('building_windmill_top_fan_blue');
  if (fanNode) {
    animatedParts.push({ mesh: fanNode, axis: 'z', speed: 1.15 });
  }
  addWindowGlow(FARM_CENTER.x - 0.35, windY + 1.7, FARM_CENTER.z + 0.25, 0.75, 0.9, 1.0);

  placeModel('buildings/blue/building_home_A_blue.gltf', FARM_CENTER.x + 5.2, FARM_CENTER.z + 4.0, 3.6, -0.9, undefined, 0.14, 3.2);
  addWindowGlow(FARM_CENTER.x + 4.2, getTerrainHeight(FARM_CENTER.x + 5.2, FARM_CENTER.z + 4.0) + 1.5, FARM_CENTER.z + 3.4, -0.9, 0.9, 1.0);

  // Golden Grain Fields snapped 1:1 directly onto exact pointy-top hex tiles!
  const demoGrainHexes: [number, number][] = [
    [-13, 9],
    [-12, 9],
  ];
  for (let i = 0; i < demoGrainHexes.length; i++) {
    const gp = hexToWorld(demoGrainHexes[i][0], demoGrainHexes[i][1]);
    placeModel(
      'buildings/neutral/building_grain.gltf',
      gp.x,
      gp.z,
      HEX_SCALE_XZ,
      (i * Math.PI) / 3,
      undefined,
      0.02,
      2.6
    );
  }
  placeModel('decoration/props/wheelbarrow.gltf', FARM_CENTER.x + 2.0, FARM_CENTER.z + 3.2, 3.6, 1.2, undefined, 0.05);

  // Mine tucked into rocky hillside south-west of farm
  placeModel('buildings/blue/building_mine_blue.gltf', -46.0, 41.0, 4.1, 0.65, undefined, 0.2, 4.5);

  // ==========================================================================
  // 5. EASTERN OUTPOST ACROSS THE RIVER (Red Faction Garrison on SE Plateau)
  // ==========================================================================
  const outX = OUTPOST_CENTER.x;
  const outZ = OUTPOST_CENTER.z;

  // Outpost Palisade Ring (octagonal wooden defensive perimeter with gate facing WNW ramp)
  const palisadeCount = 10;
  const palisadeRad = 11.4;
  for (let i = 0; i < palisadeCount; i++) {
    const a = (i / palisadeCount) * Math.PI * 2;
    const px = outX + Math.cos(a) * palisadeRad;
    const pz = outZ + Math.sin(a) * palisadeRad;
    // Gate faces roughly WNW (angle ≈ PI + 0.42 rad ≈ 3.56 rad -> index 5 or 6)
    const isGate = i === 6;
    const isTower = i === 5 || i === 7 || i === 1;

    if (isTower) {
      const towerAsset =
        i === 5
          ? 'buildings/red/building_tower_A_red.gltf'
          : i === 7
            ? 'buildings/red/building_tower_base_red.gltf'
            : 'buildings/red/building_tower_catapult_red.gltf';
      const towerObj = placeModel(
        towerAsset,
        px,
        pz,
        3.55,
        Math.atan2(px - outX, pz - outZ),
        OUTPOST_Y,
        0.18,
        2.8
      );
      enemyBuildings.registerBuilding({
        name: 'Rött Utposttorn',
        x: px,
        y: OUTPOST_Y,
        z: pz,
        radius: 3.3,
        scale: 3.55,
        maxHp: 200,
        isTower: true,
        bountyGold: 45,
        mesh: towerObj,
      });
      if (i === 5) {
        addWindowGlow(px - 1.1, OUTPOST_Y + 4.4, pz - 0.75, Math.atan2(px - outX, pz - outZ), 0.95, 1.2);
      }
    }

    // Fence segment between i and i+1
    const na = ((i + 1) / palisadeCount) * Math.PI * 2;
    const nx = outX + Math.cos(na) * palisadeRad;
    const nz = outZ + Math.sin(na) * palisadeRad;
    const mx = (px + nx) * 0.5;
    const mz = (pz + nz) * 0.5;
    // Note: fence_wood_straight spans along local Z with X offset at -1.0!
    // Use radial orientation from center to place its perimeter cleanly on circle
    const midAngle = (a + na) * 0.5;
    const fenceYaw = Math.atan2(Math.sin(midAngle), Math.cos(midAngle));
    // Actually since fence_wood_straight has X ≈ -1.0 and Z ∈ [-0.58, 0.58], rotating by (PI - midAngle) puts it at radius + 1*scale!
    // Even simpler: compute tangent and place centered by offsetting local X
    const segLen = Math.hypot(nx - px, nz - pz);
    const fenceScale = Math.max(3.2, segLen / 1.15);
    const fenceObj = bank.clone(
      isGate ? 'buildings/neutral/fence_wood_straight_gate.gltf' : 'buildings/neutral/fence_wood_straight.gltf'
    );
    // Shift geometry pivot offset (+1.0 in local X) inside a wrapper group so it centers cleanly at (mx, mz)
    const wrapper = new THREE.Group();
    fenceObj.position.x = 1.0; // compensates min/max X = -1.0
    wrapper.add(fenceObj);
    wrapper.position.set(mx, OUTPOST_Y - 0.15, mz);
    wrapper.scale.set(3.8, 3.8, fenceScale * 1.04);
    wrapper.rotation.y = Math.atan2(nx - px, nz - pz);
    group.add(wrapper);
    registerExclusion(mx, mz, 1.8);
  }

  // Outpost Interior Structures (destructible!)
  const outBarracks = placeModel(
    'buildings/red/building_barracks_red.gltf',
    outX + 2.8,
    outZ - 2.6,
    3.75,
    -1.9,
    OUTPOST_Y,
    0.14,
    4.2
  );
  enemyBuildings.registerBuilding({
    name: 'Röd Kasern',
    x: outX + 2.8,
    y: OUTPOST_Y,
    z: outZ - 2.6,
    radius: 4.2,
    scale: 3.75,
    maxHp: 380,
    isKeep: true,
    bountyGold: 150,
    mesh: outBarracks,
  });
  addWindowGlow(outX + 0.85, OUTPOST_Y + 2.15, outZ - 1.75, -1.9, 1.1, 1.1);

  const outLm = placeModel(
    'buildings/red/building_lumbermill_red.gltf',
    outX - 1.8,
    outZ + 4.4,
    3.6,
    -2.5,
    OUTPOST_Y,
    0.14,
    3.8
  );
  enemyBuildings.registerBuilding({
    name: 'Röd Brädgård',
    x: outX - 1.8,
    y: OUTPOST_Y,
    z: outZ + 4.4,
    radius: 3.6,
    scale: 3.6,
    maxHp: 170,
    bountyGold: 40,
    mesh: outLm,
  });
  const outBs = placeModel(
    'buildings/red/building_blacksmith_red.gltf',
    outX + 4.4,
    outZ + 3.6,
    3.5,
    -1.2,
    OUTPOST_Y,
    0.14,
    3.6
  );
  enemyBuildings.registerBuilding({
    name: 'Röd Smedja',
    x: outX + 4.4,
    y: OUTPOST_Y,
    z: outZ + 3.6,
    radius: 3.5,
    scale: 3.5,
    maxHp: 180,
    bountyGold: 40,
    mesh: outBs,
  });
  chimneyPositions.push(new THREE.Vector3(outX + 5.1, OUTPOST_Y + 3.5, outZ + 4.2));

  placeModel('buildings/red/building_home_A_red.gltf', outX - 3.6, outZ - 4.5, 3.5, -0.4, OUTPOST_Y, 0.14, 3.0);
  addWindowGlow(outX - 2.95, OUTPOST_Y + 1.5, outZ - 3.65, -0.4, 0.95, 1.0);

  // Outpost Campfire, Tents, Lumber & Red Banners
  placeModel('decoration/props/tent.gltf', outX - 6.0, outZ + 2.0, 4.0, 0.6, OUTPOST_Y, 0.08, 2.0);
  placeModel('decoration/props/resource_lumber.gltf', outX - 4.2, outZ + 6.4, 4.2, 0.4, OUTPOST_Y, 0.08);
  placeModel('decoration/props/resource_stone.gltf', outX + 6.2, outZ - 0.5, 4.2, 1.1, OUTPOST_Y, 0.08);
  placeModel('decoration/props/flag_red.gltf', outX - 9.8, outZ - 4.2, 4.6, 0.3, OUTPOST_Y, 0.05);
  placeModel('decoration/props/flag_red.gltf', outX - 8.4, outZ - 7.8, 4.6, 0.3, OUTPOST_Y, 0.05);
  placeModel('decoration/props/weaponrack.gltf', outX + 0.5, outZ - 5.2, 3.8, -0.7, OUTPOST_Y, 0.05);

  // Central Outpost Campfire + Gate Torch
  torchAnchors.push({ pos: new THREE.Vector3(outX - 1.2, OUTPOST_Y + 0.08, outZ - 0.2), isCampfire: true, hasPointLight: true });
  chimneyPositions.push(new THREE.Vector3(outX - 1.2, OUTPOST_Y + 0.9, outZ - 0.2));
  torchAnchors.push({ pos: new THREE.Vector3(outX - 10.6, OUTPOST_Y + 0.1, outZ - 5.8), hasPointLight: true });

  // ==========================================================================
  // 6. STEPPED HEX MOUNTAIN PINES (Perches KayKit pines on green-capped stone mountain ledges!)
  // ==========================================================================
  const rng = createRng(202701);

  interface TreeTransform {
    x: number;
    y: number;
    z: number;
    sx: number;
    sy: number;
    sz: number;
    rotY: number;
    leanX: number;
    leanZ: number;
    color: THREE.Color;
  }

  const oakInstances: TreeTransform[] = [];
  const pineInstances: TreeTransform[] = [];
  const mountainPineInstances: TreeTransform[] = [];
  const placedTreeCoords: [number, number][] = [];
  const tmpNormal = new THREE.Vector3();

  // Populate green-capped stone mountain ledges (`stone_grass_peak`) with crisp alpine pines
  for (const cell of HEX_CELLS) {
    if (cell.biome !== 'stone_grass_peak') continue;
    if (Math.hypot(cell.cx - WATERFALL_TOP.x, cell.cz - WATERFALL_TOP.z) < 5.5) continue;
    if (rng() > 0.72) continue;
    const pinesOnLedge = rng() > 0.55 ? 2 : 1;
    for (let k = 0; k < pinesOnLedge; k++) {
      const ang = rng() * Math.PI * 2;
      const rad = pinesOnLedge === 1 ? rng() * HEX_R * 0.25 : HEX_R * 0.32;
      const px = cell.cx + Math.cos(ang + k * Math.PI) * rad;
      const pz = cell.cz + Math.sin(ang + k * Math.PI) * rad;
      const baseScale = 2.6 + rng() * 1.4;
      const tint = new THREE.Color('#ffffff').offsetHSL(0, 0, (rng() - 0.5) * 0.05);
      mountainPineInstances.push({
        x: px,
        y: cell.height - 0.1,
        z: pz,
        sx: baseScale,
        sy: baseScale * (0.95 + rng() * 0.22),
        sz: baseScale,
        rotY: rng() * Math.PI * 2,
        leanX: 0,
        leanZ: 0,
        color: tint,
      });
      placedTreeCoords.push([px, pz]);
    }
  }

  // ==========================================================================
  // 7. INSTANCED FOREST GROVES (Randomized Scale, Rotation, Color & Wind Sway)
  // ==========================================================================
  const groveCenters: { x: number; z: number; radius: number; count: number; pineBias: number }[] = [
    { x: 10, z: -40, radius: 12, count: 38, pineBias: 0.75 },   // North pass between Citadel & Waterfall
    { x: 40, z: -14, radius: 16, count: 54, pineBias: 0.65 },   // Eastern hillside woods
    { x: 46, z: 6, radius: 13, count: 38, pineBias: 0.55 },     // East of Outpost
    { x: 24, z: 42, radius: 16, count: 56, pineBias: 0.50 },    // Southeast valley forest
    { x: 2, z: 36, radius: 13, count: 40, pineBias: 0.45 },     // South riverbend woods
    { x: -30, z: 12, radius: 12, count: 36, pineBias: 0.42 },   // West meadow grove
    { x: -46, z: 12, radius: 11, count: 32, pineBias: 0.68 },   // Far west ridge
    { x: -46, z: -2, radius: 10, count: 26, pineBias: 0.60 },   // Citadel SW cliff base woods
    { x: -12, z: 50, radius: 11, count: 26, pineBias: 0.55 },   // South exit woods
  ];

  // Clean vibrant KayKit palette tint multipliers (keeps KayKit greens crisp & saturated)
  const treeTints = [
    new THREE.Color('#ffffff'),
    new THREE.Color('#f4ffea'),
    new THREE.Color('#e2f7e0'),
    new THREE.Color('#faf6dc'),
    new THREE.Color('#e8faec'),
  ];
  void treeTints;

  for (const grove of groveCenters) {
    let attempts = 0;
    let placed = 0;
    while (placed < grove.count && attempts < grove.count * 7) {
      attempts++;
      const angle = rng() * Math.PI * 2;
      const dist = Math.sqrt(rng()) * grove.radius;
      const tx = grove.x + Math.cos(angle) * dist;
      const tz = grove.z + Math.sin(angle) * dist;

      if (!isAreaClearForFoliage(tx, tz, 1.2)) continue;
      const ty = getTerrainHeight(tx, tz);
      if (ty < WATER_Y + 0.2) continue; // Flat meadow is only 0.45 above the water
      getTerrainNormal(tx, tz, tmpNormal);
      if (tmpNormal.y < 0.78) continue; // avoid sheer cliff faces

      // Minimum spacing between trees so trunks don't intersect awkwardly
      let tooClose = false;
      for (let k = 0; k < placedTreeCoords.length; k++) {
        const dx = tx - placedTreeCoords[k][0];
        const dz = tz - placedTreeCoords[k][1];
        if (dx * dx + dz * dz < 4.6) {
          tooClose = true;
          break;
        }
      }
      if (tooClose) continue;

      placedTreeCoords.push([tx, tz]);
      placed++;

      const baseScale = 2.7 + rng() * 1.65;
      const heightStretch = 0.92 + rng() * 0.24;
      // Keep pure crisp KayKit tree greens with only tiny clean brightness variance
      const tint = new THREE.Color('#ffffff');
      tint.offsetHSL(0, 0, (rng() - 0.5) * 0.06);

      const entry: TreeTransform = {
        x: tx,
        y: ty - 0.12,
        z: tz,
        sx: baseScale,
        sy: baseScale * heightStretch,
        sz: baseScale,
        rotY: rng() * Math.PI * 2,
        leanX: (rng() - 0.5) * 0.08,
        leanZ: (rng() - 0.5) * 0.08,
        color: tint,
      };

      if (rng() < grove.pineBias) {
        pineInstances.push(entry);
      } else {
        oakInstances.push(entry);
      }
    }
  }

  const buildInstancedTrees = (
    relPath: string,
    list: TreeTransform[],
    windAmp: number,
    targetGroup: THREE.Group = group
  ): THREE.InstancedMesh | null => {
    const asset = bank.getGeometryAndMaterial(relPath);
    if (!asset || list.length === 0) return null;

    const windMat = enhanceStylizedMaterial(asset.material, sharedUniforms, {
      windSway: true,
      windAmp,
      roughness: 0.78,
    });

    const inst = new THREE.InstancedMesh(asset.geometry, windMat, list.length);
    inst.castShadow = true;
    inst.receiveShadow = true;

    const dummy = new THREE.Object3D();
    for (let i = 0; i < list.length; i++) {
      const t = list[i];
      dummy.position.set(t.x, t.y, t.z);
      dummy.rotation.set(t.leanX, t.rotY, t.leanZ);
      dummy.scale.set(t.sx, t.sy, t.sz);
      dummy.updateMatrix();
      inst.setMatrixAt(i, dummy.matrix);
      inst.setColorAt(i, t.color);
    }
    inst.instanceMatrix.needsUpdate = true;
    if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
    targetGroup.add(inst);
    return inst;
  };

  const mountainPinesGroup = new THREE.Group();
  mountainPinesGroup.name = 'CustomMountainPines';
  group.add(mountainPinesGroup);

  const treeManager = createInteractiveTreeManager(bank);
  group.add(treeManager.group);

  const oakInst = buildInstancedTrees('decoration/nature/tree_single_A.gltf', oakInstances, 0.068, group);
  const pineInst = buildInstancedTrees('decoration/nature/tree_single_B.gltf', pineInstances, 0.055, group);
  if (oakInst) treeManager.registerInstancedTrees('oak', oakInst, oakInstances);
  if (pineInst) treeManager.registerInstancedTrees('pine', pineInst, pineInstances);

  buildInstancedTrees(
    'decoration/nature/tree_single_B.gltf',
    mountainPineInstances,
    0.055,
    mountainPinesGroup
  );

  // ==========================================================================
  // 8. INSTANCED ROCKS & RIVER BOULDERS (Waterfall Pool, Cliffs, Banks)
  // ==========================================================================
  const rockPaths = [
    'decoration/nature/rock_single_A.gltf',
    'decoration/nature/rock_single_B.gltf',
    'decoration/nature/rock_single_C.gltf',
    'decoration/nature/rock_single_D.gltf',
    'decoration/nature/rock_single_E.gltf',
  ];
  const rockBuckets: { x: number; y: number; z: number; s: number; rx: number; ry: number; rz: number }[][] =
    rockPaths.map(() => []);

  // Dramatic rocks near the NE mountain stream spring
  const heroRocks: [number, number, number, number][] = [
    [22.5, -24.5, 6.2, 0.4],
    [17.5, -23.5, 5.8, 1.7],
    [35.2, -19.8, 4.8, 0.9],
  ];
  for (let i = 0; i < heroRocks.length; i++) {
    const [rx, rz, sc, rot] = heroRocks[i];
    rockBuckets[i % rockBuckets.length].push({
      x: rx,
      y: getTerrainHeight(rx, rz) - 0.25,
      z: rz,
      s: sc,
      rx: 0,
      ry: rot,
      rz: 0,
    });
  }

  // Scatter clean boulders on hex terraces (never inside water/river/coast/road/citadel)
  for (const cell of HEX_CELLS) {
    if (
      cell.biome === 'water' ||
      cell.biome === 'river' ||
      cell.biome === 'coast' ||
      cell.biome === 'road' ||
      cell.biome === 'citadel' ||
      cell.biome === 'stone_cliff'
    ) {
      continue;
    }
    if (Math.hypot(cell.cx - BRIDGE_POS.x, cell.cz - BRIDGE_POS.z) < 7.0) continue;
    const isHill = cell.biome === 'earth_hill' || cell.biome === 'stone_grass_peak';
    if (!isHill || rng() > 0.24) continue;
    if (!isAreaClearForFoliage(cell.cx, cell.cz, 0.2)) continue;

    const bIdx = Math.floor(rng() * rockPaths.length);
    const ox = (rng() - 0.5) * HEX_R * 0.7;
    const oz = (rng() - 0.5) * HEX_R * 0.7;
    const scale = 2.6 + rng() * 3.0;
    rockBuckets[bIdx].push({
      x: cell.cx + ox,
      y: cell.height - 0.08,
      z: cell.cz + oz,
      s: scale,
      rx: 0,
      ry: rng() * Math.PI * 2,
      rz: 0,
    });
  }

  const rockDummy = new THREE.Object3D();
  for (let b = 0; b < rockPaths.length; b++) {
    const asset = bank.getGeometryAndMaterial(rockPaths[b]);
    const list = rockBuckets[b];
    if (!asset || list.length === 0) continue;
    const inst = new THREE.InstancedMesh(asset.geometry, asset.material, list.length);
    inst.castShadow = true;
    inst.receiveShadow = true;
    for (let i = 0; i < list.length; i++) {
      const r = list[i];
      rockDummy.position.set(r.x, r.y, r.z);
      rockDummy.rotation.set(r.rx, r.ry, r.rz);
      rockDummy.scale.set(r.s, r.s * (0.85 + (i % 3) * 0.15), r.s);
      rockDummy.updateMatrix();
      inst.setMatrixAt(i, rockDummy.matrix);
    }
    inst.instanceMatrix.needsUpdate = true;
    group.add(inst);
  }

  // ==========================================================================
  // 9. WATER LILIES ON OPEN WATER BAY HEXES
  // ==========================================================================
  const addBayLilies = (relPath: string, count: number, scaleMin: number, scaleMax: number) => {
    const asset = bank.getGeometryAndMaterial(relPath);
    if (!asset) return;
    const waterHexes = HEX_CELLS.filter((c) => c.biome === 'water');
    if (waterHexes.length === 0) return;
    const coords: [number, number, number, number, number][] = [];
    for (let i = 0; i < count; i++) {
      const c = waterHexes[Math.floor(rng() * waterHexes.length)];
      const ox = (rng() - 0.5) * HEX_R * 1.1;
      const oz = (rng() - 0.5) * HEX_R * 1.1;
      coords.push([c.cx + ox, WATER_Y + 0.04, c.cz + oz, scaleMin + rng() * (scaleMax - scaleMin), rng() * Math.PI * 2]);
    }
    const inst = new THREE.InstancedMesh(asset.geometry, asset.material, coords.length);
    inst.receiveShadow = true;
    for (let i = 0; i < coords.length; i++) {
      const [x, y, z, s, rot] = coords[i];
      rockDummy.position.set(x, y, z);
      rockDummy.rotation.set(0, rot, 0);
      rockDummy.scale.setScalar(s);
      rockDummy.updateMatrix();
      inst.setMatrixAt(i, rockDummy.matrix);
    }
    inst.instanceMatrix.needsUpdate = true;
    group.add(inst);
  };

  addBayLilies('decoration/nature/waterlily_A.gltf', 24, 3.0, 4.4);
  addBayLilies('decoration/nature/waterlily_B.gltf', 18, 2.8, 4.2);
  void RIVER_WATER_Y;
  void sampleRiver;

  // Keep meadow terrain clean and crisp (KayKit aesthetic) without spiky blade clutter
  // Wind sway remains active on all forest groves and shoreline reeds.
  void createGrassTuftGeometry;

  const treeTargets: TreeTarget[] = [
    ...oakInstances.map((t) => ({ x: t.x, y: t.y, z: t.z })),
    ...pineInstances.map((t) => ({ x: t.x, y: t.y, z: t.z })),
  ];

  return {
    buildBlockers,
    colliders,
    group,
    mountainPinesGroup,
    chimneyPositions,
    torchAnchors,
    windowGlowMeshes,
    animatedParts,
    treeTargets,
    treeManager,
    economyNodes,
    enemyBuildings,
    lumberDropoffPos,
    keepDropoffPos,
    foodCapacity: 12,
  };
}
