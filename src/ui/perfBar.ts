import type * as THREE from 'three/webgpu';

const REFRESH_MS = 500;
/** GPU timings are read back every few frames; well before three's 2048-slot query pool fills up. */
const FRAMES_PER_GPU_READ = 10;

/** The parts of three's timestamp pool we rely on (not covered by its public types). */
interface TimestampPool {
  allocateQueriesForContext: (context: { id: number }) => number | null;
}
interface TimedBackend {
  trackTimestamp?: boolean;
  timestampQueryPool?: { render?: TimestampPool };
}

export interface PerfBar {
  /** Call first in every frame. */
  beginFrame(now: number): void;
  /** Call last in every frame, after rendering. */
  endFrame(): void;
}

/** The full card name ("NVIDIA GeForce ...") is only exposed through WebGL, so ask a throwaway context. */
function readGpuName(): string {
  const gl = document.createElement('canvas').getContext('webgl', { powerPreference: 'high-performance' });
  if (!gl) return 'Okänt grafikkort';
  const ext = gl.getExtension('WEBGL_debug_renderer_info');
  const raw = String(gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
  gl.getExtension('WEBGL_lose_context')?.loseContext();
  // "ANGLE (NVIDIA, NVIDIA GeForce RTX 3080 (0x00002206) Direct3D11 vs_5_0 ps_5_0, D3D11)"
  const angle = /^ANGLE \([^,]+, (.+), [^,]*\)$/.exec(raw);
  return (angle ? angle[1] : raw).replace(/\s*(\(0x[0-9a-f]+\)|Direct3D).*$/i, '').trim();
}

function formatCount(n: number): string {
  if (n >= 1e6) return `${(n / 1e6).toFixed(2)} M`;
  if (n >= 1e4) return `${Math.round(n / 1e3)} k`;
  return String(Math.round(n));
}

/** Thin strip at the top of the screen showing what the current scene costs to draw. */
export function createPerfBar(root: HTMLElement, renderer: THREE.WebGPURenderer, backendLabel: string): PerfBar {
  const addField = (label: string, title: string) => {
    const item = document.createElement('span');
    item.className = 'perf-item';
    item.title = title;
    const value = document.createElement('b');
    item.append(label ? `${label} ` : '', value);
    root.appendChild(item);
    return value;
  };
  const fpsEl = addField('FPS', 'Bilder per sekund. Begränsas av skärmens uppdateringsfrekvens.');
  const worstEl = addField('Värst', 'Längsta tiden mellan två bilder sedan förra uppdateringen (hack)');
  const gpuEl = addField('GPU', 'Tid grafikkortet arbetar per bild. Bästa värdet att jämföra före och efter en ändring.');
  const cpuEl = addField('CPU', 'Tid spelkoden och renderingsanropen tar per bild');
  const drawsEl = addField('Draw calls', 'Ritanrop per bild, inklusive skuggor och efterbehandling');
  const trisEl = addField('Trianglar', 'Ritade trianglar per bild, inklusive skuggor');
  const vertsEl = addField('Vertices', 'Hörnpunkter i allt som ritas per bild, inklusive skuggor');
  const texEl = addField('Texturer', 'Texturer i grafikminnet');
  const resEl = addField('Upplösning', 'Antal pixlar som renderas');
  const cardEl = addField('', 'Grafikkort och grafik-API');
  cardEl.textContent = `${readGpuName()} · ${backendLabel}`;

  // Count per frame ourselves: three would otherwise reset on its own schedule.
  const info = renderer.info;
  info.autoReset = false;
  let vertices = 0;
  const countDraw = info.update.bind(info);
  info.update = (object, count, instanceCount) => {
    countDraw(object, count, instanceCount);
    const geometry = (object as THREE.Mesh).geometry as THREE.BufferGeometry | undefined;
    vertices += (geometry?.attributes.position?.count ?? 0) * instanceCount;
  };

  let lastNow = 0;
  const backend = renderer.backend as unknown as TimedBackend;
  let gpuMs: number | null = null;
  let gpuFrames = 0;
  let lastGpuRead = 0;
  let gpuReading = false;
  let gpuPool: TimestampPool | undefined;

  const readGpuTime = () => {
    if (!backend.trackTimestamp || gpuReading) return;
    const pool = backend.timestampQueryPool?.render;
    if (!pool) return;
    const firstRead = pool !== gpuPool;
    if (firstRead) {
      // three keeps one timing per render context, but e.g. all bloom blurs share a context.
      // Unique ids make it sum every pass, which we then divide by the number of frames.
      gpuPool = pool;
      const allocate = pool.allocateQueriesForContext.bind(pool);
      let nextId = 0;
      pool.allocateQueriesForContext = () => allocate({ id: nextId++ });
    } else if (gpuFrames < FRAMES_PER_GPU_READ && lastNow - lastGpuRead < REFRESH_MS) {
      return;
    }
    const frames = gpuFrames;
    gpuFrames = 0;
    lastGpuRead = lastNow;
    gpuReading = true;
    renderer
      .resolveTimestampsAsync('render')
      .then((total) => {
        // The first read only empties what was recorded while loading
        if (!firstRead && total !== undefined) gpuMs = total / frames;
      })
      .finally(() => {
        gpuReading = false;
      });
  };

  let frameStart = 0;
  let windowStart = 0;
  let frames = 0;
  let cpuTotal = 0;
  let worstFrame = 0;

  return {
    beginFrame(now) {
      frameStart = performance.now();
      if (lastNow) worstFrame = Math.max(worstFrame, now - lastNow);
      else windowStart = now;
      lastNow = now;
      info.reset();
      vertices = 0;
    },
    endFrame() {
      frames++;
      gpuFrames++;
      cpuTotal += performance.now() - frameStart;
      readGpuTime();

      const span = lastNow - windowStart;
      if (span < REFRESH_MS) return;
      const fps = (frames * 1000) / span;
      fpsEl.textContent = String(Math.round(fps));
      fpsEl.className = fps >= 50 ? '' : fps >= 30 ? 'warn' : 'bad';
      worstEl.textContent = `${worstFrame.toFixed(0)} ms`;
      gpuEl.textContent = gpuMs === null ? '–' : `${gpuMs.toFixed(1)} ms`;
      cpuEl.textContent = `${(cpuTotal / frames).toFixed(1)} ms`;
      drawsEl.textContent = formatCount(info.render.drawCalls);
      trisEl.textContent = formatCount(info.render.triangles);
      vertsEl.textContent = formatCount(vertices);
      texEl.textContent = String(info.memory.textures);
      const canvas = renderer.domElement;
      resEl.textContent = `${canvas.width}×${canvas.height}`;
      windowStart = lastNow;
      frames = 0;
      cpuTotal = 0;
      worstFrame = 0;
    },
  };
}
