import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react';
import type { BaseState, Model, SceneId, T, Timed } from './types';

/**
 * The engine: a deterministic state machine driven by a timed script.
 *
 *  - The script is plain data: `{ at, ev }` entries. No timers per event, no network, no randomness.
 *  - One requestAnimationFrame loop advances a simulated clock and applies the events that came due.
 *  - Reactions (a reply after you type, a bot resuming after you approve) go into `state.queue` and
 *    are drained by the same loop, so they obey the same pause, resume and seek rules.
 *  - `seek(ms)` rebuilds the state from scratch by replaying the script up to `ms`.
 */

type Action<E> =
  | { k: 'ev'; ev: E; now: number }
  | { k: 'advance'; now: number; evs: Timed<E>[] }
  | { k: 'seek'; now: number; evs: Timed<E>[] }
  | { k: 'reset'; instant: boolean };

type EvOf<S> = S extends BaseState<infer E> ? E : never;

/** Schedule a reaction `ms` after the current sim time (at once when motion is reduced). */
export function enqueue<S extends BaseState<any>>(s: S, ms: number, ev: EvOf<S>): S {
  const at = s.now + (s.instant ? 0 : ms);
  const queue = [...s.queue, { at, ev }].sort((a, b) => a.at - b.at);
  return { ...s, queue };
}

function run<S extends BaseState<E>, E>(model: Model<S, E>, t: T, start: S, target: number, evs: Timed<E>[]): S {
  let s = start;
  let i = 0;
  let guard = 0;
  // Merge the script events and the queued reactions in time order.
  while (guard++ < 400) {
    const nextScript = i < evs.length ? evs[i]! : undefined;
    const nextQueue = s.queue[0];
    const scriptFirst = nextScript && (!nextQueue || nextScript.at <= nextQueue.at);
    if (scriptFirst && nextScript && nextScript.at <= target) {
      s = model.reduce({ ...s, now: Math.max(s.now, nextScript.at) }, nextScript.ev, t);
      i += 1;
    } else if (nextQueue && nextQueue.at <= target) {
      s = model.reduce({ ...s, now: Math.max(s.now, nextQueue.at), queue: s.queue.slice(1) }, nextQueue.ev, t);
    } else {
      break;
    }
  }
  return { ...s, now: Math.max(s.now, target) };
}

function makeReducer<S extends BaseState<E>, E>(model: Model<S, E>, t: T) {
  return (s: S, a: Action<E>): S => {
    switch (a.k) {
      case 'ev': {
        // Reactions queued at the current time (instant mode) drain right away.
        const next = model.reduce({ ...s, now: Math.max(s.now, a.now) }, a.ev, t);
        return run(model, t, next, Math.max(next.now, a.now), []);
      }
      case 'advance':
        return run(model, t, s, a.now, a.evs);
      case 'seek': {
        const fresh = model.init(t, false);
        return run(model, t, fresh, a.now, a.evs);
      }
      case 'reset':
        return model.init(t, a.instant);
    }
  };
}

export interface EngineOptions<S extends BaseState<E>, E> {
  scene: SceneId;
  model: Model<S, E>;
  script: Timed<E>[];
  /** When the last scripted event has played, the scene holds this long (ms) before looping. */
  duration: number;
  hold: number;
  t: T;
  playing: boolean;
  reduced: boolean;
  /** Dev only: freeze the scene at this simulated time. */
  frozenAt?: number | null;
}

export interface Engine<S, E> {
  state: S;
  /** Send an interaction. Stamps it with the real simulated clock. */
  send(ev: E): void;
  /** Tell the loop a person is using the scene, so it does not restart under their hands. */
  engage(): void;
  fading: boolean;
}

const ENGAGED_MS = 9000;

