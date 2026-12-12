export type Locale = 'en' | 'pt-BR';
export type SceneId = 'connect';
export type Shape = 'sphere' | 'squircle' | 'hex' | 'drop' | 'tablet';

/** What a bot is doing, as the app words it. One value drives its face, badge and status line. */
export type Status = 'working' | 'thinking' | 'waiting' | 'done' | 'stuck' | 'ready' | 'asleep';

export type Mood = 'idle' | 'working' | 'thinking' | 'waiting' | 'done' | 'stuck' | 'sleeping';
export type BadgeKind = 'working' | 'waiting' | 'done' | 'stuck' | 'sleeping';

/** A timed script entry: `at` is simulated milliseconds since the scene started. */
export interface Timed<E> {
  at: number;
  ev: E;
}

export type T = (key: string, vars?: Record<string, string | number>) => string;

/** Fields every scene state carries so the engine can drive it. */
export interface BaseState<E> {
  /** Simulated clock, in ms. */
  now: number;
  /** Events scheduled by reactions (after a click, after a reply...), kept sorted by `at`. */
  queue: Timed<E>[];
  /** Skip every delay: reduced motion shows finished states at once. */
  instant: boolean;
  /** The sim time until which something still needs a per-frame tick (streaming text). */
  liveUntil: number;
  /** Incremented on every interaction so views can react (focus, scroll). */
  nonce: number;
}

export interface Model<S extends BaseState<E>, E> {
  init(t: T, instant: boolean): S;
  reduce(state: S, ev: E, t: T): S;
}
