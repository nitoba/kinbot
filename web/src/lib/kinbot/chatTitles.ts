// Whose name a chat carries (#293). A new chat is first called after the start of the person's message; its bot gives it a
// short name after the first reply, once, and a name the person typed is never changed. T3 holds the title; the gateway holds
// who named it (`GET /api/chat-titles`, server/chat-titles.mts) and says when that changes (`chat-titles` on /api/events).
import { create } from "zustand";
import { apiRequest } from "../api";

export type TitleBy = "bot" | "hand";
type Store = { titles: Record<string, TitleBy>; loaded: boolean };
export const useChatTitles = create<Store>(() => ({ titles: {}, loaded: false }));

/** The marks as far as the page trusts them. */
export function parseTitles(raw: unknown): Record<string, TitleBy> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  return Object.fromEntries(Object.entries(raw).filter(([, by]) => by === "bot" || by === "hand")) as Record<
    string,
    TitleBy
  >;
}

let loading: Promise<void> | null = null;

/** `GET /api/chat-titles`. Callers that ask while it is on its way share the answer. */
export function loadChatTitles(): Promise<void> {
  loading ??= apiRequest<{ titles?: unknown }>("/api/chat-titles", { cache: "no-store" })
    .then(({ titles }) => useChatTitles.setState({ titles: parseTitles(titles), loaded: true }))
    // A gateway without the route knows no names: every chat is as it was.
    .catch(() => {
      if (!useChatTitles.getState().loaded) useChatTitles.setState({ loaded: true });
    })
    .finally(() => {
      loading = null;
    });
  return loading;
}

export function receiveChatTitles() {
  void loadChatTitles();
}

/**
 * The person named this chat: the gateway keeps it so no bot renames it. Said before the rename itself, so a bot that
 * answers in between finds the name taken. A failure is quiet: the rename goes on, and the chat may still be named by its bot.
 */
export async function markNamedByHand(threadId: string): Promise<void> {
  useChatTitles.setState((state) => ({ titles: { ...state.titles, [threadId]: "hand" } }));
  await apiRequest("/api/chat-titles", { method: "POST", body: JSON.stringify({ threadId }) }).catch(() => {});
}

/** A deleted chat is forgotten. */
export function forgetChatTitle(threadId: string): void {
  useChatTitles.setState((state) => {
    const { [threadId]: _gone, ...titles } = state.titles;
    return { titles };
  });
  void apiRequest(`/api/chat-titles?thread=${encodeURIComponent(threadId)}`, { method: "DELETE" }).catch(() => {});
}
