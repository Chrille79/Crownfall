import * as THREE from 'three/webgpu';
import {
  Fn,
  cameraPosition,
  clamp,
  cos,
  dot,
  equirectUV,
  float,
  floor,
  fract,
  length,
  max,
  mix,
  normalize,
  positionLocal,
  positionWorld,
  pow,
  reflect,
  select,
  sin,
  smoothstep,
  texture,
  uniform,
  uv,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import { WATER_Y, createRng } from './mapData';
import { type SharedWorldUniforms, createCloudShadowNode } from './tslShaders';
import type { WorldMapData } from './worldMap';

export type TimeOfDayPreset = 'morning' | 'day' | 'sunset' | 'night';

export interface LightingSnapshot {
  sunDir: THREE.Vector3;
  sunColor: THREE.Color;
  sunIntensity: number;
  hemiSky: THREE.Color;
  hemiGround: THREE.Color;
  hemiIntensity: number;
  fillColor: THREE.Color;
  fillIntensity: number;
  skyTop: THREE.Color;
  skyMid: THREE.Color;
  skyHorizon: THREE.Color;
  fogColor: THREE.Color;
  fogDensity: number;
  oceanShallow: THREE.Color;
  oceanDeep: THREE.Color;
  oceanFoam: THREE.Color;
  nightFactor: number;
  exposure: number;
  bloomStrength: number;
  mistOpacity: number;
  skyWeights: { day: number; morning: number; sunset: number; night: number };
}

const PRESETS: Record<TimeOfDayPreset, LightingSnapshot> = {
  morning: {
    sunDir: new THREE.Vector3(0.76, 0.36, -0.54).normalize(),
    sunColor: new THREE.Color('#ffd3a1'),
    sunIntensity: 1.85,
    hemiSky: new THREE.Color('#ffd9be'),
    hemiGround: new THREE.Color('#3b4a30'),
    hemiIntensity: 0.62,
    fillColor: new THREE.Color('#b4c8e8'),
    fillIntensity: 0.24,
    skyTop: new THREE.Color('#ffeed8'),
    skyMid: new THREE.Color('#fad3b8'),
    skyHorizon: new THREE.Color('#efc1a7'),
    fogColor: new THREE.Color('#efc4ac'),
    fogDensity: 0.0014,
    oceanShallow: new THREE.Color('#53b6be'),
    oceanDeep: new THREE.Color('#2d6b8e'),
    oceanFoam: new THREE.Color('#fff1e0'),
    nightFactor: 0.12,
    exposure: 0.94,
    bloomStrength: 0.14,
    mistOpacity: 0.05,
    skyWeights: { day: 0, morning: 1, sunset: 0, night: 0 },
  },
  day: {
    sunDir: new THREE.Vector3(0.56, 0.72, 0.40).normalize(),
    sunColor: new THREE.Color('#fff8eb'),
    sunIntensity: 2.1,
    hemiSky: new THREE.Color('#8ec8ff'),
    hemiGround: new THREE.Color('#2c4720'),
    hemiIntensity: 0.58,
    fillColor: new THREE.Color('#7cb4f0'),
    fillIntensity: 0.2,
    skyTop: new THREE.Color('#6fb3f7'),
    skyMid: new THREE.Color('#9bc4f7'),
    skyHorizon: new THREE.Color('#a4b2ee'),
    fogColor: new THREE.Color('#a6baf0'),
    fogDensity: 0.0011,
    oceanShallow: new THREE.Color('#34b4db'),
    oceanDeep: new THREE.Color('#1962b0'),
    oceanFoam: new THREE.Color('#eef9ff'),
    nightFactor: 0.0,
    exposure: 0.95,
    bloomStrength: 0.06,
    mistOpacity: 0.0,
    skyWeights: { day: 1, morning: 0, sunset: 0, night: 0 },
  },
  sunset: {
    sunDir: new THREE.Vector3(-0.78, 0.24, 0.58).normalize(),
    sunColor: new THREE.Color('#ff8c42'),
    sunIntensity: 1.98,
    hemiSky: new THREE.Color('#e0847c'),
    hemiGround: new THREE.Color('#33222d'),
    hemiIntensity: 0.52,
    fillColor: new THREE.Color('#6c7ec9'),
    fillIntensity: 0.28,
    skyTop: new THREE.Color('#73507d'),
    skyMid: new THREE.Color('#d97a63'),
    skyHorizon: new THREE.Color('#e59467'),
    fogColor: new THREE.Color('#d88764'),
    fogDensity: 0.0017,
    oceanShallow: new THREE.Color('#3b8899'),
    oceanDeep: new THREE.Color('#1e3d6b'),
    oceanFoam: new THREE.Color('#ffd8b8'),
    nightFactor: 0.52,
    exposure: 0.92,
    bloomStrength: 0.28,
    mistOpacity: 0.05,
    skyWeights: { day: 0, morning: 0, sunset: 1, night: 0 },
  },
  night: {
    sunDir: new THREE.Vector3(-0.42, 0.68, -0.60).normalize(),
    sunColor: new THREE.Color('#8cb6fa'),
    sunIntensity: 0.78,
    hemiSky: new THREE.Color('#243b6b'),
    hemiGround: new THREE.Color('#0f1829'),
    hemiIntensity: 0.48,
    fillColor: new THREE.Color('#2f4c85'),
    fillIntensity: 0.22,
    skyTop: new THREE.Color('#111a3b'),
    skyMid: new THREE.Color('#192550'),
    skyHorizon: new THREE.Color('#1d2a58'),
    fogColor: new THREE.Color('#1b2752'),
    fogDensity: 0.0018,
    oceanShallow: new THREE.Color('#163864'),
    oceanDeep: new THREE.Color('#0c1c3d'),
    oceanFoam: new THREE.Color('#7b9cd1'),
    nightFactor: 1.0,
    exposure: 0.94,
    bloomStrength: 0.44,
    mistOpacity: 0.06,
    skyWeights: { day: 0, morning: 0, sunset: 0, night: 1 },
  },
};

function cloneSnapshot(s: LightingSnapshot): LightingSnapshot {
  return {
    sunDir: s.sunDir.clone(),
    sunColor: s.sunColor.clone(),
    sunIntensity: s.sunIntensity,
    hemiSky: s.hemiSky.clone(),
    hemiGround: s.hemiGround.clone(),
    hemiIntensity: s.hemiIntensity,
    fillColor: s.fillColor.clone(),
    fillIntensity: s.fillIntensity,
    skyTop: s.skyTop.clone(),
    skyMid: s.skyMid.clone(),
    skyHorizon: s.skyHorizon.clone(),
    fogColor: s.fogColor.clone(),
    fogDensity: s.fogDensity,
    oceanShallow: s.oceanShallow.clone(),
    oceanDeep: s.oceanDeep.clone(),
    oceanFoam: s.oceanFoam.clone(),
    nightFactor: s.nightFactor,
    exposure: s.exposure,
    bloomStrength: s.bloomStrength,
    mistOpacity: s.mistOpacity,
    skyWeights: { ...s.skyWeights },
  };
}

export interface AtmosphereSystem {
  current: LightingSnapshot;
  sunLight: THREE.DirectionalLight;
  oceanMesh: THREE.Mesh;
  setPreset: (preset: TimeOfDayPreset) => void;
  getPreset: () => TimeOfDayPreset;
  setCloudsVisible: (visible: boolean) => void;
  setMapScale: (shadowExtent: number) => void;
  setMapIsland: (map: WorldMapData) => void;
  update: (
    dt: number,
    elapsed: number,
    camPos?: THREE.Vector3,
    camTarget?: THREE.Vector3,
    camDist?: number
  ) => void;
}

function createValleyMistTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 128;
  const ctx = c.getContext('2d')!;
  const grad = ctx.createRadialGradient(64, 64, 6, 64, 64, 62);
  grad.addColorStop(0, 'rgba(255,255,255,0.65)');
  grad.addColorStop(0.5, 'rgba(240,248,255,0.22)');
  grad.addColorStop(1, 'rgba(240,248,255,0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(c);
}

function createFallbackSkyTexture(topHex: string, midHex: string, bottomHex: string): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 32;
  const ctx = c.getContext('2d')!;
  const grad = ctx.createLinearGradient(0, 0, 0, 32);
  grad.addColorStop(0, topHex);
  grad.addColorStop(0.5, midHex);
  grad.addColorStop(1, bottomHex);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 64, 32);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return tex;
}

