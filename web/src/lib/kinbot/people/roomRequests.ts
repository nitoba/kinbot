// What a bot of a room waits on, and Início / Needs you, for someone invited (organizations stage 2.8 and 2.9). The gateway
// decides who may answer (docs/internals.md, "People in rooms"); the page only shows it and sends the click. Shapes are
// shared/room-people.mts. A request is named by its thread and its id together: the answer always carries `threadId`.
import { create } from "zustand";
import type { HomeView, RequestAnswer, RoomRequestView } from "../../../../../shared/room-people.mts";
import { isPrivateId } from "./privateChats.ts";

export type {
  HomeView,
  NeedView,
  RequestAnswer,
  RoomQuestionView,
  RoomRequestView,
  SkippedBot,
} from "../../../../../shared/room-people.mts";

export type AnswerAction = "approve" | "deny" | "dismiss" | "answer";
/** A question's answers by its ids: an option's `value` (else its label), a list for "choose all", or the typed words. */
export type QuestionAnswers = Record<string, string | string[]>;

/** What an answer came to: done, or why not (`already-answered` says who was first). */
export type AnswerOutcome =
  { ok: true; answered: RequestAnswer | null } | { ok: false; code: string; answered: RequestAnswer | null };

/** A room's requests, or a private chat's (the person's own, under `/api/dm`: the same shapes and answers). */
const path = (roomId: string) => `/api/${isPrivateId(roomId) ? "dm" : "rooms"}/${encodeURIComponent(roomId)}/requests`;

const json = (body: unknown): RequestInit => ({
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

/** `GET /api/rooms/:id/requests`. An empty list when the room says nothing (or can't be reached): nothing is made up. */
export async function fetchRoomRequests(roomId: string): Promise<RoomRequestView[]> {
  const response = await fetch(path(roomId));
  if (!response.ok) return [];
  const body = (await response.json().catch(() => null)) as { requests?: unknown } | null;
  return Array.isArray(body?.requests) ? (body.requests as RoomRequestView[]) : [];
}

/**
 * Approve, deny, or (a question) answer or dismiss. Only `threadId` and what the action needs are sent; the gateway reads nothing
 * else, and checks an answer against the question it holds (`400 bad-answer` when it isn't one).
 */
export async function answerRequest(
  request: Pick<RoomRequestView, "roomId" | "threadId" | "requestId">,
  action: AnswerAction,
  answers?: QuestionAnswers,
): Promise<AnswerOutcome> {
  const route = action === "dismiss" || action === "answer" ? "answer" : action;
  const body =
    action === "dismiss"
      ? { threadId: request.threadId, dismiss: true }
      : action === "answer"
        ? { threadId: request.threadId, answers: answers ?? {} }
        : { threadId: request.threadId };
  const response = await fetch(
    `${path(request.roomId)}/${encodeURIComponent(request.requestId)}/${route}`,
    json(body),
  ).catch(() => null);
  const reply = ((await response?.json().catch(() => null)) ?? {}) as { code?: unknown; answered?: unknown };
  const answered = reply.answered && typeof reply.answered === "object" ? (reply.answered as RequestAnswer) : null;
  if (response?.ok) return { ok: true, answered };
  return { ok: false, code: typeof reply.code === "string" ? reply.code : "t3-failed", answered };
}

type HomeState = { home: HomeView | null };

/** Início and Needs you, as the gateway counts them for the one looking (`GET /api/home`). Null until it answered. */
export const useHome = create<HomeState>(() => ({ home: null }));

let loading: Promise<void> | null = null;

export function loadHome(): Promise<void> {
  if (loading) return loading;
  loading = (async () => {
    const response = await fetch("/api/home").catch(() => null);
    if (!response?.ok) return;
    const body = (await response.json().catch(() => null)) as Partial<HomeView> | null;
    if (!body || !Array.isArray(body.needs) || !Array.isArray(body.rooms)) return;
    useHome.setState({ home: { needs: body.needs, rooms: body.rooms } });
  })().finally(() => {
    loading = null;
  });
  return loading;
}

/** The person opened the room: it has no news for them any more (`POST /api/home/seen`, the gateway's clock). */
export function markHomeSeen(roomId: string) {
  const home = useHome.getState().home;
  if (home)
    useHome.setState({
      home: {
        ...home,
        rooms: home.rooms.map((room) => (room.roomId === roomId ? { ...room, unread: false, count: 0 } : room)),
      },
    });
  void fetch("/api/home/seen", json({ roomId })).catch(() => {});
}

/** The person marks the room unread: its last news is to read again, for them alone and on every device of theirs. */
export async function markHomeUnread(roomId: string): Promise<void> {
  const answer = await fetch("/api/home/seen", json({ roomId, unread: true }));
  if (!answer.ok) {
    const { code } = ((await answer.json().catch(() => null)) as { code?: string } | null) ?? {};
    throw Object.assign(new Error("The room wasn't marked"), { code });
  }
  const home = useHome.getState().home;
  if (home)
    useHome.setState({
      home: {
        ...home,
        rooms: home.rooms.map((room) => (room.roomId === roomId ? { ...room, unread: true, count: 1 } : room)),
      },
    });
}

export function resetHomeForTest() {
  useHome.setState({ home: null });
  loading = null;
}

/** Whether a room has news for the person, as the gateway counts it; null before it answered (the page's own guess then). */
export function homeUnread(home: HomeView | null, roomId: string): boolean | null {
  if (!home) return null;
  return home.rooms.find((room) => room.roomId === roomId)?.unread ?? false;
}
