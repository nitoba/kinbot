// fork: the clock behind the onboarding's crew (crewReactions.ts is the pure part). Each page makes one small external store: it
// holds the reducer's state, sets one timer for the next beat that ends, and one for the 60 s of no input after which the crew
// dozes. Any pointer move, press or key wakes it. `send` never waits for anything: the next event cancels the reaction that runs.
import { useEffect, useState, useSyncExternalStore } from "react";
import {
  nextChange,
  reduceCrew,
  restCrew,
  startCrew,
  tickCrew,
  TIMING,
  viewOf,
  type CrewEvent,
  type CrewPose,
  type CrewState,
  type CrewView,
} from "./crewReactions";

type Snapshot = { crew: CrewState; now: number };

function createClock(first: CrewPose) {
  let snapshot: Snapshot = { crew: startCrew(first), now: Date.now() };
  let key = JSON.stringify(first);
  const listeners = new Set<() => void>();
  let beat: ReturnType<typeof setTimeout> | undefined;
  let doze: ReturnType<typeof setTimeout> | undefined;
  // Set by the page's cleanup: a `send` that arrives after it (a late callback) must not arm a beat nobody will clear.
  let disposed = false;

  const publish = (crew: CrewState) => {
    if (disposed) return;
    snapshot = { crew, now: Date.now() };
    arm();
    for (const listener of listeners) listener();
  };
  function arm() {
    clearTimeout(beat);
    const at = nextChange(snapshot.crew, snapshot.now);
    if (at === null) return;
    beat = setTimeout(() => publish(tickCrew(snapshot.crew, Date.now())), Math.max(0, at - snapshot.now));
  }
  const send = (event: CrewEvent) => publish(reduceCrew(snapshot.crew, event, Date.now()));
  const sleepy = () => {
    clearTimeout(doze);
    doze = setTimeout(() => send({ type: "idle-timeout" }), TIMING.idle);
  };

  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    snapshot: () => snapshot,
    send,
    /** The resting pose follows the step and what it shows; a reaction that runs ends there. */
    rest(pose: CrewPose) {
      const next = JSON.stringify(pose);
      if (next === key) return;
      key = next;
      publish(restCrew(snapshot.crew, pose));
    },
    /** No input for a minute: the crew dozes. A move, a press or a key puts the timer back and wakes them. */
    run() {
      disposed = false; // a dev build runs an effect, cleans it up and runs it again
      const touched = () => {
        if (snapshot.crew.reaction?.type === "idle-timeout") send({ type: "wake" });
        sleepy();
      };
      sleepy();
      const events = ["pointermove", "pointerdown", "keydown"] as const;
      for (const name of events) window.addEventListener(name, touched, { passive: true });
      return () => {
        disposed = true;
        clearTimeout(doze);
        clearTimeout(beat);
        for (const name of events) window.removeEventListener(name, touched);
      };
    },
  };
}

export function useCrew(rest: CrewPose): { view: CrewView; send: (event: CrewEvent) => void } {
  const [clock] = useState(() => createClock(rest));
  const { crew, now } = useSyncExternalStore(clock.subscribe, clock.snapshot);
  // `run` first: a dev build runs the effects, cleans them up and runs them again, and `run` is what brings the clock back.
  useEffect(() => clock.run(), [clock]);
  useEffect(() => clock.rest(rest), [clock, rest]);
  return { view: viewOf(crew, now), send: clock.send };
}
