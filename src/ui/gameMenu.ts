import type { MapEntry } from '../maps';
import { rivalsInMapFile } from '../maps';
import type { Difficulty } from '../world/aiPlayer';
import { hexKey, worldToHex } from '../world/mapData';
import type { MapFile } from '../world/mapFile';
import { drawMapTerrain } from './minimap';

export interface MatchSetup {
  entry: MapEntry;
  opponents: number;
  difficulty: Difficulty;
}

export interface GameMenu {
  openStart: () => void;
  openPause: () => void;
  close: () => void;
  isOpen: () => boolean;
}

interface GameMenuOptions {
  maps: MapEntry[];
  selectedMapId: string | null; // Null picks the one played last
  onStart: (setup: MatchSetup) => void;
  onResume: () => void;
  onRestart: () => void;
  onQuit: () => void;
  onOpenEditor: (mapId: string) => void;
}

type Screen = 'start' | 'pause' | 'settings' | 'controls';

const DIFFICULTY_HINTS: Record<Difficulty, string> = {
  easy: 'Datorn anfaller först efter sju minuter, och med små styrkor.',
  normal: 'Första anfallet kommer efter ungefär fyra minuter.',
  hard: 'Datorn får 50 % mer av allt den samlar in och skickar större arméer.',
};

const STORAGE_KEY = 'crownfall-match';
const PREVIEW_SIZE = 220;

function drawPreview(canvas: HTMLCanvasElement, entry: MapEntry, file: MapFile): void {
  canvas.width = PREVIEW_SIZE;
  canvas.height = PREVIEW_SIZE;
  const ctx = canvas.getContext('2d')!;
  const map = entry.load();
  const trees = new Map<string, number>();
  for (const [x, z] of [...file.trees.oak, ...file.trees.pine]) {
    const { q, r } = worldToHex(x, z);
    trees.set(hexKey(q, r), (trees.get(hexKey(q, r)) ?? 0) + 1);
  }
  drawMapTerrain(ctx, PREVIEW_SIZE, map, (cell) => trees.get(hexKey(cell.q, cell.r)) ?? 0);
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.7)';
  for (const { x, z, color, size, shape } of map.minimapLandmarks) {
    ctx.save();
    ctx.translate(((x + map.halfMap) / map.mapSize) * PREVIEW_SIZE, ((z + map.halfMap) / map.mapSize) * PREVIEW_SIZE);
    if (shape === 'diamond') ctx.rotate(Math.PI / 4);
    const s = shape === 'diamond' ? size : size * 1.6;
    ctx.fillStyle = color;
    ctx.fillRect(-s / 2, -s / 2, s, s);
    ctx.strokeRect(-s / 2, -s / 2, s, s);
    ctx.restore();
  }
}

