import * as THREE from 'three/webgpu';
import {
  Fn,
  clamp,
  dot,
  floor,
  fract,
  length,
  mix,
  mod,
  normalize,
  positionLocal,
  positionWorld,
  select,
  smoothstep,
  texture,
  uniform,
  uv,
  vec2,
} from 'three/tsl';
import { createRng } from './mapData';
import type { SharedWorldUniforms } from './tslShaders';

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
  nightFactor: number;
  exposure: number;
  bloomStrength: number;
  mistOpacity: number;
}

const PRESETS: Record<TimeOfDayPreset, LightingSnapshot> = {
  morning: {
    sunDir: new THREE.Vector3(0.76, 0.36, -0.54).normalize(),
    sunColor: new THREE.Color('#ffd099'),
    sunIntensity: 1.78,
    hemiSky: new THREE.Color('#8bb8eb'),
    hemiGround: new THREE.Color('#38452c'),
    hemiIntensity: 0.54,
    fillColor: new THREE.Color('#8cb4e8'),
    fillIntensity: 0.22,
    skyTop: new THREE.Color('#232323'),
    skyMid: new THREE.Color('#2c2c2c'),
    skyHorizon: new THREE.Color('#343434'),
    fogColor: new THREE.Color('#2c2c2c'),
    fogDensity: 0.0006,
    nightFactor: 0.14,
    exposure: 0.90,
    bloomStrength: 0.14,
    mistOpacity: 0.04,
  },
  day: {
    sunDir: new THREE.Vector3(0.56, 0.72, 0.40).normalize(),
    sunColor: new THREE.Color('#fff7e8'),
    sunIntensity: 2.05,
    hemiSky: new THREE.Color('#7ec2ff'),
    hemiGround: new THREE.Color('#27401c'),
    hemiIntensity: 0.52,
    fillColor: new THREE.Color('#70a8e8'),
    fillIntensity: 0.16,
    skyTop: new THREE.Color('#282828'),
    skyMid: new THREE.Color('#313131'),
    skyHorizon: new THREE.Color('#363636'),
    fogColor: new THREE.Color('#313131'),
    fogDensity: 0.0001,
    nightFactor: 0.0,
    exposure: 0.94,
    bloomStrength: 0.0,
    mistOpacity: 0.0,
  },
  sunset: {
    sunDir: new THREE.Vector3(-0.78, 0.24, 0.58).normalize(),
    sunColor: new THREE.Color('#ff893b'),
    sunIntensity: 1.92,
    hemiSky: new THREE.Color('#c97082'),
    hemiGround: new THREE.Color('#2e202b'),
    hemiIntensity: 0.48,
    fillColor: new THREE.Color('#6474bd'),
    fillIntensity: 0.26,
    skyTop: new THREE.Color('#1d1c1d'),
    skyMid: new THREE.Color('#262425'),
    skyHorizon: new THREE.Color('#2e2b2c'),
    fogColor: new THREE.Color('#262425'),
    fogDensity: 0.0008,
    nightFactor: 0.55,
    exposure: 0.90,
    bloomStrength: 0.28,
    mistOpacity: 0.04,
  },
  night: {
    sunDir: new THREE.Vector3(-0.42, 0.68, -0.60).normalize(),
    sunColor: new THREE.Color('#82aef5'),
    sunIntensity: 0.74,
    hemiSky: new THREE.Color('#1f345e'),
    hemiGround: new THREE.Color('#0f1624'),
    hemiIntensity: 0.46,
    fillColor: new THREE.Color('#2c477d'),
    fillIntensity: 0.20,
    skyTop: new THREE.Color('#0e0f11'),
    skyMid: new THREE.Color('#151618'),
    skyHorizon: new THREE.Color('#1c1d20'),
    fogColor: new THREE.Color('#151618'),
    fogDensity: 0.0012,
    nightFactor: 1.0,
    exposure: 0.92,
    bloomStrength: 0.46,
    mistOpacity: 0.05,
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
    nightFactor: s.nightFactor,
    exposure: s.exposure,
    bloomStrength: s.bloomStrength,
    mistOpacity: s.mistOpacity,
  };
}

