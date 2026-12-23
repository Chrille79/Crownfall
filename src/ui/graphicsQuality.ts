export type QualityLevel = 'low' | 'medium' | 'high';

export interface GraphicsSettings {
  /** Rendered pixels per screen pixel, up to what the screen has. */
  maxPixelRatio: number;
  /** Below 1 the picture is rendered smaller than the screen and scaled up. */
  resolutionScale: number;
  /** The shadows are drawn again every so many frames. */
  shadowInterval: number;
  ambientOcclusion: boolean;
}

const LEVELS: QualityLevel[] = ['low', 'medium', 'high'];

const SETTINGS: Record<QualityLevel, GraphicsSettings> = {
  low: { maxPixelRatio: 1, resolutionScale: 0.7, shadowInterval: 3, ambientOcclusion: false },
  medium: { maxPixelRatio: 1, resolutionScale: 1, shadowInterval: 2, ambientOcclusion: true },
  high: { maxPixelRatio: 1.5, resolutionScale: 1, shadowInterval: 1, ambientOcclusion: true },
};

const NAMES: Record<QualityLevel, string> = { low: 'låg', medium: 'mellan', high: 'hög' };

const MEASURE_SECONDS = 3;
/** Slower than this and "Auto" tries the next lower level (about 45 frames per second). */
const SLOW_FRAME_MS = 22;
/** Longer pauses are loading or a hidden tab, and say nothing about the graphics. */
const IGNORED_FRAME_MS = 250;
/** A lower level has to shorten the frames by this much to be worth the poorer picture. */
const WORTHWHILE = 0.9;

/**
 * The graphics choice in the settings. "Auto" starts at the highest level and steps down for as long
 * as the game runs slowly and stepping down helps.
 */
export function createGraphicsQuality(select: HTMLSelectElement, apply: (settings: GraphicsSettings) => void) {
  const autoOption = select.querySelector<HTMLOptionElement>('option[value="auto"]')!;
  let level: QualityLevel = 'high';
  let settled = false; // Auto has found its level
  let slowerMs: number | null = null; // How slow the level above was
  let frames: number[] = [];
  let measured = 0;

  const use = (next: QualityLevel) => {
    level = next;
    frames = [];
    measured = 0;
    autoOption.textContent = select.value === 'auto' ? `Auto (${NAMES[level]})` : 'Auto';
    apply(SETTINGS[level]);
  };

  const choose = () => {
    settled = false;
    slowerMs = null;
    use(select.value === 'auto' ? 'high' : (select.value as QualityLevel));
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
