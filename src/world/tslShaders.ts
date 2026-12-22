import * as THREE from 'three/webgpu';
import {
  Fn,
  abs,
  clamp,
  cos,
  dot,
  float,
  floor,
  fract,
  materialColor,
  max,
  mix,
  mrt,
  output,
  positionLocal,
  positionWorld,
  pow,
  select,
  sin,
  smoothstep,
  texture,
  uniform,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';

export const FOW_GRID_SIZE = 128;

export interface SharedWorldUniforms {
  uTime: ReturnType<typeof uniform<number>>;
  uCloudStrength: ReturnType<typeof uniform<number>>;
  uWindStrength: ReturnType<typeof uniform<number>>;
  uNightFactor: ReturnType<typeof uniform<number>>;
  uFogOfWarEnabled: ReturnType<typeof uniform<number>>;
  uFogOfWarHexMode: ReturnType<typeof uniform<number>>;
  uMapSize: ReturnType<typeof uniform<number>>;
  fowTexture: THREE.DataTexture;
}

export function createSharedWorldUniforms(): SharedWorldUniforms {
  const data = new Uint8Array(FOW_GRID_SIZE * FOW_GRID_SIZE * 4);
  for (let i = 0; i < FOW_GRID_SIZE * FOW_GRID_SIZE; i++) {
    data[i * 4] = 255;
    data[i * 4 + 1] = 255;
    data[i * 4 + 2] = 0;
    data[i * 4 + 3] = 255;
  }
  const fowTexture = new THREE.DataTexture(data, FOW_GRID_SIZE, FOW_GRID_SIZE, THREE.RGBAFormat);
  fowTexture.wrapS = THREE.ClampToEdgeWrapping;
  fowTexture.wrapT = THREE.ClampToEdgeWrapping;
  fowTexture.magFilter = THREE.LinearFilter;
  fowTexture.minFilter = THREE.LinearFilter;
  fowTexture.needsUpdate = true;

  return {
    uTime: uniform(0.0),
    uCloudStrength: uniform(1.0),
    uWindStrength: uniform(1.0),
    uNightFactor: uniform(0.0),
    uFogOfWarEnabled: uniform(1.0),
    uFogOfWarHexMode: uniform(1.0), // Default: Mjuk Hex!
    uMapSize: uniform(220.0),
    fowTexture,
  };
}

// ============================================================================
// PROCEDURAL DRIFTING CLOUD SHADOWS (TSL)
// ============================================================================
const tslHash2 = Fn(([p]: [any]) => {
  const q = fract(p.mul(vec2(123.34, 456.21)));
  const q2 = q.add(dot(q, q.add(45.32)));
  return fract(q2.x.mul(q2.y));
});

const tslNoise2 = Fn(([p]: [any]) => {
  const i = floor(p);
  const f = fract(p);
  const u = f.mul(f).mul(vec2(3.0).sub(f.mul(2.0)));
  const a = tslHash2(i);
  const b = tslHash2(i.add(vec2(1.0, 0.0)));
  const c = tslHash2(i.add(vec2(0.0, 1.0)));
  const d = tslHash2(i.add(vec2(1.0, 1.0)));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
});

const tslFbm2 = Fn(([pIn]: [any]) => {
  const n0 = tslNoise2(pIn).mul(0.5);
  const p1 = vec2(
    pIn.x.mul(0.8).add(pIn.y.mul(-0.6)),
    pIn.x.mul(0.6).add(pIn.y.mul(0.8))
  )
    .mul(2.04)
    .add(vec2(13.1, 7.7));
  const n1 = tslNoise2(p1).mul(0.25);
  const p2 = vec2(
    p1.x.mul(0.8).add(p1.y.mul(-0.6)),
    p1.x.mul(0.6).add(p1.y.mul(0.8))
  )
    .mul(2.04)
    .add(vec2(13.1, 7.7));
  const n2 = tslNoise2(p2).mul(0.125);
  return n0.add(n1).add(n2);
});

export function createCloudShadowNode(shared: SharedWorldUniforms) {
  return Fn(() => {
    const worldXZ = positionWorld.xz;
    const t = shared.uTime;
    const uvBase = worldXZ.mul(0.022).add(vec2(t.mul(0.018), t.mul(0.011)));
    const n1 = tslFbm2(uvBase);
    const n2 = tslFbm2(uvBase.mul(1.85).sub(vec2(t.mul(0.009), t.mul(-0.014))));
    const cloud = smoothstep(0.48, 0.78, n1.mul(0.68).add(n2.mul(0.32)));
    return float(1.0).sub(cloud.mul(0.22).mul(shared.uCloudStrength));
  })();
}

// ============================================================================
// 3-MODE WARCRAFT III FOG OF WAR (Rund / Mjuk Hex / Hex + Pure B&W Memory)
// ============================================================================
const HEX_R = 2.6;
const HEX_SQRT3 = 1.732050808;
const INV_APOTHEM = 1.0 / (HEX_R * 0.866025404);

const axialToWorldTSL = Fn(([q, r]: [any, any]) => {
  return vec2(q.add(r.mul(0.5)).mul(HEX_R * HEX_SQRT3), r.mul(HEX_R * 1.5));
});

const worldToAxialRoundTSL = Fn(([p]: [any]) => {
  const qf = p.x.mul(0.577350269).sub(p.y.mul(0.333333333)).div(HEX_R);
  const rf = p.y.mul(0.666666667).div(HEX_R);
  const sf = qf.negate().sub(rf);

  const q0 = floor(qf.add(0.5));
  const r0 = floor(rf.add(0.5));
  const s0 = floor(sf.add(0.5));

  const dq = abs(q0.sub(qf));
  const dr = abs(r0.sub(rf));
  const ds = abs(s0.sub(sf));

  const qBiggest = dq.greaterThan(dr).and(dq.greaterThan(ds));
  const rBiggest = dr.greaterThan(ds).and(qBiggest.not());

  const q = select(qBiggest, r0.negate().sub(s0), q0);
  const r = select(rBiggest, q0.negate().sub(s0), r0);
  return vec2(q, r);
});

const hexDistTSL = Fn(([d]: [any]) => {
  const a = abs(d);
  return max(a.x, a.x.mul(0.5).add(a.y.mul(0.866025404)));
});

const HEX_OFFSETS: [number, number][] = [
  [0, 0],
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
  [1, -1],
  [-1, 1],
];

export function sampleCrownfallFowNode(worldXZ: any, shared: SharedWorldUniforms) {
  const mapSize = shared.uMapSize;
  const halfSize = mapSize.mul(0.5);
  const fowTex = shared.fowTexture;

  // Mode 0: Round classic RTS
  const uvRound = clamp(worldXZ.add(halfSize).div(mapSize), 0.0, 1.0);
  const rawRound = texture(fowTex, uvRound).rg;
  const roundState = vec2(smoothstep(0.04, 0.86, rawRound.x), smoothstep(0.08, 0.88, rawRound.y));

  // Mode 2: Crisp Hex
  const qr0 = worldToAxialRoundTSL(worldXZ);
  const c0 = axialToWorldTSL(qr0.x, qr0.y);
  const uvCrisp = clamp(c0.add(halfSize).div(mapSize), 0.0, 1.0);
  const rawCrisp = texture(fowTex, uvCrisp).rg;
  const crispState = vec2(smoothstep(0.26, 0.56, rawCrisp.x), smoothstep(0.30, 0.60, rawCrisp.y));

  // Mode 1: Mjuk Hex (True pointy-top Hex-SDF smoothstep feather across 7-hex neighborhood!)
  const feather = 0.28;
  let accum: any = vec2(0.0, 0.0);
  let wSum: any = float(0.0);

  for (let i = 0; i < HEX_OFFSETS.length; i++) {
    const [oq, or] = HEX_OFFSETS[i];
    const c = axialToWorldTSL(qr0.x.add(oq), qr0.y.add(or));
    const hd = hexDistTSL(worldXZ.sub(c)).mul(INV_APOTHEM);
    const w = float(1.0).sub(smoothstep(1.0 - feather, 1.0 + feather, hd));
    const uvHex = clamp(c.add(halfSize).div(mapSize), 0.0, 1.0);
    const rawHex = texture(fowTex, uvHex).rg;
    const hexVal = vec2(smoothstep(0.26, 0.56, rawHex.x), smoothstep(0.18, 0.72, rawHex.y));
    accum = accum.add(hexVal.mul(w));
    wSum = wSum.add(w);
  }
  const softHexState = accum.div(max(wSum, 0.0001));

  const isRound = shared.uFogOfWarHexMode.lessThan(0.5);
  const isCrisp = shared.uFogOfWarHexMode.greaterThan(1.5);
  return select(isRound, roundState, select(isCrisp, crispState, softHexState));
}

export function createCrownfallFowOutputNode(shared: SharedWorldUniforms) {
  const fowState = sampleCrownfallFowNode(positionWorld.xz, shared);
  const explored = fowState.x;
  const visible = fowState.y;

  const shroudCol = vec3(0.0025, 0.0025, 0.003);
  const luma = dot(output.rgb, vec3(0.299, 0.587, 0.114));
  const bwMemoryCol = vec3(luma.mul(0.56));
  const litCol = mix(bwMemoryCol, output.rgb, visible);
  const fowRgb = mix(shroudCol, litCol, explored);

  const finalRgb = select(shared.uFogOfWarEnabled.greaterThan(0.5), fowRgb, output.rgb);
  return vec4(finalRgb, output.a);
}

// ============================================================================
// GPU WIND SWAY FOR INSTANCED FORESTS (TSL)
// ============================================================================
export function createWindPositionNode(shared: SharedWorldUniforms, windAmp: number) {
  return Fn(() => {
    const pos = positionLocal.toVar();
    const hFactor = pow(max(pos.y, 0.0), 1.45);
    const phase = positionWorld.x.mul(0.23).add(positionWorld.z.mul(0.19));
    const gust = sin(shared.uTime.mul(1.45).add(phase)).add(
      sin(shared.uTime.mul(2.8).add(phase.mul(1.7))).mul(0.45)
    );
    const swayX = gust.mul(windAmp).mul(shared.uWindStrength).mul(hFactor);
    const swayZ = cos(shared.uTime.mul(1.15).add(phase.mul(1.3)))
      .mul(windAmp * 0.65)
      .mul(shared.uWindStrength)
      .mul(hFactor);
    return vec3(pos.x.add(swayX), pos.y, pos.z.add(swayZ));
  })();
}

// ============================================================================
// UNIFIED MATERIAL ENHANCER (Applies Cloud Shadows + Wind + Post-Lighting FoW)
// ============================================================================
export function applyCrownfallMaterialNodes(
  mat: THREE.MeshStandardNodeMaterial,
  shared: SharedWorldUniforms,
  options?: { windSway?: boolean; windAmp?: number }
): THREE.MeshStandardNodeMaterial {
  const cloudFactor = createCloudShadowNode(shared);
  mat.colorNode = vec4(materialColor.rgb.mul(cloudFactor), materialColor.a);

  if (options?.windSway) {
    mat.positionNode = createWindPositionNode(shared, options.windAmp ?? 0.065);
  }

  const fowOut = createCrownfallFowOutputNode(shared);
  mat.outputNode = fowOut;
  mat.mrtNode = mrt({ output: fowOut });

  return mat;
}
