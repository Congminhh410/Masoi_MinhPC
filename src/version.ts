import { T } from './ui/text';

/** Build time, the same as in `/version.json` of that build. `dev`: not from a build. */
export const APP_VERSION: string = __APP_VERSION__;

export function versionText(version: string): string {
  const parts = /^(\d{4})(\d{2})(\d{2})-(\d{6})$/.exec(version);
  return parts ? `${parts[1]}.${parts[2]}.${parts[3]} · ${parts[4]}` : T.update.dev;
}
