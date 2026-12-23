import * as THREE from 'three';
import * as SkeletonUtils from 'three/examples/jsm/utils/SkeletonUtils.js';
import { enhanceStylizedMaterial } from '../assets';
import { WATER_Y } from '../mapData';
import { createStylizedHammer, createStylizedPickaxe } from './assets';
import { UNIT_COSTS, type AnimKey, type GameUnit, type ResourceKind, type UnitTeam, type UnitType } from './types';
import { BASE_UNIT_SCALE, type UnitWorld } from './world';

export type UnitFactory = ReturnType<typeof createUnitFactory>;

/** Builds and removes unit models, and keeps their animation and carried items in sync. */
export function createUnitFactory(world: UnitWorld) {
  const { assets, bank, group, map, sharedUniforms, units } = world;

  const matCache = new Map<THREE.Material, Map<string, THREE.Material>>();
  const enhanceHierarchy = (root: THREE.Object3D, tintHex?: string) => {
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
          let enhanced = variants.get(tintHex ?? '');
          if (!enhanced) {
            const mat = enhanceStylizedMaterial(stdOrig, sharedUniforms, { roughness: tintHex ? 0.62 : 0.72 });
            if (tintHex) mat.color = new THREE.Color(tintHex);
            enhanced = mat;
            variants.set(tintHex ?? '', enhanced);
          }
          mesh.material = enhanced;
        }
      }
    });
  };

  const haloMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color('#47c8ff'),
    transparent: true,
    opacity: 0.12,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const ringGeom = new THREE.RingGeometry(0.74, 0.98, 32);
  const haloGeom = new THREE.RingGeometry(15.1, 15.5, 48);

  let nextUnitId = 1;

  const switchUnitAnim = (u: GameUnit, next: AnimKey) => {
    if (next === u.activeAnim) return;
    const prevAction = u.actions[u.activeAnim];
    const nextAction = u.actions[next];
    nextAction.reset();
    nextAction.setEffectiveTimeScale(
      next === 'walk'
        ? u.carryingKind
          ? 1.0
          : 1.18
        : next === 'run'
          ? 1.12
          : next === 'melee' || next === 'bow'
            ? 1.15
            : next === 'chop' || next === 'pickaxe' || next === 'hammer'
              ? 1.1
              : next === 'pickup'
                ? 1.35
                : 1.0
    );
    nextAction.setEffectiveWeight(1);
    nextAction.play();
    prevAction.crossFadeTo(nextAction, 0.18, false);
    u.activeAnim = next;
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
    } else if (u.task === 'to_build' || u.task === 'building') {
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
    team: UnitTeam = 'blue',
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
          : assets.workerGltf.scene;

    const charClone = SkeletonUtils.clone(srcScene);
    enhanceHierarchy(charClone, team === 'red' ? '#ff9696' : undefined);
    const typeScaleBoost = unitType === 'knight' ? 1.08 : 1.0;
    charClone.scale.setScalar(BASE_UNIT_SCALE * world.scaleMultiplier * typeScaleBoost);
    unitRoot.add(charClone);

    let handSlotR: THREE.Object3D | null = null;
    let handSlotL: THREE.Object3D | null = null;
    let chestBone: THREE.Object3D | null = null;
    charClone.traverse((obj) => {
      if (!handSlotR && /^handslot\.?r$/i.test(obj.name)) handSlotR = obj;
      if (!handSlotL && /^handslot\.?l$/i.test(obj.name)) handSlotL = obj;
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

      const mountCarry = (obj: THREE.Object3D, sc: number, py: number) => {
        if (chestBone) {
          obj.scale.setScalar(sc);
          obj.position.set(0.0, py, 0.44);
          obj.rotation.set(0.18, 0.0, 0.06);
          (chestBone as THREE.Object3D).add(obj);
        } else {
          obj.scale.setScalar(sc * 0.9);
          obj.position.set(0, 1.35, 0.42);
          unitRoot.add(obj);
        }
      };
      mountCarry(carriedWoodObj, 1.85, 0.26);
      mountCarry(carriedStoneObj, 1.75, 0.22);
      mountCarry(carriedGoldObj, 1.75, 0.22);
    } else if (unitType === 'knight') {
      const sword = assets.swordGltf.scene.clone(true);
      enhanceHierarchy(sword);
      if (handSlotR) (handSlotR as THREE.Object3D).add(sword);

      const shield = assets.shieldGltf.scene.clone(true);
      enhanceHierarchy(shield, team === 'red' ? '#ff8585' : undefined);
      if (handSlotL) (handSlotL as THREE.Object3D).add(shield);
    } else if (unitType === 'archer') {
      const bow = assets.bowGltf.scene.clone(true);
      enhanceHierarchy(bow);
      bow.rotation.z = Math.PI; // The model's string side points forward in the hand slot
      if (handSlotL) (handSlotL as THREE.Object3D).add(bow);
    }

    const selectionRingMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(team === 'red' ? '#ef4444' : '#47c8ff'),
      transparent: true,
      opacity: team === 'red' ? 0.72 : 0.9,
      side: THREE.DoubleSide,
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
    visionRing.visible = team === 'blue';
    unitRoot.add(visionRing);

    const mixer = new THREE.AnimationMixer(charClone);
    const actions: Record<AnimKey, THREE.AnimationAction> = {
      idle: mixer.clipAction(assets.idleClip),
      walk: mixer.clipAction(assets.walkClip),
      run: mixer.clipAction(assets.runClip),
      chop: mixer.clipAction(assets.chopClip),
      pickaxe: mixer.clipAction(assets.pickaxeClip),
      hammer: mixer.clipAction(assets.hammerClip),
      pickup: mixer.clipAction(assets.pickupClip),
      melee: mixer.clipAction(assets.meleeClip),
      bow: mixer.clipAction(assets.bowClip),
      death: mixer.clipAction(assets.deathClip),
    };
    actions.idle.setLoop(THREE.LoopRepeat, Infinity);
    actions.walk.setLoop(THREE.LoopRepeat, Infinity);
    actions.run.setLoop(THREE.LoopRepeat, Infinity);
    actions.chop.setLoop(THREE.LoopRepeat, Infinity);
    actions.pickaxe.setLoop(THREE.LoopRepeat, Infinity);
    actions.hammer.setLoop(THREE.LoopRepeat, Infinity);
    actions.melee.setLoop(THREE.LoopRepeat, Infinity);
    actions.bow.setLoop(THREE.LoopRepeat, Infinity);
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

    const maxHp =
      unitType === 'knight'
        ? team === 'blue'
          ? 180
          : 130
        : unitType === 'archer'
          ? team === 'blue'
            ? 100
            : 80
          : 80;
    const attackDamage =
      unitType === 'knight'
        ? team === 'blue'
          ? 24
          : 15
        : unitType === 'archer'
          ? team === 'blue'
            ? 16
            : 11
          : 10;
    const attackRange = unitType === 'archer' ? 16.5 : 2.6;
    const attackInterval = unitType === 'archer' ? 1.15 : 0.95;

    const unit: GameUnit = {
      id,
      team,
      garrison,
      unitType,
      foodCost: garrison ? 0 : UNIT_COSTS[unitType].food,
      hp: maxHp,
      maxHp,
      attackDamage,
      attackRange,
      attackInterval,
      attackCooldown: 0.25,
      alive: true,
      deathTimer: 0,
      initialRole,
      selected: team === 'blue' && unitType === 'worker',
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
      actions,
      activeAnim: 'idle',
      pos: startPos.clone(),
      moveTarget: startPos.clone(),
      pathQueue: [],
      startPos,
      guardPos: { x: startPos.x, z: startPos.z },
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
