// The approvals the gateway holds (DESIGN.md, 2026-12-21 "Acesso fino"): one exact call, approved once, for a limited time. A
// request is found again by the bot and the hash of the call, so a changed value is a new request. The file is in the keys'
// folder, out of a bot's reach; it keeps the hash and what the card shows (secrets masked), never the call's arguments. It
// outlives a restart: what waited still waits, and an approval not used yet is still good until it expires.
//   GET  /api/call-approvals                              -> { requests, blocked }: what waits, and what was just answered
//   POST /api/call-approvals/:id  { decision, always? }   -> { request }
import { createHash, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import type { BlockedCall, CallApprovalView, CallState, CallSubject } from "../shared/call-approvals.mts";
import type { AlwaysSpec } from "./call-subject.mts";
import { replaceFile } from "./safe-write.mts";

export const APPROVAL_TTL_MS = 30 * 60_000;
/** How long a call is held for the person before the bot is told to ask again: under what MCP clients wait for a tool. */
export const HOLD_MS = 45_000;
/** How long an answered request still shows its receipt. */
const RECEIPT_MS = 10 * 60_000;
const BLOCKED_MS = 30 * 60_000;
const MAX_REQUESTS = 300;
/** Requests one bot may have waiting at once: past it, a new one is refused. */
export const MAX_WAITING_PER_BOT = 12;

/** JSON with its keys in order: two ways of writing the same arguments are the same call. */
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object")
    return `{${Object.keys(value)
      .filter((key) => (value as Record<string, unknown>)[key] !== undefined)
      .toSorted()
      .map((key) => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`)
      .join(",")}}`;
  return JSON.stringify(value) ?? "null";
}
export const callHash = (value: unknown) => createHash("sha256").update(canonical(value)).digest("hex");

/** A conversation a call may come from. */
export type CallPlace = {
  threadId: string;
  /** The room it is, and the channel a discussion is under; empty for a bot's own chat. */
  rooms: string[];
  /** A person's private chat with the bot. */
  privateChat: boolean;
  /** Which one, and whose; not there when that isn't on record. */
  chat?: { id: string; personId: string };
};

export type CallRequest = {
  id: string;
  bot: { slug: string; name: string };
  hash: string;
  /** What two requests must share to be "the same thing asked again, changed": the tool, or the login and its use. */
  group: string;
  subject: CallSubject;
  /** The conversations the call may come from; none when that couldn't be told. */
  from: CallPlace[];
  /** What "Always" would cover (call-subject.mts), kept as hashes; never sent to the page. */
  rule?: AlwaysSpec;
  /** A hash of each value, to tell that one changed where the card can't show it; never sent to the page. */
  prints?: Record<string, string>;
  state: CallState;
  createdAt: string;
  expiresAt: string;
  decidedAt: string | null;
  decidedBy: string | null;
};

export type NewRequest = Pick<CallRequest, "bot" | "hash" | "group" | "subject" | "from" | "rule" | "prints">;

const failure = (message: string, status: number, code?: string) =>
  Object.assign(new Error(message), { status, ...(code ? { code } : {}) });

export function createCallApprovals({
  file,
  beforeWrite = () => {},
  now = () => Date.now(),
  ttlMs = APPROVAL_TTL_MS,
  onChange = () => {},
  onAsked = () => {},
  onSettled = () => {},
  log = () => {},
}: {
  file: string;
  beforeWrite?: () => void;
  now?: () => number;
  ttlMs?: number;
  onChange?: () => void;
  /** A new request waits for a person. */
  onAsked?: (request: CallRequest) => void;
  /** A request stopped waiting; `waited`: the bot's call was still held for the answer. */
  onSettled?: (request: CallRequest, waited: boolean) => void;
  log?: (line: string) => void;
}) {
  let requests: CallRequest[] | null = null;
  let loading: Promise<CallRequest[]> | null = null;
  let saving: Promise<unknown> = Promise.resolve();
  const blocked: (BlockedCall & { time: number })[] = [];
  /** Who is waiting on each request, to be woken by its answer. */
  const waiters = new Map<string, Set<() => void>>();
  const timers = new Map<string, ReturnType<typeof setTimeout>>();

  async function load(): Promise<CallRequest[]> {
    if (requests) return requests;
    return (loading ??= (async () => {
      let list: CallRequest[] = [];
      try {
        const parsed = JSON.parse(await fs.readFile(file, "utf8")) as { requests?: unknown };
        if (Array.isArray(parsed.requests))
          list = (parsed.requests as CallRequest[]).filter(
            (one) => one && typeof one.id === "string" && typeof one.hash === "string" && one.bot && one.subject,
          );
      } catch (error) {
        // Unreadable is nothing approved: every call that asks, asks again. The next save writes a good file over it.
        if ((error as NodeJS.ErrnoException).code !== "ENOENT")
          log(`[approvals] couldn't read ${file}, so nothing in it counts: ${(error as Error).message}`);
      }
      requests = list;
      for (const one of list) if (one.state === "pending") watch(one);
      return list;
    })());
  }

  /** What an answered request no longer needs: its prints at once, what its receipt shows once that is gone. A replaced one has none. */
  function light(request: CallRequest): CallRequest {
    if (request.state === "pending" || request.state === "approved") return request;
    const { prints: _prints, rule: _rule, ...rest } = request;
    const over =
      request.state === "replaced" ||
      (request.decidedAt !== null && now() - Date.parse(request.decidedAt) > RECEIPT_MS);
    const { subject } = rest;
    return over && subject.kind === "tool" && (subject.details.length || subject.fields.length)
      ? { ...rest, subject: { ...subject, details: [], fields: [], code: [], changed: [] } }
      : rest;
  }

  function save(): Promise<void> {
    const next = saving.then(async () => {
      beforeWrite();
      await fs.mkdir(path.dirname(file), { recursive: true });
      await replaceFile(file, JSON.stringify({ version: 1, requests: requests?.map(light) }) + "\n", 0o600);
    });
    saving = next.catch((error: Error) => log(`[approvals] couldn't save: ${error.message}`));
    return next;
  }

  const wake = (id: string) => {
    for (const resume of waiters.get(id) ?? []) resume();
    waiters.delete(id);
  };

  function settle(request: CallRequest, state: CallState, by: string | null) {
    request.state = state;
    request.decidedAt = new Date(now()).toISOString();
    request.decidedBy = by;
    clearTimeout(timers.get(request.id));
    timers.delete(request.id);
    const waited = Boolean(waiters.get(request.id)?.size);
    wake(request.id);
    onSettled(request, waited);
  }

  /** What ran out of time is refused, and an approval nobody used is gone with it. */
  function sweep(list: CallRequest[]) {
    let changed = false;
    for (const request of list) {
      if (Date.parse(request.expiresAt) > now()) continue;
      if (request.state === "pending") {
        settle(request, "expired", null);
        changed = true;
      } else if (request.state === "approved") {
        request.state = "expired";
        changed = true;
      }
    }
    return changed;
  }

  function watch(request: CallRequest) {
    clearTimeout(timers.get(request.id));
    const timer = setTimeout(
      () => {
        void load().then((list) => {
          if (sweep(list)) {
            onChange();
            // Nobody waits for this save: a disk that fails is logged by `save`, never an unhandled rejection.
            return save().catch(() => {});
          }
        });
      },
      Math.max(0, Date.parse(request.expiresAt) - now()) + 5,
    );
    timer.unref?.();
    timers.set(request.id, timer);
  }

  async function current() {
    const list = await load();
    if (sweep(list)) {
      onChange();
      await save();
    }
    return list;
  }

  const newest = (list: CallRequest[], slug: string, hash: string) =>
    list.findLast((one) => one.bot.slug === slug && one.hash === hash);

  return {
    /**
     * The request for this exact call: the one waiting, approved or refused, else a new one. A request of the same thing that
     * still waited, or was approved and not used, is replaced: its values are not what the bot asks now.
     */
    async ensure(wanted: NewRequest, replaces: (before: CallRequest) => boolean = () => false): Promise<CallRequest> {
      const list = await current();
      const found = newest(list, wanted.bot.slug, wanted.hash);
      if (found && (found.state === "pending" || found.state === "approved")) return found;
      // A refusal stands for as long as the request would have: asking the same again doesn't ring again.
      if (found?.state === "denied" && Date.parse(found.expiresAt) > now()) return found;
      if (
        list.filter((one) => one.bot.slug === wanted.bot.slug && one.state === "pending").length >= MAX_WAITING_PER_BOT
      )
        throw failure("Too many approvals are already waiting for this bot.", 429, "too-many");
      for (const before of list)
        if (
          before.bot.slug === wanted.bot.slug &&
          before.group === wanted.group &&
          (before.state === "pending" || before.state === "approved") &&
          replaces(before)
        )
          settle(before, "replaced", null);
      const at = now();
      const request: CallRequest = {
        ...wanted,
        id: randomUUID(),
        state: "pending",
        createdAt: new Date(at).toISOString(),
        expiresAt: new Date(at + ttlMs).toISOString(),
        decidedAt: null,
        decidedBy: null,
      };
      list.push(request);
      for (const [index, one] of list.entries()) list[index] = light(one);
      while (list.length > MAX_REQUESTS) {
        const index = list.findIndex((one) => one.state !== "pending" && one.state !== "approved");
        list.splice(Math.max(0, index), 1);
      }
      watch(request);
      await save();
      onChange();
      onAsked(request);
      return request;
    },

    /** What of the same group still waits or was approved and not used, newest first: what a new request may differ from. */
    async related(slug: string, group: string): Promise<CallRequest[]> {
      return (await current())
        .filter(
          (one) =>
            one.bot.slug === slug && one.group === group && (one.state === "pending" || one.state === "approved"),
        )
        .toReversed();
    },
    /** Whether a bot's call is being held for this request right now. */
    held: (id: string) => Boolean(waiters.get(id)?.size),

    /**
     * Uses the approvals of these calls, all or none, once each. Decided and marked in one go, so two calls at the same moment
     * can't both use one; saved before the caller runs anything, so a restart can't run it twice.
     */
    async take(slug: string, hashes: readonly string[]): Promise<CallRequest[] | null> {
      const list = await current();
      const used: CallRequest[] = [];
      for (const hash of hashes) {
        const request = list.findLast(
          (one) => one.bot.slug === slug && one.hash === hash && one.state === "approved" && !used.includes(one),
        );
        if (!request) return null;
        used.push(request);
      }
      for (const request of used) request.state = "used";
      await save();
      onChange();
      return used;
    },

    /**
     * Resolves when one of these is answered or expires, after `ms`, or when `signal` aborts. With none there is nothing to wait for:
     * the caller leaves out what was answered before it got here.
     */
    async wait(ids: readonly string[], ms: number, signal?: AbortSignal): Promise<void> {
      if (!ids.length) return;
      const list = await current();
      if (signal?.aborted || list.some((one) => ids.includes(one.id) && one.state !== "pending")) return;
      await new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(timer);
          signal?.removeEventListener("abort", done);
          for (const id of ids) waiters.get(id)?.delete(done);
          resolve();
        };
        const timer = setTimeout(done, ms);
        signal?.addEventListener("abort", done, { once: true });
        for (const id of ids) waiters.set(id, (waiters.get(id) ?? new Set()).add(done));
      });
    },

    async get(id: string): Promise<CallRequest | null> {
      return (await current()).find((one) => one.id === id) ?? null;
    },

    /** A person's answer. Only one counts: a request no longer waiting says so. */
    async decide(id: string, decision: "approve" | "deny", by: string): Promise<CallRequest> {
      const list = await current();
      const request = list.find((one) => one.id === id);
      if (!request) throw failure("That request isn't there any more.", 404, "gone");
      if (request.state !== "pending") throw failure("That request was already answered.", 409, "answered");
      settle(request, decision === "approve" ? "approved" : "denied", by);
      await save();
      onChange();
      return request;
    },

    /** What waits, and what was answered a moment ago. */
    async recent(): Promise<CallRequest[]> {
      return (await current()).filter(
        (one) =>
          one.state === "pending" ||
          (one.state !== "replaced" && one.decidedAt !== null && now() - Date.parse(one.decidedAt) < RECEIPT_MS),
      );
    },

    block(call: Omit<BlockedCall, "at">) {
      const time = now();
      const same = blocked.findIndex(
        (one) => one.bot.slug === call.bot.slug && one.appId === call.appId && one.tool === call.tool,
      );
      if (same >= 0) blocked.splice(same, 1);
      blocked.push({ ...call, at: new Date(time).toISOString(), time });
      if (blocked.length > 100) blocked.shift();
      onChange();
    },
    blocked(): BlockedCall[] {
      return blocked.filter((one) => now() - one.time < BLOCKED_MS).map(({ time: _time, ...one }) => one);
    },
    /** A call that is allowed now is no longer "refused". */
    unblock(slug: string, appId?: string) {
      for (let i = blocked.length - 1; i >= 0; i--)
        if (blocked[i]!.bot.slug === slug && (!appId || blocked[i]!.appId === appId)) blocked.splice(i, 1);
      onChange();
    },

    /**
     * The bot's requests that match wait no more, and an approval of one that wasn't used is gone: what it was asked for needs none
     * now, and an old yes must not be there once it does again. A call still held for one looks again at what the bot may do.
     */
    async release(slug: string, matches: (request: CallRequest) => boolean) {
      let changed = false;
      for (const request of await current())
        if (
          request.bot.slug === slug &&
          (request.state === "pending" || request.state === "approved") &&
          matches(request)
        ) {
          settle(request, "replaced", null);
          changed = true;
        }
      if (!changed) return;
      await save();
      onChange();
    },

    /** A bot that goes takes its requests with it. */
    async forget(slug: string) {
      const list = await load();
      for (const request of list.filter((one) => one.bot.slug === slug)) {
        if (request.state === "pending" || request.state === "approved") settle(request, "replaced", null);
        list.splice(list.indexOf(request), 1);
      }
      await save();
      onChange();
    },
  };
}
export type CallApprovals = ReturnType<typeof createCallApprovals>;