/** The start menu and the pause menu. The markup is in index.html. */
export function createGameMenu(options: GameMenuOptions): GameMenu {
  const byId = (id: string) => document.getElementById(id)!;
  const overlay = byId('menu-overlay');
  const mapList = byId('menu-maps');
  const opponentRow = byId('menu-opponents-row');
  const opponentButtons = byId('menu-opponents');
  const difficultyButtons = [...overlay.querySelectorAll<HTMLButtonElement>('[data-difficulty]')];

  // The demo scene has no opponent to play against
  const maps = options.maps.filter((m) => m.file);
  let saved: { map?: string; opponents?: number; difficulty?: string } = {};
  try {
    saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}') ?? {};
  } catch {
    // Start from the defaults
  }
  let selected = maps.find((m) => m.id === (options.selectedMapId ?? saved.map)) ?? maps[0];
  let wantedOpponents = typeof saved.opponents === 'number' ? saved.opponents : Infinity;
  let difficulty: Difficulty =
    saved.difficulty === 'easy' || saved.difficulty === 'hard' ? saved.difficulty : 'normal';

  let screen: Screen | null = null;
  let home: Screen = 'start'; // Where settings and controls go back to

  const show = (next: Screen | null) => {
    screen = next;
    overlay.classList.toggle('hidden', next === null);
    overlay.querySelectorAll<HTMLElement>('[data-screen]').forEach((el) => {
      el.classList.toggle('hidden', el.dataset.screen !== next);
    });
    // Otherwise the space bar would press the last button again
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  };

  const rivals = () => (selected?.file ? rivalsInMapFile(selected.file).length : 0);
  const opponents = () => Math.max(1, Math.min(rivals(), wantedOpponents));

  const cards = maps.map((entry) => {
    const card = document.createElement('button');
    card.className = 'menu-map';
    const canvas = document.createElement('canvas');
    const name = document.createElement('span');
    name.className = 'menu-map-name';
    name.textContent = entry.label;
    const info = document.createElement('span');
    info.className = 'menu-map-info';
    info.textContent = entry.file!.subtitle;
    card.append(canvas, name, info);
    try {
      drawPreview(canvas, entry, entry.file!);
    } catch (err) {
      console.error(`No preview for ${entry.id}:`, err);
    }
    card.addEventListener('click', () => {
      selected = entry;
      render();
    });
    mapList.append(card);
    return { entry, card };
  });

  const render = () => {
    for (const { entry, card } of cards) card.classList.toggle('active', entry === selected);
    opponentRow.classList.toggle('hidden', rivals() < 2);
    opponentButtons.replaceChildren(
      ...Array.from({ length: rivals() }, (_, i) => {
        const btn = document.createElement('button');
        btn.className = `menu-choice${i + 1 === opponents() ? ' active' : ''}`;
        btn.textContent = String(i + 1);
        btn.addEventListener('click', () => {
          wantedOpponents = i + 1;
          render();
        });
        return btn;
      })
    );
    for (const btn of difficultyButtons) btn.classList.toggle('active', btn.dataset.difficulty === difficulty);
    byId('menu-difficulty-hint').textContent = DIFFICULTY_HINTS[difficulty];
  };

  for (const btn of difficultyButtons) {
    btn.addEventListener('click', () => {
      difficulty = btn.dataset.difficulty as Difficulty;
      render();
    });
  }

  const resume = () => {
    show(null);
    options.onResume();
  };

  byId('menu-start').addEventListener('click', () => {
    if (!selected) return;
    const setup = { entry: selected, opponents: opponents(), difficulty };
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ map: selected.id, opponents: setup.opponents, difficulty }));
    } catch {
      // The choices are then forgotten when the page is closed
    }
    options.onStart(setup);
  });
  // The editor saves maps through the dev server, so it is of no use on the published page
  byId('menu-editor').classList.toggle('hidden', !import.meta.env.DEV);
  byId('menu-editor').addEventListener('click', () => selected && options.onOpenEditor(selected.id));
  byId('menu-resume').addEventListener('click', resume);
  byId('menu-restart').addEventListener('click', options.onRestart);
  byId('menu-quit').addEventListener('click', options.onQuit);
  overlay.querySelectorAll<HTMLElement>('[data-open]').forEach((el) => {
    el.addEventListener('click', () => show(el.dataset.open as Screen));
  });
  overlay.querySelectorAll('[data-back]').forEach((el) => el.addEventListener('click', () => show(home)));

  // Runs before the game's own shortcuts, which must not react while a menu is open
  window.addEventListener(
    'keydown',
    (e) => {
      if (!screen) return;
      e.stopImmediatePropagation();
      if (e.code !== 'Escape' || e.repeat) return;
      if (screen === 'pause') resume();
      else if (screen !== 'start') show(home);
    },
    { capture: true }
  );

  render();
  return {
    openStart() {
      home = 'start';
      show('start');
    },
    openPause() {
      home = 'pause';
      show('pause');
    },
    close: () => show(null),
    isOpen: () => screen !== null,
  };
}
