// fork: the first-run guide's store (docs/design/ROUND-APP.md, R6; the model is shared/fork-onboarding.mts and the routes are
// server/fork-onboarding.mts). `loadOnboarding` reads the gateway's state; `onboard` applies an action to it at once with the same
// reducer the gateway runs, so every click answers in the same frame, and then reconciles with what the gateway says. Requests
// go out one at a time, so their answers come back in order; while some are out, a state the gateway broadcasts is ignored (the
// last answer comes after it and already includes it). Another tab or device reaches this store through `receiveOnboarding`,
// fed by the `onboarding` event of /api/events: "finished on another device" is that.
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
};

export const useOnboardingStore = create<Store>(() => ({ state: null, loaded: false, error: null, elsewhere: false }));

/** The page has told the person the guide ended elsewhere. */
export const acknowledgeElsewhere = () => useOnboardingStore.setState({ elsewhere: false });

let pending = 0;
let confirmed: OnboardingState | null = null;
let chain: Promise<unknown> = Promise.resolve();
let loading: Promise<void> | null = null;

const settle = (state: OnboardingState | null) => {
  confirmed = state;
  // A guide that is active again has no "finished elsewhere" left to say.
  useOnboardingStore.setState(
    state?.status === "active" ? { state, loaded: true, elsewhere: false } : { state, loaded: true },
  );
};

/** `GET /api/onboarding`. Callers that ask while it is on its way share it. A gateway without the route means no guide. */
export function loadOnboarding(): Promise<void> {
  loading ??= apiRequest<{ state: unknown }>("/api/onboarding", { cache: "no-store" })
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
  useOnboardingStore.setState({ state: optimistic, error: null });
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
      useOnboardingStore.setState({ error: sentence(cause) });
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
  const { state, loaded, error, elsewhere } = useOnboardingStore();
  useEffect(() => {
    if (!useOnboardingStore.getState().loaded) void loadOnboarding();
  }, []);
  return { state, loaded, error, elsewhere, onboard };
}

export function resetOnboardingForTest() {
  pending = 0;
  confirmed = null;
  chain = Promise.resolve();
  loading = null;
  useOnboardingStore.setState({ state: null, loaded: false, error: null, elsewhere: false });
}
