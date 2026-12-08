import type { BaseState, Msg } from '../types';

export function baseState<E>(instant: boolean): BaseState<E> {
  return { now: 0, queue: [], instant, liveUntil: 0, nonce: 0 };
}

export const words = (text: string): string[] => text.match(/\S+\s*/g) ?? [];

/** How many words of a message are visible at `now`, and whether the typing dots are still showing. */
export function reveal(msg: Msg, now: number): { text: string; typing: boolean; done: boolean } {
  const all = words(msg.text);
  if (now < msg.t0) return { text: '', typing: true, done: false };
  const n = msg.speed <= 0 ? all.length : Math.min(all.length, Math.floor((now - msg.t0) / msg.speed) + 1);
  return { text: all.slice(0, n).join(''), typing: false, done: n >= all.length };
}

/** Add a message that types for `typing` ms, then streams. Returns the message and when it finishes. */
export function makeMsg<S extends BaseState<unknown>>(
  s: S,
  seq: number,
  who: string,
  text: string,
  typing = 700,
  speed = 42,
): { msg: Msg; liveUntil: number } {
  const at = s.now;
  const t0 = s.instant ? at : at + typing;
  const sp = s.instant ? 0 : speed;
  const end = t0 + words(text).length * sp;
  return { msg: { id: `m${seq}`, who, text, at, t0, speed: sp }, liveUntil: Math.max(s.liveUntil, end + 60) };
}

/** A message that is already complete (history). */
export function oldMsg(seq: number, who: string, text: string): Msg {
  return { id: `h${seq}`, who, text, at: -1e9, t0: -1e9, speed: 0 };
}
