/// <reference types="vite/client" />
import type { AssetBank } from '../world/assets';
import { createMapFromFile, parseMapFile } from '../world/mapFile';
import { buildMapProps } from '../world/mapProps';
import { type WorldPropsResult, buildWorldPropsAndBuildings } from '../world/propsAndBuildings';
import type { SharedWorldUniforms } from '../world/terrain';
import { type WorldMapData, getDemoValleyMap } from '../world/worldMap';

export interface MapEntry {
  id: string;
  label: string;
  models: string[]; // Scenery to load, besides what every map uses
  load: () => WorldMapData;
  buildProps: (bank: AssetBank, map: WorldMapData, sharedUniforms: SharedWorldUniforms) => WorldPropsResult;
}

function entryFromFile(data: unknown): MapEntry {
  const file = parseMapFile(data);
  return {
    id: file.id,
    label: file.name,
    models: file.props.map((p) => p.model),
    load: () => createMapFromFile(file),
    buildProps: (bank, map, uniforms) => buildMapProps(bank, map, file, uniforms),
  };
}

/** Every .json file in this folder is a map. */
const files = import.meta.glob<unknown>('./*.json', { eager: true, import: 'default' });

export const MAPS: MapEntry[] = [
  ...Object.entries(files).flatMap(([path, data]) => {
    try {
      return [entryFromFile(data)];
    } catch (err) {
      console.error(`Skipping ${path}:`, err); // One broken map shouldn't stop the game
      return [];
    }
  }),
  // The lookdev scene is still built in code
  {
    id: 'demo_valley',
    label: 'Demo: Dal',
    models: [],
    load: getDemoValleyMap,
    buildProps: (bank, _map, uniforms) => buildWorldPropsAndBuildings(bank, uniforms),
  },
];
