import * as THREE from 'three';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { enhanceStylizedMaterial } from '../assets';
import type { SharedWorldUniforms } from '../terrain';

const WORKER_PATH = 'assets/kaykit/adventurers/Characters/gltf/Barbarian.glb';
const KNIGHT_PATH = 'assets/kaykit/adventurers/Characters/gltf/Knight.glb';
const RANGER_PATH = 'assets/kaykit/adventurers/Characters/gltf/Ranger.glb';
const MAGE_PATH = 'assets/kaykit/adventurers/Characters/gltf/Mage.glb';
const AXE_PATH = 'assets/kaykit/adventurers/Assets/gltf/axe_1handed.gltf';
const SWORD_PATH = 'assets/kaykit/adventurers/Assets/gltf/sword_1handed.gltf';
const SHIELD_PATH = 'assets/kaykit/adventurers/Assets/gltf/shield_round_color.gltf';
const BOW_PATH = 'assets/kaykit/adventurers/Assets/gltf/bow_withString.gltf';
const ARROW_PATH = 'assets/kaykit/adventurers/Assets/gltf/arrow_bow.gltf';
const STAFF_PATH = 'assets/kaykit/adventurers/Assets/gltf/staff.gltf';
const ANIM_GENERAL_PATH = 'assets/kaykit/animation/Animations/gltf/Rig_Medium/Rig_Medium_General.glb';
const ANIM_MOVE_PATH = 'assets/kaykit/animation/Animations/gltf/Rig_Medium/Rig_Medium_MovementBasic.glb';
const ANIM_TOOLS_PATH = 'assets/kaykit/animation/Animations/gltf/Rig_Medium/Rig_Medium_Tools.glb';
const ANIM_MELEE_PATH = 'assets/kaykit/animation/Animations/gltf/Rig_Medium/Rig_Medium_CombatMelee.glb';
const ANIM_RANGED_PATH = 'assets/kaykit/animation/Animations/gltf/Rig_Medium/Rig_Medium_CombatRanged.glb';

export interface CharacterAssets {
  workerGltf: GLTF;
  knightGltf: GLTF;
  rangerGltf: GLTF;
  axeGltf: GLTF;
  swordGltf: GLTF;
  shieldGltf: GLTF;
  bowGltf: GLTF;
  arrowGltf: GLTF;
  mageGltf: GLTF;
  staffGltf: GLTF;
  idleClip: THREE.AnimationClip;
  walkClip: THREE.AnimationClip;
  carryWalkClip: THREE.AnimationClip;
  runClip: THREE.AnimationClip;
  chopClip: THREE.AnimationClip;
  pickaxeClip: THREE.AnimationClip;
  hammerClip: THREE.AnimationClip;
  pickupClip: THREE.AnimationClip;
  meleeClip: THREE.AnimationClip;
  bowClip: THREE.AnimationClip;
  healClip: THREE.AnimationClip;
  deathClip: THREE.AnimationClip;
}

/**
 * The characters come as 7-9 loose body parts (arms, legs, head...) that share skeleton and texture.
 * Every part costs a draw call for the picture and one more for the shadow, so make them one mesh.
 */
function mergeBodyParts(scene: THREE.Object3D): void {
  const parts: THREE.SkinnedMesh[] = [];
  scene.traverse((obj) => {
    if ((obj as THREE.SkinnedMesh).isSkinnedMesh) parts.push(obj as THREE.SkinnedMesh);
  });
  const [first] = parts;
  const sameBones = (part: THREE.SkinnedMesh) =>
    part.material === first.material &&
    part.parent === first.parent &&
    part.skeleton.bones.length === first.skeleton.bones.length &&
    part.skeleton.bones.every((bone, i) => bone === first.skeleton.bones[i]);
  if (parts.length < 2 || !parts.every(sameBones)) return;

  const geometry = mergeGeometries(parts.map((part) => part.geometry));
  if (!geometry) return;
  const body = new THREE.SkinnedMesh(geometry, first.material);
  body.name = 'Body';
  body.bind(first.skeleton, first.bindMatrix);
  first.parent!.add(body);
  for (const part of parts) part.removeFromParent();
}

let cachedAssetsPromise: Promise<CharacterAssets> | null = null;

