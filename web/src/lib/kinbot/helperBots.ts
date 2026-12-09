// helper bots a bot asked for while the setting is "Ask me first". The gateway keeps the requests (`GET /api/helper-requests`) and
// says when they change (`helper-requests` on /api/events); this file reads them and sends the owner's answer. The words are in
// shared/helper-bots.mts.
import { create } from "zustand";
import { HELPER_BOTS_COPY, type HelperBotsRequestSummary } from "../../../../shared/helper-bots.mts";
import { apiRequest } from "../api";

type Store = { requests: HelperBotsRequestSummary[]; loaded: boolean };
export const useHelperRequests = create<Store>(() => ({ requests: [], loaded: false }));

let loading: Promise<void> | null = null;

/** `GET /api/helper-requests`. Callers that ask while it is on its way share the answer. */
export function loadHelperRequests(): Promise<void> {
  loading ??= apiRequest<{ requests?: HelperBotsRequestSummary[] }>("/api/helper-requests", { cache: "no-store" })
    .then(({ requests }) =>
      useHelperRequests.setState({ requests: Array.isArray(requests) ? requests : [], loaded: true }),
    )
    // A gateway without the route has none: nothing is waiting and nothing is promised.
    .catch(() => {
      if (!useHelperRequests.getState().loaded) useHelperRequests.setState({ loaded: true });
    })
    .finally(() => {
      loading = null;
    });
  return loading;
}

/** The gateway says a request came or was answered (here, on another tab or device). */
export function receiveHelperRequests() {
  void loadHelperRequests();
}

const drop = (id: string) =>
  useHelperRequests.setState((state) => ({ requests: state.requests.filter((request) => request.id !== id) }));

/** The owner's answer. A request that was already answered (another device got there first) leaves the list and says so. */
export async function answerHelperRequest(id: string, answer: "approve" | "decline"): Promise<void> {
  try {
    await apiRequest(`/api/helper-requests/${encodeURIComponent(id)}/${answer}`, { method: "POST", body: "{}" });
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : "";
    if (message === HELPER_BOTS_COPY.card.gone) drop(id);
    throw cause instanceof Error ? cause : new Error(HELPER_BOTS_COPY.card.failed);
  }
  drop(id);
}

export const useHelperRequestCount = () => useHelperRequests((state) => state.requests.length);
