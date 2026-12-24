// A person's private chats (organizations stage 3, front 1; boards "46 · Membro · A sós", "46 · A sós · estados"): the list of bots
// they may talk to alone, their conversations, and the one in view. The gateway decides everything (docs/internals.md, "Private chats"):
// who may talk to which bot, when a chat is closed, who may approve. The page shows it and sends the click. A conversation is a page of
// the room kind whose id starts with `dm_` (so history, the address and the phone's back keep working); `dm_new-<bot>` is the first time
// with a bot, before the first message makes the conversation.
import { permissionsOf } from "./model.ts";
import { create } from "zustand";
import { fmt } from "../../i18n.ts";
import type { RoomRequestView } from "../../../../../shared/room-people.mts";
import type {
  PendingMemoryView,
  PrivateBotView,
  PrivateChatSummary,
  PrivateChatView,
  PrivateClosed,
  PrivateHome,
  PrivateRulesView,
} from "../../../../../shared/private-chats.mts";
import { fold } from "../chatSearch.ts";
import { inPersonMode } from "./mode.ts";
import { usePerson } from "./personStore.ts";
import { rereadSession } from "./roleRequest.ts";

export type {
  PendingMemoryView,
  PrivateBotView,
  PrivateChatSummary,
  PrivateChatView,
  PrivateClosed,
  PrivateHome,
  PrivateRules,
  PrivateRulesView,
} from "../../../../../shared/private-chats.mts";

// ---------- what an id is ----------

export const PRIVATE_ID = /^dm_[a-f0-9]{10}$/;
const FIRST = /^dm_new-([a-z0-9][a-z0-9-]{0,62})$/;
/** Whether a page of the room kind is a private conversation (or the first time with a bot) and not a room. */
export const isPrivateId = (id: string | null | undefined): id is string =>
  !!id && (PRIVATE_ID.test(id) || FIRST.test(id));
/** The first time with this bot: the page that starts the conversation. */
export const firstWith = (slug: string) => `dm_new-${slug}`;
export const firstSlug = (id: string | null | undefined): string | null => FIRST.exec(id ?? "")?.[1] ?? null;

// ---------- state ----------

type PrivateState = {
  /** The list: `null` before the gateway answered (or for a role that has none). */
  home: PrivateHome | null;
  /** The conversation in view, and which it is (a stale one is never shown for another id). */
  chat: PrivateChatView | null;
  chatId: string | null;
  /** The reading of the conversation failed (offline: the conversation stays, `since` says from when). */
  failed: boolean;
  /** The gateway said it isn't theirs, or isn't there. */
  hidden: boolean;
  /** What the chat's bot waits on, as this person sees it. */
  requests: RoomRequestView[];
  /** The last time the connection was seen to fail, for "No connection since 10:31". */
  offlineSince: string | null;
};

export const usePrivate = create<PrivateState>(() => ({
  home: null,
  chat: null,
  chatId: null,
  failed: false,
  hidden: false,
  requests: [],
  offlineSince: null,
}));

export function resetPrivateForTest() {
  usePrivate.setState({
    home: null,
    chat: null,
    chatId: null,
    failed: false,
    hidden: false,
    requests: [],
    offlineSince: null,
  });
  listing = null;
}

// ---------- the list ----------

let listing: Promise<void> | null = null;

/** `GET /api/dm`. Only for a Member and above (a Visitor has no private chats, and the gateway would say not found). */
export function loadPrivate(): Promise<void> {
  if (listing) return listing;
  // Nothing is asked for a Visitor in every organization they are in (or before the session answered): it would only be a 404.
  const memberships = usePerson.getState().person?.memberships ?? [];
  if (!memberships.some((membership) => permissionsOf(membership).bots.private)) return Promise.resolve();
  listing = (async () => {
    const response = await fetch("/api/dm").catch(() => null);
    if (!response?.ok) return;
    const body = (await response.json().catch(() => null)) as Partial<PrivateHome> | null;
    if (!body || !Array.isArray(body.organizations)) return;
    usePrivate.setState({ home: { organizations: body.organizations } });
  })().finally(() => {
    listing = null;
  });
  return listing;
}

