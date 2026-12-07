// fork: the onboarding crew's reactions (docs/design/DESIGN.md, 2026-12-07; board "Crew reactions"): what each event does to the
// host and the bots, how long it lasts, what it returns to, and that the next event cancels the one that runs. The reducer is
// pure, so the clock is a number the test hands in.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  botForRow,
  CREW_SIZE,
  nextChange,
  reduceCrew,
  restCrew,
  restOf,
  startCrew,
  tickCrew,
  TIMING,
  viewOf,
  type CrewEvent,
} from "../src/lib/fork/crewReactions.ts";

const T = 10_000;
const rest = restOf("providers");
const fresh = () => startCrew(rest);
const view = (event: CrewEvent, after = 0) => viewOf(reduceCrew(fresh(), event, T), T + after);

test("at rest the faces are the step's own", () => {
  const at = viewOf(fresh(), T);
  assert.equal(at.host, "idle");
  assert.deepEqual(at.bots, Array(CREW_SIZE).fill("idle"));
  assert.equal(at.motion, null);
  assert.equal(at.reacting, null);
  assert.equal(at.bubble.title, "Now your AI account.");
});

test("arrive: Kinbot winks and the bots pop in one by one", () => {
  const at = view({ type: "arrive" });
  assert.equal(at.host, "wink");
  assert.equal(at.motion, "pop-in");
  assert.equal(TIMING.popStagger, 60);
  assert.equal(TIMING.arrive, 420);
  const end = TIMING.arrive + CREW_SIZE * TIMING.popStagger;
  assert.equal(viewOf(reduceCrew(fresh(), { type: "arrive" }, T), T + end - 1).reacting, "arrive");
  assert.equal(viewOf(reduceCrew(fresh(), { type: "arrive" }, T), T + end).reacting, null);
});

test("click: everyone blinks for 90 ms and keeps their faces", () => {
  const at = view({ type: "click" });
  assert.equal(at.motion, "blink");
  assert.equal(at.host, rest.host);
  assert.deepEqual(at.bots, rest.bots);
  assert.equal(view({ type: "click" }, TIMING.blink - 1).motion, "blink");
  assert.equal(view({ type: "click" }, TIMING.blink).motion, null);
});

test("hover-row: Kinbot is curious and the nearest bot leans", () => {
  const at = view({ type: "hover-row", row: 3 });
  assert.equal(at.host, "curious");
  assert.equal(at.motion, "lean");
  assert.equal(at.lean, 3);
  assert.equal(botForRow(-2), 0);
  assert.equal(botForRow(40), CREW_SIZE - 1);
});

test("typing: the bots listen", () => {
  const at = view({ type: "typing" });
  assert.deepEqual(at.bots, Array(CREW_SIZE).fill("listening"));
  assert.equal(at.host, "curious");
});

test("working: the host thinks, one bot works and the others look down; it lasts until the next event", () => {
  const at = view({ type: "working", bot: 1 }, 10 * 60_000);
  assert.equal(at.host, "thinking");
  assert.deepEqual(at.bots, ["thinking", "working", "thinking", "thinking", "thinking"]);
  assert.equal(at.reacting, "working");
  assert.equal(nextChange(reduceCrew(fresh(), { type: "working" }, T), T), null);
});

test("a flourish never takes the working pose away", () => {
  const working = reduceCrew(fresh(), { type: "working" }, T);
  for (const event of [{ type: "click" }, { type: "hover-row", row: 1 }, { type: "hover-skip" }] as CrewEvent[])
    assert.equal(reduceCrew(working, event, T + 5), working);
  // but a verdict does
  assert.equal(viewOf(reduceCrew(working, { type: "connected" }, T + 5), T + 6).host, "happy");
});

test("connected: the bots hop and Kinbot cheers, with the line it was given", () => {
  const bubble = { title: "Claude's in. Nice!", sub: "Add another, or keep going." };
  const at = view({ type: "connected", bubble });
  assert.equal(at.host, "happy");
  assert.equal(at.motion, "hop");
  assert.deepEqual(at.bots, Array(CREW_SIZE).fill("happy"));
  assert.deepEqual(at.bubble, bubble);
  assert.equal(TIMING.hop, 360);
});

test("failed: startled, then sad with an amber lamp, and the error line", () => {
  const first = view({ type: "failed" });
  assert.equal(first.host, "surprised");
  assert.equal(first.motion, "shake");
  const later = view({ type: "failed", bubble: { title: "Cursor didn't install.", sub: "Try again." } }, 500);
  assert.equal(later.host, "oops");
  assert.deepEqual(later.bots, Array(CREW_SIZE).fill("sad"));
  assert.equal(later.motion, null);
  assert.equal(later.bubble.title, "Cursor didn't install.");
});

test("skip: everyone droops for 1.2 s, then Kinbot says it is fine and they recover", () => {
  const droop = view({ type: "skip" }, TIMING.droop - 1);
  assert.equal(droop.motion, "droop");
  assert.equal(droop.host, "sad");
  assert.deepEqual(droop.bots, Array(CREW_SIZE).fill("sad"));
  assert.equal(droop.bubble.title, rest.bubble.title);
  const calm = view({ type: "skip", sub: "Your first bot will need one." }, TIMING.droop);
  assert.equal(calm.motion, null);
  assert.equal(calm.host, "idle");
  assert.equal(calm.bubble.title, "No problem. It'll be here.");
  assert.equal(calm.bubble.sub, "Your first bot will need one.");
});

