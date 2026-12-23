import * as THREE from 'three/webgpu';
import { mrt, normalView, output, pass } from 'three/tsl';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { createRTSCamera } from '../controls/rtsCamera';
import { MAP_FILES } from '../maps';
import { createAssetBank } from '../world/assets';
import { buildAtmosphere } from '../world/atmosphere';
import { MAP_BUILDINGS, MINE_MODELS } from '../world/gameRules';
import { HEX_R, hexToWorld, worldToHex } from '../world/mapData';
import { type AxialCoord, createMapFromFile } from '../world/mapFile';
import { buildMapProps, teamModels } from '../world/mapProps';
import { TEAMS, type UnitTeam, teamAsset } from '../world/teams';
import { REQUIRED_ASSETS, type WorldPropsResult } from '../world/propsAndBuildings';
import { buildTerrain } from '../world/terrain';
import { createSharedWorldUniforms } from '../world/tslShaders';
import { KAYKIT_WATER_ASSETS, buildWaterSystem } from '../world/water';
import type { WorldMapData } from '../world/worldMap';
import { type Item, type MapState, itemRadius, stateToFile } from './mapDoc';

const MARKER_COLORS: Record<UnitTeam, string> = { blue: '#3b82f6', red: '#ef4444', green: '#22c55e', yellow: '#eab308' };
const MAX_OUTLINED_HEXES = 1200;

export type Outline = { hexes: AxialCoord[]; color: string };

export interface EditorScene {
  /** Redraws what differs from the last state shown. `quick` leaves the things on the ground for later. */
  show: (state: MapState, quick?: boolean) => void;
  frameMap: () => void;
  getMap: () => WorldMapData;
  getProps: () => WorldPropsResult;
  pickGround: (e: PointerEvent) => { x: number; z: number; hex: AxialCoord } | null;
  pickItem: (e: PointerEvent) => Item | null;
  setOutlines: (outlines: Outline[]) => void;
  setSelected: (items: Item[]) => void;
  setGhosts: (items: Item[]) => void;
  lookAt: (x: number, z: number, distance?: number) => void;
  getView: () => { target: [number, number, number]; distance: number; yaw: number; pitch: number };
}

/**
 * The map builders make new instanced meshes every time, and three.js compiles a new shader for each
 * one: up to a second for every brush stroke. The pool keeps the first mesh of every name and only
 * replaces what is in it.
 */
