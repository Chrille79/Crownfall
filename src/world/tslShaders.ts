import * as THREE from 'three/webgpu';
import {
  Fn,
  If,
  abs,
  atan2,
  clamp,
  cos,
  dot,
  float,
  floor,
  fract,
  materialColor,
  max,
  mix,
  mod,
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
// PROCEDURAL DRIFTING CLOUD SHADOWS (TSL — Fast 2-Octave)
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

export function createCloudShadowNode(shared: SharedWorldUniforms) {
  return Fn(() => {
    const worldXZ = positionWorld.xz;
    const t = shared.uTime;
    const uv1 = worldXZ.mul(0.022).add(vec2(t.mul(0.018), t.mul(0.011)));
    const uv2 = worldXZ.mul(0.044).sub(vec2(t.mul(0.011), t.mul(-0.015))).add(vec2(13.1, 7.7));
    const n = tslNoise2(uv1).mul(0.68).add(tslNoise2(uv2).mul(0.32));
    const cloud = smoothstep(0.52, 0.84, n);
    return float(1.0).sub(cloud.mul(0.22).mul(shared.uCloudStrength));
  })();
}

// ============================================================================
// 3-MODE WARCRAFT III FOG OF WAR (Dynamic WGSL Branching + Exact 3-Hex Soft)
//   - FoW OFF:  0 texture taps (previously 9!)
//   - Rund:     1 texture tap  (previously 9!)
//   - Hex:      1 texture tap  (previously 9!)
//   - Mjuk Hex: 3 texture taps (exact Voronoi wedge, previously 9!)
// ============================================================================
const HEX_R = 2.6;
const HEX_SQRT3 = 1.732050808;
const INV_APOTHEM = 1.0 / (HEX_R * 0.866025404);
const INV_PI_OVER_3 = 3.0 / Math.PI;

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

// Map sector index 0..5 (0°, 60°, 120°, 180°, 240°, 300°) to axial neighbor offset (dq, dr)
const hexNeighborOffsetTSL = Fn(([idx]: [any]) => {
  const o0 = vec2(1.0, 0.0);
  const o1 = vec2(0.0, 1.0);
  const o2 = vec2(-1.0, 1.0);
  const o3 = vec2(-1.0, 0.0);
  const o4 = vec2(0.0, -1.0);
  const o5 = vec2(1.0, -1.0);
  return select(
    idx.lessThan(0.5),
    o0,
    select(
      idx.lessThan(1.5),
      o1,
      select(
        idx.lessThan(2.5),
        o2,
        select(idx.lessThan(3.5), o3, select(idx.lessThan(4.5), o4, o5))
      )
    )
  );
});

export function sampleCrownfallFowNode(worldXZ: any, shared: SharedWorldUniforms) {
  return Fn(() => {
    const mapSize = shared.uMapSize;
    const halfSize = mapSize.mul(0.5);
    const fowTex = shared.fowTexture;
    const result = vec2(1.0, 1.0).toVar();

    // Dynamic WGSL branch: only evaluate the active FoW mode!
    If(shared.uFogOfWarHexMode.lessThan(0.5), () => {
      // Mode 0: Round classic RTS (1 tap)
      const uvRound = clamp(worldXZ.add(halfSize).div(mapSize), 0.0, 1.0);
      const rawRound = texture(fowTex, uvRound).rg;
      result.assign(
        vec2(smoothstep(0.04, 0.86, rawRound.x), smoothstep(0.08, 0.88, rawRound.y))
      );
    })
      .ElseIf(shared.uFogOfWarHexMode.greaterThan(1.5), () => {
        // Mode 2: Crisp Hex (1 tap)
        const qr0 = worldToAxialRoundTSL(worldXZ);
        const c0 = axialToWorldTSL(qr0.x, qr0.y);
        const uvCrisp = clamp(c0.add(halfSize).div(mapSize), 0.0, 1.0);
        const rawCrisp = texture(fowTex, uvCrisp).rg;
        result.assign(
          vec2(smoothstep(0.26, 0.56, rawCrisp.x), smoothstep(0.30, 0.60, rawCrisp.y))
        );
      })
      .Else(() => {
        // Mode 1: Mjuk Hex — exact 3-nearest-hex Voronoi wedge blend (3 taps instead of 7!)
        const feather = 0.28;
        const qr0 = worldToAxialRoundTSL(worldXZ);
        const c0 = axialToWorldTSL(qr0.x, qr0.y);
        const d0 = worldXZ.sub(c0);

        const ang = atan2(d0.y, d0.x);
        const sector = mod(ang.mul(INV_PI_OVER_3).add(6.0), 6.0);
        const idxA = floor(sector);
        const idxB = mod(idxA.add(1.0), 6.0);
        const offA = hexNeighborOffsetTSL(idxA);
        const offB = hexNeighborOffsetTSL(idxB);

        const cA = axialToWorldTSL(qr0.x.add(offA.x), qr0.y.add(offA.y));
        const cB = axialToWorldTSL(qr0.x.add(offB.x), qr0.y.add(offB.y));

        const w0 = float(1.0).sub(
          smoothstep(1.0 - feather, 1.0 + feather, hexDistTSL(d0).mul(INV_APOTHEM))
        );
        const wA = float(1.0).sub(
          smoothstep(1.0 - feather, 1.0 + feather, hexDistTSL(worldXZ.sub(cA)).mul(INV_APOTHEM))
        );
        const wB = float(1.0).sub(
          smoothstep(1.0 - feather, 1.0 + feather, hexDistTSL(worldXZ.sub(cB)).mul(INV_APOTHEM))
        );

        const raw0 = texture(fowTex, clamp(c0.add(halfSize).div(mapSize), 0.0, 1.0)).rg;
        const rawA = texture(fowTex, clamp(cA.add(halfSize).div(mapSize), 0.0, 1.0)).rg;
        const rawB = texture(fowTex, clamp(cB.add(halfSize).div(mapSize), 0.0, 1.0)).rg;

        const v0 = vec2(smoothstep(0.26, 0.56, raw0.x), smoothstep(0.18, 0.72, raw0.y));
        const vA = vec2(smoothstep(0.26, 0.56, rawA.x), smoothstep(0.18, 0.72, rawA.y));
        const vB = vec2(smoothstep(0.26, 0.56, rawB.x), smoothstep(0.18, 0.72, rawB.y));

        const accum = v0.mul(w0).add(vA.mul(wA)).add(vB.mul(wB));
        const wSum = max(w0.add(wA).add(wB), 0.0001);
        result.assign(accum.div(wSum));
      });

    return result;
  })();
}

export function createCrownfallFowOutputNode(shared: SharedWorldUniforms) {
  return Fn(() => {
    const finalRgb = output.rgb.toVar();

    // Dynamic WGSL branch: 0 FoW texture samples when Fog of War is disabled!
    If(shared.uFogOfWarEnabled.greaterThan(0.5), () => {
      const fowState = sampleCrownfallFowNode(positionWorld.xz, shared);
      const explored = fowState.x;
      const visible = fowState.y;

      const shroudCol = vec3(0.008, 0.012, 0.022);
      const luma = dot(output.rgb, vec3(0.299, 0.587, 0.114));
      const bwMemoryCol = vec3(luma.mul(0.50), luma.mul(0.54), luma.mul(0.62));
      const litCol = mix(bwMemoryCol, output.rgb, visible);
      finalRgb.assign(mix(shroudCol, litCol, explored));
    });

    return vec4(finalRgb, output.a);
  })();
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