export interface AtmosphereSystem {
  current: LightingSnapshot;
  sunLight: THREE.DirectionalLight;
  setPreset: (preset: TimeOfDayPreset) => void;
  getPreset: () => TimeOfDayPreset;
  setCloudsVisible: (visible: boolean) => void;
  setMapScale: (shadowExtent: number) => void;
  update: (dt: number, elapsed: number) => void;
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

const hexHashTSL = Fn(([p]: [any]) => {
  const q = fract(p.mul(vec2(127.1, 311.7)));
  const q2 = q.add(dot(q, q.add(34.5)));
  return fract(q2.x.mul(q2.y));
});

export function buildAtmosphere(
  scene: THREE.Scene,
  sharedUniforms: SharedWorldUniforms
): AtmosphereSystem {
  let activePreset: TimeOfDayPreset = 'day';
  const current = cloneSnapshot(PRESETS.day);
  let target = PRESETS.day;

  const fog = new THREE.FogExp2(current.fogColor.getHex(), current.fogDensity);
  scene.fog = fog;

  const sunLight = new THREE.DirectionalLight(current.sunColor, current.sunIntensity);
  sunLight.position.copy(current.sunDir).multiplyScalar(95);
  sunLight.castShadow = true;
  sunLight.shadow.mapSize.set(2048, 2048);
  sunLight.shadow.camera.near = 15;
  sunLight.shadow.camera.far = 260;
  const shadowExtent = 74;
  sunLight.shadow.camera.left = -shadowExtent;
  sunLight.shadow.camera.right = shadowExtent;
  sunLight.shadow.camera.top = shadowExtent;
  sunLight.shadow.camera.bottom = -shadowExtent;
  sunLight.shadow.bias = -0.00045;
  sunLight.shadow.normalBias = 0.035;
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

  // 1. Clean Dark Matte Studio Sky Dome (TSL MeshBasicNodeMaterial)
  const uSkyTop = uniform(current.skyTop.clone());
  const uSkyMid = uniform(current.skyMid.clone());
  const uSkyHorizon = uniform(current.skyHorizon.clone());

  const skyMat = new THREE.MeshBasicNodeMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
  });
  skyMat.colorNode = Fn(() => {
    const dir = normalize(positionLocal);
    const h = clamp(dir.y, -0.15, 1.0);
    const c1 = mix(uSkyHorizon, uSkyMid, smoothstep(-0.05, 0.25, h));
    return mix(c1, uSkyTop, smoothstep(0.20, 0.85, h));
  })();

  const skyDome = new THREE.Mesh(new THREE.SphereGeometry(520, 32, 20), skyMat);
  skyDome.renderOrder = -10;
  scene.add(skyDome);

  // 2. KayKit-style Matte Graphite 1:1 Hex Studio Backdrop (TSL MeshBasicNodeMaterial)
  const uBackdropBase = uniform(current.skyMid.clone());
  const backdropMat = new THREE.MeshBasicNodeMaterial({ fog: false });
  backdropMat.colorNode = Fn(() => {
    // Exact 1:1 terrain hex size (HEX_R = 2.6 -> flat width = 2.6 * sqrt(3))
    const p = positionWorld.xz.div(2.6 * 1.7320508);
    const r = vec2(1.0, 1.7320508);
    const h = r.mul(0.5);
    const a = mod(p, r).sub(h);
    const b = mod(p.sub(h), r).sub(h);
    const gv = select(dot(a, a).lessThan(dot(b, b)), a, b);
    const id = p.sub(gv);
    const hashVal = hexHashTSL(floor(id.mul(2.0).add(0.5)));

    // 4 subtle matte graphite tones (no pitch-black tiles, zero seams!)
    const bucket = floor(hashVal.mul(4.0)).div(3.0);
    const tileTone = mix(0.84, 1.18, bucket);
    const baseCol = uBackdropBase.mul(tileTone);

    const dist = length(positionWorld.xz);
    const fade = smoothstep(140.0, 420.0, dist);
    return mix(baseCol, uBackdropBase.mul(0.92), fade);
  })();

  const hexBackdrop = new THREE.Mesh(new THREE.PlaneGeometry(1100, 1100), backdropMat);
  hexBackdrop.rotation.x = -Math.PI / 2;
  hexBackdrop.position.y = -5.6;
  hexBackdrop.renderOrder = -9;
  scene.add(hexBackdrop);

  // 3. Soft drifting low valley mist wisps strictly masked by active Fog of War (TSL)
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

  const applyToLights = () => {
    sunLight.position.copy(current.sunDir).multiplyScalar(95);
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
    uBackdropBase.value.copy(current.skyMid);

    sharedUniforms.uNightFactor.value = current.nightFactor;

    uMistColor.value.copy(current.fogColor).lerp(new THREE.Color('#ffffff'), 0.25);
    uMistOpacity.value = current.mistOpacity;
    mistGroup.visible = current.mistOpacity > 0.002;
  };

  applyToLights();

  return {
    current,
    sunLight,
    setPreset(preset: TimeOfDayPreset) {
      activePreset = preset;
      target = PRESETS[preset];
    },
    getPreset() {
      return activePreset;
    },
    setCloudsVisible(_visible: boolean) {},
    setMapScale(extent: number) {
      sunLight.shadow.camera.left = -extent;
      sunLight.shadow.camera.right = extent;
      sunLight.shadow.camera.top = extent;
      sunLight.shadow.camera.bottom = -extent;
      sunLight.shadow.camera.far = Math.max(240, extent * 3.2);
      sunLight.shadow.camera.updateProjectionMatrix();
    },
    update(dt: number, elapsed: number) {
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
      current.nightFactor += (target.nightFactor - current.nightFactor) * k;
      current.exposure += (target.exposure - current.exposure) * k;
      current.bloomStrength += (target.bloomStrength - current.bloomStrength) * k;
      current.mistOpacity += (target.mistOpacity - current.mistOpacity) * k;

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
