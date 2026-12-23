import '../style.css';
import './editor.css';
import { MAP_FILES } from '../maps';
import { DRAFT_MAP_ID, readDraft, writeDraft } from '../maps/draft';
import { hexKey, worldToHex } from '../world/mapData';
import { type AxialCoord, type MapFile, isInsideOutline, parseMapFile } from '../world/mapFile';
import { type EditorScene, createEditorScene } from './editorScene';
import { type MapIssue, checkMap } from './mapCheck';
import {
  type Item,
  HEX_MAP_SIZES,
  MAP_SIZES,
  type MapState,
  type Symmetry,
  addRoad,
  createNewMap,
  eraseRoads,
  eraseTreesOn,
  findTwin,
  formatMapFile,
  hexLine,
  hexesWithin,
  idFromName,
  isKeep,
  itemRadius,
  mirrorHex,
  mirrorItem,
  newGoldMine,
  paintGround,
  placeItemAt,
  plantTrees,
  putItems,
  removeItems,
  setLevels,
  stateFromFile,
  stateToFile,
} from './mapDoc';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

type ToolId = 'select' | 'ground' | 'height' | 'road' | 'trees' | 'place' | 'erase';
const TOOLS: { id: ToolId; label: string; hint: string }[] = [
  { id: 'select', label: '🖐️ Markera & flytta', hint: '<b>Klicka</b> markera · <b>Dra</b> flytta · <b>R</b> rotera · <b>Delete</b> ta bort' },
  { id: 'ground', label: '🖌️ Mark', hint: '<b>Dra</b> måla · <b>[ ]</b> penselstorlek' },
  { id: 'height', label: '⛰️ Höjd', hint: '<b>Dra</b> ändra höjd · <b>[ ]</b> penselstorlek' },
  { id: 'road', label: '🛤️ Väg', hint: '<b>Dra</b> rita väg · en väg uppför en klippa blir en ramp' },
  { id: 'trees', label: '🌲 Skog', hint: '<b>Dra</b> plantera · <b>[ ]</b> penselstorlek' },
  { id: 'place', label: '🏰 Placera', hint: '<b>Klicka</b> ställ ut · <b>R</b> rotera' },
  { id: 'erase', label: '🧽 Sudda', hint: '<b>Dra</b> ta bort · <b>[ ]</b> penselstorlek' },
];

const GROUNDS: { code: string; label: string; color: string }[] = [
  { code: 'g', label: 'Äng', color: '#469837' },
  { code: 'w', label: 'Vatten', color: '#2f8fd0' },
  { code: 's', label: 'Strand', color: '#e0c48a' },
  { code: 'h', label: 'Kulle', color: '#6a9a3f' },
  { code: 'c', label: 'Klippa', color: '#8b94a0' },
  { code: 'm', label: 'Grönt berg', color: '#356d2c' },
  { code: 'p', label: 'Bergstopp', color: '#9b8e80' },
  { code: 'k', label: 'Stenlagt', color: '#b3bcc8' },
  { code: '.', label: 'Öppet hav', color: '#12385f' },
];

type HeightMode = 'up' | 'down' | 'flat';
const TURN = Math.PI / 6;

