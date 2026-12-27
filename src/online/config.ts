/** Public Firebase web config, not a secret. */
export interface OnlineConfig {
  apiKey: string;
  authDomain: string;
  projectId: string;
  appId: string;
  databaseURL: string;
}

/** null when any value is missing: the app then offers Pass & Play only. */
export function onlineConfig(): OnlineConfig | null {
  // Vite only replaces the full text `import.meta.env.NAME`: no destructuring here.
  const config = {
    apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
    authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
    projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
    appId: import.meta.env.VITE_FIREBASE_APP_ID,
    databaseURL: import.meta.env.VITE_FIREBASE_DATABASE_URL,
  };
  return Object.values(config).every(Boolean) ? (config as OnlineConfig) : null;
}
