import { isTouchDevice } from '../controls/touchControls';

export type QualityLevel = 'low' | 'medium' | 'high';

export interface GraphicsSettings {
  /** Rendered pixels per screen pixel, up to what the screen has. */
  maxPixelRatio: number;
  /** Below 1 the picture is rendered smaller than the screen and scaled up. */
  resolutionScale: number;
  /** No more pixels than this are rendered, whatever the screen has. */
  maxPixels: number;
  /** The shadows are drawn again every so many frames. */
  shadowInterval: number;
  ambientOcclusion: boolean;
}

const LEVELS: QualityLevel[] = ['low', 'medium', 'high'];

const DESKTOP: Record<QualityLevel, GraphicsSettings> = {
  low: { maxPixelRatio: 1, resolutionScale: 0.7, maxPixels: Infinity, shadowInterval: 3, ambientOcclusion: false },
  medium: { maxPixelRatio: 1, resolutionScale: 1, maxPixels: Infinity, shadowInterval: 2, ambientOcclusion: true },
  high: { maxPixelRatio: 1.5, resolutionScale: 1, maxPixels: Infinity, shadowInterval: 1, ambientOcclusion: true },
};

/**
 * Phones and tablets have small, very dense screens, so there the number of pixels is what is limited.
 * Ambient occlusion costs the most battery and is left to those who ask for the highest level.
 */
const TOUCH: Record<QualityLevel, GraphicsSettings> = {
  low: { maxPixelRatio: 2, resolutionScale: 1, maxPixels: 0.8e6, shadowInterval: 3, ambientOcclusion: false },
  medium: { maxPixelRatio: 2, resolutionScale: 1, maxPixels: 1.5e6, shadowInterval: 2, ambientOcclusion: false },
  high: { maxPixelRatio: 2, resolutionScale: 1, maxPixels: 2.6e6, shadowInterval: 1, ambientOcclusion: true },
};

/** Rendered pixels per CSS pixel for a window of this size. */
export function pixelRatioFor(settings: GraphicsSettings, width: number, height: number): number {
  const wanted = Math.min(window.devicePixelRatio, settings.maxPixelRatio) * settings.resolutionScale;
  return Math.min(wanted, Math.sqrt(settings.maxPixels / (width * height)));
}

const NAMES: Record<QualityLevel, string> = { low: 'låg', medium: 'mellan', high: 'hög' };

const MEASURE_SECONDS = 3;
/** Slower than this and "Auto" tries the next lower level (about 45 frames per second). */
const SLOW_FRAME_MS = 22;
/** Longer pauses are loading or a hidden tab, and say nothing about the graphics. */
const IGNORED_FRAME_MS = 250;
/** A lower level has to shorten the frames by this much to be worth the poorer picture. */
const WORTHWHILE = 0.9;

/**
 * The graphics choice in the settings. "Auto" starts at the highest level (the middle one on phones and
 * tablets) and steps down for as long as the game runs slowly and stepping down helps.
 */
export function createGraphicsQuality(select: HTMLSelectElement, apply: (settings: GraphicsSettings) => void) {
  const levels = isTouchDevice() ? TOUCH : DESKTOP;
  const autoStart: QualityLevel = isTouchDevice() ? 'medium' : 'high';
  const autoOption = select.querySelector<HTMLOptionElement>('option[value="auto"]')!;
  let level: QualityLevel = autoStart;
  let settled = false; // Auto has found its level
  let slowerMs: number | null = null; // How slow the level above was
  let frames: number[] = [];
  let measured = 0;

  const use = (next: QualityLevel) => {
    level = next;
    frames = [];
    measured = 0;
    autoOption.textContent = select.value === 'auto' ? `Auto (${NAMES[level]})` : 'Auto';
    apply(levels[level]);
  };

  const choose = () => {
    settled = false;
    slowerMs = null;
    use(select.value === 'auto' ? autoStart : (select.value as QualityLevel));
  };
  select.addEventListener('input', choose);
  choose();

  return {
    /** Call with the time between every two frames. */
    frame(ms: number) {
      if (select.value !== 'auto' || settled || ms > IGNORED_FRAME_MS) return;
      frames.push(ms);
      measured += ms / 1000;
      if (measured < MEASURE_SECONDS) return;

      frames.sort((a, b) => a - b);
      const typical = frames[Math.floor(frames.length / 2)];
      const index = LEVELS.indexOf(level);
      if (slowerMs !== null && typical > slowerMs * WORTHWHILE) {
        // Something else than the graphics is slow, so take the better picture back
        settled = true;
        use(LEVELS[index + 1]);
      } else if (typical > SLOW_FRAME_MS && index > 0) {
        slowerMs = typical;
        use(LEVELS[index - 1]);
      } else {
        slowerMs = null;
        frames = [];
        measured = 0;
      }
    },
  };
}
