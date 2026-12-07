// fork: the app's client for the gateway's providers API and the store that holds its answer (docs/design/ROUND-APP.md,
// R3; the routes are FORK.md "Providers API"). One list, `useProviders`, fed by `GET /api/providers` and kept live by the
// SSE at `/api/providers/events` while something on screen watches it (`useWatchProviders`). A task's own events replace
// that provider's `task`; the `providers` event (on connect and when a task succeeded) replaces the list, and when it says
// something new about who can run, whoever registered with `onProvidersChanged` re-reads T3's models.
import { useEffect } from "react";
import { create } from "zustand";
import { apiRequest } from "../api";
import {
  keepRunning,
  sameStates,
  withTask,
  type ProviderEvent,
  type ProviderInfo,
  type ProviderTask,
} from "./providersModel";

type Store = {
  /** Null until the gateway has answered once: nothing is hidden from a picker before that. */
  list: ProviderInfo[] | null;
  /** The last reason the list couldn't be read; cleared by the next answer. */
  error: string | null;
  /** The task a request has asked the gateway for and not heard back on, by provider: the dialog says "starting". */
  asking: Record<string, "install" | "sign-in" | undefined>;
};

export const useProviders = create<Store>(() => ({ list: null, error: null, asking: {} }));

export const providerStates = () => useProviders.getState().list;

// ---------- reading ----------

let changed: (() => void) | null = null;
/** Called when the list says something new about who can run (signed in, installed, turned on). One listener. */
export function onProvidersChanged(listener: (() => void) | null) {
  changed = listener;
}

/** Puts a whole list in the store. Returns whether it changed who can run. */
export function setProviders(fresh: ProviderInfo[]) {
  const before = useProviders.getState().list;
  const list = keepRunning(fresh, before);
  useProviders.setState({ list, error: null });
  if (before && !sameStates(before, list)) changed?.();
}

/** How many task events each provider has had: a request's own answer is older than any event that came while it was out. */
const heard = new Map<string, number>();

/** The gateway's answer to one task's change. */
export function receive(event: ProviderEvent) {
  if (event.type === "providers") return setProviders(event.providers);
  heard.set(event.id, (heard.get(event.id) ?? 0) + 1);
  useProviders.setState((state) => ({ list: withTask(state.list, event.id, event.task) }));
  // The list says what is true now: ask for it as soon as a task succeeded, in case the event for it is late.
  if (event.task?.phase === "succeeded") void loadProviderStates();
}

let loading: Promise<void> | null = null;
/** `GET /api/providers`. Callers that ask while it is on its way share it. */
export function loadProviderStates(): Promise<void> {
  loading ??= apiRequest<{ providers: ProviderInfo[] }>("/api/providers")
    .then(
      ({ providers }) => setProviders(providers),
      (cause) =>
        useProviders.setState({ error: cause instanceof Error ? cause.message : "Couldn't read the providers." }),
    )
    .finally(() => {
      loading = null;
    });
  return loading;
}

// ---------- the live stream ----------

let source: EventSource | null = null;
let watchers = 0;

const parse = (event: Event) => {
  try {
    return JSON.parse((event as MessageEvent).data);
  } catch {
    return null;
  }
};

function open() {
  if (source || typeof EventSource === "undefined") return;
  const stream = new EventSource("/api/providers/events");
  source = stream;
  stream.addEventListener("providers", (event) => {
    const data = parse(event);
    if (Array.isArray(data?.providers)) receive({ type: "providers", providers: data.providers });
  });
  stream.addEventListener("task", (event) => {
    const data = parse(event);
    if (typeof data?.id === "string") receive({ type: "task", id: data.id, task: data.task ?? null });
  });
  // The browser reconnects by itself and the gateway sends the whole list again on every connection.
}

/** Opens the stream for as long as something on screen needs it, and reads the list once now. Returns the way back. */
export function watchProviders(): () => void {
  watchers++;
  open();
  void loadProviderStates();
  let done = false;
  return () => {
    if (done) return;
    done = true;
    if (--watchers > 0) return;
    source?.close();
    source = null;
  };
}

/** Keeps the list live while the calling component is mounted. */
export function useWatchProviders() {
  useEffect(() => watchProviders(), []);
}

// ---------- doing ----------

const path = (id: string, rest: string) => `/api/providers/${encodeURIComponent(id)}/${rest}`;

function keep(id: string, task: ProviderTask | null) {
  useProviders.setState((state) => ({ list: withTask(state.list, id, task) }));
  return task;
}

/**
 * Runs a request that answers with the task and keeps that answer, unless the stream said something about the task while
 * it was out: the CLI can re-prompt (a refused code) before the reply to the code reaches the page, and the reply would
 * put the older state back over the newer one.
 */
async function act(id: string, request: () => Promise<{ task: ProviderTask | null }>) {
  const before = heard.get(id) ?? 0;
  const { task } = await request();
  return (heard.get(id) ?? 0) === before
    ? keep(id, task)
    : (useProviders.getState().list?.find((p) => p.id === id)?.task ?? null);
}

function asking(id: string, kind: "install" | "sign-in" | undefined) {
  useProviders.setState((state) => ({ asking: { ...state.asking, [id]: kind } }));
}

/** Starts (or returns) the install. A failure rejects with the gateway's sentence. */
export async function startInstall(id: string) {
  asking(id, "install");
  try {
    return await act(id, () => apiRequest<{ task: ProviderTask }>(path(id, "install"), { method: "POST" }));
  } finally {
    asking(id, undefined);
  }
}

/** Starts (or returns) the sign-in; answers once it has its link, or after the gateway's 15 s. */
export async function startSignIn(id: string, method?: "browser" | "device") {
  asking(id, "sign-in");
  try {
    return await act(id, () =>
      apiRequest<{ task: ProviderTask }>(path(id, "sign-in"), {
        method: "POST",
        ...(method ? { body: JSON.stringify({ method }) } : {}),
      }),
    );
  } finally {
    asking(id, undefined);
  }
}

/** The person's answer to a sign-in that waits: a pasted code, a form, or a yes or no. */
export async function answerSignIn(
  id: string,
  answer: { code: string } | { values: Record<string, string> } | { action: "accept" | "decline" },
) {
  return act(id, () =>
    apiRequest<{ task: ProviderTask }>(path(id, "sign-in/code"), { method: "POST", body: JSON.stringify(answer) }),
  );
}

/** Drops a finished task from this page (not from the gateway), so a new try doesn't open on the last one's ending. */
export function forgetFinished(id: string) {
  const task = useProviders.getState().list?.find((provider) => provider.id === id)?.task;
  if (task && task.phase !== "starting" && task.phase !== "waiting" && task.phase !== "running") keep(id, null);
}

/** Stops the sign-in and the process behind it. */
export async function cancelSignIn(id: string) {
  return act(id, () => apiRequest<{ task: ProviderTask | null }>(path(id, "sign-in"), { method: "DELETE" }));
}

export function resetProvidersForTest() {
  source?.close();
  source = null;
  watchers = 0;
  loading = null;
  changed = null;
  heard.clear();
  useProviders.setState({ list: null, error: null, asking: {} });
}