/** The bots and the conversations of one organization. */
export function organizationOf(home: PrivateHome | null, orgId: string | null | undefined) {
  return home?.organizations.find((org) => org.orgId === orgId) ?? null;
}

/** More than this many bots and the sidebar's section keeps six and offers "See all" and a search. */
export const SIDEBAR_BOTS = 6;

/** The bots as the sidebar shows them: the most recently talked to first, then by name. */
export function orderBots(bots: readonly PrivateBotView[], chats: readonly PrivateChatSummary[]): PrivateBotView[] {
  const lastOf = (slug: string) =>
    chats
      .filter((chat) => chat.slug === slug)
      .map((chat) => chat.lastAt)
      .toSorted()
      .at(-1) ?? "";
  return bots.toSorted((a, b) => lastOf(b.slug).localeCompare(lastOf(a.slug)) || a.name.localeCompare(b.name));
}

/** The search of the long list: by name, ignoring accents and capitals. */
export function searchBots(bots: readonly PrivateBotView[], query: string): PrivateBotView[] {
  const needle = fold(query.trim()).text;
  return needle ? bots.filter((bot) => fold(bot.name).text.includes(needle)) : [...bots];
}

/**
 * Where a bot's row leads: the newest conversation with it, or the first time. A conversation that is closed (a bot an admin turned
 * off) still opens: it is read-only.
 */
export function openingFor(bot: Pick<PrivateBotView, "slug" | "chats">): string {
  return bot.chats[0] ?? firstWith(bot.slug);
}

/** Every conversation with a bot, newest first, for the pane that lists them. */
export function chatsWith(chats: readonly PrivateChatSummary[], slug: string): PrivateChatSummary[] {
  return chats.filter((chat) => chat.slug === slug).toSorted((a, b) => b.lastAt.localeCompare(a.lastAt));
}

/** The groups of the pane's list: today, this week, older. `now` is the page's clock. */
export function groupChats(chats: readonly PrivateChatSummary[], now = Date.now()) {
  const day = 24 * 3600_000;
  const startOfToday = new Date(now);
  startOfToday.setHours(0, 0, 0, 0);
  const groups = {
    today: [] as PrivateChatSummary[],
    week: [] as PrivateChatSummary[],
    older: [] as PrivateChatSummary[],
  };
  for (const chat of chats) {
    const at = Date.parse(chat.lastAt);
    if (at >= startOfToday.getTime()) groups.today.push(chat);
    else if (at >= startOfToday.getTime() - 6 * day) groups.week.push(chat);
    else groups.older.push(chat);
  }
  return groups;
}

// ---------- one conversation ----------

export class PrivateApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly detail: { closed?: PrivateClosed; reason?: string; resetsAt?: string; zone?: string } = {},
  ) {
    super(message);
    this.name = "PrivateApiError";
  }
}

const json = (method: string, body?: unknown): RequestInit => ({
  method,
  headers: { "content-type": "application/json" },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});
const path = (id: string) => `/api/dm/${encodeURIComponent(id)}`;

async function answerOf<T>(response: Response | null): Promise<T> {
  if (!response) throw new PrivateApiError(0, "network", "network");
  const body = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  if (response.ok) return (body ?? {}) as T;
  throw new PrivateApiError(
    response.status,
    typeof body?.code === "string" ? body.code : "failed",
    typeof body?.error === "string" ? body.error : "failed",
    {
      ...(body?.closed ? { closed: body.closed as PrivateClosed } : {}),
      ...(typeof body?.reason === "string" ? { reason: body.reason } : {}),
      ...(typeof body?.resetsAt === "string" ? { resetsAt: body.resetsAt } : {}),
      ...(typeof body?.zone === "string" && body.zone ? { zone: body.zone } : {}),
    },
  );
}

