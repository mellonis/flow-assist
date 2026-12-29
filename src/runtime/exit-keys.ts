// Ctrl+C, Ctrl+D and Ctrl+Z take a second press (pure; the App owns the state).
//
// flowtty hands these three to the app before the terminal backend acts on them —
// Ctrl+C / Ctrl+D exit and Ctrl+Z suspends unless a handler consumes the key. One
// accidental press would otherwise end the app in the middle of an answer, or stop it
// with a request in flight. So the first press ARMS (and is consumed), and says so; the same
// key again within `ARM_MS` does what the key means; any other key disarms.
//
// `armStep` is the rule itself, over any key string and any window: a screen whose own
// key wants two presses (the session picker's `^x`) arms through the same call.

import { keyGlyph } from '../playback/keys.js';

export type ArmKey = 'c' | 'd' | 'z';
// `key` is whatever name the screen arms by — the exit keys' own letter, or a chord
// spelled out (`ctrl+x`), so another screen's two-press key shares the rule.
export type Arm = { key: string; at: number } | null;

// How long an armed key waits for its second press.
export const ARM_MS = 2000;

// The key as one of the three, or null. Alt or Shift held with it is another key.
export function armKeyOf(key: { name?: string; ctrl?: unknown; meta?: unknown; shift?: unknown }): ArmKey | null {
  if (!key.ctrl || key.meta || key.shift) return null;
  return key.name === 'c' || key.name === 'd' || key.name === 'z' ? key.name : null;
}

// One press of an arm key: arm it, or — the same key again inside the window — fire.
// `ms` defaults to `ARM_MS`; a screen with its own window passes it.
export function armStep(arm: Arm, key: string, now: number, ms = ARM_MS): { arm: Arm; fire: boolean } {
  if (arm && arm.key === key && now - arm.at < ms) return { arm: null, fire: true };
  return { arm: { key, at: now }, fire: false };
}

// What the status line says while a key is armed: `^c again to exit`.
export function armHint(arm: Arm): string {
  if (!arm) return '';
  return `${keyGlyph({ name: arm.key, ctrl: true })} again to ${arm.key === 'z' ? 'suspend' : 'exit'}`;
}