export function loadCharacterAssets(): Promise<CharacterAssets> {
  if (!cachedAssetsPromise) {
    const loader = new GLTFLoader();
    cachedAssetsPromise = Promise.all([
      loader.loadAsync(WORKER_PATH),
      loader.loadAsync(KNIGHT_PATH),
      loader.loadAsync(RANGER_PATH),
      loader.loadAsync(AXE_PATH),
      loader.loadAsync(SWORD_PATH),
      loader.loadAsync(SHIELD_PATH),
      loader.loadAsync(BOW_PATH),
      loader.loadAsync(ARROW_PATH),
      loader.loadAsync(ANIM_GENERAL_PATH),
      loader.loadAsync(ANIM_MOVE_PATH),
      loader.loadAsync(ANIM_TOOLS_PATH),
      loader.loadAsync(ANIM_MELEE_PATH),
      loader.loadAsync(ANIM_RANGED_PATH),
      loader.loadAsync(MAGE_PATH),
      loader.loadAsync(STAFF_PATH),
    ]).then(
      ([
        workerGltf,
        knightGltf,
        rangerGltf,
        axeGltf,
        swordGltf,
        shieldGltf,
        bowGltf,
        arrowGltf,
        generalGltf,
        moveGltf,
        toolsGltf,
        meleeGltf,
        rangedGltf,
        mageGltf,
        staffGltf,
      ]) => {
        for (const gltf of [workerGltf, knightGltf, rangerGltf, mageGltf]) mergeBodyParts(gltf.scene);
        const findClip = (clips: THREE.AnimationClip[], name: string) =>
          clips.find((c) => c.name === name) ?? clips[0];
        const walkClip = findClip(moveGltf.animations, 'Walking_A');
        const holdingClip = findClip(toolsGltf.animations, 'Holding_A');
        // Compose a genuine KayKit two-handed carry-walk clip:
        // Walking_A lower body/hips/spine/head + Holding_A outstretched arms & hands!
        const isArmTrack = (trackName: string) =>
          /(upperarm|lowerarm|wrist|hand|handslot)[._]?(l|r)\./i.test(trackName);
        const carryTracks: THREE.KeyframeTrack[] = [
          ...walkClip.tracks.filter((t) => !isArmTrack(t.name)).map((t) => t.clone()),
          ...holdingClip.tracks.filter((t) => isArmTrack(t.name)).map((t) => {
            const c = t.clone();
            if (holdingClip.duration > 0.01 && walkClip.duration > 0.01) {
              const scale = walkClip.duration / holdingClip.duration;
              for (let i = 0; i < c.times.length; i++) c.times[i] *= scale;
            }
            return c;
          }),
        ];
        const carryWalkClip = new THREE.AnimationClip('CarryWalk', walkClip.duration, carryTracks);

        return {
          workerGltf,
          knightGltf,
          rangerGltf,
          axeGltf,
          swordGltf,
          shieldGltf,
          bowGltf,
          arrowGltf,
          mageGltf,
          staffGltf,
          idleClip: findClip(generalGltf.animations, 'Idle_A'),
          walkClip,
          carryWalkClip,
          runClip: findClip(moveGltf.animations, 'Running_A'),
          chopClip: findClip(toolsGltf.animations, 'Chopping'),
          pickaxeClip: findClip(toolsGltf.animations, 'Pickaxing'),
          hammerClip: findClip(toolsGltf.animations, 'Hammering'),
          pickupClip: findClip(generalGltf.animations, 'PickUp'),
          meleeClip: findClip(meleeGltf.animations, 'Melee_1H_Attack_Chop'),
          bowClip: findClip(rangedGltf.animations, 'Ranged_Bow_Release'),
          healClip: findClip(rangedGltf.animations, 'Ranged_Magic_Spellcasting'),
          deathClip: findClip(generalGltf.animations, 'Death_A'),
        };
      }
    );
  }
  return cachedAssetsPromise;
}

export function createStylizedPickaxe(sharedUniforms: SharedWorldUniforms): THREE.Group {
  const g = new THREE.Group();
  const woodMat = enhanceStylizedMaterial(
    new THREE.MeshStandardMaterial({ color: new THREE.Color('#7c4a26'), roughness: 0.8 }),
    sharedUniforms,
    { roughness: 0.8 }
  );
  const ironMat = enhanceStylizedMaterial(
    new THREE.MeshStandardMaterial({ color: new THREE.Color('#667180'), roughness: 0.55, metalness: 0.25 }),
    sharedUniforms,
    { roughness: 0.55 }
  );
  const handle = new THREE.Mesh(new THREE.BoxGeometry(0.10, 1.15, 0.10), woodMat);
  handle.position.y = 0.34;
  handle.castShadow = true;
  g.add(handle);

  const headMid = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.17, 0.16), ironMat);
  headMid.position.y = 0.80;
  headMid.castShadow = true;
  g.add(headMid);

  const tipFront = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.11, 0.11), ironMat);
  tipFront.position.set(0.28, 0.74, 0);
  tipFront.rotation.z = -0.32;
  tipFront.castShadow = true;
  g.add(tipFront);

  const tipBack = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.11, 0.11), ironMat);
  tipBack.position.set(-0.24, 0.76, 0);
  tipBack.rotation.z = 0.28;
  tipBack.castShadow = true;
  g.add(tipBack);

  return g;
}

export function createStylizedHammer(sharedUniforms: SharedWorldUniforms): THREE.Group {
  const g = new THREE.Group();
  const woodMat = enhanceStylizedMaterial(
    new THREE.MeshStandardMaterial({ color: new THREE.Color('#8a522a'), roughness: 0.8 }),
    sharedUniforms,
    { roughness: 0.8 }
  );
  const ironMat = enhanceStylizedMaterial(
    new THREE.MeshStandardMaterial({ color: new THREE.Color('#5a6472'), roughness: 0.5, metalness: 0.3 }),
    sharedUniforms,
    { roughness: 0.5 }
  );
  const handle = new THREE.Mesh(new THREE.BoxGeometry(0.10, 0.95, 0.10), woodMat);
  handle.position.y = 0.28;
  handle.castShadow = true;
  g.add(handle);

  const head = new THREE.Mesh(new THREE.BoxGeometry(0.52, 0.28, 0.26), ironMat);
  head.position.y = 0.72;
  head.castShadow = true;
  g.add(head);
  return g;
}
