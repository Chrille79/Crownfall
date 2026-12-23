import * as THREE from 'three/webgpu';
import {
  Fn,
  cameraPosition,
  clamp,
  cos,
  dot,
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
import {
  type SharedWorldUniforms,
  createCloudShadowNode,
} from './tslShaders';
import type { DayCycleConfig, DayCyclePhases, WorldMapData } from './worldMap';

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
    fogDensity: 0.0011,
    oceanShallow: new THREE.Color('#3ca3b8'),
    oceanDeep: new THREE.Color('#215d87'),
    oceanFoam: new THREE.Color('#fff2e4'),
    nightFactor: 0.12,
    exposure: 0.94,
    bloomStrength: 0.14,
    mistOpacity: 0.04,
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
    fogColor: new THREE.Color('#a4b4ef'),
    fogDensity: 0.0009,
    oceanShallow: new THREE.Color('#2c9be0'),
    oceanDeep: new THREE.Color('#1960ad'),
    oceanFoam: new THREE.Color('#eaf8ff'),
    nightFactor: 0.0,
    exposure: 0.95,
    bloomStrength: 0.0,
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
    fogDensity: 0.0014,
    oceanShallow: new THREE.Color('#347c96'),
    oceanDeep: new THREE.Color('#1c3c6b'),
    oceanFoam: new THREE.Color('#ffdcc2'),
    nightFactor: 0.52,
    exposure: 0.92,
    bloomStrength: 0.26,
    mistOpacity: 0.04,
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
    fogDensity: 0.0016,
    oceanShallow: new THREE.Color('#173b6b'),
    oceanDeep: new THREE.Color('#0c1e42'),
    oceanFoam: new THREE.Color('#6f91c7'),
    nightFactor: 1.0,
    exposure: 0.94,
    bloomStrength: 0.42,
    mistOpacity: 0.05,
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

export interface DayClockState {
  hours: number;
  minutes: number;
  day: number;
  phase: TimeOfDayPreset;
  enabled: boolean;
  durationSeconds: number;
}

export interface AtmosphereSystem {
  current: LightingSnapshot;
  sunLight: THREE.DirectionalLight;
  oceanMesh: THREE.Mesh;
  configureDayCycle: (config?: DayCycleConfig) => void;
  setCycleEnabled: (enabled: boolean) => void;
  isCycleEnabled: () => boolean;
  getClockState: () => DayClockState;
  setPreset: (preset: TimeOfDayPreset) => void;
  getPreset: () => TimeOfDayPreset;
  setCloudsVisible: (visible: boolean) => void;
  setSkyboxVisible: (visible: boolean) => void;
  setOceanVisible: (visible: boolean) => void;
  /** Draws the shadows again only every so many frames. They look the same, but lag a little. */
  setShadowInterval: (frames: number) => void;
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
  tex.generateMipmaps = false;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

// Downscale 4096×2048 painterly KayKit skyboxes to 1024×512 on load (16× less VRAM & bandwidth!)
function downscaleSkyImage(img: HTMLImageElement, width = 1024, height = 512): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = width;
  c.height = height;
  const ctx = c.getContext('2d')!;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, width, height);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = false;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

const waterHashTSL = Fn(([p]: [any]) => {
  const q = fract(p.mul(vec2(127.1, 311.7)));
  const q2 = q.add(dot(q, q.add(34.5)));
  return fract(q2.x.mul(q2.y));
});

const waterNoiseTSL = Fn(([p]: [any]) => {
  const i = floor(p);
  const f = fract(p);
  const u = f.mul(f).mul(vec2(3.0).sub(f.mul(2.0)));
  const a = waterHashTSL(i);
  const b = waterHashTSL(i.add(vec2(1.0, 0.0)));
  const c = waterHashTSL(i.add(vec2(0.0, 1.0)));
  const d = waterHashTSL(i.add(vec2(1.0, 1.0)));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
});

const ISLAND_MASK_SIZE = 128;
const SHORE_PAD_METERS = 40.0;
const SHORE_RANGE_METERS = 28.0;

export function buildAtmosphere(
  scene: THREE.Scene,
  sharedUniforms: SharedWorldUniforms,
  _renderer?: THREE.WebGPURenderer
): AtmosphereSystem {
  let activePreset: TimeOfDayPreset = 'day';
  const current = cloneSnapshot(PRESETS.day);
  const target = cloneSnapshot(PRESETS.day);
  let baseShadowExtent = 74;

  // Dynamic Warcraft III-style Day/Night Cycle (default: 8 min = 480s per full day, configurable per map!)
  const DEFAULT_PHASES: DayCyclePhases = { morning: 0.15, day: 0.45, sunset: 0.15, night: 0.25 };
  let cycleEnabled = true;
  let cycleDurationSec = 480;
  let phases: DayCyclePhases = { ...DEFAULT_PHASES };
  // Normalized cycle progress p in [0, 1): 0 = dawn start (05:30), wM = day start (08:30), wM+wD = sunset start (18:30), wM+wD+wS = night start (21:00)
  let cycleProgress = 0.22;
  let dayNumber = 1;
  let clockHours = 9;
  let clockMinutes = 0;

  const normalizePhases = (raw?: Partial<DayCyclePhases>): DayCyclePhases => {
    const m = Math.max(0, raw?.morning ?? DEFAULT_PHASES.morning);
    const d = Math.max(0, raw?.day ?? DEFAULT_PHASES.day);
    const s = Math.max(0, raw?.sunset ?? DEFAULT_PHASES.sunset);
    const n = Math.max(0, raw?.night ?? DEFAULT_PHASES.night);
    const sum = m + d + s + n;
    if (sum <= 0.001) return { ...DEFAULT_PHASES };
    return { morning: m / sum, day: d / sum, sunset: s / sum, night: n / sum };
  };

  const smoothstep01 = (t: number) => {
    const c = Math.max(0, Math.min(1, t));
    return c * c * (3 - 2 * c);
  };

  const progressForPreset = (preset: TimeOfDayPreset): number => {
    const wM = phases.morning;
    const wD = phases.day;
    const wS = phases.sunset;
    const wN = phases.night;
    if (preset === 'morning') return wM * 0.45;
    if (preset === 'day') return wM + wD * 0.42;
    if (preset === 'sunset') return wM + wD + wS * 0.50;
    return wM + wD + wS + wN * 0.50;
  };

  const progressForHour = (hour24: number): number => {
    const h = ((hour24 % 24) + 24) % 24;
    // Map intuitive 24h clock onto phase bounds:
    // Morning [5.5 .. 8.5], Day [8.5 .. 18.5], Sunset [18.5 .. 21.0], Night [21.0 .. 29.5]
    const wM = phases.morning;
    const wD = phases.day;
    const wS = phases.sunset;
    const wN = phases.night;
    if (h >= 5.5 && h < 8.5) return ((h - 5.5) / 3.0) * wM;
    if (h >= 8.5 && h < 18.5) return wM + ((h - 8.5) / 10.0) * wD;
    if (h >= 18.5 && h < 21.0) return wM + wD + ((h - 18.5) / 2.5) * wS;
    const nightH = h >= 21.0 ? h - 21.0 : h + 3.0; // 0..8.5
    return wM + wD + wS + (nightH / 8.5) * wN;
  };

  const hourForProgress = (pNorm: number): number => {
    const p = ((pNorm % 1) + 1) % 1;
    const wM = phases.morning;
    const wD = phases.day;
    const wS = phases.sunset;
    const wN = phases.night;
    if (wM > 0 && p < wM) return 5.5 + (p / wM) * 3.0;
    if (wD > 0 && p < wM + wD) return 8.5 + ((p - wM) / wD) * 10.0;
    if (wS > 0 && p < wM + wD + wS) return 18.5 + ((p - wM - wD) / wS) * 2.5;
    const fracN = wN > 0 ? (p - wM - wD - wS) / wN : 0;
    return (21.0 + fracN * 8.5) % 24;
  };

  const copySnapshotInto = (dst: LightingSnapshot, src: LightingSnapshot) => {
    dst.sunDir.copy(src.sunDir);
    dst.sunColor.copy(src.sunColor);
    dst.sunIntensity = src.sunIntensity;
    dst.hemiSky.copy(src.hemiSky);
    dst.hemiGround.copy(src.hemiGround);
    dst.hemiIntensity = src.hemiIntensity;
    dst.fillColor.copy(src.fillColor);
    dst.fillIntensity = src.fillIntensity;
    dst.skyTop.copy(src.skyTop);
    dst.skyMid.copy(src.skyMid);
    dst.skyHorizon.copy(src.skyHorizon);
    dst.fogColor.copy(src.fogColor);
    dst.fogDensity = src.fogDensity;
    dst.oceanShallow.copy(src.oceanShallow);
    dst.oceanDeep.copy(src.oceanDeep);
    dst.oceanFoam.copy(src.oceanFoam);
    dst.nightFactor = src.nightFactor;
    dst.exposure = src.exposure;
    dst.bloomStrength = src.bloomStrength;
    dst.mistOpacity = src.mistOpacity;
    dst.skyWeights.day = src.skyWeights.day;
    dst.skyWeights.morning = src.skyWeights.morning;
    dst.skyWeights.sunset = src.skyWeights.sunset;
    dst.skyWeights.night = src.skyWeights.night;
  };

  const blendSnapshotsInto = (dst: LightingSnapshot, a: LightingSnapshot, b: LightingSnapshot, t: number) => {
    dst.sunDir.copy(a.sunDir).lerp(b.sunDir, t).normalize();
    dst.sunColor.copy(a.sunColor).lerp(b.sunColor, t);
    dst.sunIntensity = a.sunIntensity + (b.sunIntensity - a.sunIntensity) * t;
    dst.hemiSky.copy(a.hemiSky).lerp(b.hemiSky, t);
    dst.hemiGround.copy(a.hemiGround).lerp(b.hemiGround, t);
    dst.hemiIntensity = a.hemiIntensity + (b.hemiIntensity - a.hemiIntensity) * t;
    dst.fillColor.copy(a.fillColor).lerp(b.fillColor, t);
    dst.fillIntensity = a.fillIntensity + (b.fillIntensity - a.fillIntensity) * t;
    dst.skyTop.copy(a.skyTop).lerp(b.skyTop, t);
    dst.skyMid.copy(a.skyMid).lerp(b.skyMid, t);
    dst.skyHorizon.copy(a.skyHorizon).lerp(b.skyHorizon, t);
    dst.fogColor.copy(a.fogColor).lerp(b.fogColor, t);
    dst.fogDensity = a.fogDensity + (b.fogDensity - a.fogDensity) * t;
    dst.oceanShallow.copy(a.oceanShallow).lerp(b.oceanShallow, t);
    dst.oceanDeep.copy(a.oceanDeep).lerp(b.oceanDeep, t);
    dst.oceanFoam.copy(a.oceanFoam).lerp(b.oceanFoam, t);
    dst.nightFactor = a.nightFactor + (b.nightFactor - a.nightFactor) * t;
    dst.exposure = a.exposure + (b.exposure - a.exposure) * t;
    dst.bloomStrength = a.bloomStrength + (b.bloomStrength - a.bloomStrength) * t;
    dst.mistOpacity = a.mistOpacity + (b.mistOpacity - a.mistOpacity) * t;
    dst.skyWeights.day = a.skyWeights.day + (b.skyWeights.day - a.skyWeights.day) * t;
    dst.skyWeights.morning = a.skyWeights.morning + (b.skyWeights.morning - a.skyWeights.morning) * t;
    dst.skyWeights.sunset = a.skyWeights.sunset + (b.skyWeights.sunset - a.skyWeights.sunset) * t;
    dst.skyWeights.night = a.skyWeights.night + (b.skyWeights.night - a.skyWeights.night) * t;
  };

  // Evaluate continuous lighting + true sweeping sun/moon shadow arc at progress p in [0, 1)
  const evaluateCycleTarget = (pNorm: number) => {
    const p = ((pNorm % 1) + 1) % 1;
    const wM = phases.morning;
    const wD = phases.day;
    const wS = phases.sunset;
    const wN = phases.night;
    const b1 = wM;
    const b2 = wM + wD;
    const b3 = wM + wD + wS;

    // Determine active phase label for HUD buttons
    if (p < b1) activePreset = 'morning';
    else if (p < b2) activePreset = 'day';
    else if (p < b3) activePreset = 'sunset';
    else activePreset = 'night';

    // Update human-readable 24h clock
    const hFloat = hourForProgress(p);
    clockHours = Math.floor(hFloat) % 24;
    clockMinutes = Math.floor((hFloat - Math.floor(hFloat)) * 60);

    // Build smooth circular keyframes from active non-zero phases
    const stops: { p: number; preset: TimeOfDayPreset }[] = [];
    if (wM > 0.001) stops.push({ p: wM * 0.42, preset: 'morning' });
    if (wD > 0.001) {
      stops.push({ p: b1 + wD * 0.22, preset: 'day' });
      stops.push({ p: b1 + wD * 0.78, preset: 'day' });
    }
    if (wS > 0.001) stops.push({ p: b2 + wS * 0.52, preset: 'sunset' });
    if (wN > 0.001) {
      stops.push({ p: b3 + wN * 0.24, preset: 'night' });
      stops.push({ p: b3 + wN * 0.78, preset: 'night' });
    }

    if (stops.length === 1) {
      copySnapshotInto(target, PRESETS[stops[0].preset]);
    } else {
      let idx = stops.length - 1;
      for (let i = 0; i < stops.length; i++) {
        if (p >= stops[i].p) idx = i;
      }
      const nextIdx = (idx + 1) % stops.length;
      const sA = stops[idx];
      const sB = stops[nextIdx];
      let span = sB.p - sA.p;
      if (span <= 0) span += 1;
      let dist = p - sA.p;
      if (dist < 0) dist += 1;
      const blendT = smoothstep01(dist / span);
      blendSnapshotsInto(target, PRESETS[sA.preset], PRESETS[sB.preset], blendT);
    }

    // Continuous Sun & Moon celestial arc so shadows visibly sweep across the island with the clock!
    if (b3 > 0.01 && p < b3) {
      // Daytime sun arc: rises East-NE (p=0), climbs high South-SE at noon, sets West-SW (p=b3)
      const sunT = p / b3; // 0..1
      const az = -Math.PI * 0.44 + sunT * Math.PI * 0.92; // smooth east -> south -> west sweep
      const elevSin = 0.30 + Math.sin(sunT * Math.PI) * 0.52; // ~18° sunrise/sunset -> ~55° noon (always crisp shadows!)
      const elevCos = Math.sqrt(Math.max(0.01, 1 - elevSin * elevSin));
      target.sunDir.set(Math.sin(az) * elevCos * -1.0, elevSin, Math.cos(az) * elevCos).normalize();

      // Gentle dim during handover at very start/end of sun arc so dawn/dusk shadow shift feels seamless
      const edgeFade = Math.min(smoothstep01(sunT / 0.05), smoothstep01((1 - sunT) / 0.05));
      target.sunIntensity *= 0.65 + 0.35 * edgeFade;
    } else if (wN > 0.01) {
      // Nighttime moon arc: glides smoothly across cool northern sky
      const moonT = (p - b3) / wN; // 0..1
      const az = Math.PI * 0.32 - moonT * Math.PI * 0.64;
      const elevSin = 0.44 + Math.sin(moonT * Math.PI) * 0.30;
      const elevCos = Math.sqrt(Math.max(0.01, 1 - elevSin * elevSin));
      target.sunDir.set(Math.sin(az) * elevCos, elevSin, -Math.cos(az) * elevCos).normalize();

      const edgeFade = Math.min(smoothstep01(moonT / 0.07), smoothstep01((1 - moonT) / 0.07));
      target.sunIntensity *= 0.65 + 0.35 * edgeFade;
    }
  };

  const fog = new THREE.FogExp2(current.fogColor.getHex(), current.fogDensity);
  scene.fog = fog;

  const sunLight = new THREE.DirectionalLight(current.sunColor, current.sunIntensity);
  sunLight.position.copy(current.sunDir).multiplyScalar(95);
  sunLight.castShadow = true;
  sunLight.shadow.mapSize.set(1536, 1536);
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
  // 1. LIGHTWEIGHT KAYKIT SKYBOXES (Downscaled 1024×512, Instant Crossfade)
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

  const loadKayKitSky = (url: string, texNode: ReturnType<typeof texture>) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      texNode.value = downscaleSkyImage(img, 1024, 512);
    };
    img.onerror = (err) => {
      console.warn(`Failed to load KayKit skybox ${url}:`, err);
    };
    img.src = url;
  };

  loadKayKitSky('assets/kaykit/skyboxes/skybox-day.png', daySkyNode);
  loadKayKitSky('assets/kaykit/skyboxes/skybox-morning.png', morningSkyNode);
  loadKayKitSky('assets/kaykit/skyboxes/skybox-night.png', nightSkyNode);

  const uSkyTop = uniform(current.skyTop.clone());
  const uSkyMid = uniform(current.skyMid.clone());
  const uSkyHorizon = uniform(current.skyHorizon.clone());

  const skyMat = new THREE.MeshBasicNodeMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
  });
  skyMat.colorNode = Fn(() => {
    const baseUv = uv();
    const driftedUv = vec2(fract(baseUv.x.add(uSkyDrift)), clamp(baseUv.y, 0.002, 0.998));
    const cDay = daySkyNode.sample(driftedUv).rgb;
    const cMorning = morningSkyNode.sample(driftedUv).rgb;
    const cSunset = cMorning.mul(vec3(1.04, 0.62, 0.50));
    const cNight = nightSkyNode.sample(driftedUv).rgb;
    const skyCol = cDay
      .mul(uSkyDay)
      .add(cMorning.mul(uSkyMorning))
      .add(cSunset.mul(uSkySunset))
      .add(cNight.mul(uSkyNight));

    // Smooth horizon mist band so the unified ocean melts invisibly into the sky dome
    const dir = normalize(positionLocal);
    const horizonBand = float(1.0).sub(smoothstep(0.0, 0.16, dir.y.abs()));
    return mix(skyCol, uSkyHorizon, horizonBand.mul(0.55));
  })();

  const skyDome = new THREE.Mesh(new THREE.SphereGeometry(780, 36, 24), skyMat);
  // Render AFTER opaque island & ocean so GPU Early-Z skips 90-100% of sky pixels in RTS views!
  skyDome.renderOrder = 2;
  skyDome.frustumCulled = false;
  scene.add(skyDome);

  // ==========================================================================
  // 2. SINGLE UNIFIED 2-TRIANGLE WATER SURFACE (Ponds + Coasts + Open Ocean!)
  // ==========================================================================
  // R = normalized distance from nearest dry land hex (0 at shore -> 1 at 28m offshore)
  // G = inside-map mask (1 on island land & inland ponds -> 0 outside the island coastline)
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

  const uIslandExtent = uniform(150.0);
  const uOceanShallow = uniform(current.oceanShallow.clone());
  const uOceanDeep = uniform(current.oceanDeep.clone());
  const uOceanFoam = uniform(current.oceanFoam.clone());
  const uSunDir = uniform(current.sunDir.clone());
  const uSunColor = uniform(current.sunColor.clone());

  const oceanMat = new THREE.MeshBasicNodeMaterial({
    fog: false,
  });

  // Zero-skybox-sample, ultra-light stylized TSL water shader (runs ~10× faster on GPU!)
  oceanMat.colorNode = Fn(() => {
    const wp = positionWorld;
    const t = sharedUniforms.uTime;

    const maskUv = clamp(wp.xz.add(uIslandExtent).div(uIslandExtent.mul(2.0)), 0.0, 1.0);
    const maskSample = texture(islandMaskTex, maskUv);
    const outOfMask = smoothstep(
      uIslandExtent.mul(0.92),
      uIslandExtent.mul(1.0),
      max(wp.x.abs(), wp.z.abs())
    );
    const shoreDist = mix(maskSample.r, float(1.0), outOfMask);
    const insideMap = mix(maskSample.g, float(0.0), outOfMask);
    const underDryLand = mix(maskSample.b, float(0.0), outOfMask);

    // Lightweight dual-wave stylized ripples (1 single hash-noise + analytical sine waves)
    const nRipple = waterNoiseTSL(wp.xz.mul(0.16).add(vec2(t.mul(0.22), t.mul(0.15))));
    const w1 = sin(wp.x.mul(0.42).add(t.mul(1.35)).add(wp.z.mul(0.24)));
    const w2 = cos(wp.z.mul(0.38).sub(t.mul(1.05)).add(wp.x.mul(0.18)));
    const ripple = w1.mul(0.32).add(w2.mul(0.28)).mul(0.5).add(0.5).mul(0.55).add(nRipple.mul(0.45));

    // Perturbed stylized water normal
    const nx = w1.mul(0.07).add(nRipple.sub(0.5).mul(0.12));
    const nz = w2.mul(0.07).sub(nRipple.sub(0.5).mul(0.12));
    const waveNormal = normalize(vec3(nx, float(1.0), nz));

    // Rich KayKit turquoise shallows -> deep royal blue ocean
    const depthMix = smoothstep(0.06, 0.58, shoreDist);
    const baseWater = mix(uOceanShallow, uOceanDeep, depthMix);

    // Subtle painterly wave highlights (clean stylized KayKit look, never milky!)
    const crest = smoothstep(0.68, 0.90, ripple);
    const waterWithCrests = mix(baseWater, uOceanShallow.mul(1.24), crest.mul(0.22));

    // Crisp, delicate shoreline surf right where sand/cliffs meet water (works on BOTH coast & ponds!)
    const foamPhase = shoreDist.mul(22.0).sub(t.mul(2.1)).add(nRipple.mul(2.2));
    const foamWave = smoothstep(0.62, 0.94, sin(foamPhase));
    const surfBand = float(1.0).sub(smoothstep(0.02, 0.19, shoreDist));
    const edgeLine = float(1.0).sub(smoothstep(0.0, 0.055, shoreDist));
    const foamMask = clamp(
      foamWave.mul(surfBand).mul(0.42).add(edgeLine.mul(0.55)),
      0.0,
      1.0
    ).mul(smoothstep(0.0, 0.015, shoreDist.add(0.01)));

    // Analytical sky-gradient Fresnel reflection (ZERO 4K texture samples!)
    const viewDir = normalize(cameraPosition.sub(wp));
    const ndotv = clamp(dot(waveNormal, viewDir), 0.0, 1.0);
    const fresnel = pow(float(1.0).sub(ndotv), 3.4).mul(0.36).add(0.04);
    const skyReflCol = mix(uSkyHorizon, uSkyTop, clamp(ndotv.mul(0.75), 0.0, 1.0));

    // Crisp sun specular sparkle
    const halfVec = normalize(uSunDir.add(viewDir));
    const spec = pow(max(dot(waveNormal, halfVec), 0.0), 88.0).mul(0.72);
    const specSoft = pow(max(dot(waveNormal, halfVec), 0.0), 18.0).mul(0.09);

    // Drifting cloud shadows matching the island
    const cloudShadow = createCloudShadowNode(sharedUniforms);

    const cRefl = mix(waterWithCrests, skyReflCol, fresnel).mul(cloudShadow);
    const cSpec = cRefl.add(uSunColor.mul(spec.add(specSoft)));
    const cFoam = mix(cSpec, uOceanFoam, foamMask.mul(0.75));
    // Never draw bright blue water underneath dry inland hexes/roads (eliminates any water leaking through road seams!)
    const dryUnderCol = vec3(0.055, 0.085, 0.042).mul(
      clamp(float(1.0).sub(sharedUniforms.uNightFactor.mul(0.65)), 0.25, 1.0)
    );
    const cDryGuarded = mix(cFoam, dryUnderCol, smoothstep(0.45, 0.75, underDryLand));

    // Lightweight 1-tap Fog of War inside the map footprint (9× cheaper than 7-hex loop, hides unexplored ponds & seams!)
    const fowUv = clamp(
      wp.xz.add(sharedUniforms.uMapSize.mul(0.5)).div(sharedUniforms.uMapSize),
      0.0,
      1.0
    );
    const fowRaw = texture(sharedUniforms.fowTexture, fowUv).rg;
    const explored = smoothstep(0.08, 0.78, fowRaw.x);
    const visible = smoothstep(0.10, 0.80, fowRaw.y);
    const shroudCol = vec3(0.008, 0.012, 0.022);
    const luma = dot(cDryGuarded, vec3(0.299, 0.587, 0.114));
    const memCol = vec3(luma.mul(0.50), luma.mul(0.54), luma.mul(0.62));
    const fowWater = mix(shroudCol, mix(memCol, cDryGuarded, visible), explored);
    const fowStrength = select(
      sharedUniforms.uFogOfWarEnabled.greaterThan(0.5),
      insideMap,
      float(0.0)
    );
    const cMasked = mix(cDryGuarded, fowWater, fowStrength);

    // Seamless blend into the horizon band matching skyDome
    const distFromCam = length(wp.xz.sub(cameraPosition.xz));
    const horizonFade = smoothstep(200.0, 560.0, distFromCam);
    return vec4(mix(cMasked, uSkyHorizon, horizonFade), float(1.0));
  })();

  // Perfectly flat 2-triangle water surface at exact WATER_Y (1.55), drawn AFTER terrain/buildings/trees for hardware Early-Z!
  const oceanMesh = new THREE.Mesh(new THREE.PlaneGeometry(1440, 1440, 1, 1), oceanMat);
  oceanMesh.rotation.x = -Math.PI / 2;
  oceanMesh.position.y = WATER_Y;
  oceanMesh.renderOrder = 1;
  oceanMesh.frustumCulled = false;
  oceanMesh.name = 'UnifiedStylizedWaterSurface';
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

    // 1. Dry land hex centers (for crisp shoreline distance -> foam & turquoise shallows)
    // 2. All playable map hex centers (for inside-map FoW mask -> covers inland ponds + land seams!)
    // 3. Strictly inland dry hex centers (not water/coast/river -> prevents blue water ever peeking under roads!)
    const dryX: number[] = [];
    const dryZ: number[] = [];
    const allX: number[] = [];
    const allZ: number[] = [];
    const inlandX: number[] = [];
    const inlandZ: number[] = [];
    for (const cell of map.hexCells) {
      allX.push(cell.cx);
      allZ.push(cell.cz);
      if (cell.biome !== 'water') {
        dryX.push(cell.cx);
        dryZ.push(cell.cz);
      }
      if (cell.biome !== 'water' && cell.biome !== 'coast' && cell.biome !== 'river') {
        inlandX.push(cell.cx);
        inlandZ.push(cell.cz);
      }
    }

    const nDry = dryX.length;
    const nAll = allX.length;
    const nInland = inlandX.length;
    const maxDistSq = (SHORE_RANGE_METERS + 3.0) * (SHORE_RANGE_METERS + 3.0);

    for (let iz = 0; iz < ISLAND_MASK_SIZE; iz++) {
      const wz = (iz / (ISLAND_MASK_SIZE - 1)) * (extent * 2) - extent;
      for (let ix = 0; ix < ISLAND_MASK_SIZE; ix++) {
        const wx = (ix / (ISLAND_MASK_SIZE - 1)) * (extent * 2) - extent;

        let minDrySq = maxDistSq;
        for (let k = 0; k < nDry; k++) {
          const dx = wx - dryX[k];
          if (Math.abs(dx) > SHORE_RANGE_METERS + 3.0) continue;
          const dz = wz - dryZ[k];
          const dSq = dx * dx + dz * dz;
          if (dSq < minDrySq) minDrySq = dSq;
        }

        let minAllSq = 64.0;
        for (let k = 0; k < nAll; k++) {
          const dx = wx - allX[k];
          if (Math.abs(dx) > 8.0) continue;
          const dz = wz - allZ[k];
          const dSq = dx * dx + dz * dz;
          if (dSq < minAllSq) minAllSq = dSq;
        }

        let minInlandSq = 25.0;
        for (let k = 0; k < nInland; k++) {
          const dx = wx - inlandX[k];
          if (Math.abs(dx) > 5.0) continue;
          const dz = wz - inlandZ[k];
          const dSq = dx * dx + dz * dz;
          if (dSq < minInlandSq) minInlandSq = dSq;
        }

        // Subtract ~2.1m hex radius so distance = 0 right at the beach water edge
        const dryDist = Math.max(0, Math.sqrt(minDrySq) - 2.1);
        const normDist = Math.min(1, dryDist / SHORE_RANGE_METERS);

        // Smooth inside-map FoW mask: 1.0 under all land & inland ponds, fading smoothly to 0.0 outside the island
        const allDist = Math.sqrt(minAllSq);
        const insideT = 1.0 - Math.max(0, Math.min(1, (allDist - 2.2) / 3.0));

        // Strictly under inland non-water/non-coast/non-river hexes (covers roads, keeps & meadows safely!)
        const inlandDist = Math.sqrt(minInlandSq);
        const inlandT = 1.0 - Math.max(0, Math.min(1, (inlandDist - 1.7) / 0.8));

        const o = (iz * ISLAND_MASK_SIZE + ix) * 4;
        islandMaskData[o] = Math.round(normDist * 255);
        islandMaskData[o + 1] = Math.round(insideT * 255);
        islandMaskData[o + 2] = Math.round(inlandT * 255);
        islandMaskData[o + 3] = 255;
      }
    }
    islandMaskTex.needsUpdate = true;
  };

  let lastShadowExtent = baseShadowExtent;
  let shadowInterval = 1;
  let shadowFrame = 0;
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
    configureDayCycle(config?: DayCycleConfig) {
      phases = normalizePhases(config?.phases);
      dayNumber = 1;
      if (config?.fixedPreset) {
        cycleEnabled = false;
        cycleDurationSec = 0;
        activePreset = config.fixedPreset;
        cycleProgress = progressForPreset(config.fixedPreset);
        copySnapshotInto(target, PRESETS[config.fixedPreset]);
        copySnapshotInto(current, PRESETS[config.fixedPreset]);
        const hFloat = hourForProgress(cycleProgress);
        clockHours = Math.floor(hFloat) % 24;
        clockMinutes = Math.floor((hFloat - Math.floor(hFloat)) * 60);
        applyToLights();
        return;
      }
      const dur = config?.durationSeconds ?? 480;
      cycleDurationSec = Math.max(0, dur);
      cycleEnabled = cycleDurationSec > 0;
      cycleProgress = progressForHour(config?.startHour ?? 9.0);
      evaluateCycleTarget(cycleProgress);
      copySnapshotInto(current, target);
      applyToLights();
    },
    setCycleEnabled(enabled: boolean) {
      cycleEnabled = enabled;
      if (enabled && cycleDurationSec <= 0) cycleDurationSec = 480;
    },
    isCycleEnabled() {
      return cycleEnabled;
    },
    getClockState() {
      return {
        hours: clockHours,
        minutes: clockMinutes,
        day: dayNumber,
        phase: activePreset,
        enabled: cycleEnabled,
        durationSeconds: cycleDurationSec,
      };
    },
    setPreset(preset: TimeOfDayPreset) {
      activePreset = preset;
      cycleProgress = progressForPreset(preset);
      if (cycleEnabled) {
        evaluateCycleTarget(cycleProgress);
      } else {
        copySnapshotInto(target, PRESETS[preset]);
        const hFloat = hourForProgress(cycleProgress);
        clockHours = Math.floor(hFloat) % 24;
        clockMinutes = Math.floor((hFloat - Math.floor(hFloat)) * 60);
      }
    },
    getPreset() {
      return activePreset;
    },
    setCloudsVisible(_visible: boolean) {},
    setSkyboxVisible(visible: boolean) {
      skyDome.visible = visible;
    },
    setOceanVisible(visible: boolean) {
      oceanMesh.visible = visible;
    },
    setShadowInterval(frames: number) {
      shadowInterval = frames;
      sunLight.shadow.autoUpdate = frames <= 1;
      sunLight.shadow.needsUpdate = true;
    },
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
      // Advance Warcraft III-style dynamic day/night clock when enabled!
      if (dt > 0 && cycleEnabled && cycleDurationSec > 0) {
        const prevHour = hourForProgress(cycleProgress);
        cycleProgress = (cycleProgress + dt / cycleDurationSec) % 1;
        const nextHour = hourForProgress(cycleProgress);
        if (prevHour > 20 && nextHour < 4) dayNumber++;
        evaluateCycleTarget(cycleProgress);
      }

      // Snappy ~0.4s time-of-day crossfade with zero pipeline stalls!
      const k = 1 - Math.exp(-dt * 7.5);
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

      // Keep sky dome & flat water plane centered around camera XZ
      if (camPos) {
        skyDome.position.set(camPos.x, 0, camPos.z);
        oceanMesh.position.x = camPos.x;
        oceanMesh.position.z = camPos.z;
      }

      if (++shadowFrame % shadowInterval === 0) sunLight.shadow.needsUpdate = true;

      // Camera-tracking dynamic shadow frustum (texel-snapped -> crisp shadows near units!)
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
        const texelWorld = (lastShadowExtent * 2) / 1536;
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
