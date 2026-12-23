import * as THREE from 'three/webgpu';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { type SharedWorldUniforms, applyCrownfallMaterialNodes } from './tslShaders';

const ASSET_BASE = '/assets/kaykit/medieval/Assets/gltf/';

export interface AssetBank {
  loadAll: (paths: string[], onProgress?: (loaded: number, total: number) => void) => Promise<void>;
  clone: (relPath: string) => THREE.Group;
  getGeometryAndMaterial: (
    relPath: string
  ) => { geometry: THREE.BufferGeometry; material: THREE.MeshStandardMaterial } | null;
}

// Convert any KayKit MeshStandardMaterial into a WebGPU/TSL MeshStandardNodeMaterial
// with drifting cloud shadows, optional GPU wind sway, and 3-state post-lighting Fog of War!
export function enhanceStylizedMaterial(
  mat: THREE.MeshStandardMaterial,
  sharedUniforms: SharedWorldUniforms,
  options?: {
    windSway?: boolean;
    windAmp?: number;
    roughness?: number;
    metalness?: number;
    rimColor?: THREE.Color;
    rimStrength?: number;
    rimPower?: number;
  }
): THREE.MeshStandardMaterial {
  const nodeMat = new THREE.MeshStandardNodeMaterial();
  nodeMat.color.copy(mat.color);
  nodeMat.map = mat.map;
  nodeMat.normalMap = mat.normalMap;
  nodeMat.roughnessMap = mat.roughnessMap;
  nodeMat.metalnessMap = mat.metalnessMap;
  nodeMat.emissive.copy(mat.emissive);
  nodeMat.emissiveIntensity = mat.emissiveIntensity;
  nodeMat.transparent = mat.transparent;
  nodeMat.opacity = mat.opacity;
  nodeMat.alphaTest = mat.alphaTest;
  nodeMat.side = mat.side;
  nodeMat.vertexColors = mat.vertexColors;
  nodeMat.roughness = options?.roughness ?? 0.66;
  nodeMat.metalness = options?.metalness ?? 0.03;

  if (nodeMat.map) {
    nodeMat.map.colorSpace = THREE.SRGBColorSpace;
    nodeMat.map.anisotropy = 4;
  }

  applyCrownfallMaterialNodes(nodeMat, sharedUniforms, {
    windSway: options?.windSway,
    windAmp: options?.windAmp ?? 0.085,
    rimColor: options?.rimColor,
    rimStrength: options?.rimStrength,
    rimPower: options?.rimPower,
  });

  return nodeMat as unknown as THREE.MeshStandardMaterial;
}

export function createAssetBank(sharedUniforms: SharedWorldUniforms): AssetBank {
  const loader = new GLTFLoader();
  const cache = new Map<string, THREE.Group>();
  let sharedBuildingMat: THREE.MeshStandardMaterial | null = null;

  const normalizeScene = (scene: THREE.Group): THREE.Group => {
    scene.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        const mesh = obj as THREE.Mesh;
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        if (mesh.material && (mesh.material as THREE.MeshStandardMaterial).isMeshStandardMaterial) {
          const orig = mesh.material as THREE.MeshStandardMaterial;
          if (!sharedBuildingMat) {
            sharedBuildingMat = enhanceStylizedMaterial(orig, sharedUniforms, {
              roughness: 0.74,
            });
          }
          mesh.material = sharedBuildingMat;
        }
      }
    });
    return scene;
  };

  return {
    async loadAll(paths: string[], onProgress?: (loaded: number, total: number) => void) {
      const unique = Array.from(new Set(paths));
      let loaded = 0;
      await Promise.all(
        unique.map(async (relPath) => {
          const gltf = await loader.loadAsync(ASSET_BASE + relPath);
          cache.set(relPath, normalizeScene(gltf.scene));
          loaded++;
          onProgress?.(loaded, unique.length);
        })
      );
    },

    clone(relPath: string): THREE.Group {
      const tpl = cache.get(relPath);
      if (!tpl) {
        throw new Error(`Asset not loaded: ${relPath}`);
      }
      return tpl.clone(true);
    },

    getGeometryAndMaterial(relPath: string) {
      const tpl = cache.get(relPath);
      if (!tpl) return null;
      let found: { geometry: THREE.BufferGeometry; material: THREE.MeshStandardMaterial } | null =
        null;
      tpl.traverse((obj) => {
        if (!found && (obj as THREE.Mesh).isMesh) {
          const m = obj as THREE.Mesh;
          if ((m.material as THREE.MeshStandardMaterial).isMeshStandardMaterial) {
            found = {
              geometry: m.geometry,
              material: m.material as THREE.MeshStandardMaterial,
            };
          }
        }
      });
      return found;
    },
  };
}
