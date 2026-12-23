# Crownfall

A medieval real-time strategy game in the browser, in the spirit of Warcraft. One player (always blue) against one to
three computer players: gather wood, stone and gold, build, train units and destroy the rivals. The last team
standing wins. TypeScript, three.js (WebGPU renderer and TSL shaders) and Vite. No UI framework and no game engine.

## Commands

```
npm ci
npm run dev       # http://localhost:5173 (strict port), editor at /editor.html
npm run build     # tsc type check, then the build into dist/
npm run preview   # serves dist/
```

There are no automated tests and no linter. `npm run build` must pass before a push. Try changes to gameplay or
graphics in the running game when a browser is available, and say so if they could not be tried.

A push to `main` publishes the game to GitHub Pages (`.github/workflows/publish.yml`). Work on a branch unless asked
to push to `main`.

## Language

- Everything the player sees is in **Swedish**: labels, tooltips, messages, map names.
- Code, comments and commit messages are in **English**.

## Where things are

| Path | What |
| --- | --- |
| `index.html`, `src/style.css` | HUD and menu markup and styling |
| `src/main.ts` | Starts everything: renderer, HUD, command card, mouse and keys, match setup, frame loop |
| `src/ui/` | Menus, minimap, performance bar, graphics quality, remembered settings |
| `src/controls/rtsCamera.ts` | Camera, with mouse and keys |
| `src/controls/touchControls.ts` | Finger gestures for phones and tablets; what they do is under "Touch" in `main.ts` |
| `src/audio/` | Sound effects and music that follows day, night and battle |
| `src/world/gameRules.ts` | Balance: building hit points, tower levels, mine contents |
| `src/world/construction.ts` | `BUILDING_BLUEPRINTS`: what workers can build, and the building itself |
| `src/world/training.ts` | Training queues, shared by the player and the AI |
| `src/world/aiPlayer.ts` | Computer opponent |
| `src/world/enemyBuildings.ts` | **All** teams' destructible buildings, despite the name; check `team` |
| `src/world/teams.ts` | Teams, `PLAYER_TEAM` and `teamAsset` for models in team colours |
| `src/world/worldMap.ts` | Map data and hex navigation (path finding) |
| `src/world/mapFile.ts`, `mapProps.ts` | Loads map files and places what stands on them |
| `src/world/units/` | Units, one module per concern; put together in `unitSystem.ts` |
| `src/world/units/types.ts` | `UNIT_COSTS`, `STARTING_RESOURCES`, `GameUnit`, the unit tasks |
| `src/maps/*.json` | Maps. Every `.json` file here shows up in the map menu |
| `src/editor/`, `editor.html` | Map editor, a page of its own that uses the game's own map builders |
| `scripts/` | Python scripts that made the music segments and weapon sounds |

## How it fits together

- Systems are factory functions (`createX` / `buildX`) that take their dependencies and return an object, usually
  with `update(dt)`. The unit modules share state through `UnitWorld` in `units/world.ts`.
- `dt` is 0 while the game is paused. Game logic must run on `dt`, not on wall-clock time or timers.
- The AI plays by the player's rules: same prices, food limit, training times and workers. Only on hard does it
  gather more. A new unit, building or upgrade normally needs AI support too.
- Balance aims for matches of 15-20 minutes. Numbers belong in `gameRules.ts`, `UNIT_COSTS` and
  `BUILDING_BLUEPRINTS`, not in map files, which only say what stands where.
- `?map=<id>` picks the map in the game and in the editor. The editor saves to `src/maps` through the dev server;
  a built version downloads the file instead.

## Pitfalls

- The game is also played on iPhone and iPad (iOS 26 or later, WebGPU). Whatever needs hovering, the right mouse button
  or a key also needs a way to do it by touch. `body.touch` marks touch layout; phones lie down and are under 500 px high.
- The renderer is `WebGPURenderer`. Node materials come from `three/webgpu` and shader functions from `three/tsl`;
  plain `three` is fine for math, geometry and ordinary materials. Custom shaders are TSL nodes, not GLSL.
- Big battles must stay fast. Each soldier is one merged mesh, and scenery is instanced. Avoid extra draw calls per
  unit, and compare with the performance bar when changing graphics.
- The game is published in a subfolder, so asset paths must be relative, without a leading `/`.
- Models are loaded as glTF. The FBX and OBJ copies in `public/assets/kaykit` are not used and not published.
- Timing constants in `src/audio/musicPlayer.ts` must match `scripts/prepare-music.py`. The original music
  (`music-source/`) is not in git.
- Only add assets with a license that allows publishing, and keep the license file with them.
