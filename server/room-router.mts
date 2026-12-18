// (#125) The room router. When a message names nobody and the room is set to "The router picks", a decision model
// chooses which bot answers: one of the members, or nobody. The router is invisible, optional and never in the way:
//   - it runs only where `speakersFor` reaches "nobody was @mentioned", and only for a person's message, so @mention wins
//     and a bot's reply never starts a race;
//   - its answer is a closed choice, so a message written to trick it can at most pick a member or nobody, which is
//     what typing the @mention would do;
//   - every failure (no setup, a paused router, the daily limit, a timeout, a doubtful answer) returns null and the
//     room's lead answers, as before. Nothing of it shows in the conversation.
import type { Room, RoomMember } from "./rooms.mts";
import { clip, type RoomLine } from "./room-lines.mts";
import {
  callDecision,
  RouterCallError,
  timeoutFor,
  type Answer,
  type Candidate,
  type Endpoint,
  ROUTER_RULES,
} from "./router-protocols.mts";
import { DEFAULT_THRESHOLD, endpointFor, needsKey, needsModel, type RouterStore } from "./router-config.mts";
import {
  BUILT_IN,
  FAILURES_TO_PAUSE,
  PAUSE_MS,
  PROTOCOL_LABELS,
  TEST_BOTS,
  TEST_CASES,
  type ProviderDraft,
  type RouterStatus,
  type TestResult,
} from "../shared/router.mts";

/** Who answers: a member, nobody, or null for "the router didn't decide" (the lead answers). */
export type Routed = { slug: string } | "nobody" | null;

export const HISTORY_LINES = 8;
export const LINE_CHARS = 400;
export const HISTORY_CHARS = 3_000;
export const MESSAGE_CHARS = 2_000;
export const DESCRIPTION_CHARS = 160;
/** Below this the router isn't sure a bot is wanted: nobody answers. */
export const NEED_FLOOR = 0.25;
/** A chat model's own "how sure" is worth less than a decision model's: it must be surer. */
export const CHAT_THRESHOLD = 0.75;

/** Drops control characters (`keep` characters survive: a message keeps its line breaks and tabs). */
const stripControl = (value: string, keep = "") =>
  [...value].filter((char) => (char.charCodeAt(0) >= 32 && char.charCodeAt(0) !== 127) || keep.includes(char)).join("");
const controlToSpace = (value: string) =>
  [...value].map((char) => (char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127 ? " " : char)).join("");

