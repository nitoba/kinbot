// (#306 stage 0.3) Which Vault items each bot may see and use. Every bot used to list and fill every item; now each has its own
// list, kept in the keys' folder, which no bot reads or writes (never in bot.json, which sits in the bot's folder).
//
// An install that had bots before this list existed keeps today's behaviour: at the first start the bots there get "all" (`seed`),
// every bot folder and adopted project included, even one whose bot.json can't be read or whose disk isn't mounted. The file
// keeps when that was (`seededAt`): a bot with no entry whose folder was made before then (`createdAt`, the folder's birth time,
// which a bot can't set back) was there too, and gets "all" as well. A bot made later is written down with none as it is made,
// until the owner picks items in its Access tab; one with no entry made after the seed (by an older Kinbot put back, say) has
// none too. A bot keeps what it saves itself (`vault_save_login`, `vault_save_contact`). A file that is there but can't be read
// gives no bot anything (fail closed); only a file that isn't there at all, before the first start wrote it, means "every item",
// as before, and a change then seeds first, so the other bots never drop to none. An older Kinbot ignores the file.
//   GET /api/bots/:slug/vault          -> { items: "all" | string[], later?: true }. `later`: a list that takes in the items saved later
//   PUT /api/bots/:slug/vault          { items: "all" | string[], shown?: string[], later?: true } -> the same. `shown`: the items the owner's
//                                      dialog listed; an item the bot may use that it didn't list (one it saved meanwhile) stays
import { promises as fs } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { MORE_ACCESS_REFUSED } from "./gate.mts";
import { replaceFile } from "./safe-write.mts";

