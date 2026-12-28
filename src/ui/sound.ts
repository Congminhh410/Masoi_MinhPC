import { useEffect } from 'react';

/** Only what the whole table learns at the same moment. A cue for a private event would give a player away. */
export type Cue = 'stamp' | 'verdict' | 'end';

const KEY = 'ma-soi.sound';
/** In hertz, one after another. */
const NOTES: Record<Cue, number[]> = { stamp: [90, 60], verdict: [220, 165], end: [262, 330, 392] };
const NOTE_GAP_S = 0.14;
const NOTE_LENGTH_S = 0.3;

function load(): boolean {
  try {
    return localStorage.getItem(KEY) === 'on';
  } catch {
    return false;
  }
}

let on = load();
let audio: AudioContext | undefined;

export const isSoundOn = (): boolean => on;

export function setSound(value: boolean): void {
  on = value;
  try {
    localStorage.setItem(KEY, value ? 'on' : 'off');
  } catch {
    // Storage may be blocked. The choice lasts until the app is closed.
  }
}

/** Sound and vibration are extras: a device without them, or one that refuses, stays silent. */
export function cue(kind: Cue): void {
  if (!on) return;
  try {
    audio ??= new AudioContext();
    const { currentTime, destination } = audio;
    // Refused until the first tap on the page.
    audio.resume().catch(() => undefined);
    for (const [i, frequency] of NOTES[kind].entries()) {
      const tone = audio.createOscillator();
      const volume = audio.createGain();
      const start = currentTime + i * NOTE_GAP_S;
      tone.frequency.value = frequency;
      volume.gain.setValueAtTime(0.25, start);
      volume.gain.exponentialRampToValueAtTime(0.001, start + NOTE_LENGTH_S);
      tone.connect(volume).connect(destination);
      tone.start(start);
      tone.stop(start + NOTE_LENGTH_S);
    }
  } catch {
    // See above.
  }
  try {
    navigator.vibrate?.(kind === 'stamp' ? [60, 40, 90] : 40);
  } catch {
    // See above.
  }
}

/** Plays when the screen opens, and again whenever `run` changes. */
export function useCue(kind: Cue | null, run = 0): void {
  useEffect(() => {
    if (kind) cue(kind);
  }, [kind, run]);
}
