import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { type Plugin, defineConfig } from 'vite';

const MAPS_DIR = resolve(import.meta.dirname, 'src/maps');

/** Lets the map editor save into src/maps while the dev server runs. */
function saveMaps(): Plugin {
  const savedAt = new Map<string, number>();
  const normalize = (path: string) => resolve(path).toLowerCase();
  return {
    name: 'crownfall-save-maps',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/__maps/', (req, res) => {
        const reply = (status: number, message: string) => {
          res.statusCode = status;
          res.end(message);
        };
        const id = /^\/([a-z0-9_]{1,40})$/.exec(req.url ?? '')?.[1];
        // Only the editor's own page may write files, not other sites open in the browser
        const isOwnPage = req.headers.origin?.replace(/^https?:\/\//, '') === req.headers.host;
        if (req.method !== 'PUT' || !id || !isOwnPage) return reply(400, 'Bad request');
        const chunks: Buffer[] = [];
        req.on('data', (chunk: Buffer) => chunks.push(chunk));
        req.on('end', async () => {
          try {
            const text = Buffer.concat(chunks).toString('utf8');
            if (JSON.parse(text).id !== id) return reply(400, 'The id does not match the file name');
            const path = resolve(MAPS_DIR, `${id}.json`);
            savedAt.set(normalize(path), Date.now());
            await writeFile(path, text);
            server.moduleGraph.invalidateAll(); // The game gets the new map when it is loaded next
            reply(200, 'Saved');
          } catch (err) {
            reply(500, String(err));
          }
        });
      });
    },
    // Saving must not reload the page under the one who is drawing. Later changes from elsewhere should
    hotUpdate: {
      order: 'post',
      handler({ file }) {
        return Date.now() - (savedAt.get(normalize(file)) ?? 0) < 2000 ? [] : undefined;
      },
    },
  };
}

export default defineConfig({
  plugins: [saveMaps()],
  server: {
    port: 5173,
    strictPort: true,
  },
  build: {
    target: 'es2022',
    rollupOptions: {
      input: {
        game: resolve(import.meta.dirname, 'index.html'),
        editor: resolve(import.meta.dirname, 'editor.html'),
      },
    },
  },
});
