// Vault logins that ask before each use (DESIGN.md, 2026-12-21 "Acesso fino"). Which ones do is kept in the keys' folder, out
// of a bot's reach; a file that can't be read, or that was there and is gone, makes every login ask, until the owner resets it on screen. Every way a bot has of
// using a login (vault-mcp.mts: filling the password or the username, writing a token file) passes here first: one approval of
// one use on one site, from the gateway's own list of approvals (call-approvals.mts). Signing in is one use: the same approval
// fills the username and the password on that site, once each, within two minutes.
//   GET  /api/vault-asks                 -> VaultAsksAnswer
//   PUT  /api/vault/:id/ask  { ask }     -> { ask }   (turning it off is the server owner's; someone invited only turns it on)
//   POST /api/vault-asks/reset           -> { ok }    (every login asks again; the unreadable file is kept aside)
import { promises as fs } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { callHash, HOLD_MS, type CallApprovals, type CallPlace } from "./call-approvals.mts";
import { plain } from "./call-subject.mts";
import { askedByPerson, MORE_ACCESS_REFUSED } from "./gate.mts";
import { createExistedMark } from "./existed-mark.mts";
import { replaceFile } from "./safe-write.mts";
import type { VaultAsksAnswer, VaultAskView } from "../shared/vault-asks.mts";

const ID = /^[\w-]{1,64}$/u;
/** How long the other half of a sign-in (the username, or the password) stays covered by its approval. */
const SIGN_IN_MS = 2 * 60_000;

type Saved = { version: 1; items: Record<string, VaultAskView> };

const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

function parse(value: unknown): Saved | null {
  if (!record(value) || value.version !== 1 || !record(value.items)) return null;
  for (const [id, item] of Object.entries(value.items))
    if (!ID.test(id) || !record(item) || typeof item.ask !== "boolean") return null;
  return value as Saved;
}

/** Whether some login asks: a list that says none does is no loss. */
const decided = ({ items }: Saved) => Object.values(items).some((item) => item.ask);

export function createVaultAskStore({
  file,
  markFile,
  beforeWrite = () => {},
  log = () => {},
}: {
  file: string;
  /** Where it is written, away from `file`, that `file` was made once. */
  markFile?: string;
  beforeWrite?: () => void;
  log?: (line: string) => void;
}) {
  const mark = createExistedMark(markFile, log);
  let chain: Promise<unknown> = Promise.resolve();
  const exclusive = <T,>(job: () => Promise<T>): Promise<T> => {
    const next = chain.then(job);
    chain = next.catch(() => {});
    return next;
  };
  async function read(): Promise<Saved | "unreadable"> {
    let text: string;
    try {
      text = await fs.readFile(file, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        if (!(await mark.isThere())) return { version: 1, items: {} };
        log(`[vault] ${file} is gone, so every login asks.`);
        return "unreadable";
      }
      log(`[vault] couldn't read ${file}, so every login asks: ${(error as Error).message}`);
      return "unreadable";
    }
    try {
      const parsed = parse(JSON.parse(text));
      if (parsed) {
        if (decided(parsed)) await mark.put();
        return parsed;
      }
    } catch {}
    log(`[vault] ${file} isn't what Kinbot wrote, so every login asks.`);
    return "unreadable";
  }
  async function save(next: Saved) {
    beforeWrite();
    await fs.mkdir(path.dirname(file), { recursive: true });
    await replaceFile(file, JSON.stringify(next, null, 2) + "\n", 0o600);
    if (decided(next)) await mark.put();
  }
  const change = (id: string, edit: (item: VaultAskView) => VaultAskView) =>
    exclusive(async () => {
      const now = await read();
      if (now === "unreadable")
        throw Object.assign(new Error("Kinbot can't read which logins ask. Reset that first."), {
          status: 409,
          code: "unreadable",
        });
      await save({ version: 1, items: { ...now.items, [id]: edit(now.items[id] ?? { ask: false }) } });
    });
  return {
    async view(): Promise<VaultAsksAnswer> {
      const now = await exclusive(read);
      if (now !== "unreadable") return { unreadable: false, items: now.items };
      const missing = await fs.access(file).then(
        () => false,
        (error: NodeJS.ErrnoException) => error.code === "ENOENT",
      );
      return { unreadable: true, missing, items: {} };
    },
    /** Whether this login asks. What can't be read, asks. */
    async asks(id: string): Promise<boolean> {
      const now = await exclusive(read);
      return now === "unreadable" || now.items[id]?.ask === true;
    },
    set: (id: string, ask: boolean) => change(id, (item) => ({ ...item, ask })),
    used: (id: string, last: NonNullable<VaultAskView["last"]>) => change(id, (item) => ({ ...item, last })),
    /** The way out of a file that can't be read: every login there is asks, and the old file is kept aside. */
    reset: (ids: readonly string[]) =>
      exclusive(async () => {
        await fs.rename(file, `${file}.unreadable-${Date.now()}`).catch(() => {});
        await save({ version: 1, items: Object.fromEntries(ids.map((id) => [id, { ask: true }])) });
      }),
    forget: (id: string) =>
      exclusive(async () => {
        const now = await read();
        if (now === "unreadable" || !now.items[id]) return;
        const { [id]: _gone, ...items } = now.items;
        await save({ version: 1, items });
      }),
  };
}
export type VaultAskStore = ReturnType<typeof createVaultAskStore>;

