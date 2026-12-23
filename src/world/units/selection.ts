import * as THREE from 'three';
import { soundManager } from '../../audio/soundManager';
import type { GameUnit } from './types';
import type { UnitWorld } from './world';

export type UnitSelection = ReturnType<typeof createUnitSelection>;

/** Which of the player's units are selected, and the rings that show it. */
export function createUnitSelection({ units, onSelectionChange }: UnitWorld) {
  const refreshSelectionRings = () => {
    let selCount = 0;
    let totalBlue = 0;
    for (const u of units) {
      if (!u.alive) continue;
      if (u.team === 'red') {
        u.selectionRingMat.color.set('#ef4444');
        u.selectionRingMat.opacity = 0.72;
        continue;
      }
      totalBlue++;
      if (u.selected) selCount++;
      const activeCol =
        u.unitType === 'knight' ? '#60a5fa' : u.unitType === 'archer' ? '#34d399' : '#47c8ff';
      u.selectionRingMat.color.set(u.selected ? activeCol : '#94a3b8');
      u.selectionRingMat.opacity = u.selected ? 0.92 : 0.28;
    }
    onSelectionChange?.(selCount, totalBlue);
  };

  const getSelectedBlueUnits = () => units.filter((u) => u.alive && u.team === 'blue' && u.selected);

  const selectAll = () => {
    for (const u of units) {
      if (u.alive && u.team === 'blue') u.selected = true;
    }
    refreshSelectionRings();
    soundManager.playUI('selectUnit');
  };

  const selectArmy = () => {
    const soldiers = units.filter((u) => u.alive && u.team === 'blue' && u.unitType !== 'worker');
    if (soldiers.length === 0) return;
    for (const u of units) {
      if (u.team === 'blue') u.selected = u.alive && u.unitType !== 'worker';
    }
    refreshSelectionRings();
    soundManager.playUI('selectUnit');
  };

  const selectOnly = (unit: GameUnit | null) => {
    for (const u of units) {
      if (u.team === 'blue') u.selected = u === unit;
    }
    refreshSelectionRings();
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
      if (!u.alive || u.team !== 'blue') continue;
      tmpProj.set(u.pos.x, u.pos.y + 1.1, u.pos.z).project(camera);
      if (tmpProj.z > 1) continue;
      const sx = (tmpProj.x * 0.5 + 0.5) * viewportW;
      const sy = (-tmpProj.y * 0.5 + 0.5) * viewportH;
      if (sx >= minX && sx <= maxX && sy >= minY && sy <= maxY) {
        inside.push(u);
      }
    }
    if (inside.length === 0) return 0;

    // Classic Warcraft III ergonomics: if both soldiers and workers are dragged, select all soldiers first if desired;
    // selecting everyone inside the green box feels direct & intuitive!
    const insideSet = new Set(inside);
    for (const u of units) {
      if (u.team === 'blue') u.selected = insideSet.has(u);
    }
    refreshSelectionRings();
    soundManager.playUI('selectUnit');
    return inside.length;
  };

  return { refreshSelectionRings, getSelectedBlueUnits, selectAll, selectArmy, selectOnly, selectInScreenRect };
}
