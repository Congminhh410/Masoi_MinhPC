import react from '@vitejs/plugin-react';
import { loadEnv } from 'vite';
import type { Connect, Plugin } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';
import { configDefaults, defineConfig } from 'vitest/config';

async function readBody(incoming: Connect.IncomingMessage): Promise<string> {
  const chunks: Uint8Array[] = [];
  for await (const chunk of incoming) chunks.push(chunk as Uint8Array);
  return new Blob(chunks as BlobPart[]).text();
}

/** Serves `/api/room` during `npm run dev`, with the same code as the Vercel function. */
function devApi(mode: string): Plugin {
  return {
    name: 'dev-api',
    configureServer(server) {
      const env = loadEnv(mode, server.config.root, ['VITE_FIREBASE_', 'FIREBASE_']);
      server.middlewares.use('/api/room', async (incoming, outgoing, next) => {
        if (incoming.method !== 'POST') {
          outgoing.writeHead(405).end();
          return;
        }
        try {
          const { createHandler } = (await server.ssrLoadModule('/server/handler.ts')) as typeof import('./server/handler');
          const response = await createHandler(env)(
            new Request('http://localhost/api/room', {
              method: 'POST',
              headers: { Authorization: incoming.headers.authorization ?? '' },
              body: await readBody(incoming),
            }),
          );
          outgoing.writeHead(response.status, Object.fromEntries(response.headers));
          outgoing.end(await response.text());
        } catch (error) {
          next(error);
        }
      });
    },
  };
}

/** Rooms in the memory of the dev server, for `npm run dev:room`. Needs no Firebase and is never part of a build. */
function devRoomApi(): Plugin {
  return {
    name: 'dev-room-api',
    configureServer(server) {
      const load = async () => {
        const { createDevRoom } = (await server.ssrLoadModule('/server/devRoom.ts')) as typeof import('./server/devRoom');
        return createDevRoom();
      };
      // One for the life of the server: it holds the rooms.
      let shared: ReturnType<typeof load> | undefined;
      server.middlewares.use('/api/dev-room', async (incoming, outgoing, next) => {
        try {
          const { post, watch } = await (shared ??= load());
          if (incoming.method === 'POST') {
            const { uid, request, role } = JSON.parse(await readBody(incoming)) as Record<string, unknown>;
            const reply = await post(String(uid), request, role);
            outgoing.writeHead(200, { 'Content-Type': 'application/json' });
            outgoing.end(JSON.stringify(reply));
            return;
          }
          const query = new URL(incoming.url ?? '', 'http://localhost').searchParams;
          outgoing.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
          const stop = watch(query.get('uid') ?? '', query.get('code') ?? '', (update) => {
            outgoing.write(`data: ${JSON.stringify(update)}\n\n`);
          });
          outgoing.on('close', stop);
        } catch (error) {
          next(error);
        }
      });
    },
  };
}

/** `YYYYMMDD-HHMMSS` in UTC. */
const buildStamp = () => new Date().toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-');

/** Tells open apps which version is deployed. The service worker must not keep it. */
function versionFile(version: string): Plugin {
  return {
    name: 'version-file',
    apply: 'build',
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'version.json', source: JSON.stringify({ version }) });
    },
  };
}

export default defineConfig(({ mode, command }) => {
  const version = command === 'build' ? buildStamp() : 'dev';
  return {
    define: { __APP_VERSION__: JSON.stringify(version) },
    // Tests and the local playtest must not depend on the keys of the developer.
    envDir: mode === 'test' || mode === 'devroom' ? (false as const) : undefined,
    // Those need the Firebase emulators, see `vitest.rules.config.ts`.
    test: { exclude: [...configDefaults.exclude, 'tests/rules/**'] },
    plugins: [
      react(),
      versionFile(version),
      mode === 'devroom' ? devRoomApi() : devApi(mode),
      VitePWA({
        registerType: 'prompt',
        injectRegister: false,
        workbox: { globPatterns: ['**/*.{js,css,html,svg}'], navigateFallbackDenylist: [/^\/api\//] },
        manifest: {
          id: '/',
          name: 'Ma Sói',
          short_name: 'Ma Sói',
          description: 'Chơi Ma Sói trên điện thoại, không cần Quản trò.',
          lang: 'vi',
          start_url: '/',
          display: 'standalone',
          background_color: '#090d16',
          theme_color: '#090d16',
          icons: [{ src: 'icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' }],
        },
      }),
    ],
  };
});
