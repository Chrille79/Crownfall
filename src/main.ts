import './style.css';
import * as THREE from 'three/webgpu';
import { float, mix, mrt, normalView, output, pass, smoothstep, uniform, vec4 } from 'three/tsl';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { bloom } from 'three/examples/jsm/tsl/display/BloomNode.js';
import { ao } from 'three/examples/jsm/tsl/display/GTAONode.js';

import { musicPlayer } from './audio/musicPlayer';
import { soundManager } from './audio/soundManager';
import { createRTSCamera } from './controls/rtsCamera';
import { type ScreenBox, createTouchControls, isTouch, isTouchDevice } from './controls/touchControls';
import { type MapEntry, MAPS as SAVED_MAPS, getDraftEntry, withOpponents } from './maps';
import { DRAFT_MAP_ID } from './maps/draft';
import { createGameMenu } from './ui/gameMenu';
import { type GraphicsSettings, createGraphicsQuality, pixelRatioFor } from './ui/graphicsQuality';
import { createMinimap } from './ui/minimap';
import { createPerfBar } from './ui/perfBar';
import { rememberInputs } from './ui/rememberInputs';
import { createCommandTips } from './ui/commandTips';
import { getTouchButtons } from './ui/touchHud';
import { type AiPlayer, type AttackPlans, type Difficulty, createAiPlayer } from './world/aiPlayer';
import { createAssetBank } from './world/assets';
import { TimeOfDayPreset, buildAtmosphere } from './world/atmosphere';
import {
  BUILDING_BLUEPRINTS,
  BuildingKind,
  ConstructionSystem,
  createConstructionSystem,
} from './world/construction';
import { EconomyNodesManager } from './world/economyNodes';
import { EffectsSystem, buildEffectsSystem } from './world/effects';
import { EnemyBuilding, EnemyBuildingsManager } from './world/enemyBuildings';
import { FogOfWarSystem, buildFogOfWarSystem } from './world/fogOfWar';
import { KAYKIT_TERRAIN_ASSETS, buildKayKitHexTerrain } from './world/kaykitHexTerrain';
import {
  AnimatedPart,
  REQUIRED_ASSETS,
} from './world/propsAndBuildings';
import { CATAPULT_TOWER_LEVEL, MAX_TRAINING_QUEUE, TOWER_LEVELS } from './world/gameRules';
import { WATER_Y } from './world/mapData';
import { teamModels } from './world/mapProps';
import { PLAYER_TEAM, TEAMS, TEAM_INFO, type UnitTeam } from './world/teams';
import { TerrainResult, buildTerrain } from './world/terrain';
import { SharedWorldUniforms, createSharedWorldUniforms } from './world/tslShaders';
import { type TrainingQueue, type TrainingSystem, createTrainingSystem } from './world/training';
import { InteractiveTreeManager } from './world/treeManager';
import {
  type GameUnit,
  ResourceKind,
  STARTING_RESOURCES,
  TeamBase,
  UNIT_COSTS,
  UnitSystem,
  UnitType,
  WorkerCommandMode,
} from './world/units/types';
import { buildUnitSystem } from './world/units/unitSystem';
import { KAYKIT_WATER_ASSETS, WaterSystem, buildWaterSystem } from './world/water';
import { HexNavigation, WorldMapData, createHexNavigation } from './world/worldMap';

const DEFAULT_MAP_ID = 'twisted_meadows';
const REQUESTED_MAP_ID = new URLSearchParams(location.search).get('map');
const START_MAP_ID = REQUESTED_MAP_ID ?? DEFAULT_MAP_ID;
const draftEntry = START_MAP_ID === DRAFT_MAP_ID ? getDraftEntry() : null;
const MAPS = draftEntry ? [draftEntry, ...SAVED_MAPS] : SAVED_MAPS;

/** One participant in the match. */
interface MatchSide {
  team: UnitTeam;
  construction: ConstructionSystem;
  ai: AiPlayer | null; // Null for the player
}

interface ActiveMapRuntime {
  entry: MapEntry;
  map: WorldMapData;
  nav: HexNavigation;
  root: THREE.Group;
  terrain: TerrainResult;
  kaykitTerrain: THREE.Group;
  water: WaterSystem;
  mountainPinesGroup: THREE.Group;
  animatedParts: AnimatedPart[];
  treeManager: InteractiveTreeManager;
  economyNodes: EconomyNodesManager;
  enemyBuildings: EnemyBuildingsManager;
  sides: MatchSide[]; // Whoever has a base, the player first
  construction: ConstructionSystem; // The player's
  training: TrainingSystem;
  gameOver: boolean;
  keepDropoffPos: THREE.Vector3;
  foodCapacity: number;
  fogOfWar: FogOfWarSystem;
  units: UnitSystem;
  effects: EffectsSystem;
}