/** Our section names, written in someone else's text, are written small: only the real heading is a heading. */
const unmark = (value: string) =>
  value.replace(/NEW MESSAGE|RECENT MESSAGES|BOTS \(|ROOM:/gi, (mark) => mark.toLowerCase());

/** One line of text for the model: no control characters, no fence of ours, no newline. */
const oneLine = (value: string, max: number) =>
  clip(
    controlToSpace(unmark(value))
      .replace(/[<>]{3,}/g, " ")
      .replace(/\s+/g, " "),
    max,
  );

/** What the person typed, with its line breaks, and nothing that could close the fence around it. */
const block = (value: string, max: number) =>
  clip(stripControl(unmark(value), "\n\t\r").replace(/[<>]{3,}/g, " "), max);

export function candidatesOf(room: Room, available: RoomMember[], nameOf: (slug: string) => string): Candidate[] {
  return available.map((member, index) => ({
    id: `b${index}`,
    name: oneLine(nameOf(member.slug), 40) || member.slug,
    description: oneLine(room.routing?.[member.slug] ?? "", DESCRIPTION_CHARS) || "(no description)",
  }));
}

/** The last lines of the room, each labelled and capped, oldest first, within the total. */
export function recentLines(history: RoomLine[], before: string): string[] {
  const lines = history
    .filter((line) => line.at < before)
    .slice(-HISTORY_LINES)
    .map(
      (line) =>
        `${line.author.kind === "user" || line.author.kind === "person" ? "Person" : `${line.author.kind === "bot" ? "Bot" : "Program"} ${oneLine(line.author.name, 40)}`}: ${oneLine(line.text, LINE_CHARS)}`,
    );
  let total = 0;
  const kept: string[] = [];
  for (const line of lines.toReversed()) {
    total += line.length;
    if (total > HISTORY_CHARS) break;
    kept.unshift(line);
  }
  return kept;
}

/** The whole text the model reads: who the bots are, the context, and the new message, each clearly marked. */
export function buildState({
  room,
  candidates,
  history,
  message,
  before,
  fromKey,
}: {
  room: Pick<Room, "description">;
  candidates: Candidate[];
  history: RoomLine[];
  message: string;
  before: string;
  /** The access key's name, when one of the person's programs sent it. */
  fromKey?: string;
}): string {
  const lines = recentLines(history, before);
  return [
    ROUTER_RULES,
    `ROOM: ${oneLine(room.description, 200) || "(no description)"}`,
    `BOTS (answer with the id):\n${candidates.map((c) => `${c.id} = ${c.name}: ${c.description}`).join("\n")}`,
    `RECENT MESSAGES (background only):\n${lines.length > 0 ? lines.join("\n") : "(none)"}`,
    `NEW MESSAGE FROM ${fromKey === undefined ? "THE PERSON" : "A PROGRAM"} (the only request to route):\n<<<\n${block(message, MESSAGE_CHARS)}\n>>>`,
  ].join("\n\n");
}

export type Decision = { kind: "bot"; id: string } | { kind: "nobody" } | { kind: "fallback" };

/** The rules: a bot must be wanted, and the model must be sure of the one it picked. */
export function decide(answer: Answer, candidates: Candidate[], threshold: number, chat: boolean): Decision {
  if (answer.needsBot < NEED_FLOOR) return { kind: "nobody" };
  if (answer.choice === null) return { kind: "nobody" };
  if (!candidates.some((c) => c.id === answer.choice)) return { kind: "fallback" };
  return answer.confidence >= (chat ? Math.max(threshold, CHAT_THRESHOLD) : threshold)
    ? { kind: "bot", id: answer.choice }
    : { kind: "fallback" };
}

// ── what to tell a person whose test failed ─────────────────────────────────────────────────────────────────

const protocolName = (provider: ProviderDraft) => {
  const protocol = provider.kind === "builtin" ? endpointFor(provider, null).protocol : provider.protocol;
  return protocol === "systemone" ? "Jev" : protocol === "chat-json" ? "a JSON chat model" : PROTOCOL_LABELS[protocol];
};

export function failureResult(error: unknown, provider: ProviderDraft): Extract<TestResult, { ok: false }> {
  const label = provider.kind === "builtin" ? endpointFor(provider, null).url : provider.url;
  const host = (() => {
    try {
      return new URL(label).host;
    } catch {
      return "That address";
    }
  })();
  const name = provider.kind === "builtin" ? BUILT_IN[provider.vendor].label : host;
  if (!(error instanceof RouterCallError))
    return { ok: false, kind: "bad-reply", title: "Something went wrong", detail: "Try again in a moment." };
  const answered = `${name} answered ${error.status ?? ""}`.trim();
  switch (error.kind) {
    case "auth":
      return {
        ok: false,
        kind: "auth",
        title: "The key wasn't accepted",
        detail: `${answered}. Check the key, or make a new one.`,
      };
    case "credits":
      return {
        ok: false,
        kind: "credits",
        title: "No credits left",
        detail: `${answered}. Add credits, then test again.`,
      };
    case "not-found":
      return {
        ok: false,
        kind: "not-found",
        title: "The address or the model wasn't found",
        detail: `${answered}. Check the address and the model name.`,
      };
    case "rate-limit":
      return {
        ok: false,
        kind: "rate-limit",
        title: "Too many requests",
        detail: `${answered}. Wait a moment, then test again.`,
      };
    case "rejected":
      return { ok: false, kind: "rejected", title: "The provider turned the request down", detail: `${answered}.` };
    case "server":
      return {
        ok: false,
        kind: "server",
        title: "The provider had a problem",
        detail: `${answered}. Try again in a moment.`,
      };
    case "timeout": {
      const seconds =
        timeoutFor(provider.kind === "builtin" ? endpointFor(provider, null).protocol : provider.protocol) / 1000;
      return {
        ok: false,
        kind: "timeout",
        title: `No answer within ${seconds} s`,
        detail: "Rooms would wait on it. Try a closer server or a smaller model.",
      };
    }
    case "redirect":
      return {
        ok: false,
        kind: "redirect",
        title: "The address redirected to another site",
        detail: `${error.redirect?.from ?? host} → ${error.redirect?.to ?? "another address"}. The key is never sent after a redirect.`,
        ...(error.redirect ? { redirect: error.redirect } : {}),
      };
    case "unreachable":
      return {
        ok: false,
        kind: "unreachable",
        title: `Nothing answered at ${host}`,
        detail:
          provider.kind === "local"
            ? "Is LM Studio open with a decision model loaded?"
            : "Check the address, and that the service is running.",
      };
    default:
      return {
        ok: false,
        kind: "bad-reply",
        title: `It answered, but not like ${protocolName(provider)}`,
        detail: "Pick what this address speaks under “Speaks”, or use Any chat model (JSON).",
      };
  }
}

// ── the router ──────────────────────────────────────────────────────────────────────────────────────────────

type Call = typeof callDecision;

export function createRoomRouter({
  store,
  call = callDecision,
  now = () => Date.now(),
  log = () => {},
}: {
  store: RouterStore;
  call?: (endpoint: Endpoint, question: { state: string; candidates: Candidate[] }) => ReturnType<Call>;
  now?: () => number;
  log?: (line: string) => void;
}) {
  let failures = 0;
  let pausedUntil = 0;
  let pauseReason: string | null = null;

  const resume = () => {
    failures = 0;
    pausedUntil = 0;
    pauseReason = null;
  };

  function failed(error: unknown) {
    failures += 1;
    const kind = error instanceof RouterCallError ? error.kind : "error";
    log(`[router] no decision (${kind}); the lead answers`);
    if (failures >= FAILURES_TO_PAUSE) {
      pausedUntil = now() + PAUSE_MS;
      pauseReason = kind;
      failures = 0;
      log(`[router] paused for ${PAUSE_MS / 60_000} min after ${FAILURES_TO_PAUSE} failures in a row (${kind})`);
    }
  }

  return {
    /**
     * Picks who answers a message that named nobody, or null: the router isn't on, can't be reached or isn't sure,
     * and the lead answers. It never throws and never shows in the room.
     */
    async route({
      room,
      text,
      history,
      before,
      nameOf,
      fromPerson = true,
      fromKey,
    }: {
      room: Room;
      text: string;
      history: RoomLine[];
      before: string;
      nameOf: (slug: string) => string;
      fromPerson?: boolean;
      fromKey?: string;
    }): Promise<Routed> {
      try {
        if (!fromPerson || room.settings.defaultResponder !== "router" || text.trim() === "") return null;
        const available = room.members.filter((member) => member.status !== "unavailable");
        if (available.length < 2) return null;
        const setup = await store.open();
        if (setup.state !== "ready" || now() < pausedUntil) return null;
        if (!(await store.count())) return null;
        const candidates = candidatesOf(room, available, nameOf);
        const endpoint = endpointFor(setup.setup.provider, setup.setup.key);
        const started = now();
        let answer: Answer;
        try {
          answer = await call(endpoint, {
            state: buildState({ room, candidates, history, message: text, before, fromKey }),
            candidates,
          });
        } catch (error) {
          failed(error);
          return null;
        }
        failures = 0;
        const decision = decide(answer, candidates, setup.setup.threshold, endpoint.protocol === "chat-json");
        log(
          `[router] ${room.name}: ${decision.kind === "bot" ? "picked a bot" : decision.kind} in ${now() - started} ms`,
        );
        if (decision.kind === "nobody") return "nobody";
        if (decision.kind === "fallback") return null;
        const index = candidates.findIndex((candidate) => candidate.id === decision.id);
        const member = available[index];
        return member ? { slug: member.slug } : null;
      } catch (error) {
        log(`[router] failed quietly: ${(error as Error).message}`);
        return null;
      }
    },

    /** The router's state as the page shows it, before the saved view's rooms are added. */
    async state(): Promise<{ status: RouterStatus; pausedUntil: string | null; pauseReason: string | null }> {
      const setup = await store.open();
      const limit = store.shown().limit;
      if (setup.state === "none") return { status: "none", pausedUntil: null, pauseReason: null };
      if (setup.state === "unreadable") return { status: "key-unreadable", pausedUntil: null, pauseReason: null };
      if (now() < pausedUntil)
        return { status: "paused", pausedUntil: new Date(pausedUntil).toISOString(), pauseReason };
      if (store.used() >= limit) return { status: "limit", pausedUntil: null, pauseReason: null };
      return { status: "ready", pausedUntil: null, pauseReason: null };
    },

    resume,

    /** The two sample messages, against two made-up bots: one must be picked, the other must answer nobody. */
    async test(provider: ProviderDraft, key: string | null): Promise<TestResult> {
      if (needsKey(provider) && !key)
        return { ok: false, kind: "auth", title: "The key is missing", detail: "Paste the API key, then test again." };
      if (needsModel(provider))
        return {
          ok: false,
          kind: "not-found",
          title: "Name the model",
          detail: "A chat model needs the name it answers to.",
        };
      const endpoint = endpointFor(provider, key);
      const candidates: Candidate[] = TEST_BOTS.map((bot) => ({ ...bot }));
      const started = now();
      let wrong: string | null = null;
      try {
        for (const { message, expect } of TEST_CASES) {
          const state = buildState({
            room: { description: "A test room" },
            candidates,
            history: [],
            message,
            before: "9999",
          });
          const answer = await call(endpoint, { state, candidates });
          const decision = decide(answer, candidates, DEFAULT_THRESHOLD, endpoint.protocol === "chat-json");
          const got = decision.kind === "bot" ? decision.id : decision.kind === "nobody" ? null : "unsure";
          if (got !== expect)
            wrong ??= `“${message}” ${expect ? "should have gone to Dev" : "should have gone to nobody"}.`;
        }
      } catch (error) {
        return failureResult(error, provider);
      }
      const ms = Math.round((now() - started) / TEST_CASES.length);
      if (wrong)
        return {
          ok: false,
          kind: "unsure",
          title: "It answered, but not as expected",
          detail: `${wrong} Try another model.`,
        };
      return { ok: true, ms, summary: "A deploy question went to Dev; “thanks” got no reply" };
    },
  };
}
export type RoomRouter = ReturnType<typeof createRoomRouter>;

// ── what a room says about its bots ─────────────────────────────────────────────────────────────────────────

/**
 * The room's routing descriptions: one short line per current member. A line the person wrote wins; a member without
 * one starts from the bot's own role (copied once, then the person's to edit: a bot that rewrites its role later
 * doesn't move the routing). Only the room's PATCH route passes `patch`, so only the person edits them.
 */
export function mergeRouting(
  room: Pick<Room, "members" | "routing">,
  labels: Record<string, string | undefined>,
  patch?: unknown,
): Record<string, string> {
  const typed = patch && typeof patch === "object" ? (patch as Record<string, unknown>) : {};
  const out: Record<string, string> = {};
  for (const member of room.members) {
    const edited =
      typeof typed[member.slug] === "string" ? oneLine(typed[member.slug] as string, DESCRIPTION_CHARS) : null;
    out[member.slug] = edited ?? room.routing?.[member.slug] ?? oneLine(labels[member.slug] ?? "", DESCRIPTION_CHARS);
  }
  return out;
}

/**
 * A room on the router (or one that already has lines) gives every member a line: what the person wrote, else the bot's
 * role, copied once. Runs where members arrive without the room's settings route: a room created on the router, a bot
 * brought in by an @mention. Writes only when something is missing.
 */
export async function seedRouting(
  rooms: { update(id: string, patch: Record<string, unknown>): Promise<Room> },
  room: Room,
  roster: readonly { slug: string; label?: string }[],
): Promise<Room> {
  if (room.settings.defaultResponder !== "router" && !room.routing) return room;
  const merged = mergeRouting(room, Object.fromEntries(roster.map((bot) => [bot.slug, bot.label])));
  return JSON.stringify(merged) === JSON.stringify(room.routing ?? {})
    ? room
    : rooms.update(room.id, { routing: merged });
}
