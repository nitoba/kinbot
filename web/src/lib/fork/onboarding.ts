// fork: the first-run guide's store (docs/design/ROUND-APP.md, R6; the model is shared/fork-onboarding.mts and the routes are
// server/fork-onboarding.mts). `loadOnboarding` reads the gateway's state; `onboard` applies an action to it at once with the same
// reducer the gateway runs, so every click answers in the same frame, and then reconciles with what the gateway says. Requests
// go out one at a time, so their answers come back in order; while some are out, a state the gateway broadcasts is ignored (the
// last answer comes after it and already includes it). Another tab or device reaches this store through `receiveOnboarding`,
// fed by the `onboarding` event of /api/events: "finished on another device" is that. Nothing here may keep the app waiting: the
// read gives up after `ONBOARDING_TIMEOUT_MS`, and a gateway that can't save a pause, a finish or a dismiss doesn't undo it for
// this session (`hold`).
import { useEffect } from "react";
import { create } from "zustand";
import {
  applyOnboarding,
  parseState,
  type OnboardingAction,
  type OnboardingState,
} from "../../../../shared/fork-onboarding.mts";
import { apiRequest } from "../api";

type Store = {
  /** Null until the gateway has answered, and for a gateway that has no guide (an older one). */
  state: OnboardingState | null;
  /** The gateway has answered or failed: the page stops waiting. */
  loaded: boolean;
  /** The last action the gateway didn't take, in words; cleared by the next one. */
  error: string | null;
  /** Another device finished the guide while this page was showing it: the page says so before it leaves. */
  elsewhere: boolean;
  /** A small, non-blocking line for something the gateway couldn't save that the page kept anyway. */
  note: string | null;
  /** The person left the guide for this session ("Open Kinbot" after the guide itself broke); nothing is saved. */
  bypassed: boolean;
};

const blank = (): Store => ({ state: null, loaded: false, error: null, elsewhere: false, note: null, bypassed: false });
export const useOnboardingStore = create<Store>(blank);

/** The page has told the person the guide ended elsewhere. */
export const acknowledgeElsewhere = () => useOnboardingStore.setState({ elsewhere: false });
export const dismissNote = () => useOnboardingStore.setState({ note: null });
/** Opens the app in place of a guide that can't be drawn, for this session only: the gateway keeps the guide where it was. */
export const bypassGuide = () => useOnboardingStore.setState({ bypassed: true });

/** How long the read waits for the gateway: a phone with Tailscale off would otherwise wait for the TCP timeout. */
export const ONBOARDING_TIMEOUT_MS = 6_000;
const HELD_NOTE = "Couldn't save that on this computer. It stays as you left it until you close this window.";
/** What can't be undone by a gateway that fails to save: leaving the guide for now, finishing it, and dismissing it. */
const HELD_OPS: ReadonlySet<OnboardingAction["op"]> = new Set(["pause", "finish", "dismiss"]);

let pending = 0;
let confirmed: OnboardingState | null = null;
let chain: Promise<unknown> = Promise.resolve();
let loading: Promise<void> | null = null;
/**
 * A pause, finish or dismiss the gateway didn't save (its disk is full, the request failed): the page keeps it for the session,
 * because bouncing back into the guide the person just left is worse than not remembering it. `base` is what the gateway held
 * then; a state it holds from after that (another device acted) wins.
 */
let hold: { state: OnboardingState; base: number } | null = null;

const shown = (state: OnboardingState | null) => {
  if (hold && state && state.updatedAt <= hold.base) return hold.state;
  hold = null;
  return state;
};

const settle = (gateway: OnboardingState | null) => {
  confirmed = gateway;
  const state = shown(gateway);
  // A guide that is active again has no "finished elsewhere" left to say.
  useOnboardingStore.setState(
    state?.status === "active" ? { state, loaded: true, elsewhere: false } : { state, loaded: true },
  );
};

/**
 * `GET /api/onboarding`. Callers that ask while it is on its way share it. A gateway without the route means no guide, and so
 * does one that doesn't answer in time.
 */
export function loadOnboarding(timeoutMs = ONBOARDING_TIMEOUT_MS): Promise<void> {
  loading ??= apiRequest<{ state: unknown }>("/api/onboarding", {
    cache: "no-store",
    signal: AbortSignal.timeout(timeoutMs),
  })
    .then(({ state }) => {
      const parsed = parseState(state);
      if (pending > 0) return;
      // A read sent before an action that was answered after it is older than what the page holds: it moves nothing back.
      if (parsed.ok && confirmed && parsed.value.updatedAt < confirmed.updatedAt) return;
      settle(parsed.ok ? parsed.value : null);
    })
    .catch(() => {
      if (!useOnboardingStore.getState().loaded) settle(null);
    })
    .finally(() => {
      loading = null;
    });
  return loading;
}

/** What the gateway broadcast: ignored while this page has an action out, and when it is older than what the page knows. */
export function receiveOnboarding(input: unknown) {
  const parsed = parseState(input);
  if (!parsed.ok || pending > 0) return;
  if (confirmed && parsed.value.updatedAt < confirmed.updatedAt) return;
  const was = useOnboardingStore.getState().state;
  // What this page didn't do itself: a guide it shows as active that is done now was finished on another device.
  if (was?.status === "active" && parsed.value.status === "done") useOnboardingStore.setState({ elsewhere: true });
  settle(parsed.value);
}

const sentence = (cause: unknown) =>
  cause instanceof Error && cause.message ? cause.message : "Couldn't save that. Try again.";

/**
 * Applies the action here at once and sends it. When the gateway refuses it (or can't be reached) the page goes back to what the
 * gateway holds. Resolves when the gateway has answered.
 */
export function onboard(action: OnboardingAction): Promise<void> {
  const before = useOnboardingStore.getState().state;
  if (!before) return Promise.resolve();
  const optimistic = applyOnboarding(before, action, Date.now());
  pending += 1;
  hold = null; // the person acted again: what they do now builds on what they see
  useOnboardingStore.setState({ state: optimistic, error: null, note: null });
  const sent = chain
    .then(() => apiRequest<{ state: unknown }>("/api/onboarding", { method: "POST", body: JSON.stringify(action) }))
    .then(({ state }) => {
      const parsed = parseState(state);
      if (parsed.ok) confirmed = parsed.value;
      pending -= 1;
      if (pending === 0 && confirmed) settle(confirmed);
    })
    .catch((cause) => {
      pending -= 1;
      const held = HELD_OPS.has(action.op) && optimistic !== before;
      if (held) hold = { state: optimistic, base: confirmed?.updatedAt ?? 0 };
      useOnboardingStore.setState({ error: sentence(cause), note: held ? HELD_NOTE : null });
      if (pending === 0) {
        if (confirmed) settle(confirmed);
        void loadOnboarding();
      }
    });
  chain = sent;
  return sent;
}

/** The guide for a component: its state, whether the gateway has answered, and the way to act. Loads once. */
export function useOnboarding() {
  const { state, loaded, error, elsewhere, note, bypassed } = useOnboardingStore();
  useEffect(() => {
    if (!useOnboardingStore.getState().loaded) void loadOnboarding();
  }, []);
  return { state, loaded, error, elsewhere, note, bypassed, onboard };
}

export function resetOnboardingForTest() {
  pending = 0;
  confirmed = null;
  chain = Promise.resolve();
  loading = null;
  hold = null;
  useOnboardingStore.setState(blank());
}