/** `GET /api/dm/:id`. A 404 says it isn't theirs; anything else is a failed reading (the page keeps what it had). */
export async function loadPrivateChat(id: string, quiet = false): Promise<void> {
  if (!PRIVATE_ID.test(id)) return;
  const response = await fetch(path(id)).catch(() => null);
  if (usePrivate.getState().chatId !== id) return;
  if (!response) {
    usePrivate.setState((state) => ({
      failed: !state.chat,
      offlineSince: state.offlineSince ?? new Date().toISOString(),
    }));
    return;
  }
  if (response.status === 404) {
    usePrivate.setState({ hidden: true, failed: false, chat: null, requests: [] });
    return;
  }
  if (!response.ok) {
    usePrivate.setState((state) => ({ failed: !state.chat && !quiet }));
    return;
  }
  const body = (await response.json().catch(() => null)) as { chat?: PrivateChatView } | null;
  if (!body?.chat || body.chat.id !== id) return;
  usePrivate.setState({ chat: body.chat, failed: false, hidden: false, offlineSince: null });
}

export async function fetchPrivateRequests(id: string): Promise<RoomRequestView[]> {
  if (!PRIVATE_ID.test(id)) return [];
  const response = await fetch(`${path(id)}/requests`).catch(() => null);
  if (!response?.ok) return [];
  const body = (await response.json().catch(() => null)) as { requests?: unknown } | null;
  return Array.isArray(body?.requests) ? (body.requests as RoomRequestView[]) : [];
}

/** Looks at a conversation: what is in view is cleared, then it and what its bot waits on are read once (the live channel keeps them). */
export function viewPrivate(id: string | null) {
  usePrivate.setState({ chatId: id, chat: null, failed: false, hidden: false, requests: [], offlineSince: null });
  if (!id || !PRIVATE_ID.test(id)) return;
  void loadPrivateChat(id);
  void fetchPrivateRequests(id).then((list) => {
    if (usePrivate.getState().chatId === id) usePrivate.setState({ requests: list });
  });
}

/** Starts a conversation with a bot of the organization in view: `201 { chat }`. */
export async function startPrivateChat(orgId: string, slug: string, title = ""): Promise<PrivateChatSummary> {
  const response = await fetch(`/api/dm?org=${encodeURIComponent(orgId)}`, json("POST", { slug, title })).catch(
    () => null,
  );
  const body = await answerOf<{ chat: PrivateChatSummary }>(response);
  void loadPrivate();
  return body.chat;
}

/** `POST /api/dm/:id/messages`. A closed chat, or a limit reached, comes back as a `PrivateApiError` with what the page says. */
export async function sendPrivate(id: string, text: string): Promise<void> {
  const response = await fetch(`${path(id)}/messages`, json("POST", { text })).catch(() => null);
  const sent = await answerOf<{ turn?: PrivateChatView["turns"][number] }>(response);
  const view = usePrivate.getState();
  // The live channel brings the message too; adding it here is what makes it show before the channel's first frame.
  if (sent.turn && view.chatId === id && view.chat && !view.chat.turns.some((turn) => turn.id === sent.turn!.id))
    usePrivate.setState({
      chat: { ...view.chat, turns: [...view.chat.turns, { ...sent.turn, replies: sent.turn.replies ?? [] }] },
    });
}

export async function stopPrivate(id: string): Promise<void> {
  await fetch(`${path(id)}/stop`, json("POST", {})).catch(() => null);
}

export async function renamePrivate(id: string, title: string): Promise<void> {
  await answerOf(await fetch(path(id), json("PATCH", { title })).catch(() => null));
  await loadPrivateChat(id, true);
  void loadPrivate();
}

export async function deletePrivate(id: string): Promise<void> {
  await answerOf(await fetch(path(id), json("DELETE")).catch(() => null));
  void loadPrivate();
}

/** "Guardar isto?": the person's yes or no to a memory the bot asked to keep. */
export async function decideMemory(chatId: string, memoryId: string, keep: boolean): Promise<void> {
  await answerOf(
    await fetch(
      `${path(chatId)}/memory/${encodeURIComponent(memoryId)}/${keep ? "keep" : "decline"}`,
      json("POST", {}),
    ).catch(() => null),
  );
  await loadPrivateChat(chatId, true);
}

