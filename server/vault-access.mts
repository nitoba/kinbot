// (#306 stage 0.3) Which Vault items each bot may see and use. Every bot used to list and fill every item; now each has its own
// list, kept in the keys' folder, which no bot reads or writes (never in bot.json, which sits in the bot's folder).
//
// An install that had bots before this list existed keeps today's behaviour: at the first start the bots there get "all" (`seed`).
// A bot made later starts with none, until the owner picks items in its Access tab. A bot keeps what it saves itself
// (`vault_save_login`, `vault_save_contact`). A file that is there but can't be read gives no bot anything (fail closed); only a
// file that isn't there at all, before the first start wrote it, means "every item", as before. An older Kinbot ignores the file.
//   GET /api/bots/:slug/vault          -> { items: "all" | string[] }
//   PUT /api/bots/:slug/vault          { items: "all" | string[] } -> the same
import { promises as fs } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { replaceFile } from "./safe-write.mts";

/** Every item, or the ids of the ones the bot may use. */
export type VaultGrant = "all" | readonly string[];
type Saved = { version: 1; bots: Record<string, VaultGrant> };

const ID = /^[\w-]{1,64}$/u;
const SLUG = /^[a-z0-9][a-z0-9-]{0,62}$/u;
const MAX_ITEMS = 5000;

/** A grant as it was sent or stored: "all", or a list of item ids (anything else is none). */
export function parseGrant(value: unknown): VaultGrant | null {
  if (value === "all") return "all";
  if (!Array.isArray(value) || value.length > MAX_ITEMS) return null;
  if (value.some((id) => typeof id !== "string" || !ID.test(id))) return null;
  return [...new Set(value as string[])].toSorted();
}

export const mayUse = (grant: VaultGrant, id: string) => grant === "all" || grant.includes(id);

export function createVaultAccess({
  file,
  beforeWrite = () => {},
  log = () => {},
}: {
  file: string;
  /** Run before every write: it throws when the folder is no longer the real, closed one (`assertAppKeys`). */
  beforeWrite?: () => void;
  log?: (line: string) => void;
}) {
  let pending: Promise<unknown> = Promise.resolve();
  function exclusive<T>(operation: () => Promise<T>): Promise<T> {
    const result = pending.then(operation);
    pending = result.catch(() => {});
    return result;
  }
  /** null: no file yet (an install from before the list). A file that can't be read is an empty list. */
  async function read(): Promise<Saved | null> {
    let text: string;
    try {
      text = await fs.readFile(file, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      log(`[vault] Couldn't read ${file}, so no bot may use Vault items: ${(error as Error).message}`);
      return { version: 1, bots: {} };
    }
    try {
      const parsed = JSON.parse(text) as { bots?: unknown };
      const bots: Record<string, VaultGrant> = {};
      if (parsed.bots && typeof parsed.bots === "object" && !Array.isArray(parsed.bots))
        for (const [slug, grant] of Object.entries(parsed.bots)) {
          const ok = SLUG.test(slug) ? parseGrant(grant) : null;
          if (ok) bots[slug] = ok;
        }
      return { version: 1, bots };
    } catch {
      log(`[vault] ${file} isn't readable JSON, so no bot may use Vault items.`);
      return { version: 1, bots: {} };
    }
  }
  async function save(next: Saved) {
    beforeWrite();
    await replaceFile(file, JSON.stringify(next, null, 2) + "\n", 0o600);
  }
  async function change(slug: string, edit: (now: VaultGrant | undefined) => VaultGrant | undefined) {
    const now = (await read()) ?? { version: 1 as const, bots: {} };
    const before = now.bots[slug];
    const after = edit(before);
    if (after === before) return after;
    const bots = { ...now.bots };
    if (after === undefined) delete bots[slug];
    else bots[slug] = after;
    await save({ version: 1, bots });
    return after;
  }
  return {
    /** What the bot may use. Not in the queue: a tool call must never wait behind a save. */
    async itemsFor(slug: string): Promise<VaultGrant> {
      const saved = await read();
      return saved === null ? "all" : (saved.bots[slug] ?? []);
    },
    /**
     * At every start: with no file yet, the bots there keep every item and the file is written, so a bot made from now on starts with
     * none. Returns whether it wrote the file.
     */
    seed: (slugs: readonly string[]) =>
      exclusive(async () => {
        if ((await read()) !== null) return false;
        await save({ version: 1, bots: Object.fromEntries(slugs.map((slug) => [slug, "all" as const])) });
        return true;
      }),
    set: (slug: string, grant: VaultGrant) => exclusive(() => change(slug, () => grant).then(() => grant)),
    /** An item the bot just saved is its own to use. */
    add: (slug: string, id: string) =>
      exclusive(() =>
        change(slug, (now) => (now === "all" ? now : [...new Set([...(now ?? []), id])].toSorted())).then(() => {}),
      ),
    /** A bot that goes takes its list with it, or one made later with its name would have it. */
    forget: (slug: string) => exclusive(() => change(slug, () => undefined).then(() => {})),
  };
}
export type VaultAccess = ReturnType<typeof createVaultAccess>;

export function createVaultAccessRoutes({
  access,
  send,
  readBody,
  requireJson,
  checkOrigin,
  getBot,
  audit = () => {},
}: {
  access: VaultAccess;
  send: (res: ServerResponse, status: number, body: unknown, headers?: Record<string, string | string[]>) => void;
  readBody: (req: IncomingMessage, limit?: number) => Promise<any>;
  requireJson: (req: IncomingMessage) => void;
  checkOrigin: (req: IncomingMessage) => boolean;
  getBot: (slug: string) => Promise<{ slug: string } | null>;
  audit?: (slug: string, grant: VaultGrant) => void;
}) {
  const noStore = { "cache-control": "no-store" };
  return {
    async handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
      const slug = /^\/api\/bots\/([a-z0-9][a-z0-9-]{0,62})\/vault$/u.exec(url.pathname)?.[1];
      if (!slug) return false;
      if (req.method !== "GET" && req.method !== "PUT") return (send(res, 405, { error: "Method not allowed" }), true);
      if (!(await getBot(slug))) return (send(res, 404, { error: "Bot not found" }), true);
      if (req.method === "GET") return (send(res, 200, { items: await access.itemsFor(slug) }, noStore), true);
      if (!checkOrigin(req)) return (send(res, 403, { error: "forbidden origin" }), true);
      requireJson(req);
      const body = await readBody(req);
      const grant = parseGrant(body?.items);
      if (!grant) return (send(res, 400, { error: 'Send items: "all" or a list of Vault item ids.' }), true);
      await access.set(slug, grant);
      audit(slug, grant);
      return (send(res, 200, { items: grant }, noStore), true);
    },
  };
}
