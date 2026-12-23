/** Everybody who can take part in a match, in the order they are set up. Everyone is at war with everyone else. */
export const TEAMS = ['blue', 'red', 'green', 'yellow'] as const;
export type UnitTeam = (typeof TEAMS)[number];

/** The team of whoever sits at the screen. All other teams are run by the computer. */
export const PLAYER_TEAM: UnitTeam = 'blue';

export interface TeamInfo {
  label: string; // Also goes before a noun: "Röd Kasern" …
  neuterLabel: string; // … and "Rött Slott"
  realm: string;
  color: string; // Rings on the ground
  landmarkColor: string; // The keep on the minimap
  dotColor: string; // Units on the minimap
}

export const TEAM_INFO: Record<UnitTeam, TeamInfo> = {
  blue: { label: 'Blå', neuterLabel: 'Blått', realm: 'Blåa Riket', color: '#47c8ff', landmarkColor: '#38bdf8', dotColor: '#5ce1ff' },
  red: { label: 'Röd', neuterLabel: 'Rött', realm: 'Röda Riket', color: '#ef4444', landmarkColor: '#f87171', dotColor: '#ff5c5c' },
  green: { label: 'Grön', neuterLabel: 'Grönt', realm: 'Gröna Riket', color: '#22c55e', landmarkColor: '#4ade80', dotColor: '#6bf08f' },
  yellow: { label: 'Gul', neuterLabel: 'Gult', realm: 'Gula Riket', color: '#eab308', landmarkColor: '#facc15', dotColor: '#ffe45c' },
};

/** `asset` with '{team}' replaced by the owner's colour. */
export const teamAsset = (asset: string, team: UnitTeam) => asset.replaceAll('{team}', team);