const oceanHashTSL = Fn(([p]: [any]) => {
  const q = fract(p.mul(vec2(127.1, 311.7)));
  const q2 = q.add(dot(q, q.add(34.5)));
  return fract(q2.x.mul(q2.y));
});

const oceanNoiseTSL = Fn(([p]: [any]) => {
  const i = floor(p);
  const f = fract(p);
  const u = f.mul(f).mul(vec2(3.0).sub(f.mul(2.0)));
  const a = oceanHashTSL(i);
  const b = oceanHashTSL(i.add(vec2(1.0, 0.0)));
  const c = oceanHashTSL(i.add(vec2(0.0, 1.0)));
  const d = oceanHashTSL(i.add(vec2(1.0, 1.0)));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
});

const ISLAND_MASK_SIZE = 128;
const SHORE_PAD_METERS = 44.0;
const SHORE_RANGE_METERS = 34.0;

export function buildAtmosphere(
  scene: THREE.Scene,
  sharedUniforms: SharedWorldUniforms,
  renderer?: THREE.WebGPURenderer
): AtmosphereSystem {
  let activePreset: TimeOfDayPreset = 'day';
  const current = cloneSnapshot(PRESETS.day);
  let target = PRESETS.day;
  let baseShadowExtent = 74;

  const fog = new THREE.FogExp2(current.fogColor.getHex(), current.fogDensity);
  scene.fog = fog;

  const sunLight = new THREE.DirectionalLight(current.sunColor, current.sunIntensity);
  sunLight.position.copy(current.sunDir).multiplyScalar(95);
  sunLight.castShadow = true;
  sunLight.shadow.mapSize.set(2048, 2048);
  sunLight.shadow.camera.near = 15;
  sunLight.shadow.camera.far = 280;
  sunLight.shadow.camera.left = -baseShadowExtent;
  sunLight.shadow.camera.right = baseShadowExtent;
  sunLight.shadow.camera.top = baseShadowExtent;
  sunLight.shadow.camera.bottom = -baseShadowExtent;
  sunLight.shadow.bias = -0.00042;
  sunLight.shadow.normalBias = 0.032;
  scene.add(sunLight);
  scene.add(sunLight.target);

  const hemiLight = new THREE.HemisphereLight(
    current.hemiSky,
    current.hemiGround,
    current.hemiIntensity
  );
  scene.add(hemiLight);

  const fillLight = new THREE.DirectionalLight(current.fillColor, current.fillIntensity);
  fillLight.position.set(-65, 38, -50);
  scene.add(fillLight);

  // ==========================================================================
  // 1. KAYKIT EQUIRRECTANGULAR SKYBOXES (Day / Morning / Sunset / Night) + IBL
  // ==========================================================================
  const daySkyTex: THREE.Texture = createFallbackSkyTexture('#6fb3f7', '#a8c9f7', '#9eb0ee');
  const morningSkyTex: THREE.Texture = createFallbackSkyTexture('#fff1dc', '#fad3b8', '#e8baa1');
  const nightSkyTex: THREE.Texture = createFallbackSkyTexture('#121c3e', '#1f2e60', '#23305c');

  const daySkyNode = texture(daySkyTex);
  const morningSkyNode = texture(morningSkyTex);
  const nightSkyNode = texture(nightSkyTex);

  const uSkyDay = uniform(current.skyWeights.day);
  const uSkyMorning = uniform(current.skyWeights.morning);
  const uSkySunset = uniform(current.skyWeights.sunset);
  const uSkyNight = uniform(current.skyWeights.night);
  const uSkyDrift = uniform(0.0);

  const envMapCache: Partial<Record<'day' | 'morning' | 'night', THREE.Texture>> = {};
  const applySkyEnvironment = (preset: TimeOfDayPreset) => {
    const key: 'day' | 'morning' | 'night' =
      preset === 'night' ? 'night' : preset === 'morning' || preset === 'sunset' ? 'morning' : 'day';
    const env = envMapCache[key];
    if (env) {
      scene.environment = env;
    }
  };

  const texLoader = new THREE.TextureLoader();
  const loadKayKitSky = (
    url: string,
    key: 'day' | 'morning' | 'night',
    texNode: ReturnType<typeof texture>
  ) => {
    texLoader.load(
      url,
      (loaded) => {
        loaded.colorSpace = THREE.SRGBColorSpace;
        loaded.wrapS = THREE.RepeatWrapping;
        loaded.wrapT = THREE.ClampToEdgeWrapping;
        loaded.anisotropy = 4;
        loaded.needsUpdate = true;
        texNode.value = loaded;

        // Bake skybox-matched IBL environment map so water, armor & gold reflect the actual sky!
        if (renderer) {
          try {
            loaded.mapping = THREE.EquirectangularReflectionMapping;
            const pmrem = new THREE.PMREMGenerator(renderer) as unknown as {
              fromEquirectangular: (tex: THREE.Texture) => THREE.RenderTarget;
              dispose: () => void;
            };
            const envRT = pmrem.fromEquirectangular(loaded);
            envMapCache[key] = envRT.texture;
            pmrem.dispose();
            applySkyEnvironment(activePreset);
          } catch (err) {
            console.warn(`PMREM bake skipped for ${key} skybox:`, err);
          }
        }
      },
      undefined,
      (err) => {
        console.warn(`Failed to load KayKit skybox ${url}:`, err);
      }
    );
  };

  loadKayKitSky('/assets/kaykit/skyboxes/skybox-day.png', 'day', daySkyNode);
  loadKayKitSky('/assets/kaykit/skyboxes/skybox-morning.png', 'morning', morningSkyNode);
  loadKayKitSky('/assets/kaykit/skyboxes/skybox-night.png', 'night', nightSkyNode);

  const uSkyTop = uniform(current.skyTop.clone());
  const uSkyMid = uniform(current.skyMid.clone());
  const uSkyHorizon = uniform(current.skyHorizon.clone());

  // Helper to evaluate the blended KayKit skybox at any equirectangular UV
  const sampleBlendedSkyUV = Fn(([skyUv]: [any]) => {
    const cDay = daySkyNode.sample(skyUv).rgb;
    const cMorning = morningSkyNode.sample(skyUv).rgb;
    // Rich warm amber-rose grading on the morning skybox for Sunset!
    const cSunset = cMorning.mul(vec3(1.04, 0.62, 0.50));
    const cNight = nightSkyNode.sample(skyUv).rgb;
    return cDay
      .mul(uSkyDay)
      .add(cMorning.mul(uSkyMorning))
      .add(cSunset.mul(uSkySunset))
      .add(cNight.mul(uSkyNight));
  });

  const skyMat = new THREE.MeshBasicNodeMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
  });
  skyMat.colorNode = Fn(() => {
    const baseUv = uv();
    const driftedUv = vec2(fract(baseUv.x.add(uSkyDrift)), clamp(baseUv.y, 0.002, 0.998));
    const skyCol = sampleBlendedSkyUV(driftedUv);
    // Soft horizon polish right where the ocean meets the sky dome
    const dir = normalize(positionLocal);
    const horizonBand = float(1.0).sub(smoothstep(0.0, 0.14, dir.y.abs()));
    return mix(skyCol, uSkyHorizon, horizonBand.mul(0.28));
  })();

  const skyDome = new THREE.Mesh(new THREE.SphereGeometry(820, 48, 32), skyMat);
  skyDome.renderOrder = -10;
  skyDome.frustumCulled = false;
  scene.add(skyDome);

  // ==========================================================================
  // 2. ANIMATED TSL STYLIZED ISLAND OCEAN (Surrounds the Island to the Horizon!)
  // ==========================================================================
  const islandMaskData = new Uint8Array(ISLAND_MASK_SIZE * ISLAND_MASK_SIZE * 4);
  for (let i = 0; i < ISLAND_MASK_SIZE * ISLAND_MASK_SIZE; i++) {
    islandMaskData[i * 4] = 255;
    islandMaskData[i * 4 + 1] = 0;
    islandMaskData[i * 4 + 2] = 0;
    islandMaskData[i * 4 + 3] = 255;
  }
  const islandMaskTex = new THREE.DataTexture(
    islandMaskData,
    ISLAND_MASK_SIZE,
    ISLAND_MASK_SIZE,
    THREE.RGBAFormat
  );
  islandMaskTex.wrapS = THREE.ClampToEdgeWrapping;
  islandMaskTex.wrapT = THREE.ClampToEdgeWrapping;
  islandMaskTex.magFilter = THREE.LinearFilter;
  islandMaskTex.minFilter = THREE.LinearFilter;
  islandMaskTex.needsUpdate = true;

  const uIslandExtent = uniform(154.0); // half-size covered by islandMaskTex
  const uOceanShallow = uniform(current.oceanShallow.clone());
  const uOceanDeep = uniform(current.oceanDeep.clone());
  const uOceanFoam = uniform(current.oceanFoam.clone());
  const uSunDir = uniform(current.sunDir.clone());
  const uSunColor = uniform(current.sunColor.clone());
  const uFogColor = uniform(current.fogColor.clone());

  const oceanMat = new THREE.MeshBasicNodeMaterial({
    fog: false,
  });

  // Gentle open-sea wave swell damped to 0 both near the island coastline AND near the far horizon!
  oceanMat.positionNode = Fn(() => {
    const pos = positionLocal.toVar();
    const maskUv = clamp(
      positionWorld.xz.add(uIslandExtent).div(uIslandExtent.mul(2.0)),
      0.0,
      1.0
    );
    const shoreDist = texture(islandMaskTex, maskUv).r;
    const distFromCam = length(positionWorld.xz.sub(cameraPosition.xz));
    const nearShoreFade = smoothstep(0.08, 0.45, shoreDist);
    const farHorizonFade = float(1.0).sub(smoothstep(210.0, 440.0, distFromCam));
    const waveMask = nearShoreFade.mul(farHorizonFade);
    const t = sharedUniforms.uTime;
    const w1 = sin(positionWorld.x.mul(0.085).add(t.mul(1.15))).mul(0.14);
    const w2 = cos(positionWorld.z.mul(0.072).sub(t.mul(0.92)).add(positionWorld.x.mul(0.03))).mul(0.10);
    // PlaneGeometry is rotated -PI/2 around X, so local Z is world +Y
    return vec3(pos.x, pos.y, pos.z.add(w1.add(w2).mul(waveMask)));
  })();

  oceanMat.colorNode = Fn(() => {
    const wp = positionWorld;
    const t = sharedUniforms.uTime;

    const maskUv = clamp(wp.xz.add(uIslandExtent).div(uIslandExtent.mul(2.0)), 0.0, 1.0);
    const maskSample = texture(islandMaskTex, maskUv);
    const inBounds = smoothstep(uIslandExtent.mul(0.92), uIslandExtent.mul(1.02), max(wp.x.abs(), wp.z.abs()));
    const shoreDist = mix(maskSample.r, float(1.0), inBounds);

    // Dual-scrolling stylized water ripples
    const uv1 = wp.xz.mul(0.095).add(vec2(t.mul(0.24), t.mul(0.16)));
    const uv2 = wp.xz.mul(0.145).sub(vec2(t.mul(0.18), t.mul(-0.22)));
    const n1 = oceanNoiseTSL(uv1);
    const n2 = oceanNoiseTSL(uv2);
    const ripple = n1.mul(0.58).add(n2.mul(0.42));

    // Perturbed stylized water normal for Fresnel sky reflection & sun specular glints
    const nx = n1.sub(0.5).mul(0.26).add(n2.sub(0.5).mul(0.18));
    const nz = n2.sub(0.5).mul(0.26).sub(n1.sub(0.5).mul(0.14));
    const waveNormal = normalize(vec3(nx, float(1.0), nz));

    // Shallow turquoise glow along the coastline transitioning into deep royal ocean
    const depthMix = smoothstep(0.04, 0.62, shoreDist);
    const baseWater = mix(uOceanShallow, uOceanDeep, depthMix);

    // Subtle painterly surface wave bands (harmonizes with KayKit's stylized look)
    const crestPattern = smoothstep(0.66, 0.86, ripple);
    const waterWithCrests = mix(baseWater, uOceanShallow.mul(1.22), crestPattern.mul(0.22));

    // Animated rhythmic white shoreline surf / foam waves hugging the exact island coast!
    const shoreNoise = oceanNoiseTSL(wp.xz.mul(0.24).add(vec2(t.mul(0.12), t.mul(-0.09))));
    const foamWavePhase = shoreDist.mul(18.0).sub(t.mul(2.2)).add(shoreNoise.mul(2.4));
    const foamRings = smoothstep(0.55, 0.92, sin(foamWavePhase));
    const shoreBand = float(1.0).sub(smoothstep(0.03, 0.34, shoreDist));
    const closeEdgeFoam = float(1.0).sub(smoothstep(0.0, 0.085, shoreDist));
    const foamMask = clamp(
      foamRings.mul(shoreBand).mul(0.62).add(closeEdgeFoam.mul(0.75)),
      0.0,
      1.0
    ).mul(smoothstep(0.0, 0.02, shoreDist.add(0.015)));

    // Fresnel reflection sampling the live KayKit skybox!
    const viewDir = normalize(cameraPosition.sub(wp));
    const ndotv = clamp(dot(waveNormal, viewDir), 0.0, 1.0);
    const fresnel = pow(float(1.0).sub(ndotv), 3.0).mul(0.58).add(0.08);
    const reflDir = normalize(reflect(viewDir.negate(), waveNormal));
    const reflUv = equirectUV(vec3(reflDir.x, max(reflDir.y, 0.03), reflDir.z));
    const skyRefl = sampleBlendedSkyUV(vec2(fract(reflUv.x.add(uSkyDrift)), clamp(reflUv.y, 0.02, 0.98)));

    // Crisp sun specular sparkle path across the waves
    const halfVec = normalize(uSunDir.add(viewDir));
    const spec = pow(max(dot(waveNormal, halfVec), 0.0), 72.0).mul(0.85);
    const specBroad = pow(max(dot(waveNormal, halfVec), 0.0), 16.0).mul(0.14);

    // Drifting cloud shadows matching the island
    const cloudShadow = createCloudShadowNode(sharedUniforms);

    const cRefl = mix(waterWithCrests, skyRefl, fresnel).mul(cloudShadow);
    const cSpec = cRefl.add(uSunColor.mul(spec.add(specBroad)));
    const cFoam = mix(cSpec, uOceanFoam, foamMask.mul(0.85));

    // Seamless pixel-exact blend into the KayKit skybox horizon along the view ray!
    const distFromCam = length(wp.xz.sub(cameraPosition.xz));
    const horizonFade = smoothstep(190.0, 540.0, distFromCam);
    const horizonDir = normalize(wp.sub(cameraPosition));
    const horizonUv = equirectUV(vec3(horizonDir.x, max(horizonDir.y, 0.004), horizonDir.z));
    const skyAtHorizon = sampleBlendedSkyUV(
      vec2(fract(horizonUv.x.add(uSkyDrift)), clamp(horizonUv.y, 0.002, 0.998))
    );
    const horizonExact = mix(skyAtHorizon, uSkyHorizon, float(0.28));
    return vec4(mix(cFoam, horizonExact, horizonFade), float(1.0));
  })();

  const oceanMesh = new THREE.Mesh(new THREE.PlaneGeometry(1320, 1320, 128, 128), oceanMat);
  oceanMesh.rotation.x = -Math.PI / 2;
  oceanMesh.position.y = WATER_Y - 0.03;
  oceanMesh.renderOrder = -8;
  oceanMesh.frustumCulled = false;
  oceanMesh.name = 'StylizedIslandOcean';
  scene.add(oceanMesh);

  // ==========================================================================
  // 3. Soft drifting low valley mist wisps strictly masked by active Fog of War
  // ==========================================================================
  const mistGroup = new THREE.Group();
  const mistTex = createValleyMistTexture();
  const uMistColor = uniform(current.fogColor.clone());
  const uMistOpacity = uniform(current.mistOpacity);

  const mistMat = new THREE.MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
  });
  mistMat.colorNode = uMistColor;
  mistMat.opacityNode = Fn(() => {
    const texA = texture(mistTex, uv()).a;
    const fowUV = clamp(
      positionWorld.xz.add(sharedUniforms.uMapSize.mul(0.5)).div(sharedUniforms.uMapSize),
      0.0,
      1.0
    );
    const vis = texture(sharedUniforms.fowTexture, fowUV).g;
    const fowMask = select(
      sharedUniforms.uFogOfWarEnabled.greaterThan(0.5),
      smoothstep(0.15, 0.85, vis),
      1.0
    );
    return texA.mul(uMistOpacity).mul(fowMask);
  })();

  const mistPlanes: { mesh: THREE.Mesh; baseX: number; baseZ: number; speed: number }[] = [];
  const rng = createRng(4041);
  for (let i = 0; i < 14; i++) {
    const size = 16 + rng() * 14;
    const plane = new THREE.Mesh(new THREE.PlaneGeometry(size, size), mistMat);
    plane.rotation.x = -Math.PI / 2;
    const bx = (rng() - 0.5) * 62;
    const bz = (rng() - 0.5) * 85;
    plane.position.set(bx, 1.0 + rng() * 1.4, bz);
    plane.renderOrder = 3;
    mistGroup.add(plane);
    mistPlanes.push({ mesh: plane, baseX: bx, baseZ: bz, speed: 0.35 + rng() * 0.45 });
  }
  scene.add(mistGroup);

  const bakeIslandShoreMask = (map: WorldMapData) => {
    const extent = map.halfMap + SHORE_PAD_METERS;
    uIslandExtent.value = extent;

    // Collect dry/coast hex centers so ocean foam hugs every beach & sea cliff accurately!
    const landX: number[] = [];
    const landZ: number[] = [];
    for (const cell of map.hexCells) {
      if (cell.biome === 'water') continue;
      landX.push(cell.cx);
      landZ.push(cell.cz);
    }

    const nLand = landX.length;
    const maxDistSq = (SHORE_RANGE_METERS + 3.0) * (SHORE_RANGE_METERS + 3.0);

    for (let iz = 0; iz < ISLAND_MASK_SIZE; iz++) {
      const wz = (iz / (ISLAND_MASK_SIZE - 1)) * (extent * 2) - extent;
      for (let ix = 0; ix < ISLAND_MASK_SIZE; ix++) {
        const wx = (ix / (ISLAND_MASK_SIZE - 1)) * (extent * 2) - extent;

        let minSq = maxDistSq;
        for (let k = 0; k < nLand; k++) {
          const dx = wx - landX[k];
          if (Math.abs(dx) > SHORE_RANGE_METERS + 3.0) continue;
          const dz = wz - landZ[k];
          const dSq = dx * dx + dz * dz;
          if (dSq < minSq) minSq = dSq;
        }

        // Subtract approximate hex radius (2.3m) so distance = 0 right at the outer shoreline
        const dist = Math.max(0, Math.sqrt(minSq) - 2.3);
        const normDist = Math.min(1, dist / SHORE_RANGE_METERS);
        const o = (iz * ISLAND_MASK_SIZE + ix) * 4;
        islandMaskData[o] = Math.round(normDist * 255);
        islandMaskData[o + 1] = dist <= 0.1 ? 255 : 0;
        islandMaskData[o + 2] = 0;
        islandMaskData[o + 3] = 255;
      }
    }
    islandMaskTex.needsUpdate = true;
  };

  let lastShadowExtent = baseShadowExtent;
  const shadowFocusTarget = new THREE.Vector3(0, 0, 0);

  const applyToLights = () => {
    sunLight.position.copy(shadowFocusTarget).addScaledVector(current.sunDir, 110);
    sunLight.target.position.copy(shadowFocusTarget);
    sunLight.target.updateMatrixWorld();
    sunLight.color.copy(current.sunColor);
    sunLight.intensity = current.sunIntensity;

    hemiLight.color.copy(current.hemiSky);
    hemiLight.groundColor.copy(current.hemiGround);
    hemiLight.intensity = current.hemiIntensity;

    fillLight.color.copy(current.fillColor);
    fillLight.intensity = current.fillIntensity;

    fog.color.copy(current.fogColor);
    fog.density = current.fogDensity;

    uSkyTop.value.copy(current.skyTop);
    uSkyMid.value.copy(current.skyMid);
    uSkyHorizon.value.copy(current.skyHorizon);
    uFogColor.value.copy(current.fogColor);
    uOceanShallow.value.copy(current.oceanShallow);
    uOceanDeep.value.copy(current.oceanDeep);
    uOceanFoam.value.copy(current.oceanFoam);
    uSunDir.value.copy(current.sunDir);
    uSunColor.value.copy(current.sunColor);

    uSkyDay.value = current.skyWeights.day;
    uSkyMorning.value = current.skyWeights.morning;
    uSkySunset.value = current.skyWeights.sunset;
    uSkyNight.value = current.skyWeights.night;

    sharedUniforms.uNightFactor.value = current.nightFactor;

    uMistColor.value.copy(current.fogColor).lerp(new THREE.Color('#ffffff'), 0.25);
    uMistOpacity.value = current.mistOpacity;
    mistGroup.visible = current.mistOpacity > 0.002;
  };

  applyToLights();

  return {
    current,
    sunLight,
    oceanMesh,
    setPreset(preset: TimeOfDayPreset) {
      activePreset = preset;
      target = PRESETS[preset];
      applySkyEnvironment(preset);
    },
    getPreset() {
      return activePreset;
    },
    setCloudsVisible(_visible: boolean) {},
    setMapScale(extent: number) {
      baseShadowExtent = extent;
      lastShadowExtent = extent;
      sunLight.shadow.camera.left = -extent;
      sunLight.shadow.camera.right = extent;
      sunLight.shadow.camera.top = extent;
      sunLight.shadow.camera.bottom = -extent;
      sunLight.shadow.camera.far = Math.max(260, extent * 3.2);
      sunLight.shadow.camera.updateProjectionMatrix();
    },
    setMapIsland(map: WorldMapData) {
      bakeIslandShoreMask(map);
    },
    update(
      dt: number,
      elapsed: number,
      camPos?: THREE.Vector3,
      camTarget?: THREE.Vector3,
      camDist?: number
    ) {
      const k = 1 - Math.exp(-dt * 3.0);
      current.sunDir.lerp(target.sunDir, k).normalize();
      current.sunColor.lerp(target.sunColor, k);
      current.sunIntensity += (target.sunIntensity - current.sunIntensity) * k;
      current.hemiSky.lerp(target.hemiSky, k);
      current.hemiGround.lerp(target.hemiGround, k);
      current.hemiIntensity += (target.hemiIntensity - current.hemiIntensity) * k;
      current.fillColor.lerp(target.fillColor, k);
      current.fillIntensity += (target.fillIntensity - current.fillIntensity) * k;
      current.skyTop.lerp(target.skyTop, k);
      current.skyMid.lerp(target.skyMid, k);
      current.skyHorizon.lerp(target.skyHorizon, k);
      current.fogColor.lerp(target.fogColor, k);
      current.fogDensity += (target.fogDensity - current.fogDensity) * k;
      current.oceanShallow.lerp(target.oceanShallow, k);
      current.oceanDeep.lerp(target.oceanDeep, k);
      current.oceanFoam.lerp(target.oceanFoam, k);
      current.nightFactor += (target.nightFactor - current.nightFactor) * k;
      current.exposure += (target.exposure - current.exposure) * k;
      current.bloomStrength += (target.bloomStrength - current.bloomStrength) * k;
      current.mistOpacity += (target.mistOpacity - current.mistOpacity) * k;

      current.skyWeights.day += (target.skyWeights.day - current.skyWeights.day) * k;
      current.skyWeights.morning += (target.skyWeights.morning - current.skyWeights.morning) * k;
      current.skyWeights.sunset += (target.skyWeights.sunset - current.skyWeights.sunset) * k;
      current.skyWeights.night += (target.skyWeights.night - current.skyWeights.night) * k;

      // Subtle slow cloud drift on the skybox
      uSkyDrift.value = (elapsed * 0.0022) % 1.0;

      // Keep sky dome & ocean centered around camera XZ so the horizon never clips or shows a seam
      if (camPos) {
        skyDome.position.set(camPos.x, 0, camPos.z);
        // Snap ocean mesh to grid spacing (~10.31m) so world-space wave vertices never shimmer
        const cellStep = 1320 / 128;
        oceanMesh.position.x = Math.round(camPos.x / cellStep) * cellStep;
        oceanMesh.position.z = Math.round(camPos.z / cellStep) * cellStep;
      }

      // Camera-tracking dynamic shadow frustum (texel-snapped -> 3-5x sharper shadows near units!)
      if (camTarget && camDist !== undefined) {
        const desiredExtent = Math.min(baseShadowExtent, Math.max(36, camDist * 0.92));
        if (Math.abs(desiredExtent - lastShadowExtent) > 2.5) {
          lastShadowExtent = desiredExtent;
          sunLight.shadow.camera.left = -desiredExtent;
          sunLight.shadow.camera.right = desiredExtent;
          sunLight.shadow.camera.top = desiredExtent;
          sunLight.shadow.camera.bottom = -desiredExtent;
          sunLight.shadow.camera.updateProjectionMatrix();
        }
        const texelWorld = (lastShadowExtent * 2) / 2048;
        const snap = Math.max(0.5, texelWorld * 4);
        shadowFocusTarget.set(
          Math.round(camTarget.x / snap) * snap,
          0,
          Math.round(camTarget.z / snap) * snap
        );
      }

      applyToLights();

      if (mistGroup.visible) {
        for (let i = 0; i < mistPlanes.length; i++) {
          const mp = mistPlanes[i];
          mp.mesh.position.x = mp.baseX + Math.sin(elapsed * 0.14 * mp.speed + i) * 3.5;
          mp.mesh.position.z = mp.baseZ + Math.cos(elapsed * 0.11 * mp.speed + i) * 2.5;
        }
      }
    },
  };
}