/** Every item, or the ids of the ones the bot may use. */
export type VaultGrant = "all" | readonly string[];
type Saved = {
  version: 1;
  seededAt?: string;
  /**
   * Bots with every item but these. Their `bots` entry is the list as it was then, which is all a Kinbot from before this reads: it
   * never gives back what was taken away.
   */
  except?: Record<string, readonly string[]>;
  bots: Record<string, VaultGrant>;
};
/** A file that is there but can't be read: no bot may use anything, and nothing is written over it from a guess. */
type Unreadable = { version: 1; except?: undefined; bots: Record<string, never>; unreadable: true };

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
  existingBots,
  everyItem = async () => [],
  createdAt = async () => null,
  beforeWrite = () => {},
  log = () => {},
}: {
  file: string;
  /** Every bot there is now, by its folder, whatever its bot.json says: they keep every item at the first start. */
  existingBots: () => Promise<readonly string[]>;
  /** Every Vault item's id. */
  everyItem?: () => Promise<readonly string[]>;
  /** When a bot's folder was made (ms), from a source the bot can't set back, or null when that isn't known. */
  createdAt?: (slug: string) => Promise<number | null>;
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
  async function read(): Promise<Saved | Unreadable | null> {
    let text: string;
    try {
      text = await fs.readFile(file, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      log(`[vault] Couldn't read ${file}, so no bot may use Vault items: ${(error as Error).message}`);
      return { version: 1, bots: {}, unreadable: true };
    }
    try {
      const parsed = JSON.parse(text) as { bots?: unknown; seededAt?: unknown };
      const bots: Record<string, VaultGrant> = {};
      const seededAt = typeof parsed.seededAt === "string" && Date.parse(parsed.seededAt) ? parsed.seededAt : undefined;
      if (parsed.bots && typeof parsed.bots === "object" && !Array.isArray(parsed.bots))
        for (const [slug, grant] of Object.entries(parsed.bots)) {
          const ok = SLUG.test(slug) ? parseGrant(grant) : null;
          if (ok) bots[slug] = ok;
        }
      const except: Record<string, readonly string[]> = {};
      for (const [slug, ids] of Object.entries((parsed as { except?: Record<string, unknown> }).except ?? {})) {
        const without = parseGrant(ids);
        if (bots[slug] && Array.isArray(without)) except[slug] = without;
      }
      return { version: 1, ...(seededAt ? { seededAt } : {}), except, bots };
    } catch {
      log(`[vault] ${file} isn't readable JSON, so no bot may use Vault items.`);
      return { version: 1, bots: {}, unreadable: true };
    }
  }
  async function save(next: Saved) {
    beforeWrite();
    await replaceFile(file, JSON.stringify(next, null, 2) + "\n", 0o600);
  }
  /** The first start's list: every bot there now keeps every item. */
  async function seeded(): Promise<Saved> {
    const slugs = (await existingBots()).filter((slug) => SLUG.test(slug));
    return {
      version: 1,
      seededAt: new Date().toISOString(),
      bots: Object.fromEntries(slugs.map((slug) => [slug, "all" as const])),
    };
  }
  /** A bot's entry; with none, "all" when its folder is older than the list (it was there), else none. */
  async function grantIn(saved: Saved, slug: string): Promise<VaultGrant> {
    const without = saved.except?.[slug];
    if (without) return (await everyItem()).filter((id) => !without.includes(id)).toSorted();
    const entry = saved.bots[slug];
    if (entry) return entry;
    const since = saved.seededAt ? Date.parse(saved.seededAt) : NaN;
    if (!Number.isFinite(since)) return [];
    const made = await createdAt(slug).catch(() => null);
    return typeof made === "number" && made > 0 && made < since ? "all" : [];
  }
  async function change(
    slug: string,
    edit: (now: VaultGrant) => VaultGrant | undefined | Promise<VaultGrant | undefined>,
    /** What it is left without from now on, when it has everything else; asked with what it is without now. */
    without: (now: readonly string[] | null, grant: VaultGrant) => readonly string[] | null = () => null,
  ) {
    // No file yet (the first start couldn't write it): seed first, or a change would leave every other bot with none.
    const saved = await read();
    if (saved && "unreadable" in saved)
      throw new Error(
        `Kinbot couldn't read ${file}, so the bots' Vault lists can't change until it is fixed or removed.`,
      );
    const now = saved ?? (await seeded());
    const before = now.bots[slug];
    const had = await grantIn(now, slug);
    const after = await edit(had);
    const but = without(now.except?.[slug] ?? null, had);
    if (saved && after === before && !but && !now.except?.[slug]) return after;
    const bots = { ...now.bots };
    const { [slug]: _was, ...except } = now.except ?? {};
    if (but) except[slug] = but;
    if (after === undefined) delete bots[slug];
    else bots[slug] = after;
    await save({ ...now, except, bots });
    return after;
  }
  return {
    /** What the bot may use. Not in the queue: a tool call must never wait behind a save. */
    async itemsFor(slug: string): Promise<VaultGrant> {
      const saved = await read();
      return saved === null ? "all" : grantIn(saved, slug);
    },
    /**
     * At every start: with no file yet, the bots there keep every item and the file is written, so a bot made from now on starts with
     * none. Returns whether it wrote the file.
     */
    seed: () =>
      exclusive(async () => {
        if ((await read()) !== null) return false;
        await save(await seeded());
        return true;
      }),
    /**
     * The owner's choice. `shown`: the items the dialog listed, when it sends them; one the bot may use now that it didn't list (saved
     * while it was open) stays. `itemIds` names every item, for a bot that had them all. `later`: every item but the ones shown and not
     * chosen, so the ones saved later too.
     */
    set: (
      slug: string,
      grant: VaultGrant,
      {
        shown,
        itemIds,
        later = false,
      }: { shown?: readonly string[]; itemIds?: () => Promise<readonly string[]>; later?: boolean } = {},
    ) =>
      exclusive(() =>
        change(
          slug,
          async (now) => {
            if (grant === "all" || !shown) return grant;
            const had = now === "all" ? ((await itemIds?.()) ?? []) : now;
            const kept = had.filter((id) => !shown.includes(id));
            return [...new Set([...grant, ...kept])].toSorted();
          },
          (but) =>
            later && shown && grant !== "all"
              ? [
                  ...new Set([
                    ...(but ?? []).filter((id) => !shown.includes(id)),
                    ...shown.filter((id) => !grant.includes(id)),
                  ]),
                ].toSorted()
              : null,
        ),
      ) as Promise<VaultGrant>,
    /** Whether the bot's list takes in the items saved later, without being "all". */
    takesLater: async (slug: string) => Boolean((await read())?.except?.[slug]),
    /** An item the bot just saved is its own to use. */
    add: (slug: string, id: string) =>
      exclusive(() =>
        change(
          slug,
          (now) => (now === "all" ? now : [...new Set([...now, id])].toSorted()),
          (but) => but && but.filter((one) => one !== id),
        ).then(() => {}),
      ),
    /** Takes these away and nothing else: a bot with every item keeps every other one, and the ones saved later. */
    take: (slug: string, ids: readonly string[]) =>
      exclusive(async () => {
        const every = await everyItem();
        return change(
          slug,
          (now) => (now === "all" ? every : now).filter((id) => !ids.includes(id)).toSorted(),
          (but, now) => (but || now === "all" ? [...new Set([...(but ?? []), ...ids])].toSorted() : null),
        );
      }) as Promise<VaultGrant>,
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
  itemIds,
  people = async () => null,
  audit = () => {},
}: {
  access: VaultAccess;
  send: (res: ServerResponse, status: number, body: unknown, headers?: Record<string, string | string[]>) => void;
  readBody: (req: IncomingMessage, limit?: number) => Promise<any>;
  requireJson: (req: IncomingMessage) => void;
  checkOrigin: (req: IncomingMessage) => boolean;
  getBot: (slug: string) => Promise<{ slug: string } | null>;
  /** Every Vault item's id. */
  itemIds?: () => Promise<readonly string[]>;
  /** (custom roles) The items somebody invited is told of; null for the server's owner. */
  people?: (req: IncomingMessage) => Promise<ReadonlySet<string> | null>;
  audit?: (slug: string, grant: VaultGrant, req: IncomingMessage) => void;
}) {
  const noStore = { "cache-control": "no-store" };
  return {
    async handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
      const slug = /^\/api\/bots\/([a-z0-9][a-z0-9-]{0,62})\/vault$/u.exec(url.pathname)?.[1];
      if (!slug) return false;
      if (req.method !== "GET" && req.method !== "PUT") return (send(res, 405, { error: "Method not allowed" }), true);
      if (!(await getBot(slug))) return (send(res, 404, { error: "Bot not found" }), true);
      /** The bot's list as the one asking is told it. */
      const told = async (grant: VaultGrant, theirs: ReadonlySet<string> | null): Promise<VaultGrant> => {
        if (!theirs) return grant;
        const all = grant === "all" ? ((await itemIds?.()) ?? []) : grant;
        return all.filter((id) => theirs.has(id));
      };
      if (req.method === "GET") {
        const theirs = await people(req);
        const items = await told(await access.itemsFor(slug), theirs);
        const later = !theirs && (await access.takesLater(slug));
        return (send(res, 200, { items, ...(later ? { later } : {}) }, noStore), true);
      }
      if (!checkOrigin(req)) return (send(res, 403, { error: "forbidden origin" }), true);
      requireJson(req);
      const body = await readBody(req);
      const grant = parseGrant(body?.items);
      const shown = body?.shown === undefined ? undefined : parseGrant(body.shown);
      if (!grant || shown === null || shown === "all")
        return (send(res, 400, { error: 'Send items: "all" or a list of Vault item ids.' }), true);
      // Somebody invited takes logins away from a bot. Giving one is the server owner's, or whose who typed it (role-vault.mts).
      const theirs = await people(req);
      if (theirs) {
        const had = await told(await access.itemsFor(slug), theirs);
        if (grant === "all" || grant.some((id) => !had.includes(id)))
          return (send(res, 403, MORE_ACCESS_REFUSED, noStore), true);
      }
      const saved = theirs
        ? await access.take(
            slug,
            [...theirs].filter((id) => !mayUse(grant, id)),
          )
        : await access.set(slug, grant, { ...(shown ? { shown } : {}), itemIds, later: body.later === true });
      audit(slug, saved, req);
      return (send(res, 200, { items: await told(saved, theirs) }, noStore), true);
    },
  };
}
