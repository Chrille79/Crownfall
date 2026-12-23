import * as THREE from 'three';
import { soundManager } from '../../audio/soundManager';
import { PLAYER_TEAM, TEAM_INFO } from '../teams';
import type { GameUnit } from './types';
import type { UnitWorld } from './world';

export type UnitSelection = ReturnType<typeof createUnitSelection>;

/** Which of the player's units are selected, and the rings that show it. */
export function createUnitSelection(world: UnitWorld) {
  const { units, onSelectionChange } = world;
  const refreshSelectionRings = () => {
    let selCount = 0;
    let totalOwn = 0;
    for (const u of units) {
      if (!u.alive) continue;
      if (u.team !== PLAYER_TEAM) {
        u.selectionRingMat.color.set(TEAM_INFO[u.team].color);
        u.selectionRingMat.opacity = 0.72;
        continue;
      }
      totalOwn++;
      if (u.selected) selCount++;
      const activeCol =
        u.unitType === 'knight'
          ? '#60a5fa'
          : u.unitType === 'archer'
            ? '#34d399'
            : u.unitType === 'priest'
              ? '#fde68a'
              : u.unitType === 'catapult'
                ? '#fb923c'
                : '#47c8ff';
      u.selectionRingMat.color.set(u.selected ? activeCol : '#94a3b8');
      u.selectionRingMat.opacity = u.selected ? 0.92 : 0.28;
    }
    onSelectionChange?.(selCount, totalOwn);
  };

  const getSelectedUnits = () => units.filter((u) => u.alive && u.team === PLAYER_TEAM && u.selected);

  const selectAll = () => {
    for (const u of units) {
      if (u.alive && u.team === PLAYER_TEAM) u.selected = true;
    }
    refreshSelectionRings();
    soundManager.playUI('selectUnit');
  };

  const selectArmy = () => {
    const soldiers = units.filter((u) => u.alive && u.team === PLAYER_TEAM && u.unitType !== 'worker');
    if (soldiers.length === 0) return;
    for (const u of units) {
      if (u.team === PLAYER_TEAM) u.selected = u.alive && u.unitType !== 'worker';
    }
    refreshSelectionRings();
    soundManager.playUI('selectUnit');
  };

  const clearSelection = () => {
    let changed = false;
    for (const u of units) {
      if (u.team === PLAYER_TEAM && u.selected) {
        u.selected = false;
        changed = true;
      }
    }
    if (changed) refreshSelectionRings();
  };

  const selectOnly = (unit: GameUnit | null) => {
    for (const u of units) {
      if (u.team === PLAYER_TEAM) u.selected = u === unit;
    }
    refreshSelectionRings();
  };

  const selectUnitSet = (list: GameUnit[]): boolean => {
    const aliveSet = new Set(list.filter((u) => u.alive && u.team === PLAYER_TEAM));
    if (aliveSet.size === 0) return false;
    for (const u of units) {
      if (u.team === PLAYER_TEAM) u.selected = aliveSet.has(u);
    }
    refreshSelectionRings();
    soundManager.playUI('selectUnit');
    return true;
  };

  const selectUnitAt = (x: number, z: number, toggle = false): boolean => {
    let clickedUnit: GameUnit | null = null;
    let bestDist = 2.05 * world.scaleMultiplier;
    for (const u of units) {
      if (!u.alive || u.team !== PLAYER_TEAM) continue;
      const d = Math.hypot(u.pos.x - x, u.pos.z - z);
      if (d < bestDist) {
        bestDist = d;
        clickedUnit = u;
      }
    }
    if (!clickedUnit) return false;

    if (toggle) {
      clickedUnit.selected = !clickedUnit.selected;
    } else {
      for (const u of units) {
        if (u.team === PLAYER_TEAM) u.selected = u === clickedUnit;
      }
    }
    refreshSelectionRings();
    soundManager.playUI('selectUnit');
    return true;
  };

  const tmpProj = new THREE.Vector3();
  const selectInScreenRect = (
    minX: number,
    minY: number,
    maxX: number,
    maxY: number,
    camera: THREE.Camera,
    viewportW: number,
    viewportH: number
  ): number => {
    const inside: GameUnit[] = [];
    for (const u of units) {
      if (!u.alive || u.team !== PLAYER_TEAM) continue;
      tmpProj.set(u.pos.x, u.pos.y + 1.1, u.pos.z).project(camera);
      if (tmpProj.z > 1) continue;
      const sx = (tmpProj.x * 0.5 + 0.5) * viewportW;
      const sy = (-tmpProj.y * 0.5 + 0.5) * viewportH;
      if (sx >= minX && sx <= maxX && sy >= minY && sy <= maxY) {
        inside.push(u);
      }
    }
    const insideSet = new Set(inside);
    for (const u of units) {
      if (u.team === PLAYER_TEAM) u.selected = insideSet.has(u);
    }
    refreshSelectionRings();
    if (inside.length > 0) soundManager.playUI('selectUnit');
    return inside.length;
  };

  /** The player's unit nearest to a point on the screen, within reach of a finger. */
  const findUnitOnScreen = (
    x: number,
    y: number,
    maxPx: number,
    camera: THREE.Camera,
    viewportW: number,
    viewportH: number
  ): GameUnit | null => {
    let best: GameUnit | null = null;
    let bestDist = maxPx;
    for (const u of units) {
      if (!u.alive || u.team !== PLAYER_TEAM) continue;
      tmpProj.set(u.pos.x, u.pos.y + 1.1, u.pos.z).project(camera);
      if (tmpProj.z > 1) continue;
      const d = Math.hypot((tmpProj.x * 0.5 + 0.5) * viewportW - x, (-tmpProj.y * 0.5 + 0.5) * viewportH - y);
      if (d < bestDist) {
        bestDist = d;
        best = u;
      }
    }
    return best;
  };

  return {
    findUnitOnScreen,
    refreshSelectionRings,
    getSelectedUnits,
    selectAll,
    selectArmy,
    clearSelection,
    selectOnly,
    selectUnitSet,
    selectUnitAt,
    selectInScreenRect,
  };
}
