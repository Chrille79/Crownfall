/// <reference types="vite/client" />
import type { AssetBank } from '../world/assets';
import { type MapFile, createMapFromFile, parseMapFile } from '../world/mapFile';
import { buildMapProps, modelsInMapFile } from '../world/mapProps';
import { PLAYER_TEAM, TEAMS, type UnitTeam } from '../world/teams';
import { type WorldPropsResult, buildWorldPropsAndBuildings } from '../world/propsAndBuildings';
import type { SharedWorldUniforms } from '../world/terrain';
import { type WorldMapData, getDemoValleyMap } from '../world/worldMap';
import { DRAFT_MAP_ID, readDraft } from './draft';

export interface MapEntry {
  id: string;
  label: string;
  models: string[]; // Scenery to load, besides what every map uses
  file?: MapFile; // Not for maps built in code
  load: () => WorldMapData;
  buildProps: (bank: AssetBank, map: WorldMapData, sharedUniforms: SharedWorldUniforms) => WorldPropsResult;
}

function entryFromFile(file: MapFile): MapEntry {
  return {
    id: file.id,
    label: file.name,
    models: modelsInMapFile(file),
    file,
    load: () => createMapFromFile(file),
    buildProps: (bank, map, uniforms) => buildMapProps(bank, map, file, uniforms),
  };
}

/** The teams somebody can play against: the ones with a castle. */
export const rivalsInMapFile = (file: MapFile): UnitTeam[] =>
  TEAMS.filter((t) => t !== PLAYER_TEAM && file.buildings.some((b) => b.team === t && b.kind === 'keep'));

/** The same map with fewer opponents, picked at random. The empty bases' gold mines are up for grabs. */
export function withOpponents(entry: MapEntry, opponents: number): MapEntry {
  const { file } = entry;
  if (!file) return entry;
  const absent = new Set<UnitTeam>(rivalsInMapFile(file));
  if (opponents >= absent.size) return entry;
  for (let i = 0; i < opponents; i++) {
    const left = [...absent];
    absent.delete(left[Math.floor(Math.random() * left.length)]);
  }
  const takesPart = ({ team }: { team: UnitTeam }) => !absent.has(team);
  return {
    ...entryFromFile({
      ...file,
      buildings: file.buildings.filter(takesPart),
      units: file.units.filter(takesPart),
      goldMines: file.goldMines.map((m) => (m.owner !== 'neutral' && absent.has(m.owner) ? { ...m, owner: 'neutral' } : m)),
      props: file.props.filter((p) => ![...absent].some((t) => p.model.endsWith(`/flag_${t}.gltf`))),
    }),
    id: entry.id,
    label: entry.label,
  };
}

/** Every .json file in this folder is a map. */
const files = import.meta.glob<unknown>('./*.json', { eager: true, import: 'default' });

export const MAP_FILES: MapFile[] = Object.entries(files).flatMap(([path, data]) => {
  try {
    return [parseMapFile(data)];
  } catch (err) {
    console.error(`Skipping ${path}:`, err); // One broken map shouldn't stop the game
    return [];
  }
});

export const MAPS: MapEntry[] = [
  ...MAP_FILES.map(entryFromFile),
  // The lookdev scene is still built in code
  {
    id: 'demo_valley',
    label: 'Demo: Dal',
    models: [],
    load: getDemoValleyMap,
    buildProps: (bank, _map, uniforms) => buildWorldPropsAndBuildings(bank, uniforms),
  },
];

/** The map being worked on in the editor, for trying it out before it is saved. */
export function getDraftEntry(): MapEntry | null {
  const draft = readDraft();
  if (!draft) return null;
  try {
    const file = parseMapFile({ ...draft.file, id: draft.file.id || DRAFT_MAP_ID });
    return { ...entryFromFile(file), id: DRAFT_MAP_ID, label: `Utkast: ${file.name}` };
  } catch (err) {
    console.error('The draft map cannot be played:', err);
    return null;
  }
}