/** Puts a pending card out of the view at once (the answer is on its way); the reading brings it back if it failed. */
export function hideMemory(memoryId: string) {
  usePrivate.setState((state) =>
    state.chat ? { chat: { ...state.chat, memory: state.chat.memory.filter((one) => one.id !== memoryId) } } : {},
  );
}

// ---------- an admin answering an approval of somebody's chat ----------

/** `POST /api/dm-requests/:chat/:request/approve|deny`: the admin sees who asked and what for, never the conversation. */
export async function answerPrivateNeed(
  need: { roomId: string; threadId?: string; requestId?: string },
  action: "approve" | "deny",
): Promise<{ ok: true } | { ok: false; code: string; by: string | null; at: string | null }> {
  const response = await fetch(
    `/api/dm-requests/${encodeURIComponent(need.roomId)}/${encodeURIComponent(need.requestId ?? "")}/${action}`,
    json("POST", { threadId: need.threadId }),
  ).catch(() => null);
  if (response?.ok) return { ok: true };
  const body = (await response?.json().catch(() => null)) as {
    code?: string;
    answered?: { by?: { name?: string }; at?: string };
  } | null;
  return {
    ok: false,
    code: body?.code ?? "t3-failed",
    by: body?.answered?.by?.name ?? null,
    at: body?.answered?.at ?? null,
  };
}

// ---------- the admin's switches ----------

export type RulesView = PrivateRulesView;

export async function fetchRules(orgId: string): Promise<RulesView | null> {
  const response = await fetch(`/api/organizations/${encodeURIComponent(orgId)}/private-chats`).catch(() => null);
  return readRules(response);
}

/** The switches the gateway answered; to a person, "not found" means the role lost them, and the session says so. */
async function readRules(response: Response | null): Promise<RulesView | null> {
  if (response?.status === 404 && inPersonMode()) void rereadSession();
  if (!response?.ok) return null;
  const body = (await response.json().catch(() => null)) as Partial<RulesView> | null;
  return body?.rules
    ? { rules: body.rules, bots: body.bots ?? [], rooms: body.rooms ?? [], more: body.more ?? 0 }
    : null;
}

export type RuleChange = {
  bots?: Record<string, boolean>;
  rooms?: Record<string, boolean>;
  membersApprove?: Record<string, boolean>;
};

/** Sets switches (`true` closes private chats / turns Members approving on); answers the rules as they are now, or null. */
export async function saveRules(orgId: string, change: RuleChange): Promise<RulesView | null> {
  const response = await fetch(
    `/api/organizations/${encodeURIComponent(orgId)}/private-chats`,
    json("PUT", change),
  ).catch(() => null);
  return readRules(response);
}

// ---------- the words of a closed chat and a reached limit ----------

/**
 * The month a limit is for and the day the bots answer again, from the instant the gateway says (the first moment of the new month)
 * and the zone the install counts its months in, so the page says the install's day, not the browser's. Without a zone (an older
 * gateway) half a day is added and the instant read in UTC, which is the right day in any zone. Null when it isn't an instant.
 */
export function limitDates(resetsAt: string | undefined, zone?: string): { month: string; day: string } | null {
  const at = resetsAt ? Date.parse(resetsAt) : Number.NaN;
  if (!Number.isFinite(at)) return null;
  const read = (instant: number, style: "monthLong" | "dayMonthLong") => {
    if (zone)
      try {
        return fmt.date(instant, style, zone);
      } catch {} // a zone this browser doesn't know: read as below
    return fmt.date(instant + 12 * 3600_000, style, "UTC");
  };
  return { month: read(at - (zone ? 1 : 24 * 3600_000), "monthLong"), day: read(at, "dayMonthLong") };
}

export const memoryOf = (chat: PrivateChatView | null): PendingMemoryView[] => chat?.memory ?? [];