/**
 * Turns on here the switch of every one of these logins that had it in another profile's file (all of them when that file
 * can't be read): for a profile moved into this install.
 */
export async function carryAsks(from: VaultAskStore, to: VaultAskStore, ids: readonly string[]) {
  for (const id of ids) if (await from.asks(id)) await to.set(id, true);
}

/** How a bot is about to use a login: typing one of its fields into a page, or taking its token in a file. */
export type VaultUse = "password" | "username" | "secret-file";
export type UseVerdict = { asked: false } | { asked: true; refused: string | null };

export function createVaultUseGate({
  store,
  approvals,
  botName,
  origin = async () => [],
  holdMs = HOLD_MS,
  now = () => Date.now(),
}: {
  store: VaultAskStore;
  approvals: Pick<CallApprovals, "ensure" | "take" | "wait" | "get">;
  botName: (slug: string) => Promise<string>;
  /** The conversations a use may come from (call-origin.mts), of `threadId` when it is known. */
  origin?: (slug: string, threadId?: string | null) => Promise<CallPlace[]>;
  holdMs?: number;
  now?: () => number;
}) {
  /** The half of an approved sign-in not typed yet: the bot, the login and the site it was approved for. */
  const signingIn = new Map<string, { left: Set<VaultUse>; until: number; by: string }>();

  /**
   * Before a bot uses a login on a site: nothing when the login doesn't ask; else the person's answer for that one use. A request
   * nobody answered in time is refused.
   */
  async function use(
    slug: string,
    item: { id: string; title?: string },
    field: VaultUse,
    site: string,
    threadId?: string | null,
  ): Promise<UseVerdict> {
    if (!(await store.asks(item.id))) return { asked: false };
    const kind = field === "secret-file" ? "secret-file" : "sign-in";
    const key = `${slug}\n${item.id}\n${site}`;
    const open = kind === "sign-in" ? signingIn.get(key) : undefined;
    if (open && open.until > now() && open.left.delete(field)) return { asked: true, refused: null };
    const hash = callHash({ vault: item.id, use: kind, site });
    const approved = async () => {
      const taken = await approvals.take(slug, [hash]);
      if (!taken) return false;
      const by = taken[0]!.decidedBy ?? "";
      if (kind === "sign-in")
        signingIn.set(key, {
          left: new Set((["username", "password"] as const).filter((one) => one !== field)),
          until: now() + SIGN_IN_MS,
          by,
        });
      await store.used(item.id, { at: new Date(now()).toISOString(), by, bot: await botName(slug) }).catch(() => {});
      return true;
    };
    if (await approved()) return { asked: true, refused: null };
    const title = plain(item.title ?? "").slice(0, 120) || site;
    const request = await approvals.ensure({
      bot: { slug, name: await botName(slug) },
      hash,
      group: `vault:${item.id}:${kind}`,
      from: await origin(slug, threadId).catch(() => []),
      subject: { kind: "vault", itemId: item.id, title, site: plain(site).slice(0, 200), use: kind },
    });
    if (request.state === "pending") await approvals.wait([request.id], holdMs);
    if (await approved()) return { asked: true, refused: null };
    const state = (await approvals.get(request.id))?.state;
    return {
      asked: true,
      refused:
        state === "denied"
          ? "The person refused this use of the login. Nothing was typed or written. Don't try another way; tell them."
          : state === "expired"
            ? "Nobody answered in time, so it counts as refused. Nothing was typed or written."
            : "This login asks a person before each use. Waiting for their answer in Kinbot; nothing was typed or written. Call it again the same way to go on.",
    };
  }

  return { use };
}
export type VaultUseGate = ReturnType<typeof createVaultUseGate>;