function createInstancePool() {
  const group = new THREE.Group();
  const kept = new Map<string, THREE.InstancedMesh>();
  const materials = new Map<string, THREE.Material>();
  const hidden = new THREE.Matrix4().makeScale(0, 0, 0);
  const matrix = new THREE.Matrix4();
  const color = new THREE.Color();

  const fill = (from: THREE.Mesh) => {
    const inst = from as THREE.InstancedMesh;
    const count = inst.isInstancedMesh ? inst.count : 1;
    let mesh = kept.get(from.name);
    if (!mesh || mesh.count < count) {
      if (mesh) {
        group.remove(mesh);
        mesh.dispose();
      }
      // With room to grow. The number drawn never changes, since the shader is made for it
      mesh = new THREE.InstancedMesh(from.geometry, from.material, Math.ceil(count * 1.4) + 32);
      if (inst.instanceColor) mesh.setColorAt(0, color);
      mesh.castShadow = from.castShadow;
      mesh.receiveShadow = from.receiveShadow;
      mesh.frustumCulled = false;
      kept.set(from.name, mesh);
      group.add(mesh);
    }
    for (let i = 0; i < mesh.count; i++) {
      if (i >= count) matrix.copy(hidden);
      else if (inst.isInstancedMesh) inst.getMatrixAt(i, matrix);
      else matrix.compose(from.position, from.quaternion, from.scale);
      mesh.setMatrixAt(i, matrix);
      if (i < count && inst.instanceColor) {
        inst.getColorAt(i, color);
        mesh.setColorAt(i, color);
      }
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.boundingSphere = null; // Picking measures it again
    mesh.visible = true;
  };

  return {
    group,
    /** Moves the instances in `built` over here, and lets its named materials share one copy. */
    take(built: THREE.Group) {
      for (const mesh of kept.values()) mesh.visible = false;
      const moved: THREE.Mesh[] = [];
      built.traverse((o) => {
        const mesh = o as THREE.Mesh;
        if (!mesh.isMesh) return;
        if ((mesh as THREE.InstancedMesh).isInstancedMesh || mesh.name.startsWith('tiles/')) return void moved.push(mesh);
        const material = mesh.material as THREE.Material;
        if (!material.name) return;
        const first = materials.get(material.name);
        if (first) mesh.material = first;
        else materials.set(material.name, material);
      });
      for (const mesh of moved) {
        fill(mesh);
        mesh.removeFromParent();
      }
    },
  };
}

export async function createEditorScene(
  canvas: HTMLCanvasElement,
  extraModels: string[],
  onProgress: (loaded: number, total: number) => void
): Promise<EditorScene> {
  const renderer = new THREE.WebGPURenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.NeutralToneMapping;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  await renderer.init();

  const scene = new THREE.Scene();
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environmentIntensity = 0.14;
  pmrem.dispose();

  const camera = new THREE.PerspectiveCamera(44, window.innerWidth / window.innerHeight, 0.5, 1250);
  const rtsCamera = createRTSCamera(camera, canvas, () => false); // Left-drag is for the tools
  const uniforms = createSharedWorldUniforms();
  uniforms.uFogOfWarEnabled.value = 0;
  const atmosphere = buildAtmosphere(scene, uniforms, renderer);
  const bank = createAssetBank(uniforms);
  await bank.loadAll(
    [
      ...REQUIRED_ASSETS,
      ...TEAMS.flatMap(teamModels),
      ...KAYKIT_WATER_ASSETS,
      ...MAP_FILES.flatMap((f) => f.props.map((p) => p.model)),
      ...extraModels,
    ],
    onProgress
  );

  // ---------------------------------------------------------------- The map itself
  let shown: MapState | null = null; // What the ground shows
  let shownProps: MapState | null = null; // What stands on it
  let map!: WorldMapData;
  let terrain: ReturnType<typeof buildTerrain> | null = null;
  let props: WorldPropsResult | null = null;
  const markers = new THREE.Group();
  scene.add(markers);

  const groundPool = createInstancePool();
  const thingPool = createInstancePool();
  scene.add(groundPool.group, thingPool.group);
  let terrainMaterial: THREE.Material | null = null;

  const buildGround = (state: MapState) => {
    map = createMapFromFile(stateToFile(state));
    if (terrain) {
      scene.remove(terrain.group);
      terrain.terrainMesh.geometry.dispose();
    }
    terrain = buildTerrain(uniforms, map);
    terrainMaterial ??= terrain.terrainMesh.material as THREE.Material;
    terrain.terrainMesh.material = terrainMaterial;
    scene.add(terrain.group);
    // Beach and road tiles
    groundPool.take(buildWaterSystem(bank, uniforms, map).group);
    shown = state;
  };

  const buildThings = (state: MapState) => {
    if (props) scene.remove(props.group);
    props = buildMapProps(bank, map, stateToFile(state), uniforms);
    thingPool.take(props.group);
    scene.add(props.group);
    markers.clear();
    for (const item of state.items) if (item.kind === 'units' || item.kind === 'torches') markers.add(modelOf(item));
    shownProps = state;
  };

  // ---------------------------------------------------------------- Models for single items
  const markerMaterials = new Map<string, THREE.Material>();
  const markerMat = (color: string) => {
    let mat = markerMaterials.get(color);
    if (!mat) markerMaterials.set(color, (mat = new THREE.MeshStandardMaterial({ color, roughness: 0.6 })));
    return mat;
  };
  const bodyGeom = new THREE.CapsuleGeometry(0.55, 1.1, 4, 10).translate(0, 1.1, 0);
  const noseGeom = new THREE.ConeGeometry(0.3, 0.9, 8).rotateX(Math.PI / 2).translate(0, 1.2, 0.9);
  const hatGeom = new THREE.SphereGeometry(0.42, 10, 8).translate(0, 2.35, 0);
  const postGeom = new THREE.CylinderGeometry(0.12, 0.16, 1.9, 6).translate(0, 0.95, 0);
  const flameGeom = new THREE.ConeGeometry(0.4, 0.9, 8);
  const HAT_COLORS: Record<string, string> = {
    wood: '#8b5a2b',
    stone: '#9ca3af',
    gold: '#facc15',
    knight: '#e5e7eb',
    archer: '#22c55e',
  };

  function modelOf(item: Item): THREE.Object3D {
    const fromBank = (asset: string, scale: number, sink = 0.14) => {
      const obj = bank.clone(asset);
      obj.scale.setScalar(scale);
      return { obj, sink };
    };
    let obj: THREE.Object3D;
    let sink = 0;
    let yaw = 0;
    if (item.kind === 'buildings') {
      const rules = MAP_BUILDINGS[item.data.kind];
      ({ obj, sink } = fromBank(teamAsset(rules.asset, item.data.team), rules.scale));
      yaw = item.data.yaw;
    } else if (item.kind === 'goldMines') {
      const model = MINE_MODELS[item.data.owner];
      ({ obj, sink } = fromBank(model.asset, model.scale));
      yaw = item.data.yaw;
    } else if (item.kind === 'stones') {
      ({ obj, sink } = fromBank('decoration/nature/rock_single_C.gltf', item.data.size));
      yaw = item.data.yaw;
    } else if (item.kind === 'props') {
      ({ obj, sink } = fromBank(item.data.model, item.data.scale, item.data.sink));
      yaw = item.data.yaw;
    } else if (item.kind === 'units') {
      const job = item.data.type === 'worker' ? (item.data.role ?? 'wood') : item.data.type;
      const team = markerMat(MARKER_COLORS[item.data.team]);
      obj = new THREE.Group().add(
        new THREE.Mesh(bodyGeom, team),
        new THREE.Mesh(noseGeom, team),
        new THREE.Mesh(hatGeom, markerMat(HAT_COLORS[job] ?? '#ffffff'))
      );
      yaw = item.data.yaw;
    } else {
      const flame = new THREE.Mesh(flameGeom, markerMat('#fb923c'));
      flame.position.y = item.data.campfire ? 0.5 : 2.2;
      obj = new THREE.Group().add(flame);
      if (!item.data.campfire) obj.add(new THREE.Mesh(postGeom, markerMat('#3f3f46')));
    }
    obj.position.set(item.data.x, map.getTerrainHeight(item.data.x, item.data.z) - sink, item.data.z);
    obj.rotation.y = yaw;
    return obj;
  }

  // ---------------------------------------------------------------- Outlines, rings and previews
  const outlinePos = new THREE.BufferAttribute(new Float32Array(MAX_OUTLINED_HEXES * 12 * 3), 3);
  const outlineCol = new THREE.BufferAttribute(new Float32Array(MAX_OUTLINED_HEXES * 12 * 3), 3);
  outlinePos.setUsage(THREE.DynamicDrawUsage);
  outlineCol.setUsage(THREE.DynamicDrawUsage);
  const outlineGeom = new THREE.BufferGeometry();
  outlineGeom.setAttribute('position', outlinePos);
  outlineGeom.setAttribute('color', outlineCol);
  const outlineMesh = new THREE.LineSegments(
    outlineGeom,
    new THREE.LineBasicMaterial({ vertexColors: true, depthTest: false, transparent: true, fog: false })
  );
  outlineMesh.frustumCulled = false;
  outlineMesh.renderOrder = 10;
  outlineMesh.visible = false;
  scene.add(outlineMesh);

  const ringGeom = new THREE.RingGeometry(0.9, 1, 48).rotateX(-Math.PI / 2);
  const ringMats = ['#fde047', '#a3a3a3', '#fb923c'].map(
    (color) => new THREE.MeshBasicMaterial({ color, depthTest: false, transparent: true, fog: false })
  );
  const rings = new THREE.Group();
  const ghosts = new THREE.Group();
  scene.add(rings, ghosts);
  const addRing = (parent: THREE.Group, x: number, z: number, radius: number, mat: THREE.Material) => {
    const ring = new THREE.Mesh(ringGeom, mat);
    ring.position.set(x, map.getTerrainHeight(x, z) + 0.2, z);
    ring.scale.setScalar(radius);
    ring.renderOrder = 11;
    parent.add(ring);
  };
  const ringItems = (parent: THREE.Group, items: Item[]) =>
    items.forEach((item, i) => {
      addRing(parent, item.data.x, item.data.z, itemRadius(item) + 0.6, ringMats[i === 0 ? 0 : 1]);
      // Where workers go in
      if (item.kind === 'goldMines') addRing(parent, ...item.data.entrance, 0.9, ringMats[2]);
    });

  // ---------------------------------------------------------------- Picking
  const raycaster = new THREE.Raycaster();
  const pointer = new THREE.Vector2();
  const aim = (e: PointerEvent) => {
    const rect = canvas.getBoundingClientRect();
    pointer.set(((e.clientX - rect.left) / rect.width) * 2 - 1, 1 - ((e.clientY - rect.top) / rect.height) * 2);
    raycaster.setFromCamera(pointer, camera);
  };

  window.addEventListener('resize', () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
  });

  // The game's materials are written for this kind of pass and come out black without it
  const postProcessing = new THREE.PostProcessing(renderer);
  const scenePass = pass(scene, camera);
  scenePass.setMRT(mrt({ output, normal: normalView }));
  postProcessing.outputNode = scenePass.getTextureNode('output');

  let last = performance.now();
  let elapsed = 0;
  renderer.setAnimationLoop((now: number) => {
    const dt = Math.min(0.05, Math.max(0, (now - last) / 1000));
    last = now;
    elapsed += dt;
    uniforms.uTime.value = elapsed;
    rtsCamera.update(dt);
    atmosphere.update(dt, elapsed, camera.position, rtsCamera.getTarget(), rtsCamera.getDistance());
    renderer.toneMappingExposure = atmosphere.current.exposure;
    postProcessing.render();
  });

  return {
    show(state, quick = false) {
      const groundChanged = shown?.cells !== state.cells || shown.roads !== state.roads || shown.size !== state.size;
      if (groundChanged) buildGround(state);
      if (quick) return;
      if (
        groundChanged ||
        shownProps?.cells !== state.cells ||
        shownProps.roads !== state.roads ||
        shownProps.items !== state.items ||
        shownProps.trees !== state.trees ||
        shownProps.seed !== state.seed
      ) {
        if (shownProps?.cells !== state.cells) atmosphere.setMapIsland(map);
        buildThings(state);
      }
    },
    frameMap() {
      uniforms.uMapSize.value = map.mapSize;
      atmosphere.setMapScale(map.shadowExtent);
      // The camera keeps this map, so let it ask for the height as it is now
      rtsCamera.configureForMap({ ...map, getTerrainHeight: (x, z) => map.getTerrainHeight(x, z) });
    },
    getMap: () => map,
    getProps: () => props!,
    pickGround(e) {
      if (!terrain) return null;
      aim(e);
      const hit = raycaster.intersectObjects([terrain.terrainMesh, groundPool.group, atmosphere.oceanMesh], true)[0];
      if (!hit) return null;
      const { x, z } = hit.point;
      const { q, r } = worldToHex(x, z);
      return { x, z, hex: [q, r] };
    },
    pickItem(e) {
      if (!shownProps) return null;
      aim(e);
      let best: Item | null = null;
      let bestMiss = 1;
      const center = new THREE.Vector3();
      for (const item of shownProps.items) {
        const radius = itemRadius(item);
        const { x, z } = item.data;
        center.set(x, map.getTerrainHeight(x, z) + radius * 0.6, z);
        const miss = raycaster.ray.distanceToPoint(center) / Math.max(1.3, radius);
        if (miss < bestMiss) {
          bestMiss = miss;
          best = item;
        }
      }
      return best;
    },
    setOutlines(outlines) {
      let v = 0;
      const color = new THREE.Color();
      for (const { hexes, color: css } of outlines) {
        color.set(css);
        for (const hex of hexes) {
          if (v + 12 > MAX_OUTLINED_HEXES * 12) break;
          const { x, z } = hexToWorld(...hex);
          const y = Math.max(1.6, map.getTerrainHeight(x, z)) + 0.15;
          for (let i = 0; i < 6; i++) {
            for (const corner of [i, i + 1]) {
              const a = (corner * Math.PI) / 3 + Math.PI / 6;
              outlinePos.setXYZ(v, x + Math.cos(a) * HEX_R * 0.95, y, z + Math.sin(a) * HEX_R * 0.95);
              outlineCol.setXYZ(v++, color.r, color.g, color.b);
            }
          }
        }
      }
      outlineGeom.setDrawRange(0, v);
      outlinePos.needsUpdate = true;
      outlineCol.needsUpdate = true;
      outlineMesh.visible = v > 0;
    },
    setSelected(items) {
      rings.clear();
      ringItems(rings, items);
    },
    setGhosts(items) {
      ghosts.clear();
      for (const item of items) ghosts.add(modelOf(item));
      ringItems(ghosts, items);
    },
    lookAt(x, z, distance) {
      if (distance === undefined) rtsCamera.panToWorld(x, z);
      else rtsCamera.focusPoint(x, map.getTerrainHeight(x, z), z, distance, 0.48, 0.74);
    },
    getView() {
      const t = rtsCamera.getTarget();
      const round = (v: number) => Math.round(v * 100) / 100;
      const distance = rtsCamera.getDistance();
      return {
        target: [round(t.x), round(t.y), round(t.z)],
        distance: round(distance),
        yaw: round(rtsCamera.getYaw()),
        pitch: round(Math.asin((camera.position.y - t.y) / distance)),
      };
    },
  };
}
