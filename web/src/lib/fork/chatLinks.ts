// fork: which chat was continued in which (#65), as the gateway keeps it (`/api/chat-links`, server/fork-chat-links.mts).
// The old chat says "Continued in …" from this; the new chat's own first message says "Continued from …".
import { create } from "zustand";
import { apiRequest } from "../api";

type State = { links: Record<string, string>; loaded: boolean };
export const useChatLinks = create<State>(() => ({ links: {}, loaded: false }));

const clean = (raw: unknown): Record<string, string> =>
  raw && typeof raw === "object" && !Array.isArray(raw)
    ? Object.fromEntries(Object.entries(raw).filter((pair): pair is [string, string] => typeof pair[1] === "string"))
    : {};

let loading: Promise<void> | null = null;
let loadedAt = 0;
const FRESH_MS = 30_000;
/** `GET /api/chat-links`, once at a time and not again within 30 s. A gateway without the route simply has no links. */
export function loadChatLinks(): Promise<void> {
  if (!loading && Date.now() - loadedAt < FRESH_MS) return Promise.resolve();
  loading ??= apiRequest<{ links: unknown }>("/api/chat-links", { cache: "no-store" })
    .then(({ links }) => useChatLinks.setState({ links: clean(links), loaded: true }))
    .catch(() => useChatLinks.setState({ loaded: true }))
    .finally(() => {
      loading = null;
      loadedAt = Date.now();
    });
  return loading;
}

/** Records that `from` was continued in `to`, on the gateway and here. */
export async function linkChats(from: string, to: string): Promise<void> {
  useChatLinks.setState((s) => ({ links: { ...s.links, [from]: to } }));
  try {
    const { links } = await apiRequest<{ links: unknown }>("/api/chat-links", {
      method: "POST",
      body: JSON.stringify({ from, to }),
    });
    useChatLinks.setState({ links: clean(links), loaded: true });
  } catch {
    // The link is a courtesy: the new chat's own first message still says where it came from.
  }
}

/** A deleted chat links nowhere: its pairs go, here and on the gateway, so no "Continued in" points at nothing. */
export async function forgetChatLinks(threadId: string): Promise<void> {
  useChatLinks.setState((s) => ({
    links: Object.fromEntries(Object.entries(s.links).filter(([from, to]) => from !== threadId && to !== threadId)),
  }));
  try {
    const { links } = await apiRequest<{ links: unknown }>(`/api/chat-links?thread=${encodeURIComponent(threadId)}`, {
      method: "DELETE",
    });
    useChatLinks.setState({ links: clean(links), loaded: true });
  } catch {
    // Gone here already; the gateway drops it on the next delete or keeps a link that only this device hides.
  }
}
