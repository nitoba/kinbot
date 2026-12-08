import { enqueue } from '../engine';
import type { BaseState, Model, T } from '../types';
import { baseState } from './common';

export type ProvId = 'claude' | 'chatgpt' | 'gemini' | 'cursor' | 'opencode';
export const provIds: ProvId[] = ['claude', 'chatgpt', 'gemini', 'cursor', 'opencode'];
export type ProvStatus = 'checking' | 'connected' | 'needs' | 'install' | 'signing' | 'installing';
export type Host = 'curious' | 'happy' | 'celebrate' | 'thinking' | 'sad' | 'oops';
export type CrewMood = 'base' | 'cheer' | 'sad';

export interface Prov {
  status: ProvStatus;
  /** Installing: progress animates from `from` to `to` between t0 and t1 (sim ms). */
  prog: { from: number; to: number; t0: number; t1: number };
}

export type ConnectEv =
  | { t: 'prov'; id: ProvId; status: ProvStatus }
  | { t: 'busy'; id: ProvId; ms: number }
  | { t: 'done'; id: ProvId }
  | { t: 'say'; a: string; b: string; host: Host }
  | { t: 'cheer' }
  | { t: 'calm' }
  | { t: 'press'; id: string | null }
  | { t: 'pulse'; on: boolean }
  | { t: 'click'; id: ProvId }
  | { t: 'next' }
  | { t: 'back' }
  | { t: 'skip' };

export interface ConnectState extends BaseState<ConnectEv> {
  provs: Record<ProvId, Prov>;
  bubble: { key: number; a: string; b: string };
  host: Host;
  crew: CrewMood;
  hop: number;
  press: string | null;
  pulse: boolean;
  step: 2 | 3;
}

const idle = { from: 0, to: 0, t0: 0, t1: 0 };

function initial(t: T, instant: boolean): ConnectState {
  const provs = Object.fromEntries(provIds.map((id) => [id, { status: 'checking' as ProvStatus, prog: idle }])) as Record<ProvId, Prov>;
  return {
    ...baseState<ConnectEv>(instant),
    provs,
    bubble: { key: 0, a: t('cn.b.hello'), b: t('cn.b.hello2') },
    host: 'curious',
    crew: 'base',
    hop: 0,
    press: null,
    pulse: false,
    step: 2,
  };
}

export const connectedCount = (s: ConnectState) => provIds.filter((id) => s.provs[id].status === 'connected').length;
const lineFor: Record<ProvId, [string, string]> = {
  claude: ['cn.b.claude', 'cn.b.claude2'],
  chatgpt: ['cn.b.chatgpt', 'cn.b.chatgpt2'],
  gemini: ['cn.b.gemini', 'cn.b.gemini2'],
  cursor: ['cn.b.more', 'cn.b.more2'],
  opencode: ['cn.b.more', 'cn.b.more2'],
};

function say(s: ConnectState, a: string, b: string, host: Host): ConnectState {
  return { ...s, bubble: { key: s.bubble.key + 1, a, b }, host };
}

function reduce(s: ConnectState, ev: ConnectEv, t: T): ConnectState {
  switch (ev.t) {
    case 'prov':
      return { ...s, provs: { ...s.provs, [ev.id]: { status: ev.status, prog: idle } } };
    case 'busy': {
      const p = s.provs[ev.id];
      const installing = p.status === 'install';
      const now = s.now;
      const next: ConnectState = {
        ...s,
        provs: {
          ...s.provs,
          [ev.id]: {
            status: installing ? 'installing' : 'signing',
            prog: { from: installing ? 6 : 0, to: 100, t0: now, t1: now + (s.instant ? 0 : ev.ms) },
          },
        },
        liveUntil: Math.max(s.liveUntil, now + ev.ms + 80),
      };
      return enqueue(say(next, t('cn.b.busy'), t('cn.b.busy2'), 'thinking'), ev.ms, { t: 'done', id: ev.id });
    }
    case 'done': {
      const next: ConnectState = { ...s, provs: { ...s.provs, [ev.id]: { status: 'connected', prog: idle } }, hop: s.hop + 1, crew: 'cheer', pulse: false };
      const n = connectedCount(next);
      const [a, b] = lineFor[ev.id];
      const said = say(next, t(a), t(b), n >= 3 ? 'celebrate' : 'happy');
      return enqueue(said, 1700, { t: 'calm' });
    }
    case 'say':
      return say(s, ev.a, ev.b, ev.host);
    case 'cheer':
      return enqueue({ ...s, crew: 'cheer', hop: s.hop + 1 }, 1700, { t: 'calm' });
    case 'calm':
      return { ...s, crew: 'base', host: s.host === 'celebrate' || s.host === 'sad' || s.host === 'oops' ? 'happy' : s.host };
    case 'press':
      return { ...s, press: ev.id };
    case 'pulse':
      return { ...s, pulse: ev.on };
    case 'click': {
      const p = s.provs[ev.id];
      if (p.status !== 'needs' && p.status !== 'install') return s;
      let next: ConnectState = { ...s, nonce: s.nonce + 1 };
      next = enqueue({ ...next, press: ev.id }, 220, { t: 'press', id: null });
      return enqueue(next, 0, { t: 'busy', id: ev.id, ms: p.status === 'install' ? 2600 : 1800 });
    }
    case 'next':
      if (connectedCount(s) === 0) return s;
      return say({ ...s, step: 3, pulse: false, nonce: s.nonce + 1 }, t('cn.b.continue'), t('cn.b.continue2'), 'happy');
    case 'back':
      return say({ ...s, step: 2, nonce: s.nonce + 1 }, t('cn.b.back'), t('cn.b.back2'), 'curious');
    case 'skip':
      return enqueue(say({ ...s, crew: 'sad', nonce: s.nonce + 1 }, t('cn.b.skip'), t('cn.b.skip2'), 'sad'), 2200, { t: 'calm' });
  }
}

export const connectModel: Model<ConnectState, ConnectEv> = { init: initial, reduce };

/** Installing progress at a given sim time. */
export function progressAt(p: Prov, now: number): number {
  const { from, to, t0, t1 } = p.prog;
  if (t1 <= t0) return to;
  const k = Math.max(0, Math.min(1, (now - t0) / (t1 - t0)));
  return Math.round(from + (to - from) * k);
}
