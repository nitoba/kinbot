export type Locale = 'en' | 'pt-BR';
export type SceneId = 'home' | 'room' | 'connect';
export type Shape = 'sphere' | 'squircle' | 'hex' | 'drop' | 'tablet';

/** What a bot is doing, as the app words it. One value drives its face, badge and status line. */
export type Status = 'working' | 'thinking' | 'waiting' | 'done' | 'stuck' | 'ready' | 'asleep';

export type Mood = 'idle' | 'working' | 'thinking' | 'waiting' | 'done' | 'stuck' | 'sleeping';
export type BadgeKind = 'working' | 'waiting' | 'done' | 'stuck' | 'sleeping';

export interface BotDef {
  id: string;
  name: string;
  shape: Shape;
}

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

/** A message in a thread. The text is revealed word by word between `t0` and `t0 + words * speed`. */
export interface Msg {
  id: string;
  who: string;
  text: string;
  /** When the typing indicator showed up. */
  at: number;
  /** When the first word appears (end of typing). */
  t0: number;
  /** Milliseconds per word. 0 shows it all at once. */
  speed: number;
}

export interface ToolRun {
  id: string;
  label: string;
  doneLabel?: string | undefined;
  startedAt: number;
  doneAt?: number | undefined;
}
