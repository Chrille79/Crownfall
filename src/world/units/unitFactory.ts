import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import * as SkeletonUtils from 'three/examples/jsm/utils/SkeletonUtils.js';
import { enhanceStylizedMaterial } from '../assets';
import { WATER_Y } from '../mapData';
import { PLAYER_TEAM, TEAM_INFO } from '../teams';
import { CATAPULT_CLIPS, createCatapult } from './catapult';
import { createStylizedHammer, createStylizedPickaxe } from './assets';
import { UNIT_COSTS, type AnimKey, type GameUnit, type ResourceKind, type UnitTeam, type UnitType } from './types';
import { BASE_UNIT_SCALE, type UnitWorld } from './world';

export type UnitFactory = ReturnType<typeof createUnitFactory>;

// KayKit's 4 official faction gradients (top highlight -> vivid midtone -> deep shadow),
// matching the medieval blue/red/yellow/green building banners & roofs!
const FACTION_PALETTES: Record<UnitTeam, [string, string, string]> = {
  blue: ['#38b6ff', '#1e7be8', '#142f80'],
  red: ['#ff5c6c', '#dc2230', '#6d0c24'],
  yellow: ['#ffe666', '#ebb01e', '#8c520a'],
  green: ['#5ee06a', '#24a342', '#0f4f22'],
};

const RIM_COLORS: Record<UnitTeam, string> = { blue: '#8cd4ff', red: '#ff9898', yellow: '#ffe680', green: '#86f09c' };

// Exact 8×4 UV palette cells in KayKit Adventurers character textures that belong to team clothing/gear
// (leaving skin, hair, fur, steel armor, cream tunic & boots 100% untouched!)
interface SwatchRect {
  col: number;
  row: number;
  subY0?: number;
  subY1?: number;
  gradient?: [string, string, string]; // Instead of the team's colours
}

const PRIEST_ROBE: SwatchRect['gradient'] = ['#fffaf0', '#e6dcc6', '#a99a80'];

const CLOTHING_SWATCHES: Record<UnitType, SwatchRect[]> = {
  // Knight: cape & chest crest (c0r1) + round shield quarters & sword gem (c2r2)
  knight: [
    { col: 0, row: 1 },
    { col: 2, row: 2 },
  ],
  // Ranger/Archer: cape, neck scarf & quiver fletching (c0r1) + bow grip & arrow fletching (c1r2)
  archer: [
    { col: 0, row: 1 },
    { col: 1, row: 2 },
  ],
  // Barbarian/Worker: wide belt, chest sash & wrist bracers only (c6r0, c5r1, c6r1) — leave bear hood scar untouched!
  worker: [
    { col: 6, row: 0 },
    { col: 5, row: 1 },
    { col: 6, row: 1 },
  ],
  // Mage/Priest: hat (c1r1) & cape (c2r1) in team colours, robe (c0r1, c7r1) in white
  priest: [
    { col: 1, row: 1 },
    { col: 2, row: 1 },
    { col: 0, row: 1, gradient: PRIEST_ROBE },
    { col: 7, row: 1, gradient: PRIEST_ROBE },
  ],
  catapult: [], // There is a model in every colour
};

type Side = 'player' | 'computer';
const UNIT_STATS: Record<UnitType, { maxHp: Record<Side, number>; damage: Record<Side, number>; range: number; interval: number }> = {
  worker: { maxHp: { player: 80, computer: 80 }, damage: { player: 10, computer: 10 }, range: 2.6, interval: 0.95 },
  knight: { maxHp: { player: 180, computer: 170 }, damage: { player: 24, computer: 22 }, range: 2.6, interval: 0.95 },
  archer: { maxHp: { player: 100, computer: 105 }, damage: { player: 16, computer: 16 }, range: 16.5, interval: 1.15 },
  priest: { maxHp: { player: 70, computer: 70 }, damage: { player: 0, computer: 0 }, range: 7, interval: 1 }, // Range and pace of healing
  // Outranges every tower. The damage is to units; buildings take CATAPULT_BUILDING_DAMAGE
  catapult: { maxHp: { player: 170, computer: 170 }, damage: { player: 45, computer: 45 }, range: 27, interval: 4.5 },
};