export function useEngine<S extends BaseState<E>, E>(opts: EngineOptions<S, E>): Engine<S, E> {
  const { scene, model, duration, hold, t, playing, reduced, frozenAt } = opts;
  const script = useMemo(() => [...opts.script].sort((a, b) => a.at - b.at), [opts.script]);
  const reducer = useMemo(() => makeReducer(model, t), [model, t]);
  const [state, dispatch] = useReducer(reducer, undefined, () => model.init(t, false));
  const [fading, setFading] = useState(false);

  const stateRef = useRef(state);
  stateRef.current = state;
  const clock = useRef({ t: 0, idx: 0 });
  const engagedAt = useRef(-Infinity);
  const restartAt = useRef(0);
  const scriptRef = useRef(script);
  scriptRef.current = script;

  const seek = useCallback(
    (ms: number) => {
      const evs = scriptRef.current.filter((e) => e.at <= ms);
      clock.current.t = ms;
      clock.current.idx = evs.length;
      dispatch({ k: 'seek', now: ms, evs });
    },
    [],
  );

  // Reduced motion shows the finished scene at once; leaving it restarts the scene from the top.
  const reducedOnce = useRef<boolean | null>(null);
  useLayoutEffect(() => {
    if (reducedOnce.current === reduced) return;
    reducedOnce.current = reduced;
    if (reduced) {
      const evs = scriptRef.current;
      clock.current.t = duration;
      clock.current.idx = evs.length;
      // Replay with `instant` on, then leave a long tail so every stream counts as finished.
      dispatch({ k: 'reset', instant: true });
      dispatch({ k: 'advance', now: duration + 600000, evs });
    } else if (frozenAt == null) {
      clock.current.t = 0;
      clock.current.idx = 0;
      dispatch({ k: 'reset', instant: false });
    }
  }, [reduced, duration, frozenAt]);

  useLayoutEffect(() => {
    if (frozenAt != null && !reduced) seek(frozenAt);
  }, [frozenAt, reduced, seek]);

  const send = useCallback((ev: E) => {
    engagedAt.current = performance.now();
    dispatch({ k: 'ev', ev, now: clock.current.t });
  }, []);
  const engage = useCallback(() => {
    engagedAt.current = performance.now();
  }, []);

  useEffect(() => {
    if (!playing || reduced || frozenAt != null) return;
    let raf = 0;
    let prev = performance.now();
    let lastTick = 0;
    const frame = (ts: number) => {
      raf = requestAnimationFrame(frame);
      const dt = Math.min(ts - prev, 80);
      prev = ts;
      const c = clock.current;

      if (restartAt.current) {
        if (ts >= restartAt.current) {
          restartAt.current = 0;
          c.t = 0;
          c.idx = 0;
          dispatch({ k: 'reset', instant: false });
          setFading(false);
        }
        return;
      }

      c.t += dt;
      const sc = scriptRef.current;
      const evs: Timed<E>[] = [];
      while (c.idx < sc.length && sc[c.idx]!.at <= c.t) evs.push(sc[c.idx++]!);
      const s = stateRef.current;
      const queueDue = s.queue.length > 0 && s.queue[0]!.at <= c.t;
      const live = c.t < s.liveUntil;
      if (evs.length > 0 || queueDue || (live && ts - lastTick > 32)) {
        lastTick = ts;
        dispatch({ k: 'advance', now: c.t, evs });
      }

      if (c.t >= duration + hold && s.queue.length === 0 && c.t >= s.liveUntil && ts - engagedAt.current > ENGAGED_MS) {
        setFading(true);
        restartAt.current = ts + 380;
      }
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [playing, reduced, frozenAt, duration, hold]);

  // Dev hook: window.__sim.<scene>.seek(ms) to screenshot a deterministic moment.
  useEffect(() => {
    if (!import.meta.env.DEV) return;
    const w = window as unknown as { __sim?: Record<string, unknown> };
    w.__sim ??= {};
    const api = {
      seek,
      state: () => stateRef.current,
      duration,
      clock: () => clock.current.t,
    };
    w.__sim[scene] = api;
    return () => {
      if (w.__sim && w.__sim[scene] === api) delete w.__sim[scene];
    };
  }, [scene, seek, duration]);

  return { state, send, engage, fading };
}
