/**
 * `npm test`: all Vitest files, then the Firebase tests on the emulators.
 * `npm test -- <files or options>`: only that Vitest run.
 * `npm run test:rules`: only the Firebase tests.
 */
import { spawnSync } from 'node:child_process';
import { delimiter, join } from 'node:path';

const JAVA_NEEDED = 21;
/** The prefix `demo-` keeps the Firebase tools away from every real project. */
const PROJECT = 'demo-masoi';
const VITEST = 'node_modules/vitest/vitest.mjs';
const FIREBASE = 'node_modules/firebase-tools/lib/bin/firebase.js';

const env = { ...process.env };
const pathKey = Object.keys(env).find((key) => key.toUpperCase() === 'PATH') ?? 'PATH';
// The Firebase tools look for `java` on the PATH only.
if (env.JAVA_HOME) env[pathKey] = [join(env.JAVA_HOME, 'bin'), env[pathKey]].join(delimiter);

function run(args) {
  return spawnSync(process.execPath, args, { stdio: 'inherit', env }).status ?? 1;
}

/** null when there is no Java. */
function javaVersion() {
  const { stdout, stderr, error } = spawnSync('java', ['-version'], { encoding: 'utf8', env });
  const version = error ? null : /version "(\d+)/.exec(stdout + stderr);
  return version && Number(version[1]);
}

/** `required`: missing Java is an error, not a skip. */
function runRules(required) {
  const java = javaVersion();
  if (java === null || java < JAVA_NEEDED) {
    const found = java === null ? 'no Java found' : `found Java ${java}`;
    console.warn(`\nSKIPPED: the Firebase rules tests did NOT run. They need Java ${JAVA_NEEDED} (${found}).`);
    console.warn('Set JAVA_HOME to a JDK 21 and run `npm run test:rules`.\n');
    return required ? 1 : 0;
  }
  const tests = `node ${VITEST} run --config vitest.rules.config.ts`;
  return run([FIREBASE, 'emulators:exec', '--only', 'auth,database', '--project', PROJECT, tests]);
}

const args = process.argv.slice(2);
if (args[0] === '--rules') process.exit(runRules(true));
// Only `tests/`: reports may contain test files of their own.
const status = run([VITEST, 'run', ...(args.length > 0 ? args : ['tests/'])]);
process.exit(status !== 0 || args.length > 0 ? status : runRules(false));
