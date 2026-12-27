import react from '@vitejs/plugin-react';
import { loadEnv } from 'vite';
import type { Plugin } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';
import { defineConfig } from 'vitest/config';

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
          const chunks: Uint8Array[] = [];
          for await (const chunk of incoming) chunks.push(chunk as Uint8Array);
          const { createHandler } = (await server.ssrLoadModule('/server/handler.ts')) as typeof import('./server/handler');
          const response = await createHandler(env)(
            new Request('http://localhost/api/room', {
              method: 'POST',
              headers: { Authorization: incoming.headers.authorization ?? '' },
              body: await new Blob(chunks as BlobPart[]).text(),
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

export default defineConfig(({ mode }) => ({
  // Tests must not depend on the keys of the developer.
  envDir: mode === 'test' ? (false as const) : undefined,
  plugins: [
    react(),
    devApi(mode),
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
        background_color: '#0f1117',
        theme_color: '#0f1117',
        icons: [{ src: 'icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' }],
      },
    }),
  ],
}));