test("hover-skip: the bots turn shy", () => {
  assert.deepEqual(view({ type: "hover-skip" }).bots, Array(CREW_SIZE).fill("shy"));
});

test("idle-timeout: drowsy, then asleep until something wakes the crew in 300 ms", () => {
  assert.equal(TIMING.idle, 60_000);
  assert.deepEqual(view({ type: "idle-timeout" }).bots, Array(CREW_SIZE).fill("drowsy"));
  const asleep = viewOf(reduceCrew(fresh(), { type: "idle-timeout" }, T), T + 3_000 + 1);
  assert.equal(asleep.host, "sleeping");
  assert.deepEqual(asleep.bots, Array(CREW_SIZE).fill("sleeping"));
  const dozing = reduceCrew(fresh(), { type: "idle-timeout" }, T);
  const woken = reduceCrew(dozing, { type: "wake" }, T + 9_000);
  assert.equal(viewOf(woken, T + 9_000).host, "curious");
  assert.equal(viewOf(woken, T + 9_000 + TIMING.wake).reacting, null);
  assert.equal(TIMING.wake, 300);
});

test("wake does nothing to a crew that isn't dozing", () => {
  const state = fresh();
  assert.equal(reduceCrew(state, { type: "wake" }, T), state);
  const happy = reduceCrew(state, { type: "connected" }, T);
  assert.equal(reduceCrew(happy, { type: "wake" }, T + 1), happy);
});

test("rest ends a reaction that had no end of its own", () => {
  const working = reduceCrew(fresh(), { type: "working" }, T);
  const calm = viewOf(reduceCrew(working, { type: "rest" }, T + 50), T + 50);
  assert.equal(calm.reacting, null);
  assert.equal(calm.host, rest.host);
});

test("finish: the whole crew celebrates in a wave, and it stays", () => {
  const at = view({ type: "finish" }, 60_000);
  assert.equal(at.host, "celebrate");
  assert.equal(at.motion, "wave");
  assert.deepEqual(at.bots, Array(CREW_SIZE).fill("happy"));
  assert.equal(TIMING.waveStagger, 80);
});

test("every reaction that has an end returns to the step's resting expression", () => {
  const events: CrewEvent[] = [
    { type: "arrive" },
    { type: "click" },
    { type: "hover-row", row: 2 },
    { type: "typing" },
    { type: "connected" },
    { type: "step-done" },
    { type: "failed" },
    { type: "skip" },
    { type: "hover-skip" },
    { type: "wake" },
  ];
  for (const event of events) {
    let state = reduceCrew(fresh(), event.type === "wake" ? { type: "idle-timeout" } : event, T);
    if (event.type === "wake") state = reduceCrew(state, event, T + 1);
    const ends = nextChange(state, T + 1);
    assert.ok(ends !== null, `${event.type} has an end`);
    // follow the beats to the last one
    let at = T + 1;
    for (let guard = 0; guard < 5 && state.reaction; guard++) {
      at = nextChange(state, at) ?? at;
      state = tickCrew(state, at);
    }
    assert.equal(state.reaction, null, `${event.type} ended`);
    assert.deepEqual(viewOf(state, at), { ...rest, motion: null, lean: null, seq: state.seq, reacting: null });
  }
});

test("the next event cancels the reaction that runs, and the same event again restarts its motion", () => {
  let state = reduceCrew(fresh(), { type: "failed" }, T);
  state = reduceCrew(state, { type: "connected" }, T + 100);
  const at = viewOf(state, T + 101);
  assert.equal(at.reacting, "connected");
  assert.equal(at.host, "happy");
  const seq = at.seq;
  state = reduceCrew(state, { type: "connected" }, T + 200);
  assert.equal(viewOf(state, T + 201).seq, seq + 1);
  // the failed beats of the cancelled reaction never come back
  assert.equal(viewOf(state, T + 450 + 100).host, "happy");
});

test("tick drops an ended reaction and leaves a running one alone", () => {
  const state = reduceCrew(fresh(), { type: "step-done" }, T);
  assert.equal(tickCrew(state, T + 1), state);
  assert.equal(tickCrew(state, T + 5_000).reaction, null);
  const calm = fresh();
  assert.equal(tickCrew(calm, T), calm);
});

test("a reaction that runs ends at the new resting pose when the step moves on", () => {
  let state = reduceCrew(fresh(), { type: "step-done" }, T);
  state = restCrew(state, restOf("bot"));
  assert.equal(viewOf(state, T + 10).host, "happy");
  assert.equal(viewOf(state, T + 5_000).bubble.title, restOf("bot").bubble.title);
});

test("each step rests with its own line, and the states of a step change it", () => {
  for (const step of ["t3", "providers", "bot", "app", "notify", "ready"] as const)
    assert.ok(restOf(step).bubble.title.length > 0, step);
  assert.equal(restOf("t3", { t3: "down" }).host, "surprised");
  assert.deepEqual(restOf("t3", { t3: "down" }).bots, Array(CREW_SIZE).fill("sleeping"));
  assert.equal(restOf("t3", { t3: "open" }).host, "happy");
  assert.equal(restOf("bot", { locked: true }).bubble.title, "No problem. It'll be here.");
  assert.equal(restOf("bot", { locked: true }).host, "sad");
  const ready = restOf("ready", { person: "Maria", bot: "Atlas" });
  assert.equal(ready.bubble.title, "You did it, Maria!");
  assert.equal(ready.bubble.sub, "Atlas just joined the crew.");
});
