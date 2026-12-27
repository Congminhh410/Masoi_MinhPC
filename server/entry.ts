import { createHandler } from './handler';

/** The only part of Node that is used, so the Node types stay out of the browser code. */
declare const process: { env: Record<string, string | undefined> };

/** Vercel function `POST /api/room`. Bundled into `api/room.js` by `npm run build`. */
export const POST = createHandler({
  VITE_FIREBASE_DATABASE_URL: process.env.VITE_FIREBASE_DATABASE_URL,
  FIREBASE_SERVICE_ACCOUNT: process.env.FIREBASE_SERVICE_ACCOUNT,
});