const building = (kind: 'keep' | 'farm' | 'tower' | 'lumbermill', team: 'blue' | 'red'): Item => ({
  kind: 'buildings',
  data: { kind, team, x: 0, z: 0, yaw: team === 'blue' ? 2.3562 : -0.7854 },
});
const prop = (path: string, scale: number, clearance = 1.6): Item => ({
  kind: 'props',
  data: { model: `${path}.gltf`, x: 0, z: 0, scale, yaw: 0.5, clearance },
});
type Team = 'blue' | 'red';
const PALETTE: { group: string; entries: { label: string; make: (team: Team) => Item }[] }[] = [
  {
    group: 'Bas',
    entries: [
      { label: '🏰 Slott', make: (t) => building('keep', t) },
      { label: '🪚 Brädgård', make: (t) => building('lumbermill', t) },
      { label: '🌾 Väderkvarn', make: (t) => building('farm', t) },
      { label: '🗼 Vakttorn', make: (t) => building('tower', t) },
      { label: '🪙 Guldgruva', make: (t) => newGoldMine(t, 0, 0, 0.8) },
      { label: '🪓 Arbetare', make: (t) => ({ kind: 'units', data: { team: t, type: 'worker', x: 0, z: 0, yaw: 0, role: 'wood' } }) },
    ],
  },
  {
    group: 'Fritt på kartan',
    entries: [
      { label: '💰 Gul guldgruva', make: () => newGoldMine('neutral', 0, 0, 0.8) },
      { label: '🪨 Sten', make: () => ({ kind: 'stones', data: { x: 0, z: 0, size: 11, yaw: 0 } }) },
      { label: '🛡️ Vakt: riddare', make: () => ({ kind: 'units', data: { team: 'red', type: 'knight', x: 0, z: 0, yaw: 0 } }) },
      { label: '🏹 Vakt: bågskytt', make: () => ({ kind: 'units', data: { team: 'red', type: 'archer', x: 0, z: 0, yaw: 0 } }) },
    ],
  },
  {
    group: 'Dekoration',
    entries: [
      { label: '⛺ Tält', make: () => prop('decoration/props/tent', 4, 2.4) },
      { label: '🚩 Flagga', make: (t) => prop(`decoration/props/flag_${t}`, 4.5, 1.2) },
      { label: '🔥 Fackla', make: () => ({ kind: 'torches', data: { x: 0, z: 0 } }) },
      { label: '🏕️ Lägereld', make: () => ({ kind: 'torches', data: { x: 0, z: 0, light: true, campfire: true } }) },
      { label: '🌾 Sädesfält', make: () => ({ kind: 'props', data: { model: 'buildings/neutral/building_grain.gltf', x: 0, z: 0, scale: 2.251666, yaw: 0, clearance: 2.6, sink: 0.02 } }) },
      { label: '📦 Låda', make: () => prop('decoration/props/crate_A_big', 3.2) },
      { label: '🛢️ Tunna', make: () => prop('decoration/props/barrel', 3.2, 1.2) },
      { label: '🪵 Virke', make: () => prop('decoration/props/resource_lumber', 3.4, 2) },
      { label: '🛒 Skottkärra', make: () => prop('decoration/props/wheelbarrow', 3.4) },
      { label: '⚔️ Vapenställ', make: () => prop('decoration/props/weaponrack', 3.4) },
    ],
  },
];

const SYMMETRIES: { id: Symmetry; label: string }[] = [
  { id: 'none', label: 'Av' },
  { id: 'rotate', label: 'Roterad' },
  { id: 'mirrorX', label: 'Vänster–höger' },
  { id: 'mirrorZ', label: 'Upp–ner' },
];