// ---------- routes ----------

const ITEM = /^\/api\/vault\/([\w-]{1,64})\/ask$/u;

export function createVaultAskRoutes({
  store,
  send,
  readBody,
  requireJson,
  checkOrigin,
  loginIds,
  visible = () => () => true,
  changed = () => {},
  wasReset = () => {},
  isPerson = askedByPerson,
}: {
  store: VaultAskStore;
  send: (res: ServerResponse, status: number, body: unknown, headers?: Record<string, string>) => void;
  readBody: (req: IncomingMessage, limit?: number) => Promise<any>;
  requireJson: (req: IncomingMessage) => void;
  checkOrigin: (req: IncomingMessage) => boolean;
  /** Every login in the Vault. */
  loginIds: () => Promise<readonly string[]>;
  /** The items this request's organization holds. */
  visible?: (req: IncomingMessage) => ((id: string) => boolean) | Promise<(id: string) => boolean>;
  /** A switch was turned, for the action log and what the bots already have of that login. */
  changed?: (req: IncomingMessage, id: string, ask: boolean) => void | Promise<void>;
  /** Every one of these logins asks from now on. */
  wasReset?: (req: IncomingMessage, ids: readonly string[]) => void | Promise<void>;
  /** Someone invited, not the server's owner: they only turn a switch on. */
  isPerson?: (req: IncomingMessage) => boolean;
}) {
  const noStore = { "cache-control": "no-store" };
  return {
    async handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
      if (url.pathname === "/api/vault-asks" && req.method === "GET") {
        const answer = await store.view();
        const inScope = await visible(req);
        const items = Object.fromEntries(Object.entries(answer.items).filter(([id]) => inScope(id)));
        return (send(res, 200, { ...answer, items }, noStore), true);
      }
      const reset = url.pathname === "/api/vault-asks/reset" && req.method === "POST";
      const id = req.method === "PUT" ? ITEM.exec(url.pathname)?.[1] : undefined;
      if (!reset && !id) return false;
      if (!checkOrigin(req)) return (send(res, 403, { error: "forbidden origin" }), true);
      requireJson(req);
      if (reset) {
        if (isPerson(req)) return (send(res, 403, MORE_ACCESS_REFUSED, noStore), true);
        const ids = await loginIds();
        await store.reset(ids);
        await wasReset(req, ids);
        return (send(res, 200, { ok: true }, noStore), true);
      }
      const body = (await readBody(req, 1 << 10)) ?? {};
      if (typeof body.ask !== "boolean") return (send(res, 400, { error: "Send ask: true or false." }), true);
      if (!body.ask && isPerson(req)) return (send(res, 403, MORE_ACCESS_REFUSED, noStore), true);
      if (!(await loginIds()).includes(id!) || !(await visible(req))(id!))
        return (send(res, 404, { error: "No login with that id." }, noStore), true);
      try {
        await store.set(id!, body.ask);
      } catch (error) {
        const failed = error as { status?: number; code?: string; message?: string };
        if (!failed.status) throw error;
        return (send(res, failed.status, { error: failed.message, code: failed.code }, noStore), true);
      }
      await changed(req, id!, body.ask);
      return (send(res, 200, { ask: body.ask }, noStore), true);
    },
  };
}