export const viewOf = (
  request: CallRequest,
  { mayAnswer, mayAlways }: { mayAnswer: boolean; mayAlways: boolean },
): CallApprovalView => ({
  id: request.id,
  bot: request.bot,
  state: request.state,
  createdAt: request.createdAt,
  expiresAt: request.expiresAt,
  decidedAt: request.decidedAt,
  decidedBy: request.decidedBy,
  subject: request.subject,
  from: (request.from ?? []).map(({ threadId, rooms }) => ({ threadId, roomId: rooms[0] ?? null })),
  mayAnswer,
  mayAlways,
});

// ---------- routes ----------

/** Who is asking, as far as approvals go. */
export type Approver = {
  name: string;
  /** May this one answer this request? Only who may approve there. */
  mayAnswer: (request: CallRequest) => boolean;
  /** Whether "Always" is theirs to give: more freedom for a bot is only the server owner's. */
  mayAlways: boolean;
  /** Whether refused calls of this bot are theirs to open. */
  manages: (slug: string) => boolean;
};

const ROUTE = /^\/api\/call-approvals\/([0-9a-f-]{36})$/u;

export function createCallApprovalRoutes({
  approvals,
  approver,
  send,
  readBody,
  requireJson,
  checkOrigin,
  always = async () => {},
  answered = () => {},
}: {
  approvals: CallApprovals;
  approver: (req: IncomingMessage) => Promise<Approver>;
  send: (res: ServerResponse, status: number, body: unknown, headers?: Record<string, string>) => void;
  readBody: (req: IncomingMessage, limit?: number) => Promise<any>;
  requireJson: (req: IncomingMessage) => void;
  checkOrigin: (req: IncomingMessage) => boolean;
  /** Makes the request's limited "Always", once this yes was the answer that counted. */
  always?: (request: CallRequest) => Promise<void>;
  /** A person answered, for the action log. */
  answered?: (req: IncomingMessage, request: CallRequest, decision: "approve" | "deny", always: boolean) => void;
}) {
  const noStore = { "cache-control": "no-store" };
  return {
    async handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
      if (url.pathname === "/api/call-approvals" && req.method === "GET") {
        const who = await approver(req);
        const requests = (await approvals.recent())
          .filter((request) => who.mayAnswer(request))
          .map((request) => viewOf(request, { mayAnswer: true, mayAlways: who.mayAlways }));
        const blocked = approvals.blocked().filter((call) => who.manages(call.bot.slug));
        return (send(res, 200, { requests, blocked }, noStore), true);
      }
      const id = ROUTE.exec(url.pathname)?.[1];
      if (!id || req.method !== "POST") return false;
      if (!checkOrigin(req)) return (send(res, 403, { error: "forbidden origin" }), true);
      requireJson(req);
      const body = (await readBody(req, 1 << 10)) ?? {};
      if (body.decision !== "approve" && body.decision !== "deny")
        return (send(res, 400, { error: "Send decision: approve or deny." }, noStore), true);
      const who = await approver(req);
      const request = await approvals.get(id);
      // A request someone may not answer is not there for them.
      if (!request || !who.mayAnswer(request))
        return (send(res, 404, { error: "That request isn't there any more.", code: "gone" }, noStore), true);
      const forever = body.always === true && body.decision === "approve";
      if (forever && (!who.mayAlways || request.subject.kind !== "tool" || !request.subject.limit))
        return (send(res, 403, { error: "This can't be allowed for always.", code: "no-always" }, noStore), true);
      try {
        const done = await approvals.decide(id, body.decision, who.name);
        // Only now: a refusal given at the same moment by someone else leaves no rule behind.
        const saved =
          forever &&
          (await always(done).then(
            () => true,
            () => false,
          ));
        answered(req, done, body.decision, saved);
        return (
          send(
            res,
            200,
            {
              request: viewOf(done, { mayAnswer: true, mayAlways: who.mayAlways }),
              ...(forever && !saved ? { alwaysFailed: true } : {}),
            },
            noStore,
          ),
          true
        );
      } catch (error) {
        const failed = error as { status?: number; code?: string; message?: string };
        if (!failed.status) throw error;
        const now = await approvals.get(id);
        return (
          send(
            res,
            failed.status,
            {
              error: failed.message,
              code: failed.code,
              ...(now ? { request: viewOf(now, { mayAnswer: true, mayAlways: who.mayAlways }) } : {}),
            },
            noStore,
          ),
          true
        );
      }
    },
  };
}