async function start() {
  const canvas = $<HTMLCanvasElement>('scene-canvas');
  const savedMaps = new Map(MAP_FILES.map((f) => [f.id, f]));

  // ---------------------------------------------------------------- Which map
  let openedId: string | null = null;
  let unsaved = false;
  let state: MapState;
  const confirmLeaving = () =>
    !unsaved || window.confirm(`"${state.name}" har osparade ändringar som försvinner. Vill du fortsätta?`);

  const draft = readDraft();
  const wantedId = new URLSearchParams(location.search).get('map');
  const wanted = wantedId ? savedMaps.get(wantedId) : undefined;
  const openWanted =
    wanted &&
    wantedId !== DRAFT_MAP_ID &&
    !(draft?.openedId === wantedId && draft.unsaved) &&
    (!draft?.unsaved ||
      window.confirm(`Du har osparade ändringar i "${draft.file.name}". Vill du kasta dem och öppna "${wanted.name}"?`));
  if (draft && !openWanted) {
    state = stateFromFile(draft.file);
    ({ openedId, unsaved } = draft);
  } else {
    const file = wanted ?? MAP_FILES[0];
    state = file ? stateFromFile(file) : createNewMap('Min karta', { size: 180 });
    openedId = file?.id ?? null;
  }

  const paletteModels = PALETTE.flatMap((g) => g.entries)
    .flatMap((e) => [e.make('blue'), e.make('red')])
    .flatMap((i) => (i.kind === 'props' ? [i.data.model] : []));
  const scene: EditorScene = await createEditorScene(canvas, paletteModels, (loaded, total) => {
    $('loading-bar-fill').style.width = `${Math.round((loaded / total) * 100)}%`;
    $('loading-status').textContent = `Laddar modeller (${loaded}/${total})…`;
  });

  // ---------------------------------------------------------------- Tool settings
  let tool: ToolId = 'select';
  let brush = 2; // Rings around the middle hex
  let ground = 'g';
  let autoShore = true;
  let heightMode: HeightMode = 'up';
  let roadErase = false;
  let treeType: 'oak' | 'pine' | 'mixed' = 'mixed';
  let density = 3;
  let team: Team = 'blue';
  let placing: Item = PALETTE[0].entries[3].make('blue');
  let placingLabel = PALETTE[0].entries[3].label;
  const erase = { trees: true, items: true, roads: false };
  let symmetry: Symmetry = 'rotate';
  let selected: Item | null = null;
  let issues: MapIssue[] = [];

  // ---------------------------------------------------------------- Changing the map
  const undoStack: MapState[] = [];
  const redoStack: MapState[] = [];
  let draftTimer = 0;

  const saveDraft = () => {
    window.clearTimeout(draftTimer);
    writeDraft({ file: stateToFile(state), openedId, unsaved });
  };
  const refresh = () => {
    scene.show(state);
    if (selected && !state.items.includes(selected)) selected = null;
    showSelection();
    issues = checkMap(stateToFile(state), scene.getMap(), scene.getProps(), state.items);
    renderStatus();
    window.clearTimeout(draftTimer);
    draftTimer = window.setTimeout(saveDraft, 400);
  };
  const commit = (next: MapState, before = state) => {
    if (next === before) return;
    undoStack.push(before);
    if (undoStack.length > 200) undoStack.shift();
    redoStack.length = 0;
    state = next;
    unsaved = true;
    refresh();
  };
  const step = (from: MapState[], to: MapState[]) => {
    if (stroke) return;
    const next = from.pop();
    if (!next) return;
    to.push(state);
    state = next;
    unsaved = true;
    refresh();
  };
  const openState = (next: MapState, id: string | null, isUnsaved: boolean) => {
    state = next;
    openedId = id;
    unsaved = isUnsaved;
    undoStack.length = 0;
    redoStack.length = 0;
    selected = null;
    refresh();
    scene.frameMap();
  };

  const withMirror = (items: Item[]) =>
    symmetry === 'none'
      ? items
      : items.flatMap((item) => {
          const twin = mirrorItem(symmetry, item);
          // In the very middle the two would stand on top of each other
          const isSamePlace = Math.hypot(twin.data.x - item.data.x, twin.data.z - item.data.z) < itemRadius(item);
          return isSamePlace ? [item] : [item, twin];
        });
  const withTwin = (item: Item) => [item, findTwin(state, symmetry, item)].filter((i): i is Item => i !== null);

  const showSelection = () => scene.setSelected(tool === 'select' && selected ? withTwin(selected) : []);

  const replaceSelected = (next: Item) => {
    if (!selected) return;
    const old = withTwin(selected);
    // Moving something onto its own mirror image would double it, so then only one is left
    const added = old.length > 1 ? withMirror([next]) : [next];
    selected = next;
    commit(putItems(state, added, old));
  };

  // ---------------------------------------------------------------- Brush strokes
  interface Stroke {
    before: MapState;
    lastHex: AxialCoord;
    touched: Set<string>;
    path: AxialCoord[];
    flatLevel: number;
    drag?: { offset: [number, number]; moved: boolean; next: Item };
  }
  let stroke: Stroke | null = null;
  let hover: { x: number; z: number; hex: AxialCoord } | null = null;
  let lastThings = 0;

  const usesBrush = () => tool === 'ground' || tool === 'height' || tool === 'trees' || tool === 'erase' || (tool === 'road' && roadErase);
  const brushHexes = (center: AxialCoord) =>
    hexesWithin(center, tool === 'road' ? 0 : brush - 1).filter((h) => isInsideOutline(state, h));
  const mirrored = (hexes: AxialCoord[]) => (symmetry === 'none' ? [] : hexes.map((h) => mirrorHex(symmetry, h)));

  const applyBrush = (hexes: AxialCoord[]) => {
    if (!stroke) return;
    const s = stroke;
    const fresh = hexes.filter((h) => !s.touched.has(hexKey(...h)));
    if (fresh.length === 0) return;
    const keys = [...new Set([...fresh, ...mirrored(fresh)].map((h) => hexKey(...h)))].filter((k) => !s.touched.has(k));
    keys.forEach((k) => s.touched.add(k));
    if (tool === 'ground') state = paintGround(state, keys, ground, autoShore);
    if (tool === 'height') {
      state = setLevels(state, keys, (old) => (heightMode === 'flat' ? s.flatLevel : old + (heightMode === 'up' ? 1 : -1)));
    }
    if (tool === 'road') state = eraseRoads(state, new Set(keys));
    if (tool === 'trees') state = plantTrees(state, fresh, treeType, density, symmetry);
    if (tool === 'erase') {
      const area = new Set(keys);
      if (erase.trees) state = eraseTreesOn(state, area);
      if (erase.roads) state = eraseRoads(state, area);
      if (erase.items) {
        const isTouched = ({ data }: Item) => {
          const { q, r } = worldToHex(data.x, data.z);
          return area.has(hexKey(q, r));
        };
        state = removeItems(state, state.items.filter(isTouched));
      }
    }
    // Things on the ground take longer to redraw, so they follow a few times a second
    const now = performance.now();
    const quick = tool === 'ground' || tool === 'height' || now - lastThings < 180;
    if (!quick) lastThings = now;
    scene.show(state, quick);
  };

  const drawRoad = () => {
    if (!stroke) return;
    const before = stroke.before;
    state = addRoad(before, stroke.path);
    if (symmetry !== 'none') state = addRoad(state, mirrored(stroke.path));
    scene.show(state, true);
  };

  const updateHover = () => {
    if (tool === 'place') {
      scene.setOutlines([]);
      scene.setGhosts(hover ? withMirror([placeItemAt(placing, hover.x, hover.z)]) : []);
      return;
    }
    if (!stroke?.drag) scene.setGhosts([]);
    if (!hover || tool === 'select') return scene.setOutlines([]);
    const hexes = usesBrush() ? brushHexes(hover.hex) : [hover.hex];
    scene.setOutlines([
      { hexes: mirrored(hexes), color: '#9ca3af' },
      { hexes, color: tool === 'erase' || roadEraseActive() ? '#f87171' : '#fde047' },
    ]);
  };
  const roadEraseActive = () => tool === 'road' && roadErase;

  canvas.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || stroke) return;
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    const at = scene.pickGround(e);
    if (!at) return;
    hover = at;
    if (tool === 'place') {
      const item = placeItemAt(placing, at.x, at.z);
      commit(putItems(state, withMirror([item])));
      return;
    }
    if (tool === 'select') {
      selected = scene.pickItem(e);
      showSelection();
      renderTools();
      if (!selected) return;
    }
    canvas.setPointerCapture(e.pointerId);
    stroke = {
      before: state,
      lastHex: at.hex,
      touched: new Set(),
      path: [at.hex],
      flatLevel: state.cells.get(hexKey(...at.hex))?.level ?? 2,
    };
    if (selected && tool === 'select') {
      stroke.drag = { offset: [selected.data.x - at.x, selected.data.z - at.z], moved: false, next: selected };
    } else if (usesBrush()) {
      applyBrush(brushHexes(at.hex));
    }
  });

  canvas.addEventListener('pointermove', (e) => {
    const at = scene.pickGround(e);
    hover = at;
    if (stroke && at) {
      const { drag } = stroke;
      const sameHex = hexKey(...at.hex) === hexKey(...stroke.lastHex);
      if (drag && selected) {
        const x = at.x + drag.offset[0];
        const z = at.z + drag.offset[1];
        if (drag.moved || Math.hypot(x - selected.data.x, z - selected.data.z) > 0.6) {
          drag.moved = true;
          drag.next = placeItemAt(selected, x, z);
          scene.setGhosts(withTwin(selected).length > 1 ? withMirror([drag.next]) : [drag.next]);
        }
      } else if (!sameHex) {
        const line = hexLine(stroke.lastHex, at.hex);
        stroke.lastHex = at.hex;
        if (usesBrush()) {
          const all = new Map(line.flatMap(brushHexes).map((h) => [hexKey(...h), h]));
          applyBrush([...all.values()]);
        } else {
          stroke.path.push(...line.slice(1));
          drawRoad();
        }
      }
    }
    updateHover();
  });

  const endStroke = () => {
    if (!stroke) return;
    const { before, drag } = stroke;
    stroke = null;
    if (drag) {
      if (drag.moved) replaceSelected(drag.next);
    } else {
      commit(state, before);
    }
    updateHover();
  };
  canvas.addEventListener('pointerup', (e) => e.button === 0 && endStroke());
  canvas.addEventListener('pointercancel', endStroke);
  canvas.addEventListener('pointerleave', () => {
    hover = null;
    if (!stroke) updateHover();
  });

  // ---------------------------------------------------------------- Keyboard
  const turnBy = (angle: number) => {
    if (tool === 'place') {
      placing = placeItemAt(placing, placing.data.x, placing.data.z, angle);
      updateHover();
    } else if (tool === 'select' && selected && !stroke) {
      replaceSelected(placeItemAt(selected, selected.data.x, selected.data.z, angle));
    }
  };
  const deleteSelected = () => {
    if (!selected || stroke) return;
    if (isKeep(selected)) return toast('Slottet kan flyttas men inte tas bort');
    commit(removeItems(state, withTwin(selected)));
    renderTools();
  };
  const setBrush = (size: number) => {
    brush = Math.max(1, Math.min(8, size));
    renderTools();
    updateHover();
  };

  // Before the camera's own listener, which would take Ctrl+S for S
  window.addEventListener(
    'keydown',
    (e) => {
      if (e.ctrlKey || e.metaKey) {
        e.stopImmediatePropagation();
        const isTyping = e.target instanceof HTMLInputElement;
        const key = e.key.toLowerCase();
        if (key === 's') {
          e.preventDefault();
          void save();
        } else if (!isTyping && (key === 'y' || (key === 'z' && e.shiftKey))) {
          e.preventDefault();
          step(redoStack, undoStack);
        } else if (!isTyping && key === 'z') {
          e.preventDefault();
          step(undoStack, redoStack);
        }
        return;
      }
      if (e.target instanceof HTMLInputElement || $<HTMLDialogElement>('ed-new-dialog').open) return;
      if (e.key >= '1' && e.key <= String(TOOLS.length)) setTool(TOOLS[Number(e.key) - 1].id);
      else if (e.code === 'KeyR') turnBy(e.shiftKey ? -TURN : TURN);
      else if (e.key === 'Delete' || e.key === 'Backspace') deleteSelected();
      else if (e.key === '[') setBrush(brush - 1);
      else if (e.key === ']') setBrush(brush + 1);
      else if (e.key === 'Escape') setTool('select');
    },
    { capture: true }
  );

  // ---------------------------------------------------------------- Panels
  const button = (label: string, active: boolean, onClick: () => void, swatch?: string) => {
    const btn = document.createElement('button');
    btn.className = `cam-btn${active ? ' active' : ''}`;
    if (swatch) {
      const dot = document.createElement('span');
      dot.className = 'ed-swatch';
      dot.style.background = swatch;
      btn.append(dot);
    }
    btn.append(label);
    btn.addEventListener('click', () => {
      onClick();
      btn.blur();
    });
    return btn;
  };
  const section = (label: string, ...children: HTMLElement[]) => {
    const el = document.createElement('div');
    el.className = 'hud-section';
    const head = document.createElement('div');
    head.className = 'hud-label';
    head.textContent = label;
    el.append(head, ...children);
    return el;
  };
  const grid = (...children: HTMLElement[]) => {
    const el = document.createElement('div');
    el.className = 'cam-grid';
    el.append(...children);
    return el;
  };
  const range = (label: string, value: number, max: number, onChange: (v: number) => void) => {
    const wrap = document.createElement('label');
    const head = document.createElement('div');
    head.className = 'ed-range';
    const number = document.createElement('span');
    number.textContent = String(value);
    head.append(label, number);
    const input = document.createElement('input');
    Object.assign(input, { type: 'range', min: '1', max: String(max), value: String(value) });
    input.addEventListener('input', () => {
      number.textContent = input.value;
      onChange(Number(input.value));
    });
    input.addEventListener('change', () => input.blur());
    wrap.append(head, input);
    return wrap;
  };
  const toggle = (label: string, checked: boolean, onChange: (v: boolean) => void) => {
    const row = document.createElement('label');
    row.className = 'toggle-row';
    const text = document.createElement('span');
    text.textContent = label;
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.checked = checked;
    input.addEventListener('change', () => {
      onChange(input.checked);
      input.blur();
    });
    row.append(text, input);
    return row;
  };
  const note = (text: string) => {
    const el = document.createElement('p');
    el.className = 'ed-note';
    el.textContent = text;
    return el;
  };

  function setTool(next: ToolId) {
    if (stroke) return;
    tool = next;
    if (tool !== 'select') selected = null;
    showSelection();
    renderTools();
    updateHover();
  }
  /** For buttons that change a setting of the current tool. */
  const pick = (change: () => void) => () => {
    change();
    renderTools();
    updateHover();
  };

  function toolOptions(): HTMLElement[] {
    const brushRange = range('Penselstorlek', brush, 8, (v) => (brush = v));
    switch (tool) {
      case 'select': {
        if (!selected) return [note('Klicka på en byggnad, gruva, sten, enhet eller dekoration. Skog målas och suddas med pensel.')];
        const actions = [button('↻ Rotera', false, () => turnBy(TURN))];
        if (!isKeep(selected)) actions.push(button('🗑️ Ta bort', false, deleteSelected));
        const parts: HTMLElement[] = [grid(...actions)];
        if (selected.kind === 'units' && selected.data.type === 'worker') {
          const { data } = selected;
          const roles = { wood: '🪵 Trä', stone: '🪨 Sten', gold: '🪙 Guld' } as const;
          parts.push(
            section(
              'Börjar med',
              grid(
                ...(Object.keys(roles) as (keyof typeof roles)[]).map((role) =>
                  button(roles[role], (data.role ?? 'wood') === role, () => {
                    replaceSelected({ kind: 'units', data: { ...data, role } });
                    renderTools();
                  })
                )
              )
            )
          );
        }
        return parts;
      }
      case 'ground':
        return [
          brushRange,
          grid(...GROUNDS.map((g) => button(g.label, ground === g.code, pick(() => (ground = g.code)), g.color))),
          toggle('Strand vid vatten', autoShore, (v) => (autoShore = v)),
        ];
      case 'height':
        return [
          brushRange,
          grid(
            button('⬆ Höj', heightMode === 'up', pick(() => (heightMode = 'up'))),
            button('⬇ Sänk', heightMode === 'down', pick(() => (heightMode = 'down'))),
            button('➖ Jämna ut', heightMode === 'flat', pick(() => (heightMode = 'flat')))
          ),
          note('Ett steg blir en backe som går att gå i. Två steg blir en klippa som bara en väg tar sig upp för.'),
        ];
      case 'road':
        return [
          grid(
            button('✏️ Rita', !roadErase, pick(() => (roadErase = false))),
            button('🧽 Sudda', roadErase, pick(() => (roadErase = true)))
          ),
        ];
      case 'trees':
        return [
          brushRange,
          range('Träd per ruta', density, 4, (v) => (density = v)),
          grid(
            button('🌳🌲 Blandat', treeType === 'mixed', pick(() => (treeType = 'mixed'))),
            button('🌳 Löv', treeType === 'oak', pick(() => (treeType = 'oak'))),
            button('🌲 Barr', treeType === 'pine', pick(() => (treeType = 'pine')))
          ),
          note('Tre träd eller fler i en ruta stänger vägen för trupper tills skogen huggs ner.'),
        ];
      case 'place':
        return [
          grid(
            button('Blå', team === 'blue', pick(() => setTeam('blue')), '#3b82f6'),
            button('Röd', team === 'red', pick(() => setTeam('red')), '#ef4444')
          ),
          ...PALETTE.map(({ group, entries }) =>
            section(
              group,
              grid(
                ...entries.map(({ label, make }) =>
                  button(
                    label,
                    placingLabel === label,
                    pick(() => {
                      placing = make(team);
                      placingLabel = label;
                    })
                  )
                )
              )
            )
          ),
        ];
      case 'erase':
        return [
          brushRange,
          toggle('Träd', erase.trees, (v) => (erase.trees = v)),
          toggle('Föremål', erase.items, (v) => (erase.items = v)),
          toggle('Vägar', erase.roads, (v) => (erase.roads = v)),
        ];
    }
  }
  const setTeam = (next: Team) => {
    team = next;
    const entry = PALETTE.flatMap((g) => g.entries).find((e) => e.label === placingLabel);
    if (entry) placing = entry.make(team);
  };

  function renderTools() {
    const tools = document.createElement('div');
    tools.className = 'hud-section';
    TOOLS.forEach(({ id, label }, i) => {
      const btn = button(label, tool === id, () => setTool(id));
      btn.classList.add('ed-tool');
      const key = document.createElement('kbd');
      key.textContent = String(i + 1);
      btn.append(key);
      tools.append(btn);
    });
    $('ed-tools').replaceChildren(tools, ...toolOptions());
    $('ed-hint').innerHTML = `${TOOLS.find((t) => t.id === tool)!.hint} · <b>WASD</b> panorera · <b>Högerdrag</b> snurra · <b>Hjul</b> zooma`;
  }

  function renderSymmetry() {
    $('ed-symmetry').replaceChildren(
      ...SYMMETRIES.map(({ id, label }) =>
        button(label, symmetry === id, () => {
          symmetry = id;
          renderSymmetry();
          showSelection();
        })
      )
    );
  }

  function renderStatus() {
    const name = $<HTMLInputElement>('ed-name');
    if (document.activeElement !== name) name.value = state.name;
    $('ed-unsaved').style.visibility = unsaved ? 'visible' : 'hidden';
    $<HTMLButtonElement>('ed-undo').disabled = undoStack.length === 0;
    $<HTMLButtonElement>('ed-redo').disabled = redoStack.length === 0;
    const open = $<HTMLSelectElement>('ed-open');
    open.replaceChildren(new Option('Öppna…', ''), ...[...savedMaps.values()].map((f) => new Option(f.name, f.id)));

    const rows = issues.slice(0, 12).map(({ level, text, at }) => {
      const row = document.createElement('button');
      row.className = `ed-issue ${level}`;
      row.textContent = text;
      if (at) row.addEventListener('click', () => scene.lookAt(at.x, at.z, 45));
      return row;
    });
    if (rows.length === 0) {
      const ok = document.createElement('div');
      ok.className = 'ed-issue ok';
      ok.textContent = 'Kartan går att spela';
      $('ed-issues').replaceChildren(ok);
    } else {
      const more = issues.length - rows.length;
      $('ed-issues').replaceChildren(...rows, ...(more > 0 ? [note(`…och ${more} till`)] : []));
    }

    $('ed-cameras').replaceChildren(
      ...state.cameras.map((cam, i) => {
        const row = document.createElement('div');
        row.className = 'ed-camera';
        const go = button(`${i === 0 ? '▶ ' : ''}${cam.label}`, false, () => scene.lookAt(cam.target[0], cam.target[2], cam.distance));
        if (i === 0) go.title = 'Här börjar matchen';
        const set = button('📷', false, () => {
          commit({ ...state, cameras: state.cameras.map((c) => (c === cam ? { ...cam, ...scene.getView() } : c)) });
        });
        set.title = 'Byt till vyn som syns nu';
        row.append(go, set);
        if (state.cameras.length > 1) {
          const remove = button('✕', false, () => commit({ ...state, cameras: state.cameras.filter((c) => c !== cam) }));
          remove.title = 'Ta bort';
          row.append(remove);
        }
        return row;
      })
    );
  }

  let toastTimer = 0;
  function toast(text: string) {
    const el = $('ed-toast');
    el.textContent = text;
    el.classList.remove('hidden');
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => el.classList.add('hidden'), 3500);
  }

  // ---------------------------------------------------------------- Files
  const freeId = (name: string) => {
    const base = idFromName(name);
    const isTaken = (id: string) => savedMaps.has(id) || id === DRAFT_MAP_ID || id === 'demo_valley';
    let id = base;
    for (let n = 2; isTaken(id); n++) id = `${base.slice(0, 36)}_${n}`;
    return id;
  };
  const download = (file: MapFile) => {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([formatMapFile(file)], { type: 'application/json' }));
    link.download = `${file.id}.json`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  };

  async function save(asCopy = false) {
    if (stroke) return;
    if (!import.meta.env.DEV) {
      download({ ...stateToFile(state), id: openedId ?? freeId(state.name) });
      return toast('Lägg filen i src/maps för att få med kartan i spelet');
    }
    const name = asCopy ? `${state.name} (kopia)` : state.name;
    const id = asCopy || !openedId ? freeId(name) : openedId;
    const saving = state;
    const file = { ...stateToFile(saving), id, name };
    try {
      parseMapFile(file);
      const res = await fetch(`/__maps/${id}`, { method: 'PUT', body: formatMapFile(file) });
      if (!res.ok) throw new Error(await res.text());
    } catch (err) {
      return toast(`Kunde inte spara: ${err instanceof Error ? err.message : err}`);
    }
    savedMaps.set(id, file);
    openedId = id;
    unsaved = state !== saving; // Drawn on while it was being written
    state = { ...state, id, name };
    renderStatus();
    saveDraft();
    toast(`Sparad som src/maps/${id}.json`);
  }

  const openFile = (file: MapFile, id: string | null) => openState(stateFromFile(file), id, id === null);

  $('ed-undo').addEventListener('click', () => step(undoStack, redoStack));
  $('ed-redo').addEventListener('click', () => step(redoStack, undoStack));
  $('ed-save').addEventListener('click', () => void save());
  $('ed-copy').addEventListener('click', () => void save(true));
  $('ed-open').addEventListener('change', () => {
    const file = savedMaps.get($<HTMLSelectElement>('ed-open').value);
    $<HTMLSelectElement>('ed-open').value = '';
    if (file && confirmLeaving()) openFile(file, file.id);
  });
  $('ed-name').addEventListener('change', () => {
    const name = $<HTMLInputElement>('ed-name').value.trim();
    if (name && name !== state.name) commit({ ...state, name });
    renderStatus();
  });
  $('ed-name').addEventListener('keydown', (e) => e.key === 'Enter' && $('ed-name').blur());

  const dialog = $<HTMLDialogElement>('ed-new-dialog');
  const newShape = $<HTMLSelectElement>('ed-new-shape');
  const newWidth = $<HTMLSelectElement>('ed-new-width');
  const newDepth = $<HTMLSelectElement>('ed-new-depth');
  const fillSizes = (select: HTMLSelectElement, sizes: number[]) => {
    const chosen = sizes.includes(Number(select.value)) ? Number(select.value) : 180;
    select.replaceChildren(...sizes.map((s) => new Option(`${s} m`, String(s), s === chosen, s === chosen)));
  };
  const renderShape = () => {
    const isHex = newShape.value === 'hex';
    fillSizes(newWidth, isHex ? HEX_MAP_SIZES : MAP_SIZES);
    fillSizes(newDepth, MAP_SIZES);
    newDepth.parentElement!.classList.toggle('hidden', isHex);
  };
  newShape.addEventListener('change', renderShape);
  renderShape();
  $('ed-new').addEventListener('click', () => {
    if (!confirmLeaving()) return;
    dialog.returnValue = '';
    dialog.showModal();
  });
  $('ed-new-cancel').addEventListener('click', () => dialog.close('cancel'));
  dialog.addEventListener('close', () => {
    if (dialog.returnValue !== 'ok') return;
    const name = $<HTMLInputElement>('ed-new-name').value.trim() || 'Min karta';
    const width = Number(newWidth.value);
    const depth = Number(newDepth.value);
    const shape =
      newShape.value === 'hex'
        ? { size: width, outline: { shape: 'hex' as const } }
        : width === depth
          ? { size: width }
          : { size: Math.max(width, depth), outline: { shape: 'rect' as const, width, depth } };
    openState(createNewMap(name, shape), null, true);
  });

  $('ed-download').addEventListener('click', () => download({ ...stateToFile(state), id: openedId ?? freeId(state.name) }));
  $('ed-import').addEventListener('click', () => $('ed-file').click());
  $('ed-file').addEventListener('change', async () => {
    const input = $<HTMLInputElement>('ed-file');
    const file = input.files?.[0];
    if (!file || !confirmLeaving()) return;
    try {
      openFile(parseMapFile(JSON.parse(await file.text())), null);
    } catch (err) {
      toast(`Kunde inte läsa filen: ${err instanceof Error ? err.message : err}`);
    }
    input.value = '';
  });

  $('ed-play').addEventListener('click', () => {
    const error = issues.find((i) => i.level === 'error');
    if (error) return toast(`Går inte att spela än: ${error.text}`);
    saveDraft();
    location.href = `./?map=${DRAFT_MAP_ID}`;
  });
  $('ed-exit').addEventListener('click', () => {
    saveDraft();
    location.href = openedId ? `./?map=${openedId}` : './';
  });
  $('ed-add-camera').addEventListener('click', () => {
    const label = `Vy ${state.cameras.length + 1}`;
    commit({ ...state, cameras: [...state.cameras, { id: `view_${Date.now().toString(36)}`, label, ...scene.getView() }] });
  });
  window.addEventListener('pagehide', saveDraft);

  renderSymmetry();
  renderTools();
  refresh();
  scene.frameMap();
  $('loading-overlay').classList.add('hidden');
}

start().catch((err) => {
  console.error('The map editor failed to start:', err);
  $('loading-status').textContent = `Fel vid laddning: ${String(err)}`;
});