function createTeamSwappedTexture(
  origTex: THREE.Texture,
  unitType: UnitType,
  faction: UnitTeam
): THREE.CanvasTexture | null {
  const img = origTex.image as HTMLImageElement | ImageBitmap | HTMLCanvasElement | undefined;
  if (!img || !('width' in img) || !img.width || !img.height) return null;

  const w = img.width;
  const h = img.height;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.drawImage(img as CanvasImageSource, 0, 0, w, h);

  const cellW = w / 8;
  const cellH = h / 4;

  for (const sw of CLOTHING_SWATCHES[unitType]) {
    const [topCol, midCol, botCol] = sw.gradient ?? FACTION_PALETTES[faction];
    const x = Math.floor(sw.col * cellW);
    const y0 = Math.floor((sw.row + (sw.subY0 ?? 0)) * cellH);
    const y1 = Math.ceil((sw.row + (sw.subY1 ?? 1)) * cellH);
    const rw = Math.ceil(cellW);
    const rh = Math.max(1, y1 - y0);

    const grad = ctx.createLinearGradient(0, y0, 0, y0 + rh);
    grad.addColorStop(0, topCol);
    grad.addColorStop(0.55, midCol);
    grad.addColorStop(1, botCol);
    ctx.fillStyle = grad;
    ctx.fillRect(x, y0, rw, rh);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.flipY = origTex.flipY;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = origTex.wrapS;
  tex.wrapT = origTex.wrapT;
  tex.needsUpdate = true;
  return tex;
}

/** Builds and removes unit models, and keeps their animation and carried items in sync. */
export function createUnitFactory(world: UnitWorld) {
  const { assets, bank, group, map, sharedUniforms, units } = world;

  const matCache = new Map<THREE.Material, Map<string, THREE.Material>>();
  const texCache = new Map<string, THREE.CanvasTexture>();

  const enhanceHierarchy = (
    root: THREE.Object3D,
    tintHex?: string,
    teamSwap?: { unitType: UnitType; faction: UnitTeam }
  ) => {
    const cacheKey = teamSwap
      ? `team:${teamSwap.unitType}:${teamSwap.faction}:${tintHex ?? ''}`
      : `tint:${tintHex ?? ''}`;

    root.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        const mesh = obj as THREE.Mesh;
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        mesh.frustumCulled = false;
        const orig = mesh.material;
        if (orig && !Array.isArray(orig) && (orig as THREE.MeshStandardMaterial).isMeshStandardMaterial) {
          const stdOrig = orig as THREE.MeshStandardMaterial;
          let variants = matCache.get(stdOrig);
          if (!variants) matCache.set(stdOrig, (variants = new Map()));
          let enhanced = variants.get(cacheKey);
          if (!enhanced) {
            const isKnight = teamSwap?.unitType === 'knight';
            const rimColor = teamSwap
              ? new THREE.Color(RIM_COLORS[teamSwap.faction])
              : undefined;
            const mat = enhanceStylizedMaterial(stdOrig, sharedUniforms, {
              roughness: isKnight ? 0.44 : tintHex ? 0.56 : 0.60,
              metalness: isKnight ? 0.26 : 0.06,
              rimColor,
              rimStrength: teamSwap ? (isKnight ? 0.34 : 0.24) : 0,
              rimPower: 2.7,
            });
            if (teamSwap && stdOrig.map) {
              const tKey = `${stdOrig.map.uuid}:${teamSwap.unitType}:${teamSwap.faction}`;
              let swapped = texCache.get(tKey);
              if (!swapped) {
                const created = createTeamSwappedTexture(stdOrig.map, teamSwap.unitType, teamSwap.faction);
                if (created) {
                  swapped = created;
                  texCache.set(tKey, swapped);
                }
              }
              if (swapped) {
                mat.map = swapped;
                mat.needsUpdate = true;
              }
            }
            if (tintHex) mat.color = new THREE.Color(tintHex);
            enhanced = mat;
            variants.set(cacheKey, enhanced);
          }
          mesh.material = enhanced;
        }
      }
    });
  };

  /** The body with its weapons in hand as one mesh with one texture, to draw each soldier in one go. */
  const armedBodies = new Map<string, THREE.BufferGeometry>();
  const armBody = (
    root: THREE.Object3D,
    teamSwap: { unitType: UnitType; faction: UnitTeam },
    weapons: { scene: THREE.Object3D; hand: 'l' | 'r'; turn?: number; teamColored?: boolean }[]
  ) => {
    const body = root.getObjectByName('Body') as THREE.SkinnedMesh;
    const cacheKey = `${teamSwap.unitType}:${teamSwap.faction}`;
    let armed = armedBodies.get(cacheKey);
    if (!armed) {
      const material = body.material as THREE.MeshStandardMaterial;
      const parts = [{ geometry: body.geometry.clone(), map: material.map }];
      for (const { scene, hand, turn = 0, teamColored } of weapons) {
        const weapon = scene.clone(true);
        enhanceHierarchy(weapon, undefined, teamColored ? teamSwap : undefined);
        weapon.rotation.z = turn;
        weapon.updateMatrixWorld(true);
        const { bones, boneInverses } = body.skeleton;
        const bone = bones.findIndex((b) => new RegExp(`^handslot\\.?${hand}$`, 'i').test(b.name));
        weapon.traverse((obj) => {
          const mesh = obj as THREE.Mesh;
          if (!mesh.isMesh) return;
          // Where the weapon is when the skeleton is in its original pose
          const geometry = mesh.geometry.clone().applyMatrix4(boneInverses[bone].clone().invert().multiply(mesh.matrixWorld));
          geometry.morphAttributes = {}; // The bow can be drawn, which the game does not use
          geometry.morphTargetsRelative = false;
          const count = geometry.attributes.position.count;
          const skinIndex = new Uint8Array(count * 4);
          const skinWeight = new Float32Array(count * 4);
          for (let i = 0; i < count; i++) {
            skinIndex[i * 4] = bone;
            skinWeight[i * 4] = 1;
          }
          geometry.setAttribute('skinIndex', new THREE.BufferAttribute(skinIndex, 4));
          geometry.setAttribute('skinWeight', new THREE.BufferAttribute(skinWeight, 4));
          parts.push({ geometry, map: (mesh.material as THREE.MeshStandardMaterial).map });
        });
      }

      // The textures are plain colour gradients, so a quarter of the picture is plenty for each
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 1024;
      const ctx = canvas.getContext('2d')!;
      parts.forEach(({ geometry, map: texture }, i) => {
        const col = i % 2;
        const row = i >> 1;
        ctx.drawImage(texture!.image as CanvasImageSource, col * 512, row * 512, 512, 512);
        const uv = geometry.attributes.uv;
        for (let k = 0; k < uv.count; k++) uv.setXY(k, (uv.getX(k) + col) / 2, (uv.getY(k) + row) / 2);
      });
      const atlas = new THREE.CanvasTexture(canvas);
      atlas.flipY = false;
      atlas.colorSpace = THREE.SRGBColorSpace;
      material.map = atlas;
      material.needsUpdate = true;
      armed = mergeGeometries(parts.map((part) => part.geometry))!;
      armedBodies.set(cacheKey, armed);
    }
    body.geometry = armed;
  };

  const haloMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color('#47c8ff'),
    transparent: true,
    opacity: 0.12,
    depthWrite: false,
  });
  const ringGeom = new THREE.RingGeometry(0.74, 0.98, 32);
  const haloGeom = new THREE.RingGeometry(15.1, 15.5, 48);

  let nextUnitId = 1;

  const switchUnitAnim = (u: GameUnit, next: AnimKey) => {
    const resolved: AnimKey = next === 'walk' && u.carryingKind !== null ? 'carry_walk' : next;
    if (resolved === u.activeAnim) return;
    const prevAction = u.actions[u.activeAnim];
    const nextAction = u.actions[resolved];
    nextAction.reset();
    nextAction.setEffectiveTimeScale(
      resolved === 'walk'
        ? 1.18
        : resolved === 'carry_walk'
          ? 0.96
          : resolved === 'run'
            ? 1.12
            : resolved === 'melee' || resolved === 'bow'
              ? 1.15
              : resolved === 'chop' || resolved === 'pickaxe' || resolved === 'hammer'
                ? 1.1
                : resolved === 'pickup'
                  ? 1.35
                  : 1.0
    );
    nextAction.setEffectiveWeight(1);
    nextAction.play();
    prevAction.crossFadeTo(nextAction, 0.18, false);
    u.activeAnim = resolved;
  };

  const syncCarriedVisuals = (u: GameUnit) => {
    if (u.unitType !== 'worker') return;
    if (u.carriedWoodObj) u.carriedWoodObj.visible = u.carryingKind === 'wood';
    if (u.carriedStoneObj) u.carriedStoneObj.visible = u.carryingKind === 'stone';
    if (u.carriedGoldObj) u.carriedGoldObj.visible = u.carryingKind === 'gold';

    if (u.carryingKind !== null) {
      if (u.axeObj) u.axeObj.visible = false;
      if (u.pickaxeObj) u.pickaxeObj.visible = false;
      if (u.hammerObj) u.hammerObj.visible = false;
    } else if (u.task === 'to_build' || u.task === 'building' || u.task === 'repair') {
      if (u.axeObj) u.axeObj.visible = false;
      if (u.pickaxeObj) u.pickaxeObj.visible = false;
      if (u.hammerObj) u.hammerObj.visible = true;
    } else if (
      u.task === 'to_stone' ||
      u.task === 'mining_stone' ||
      u.task === 'to_gold' ||
      u.task === 'mining_gold'
    ) {
      if (u.axeObj) u.axeObj.visible = false;
      if (u.pickaxeObj) u.pickaxeObj.visible = true;
      if (u.hammerObj) u.hammerObj.visible = false;
    } else {
      if (u.axeObj) u.axeObj.visible = true;
      if (u.pickaxeObj) u.pickaxeObj.visible = false;
      if (u.hammerObj) u.hammerObj.visible = false;
    }
  };

  const createUnitInstance = (
    unitType: UnitType,
    x: number,
    z: number,
    yaw: number,
    team: UnitTeam = PLAYER_TEAM,
    initialRole: ResourceKind = 'wood',
    garrison = false
  ): GameUnit => {
    const id = nextUnitId++;
    const unitRoot = new THREE.Group();
    unitRoot.name = `${team}_${unitType}_${id}`;
    group.add(unitRoot);

    const srcScene =
      unitType === 'knight'
        ? assets.knightGltf.scene
        : unitType === 'archer'
          ? assets.rangerGltf.scene
          : unitType === 'priest'
            ? assets.mageGltf.scene
            : assets.workerGltf.scene;

    const isCatapult = unitType === 'catapult';
    const charClone = isCatapult ? createCatapult(bank, team) : SkeletonUtils.clone(srcScene);
    if (!isCatapult) enhanceHierarchy(charClone, undefined, { unitType, faction: team });
    const typeScaleBoost = unitType === 'knight' ? 1.08 : 1.0;
    charClone.scale.setScalar(BASE_UNIT_SCALE * world.scaleMultiplier * typeScaleBoost);
    unitRoot.add(charClone);

    let handSlotR: THREE.Object3D | null = null;
    let chestBone: THREE.Object3D | null = null;
    charClone.traverse((obj) => {
      if (!handSlotR && /^handslot\.?r$/i.test(obj.name)) handSlotR = obj;
      if (!chestBone && obj.name === 'chest') chestBone = obj;
    });

    let axeObj: THREE.Object3D | null = null;
    let pickaxeObj: THREE.Object3D | null = null;
    let hammerObj: THREE.Object3D | null = null;
    let carriedWoodObj: THREE.Object3D | null = null;
    let carriedStoneObj: THREE.Object3D | null = null;
    let carriedGoldObj: THREE.Object3D | null = null;

    if (unitType === 'worker') {
      axeObj = assets.axeGltf.scene.clone(true);
      enhanceHierarchy(axeObj);
      axeObj.rotation.y = Math.PI;
      pickaxeObj = createStylizedPickaxe(sharedUniforms);
      pickaxeObj.visible = false;
      hammerObj = createStylizedHammer(sharedUniforms);
      hammerObj.visible = false;

      const slotR = handSlotR ?? unitRoot;
      (slotR as THREE.Object3D).add(axeObj, pickaxeObj, hammerObj);

      carriedWoodObj = bank.clone('decoration/props/resource_lumber.gltf');
      carriedWoodObj.visible = false;
      carriedStoneObj = bank.clone('decoration/props/resource_stone.gltf');
      carriedStoneObj.visible = false;
      carriedGoldObj = bank.clone('decoration/props/resource_stone.gltf');
      enhanceHierarchy(carriedGoldObj, '#ffd23f');
      carriedGoldObj.visible = false;

      const mountCarry = (obj: THREE.Object3D, sc: number, py: number, pz: number) => {
        if (chestBone) {
          obj.scale.setScalar(sc);
          // Positioned right between the worker's outstretched hands in Holding_A (well below chin/beard!)
          obj.position.set(0.0, py, pz);
          obj.rotation.set(0.0, 0.0, 0.0);
          (chestBone as THREE.Object3D).add(obj);
        } else {
          obj.scale.setScalar(sc * 0.9);
          obj.position.set(0, 0.85, 0.44);
          unitRoot.add(obj);
        }
      };
      mountCarry(carriedWoodObj, 1.32, -0.20, 0.44);
      mountCarry(carriedStoneObj, 1.36, -0.22, 0.43);
      mountCarry(carriedGoldObj, 1.36, -0.22, 0.43);
    } else if (unitType === 'knight') {
      armBody(charClone, { unitType, faction: team }, [
        { scene: assets.swordGltf.scene, hand: 'r' },
        { scene: assets.shieldGltf.scene, hand: 'l', teamColored: true },
      ]);
    } else if (unitType === 'archer') {
      // The model's string side points forward in the hand slot
      armBody(charClone, { unitType, faction: team }, [
        { scene: assets.bowGltf.scene, hand: 'l', turn: Math.PI, teamColored: true },
      ]);
    } else if (unitType === 'priest') {
      armBody(charClone, { unitType, faction: team }, [{ scene: assets.staffGltf.scene, hand: 'r' }]);
    }

    const selectionRingMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(TEAM_INFO[team].color),
      transparent: true,
      opacity: team === PLAYER_TEAM ? 0.9 : 0.72,
      depthWrite: false,
      toneMapped: false,
    });
    const selectionRing = new THREE.Mesh(ringGeom, selectionRingMat);
    selectionRing.rotation.x = -Math.PI / 2;
    selectionRing.position.y = 0.08;
    unitRoot.add(selectionRing);

    const visionRing = new THREE.Mesh(haloGeom, haloMat);
    visionRing.rotation.x = -Math.PI / 2;
    visionRing.position.y = 0.07;
    visionRing.visible = team === PLAYER_TEAM;
    unitRoot.add(visionRing);

    const mixer = new THREE.AnimationMixer(charClone);
    const clip = (key: AnimKey, character: THREE.AnimationClip) =>
      mixer.clipAction(isCatapult ? (CATAPULT_CLIPS[key] ?? CATAPULT_CLIPS.idle) : character);
    const actions: Record<AnimKey, THREE.AnimationAction> = {
      idle: clip('idle', assets.idleClip),
      walk: clip('walk', assets.walkClip),
      carry_walk: clip('carry_walk', assets.carryWalkClip),
      run: clip('run', assets.runClip),
      chop: clip('chop', assets.chopClip),
      pickaxe: clip('pickaxe', assets.pickaxeClip),
      hammer: clip('hammer', assets.hammerClip),
      pickup: clip('pickup', assets.pickupClip),
      melee: clip('melee', assets.meleeClip),
      bow: clip('bow', assets.bowClip),
      heal: clip('heal', assets.healClip),
      death: clip('death', assets.deathClip),
    };
    actions.idle.setLoop(THREE.LoopRepeat, Infinity);
    actions.walk.setLoop(THREE.LoopRepeat, Infinity);
    actions.carry_walk.setLoop(THREE.LoopRepeat, Infinity);
    actions.run.setLoop(THREE.LoopRepeat, Infinity);
    actions.chop.setLoop(THREE.LoopRepeat, Infinity);
    actions.pickaxe.setLoop(THREE.LoopRepeat, Infinity);
    actions.hammer.setLoop(THREE.LoopRepeat, Infinity);
    actions.melee.setLoop(THREE.LoopRepeat, Infinity);
    actions.bow.setLoop(isCatapult ? THREE.LoopOnce : THREE.LoopRepeat, isCatapult ? 1 : Infinity);
    actions.heal.setLoop(THREE.LoopRepeat, Infinity);
    actions.pickup.setLoop(THREE.LoopOnce, 1);
    actions.pickup.clampWhenFinished = true;
    actions.death.setLoop(THREE.LoopOnce, 1);
    actions.death.clampWhenFinished = true;
    actions.idle.play();
    actions.chop.time = (id % 5) * 0.37;
    actions.pickaxe.time = (id % 5) * 0.31;

    const startY = Math.max(WATER_Y + 0.1, map.getTerrainHeight(x, z));
    const startPos = new THREE.Vector3(x, startY, z);
    unitRoot.position.copy(startPos);
    unitRoot.rotation.y = yaw;

    const stats = UNIT_STATS[unitType];
    const side = team === PLAYER_TEAM ? 'player' : 'computer';

    const unit: GameUnit = {
      id,
      team,
      garrison,
      unitType,
      foodCost: garrison ? 0 : UNIT_COSTS[unitType].food,
      hp: stats.maxHp[side],
      maxHp: stats.maxHp[side],
      attackDamage: stats.damage[side],
      attackRange: stats.range,
      attackInterval: stats.interval,
      attackCooldown: 0.25,
      alive: true,
      deathTimer: 0,
      hitFlashTimer: 0,
      initialRole,
      selected: team === PLAYER_TEAM && unitType === 'worker',
      root: unitRoot,
      charObj: charClone,
      axeObj,
      pickaxeObj,
      hammerObj,
      carriedWoodObj,
      carriedStoneObj,
      carriedGoldObj,
      selectionRing,
      selectionRingMat,
      visionRing,
      mixer,
      animationLag: 0,
      actions,
      activeAnim: 'idle',
      pos: startPos.clone(),
      moveTarget: startPos.clone(),
      pathQueue: [],
      startPos,
      guardPos: { x: startPos.x, z: startPos.z },
      attackMoveGoal: null,
      chasedUnit: null,
      chaseGoal: { x: startPos.x, z: startPos.z },
      repathTimer: 0,
      startYaw: yaw,
      yaw,
      task: 'idle',
      targetTree: null,
      targetStone: null,
      targetMine: null,
      targetSite: null,
      targetEnemyUnit: null,
      targetEnemyBuilding: null,
      targetPatient: null,
      targetRepair: null,
      resumeWork: false,
      healOrdered: false,
      pendingLog: null,
      pickupTimer: 0,
      miningHits: 0,
      carryingKind: null,
      carryingAmount: 0,
      lastSwingNormTime: 0,
      stuckTimer: 0,
      lastProgressDist: Infinity,
    };
    units.push(unit);
    return unit;
  };

  const removeUnit = (u: GameUnit) => {
    u.mixer.stopAllAction();
    u.mixer.uncacheRoot(u.charObj);
    u.charObj.traverse((obj) => (obj as THREE.SkinnedMesh).skeleton?.dispose());
    u.selectionRingMat.dispose();
    group.remove(u.root);
  };

  return { enhanceHierarchy, switchUnitAnim, syncCarriedVisuals, createUnitInstance, removeUnit };
}