async function bootstrap() {
  const canvas = document.getElementById('scene-canvas') as HTMLCanvasElement;
  const loadingOverlay = document.getElementById('loading-overlay') as HTMLDivElement;
  const loadingFill = document.getElementById('loading-bar-fill') as HTMLDivElement;
  const loadingStatus = document.getElementById('loading-status') as HTMLParagraphElement;
  const minimapLabelEl = document.getElementById('minimap-label') as HTMLDivElement;
  const minimapCanvas = document.getElementById('minimap-canvas') as HTMLCanvasElement;
  const camButtonsWrap = document.getElementById('cam-buttons') as HTMLDivElement;
  const workerLabelEl = document.getElementById('worker-label') as HTMLDivElement;
  const resWoodEl = document.getElementById('res-wood') as HTMLSpanElement;
  const resStoneEl = document.getElementById('res-stone') as HTMLSpanElement;
  const resGoldEl = document.getElementById('res-gold') as HTMLSpanElement;
  const resFoodEl = document.getElementById('res-food') as HTMLSpanElement;
  const clockIconEl = document.getElementById('clock-icon') as HTMLSpanElement;
  const clockTimeEl = document.getElementById('clock-time') as HTMLSpanElement;
  const clockDayEl = document.getElementById('clock-day') as HTMLSpanElement;
  const dayCycleToggle = document.getElementById('toggle-day-cycle') as HTMLInputElement;
  const dayCycleLabelEl = document.getElementById('day-cycle-label') as HTMLSpanElement;
  const floatingPopupsEl = document.getElementById('floating-popups') as HTMLDivElement;
  const selectionBoxEl = document.getElementById('selection-box') as HTMLDivElement;
  const hpBarsLayerEl = document.getElementById('hp-bars-layer') as HTMLDivElement;
  const hpBarDom = new Map<string, HTMLDivElement>();
  const victoryOverlayEl = document.getElementById('victory-overlay') as HTMLDivElement;
  const victoryIconEl = document.getElementById('victory-icon') as HTMLDivElement;
  const victoryTitleEl = document.getElementById('victory-title') as HTMLHeadingElement;
  const alertBannerEl = document.getElementById('alert-banner') as HTMLDivElement;
  const victoryTextEl = document.getElementById('victory-text') as HTMLParagraphElement;
  const placementBannerEl = document.getElementById('placement-banner') as HTMLDivElement;
  const armyCountBtn = document.getElementById('btn-select-army') as HTMLButtonElement;
  const attackMoveBtn = document.getElementById('btn-attack-move') as HTMLButtonElement;
  const controlGroupsBarEl = document.getElementById('control-groups-bar') as HTMLDivElement;
  const cmdPanelBuild = document.getElementById('cmd-panel-build') as HTMLDivElement;
  const cmdPanelTrain = document.getElementById('cmd-panel-train') as HTMLDivElement;
  const cmdPanelTower = document.getElementById('cmd-panel-tower') as HTMLDivElement;
  const upgradeTowerBtn = document.getElementById('btn-upgrade-tower') as HTMLButtonElement;
  const towerStatsEl = document.getElementById('tower-stats') as HTMLSpanElement;
  const commandCardEl = document.getElementById('command-card') as HTMLElement;
  const cmdTitleEl = document.getElementById('cmd-title') as HTMLSpanElement;
  const trainingStripEl = document.getElementById('training-strip') as HTMLDivElement;
  const idleWorkersBtn = document.getElementById('btn-idle-workers') as HTMLButtonElement;
  const buildBtns = document.querySelectorAll<HTMLButtonElement>('[data-build]');
  const trainBtns = document.querySelectorAll<HTMLButtonElement>('[data-train]');

  // Only the icons are shown, so screen readers need them here
  for (const btn of [...buildBtns, ...trainBtns]) btn.ariaLabel = btn.querySelector('.cmd-name')!.textContent;

  // Switches as soon as the other kind of input is used, e.g. a mouse or trackpad on an iPad
  let touchMode = isTouchDevice();
  const touchButtons = getTouchButtons();
  createCommandTips(document.getElementById('command-tip') as HTMLDivElement, commandCardEl);
  let boxMode = false; // The next drag with a finger selects units
  let rallyMode = false; // The next tap sets the rally point of the selected building
  const rallyBtn = document.getElementById('btn-rally') as HTMLButtonElement;

  const resources = { ...STARTING_RESOURCES };
  let armyCount = 0;
  const projVec = new THREE.Vector3();
  const spawnFloatingPopup = (text: string, colorHex: string, worldPos: THREE.Vector3) => {
    projVec.copy(worldPos).project(camera);
    if (projVec.z > 1) return;
    const sx = (projVec.x * 0.5 + 0.5) * window.innerWidth;
    const sy = (-projVec.y * 0.5 + 0.5) * window.innerHeight;
    const el = document.createElement('div');
    el.className = 'float-popup';
    el.textContent = text;
    el.style.color = colorHex;
    el.style.left = `${sx}px`;
    el.style.top = `${sy}px`;
    floatingPopupsEl.appendChild(el);
    window.setTimeout(() => el.remove(), 1400);
  };

  let alertHideTimer = 0;
  const showAlert = (text: string) => {
    alertBannerEl.textContent = text;
    alertBannerEl.classList.remove('hidden');
    window.clearTimeout(alertHideTimer);
    alertHideTimer = window.setTimeout(() => alertBannerEl.classList.add('hidden'), 4500);
  };

  const showGameResult = (won: boolean, text: string) => {
    victoryIconEl.textContent = won ? '🏆' : '💀';
    victoryTitleEl.textContent = won ? 'SEGER!' : 'NEDERLAG';
    victoryTextEl.textContent = text;
    victoryOverlayEl.classList.remove('hidden');
    if (won) soundManager.playUI('victory');
  };

  const bumpEl = (el: HTMLElement) => {
    el.classList.remove('bump');
    void el.offsetWidth;
    el.classList.add('bump');
    window.setTimeout(() => el.classList.remove('bump'), 220);
  };

  /** Phones show only the icon and the number. */
  const setTabLabel = (btn: HTMLButtonElement, icon: string, label: string, count: number) => {
    if (btn.dataset.count === String(count)) return; // Replacing the text during a press loses the click
    btn.dataset.count = String(count);
    btn.ariaLabel = `${label} (${count})`;
    btn.innerHTML = `${icon}<span class="label"> ${label} (</span>${count}<span class="label">)</span>`;
  };

  const refreshEconomyUI = () => {
    resWoodEl.textContent = String(resources.wood);
    resStoneEl.textContent = String(resources.stone);
    resGoldEl.textContent = String(resources.gold);
    const foodUsed = activeRuntime ? activeRuntime.units.getFoodUsed() + activeRuntime.training.getReservedFood() : 5;
    const foodCap = activeRuntime ? activeRuntime.foodCapacity : 12;
    resFoodEl.textContent = `${foodUsed} / ${foodCap}`;
    resFoodEl.style.color = foodUsed >= foodCap ? '#fca5a5' : '#fff4d2';
    armyCount = activeRuntime ? activeRuntime.units.getArmyCount() : 0;
    setTabLabel(armyCountBtn, '⚔️', 'Armé', armyCount);

    const placingKind = activeRuntime?.construction.getPlacingKind() ?? null;

    buildBtns.forEach((btn) => {
      const k = btn.dataset.build as BuildingKind;
      const bp = BUILDING_BLUEPRINTS[k];
      const canAfford = resources.wood >= bp.woodCost && resources.stone >= bp.stoneCost;
      btn.disabled = !canAfford;
      btn.classList.toggle('active', placingKind === k);
    });

    trainBtns.forEach((btn) => {
      const ut = btn.dataset.train as UnitType;
      const c = UNIT_COSTS[ut];
      const queue = pickQueue(ut);
      btn.classList.toggle('hidden', !selectedBuilding?.trains.includes(ut));
      const locked = !activeRuntime?.training.isUnlocked(ut);
      btn.disabled = locked || !queue || resources.gold < c.gold || resources.wood < c.wood;
      if (ut === 'catapult') {
        btn.querySelector('.cmd-cost')!.textContent = locked
          ? `🔒 Kräver ett torn på nivå ${CATAPULT_TOWER_LEVEL}`
          : `${c.gold}🪙 ${c.wood}🪵 · ${c.food}🌾`;
      }
      if (!queue) btn.dataset.tip = 'Kön är full';
      else if (ut === 'catapult') btn.dataset.tip = `Bygg ${c.label} (${c.trainSeconds} s). Skjuter långt och krossar byggnader. Lagas av arbetare`;
      else btn.dataset.tip = `Träna ${c.label} (${c.trainSeconds} s)`;
    });
    renderTrainingStrip();
    renderTowerPanel();
    syncCommandCard();

    let banner = '';
    if (placingKind) {
      const { name } = BUILDING_BLUEPRINTS[placingKind];
      banner = touchMode
        ? `Placerar ${name} — dra den på plats och tryck ✓`
        : `Placerar ${name} — Vänsterklick: Bygg · Högerklick / Esc: Avbryt`;
    } else if (attackMoveMode) {
      banner = touchMode
        ? '⚔️ Anfall — tryck dit armén ska slå sig fram'
        : '⚔️ Attack-Move — Vänsterklick: Marschera & anfall längs vägen · Högerklick / Esc: Avbryt';
    } else if (rallyMode) {
      banner = '🚩 Tryck där nya enheter ska samlas';
    } else if (boxMode) {
      banner = '⬚ Dra en ruta runt dem du vill markera';
    }
    placementBannerEl.textContent = banner;
    placementBannerEl.classList.toggle('hidden', !banner);
    syncTouchButtons();
    attackMoveBtn.classList.toggle('active', attackMoveMode);
    attackMoveBtn.disabled = !activeRuntime || activeRuntime.units.getSelectedCount() === 0;
    renderControlGroupsBar();
  };

  /** Shows the buttons that stand in for Esc, the right mouse button and Ctrl. */
  const syncTouchButtons = () => {
    const placing = activeRuntime?.construction.getPlacingKind() ?? null;
    const hasSelection = selectedBuilding !== null || (activeRuntime?.units.getSelectedCount() ?? 0) > 0;
    touchButtons.confirm.classList.toggle('hidden', !placing);
    touchButtons.confirm.disabled = !activeRuntime?.construction.getGhost()?.valid;
    touchButtons.cancel.classList.toggle('hidden', !placing && !attackMoveMode && !rallyMode && !boxMode && !hasSelection);
    touchButtons.box.classList.toggle('active', boxMode);
    touchButtons.box.classList.toggle('hidden', placing !== null);
    rallyBtn.classList.toggle('active', rallyMode);
  };

  // ---- Attack-Move targeting state & Control Groups (1..5)
  let attackMoveMode = false;
  const setAttackMoveMode = (on: boolean) => {
    if (on && (!activeRuntime || activeRuntime.units.getSelectedCount() === 0)) on = false;
    attackMoveMode = on;
    boxMode = rallyMode = false;
    if (on) activeRuntime?.construction.cancelPlacement();
    canvas.style.cursor = on ? 'crosshair' : '';
    refreshEconomyUI();
  };

  interface ControlGroupEntry {
    units: GameUnit[];
    building: EnemyBuilding | null;
  }
  const controlGroups: (ControlGroupEntry | null)[] = [null, null, null, null, null];
  let activeControlGroupIdx = -1;
  let lastGroupTapIdx = -1;
  let lastGroupTapAt = 0;

  const pruneControlGroup = (idx: number): ControlGroupEntry | null => {
    const g = controlGroups[idx];
    if (!g) return null;
    g.units = g.units.filter((u) => u.alive);
    if (g.building && g.building.destroyed) g.building = null;
    if (g.units.length === 0 && !g.building) {
      controlGroups[idx] = null;
      return null;
    }
    return g;
  };

  const assignControlGroup = (idx: number) => {
    if (!activeRuntime) return;
    const selUnits = activeRuntime.units.getSelectedUnits();
    if (selUnits.length > 0) {
      controlGroups[idx] = { units: [...selUnits], building: null };
      activeControlGroupIdx = idx;
      soundManager.playUI('uiClick');
      renderControlGroupsBar();
      return;
    }
    if (selectedBuilding && !selectedBuilding.destroyed) {
      controlGroups[idx] = { units: [], building: selectedBuilding };
      activeControlGroupIdx = idx;
      soundManager.playUI('uiClick');
      renderControlGroupsBar();
    }
  };

  const recallControlGroup = (idx: number, forceFocus = false): boolean => {
    if (!activeRuntime) return false;
    const g = pruneControlGroup(idx);
    if (!g) return false;
    const now = performance.now();
    const isDoubleTap = forceFocus || (lastGroupTapIdx === idx && now - lastGroupTapAt < 380);
    lastGroupTapIdx = idx;
    lastGroupTapAt = now;
    activeControlGroupIdx = idx;
    setAttackMoveMode(false);

    if (g.units.length > 0) {
      selectBuilding(null);
      activeRuntime.units.selectUnitSet(g.units);
      if (isDoubleTap) {
        const cx = g.units.reduce((s, u) => s + u.pos.x, 0) / g.units.length;
        const cz = g.units.reduce((s, u) => s + u.pos.z, 0) / g.units.length;
        rtsCamera.panToWorld(cx, cz);
      }
      renderControlGroupsBar();
      return true;
    }
    if (g.building) {
      selectBuilding(g.building);
      if (isDoubleTap) rtsCamera.panToWorld(g.building.x, g.building.z);
      renderControlGroupsBar();
      return true;
    }
    return false;
  };

  let shownControlGroups = '';
  const renderControlGroupsBar = () => {
    const selected = activeRuntime?.units.getSelectedUnits() ?? [];
    const groups = controlGroups.map((_, i) => pruneControlGroup(i));
    // With a keyboard groups are saved with Ctrl or Shift and a number
    const isSaved = groups.some((g) => g && g.units.length === selected.length && selected.every((u) => g.units.includes(u)));
    const canSave = touchMode && selected.length > 1 && !isSaved && groups.includes(null);
    // Buttons that are replaced while they are being pressed lose the click
    const state = JSON.stringify([
      activeControlGroupIdx,
      canSave,
      touchMode,
      groups.map((g) => g && [g.building?.name, g.units.map((u) => u.unitType)]),
    ]);
    if (state === shownControlGroups) return;
    shownControlGroups = state;
    controlGroupsBarEl.innerHTML = '';
    let any = canSave;
    for (let i = 0; i < controlGroups.length; i++) {
      const g = groups[i];
      if (!g) continue;
      any = true;
      const btn = document.createElement('button');
      btn.className = `cg-pill${activeControlGroupIdx === i ? ' active' : ''}`;
      let icon = '⚔️';
      let countLabel = `${g.units.length}`;
      if (g.building) {
        icon = g.building.isKeep ? '🏰' : '🏛️';
        countLabel = g.building.name;
      } else if (g.units.every((u) => u.unitType === 'worker')) {
        icon = '🪓';
      } else if (g.units.every((u) => u.unitType === 'archer')) {
        icon = '🏹';
      } else if (g.units.every((u) => u.unitType === 'priest')) {
        icon = '✨';
      } else if (g.units.every((u) => u.unitType === 'catapult')) {
        icon = UNIT_COSTS.catapult.icon;
      }
      btn.innerHTML = `<span class="cg-key">${i + 1}</span><span>${icon} ${countLabel}</span>`;
      if (!touchMode) btn.title = `Grupp ${i + 1} — Klicka: Välj · Dubbelklicka: Zooma · Högerklicka: Rensa`;
      btn.addEventListener('click', () => recallControlGroup(i, false));
      btn.addEventListener('dblclick', () => recallControlGroup(i, true));
      const clear = () => {
        controlGroups[i] = null;
        if (activeControlGroupIdx === i) activeControlGroupIdx = -1;
        renderControlGroupsBar();
      };
      btn.addEventListener('contextmenu', (ev) => {
        ev.preventDefault();
        clear();
      });
      controlGroupsBarEl.appendChild(btn);
      if (touchMode && activeControlGroupIdx === i) {
        const clearBtn = document.createElement('button');
        clearBtn.className = 'cg-pill cg-clear';
        clearBtn.textContent = '🗑';
        clearBtn.setAttribute('aria-label', `Ta bort grupp ${i + 1}`);
        clearBtn.addEventListener('click', clear);
        controlGroupsBarEl.appendChild(clearBtn);
      }
    }
    if (canSave) {
      const btn = document.createElement('button');
      btn.className = 'cg-pill';
      btn.innerHTML = '＋<span class="label"> Spara grupp</span><span class="only-phone">👥</span>';
      btn.title = 'Spara de valda som en grupp';
      btn.ariaLabel = 'Spara grupp';
      btn.addEventListener('click', () => assignControlGroup(controlGroups.findIndex((_, i) => !pruneControlGroup(i))));
      controlGroupsBarEl.appendChild(btn);
    }
    controlGroupsBarEl.classList.toggle('hidden', !any);
  };

  // ---- Training queues & Rally Point 3D flag marker. Units are trained in the selected building.
  let selectedBuilding: EnemyBuilding | null = null;
  const buildingRing = new THREE.Mesh(
    new THREE.RingGeometry(0.94, 1, 48).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ color: '#4ade80', transparent: true, opacity: 0.85, depthWrite: false, toneMapped: false })
  );
  buildingRing.visible = false;

  const rallyVisualGroup = new THREE.Group();
  rallyVisualGroup.visible = false;
  const rallyRing = new THREE.Mesh(
    new THREE.RingGeometry(0.55, 0.82, 24).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({
      color: '#38bdf8',
      transparent: true,
      opacity: 0.88,
      side: THREE.DoubleSide,
      depthWrite: false,
      toneMapped: false,
    })
  );
  rallyRing.renderOrder = 6;
  rallyVisualGroup.add(rallyRing);
  let rallyFlagMesh: THREE.Object3D | null = null;
  const rallyLineGeom = new THREE.BufferGeometry().setFromPoints([
    new THREE.Vector3(),
    new THREE.Vector3(),
  ]);
  const rallyLineMat = new THREE.LineBasicMaterial({
    color: '#38bdf8',
    transparent: true,
    opacity: 0.65,
    depthWrite: false,
  });
  const rallyLine = new THREE.Line(rallyLineGeom, rallyLineMat);
  rallyLine.frustumCulled = false;
  rallyLine.renderOrder = 6;
  rallyVisualGroup.add(rallyLine);

  const MAX_RALLY_DIST = 34;
  const rallyRangeRing = new THREE.Mesh(
    new THREE.RingGeometry(MAX_RALLY_DIST - 0.22, MAX_RALLY_DIST, 64).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({
      color: '#38bdf8',
      transparent: true,
      opacity: 0.18,
      side: THREE.DoubleSide,
      depthWrite: false,
      toneMapped: false,
    })
  );
  rallyRangeRing.visible = false;
  rallyRangeRing.renderOrder = 4;

  const syncRallyVisual = () => {
    // How far troops can be sent, or how far a tower shoots
    const range = !activeRuntime || !selectedBuilding ? 0
      : selectedBuilding.isTower ? TOWER_LEVELS[selectedBuilding.towerLevel - 1].range
      : selectedBuilding.trains.length > 0 ? MAX_RALLY_DIST : 0;
    const showRange = range > 0;
    rallyRangeRing.visible = showRange;
    if (showRange && selectedBuilding) {
      rallyRangeRing.position.set(selectedBuilding.x, selectedBuilding.y + 0.16, selectedBuilding.z);
      rallyRangeRing.scale.setScalar(range / MAX_RALLY_DIST);
    }
    if (!activeRuntime || !selectedBuilding || selectedBuilding.trains.length === 0 || !selectedBuilding.rallyPoint) {
      rallyVisualGroup.visible = false;
      return;
    }
    const rp = selectedBuilding.rallyPoint;
    const ry = Math.max(WATER_Y + 0.1, activeRuntime.map.getTerrainHeight(rp.x, rp.z));
    rallyRing.position.set(rp.x, ry + 0.14, rp.z);
    if (rallyFlagMesh) rallyFlagMesh.position.set(rp.x, ry - 0.05, rp.z);
    const posAttr = rallyLineGeom.attributes.position as THREE.BufferAttribute;
    posAttr.setXYZ(0, selectedBuilding.x, selectedBuilding.y + 1.2, selectedBuilding.z);
    posAttr.setXYZ(1, rp.x, ry + 0.35, rp.z);
    posAttr.needsUpdate = true;
    rallyVisualGroup.visible = true;
  };

  const selectBuilding = (b: EnemyBuilding | null) => {
    if (selectedBuilding === b) {
      syncRallyVisual();
      return;
    }
    selectedBuilding = b;
    boxMode = rallyMode = false;
    buildingRing.visible = b !== null;
    if (b) {
      setAttackMoveMode(false);
      buildingRing.position.set(b.x, b.y + 0.14, b.z);
      buildingRing.scale.setScalar(b.radius + 1.2);
      activeRuntime?.units.selectOnly(null);
      soundManager.playUI('uiClick');
    }
    syncRallyVisual();
    refreshEconomyUI();
  };

  /** The queue of the selected building, if it trains this kind of unit and has room for one more. */
  const pickQueue = (ut: UnitType): TrainingQueue | null =>
    (activeRuntime?.training.getQueues() ?? []).find(
      (q) => q.building === selectedBuilding && q.building.trains.includes(ut) && q.items.length < MAX_TRAINING_QUEUE
    ) ?? null;

  let progressFills: { queue: TrainingQueue; fill: HTMLElement }[] = [];
  let shownQueue: TrainingQueue | undefined;
  let shownQueueState = '';
  const renderTrainingStrip = () => {
    const queue = (activeRuntime?.training.getQueues() ?? []).find((q) => q.building === selectedBuilding);
    // Buttons that are replaced while they are being pressed lose the click
    const state = queue ? `${queue.items.join()} ${queue.started}` : '';
    if (queue === shownQueue && state === shownQueueState) return;
    shownQueue = queue;
    shownQueueState = state;
    trainingStripEl.innerHTML = '';
    progressFills = [];
    if (!queue) return;
    for (let i = 0; i < MAX_TRAINING_QUEUE; i++) {
      const filled = i < queue.items.length;
      const { icon, label } = UNIT_COSTS[queue.items[i] ?? 'worker'];
      const el = document.createElement('button');
      el.className = 'train-slot';
      el.textContent = filled ? icon : '';
      el.title = filled ? `Avbryt ${label} (allt betalas tillbaka)` : '';
      el.disabled = !filled;
      el.addEventListener('click', () => activeRuntime?.training.cancel(queue.building, i));
      if (i === 0 && filled) {
        const fill = document.createElement('span');
        fill.className = 'train-fill';
        el.appendChild(fill);
        progressFills.push({ queue, fill });
      }
      trainingStripEl.appendChild(el);
    }
    if (queue.items.length > 0 && !queue.started) {
      const warn = document.createElement('span');
      warn.className = 'train-warning';
      warn.textContent = 'Behöver mer mat';
      warn.title = 'Bygg en Väderkvarn (+6 Mat)';
      trainingStripEl.appendChild(warn);
    }
    updateTrainingProgress();
  };
  const updateTrainingProgress = () => {
    for (const { queue, fill } of progressFills) fill.style.width = `${queue.progress * 100}%`;
  };

  // ---- Upgrading the selected tower
  const renderTowerPanel = () => {
    const tower = selectedBuilding?.isTower ? selectedBuilding : null;
    cmdPanelTower.classList.toggle('hidden', !tower);
    if (!tower) return;
    const now = TOWER_LEVELS[tower.towerLevel - 1];
    const next = TOWER_LEVELS[tower.towerLevel];
    const cost = activeRuntime?.enemyBuildings.nextTowerUpgrade(tower) ?? null;
    const compare = (label: string, value: (level: typeof now) => number) =>
      next ? `${label} ${value(now)} → ${value(next)}` : `${label} ${value(now)}`;
    towerStatsEl.textContent = [
      `${compare('Skada', (l) => l.damage)}  ·  ${compare('Räckvidd', (l) => Math.round(l.range))} m`,
      compare('Hållbarhet', (l) => l.maxHp),
    ].join('\n');
    upgradeTowerBtn.classList.toggle('hidden', !next);
    if (!next) return;
    const { wood, stone, gold, seconds } = next.upgrade;
    const [title, price] = upgradeTowerBtn.querySelectorAll('span');
    title.textContent = cost ? `⬆️ Uppgradera till nivå ${tower.towerLevel + 1}` : `Bygger nivå ${tower.towerLevel + 1}…`;
    price.textContent = [wood && `${wood}🪵`, stone && `${stone}🪨`, gold && `${gold}🪙`].filter(Boolean).join(' ') + ` · ${seconds} s`;
    upgradeTowerBtn.classList.toggle('working', !cost);
    upgradeTowerBtn.disabled = !cost || resources.wood < wood || resources.stone < stone || resources.gold < gold;
    updateTowerProgress();
  };
  const updateTowerProgress = () => {
    const progress = selectedBuilding?.upgradeProgress ?? 0;
    upgradeTowerBtn.querySelector<HTMLElement>('.train-fill')!.style.width = `${progress * 100}%`;
  };
  upgradeTowerBtn.addEventListener('click', () => {
    const cost = selectedBuilding && activeRuntime?.enemyBuildings.nextTowerUpgrade(selectedBuilding);
    if (!cost || resources.wood < cost.wood || resources.stone < cost.stone || resources.gold < cost.gold) return;
    resources.wood -= cost.wood;
    resources.stone -= cost.stone;
    resources.gold -= cost.gold;
    activeRuntime!.enemyBuildings.startTowerUpgrade(selectedBuilding!);
    soundManager.playUI('uiClick');
    refreshEconomyUI();
  });

  // ---- Workers without a job
  const idleWorkers = () =>
    (activeRuntime?.units.getTeamUnits(PLAYER_TEAM) ?? []).filter(
      (u) => u.unitType === 'worker' && activeRuntime!.units.isStandingIdle(u)
    );
  let lastIdleWorkerId = -1;
  const refreshIdleWorkers = () => {
    const count = idleWorkers().length;
    const wasHidden = idleWorkersBtn.classList.contains('hidden');
    setTabLabel(idleWorkersBtn, '💤', 'Lediga', count);
    if (idleWorkersBtn.classList.toggle('hidden', count === 0) !== wasHidden) syncCommandCard();
  };
  idleWorkersBtn.addEventListener('click', () => {
    const idle = idleWorkers();
    const next = idle.find((u) => u.id > lastIdleWorkerId) ?? idle[0];
    if (!next || !activeRuntime) return;
    lastIdleWorkerId = next.id;
    selectBuilding(null);
    activeRuntime.units.selectOnly(next);
    rtsCamera.panToWorld(next.pos.x, next.pos.z);
    soundManager.playUI('selectUnit');
  });

  /** The card offers what the selection can do: workers build, and buildings train their own kind of unit. */
  const syncCommandCard = () => {
    const selected = activeRuntime?.units.getSelectedUnits() ?? [];
    const workers = selected.filter((u) => u.unitType === 'worker').length;
    const canBuild = !selectedBuilding && workers > 0;
    if (!canBuild && activeRuntime?.construction.isPlacing()) {
      activeRuntime.construction.cancelPlacement();
      placementBannerEl.classList.add('hidden');
    }
    syncTouchButtons();
    renderControlGroupsBar();
    if (selectedBuilding) {
      cmdTitleEl.textContent = selectedBuilding.isTower
        ? `${selectedBuilding.name} · nivå ${selectedBuilding.towerLevel}`
        : selectedBuilding.name;
    } else if (canBuild) {
      cmdTitleEl.textContent = workers === 1 ? 'Arbetare' : `${workers} arbetare`;
    } else {
      const [one, many] = selected.every((u) => u.unitType === 'catapult') ? ['katapult', 'katapulter'] : ['soldat', 'soldater'];
      cmdTitleEl.textContent = selected.length > 0 ? `${selected.length} ${selected.length === 1 ? one : many}` : '';
    }
    cmdPanelBuild.classList.toggle('hidden', !canBuild);
    cmdPanelTrain.classList.toggle('hidden', !selectedBuilding?.trains.length);
    attackMoveBtn.classList.toggle('hidden', selected.length === workers);
    armyCountBtn.classList.toggle('hidden', armyCount === 0);
    commandCardEl.classList.toggle(
      'empty',
      !cmdTitleEl.textContent && armyCount === 0 && idleWorkersBtn.classList.contains('hidden')
    );
  };

  const addResource = (kind: ResourceKind, amount: number, worldPos: THREE.Vector3) => {
    resources[kind] += amount;
    if (kind === 'wood') {
      bumpEl(resWoodEl);
      spawnFloatingPopup(`+${amount} 🪵`, '#bbf7d0', worldPos);
      soundManager.playAt('dropoffWood', worldPos.x, worldPos.z);
    } else if (kind === 'stone') {
      bumpEl(resStoneEl);
      spawnFloatingPopup(`+${amount} 🪨`, '#e2e8f0', worldPos);
      soundManager.playAt('dropoffStone', worldPos.x, worldPos.z);
    } else {
      bumpEl(resGoldEl);
      spawnFloatingPopup(`+${amount} 🪙`, '#fde047', worldPos);
      soundManager.playAt('dropoffGold', worldPos.x, worldPos.z);
    }
    refreshEconomyUI();
  };

  // 1. WebGPU Renderer setup (automatic WebGL2 fallback if browser lacks WebGPU)
  const renderer = new THREE.WebGPURenderer({
    canvas,
    antialias: true,
    powerPreference: 'high-performance',
    trackTimestamp: !isTouchDevice(), // GPU time in the performance bar
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.NeutralToneMapping;
  renderer.toneMappingExposure = 0.94;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  await renderer.init();

  const isWebGPU = Boolean((renderer.backend as { isWebGPUBackend?: boolean })?.isWebGPUBackend);
  const backendLabel = isWebGPU ? 'WebGPU' : 'WebGL2';

  const scene = new THREE.Scene();
  scene.add(buildingRing);
  scene.add(rallyRangeRing);
  scene.add(rallyVisualGroup);

  const pmrem = new THREE.PMREMGenerator(renderer);
  const envTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environment = envTex;
  scene.environmentIntensity = 0.10;
  pmrem.dispose();

  const camera = new THREE.PerspectiveCamera(44, window.innerWidth / window.innerHeight, 0.5, 1250);
  let activeRuntime: ActiveMapRuntime | null = null;
  const rtsCamera = createRTSCamera(
    camera,
    canvas,
    () => !activeRuntime?.construction.isPlacing() && !attackMoveMode,
    () => (activeRuntime?.units.getSelectedCount() ?? 0) > 0 || attackMoveMode
  );

  // Shared live TSL shader uniforms & persistent FoW texture synchronized across terrain, buildings, foliage, water & units
  const sharedUniforms: SharedWorldUniforms = createSharedWorldUniforms();

  // Preload curated medieval RTS sound effects asynchronously in background
  soundManager.preload();

  // 2. Build Atmosphere (KayKit Skyboxes + IBL + Animated TSL Island Ocean) & Clickable RTS Minimap
  const atmosphere = buildAtmosphere(scene, sharedUniforms, renderer);
  const minimap = createMinimap(minimapCanvas, (wx, wz) => {
    rtsCamera.panToWorld(wx, wz);
  });

  // 3. Load all KayKit Assets once (Demo + Twisted Meadows buildings, tiles, water, roads, nature)
  const assetBank = createAssetBank(sharedUniforms);
  const allAssets = [
    ...REQUIRED_ASSETS,
    ...teamModels(PLAYER_TEAM),
    ...MAPS.flatMap((m) => m.models),
    ...KAYKIT_TERRAIN_ASSETS,
    ...KAYKIT_WATER_ASSETS,
  ];
  await assetBank.loadAll([...new Set(allAssets)], (loaded, total) => {
    const pct = Math.round((loaded / total) * 100);
    loadingFill.style.width = `${pct}%`;
    loadingStatus.textContent = `Laddar (${loaded}/${total})…`;
  });

  // Mount crisp KayKit blue banner flag for per-building Rally Points
  try {
    rallyFlagMesh = assetBank.clone('decoration/props/flag_blue.gltf');
    rallyFlagMesh.scale.setScalar(3.6);
    rallyVisualGroup.add(rallyFlagMesh);
  } catch {
    // Fallback: glowing cyan ground ring + line still renders cleanly
  }

  // 4. Shared UI State
  let activeTerrainStyle: 'custom' | 'kaykit' = 'custom';
  let fowEnabled = true;
  let aiEnabled = true;
  let difficulty: Difficulty = 'normal';
  let activeUnitScale = 1.5;

  const unitButtons = document.querySelectorAll<HTMLButtonElement>('#unit-buttons .cam-btn');
  const syncSelectionUI = (selCount: number, totalCount: number) => {
    workerLabelEl.textContent = `Enheter (${selCount}/${totalCount} valda)`;
    if (selCount === 0 && attackMoveMode) setAttackMoveMode(false);
    attackMoveBtn.disabled = selCount === 0;
    syncCommandCard();
  };

  const applyTerrainStyle = (style: 'custom' | 'kaykit') => {
    activeTerrainStyle = style;
    if (!activeRuntime) return;
    const useKayKit = style === 'kaykit';
    activeRuntime.terrain.group.visible = !useKayKit;
    activeRuntime.kaykitTerrain.visible = useKayKit;
    activeRuntime.mountainPinesGroup.visible = !useKayKit;
    activeRuntime.water.setPaletteMode(style);
  };

  const rebuildCameraButtons = (map: WorldMapData) => {
    camButtonsWrap.innerHTML = '';
    for (const preset of map.cameraPresets) {
      const btn = document.createElement('button');
      btn.className = `cam-btn${preset.id === map.defaultCameraId ? ' active' : ''}`;
      btn.dataset.cam = preset.id;
      btn.textContent = preset.label;
      btn.addEventListener('click', () => {
        rtsCamera.focusPreset(preset.id);
        camButtonsWrap.querySelectorAll('.cam-btn').forEach((b) => b.classList.toggle('active', b === btn));
      });
      camButtonsWrap.appendChild(btn);
    }
  };

  const loadMap = async (entry: MapEntry) => {
    const map = entry.load();

    // Dispose previous map cleanly
    setAttackMoveMode(false);
    controlGroups.fill(null);
    activeControlGroupIdx = -1;
    renderControlGroupsBar();
    selectBuilding(null);
    if (activeRuntime) {
      scene.remove(activeRuntime.root);
      activeRuntime.fogOfWar.dispose();
      activeRuntime = null;
    }
    selectBuilding(null);

    sharedUniforms.uMapSize.value = map.mapSize;
    atmosphere.setMapScale(map.shadowExtent);
    atmosphere.setMapIsland(map);
    atmosphere.configureDayCycle(map.dayCycle);
    const clk = atmosphere.getClockState();
    dayCycleToggle.checked = clk.enabled;
    dayCycleLabelEl.textContent =
      clk.durationSeconds > 0
        ? `Dynamisk cykel (${Math.round(clk.durationSeconds / 60)} min)`
        : 'Dynamisk cykel (låst bana)';
    rtsCamera.configureForMap(map);

    const root = new THREE.Group();
    root.name = `WorldRoot_${map.id}`;

    const terrain = buildTerrain(sharedUniforms, map);
    root.add(terrain.group);

    const water = buildWaterSystem(assetBank, sharedUniforms, map);
    root.add(water.group);

    const kaykitTerrain = buildKayKitHexTerrain(assetBank, sharedUniforms, map);
    root.add(kaykitTerrain);

    const worldProps = entry.buildProps(assetBank, map, sharedUniforms);
    root.add(worldProps.group);

    const fogOfWar = buildFogOfWarSystem(map, sharedUniforms.fowTexture);
    fogOfWar.setEnabled(fowEnabled);
    sharedUniforms.uFogOfWarEnabled.value = fowEnabled ? 1.0 : 0.0;

    Object.assign(resources, STARTING_RESOURCES);
    armyCount = 0;
    victoryOverlayEl.classList.add('hidden');
    alertBannerEl.classList.add('hidden');
    hpBarsLayerEl.innerHTML = '';
    hpBarDom.clear();

    const nav = createHexNavigation(map, worldProps.colliders);
    const { bases, treeManager, economyNodes, enemyBuildings, buildBlockers } = worldProps;
    const { keepDropoffPos } = bases[PLAYER_TEAM]!;
    nav.syncTrees(treeManager.trees);
    treeManager.setOnTreeFelled((felledTree) => {
      if (nav.onTreeFelled(felledTree.x, felledTree.z)) {
        minimap.refreshTerrain();
      }
      const rt = activeRuntime;
      window.setTimeout(() => {
        if (!rt || activeRuntime !== rt) return;
        const vis = rt.fogOfWar.isEnabled() ? rt.fogOfWar.getVisibilityAt(felledTree.x, felledTree.z).visible : 1;
        if (vis > 0.35) {
          rt.effects.spawnTreeFallBurst(
            felledTree.x,
            felledTree.y,
            felledTree.z,
            felledTree.fallDirX,
            felledTree.fallDirZ,
            felledTree.kind
          );
        }
      }, 420);
    });
    const isWithin = (o: { x: number; z: number }, x: number, z: number, dist: number) =>
      Math.hypot(o.x - x, o.z - z) < dist;
    const constructions: ConstructionSystem[] = [];
    enemyBuildings.onTowerUpgraded = (b) => {
      if (isSeen(b.x, b.z)) activeRuntime?.effects.spawnBuildCompleteBurst(b.x, b.y, b.z, 2.7);
      if (b.team !== PLAYER_TEAM) return;
      fogOfWar.removeStaticVisionAt(b.x, b.z);
      fogOfWar.addStaticVisionSource({ x: b.x, z: b.z, y: b.y + 3.5, radius: TOWER_LEVELS[b.towerLevel - 1].vision });
      spawnFloatingPopup(`${b.name} nivå ${b.towerLevel}!`, '#86efac', new THREE.Vector3(b.x, b.y + 8, b.z));
      soundManager.playAt('buildDone', b.x, b.z);
      if (b === selectedBuilding) syncRallyVisual();
      refreshEconomyUI();
    };
    enemyBuildings.onRuinCleared = (b, by) => {
      const isElsewhere = (o: { x: number; z: number }) => !isWithin(o, b.x, b.z, 0.1);
      // Others hold on to these lists
      for (const list of [worldProps.colliders, buildBlockers]) list.splice(0, list.length, ...(list.filter(isElsewhere) as never[]));
      for (const c of constructions) c.handleCleared(b);
      nav.removeObstacleAt(b.x, b.z);
      if (by !== PLAYER_TEAM) return;
      spawnFloatingPopup('Ruinen är bortröjd', '#86efac', new THREE.Vector3(b.x, b.y + 3, b.z));
      soundManager.playAt('buildDone', b.x, b.z);
    };
    const isObstructed = (x: number, z: number) =>
      buildBlockers.some((b) => isWithin(b, x, z, b.r + 1.4)) ||
      treeManager.trees.some((t) => t.state !== 'felled' && isWithin(t, x, z, 2.6)) ||
      economyNodes.stoneNodes.some((s) => s.remaining > 0 && isWithin(s, x, z, 4.0)) ||
      constructions.some((c) => c.getSites().some((s) => isWithin(s, x, z, 5.5)));

    const teamBases = new Map<UnitTeam, TeamBase>();
    const ais = new Map<UnitTeam, AiPlayer>();
    const attackPlans: AttackPlans = new Map();
    const isSeen = (x: number, z: number) => !fogOfWar.isEnabled() || fogOfWar.getVisibilityAt(x, z).visible > 0.35;

    const construction = createConstructionSystem(
      PLAYER_TEAM,
      assetBank,
      map,
      enemyBuildings,
      worldProps.animatedParts,
      isObstructed,
      (x, z) => nav.isReachable(keepDropoffPos.x, keepDropoffPos.z, x, z),
      (site, bp) => {
        fogOfWar.addStaticVisionSource({
          x: site.x,
          z: site.z,
          y: site.y + 3.5,
          radius: bp.visionRadius,
        });
        if (activeRuntime && bp.foodBonus > 0) {
          activeRuntime.foodCapacity += bp.foodBonus;
          bumpEl(resFoodEl);
        }
        const msg = bp.foodBonus > 0 ? `${bp.name} klar! +${bp.foodBonus} 🌾` : `${bp.name} klar!`;
        spawnFloatingPopup(msg, '#86efac', new THREE.Vector3(site.x, site.y + 4.0, site.z));
        activeRuntime?.effects.spawnBuildCompleteBurst(site.x, site.y, site.z, 2.7);
        soundManager.playAt('buildDone', site.x, site.z);
        refreshEconomyUI();
      }
    );
    root.add(construction.group);
    constructions.push(construction);
    teamBases.set(PLAYER_TEAM, { ...bases[PLAYER_TEAM]!, construction });

    for (const team of TEAMS) {
      const base = bases[team];
      if (!base || team === PLAYER_TEAM) continue;
      const home = base.keepDropoffPos;
      const aiConstruction = createConstructionSystem(
        team,
        assetBank,
        map,
        enemyBuildings,
        worldProps.animatedParts,
        isObstructed,
        (x, z) => nav.isReachable(home.x, home.z, x, z),
        (site, bp) => {
          ais.get(team)?.addFoodCapacity(bp.foodBonus);
          if (isSeen(site.x, site.z)) activeRuntime?.effects.spawnBuildCompleteBurst(site.x, site.y, site.z, 2.7);
        }
      );
      root.add(aiConstruction.group);
      constructions.push(aiConstruction);
      teamBases.set(team, { ...base, construction: aiConstruction });
    }

    let lastAttackAlert = -Infinity;
    const onAttacked = (team: UnitTeam, x: number, z: number) => {
      if (team === PLAYER_TEAM || isSeen(x, z)) musicPlayer.reportHit();
      // Only fights at home are worth a warning, not the ones the player went looking for
      if (team !== PLAYER_TEAM || ais.size === 0 || !isWithin(keepDropoffPos, x, z, 50)) return;
      const now = performance.now();
      if (now - lastAttackAlert > 15000) showAlert('⚠️ Din bas är under attack!');
      lastAttackAlert = now;
    };

    const units = await buildUnitSystem({
      bank: assetBank,
      sharedUniforms,
      map,
      nav,
      staticColliders: worldProps.colliders,
      treeManager,
      economyNodes,
      enemyBuildings,
      bases: teamBases,
      onSelectionChange: syncSelectionUI,
      onDeliverResource: (kind, amount, worldPos, team) => {
        if (team === PLAYER_TEAM) addResource(kind, amount, worldPos);
        else ais.get(team)?.addResource(kind, amount);
      },
      onBuildingDestroyed: (destroyedBldg, by) => {
        for (const c of constructions) c.handleDestroyed(destroyedBldg);
        const { x, y, z, team, name, bountyGold } = destroyedBldg;
        if (isSeen(x, z)) activeRuntime?.effects.spawnBuildingCollapseBurst(x, y, z, destroyedBldg.radius);
        if (by !== PLAYER_TEAM) ais.get(by)?.addResource('gold', bountyGold);
        if (team === PLAYER_TEAM) {
          fogOfWar.removeStaticVisionAt(x, z);
          if (activeRuntime) activeRuntime.foodCapacity -= destroyedBldg.foodBonus;
          showAlert(`🔥 ${name} har förstörts!`);
          refreshEconomyUI();
          if (destroyedBldg.isKeep && activeRuntime && !activeRuntime.gameOver) {
            activeRuntime.gameOver = true;
            showGameResult(false, `Ditt slott har fallit – ${TEAM_INFO[by].realm} tog hem slaget om ${map.name}.`);
          }
          return;
        }
        ais.get(team)?.addFoodCapacity(-destroyedBldg.foodBonus);
        if (by === PLAYER_TEAM) {
          resources.gold += bountyGold;
          bumpEl(resGoldEl);
          spawnFloatingPopup(`${name} förstörd! +${bountyGold} 🪙`, '#fde047', new THREE.Vector3(x, y + 5.0, z));
          refreshEconomyUI();
        }
        if (!destroyedBldg.isKeep || !activeRuntime || activeRuntime.gameOver) return;
        // The last one standing wins
        const rivalsLeft = enemyBuildings.buildings.some((b) => b.isKeep && !b.destroyed && b.team !== PLAYER_TEAM);
        if (rivalsLeft) {
          showAlert(`🏳️ ${TEAM_INFO[team].realm} är besegrat!`);
        } else {
          activeRuntime.gameOver = true;
          showGameResult(true, `${name} har fallit i ruiner – du vann slaget om ${map.name}!`);
        }
      },
      onUnitKilled: (team, bountyGold, worldPos, by) => {
        if (by === PLAYER_TEAM) {
          resources.gold += bountyGold;
          bumpEl(resGoldEl);
          spawnFloatingPopup(`+${bountyGold} 🪙`, '#fde047', worldPos);
        } else {
          ais.get(by)?.addResource('gold', bountyGold);
        }
        if (by === PLAYER_TEAM || team === PLAYER_TEAM) refreshEconomyUI(); // Losing a unit frees its food
      },
      onAttacked,
    });
    const training = createTrainingSystem({
      team: PLAYER_TEAM,
      buildings: enemyBuildings,
      units,
      resources,
      getFoodCapacity: () => activeRuntime?.foodCapacity ?? 0,
      onChanged: refreshEconomyUI,
      onTrained: (unitType, b) => {
        soundManager.playAt('trainUnit', b.x, b.z);
        spawnFloatingPopup(`${UNIT_COSTS[unitType].label} klar!`, '#93c5fd', new THREE.Vector3(b.x, b.y + 5.0, b.z));
      },
    });
    for (const [team, base] of teamBases) {
      if (team !== PLAYER_TEAM) ais.set(team, createAiPlayer(team, map, nav, units, enemyBuildings, base, worldProps.foodCapacity, difficulty, attackPlans));
    }
    root.add(units.group);
    units.setUnitScaleMultiplier(activeUnitScale);
    fogOfWar.setDynamicVisionPositions(units.getPositions());

    const effects = buildEffectsSystem(
      worldProps.chimneyPositions,
      worldProps.torchAnchors,
      worldProps.windowGlowMeshes,
      sharedUniforms,
      map
    );
    root.add(effects.group);

    scene.add(root);

    activeRuntime = {
      entry,
      map,
      nav,
      root,
      terrain,
      kaykitTerrain,
      water,
      mountainPinesGroup: worldProps.mountainPinesGroup,
      animatedParts: worldProps.animatedParts,
      treeManager: worldProps.treeManager,
      economyNodes: worldProps.economyNodes,
      enemyBuildings: worldProps.enemyBuildings,
      sides: [...teamBases].map(([team, base]) => ({ team, construction: base.construction, ai: ais.get(team) ?? null })),
      construction,
      training,
      gameOver: false,
      keepDropoffPos,
      foodCapacity: worldProps.foodCapacity,
      fogOfWar,
      units,
      effects,
    };

    musicPlayer.reset();
    refreshEconomyUI();

    applyTerrainStyle(activeTerrainStyle);
    minimap.setMap(map, nav.getTreeCountForCell);
    rebuildCameraButtons(map);
    minimapLabelEl.textContent = `${map.name} · ${map.sizeLabel}`;
  };

  const startMap = MAPS.find((m) => m.id === START_MAP_ID) ?? MAPS.find((m) => m.id === DEFAULT_MAP_ID) ?? MAPS[0];
  loadingStatus.textContent = `Bygger ${startMap.label}…`;
  await loadMap(startMap);

  // 5. Node-Based WebGPU Post-Processing Pipeline: Scene Pass -> Half-Res GTAO -> Subtle Bloom
  const postProcessing = new THREE.PostProcessing(renderer);
  const scenePass = pass(scene, camera);
  scenePass.setMRT(
    mrt({
      output,
      normal: normalView,
    })
  );
  const scenePassColor = scenePass.getTextureNode('output');
  const scenePassNormal = scenePass.getTextureNode('normal');
  const scenePassDepth = scenePass.getTextureNode('depth');

  const aoPass = ao(scenePassDepth, scenePassNormal, camera);
  aoPass.resolutionScale = 0.5;
  aoPass.radius.value = 0.82;
  aoPass.distanceExponent.value = 1.7;
  aoPass.thickness.value = 1.4;
  aoPass.scale.value = 1.2;
  aoPass.samples.value = 6;

  const uAoBlend = uniform(0.76);
  // Fade GTAO smoothly to 0 on the distant ocean & skybox horizon so no half-res depth crease appears on the horizon
  const aoDepthFade = float(1.0).sub(smoothstep(0.9972, 0.9990, scenePassDepth));
  const aoFactor = mix(1.0, aoPass.getTextureNode().r, uAoBlend.mul(aoDepthFade));
  const colorWithAo = vec4(scenePassColor.rgb.mul(aoFactor), scenePassColor.a);

  const bloomPassWithAo = bloom(colorWithAo, 0.08, 0.50, 0.92);
  const bloomPassNoAo = bloom(scenePassColor, 0.08, 0.50, 0.92);
  let activeBloomPass = bloomPassWithAo;
  postProcessing.outputNode = colorWithAo.add(activeBloomPass);

  // 6. Wire Interactive HUD Controls
  let ssaoWanted = true;
  let ssaoEnabled = true; // Wanted, and not turned off by the graphics quality
  let bloomEnabled = true;
  let bloomPassActive = false;
  let cloudsEnabled = true;

  const rebuildPostOutput = () => {
    const baseNode = ssaoEnabled ? colorWithAo : scenePassColor;
    activeBloomPass = ssaoEnabled ? bloomPassWithAo : bloomPassNoAo;
    const wantBloom = bloomEnabled && atmosphere.current.bloomStrength > 0.005;
    bloomPassActive = wantBloom;
    activeBloomPass.strength.value = wantBloom ? atmosphere.current.bloomStrength : 0;
    postProcessing.outputNode = wantBloom ? baseNode.add(activeBloomPass) : baseNode;
    postProcessing.needsUpdate = true;
  };
  rebuildPostOutput();

  const mapButtonsWrap = document.getElementById('map-buttons')!;
  for (const entry of MAPS) {
    const btn = document.createElement('button');
    btn.className = `cam-btn${entry === startMap ? ' active' : ''}`;
    btn.dataset.map = entry.id;
    btn.textContent = entry.label;
    btn.addEventListener('click', () => {
      if (activeRuntime?.entry.id === entry.id) return;
      matchEntry = entry;
      matchOpponents = Infinity;
      void enterMatch();
    });
    mapButtonsWrap.appendChild(btn);
  }
  const todButtons = document.querySelectorAll<HTMLButtonElement>('#tod-buttons .tod-btn');
  dayCycleToggle.addEventListener('change', () => {
    atmosphere.setCycleEnabled(dayCycleToggle.checked);
    const clk = atmosphere.getClockState();
    dayCycleLabelEl.textContent = `Dynamisk cykel (${Math.round(clk.durationSeconds / 60)} min)`;
  });

  todButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      const preset = btn.dataset.tod as TimeOfDayPreset;
      atmosphere.setPreset(preset);
      todButtons.forEach((b) => b.classList.toggle('active', b === btn));
    });
  });

  const terrainButtons = document.querySelectorAll<HTMLButtonElement>('#terrain-buttons .cam-btn');
  terrainButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      const style = btn.dataset.terrain as 'custom' | 'kaykit';
      applyTerrainStyle(style);
      terrainButtons.forEach((b) => b.classList.toggle('active', b === btn));
    });
  });

  const skyboxToggle = document.getElementById('toggle-skybox') as HTMLInputElement;
  skyboxToggle.addEventListener('change', () => {
    atmosphere.setSkyboxVisible(skyboxToggle.checked);
  });

  const oceanToggle = document.getElementById('toggle-ocean') as HTMLInputElement;
  oceanToggle.addEventListener('change', () => {
    atmosphere.setOceanVisible(oceanToggle.checked);
  });

  const ssaoToggle = document.getElementById('toggle-ssao') as HTMLInputElement;
  ssaoToggle.addEventListener('change', () => {
    ssaoWanted = ssaoToggle.checked;
    updateSsao();
  });

  let graphics: GraphicsSettings;
  const updateSsao = () => {
    const enabled = ssaoWanted && graphics.ambientOcclusion;
    if (enabled === ssaoEnabled) return;
    ssaoEnabled = enabled;
    uAoBlend.value = ssaoEnabled ? 0.76 : 0.0;
    rebuildPostOutput();
  };
  const graphicsQuality = createGraphicsQuality(
    document.getElementById('graphics-quality') as HTMLSelectElement,
    (settings) => {
      graphics = settings;
      renderer.setPixelRatio(pixelRatioFor(settings, window.innerWidth, window.innerHeight));
      atmosphere.setShadowInterval(settings.shadowInterval);
      updateSsao();
    }
  );

  const bloomToggle = document.getElementById('toggle-bloom') as HTMLInputElement;
  bloomToggle.addEventListener('change', () => {
    bloomEnabled = bloomToggle.checked;
    rebuildPostOutput();
  });

  const cloudsToggle = document.getElementById('toggle-clouds') as HTMLInputElement;
  cloudsToggle.addEventListener('change', () => {
    cloudsEnabled = cloudsToggle.checked;
    atmosphere.setCloudsVisible(cloudsEnabled);
  });

  const audioToggle = document.getElementById('toggle-audio') as HTMLInputElement;
  audioToggle.addEventListener('change', () => {
    soundManager.setEnabled(audioToggle.checked);
    if (audioToggle.checked) soundManager.playUI('uiClick');
  });

  const musicToggle = document.getElementById('toggle-music') as HTMLInputElement;
  musicToggle.checked = musicPlayer.isEnabled();
  musicToggle.addEventListener('change', () => musicPlayer.setEnabled(musicToggle.checked));

  const musicVolume = document.getElementById('music-volume') as HTMLInputElement;
  musicVolume.value = String(Math.round(musicPlayer.getVolume() * 100));
  musicVolume.addEventListener('input', () => musicPlayer.setVolume(Number(musicVolume.value) / 100));

  const soundVolume = document.getElementById('sound-volume') as HTMLInputElement;
  soundVolume.addEventListener('input', () => soundManager.setMasterVolume(Number(soundVolume.value) / 100));

  const devToggle = document.getElementById('toggle-dev') as HTMLInputElement;
  devToggle.addEventListener('change', () => document.body.classList.toggle('dev', devToggle.checked));

  // The music player keeps its own settings
  rememberInputs(['toggle-audio', 'sound-volume', 'graphics-quality', 'toggle-ssao', 'toggle-bloom', 'toggle-clouds', 'toggle-dev']);

  const aiToggle = document.getElementById('toggle-ai') as HTMLInputElement;
  aiToggle.addEventListener('change', () => {
    aiEnabled = aiToggle.checked;
  });

  // Worker resource assignment, select-all & camera focus controls
  unitButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      if (!activeRuntime) return;
      const mode = btn.dataset.unitMode as WorkerCommandMode;
      activeRuntime.units.setMode(mode);
    });
  });

  document.getElementById('btn-select-all')?.addEventListener('click', () => {
    selectBuilding(null);
    activeRuntime?.units.selectAll();
  });

  document.getElementById('btn-focus-unit')?.addEventListener('click', () => {
    if (!activeRuntime) return;
    const p = activeRuntime.units.getPrimaryPosition();
    rtsCamera.focusPoint(p.x, p.y + 1.0, p.z, 15.0, activeRuntime.units.getPrimaryYaw() - 1.15, 0.46);
    camButtonsWrap.querySelectorAll('.cam-btn').forEach((b) => b.classList.remove('active'));
  });

  const unitScaleButtons = document.querySelectorAll<HTMLButtonElement>('#unit-scale-buttons .cam-btn');
  unitScaleButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      const mult = Number(btn.dataset.unitScale || '1.5');
      activeUnitScale = mult;
      activeRuntime?.units.setUnitScaleMultiplier(mult);
      unitScaleButtons.forEach((b) => b.classList.toggle('active', b === btn));
    });
  });

  // Fog of War HUD controls
  const fowToggle = document.getElementById('toggle-fow') as HTMLInputElement;
  fowToggle.addEventListener('change', () => {
    fowEnabled = fowToggle.checked;
    sharedUniforms.uFogOfWarEnabled.value = fowEnabled ? 1.0 : 0.0;
    activeRuntime?.fogOfWar.setEnabled(fowEnabled);
  });

  const fowShapeButtons = document.querySelectorAll<HTMLButtonElement>('#fow-shape-buttons .cam-btn');
  fowShapeButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      const shape = btn.dataset.fowShape;
      sharedUniforms.uFogOfWarHexMode.value = shape === 'hex' ? 2.0 : shape === 'soft-hex' ? 1.0 : 0.0;
      fowShapeButtons.forEach((b) => b.classList.toggle('active', b === btn));
    });
  });

  document.getElementById('btn-fow-reset')?.addEventListener('click', () => {
    if (!activeRuntime) return;
    activeRuntime.units.resetStart();
    activeRuntime.fogOfWar.resetStartVision();
    activeRuntime.fogOfWar.setDynamicVisionPositions(activeRuntime.units.getPositions());
  });
  document.getElementById('btn-fow-reveal')?.addEventListener('click', () => {
    activeRuntime?.fogOfWar.revealAllExplored();
  });

  // Command Card (Build & Train) controls
  attackMoveBtn.addEventListener('click', () => {
    setAttackMoveMode(!attackMoveMode);
    soundManager.playUI('uiClick');
  });

  armyCountBtn.addEventListener('click', () => {
    selectBuilding(null);
    activeRuntime?.units.selectArmy();
  });

  buildBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      if (!activeRuntime) return;
      const kind = btn.dataset.build as BuildingKind;
      const bp = BUILDING_BLUEPRINTS[kind];
      if (resources.wood < bp.woodCost || resources.stone < bp.stoneCost) return;
      soundManager.playUI('uiClick');
      if (activeRuntime.construction.getPlacingKind() === kind) {
        activeRuntime.construction.cancelPlacement();
      } else {
        setAttackMoveMode(false);
        activeRuntime.construction.startPlacement(kind);
        // There is no pointer to follow, so it starts in the middle of the screen
        if (touchMode) moveGhostTo(window.innerWidth / 2, window.innerHeight * 0.45);
      }
      refreshEconomyUI();
    });
  });

  trainBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      const unitType = btn.dataset.train as UnitType;
      const queue = pickQueue(unitType);
      if (queue && activeRuntime?.training.enqueue(queue.building, unitType)) soundManager.playUI('uiClick');
    });
  });

  // Victory overlay actions
  document.getElementById('btn-victory-continue')?.addEventListener('click', () => {
    victoryOverlayEl.classList.add('hidden');
  });
  document.getElementById('btn-victory-restart')?.addEventListener('click', () => {
    void restartMatch();
  });
  document.getElementById('btn-victory-quit')?.addEventListener('click', () => quitToMenu());

  // ---- Start menu, pause and going between them
  let inMatch = false;
  let isLoadingMatch = false;
  let matchEntry = startMap; // With the opponents still to be picked, so that a restart can pick others
  let matchOpponents = Infinity;

  /** Behind the start menu the whole map is seen from afar, without fog. */
  const showBackdrop = () => {
    inMatch = false;
    document.body.classList.add('in-start-menu');
    sharedUniforms.uFogOfWarEnabled.value = 0;
    activeRuntime?.fogOfWar.setEnabled(false);
    rtsCamera.setKeysEnabled(false);
    rtsCamera.focusPoint(0, 3, 0, (activeRuntime?.map.mapSize ?? 200) * 0.42, 0.5, 0.62);
  };

  const enterMatch = async () => {
    if (isLoadingMatch) return;
    isLoadingMatch = true;
    loadingStatus.textContent = `Bygger ${matchEntry.label}…`;
    loadingOverlay.classList.remove('hidden');
    // Building the world blocks the page, so let it draw the loading screen first
    await new Promise((resolve) => requestAnimationFrame(() => window.setTimeout(resolve, 30)));
    try {
      await loadMap(withOpponents(matchEntry, matchOpponents));
      inMatch = true;
      mapButtonsWrap.querySelectorAll<HTMLElement>('.cam-btn').forEach((b) => b.classList.toggle('active', b.dataset.map === matchEntry.id));
      document.body.classList.remove('in-start-menu');
      rtsCamera.setKeysEnabled(true);
      menu.close();
    } finally {
      isLoadingMatch = false;
      loadingOverlay.classList.add('hidden');
    }
  };
  const restartMatch = () => enterMatch();

  const quitToMenu = () => {
    activeRuntime?.construction.cancelPlacement();
    setAttackMoveMode(false);
    selectBuilding(null);
    activeRuntime?.units.clearSelection();
    victoryOverlayEl.classList.add('hidden');
    showBackdrop();
    menu.openStart();
  };

  const pauseMatch = () => {
    if (!inMatch || isLoadingMatch || menu.isOpen()) return;
    rtsCamera.setKeysEnabled(false);
    menu.openPause();
  };

  const menu = createGameMenu({
    maps: MAPS,
    selectedMapId: REQUESTED_MAP_ID,
    onStart: (setup) => {
      ({ entry: matchEntry, opponents: matchOpponents, difficulty } = setup);
      void enterMatch();
    },
    onResume: () => rtsCamera.setKeysEnabled(true),
    onRestart: () => void restartMatch(),
    onQuit: quitToMenu,
    onOpenEditor: (id) => {
      location.href = `editor.html?map=${encodeURIComponent(id)}`;
    },
  });
  document.getElementById('btn-menu')!.addEventListener('click', pauseMatch);

  // Mouse controls (for touch, see controls/touchControls.ts and the end of this section):
  // - Left-drag: Pan camera
  // - Ctrl + Left-drag: Green RTS selection box (multi-select)
  // - Left-click: Select friendly unit or building; empty ground clears selection (Ctrl+Left-click toggles unit)
  // - Right-click: Issue context-sensitive order (wood/stone/gold/build/attack/move)
  // - Right-drag: Rotate/tilt camera
  const raycaster = new THREE.Raycaster();
  const pointerNdc = new THREE.Vector2();
  let pointerDownX = 0;
  let pointerDownY = 0;
  let pointerDownBtn = -1;
  let pointerDownCtrl = false;
  let isBoxSelecting = false;

  const raycastTerrain = (clientX: number, clientY: number): THREE.Vector3 | null => {
    if (!activeRuntime) return null;
    const rect = canvas.getBoundingClientRect();
    pointerNdc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    pointerNdc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
    raycaster.setFromCamera(pointerNdc, camera);
    const targets: THREE.Object3D[] = [
      activeRuntime.terrain.terrainMesh,
      activeRuntime.water.group,
      activeRuntime.kaykitTerrain,
      atmosphere.oceanMesh,
    ];
    const hits = raycaster.intersectObjects(targets, true);
    return hits.length > 0 ? hits[0].point : null;
  };

  // True 3D mesh raycast against friendly buildings so clicking tall towers/castle roofs selects them reliably!
  const pickBuilding3D = (
    clientX: number,
    clientY: number,
    accept: (b: EnemyBuilding) => boolean,
    meshOf = (b: EnemyBuilding) => b.mesh
  ) => {
    if (!activeRuntime) return null;
    const rect = canvas.getBoundingClientRect();
    pointerNdc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    pointerNdc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
    raycaster.setFromCamera(pointerNdc, camera);
    const candidates = activeRuntime.enemyBuildings.buildings.filter(accept);
    if (candidates.length === 0) return null;
    const hits = raycaster.intersectObjects(
      candidates.map(meshOf),
      true
    );
    if (hits.length === 0) return null;
    let obj: THREE.Object3D | null = hits[0].object;
    while (obj) {
      const match = candidates.find((b) => meshOf(b) === obj);
      if (match) return match;
      obj = obj.parent;
    }
    return null;
  };

  const pickFriendlyBuilding3D = (clientX: number, clientY: number) =>
    pickBuilding3D(clientX, clientY, (b) => b.team === PLAYER_TEAM && !b.destroyed && !b.hidden && b.mesh.visible);
  /** What workers can take care of: the player's damaged buildings and everybody's ruins. */
  const pickInNeed3D = (clientX: number, clientY: number) =>
    pickBuilding3D(
      clientX,
      clientY,
      (b) =>
        b.destroyed
          ? b.ruinMesh !== null && (!fowEnabled || activeRuntime!.fogOfWar.getVisibilityAt(b.x, b.z).explored > 0.35)
          : b.team === PLAYER_TEAM && b.hp < b.maxHp,
      (b) => b.ruinMesh ?? b.mesh
    );

  const showSelectionBox = (box: ScreenBox | null) => {
    selectionBoxEl.classList.toggle('hidden', !box);
    if (!box) return;
    selectionBoxEl.style.left = `${box.minX}px`;
    selectionBoxEl.style.top = `${box.minY}px`;
    selectionBoxEl.style.width = `${box.maxX - box.minX}px`;
    selectionBoxEl.style.height = `${box.maxY - box.minY}px`;
  };

  const moveGhostTo = (clientX: number, clientY: number) => {
    const pt = raycastTerrain(clientX, clientY);
    if (pt) activeRuntime?.construction.updateGhostAtWorld(pt.x, pt.z, activeRuntime.fogOfWar);
    syncTouchButtons();
  };

  /** Pays for the building being placed and sends the selected workers there. */
  const placeBuilding = () => {
    const kind = activeRuntime?.construction.getPlacingKind();
    if (!activeRuntime || !kind) return;
    const bp = BUILDING_BLUEPRINTS[kind];
    if (resources.wood < bp.woodCost || resources.stone < bp.stoneCost) return;
    const site = activeRuntime.construction.confirmPlacement();
    if (!site) return;
    activeRuntime.nav.addObstacle(site.x, site.z, 1.95);
    resources.wood -= bp.woodCost;
    resources.stone -= bp.stoneCost;
    activeRuntime.units.assignSelectedToBuild(site);
    const costLabel = bp.stoneCost > 0 ? `-${bp.woodCost}🪵 -${bp.stoneCost}🪨` : `-${bp.woodCost}🪵`;
    soundManager.playAt('buildPlace', site.x, site.z);
    spawnFloatingPopup(costLabel, '#fca5a5', new THREE.Vector3(site.x, site.y + 3.0, site.z));
    refreshEconomyUI();
  };

  const attackMoveTo = (clientX: number, clientY: number) => {
    const pt = raycastTerrain(clientX, clientY);
    if (pt && activeRuntime) {
      activeRuntime.units.orderAttackMoveAt(
        pt.x,
        pt.z,
        activeRuntime.fogOfWar.isEnabled() ? activeRuntime.fogOfWar.getVisibilityAt : undefined
      );
    }
    setAttackMoveMode(false);
  };

  /** The rally point has to be within 34 m, on explored ground. */
  const setRallyPoint = (building: EnemyBuilding, pt: THREE.Vector3) => {
    if (!activeRuntime) return;
    const rx = Math.max(-activeRuntime.map.halfMap + 4, Math.min(activeRuntime.map.halfMap - 4, pt.x));
    const rz = Math.max(-activeRuntime.map.halfMap + 4, Math.min(activeRuntime.map.halfMap - 4, pt.z));
    const rallyDist = Math.hypot(rx - building.x, rz - building.z);
    const inUnexplored =
      activeRuntime.fogOfWar.isEnabled() &&
      activeRuntime.fogOfWar.getVisibilityAt(rx, rz).explored < 0.35;
    if (rallyDist > MAX_RALLY_DIST) {
      soundManager.playUI('uiClick');
      spawnFloatingPopup(
        `⚠️ För långt bort (max ${MAX_RALLY_DIST} m)`,
        '#fca5a5',
        new THREE.Vector3(rx, Math.max(WATER_Y + 0.5, pt.y + 2.2), rz)
      );
      return;
    }
    if (inUnexplored) {
      soundManager.playUI('uiClick');
      spawnFloatingPopup(
        '⚠️ Måste vara utforskat område',
        '#fca5a5',
        new THREE.Vector3(rx, Math.max(WATER_Y + 0.5, pt.y + 2.2), rz)
      );
      return;
    }
    building.rallyPoint = { x: rx, z: rz };
    syncRallyVisual();
    soundManager.playUI('orderMove');
    spawnFloatingPopup(
      '🚩 Samlingspunkt',
      '#7dd3fc',
      new THREE.Vector3(rx, Math.max(WATER_Y + 0.5, pt.y + 2.2), rz)
    );
  };

  canvas.addEventListener('pointermove', (e) => {
    if (!activeRuntime || isTouch(e)) return;
    if (activeRuntime.construction.isPlacing()) {
      const pt = raycastTerrain(e.clientX, e.clientY);
      if (pt) {
        activeRuntime.construction.updateGhostAtWorld(pt.x, pt.z, activeRuntime.fogOfWar);
      }
      return;
    }

    if (pointerDownBtn === 0 && pointerDownCtrl) {
      const moved = Math.hypot(e.clientX - pointerDownX, e.clientY - pointerDownY);
      if (moved > 8) {
        isBoxSelecting = true;
        showSelectionBox({
          minX: Math.min(pointerDownX, e.clientX),
          minY: Math.min(pointerDownY, e.clientY),
          maxX: Math.max(pointerDownX, e.clientX),
          maxY: Math.max(pointerDownY, e.clientY),
        });
      }
    }
  });

  canvas.addEventListener('pointerdown', (e) => {
    if (isTouch(e)) return;
    pointerDownX = e.clientX;
    pointerDownY = e.clientY;
    pointerDownBtn = e.button;
    pointerDownCtrl = e.ctrlKey || e.metaKey;
    isBoxSelecting = false;
    // Keep receiving the drag even when the button is released over a HUD panel
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener('pointercancel', () => {
    pointerDownBtn = -1;
    pointerDownCtrl = false;
    isBoxSelecting = false;
    selectionBoxEl.classList.add('hidden');
  });
  canvas.addEventListener('pointerup', (e) => {
    if (isTouch(e)) return;
    const btn = pointerDownBtn;
    const wasCtrl = pointerDownCtrl;
    pointerDownBtn = -1;
    pointerDownCtrl = false;
    if (isBoxSelecting) {
      isBoxSelecting = false;
      selectionBoxEl.classList.add('hidden');
      if (activeRuntime && btn === 0) {
        selectBuilding(null);
        const minX = Math.min(pointerDownX, e.clientX);
        const minY = Math.min(pointerDownY, e.clientY);
        const maxX = Math.max(pointerDownX, e.clientX);
        const maxY = Math.max(pointerDownY, e.clientY);
        selectBuilding(null);
        activeRuntime.units.selectInScreenRect(
          minX,
          minY,
          maxX,
          maxY,
          camera,
          window.innerWidth,
          window.innerHeight
        );
      }
      return;
    }

    if ((btn !== 0 && btn !== 2) || !activeRuntime) return;
    const moved = Math.hypot(e.clientX - pointerDownX, e.clientY - pointerDownY);
    if (moved > 6) return;

    if (activeRuntime.construction.isPlacing()) {
      if (btn === 2) {
        activeRuntime.construction.cancelPlacement();
        refreshEconomyUI();
        return;
      }
      const pt = raycastTerrain(e.clientX, e.clientY);
      if (pt) {
        const valid = activeRuntime.construction.updateGhostAtWorld(pt.x, pt.z, activeRuntime.fogOfWar);
        if (valid) placeBuilding();
      }
      return;
    }

    if (attackMoveMode) {
      if (btn === 2) {
        setAttackMoveMode(false);
        return;
      }
      attackMoveTo(e.clientX, e.clientY);
      return;
    }

    const pt = raycastTerrain(e.clientX, e.clientY);
    if (!pt) return;

    if (btn === 0) {
      // 1. Left-click on friendly unit -> select it (Ctrl+Left-click toggles multi-select!)
      if (activeRuntime.units.selectUnitAt(pt.x, pt.z, wasCtrl)) {
        selectBuilding(null);
        activeControlGroupIdx = -1;
        renderControlGroupsBar();
        return;
      }

      // 2. Left-click on friendly building (3D mesh raycast + ground fallback) -> select building & show queue!
      if (!wasCtrl) {
        const hitFriendlyBldg =
          pickFriendlyBuilding3D(e.clientX, e.clientY) ??
          activeRuntime.enemyBuildings.findAtPoint(
            pt.x,
            pt.z,
            1.4,
            (b) => b.team === PLAYER_TEAM && !b.destroyed
          );
        if (hitFriendlyBldg) {
          activeControlGroupIdx = -1;
          selectBuilding(hitFriendlyBldg);
          return;
        }

        // 3. Left-click on empty ground -> clear all selection!
        activeControlGroupIdx = -1;
        selectBuilding(null);
        activeRuntime.units.clearSelection();
        renderControlGroupsBar();
      }
      return;
    }

    // Right-click while a production building is selected -> set its Rally Point (within 34m & explored ground!)
    if (selectedBuilding && selectedBuilding.trains.length > 0 && activeRuntime.units.getSelectedCount() === 0) {
      setRallyPoint(selectedBuilding, pt);
      return;
    }

    // Right-click -> execute context-sensitive order for currently selected units (wood, stone, gold, build, attack, move)
    activeRuntime.units.commandOrSelectAt(
      pt.x,
      pt.z,
      true,
      activeRuntime.fogOfWar.isEnabled() ? activeRuntime.fogOfWar.getVisibilityAt : undefined,
      pickInNeed3D(e.clientX, e.clientY)
    );
  });

  // ---- Touch
  const TAP_REACH_PX = 30;
  const DOUBLE_TAP_MS = 350;
  let lastTappedUnit: GameUnit | null = null;
  let lastUnitTapAt = 0;

  const unitUnderFinger = (x: number, y: number) =>
    activeRuntime?.units.findUnitOnScreen(x, y, TAP_REACH_PX, camera, window.innerWidth, window.innerHeight) ?? null;

  /** A finger has no right button, so what is selected and what is tapped decide if a tap selects or gives an order. */
  const onTap = (x: number, y: number, at: number) => {
    if (!activeRuntime) return;
    const { units, construction, enemyBuildings, fogOfWar } = activeRuntime;
    if (construction.isPlacing()) {
      moveGhostTo(x, y);
      return;
    }
    if (attackMoveMode) {
      attackMoveTo(x, y);
      return;
    }
    const pt = raycastTerrain(x, y);
    if (rallyMode) {
      if (pt && selectedBuilding) setRallyPoint(selectedBuilding, pt);
      setRallyMode(false);
      return;
    }

    const selected = units.getSelectedUnits();
    const hasWorkers = selected.some((u) => u.unitType === 'worker');
    const fowQuery = fogOfWar.isEnabled() ? fogOfWar.getVisibilityAt : undefined;

    const unit = unitUnderFinger(x, y);
    if (unit) {
      const isHurt = unit.hp < unit.maxHp && !unit.selected && selected.length > 0;
      const caretaker = unit.unitType === 'catapult' ? 'worker' : 'priest';
      if (isHurt && selected.every((u) => u.unitType === caretaker)) {
        units.commandOrSelectAt(unit.pos.x, unit.pos.z, true, fowQuery);
        return;
      }
      const isDoubleTap = unit === lastTappedUnit && at - lastUnitTapAt < DOUBLE_TAP_MS;
      lastTappedUnit = unit;
      lastUnitTapAt = at;
      selectBuilding(null);
      activeControlGroupIdx = -1;
      units.selectUnitSet(isDoubleTap ? sameTypeOnScreen(unit) : [unit]);
      return;
    }
    if (!pt) return;

    if (hasWorkers) {
      const inNeed = pickInNeed3D(x, y);
      const site = construction.findNearestIncompleteSite(pt.x, pt.z);
      if (inNeed || (site && Math.hypot(site.x - pt.x, site.z - pt.z) < 4.5)) {
        units.commandOrSelectAt(pt.x, pt.z, true, fowQuery, inNeed);
        return;
      }
    }
    const own =
      pickFriendlyBuilding3D(x, y) ??
      enemyBuildings.findAtPoint(pt.x, pt.z, 1.0, (b) => b.team === PLAYER_TEAM && !b.destroyed);
    if (own) {
      activeControlGroupIdx = -1;
      selectBuilding(own);
      return;
    }
    if (selected.length > 0) {
      // A tap on the roof of a tall building hits the ground far behind it
      const foe = pickBuilding3D(
        x,
        y,
        (b) => b.team !== PLAYER_TEAM && !b.destroyed && !b.hidden && (!fowQuery || fowQuery(b.x, b.z).explored > 0.35)
      );
      units.commandOrSelectAt(foe?.x ?? pt.x, foe?.z ?? pt.z, true, fowQuery);
      return;
    }
    selectBuilding(null);
  };

  const sameTypeOnScreen = (unit: GameUnit) =>
    activeRuntime!.units.getTeamUnits(PLAYER_TEAM).filter((u) => {
      if (u.unitType !== unit.unitType) return false;
      projVec.copy(u.pos).project(camera);
      return projVec.z <= 1 && Math.abs(projVec.x) <= 1 && Math.abs(projVec.y) <= 1;
    });

  const setBoxMode = (on: boolean) => {
    setAttackMoveMode(false); // Turns off the other modes
    boxMode = on;
    refreshEconomyUI();
  };
  const setRallyMode = (on: boolean) => {
    setAttackMoveMode(false);
    rallyMode = on;
    refreshEconomyUI();
  };

  const isAiming = () => attackMoveMode || rallyMode || (activeRuntime?.construction.isPlacing() ?? false);
  createTouchControls(canvas, rtsCamera, {
    onTap,
    // Holding a finger on a unit adds it to the selection, or takes it away
    onHold(x, y) {
      const unit = unitUnderFinger(x, y);
      if (!unit || !activeRuntime) return;
      const others = activeRuntime.units.getSelectedUnits().filter((u) => u !== unit);
      selectBuilding(null);
      activeControlGroupIdx = -1;
      if (!unit.selected) activeRuntime.units.selectUnitSet([...others, unit]);
      else if (others.length > 0) activeRuntime.units.selectUnitSet(others);
      else activeRuntime.units.clearSelection();
    },
    canHold: () => !isAiming(),
    isBoxMode: () => boxMode && !isAiming(),
    onBoxChange: showSelectionBox,
    onBoxSelect(box) {
      setBoxMode(false);
      selectBuilding(null);
      activeControlGroupIdx = -1;
      activeRuntime?.units.selectInScreenRect(
        box.minX,
        box.minY,
        box.maxX,
        box.maxY,
        camera,
        window.innerWidth,
        window.innerHeight
      );
    },
    getDraggable() {
      const ghost = activeRuntime?.construction.getGhost();
      if (!ghost) return null;
      projVec.set(ghost.x, ghost.y, ghost.z).project(camera);
      return { x: (projVec.x * 0.5 + 0.5) * window.innerWidth, y: (-projVec.y * 0.5 + 0.5) * window.innerHeight };
    },
    onDragTo: moveGhostTo,
  });

  touchButtons.confirm.addEventListener('click', placeBuilding);
  touchButtons.box.addEventListener('click', () => setBoxMode(!boxMode));
  touchButtons.cancel.addEventListener('click', () => {
    if (activeRuntime?.construction.isPlacing()) {
      activeRuntime.construction.cancelPlacement();
      refreshEconomyUI();
    } else if (attackMoveMode || rallyMode || boxMode) {
      setAttackMoveMode(false);
    } else {
      activeControlGroupIdx = -1;
      selectBuilding(null);
      activeRuntime?.units.clearSelection();
    }
  });
  rallyBtn.addEventListener('click', () => setRallyMode(!rallyMode));

  const setTouchMode = (on: boolean) => {
    touchMode = on;
    document.body.classList.toggle('touch', on);
    attackMoveBtn.ariaLabel = 'Anfall';
    attackMoveBtn.innerHTML = `🎯<span class="label"> Anfall${on ? '' : ' (A)'}</span>`;
    attackMoveBtn.title = on
      ? 'Tryck sedan på ett mål, så slåss armén längs vägen'
      : 'Attack-Move (A): Vänsterklicka mål så slåss armén längs vägen';
    refreshEconomyUI();
  };
  setTouchMode(touchMode);
  window.addEventListener(
    'pointerdown',
    (e) => {
      if (isTouch(e) !== touchMode) setTouchMode(isTouch(e));
    },
    { capture: true }
  );

  // Another app or a locked screen: come back to a paused match instead of an attack
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && touchMode) pauseMatch();
  });
  // Safari zooms the page with two fingers even when it is asked not to
  document.addEventListener('gesturestart', (e) => e.preventDefault());

  // Visual crosshair cursor when holding Ctrl for multi-select box
  window.addEventListener('keydown', (e) => {
    if ((e.key === 'Control' || e.key === 'Meta') && !activeRuntime?.construction.isPlacing()) {
      canvas.style.cursor = 'crosshair';
    }
  });
  window.addEventListener('keyup', (e) => {
    if (e.key === 'Control' || e.key === 'Meta') {
      if (!attackMoveMode && canvas.style.cursor === 'crosshair') canvas.style.cursor = '';
    }
  });
  window.addEventListener('blur', () => {
    if (!attackMoveMode && canvas.style.cursor === 'crosshair') canvas.style.cursor = '';
  });

  // Keyboard shortcuts: A (Attack-Move), Ctrl/Shift+1..5 (Assign Group), 1..5 (Recall Group / Camera fallback), Escape
  window.addEventListener('keydown', (e) => {
    if (!activeRuntime) return;
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
    if (e.code === 'Escape') {
      if (attackMoveMode) {
        setAttackMoveMode(false);
        return;
      }
      if (!activeRuntime.construction.isPlacing() && !selectedBuilding) {
        pauseMatch();
        return;
      }
      activeRuntime.construction.cancelPlacement();
      selectBuilding(null);
      refreshEconomyUI();
      return;
    }
    if (e.code === 'KeyA' && !e.ctrlKey && !e.metaKey && !e.altKey) {
      if (activeRuntime.units.getSelectedCount() > 0) {
        e.preventDefault();
        setAttackMoveMode(!attackMoveMode);
        soundManager.playUI('uiClick');
      }
      return;
    }

    const groupIdx = ['Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5'].indexOf(e.code);
    if (groupIdx >= 0) {
      if (e.ctrlKey || e.shiftKey || e.metaKey) {
        e.preventDefault();
        assignControlGroup(groupIdx);
        return;
      }
      if (recallControlGroup(groupIdx, false)) return;

      // Fallback when group slot is empty: Digit1-4 camera presets, Digit5 focus unit
      if (groupIdx === 4) {
        const p = activeRuntime.units.getPrimaryPosition();
        rtsCamera.focusPoint(p.x, p.y + 1.0, p.z, 15.0, activeRuntime.units.getPrimaryYaw() - 1.15, 0.46);
        camButtonsWrap.querySelectorAll('.cam-btn').forEach((b) => b.classList.remove('active'));
        return;
      }
      if (activeRuntime.map.cameraPresets[groupIdx]) {
        const preset = activeRuntime.map.cameraPresets[groupIdx];
        rtsCamera.focusPreset(preset.id);
        camButtonsWrap
          .querySelectorAll<HTMLButtonElement>('.cam-btn')
          .forEach((b) => b.classList.toggle('active', b.dataset.cam === preset.id));
      }
    }
  });

  let shownWidth = window.innerWidth;
  let shownHeight = window.innerHeight;
  const fitWindow = () => {
    const w = window.innerWidth;
    const h = window.innerHeight;
    if (w === shownWidth && h === shownHeight) return;
    shownWidth = w;
    shownHeight = h;
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setPixelRatio(pixelRatioFor(graphics, w, h));
    renderer.setSize(w, h);
  };
  window.addEventListener('resize', fitWindow);
  // iOS can report the old size while the screen is being turned
  window.addEventListener('orientationchange', () => window.setTimeout(fitWindow, 400));
  // The sign that asks to turn the phone covers the match, which waits meanwhile. Same query as in style.css
  const heldUpright = window.matchMedia('(pointer: coarse) and (orientation: portrait) and (max-width: 600px)');

  loadingFill.style.width = '100%';
  if (draftEntry) {
    // Straight from the map editor, to try the map out
    inMatch = true;
  } else {
    showBackdrop();
    menu.openStart();
  }
  requestAnimationFrame(() => {
    loadingOverlay.classList.add('hidden');
  });

  // 7. Main Animation Loop
  let lastTime = performance.now();
  let elapsed = 0;
  let matchElapsed = 0; // Stands still while the match is paused
  const perfBar = createPerfBar(document.getElementById('perf-bar') as HTMLDivElement, renderer, backendLabel);

  const tick = (now: number) => {
    requestAnimationFrame(tick);
    perfBar.beginFrame(now);
    graphicsQuality.frame(now - lastTime);
    const frameDt = Math.max(0, Math.min(0.05, (now - lastTime) / 1000));
    lastTime = now;
    elapsed += frameDt;
    const dt = inMatch && !menu.isOpen() && !heldUpright.matches ? frameDt : 0;
    matchElapsed += dt;

    sharedUniforms.uTime.value = elapsed;
    sharedUniforms.uCloudStrength.value = cloudsEnabled
      ? 1.0 - atmosphere.current.nightFactor * 0.65
      : 0.0;

    if (!inMatch) rtsCamera.drift(frameDt * 0.025);
    rtsCamera.update(frameDt);
    const camTarget = rtsCamera.getTarget();
    soundManager.setListenerPosition(camTarget.x, camTarget.z, rtsCamera.getDistance());
    atmosphere.update(dt, elapsed, camera.position, camTarget, rtsCamera.getDistance());

    // Keep top-center Warcraft clock & active phase button synced smoothly with the day/night cycle
    const clk = atmosphere.getClockState();
    const clkStr = `${String(clk.hours).padStart(2, '0')}:${String(clk.minutes).padStart(2, '0')}`;
    if (clockTimeEl.textContent !== clkStr) {
      clockTimeEl.textContent = clkStr;
      clockDayEl.textContent = `Dag ${clk.day}`;
      clockIconEl.textContent =
        clk.phase === 'morning' ? '🌅' : clk.phase === 'day' ? '☀️' : clk.phase === 'sunset' ? '🌇' : '🌙';
      todButtons.forEach((b) => b.classList.toggle('active', b.dataset.tod === clk.phase));
    }

    const cur = atmosphere.current;
    musicPlayer.setNightFactor(cur.nightFactor);
    renderer.toneMappingExposure = cur.exposure;
    scene.environmentIntensity = 0.14 * (1 - cur.nightFactor * 0.45);
    const wantBloom = bloomEnabled && cur.bloomStrength > 0.005;
    if (wantBloom !== bloomPassActive) {
      rebuildPostOutput();
    } else if (wantBloom) {
      activeBloomPass.strength.value = cur.bloomStrength;
    }

    if (activeRuntime) {
      activeRuntime.water.updateLighting({
        sunDir: cur.sunDir,
        sunColor: cur.sunColor,
        skyTop: cur.skyTop,
        skyHorizon: cur.skyHorizon,
        fogColor: cur.fogColor,
        fogDensity: cur.fogDensity,
        nightFactor: cur.nightFactor,
      });
      activeRuntime.water.update(frameDt, elapsed);
      activeRuntime.treeManager.update(dt);
      activeRuntime.economyNodes.update(dt);
      const fowQuery = activeRuntime.fogOfWar.isEnabled()
        ? activeRuntime.fogOfWar.getVisibilityAt
        : undefined;
      activeRuntime.enemyBuildings.update(dt, fowQuery);
      for (const { team, construction } of activeRuntime.sides) construction.update(dt, team === PLAYER_TEAM ? undefined : fowQuery);
      activeRuntime.training.update(dt);
      if (selectedBuilding?.destroyed) selectBuilding(null);
      updateTrainingProgress();
      updateTowerProgress();
      refreshIdleWorkers();
      if (aiEnabled && !activeRuntime.gameOver) for (const { ai } of activeRuntime.sides) ai?.update(dt);
      activeRuntime.units.update(dt, matchElapsed, fowQuery, camera);
      const unitPositions = activeRuntime.units.getPositions();
      activeRuntime.fogOfWar.setDynamicVisionPositions(unitPositions);
      activeRuntime.fogOfWar.update(dt);
      activeRuntime.effects.update(
        dt,
        matchElapsed,
        cur.nightFactor,
        fowQuery,
        activeRuntime.enemyBuildings.buildings
      );

      // Sync projected 3D HP bars cleanly (reuses DOM nodes by ID for zero GC churn!)
      const bars = activeRuntime.units.getHpBars(fowQuery);
      const activeIds = new Set<string>();
      for (const b of bars) {
        projVec.set(b.x, b.y, b.z).project(camera);
        if (projVec.z > 1) continue;
        const sx = (projVec.x * 0.5 + 0.5) * window.innerWidth;
        const sy = (-projVec.y * 0.5 + 0.5) * window.innerHeight;
        if (sx < -40 || sx > window.innerWidth + 40 || sy < -40 || sy > window.innerHeight + 40) continue;

        activeIds.add(b.id);
        let el = hpBarDom.get(b.id);
        if (!el) {
          el = document.createElement('div');
          el.className = `hp-bar${b.isEnemy ? ' enemy' : ''}${b.isBuilding ? ' building' : ''}`;
          const fill = document.createElement('div');
          fill.className = 'hp-fill';
          el.appendChild(fill);
          hpBarsLayerEl.appendChild(el);
          hpBarDom.set(b.id, el);
        }
        el.style.transform = `translate3d(${sx}px, ${sy}px, 0) translate(-50%, -50%)`;
        const fillEl = el.firstElementChild as HTMLDivElement;
        fillEl.style.width = `${Math.max(0, Math.min(100, (b.hp / b.maxHp) * 100))}%`;
      }
      for (const [id, el] of hpBarDom.entries()) {
        if (!activeIds.has(id)) {
          el.remove();
          hpBarDom.delete(id);
        }
      }

      for (const part of activeRuntime.animatedParts) {
        part.mesh.rotation[part.axis] += part.speed * dt;
      }

      const { units } = activeRuntime;
      minimap.update(
        activeRuntime.fogOfWar,
        unitPositions,
        TEAMS.filter((t) => t !== PLAYER_TEAM).map((t) => ({
          color: TEAM_INFO[t].dotColor,
          positions: units.getTeamUnits(t).map((u) => u.pos),
        })),
        rtsCamera.getTarget(),
        rtsCamera.getDistance()
      );
    }

    postProcessing.render();

    perfBar.endFrame();
  };

  requestAnimationFrame(tick);
}

bootstrap().catch((err) => {
  console.error('Failed to bootstrap Crownfall:', err);
  const status = document.getElementById('loading-status');
  if (status) {
    status.textContent = `Fel vid laddning: ${String(err)}`;
  }
});
