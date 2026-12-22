// What each bot may do in each app, kept and read (DESIGN.md, 2026-12-21 "Acesso fino"; the rules are shared/tool-access.mts and
// the calls are checked in tool-gate.mts). The settings are in the keys' folder, out of a bot's reach.
//
// Bots and apps that were there before this existed stay as they were: at the first start the bots are written down, and at the
// first list of each Executor the apps it has, signed in or not. A bot made later, or an app added later, starts at the defaults.
// A file that is there but can't be read, or that was there and is gone (`existed-mark.mts`), refuses every limited path (fail
// closed) until the owner resets it on screen.
//   GET  /api/bots/:slug/tool-access                      -> ToolAccessView
//   PUT  /api/bots/:slug/tool-access  { app, level }      -> ToolAccessView   (level: a preset, "custom", or null: as before)
//   PUT  /api/bots/:slug/tool-access  { app, tool, level }-> ToolAccessView   (one tool: "no" | "ask" | "yes")
//   PUT  /api/bots/:slug/tool-access  { noLimits }        -> ToolAccessView   ("No limits": on is the server's owner's alone)
//   POST /api/tool-access/reset                           -> { ok }           (the server's owner: every bot goes to the defaults)
import { promises as fs } from "node:fs";
import path from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  classifyTool,
  isAppLevel,
  isToolLevel,
  loosens,
  parseSetting,
  toolState,
  toolTitle,
  withLevel,
  withTool,
  type AppLevel,
  type AppSetting,
  type AppState,
  type AppView,
  type HearsFrom,
  type KnownTool,
  type ToolAccessView,
  type ToolFacts,
  type ToolLevel,
  type ToolMark,
  type ToolView,
} from "../shared/tool-access.mts";
import { randomUUID } from "node:crypto";
import { callHash } from "./call-approvals.mts";
import { covers, limitOf, type AlwaysSpec } from "./call-subject.mts";
import { askedByOwner, askedByPerson, MORE_ACCESS_REFUSED } from "./gate.mts";
import { createExistedMark } from "./existed-mark.mts";
import { HEARS_IN_DOUBT } from "./hears-from.mts";
import { replaceFile } from "./safe-write.mts";
import { withTimeout } from "./timeout.mts";

const failure = (message: string, status: number, code?: string) =>
  Object.assign(new Error(message), { status, ...(code ? { code } : {}) });

// ---------- the file ----------

export type BotAccess = { apps: Record<string, AppSetting> };
/** A limited "Always" as it is kept: what it covers (call-subject.mts), when and by whom. */
export type AlwaysRule = AlwaysSpec & { id: string; at: string; by: string };
export type AccessFile = {
  version: 1;
  seededAt: string;
  /** The bots there were at the first start: theirs stays as it was until the owner says. */
  bots: string[];
  /** Per Executor, the apps it had at its first list, in any state (one with its sign-in run out was there too); "mcp": the owner's MCP servers at the first start. */
  baselines: Record<string, string[]>;
  /**
   * Bots there were when the owner started over: they stand at the defaults, and what they were before that nobody can say any more,
   * so an app that was there may be put back as it was by hand.
   */
  startedOver: string[];
  /** Per such bot, the apps the owner put back as they were. */
  free: Record<string, string[]>;
  /** Of those, the ones not signed in then and not seen signed in since: nothing says they ever were, so the page leaves them out. */
  idle: Record<string, string[]>;
  /** Per Executor, the apps seen connected after that: they stay limited for a bot of before even while the list can't be read. */
  later: Record<string, string[]>;
  settings: Record<string, BotAccess>;
  /** The MCP servers the gateway has seen a bot call through it: only those can be limited. */
  routed: Record<string, string[]>;
  always: Record<string, AlwaysRule[]>;
  /**
   * Bots the server's owner took every limit off ("No limits"): all of Executor's apps, programs included, whatever `settings` says.
   * What is in `settings` stays as it was and holds again once it is off. The MCP servers keep their levels. A version from before
   * this reads the file without it, so there the levels hold.
   */
  noLimits: Record<string, { at: string; by: string }>;
};
export type Read = AccessFile | "unreadable";

const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const strings = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((one) => typeof one === "string");
const lists = (value: unknown): value is Record<string, string[]> =>
  record(value) && Object.values(value).every(strings);

/** The file as it must be, or null: a part that can't be read is never dropped as if it weren't there (a "no" would vanish). */
function parseFile(value: unknown): AccessFile | null {
  if (!record(value) || value.version !== 1 || !strings(value.bots) || !lists(value.baselines) || !lists(value.routed))
    return null;
  if (!record(value.settings) || typeof value.seededAt !== "string") return null;
  const settings: Record<string, BotAccess> = {};
  for (const [slug, bot] of Object.entries(value.settings)) {
    if (!record(bot) || !record(bot.apps)) return null;
    const apps: Record<string, AppSetting> = {};
    for (const [id, stored] of Object.entries(bot.apps)) {
      const setting = parseSetting(stored);
      if (!setting) return null;
      apps[id] = setting;
    }
    settings[slug] = { apps };
  }
  const always = value.always ?? {};
  if (!record(always) || !Object.values(always).every((rules) => Array.isArray(rules) && rules.every(isRule)))
    return null;
  // What takes the limits off is read whole or not at all, as a rule that allows calls is.
  const noLimits = value.noLimits ?? {};
  if (!record(noLimits)) return null;
  for (const one of Object.values(noLimits))
    if (!record(one) || typeof one.at !== "string" || typeof one.by !== "string") return null;
  return {
    version: 1,
    seededAt: value.seededAt,
    bots: value.bots,
    baselines: value.baselines,
    startedOver: strings(value.startedOver) ? value.startedOver : [],
    free: lists(value.free) ? value.free : {},
    idle: lists(value.idle) ? value.idle : {},
    later: lists(value.later) ? value.later : {},
    settings,
    routed: value.routed,
    always: always as Record<string, AlwaysRule[]>,
    noLimits: noLimits as AccessFile["noLimits"],
  };
}

/** A rule that allows calls is read whole or not at all. */
function isRule(value: unknown): value is AlwaysRule {
  if (!record(value) || !record(value.fixed) || !strings(value.free)) return false;
  if (!["id", "appId", "tool", "toolTitle", "recipient", "at", "by"].every((key) => typeof value[key] === "string"))
    return false;
  if (typeof value.others !== "number" || !Object.values(value.fixed).every((hash) => typeof hash === "string"))
    return false;
  const max = value.max;
  return (
    max === null ||
    (record(max) && typeof max.path === "string" && typeof max.amount === "number" && Number.isFinite(max.amount))
  );
}

const emptyFile = (bots: readonly string[], startedOver: readonly string[] = []): AccessFile => ({
  version: 1,
  seededAt: new Date().toISOString(),
  bots: [...bots],
  baselines: {},
  startedOver: [...startedOver],
  free: {},
  idle: {},
  later: {},
  settings: {},
  routed: {},
  always: {},
  noLimits: {},
});

/** Whether the owner took every limit off this bot. By its own key: a bot may be called "constructor". */
const unlimited = (file: AccessFile, slug: string) => Object.hasOwn(file.noLimits, slug);

/** Whether something was decided in the file: one that only says what was there is no loss. */
const decided = (file: AccessFile) =>
  file.startedOver.length > 0 ||
  Object.keys(file.noLimits).length > 0 ||
  [file.settings, file.always, file.later].some((part) => Object.values(part).some((one) => size(one) > 0));
const size = (value: BotAccess | readonly unknown[]) =>
  Array.isArray(value) ? value.length : Object.keys((value as BotAccess).apps).length;

export function createToolAccessStore({
  file,
  existingBots,
  markFile,
  readOnly = false,
  beforeWrite = () => {},
  log = () => {},
}: {
  file: string;
  /** Where it is written, away from `file`, that `file` was made once. */
  markFile?: string;
  existingBots: () => Promise<readonly string[]>;
  /** Another profile's, only read: nothing is made there. */
  readOnly?: boolean;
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

  async function load(): Promise<AccessFile | "unreadable" | null> {
    let text: string;
    try {
      text = await fs.readFile(file, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        if (!(await mark.isThere())) return null;
        log(`[tool-access] ${file} is gone, so limited calls are refused.`);
        return "unreadable";
      }
      log(`[tool-access] couldn't read ${file}, so limited calls are refused: ${(error as Error).message}`);
      return "unreadable";
    }
    try {
      const parsed = parseFile(JSON.parse(text));
      if (parsed) {
        if (!readOnly && decided(parsed)) await mark.put();
        return parsed;
      }
    } catch {}
    log(`[tool-access] ${file} isn't what Kinbot wrote, so limited calls are refused.`);
    return "unreadable";
  }

  async function save(next: AccessFile) {
    beforeWrite();
    await fs.mkdir(path.dirname(file), { recursive: true });
    await replaceFile(file, JSON.stringify(next, null, 2) + "\n", 0o600);
    if (decided(next)) await mark.put();
  }

  /** The file, written at the first use when there is none. */
  async function seeded(): Promise<Read> {
    const found = await load();
    if (found !== null) return found;
    const made = emptyFile(await existingBots());
    if (readOnly) return made;
    await save(made);
    return made;
  }

  return {
    read: (): Promise<Read> => exclusive(seeded),
    /** A bot made after the first start is limited with nothing written about it: that must not be lost quietly either. */
    noteLimit: () => mark.put(),
    /** Whether what can't be read is a file that was there and is gone. */
    missing: () =>
      exclusive(async () => {
        const gone = await fs.access(file).then(
          () => false,
          (error: NodeJS.ErrnoException) => error.code === "ENOENT",
        );
        return gone && (await mark.isThere());
      }),
    /** Edits the file; `edit` returns false to leave it. An unreadable file is never written over from a guess. */
    change: (edit: (now: AccessFile) => boolean | void): Promise<AccessFile> =>
      exclusive(async () => {
        const now = await seeded();
        if (now === "unreadable")
          throw failure("Kinbot can't read the bots' tool settings. Reset them first.", 409, "unreadable");
        const next = structuredClone(now);
        if (edit(next) === false) return now;
        await save(next);
        return next;
      }),
    /** The owner's way out of a file that can't be read: it is kept aside, and every bot and app starts at the defaults. */
    reset: () =>
      exclusive(async () => {
        await fs.rename(file, `${file}.unreadable-${Date.now()}`).catch(() => {});
        await save(emptyFile([], await existingBots().catch(() => [])));
      }),
  };
}
export type ToolAccessStore = ReturnType<typeof createToolAccessStore>;

/** What holds for one app of one bot; "default": nothing decided, and it wasn't there before. */
export function stateOf(file: AccessFile, slug: string, key: string, app: string): AppState | "default" {
  const stored = file.settings[slug]?.apps;
  if (stored && Object.hasOwn(stored, app)) return stored[app]!;
  if (file.free[slug]?.includes(app)) return "unchanged";
  const before = file.baselines[key];
  return file.bots.includes(slug) && (!before || before.includes(app)) ? "unchanged" : "default";
}

/** Whether "as before" can be said of this app for this bot. */
const wasHere = (file: AccessFile, slug: string, key: string, id: string) =>
  (file.bots.includes(slug) || file.startedOver.includes(slug)) && (file.baselines[key]?.includes(id) ?? key === "mcp");

// ---------- what the apps have ----------

export type CatalogApp = {
  /** The app's slug: what a call names it by. */
  id: string;
  executorId: string;
  name: string;
  icon?: string;
  domain?: string;
  connected: boolean;
};
export type CatalogSource = {
  /** Which Executor this is (a bot's organization may have its own). */
  key: string;
  apps: () => Promise<{ id: string; slug: string; name: string; icon?: string; domain?: string; status: string }[]>;
  tools: (executorId: string) => Promise<ToolFacts[]>;
};

/**
 * How long a list is taken as it is, and how long an older one still answers while it is read again behind it. The apps' is short:
 * an app connected outside Kinbot must limit a bot of before soon.
 */
const APPS_MS = { fresh: 30_000, stale: 90_000 };
const TOOLS_MS = { fresh: 60_000, stale: 5 * 60_000 };
type Kept<T> = { at: number; value: Promise<T>; next?: Promise<T> };

export function createToolCatalog({
  source,
  now = () => Date.now(),
}: {
  /** The bot's Executor, or null when it has none. */
  source: (slug: string) => CatalogSource | null;
  now?: () => number;
}) {
  const apps = new Map<string, Kept<CatalogApp[]>>();
  const tools = new Map<string, Kept<ToolFacts[]>>();
  function cached<T>(map: Map<string, Kept<T>>, key: string, ms: typeof APPS_MS, read: () => Promise<T>) {
    const found = map.get(key);
    const age = found ? now() - found.at : Infinity;
    if (found && age < ms.fresh) return found.value;
    if (found && age < ms.stale) {
      // The bot doesn't wait for a list it has: the new one takes its place when it comes.
      if (!found.next) {
        const coming = (found.next = read());
        const at = now();
        coming.then(
          () => map.get(key) === found && map.set(key, { at, value: coming }),
          () => delete found.next,
        );
      }
      return found.value;
    }
    const value = read();
    map.set(key, { at: now(), value });
    value.catch(() => map.get(key)?.value === value && map.delete(key));
    return value;
  }
  return {
    key: (slug: string) => source(slug)?.key ?? null,
    async apps(slug: string): Promise<CatalogApp[] | null> {
      const from = source(slug);
      if (!from) return null;
      return cached(apps, from.key, APPS_MS, async () =>
        (await from.apps()).map((app) => ({
          id: app.slug,
          executorId: app.id,
          name: app.name,
          ...(app.icon ? { icon: app.icon } : {}),
          ...(app.domain ? { domain: app.domain } : {}),
          connected: app.status === "connected" || app.status === "ready",
        })),
      );
    },
    async tools(slug: string, app: CatalogApp, { fresh = false } = {}): Promise<ToolFacts[]> {
      const from = source(slug);
      if (!from) throw failure("Executor isn't connected.", 503);
      const key = `${from.key}\n${app.executorId}`;
      if (fresh && now() - (tools.get(key)?.at ?? 0) > 2_000) tools.delete(key);
      return cached(tools, key, TOOLS_MS, () => from.tools(app.executorId));
    },
    invalidate() {
      apps.clear();
      tools.clear();
    },
  };
}
export type ToolCatalog = ReturnType<typeof createToolCatalog>;

// ---------- the two together ----------

export type McpServerRef = { name: string };

const servedKey = (slug: string, name: string) => `${slug}\n${name}`;

const toolViews = (
  state: AppState,
  tools: readonly ToolFacts[] | null,
  known: Record<string, KnownTool>,
): ToolView[] => {
  const listed: ToolFacts[] = tools
    ? [...tools]
    : Object.entries(known).map(([name, seen]) => ({
        name,
        ...(seen.title ? { title: seen.title } : {}),
        ...(seen.description ? { description: seen.description } : {}),
        annotations: seen.sig === "r" ? { readOnlyHint: true } : { destructiveHint: seen.sig.includes("deletes") },
      }));
  return listed.map((tool) => {
    const seen = !tools && known[tool.name];
    const cls = seen
      ? seen.sig === "r"
        ? { kind: "read" as const, marks: [] }
        : { kind: "write" as const, marks: seen.sig.slice(2).split(",").filter(Boolean) as ToolMark[] }
      : classifyTool(tool);
    return {
      name: tool.name,
      title: toolTitle(tool) || tool.name,
      description: (tool.description ?? "").split("\n")[0]!.slice(0, 200),
      ...cls,
      ...toolState(state, tool.name, cls),
    };
  });
};

const rulesView = (file: AccessFile, slug: string, app: string): AppView["always"] =>
  (file.always[slug] ?? [])
    .filter((rule) => rule.appId === app)
    .map((rule) => ({ id: rule.id, tool: rule.tool, toolTitle: rule.toolTitle, ...limitOf(rule), at: rule.at }));

export function createToolAccess({
  store,
  catalog,
  executorOn,
  listMs = 2_000,
  mcpServers = async () => [],
  allServers,
  onChange = () => {},
  onNewApp = () => {},
  hearsFrom,
  now = () => new Date(),
}: {
  store: ToolAccessStore;
  catalog: ToolCatalog;
  /** Whether this bot gets Executor at all. */
  executorOn: (slug: string) => boolean;
  /** How long a call of a bot nobody limited waits for the apps' list, before it is taken as one that can't be read. */
  listMs?: number;
  /** Every MCP server of the owner's there is now, for the first list; it throws when that can't be told. */
  allServers?: () => Promise<readonly string[]>;
  /** The owner's MCP servers this bot has. */
  mcpServers?: (slug: string) => Promise<McpServerRef[]>;
  onChange?: (slug: string) => void;
  /** An app was connected that wasn't there before: these bots of before lose Executor's programs. */
  onNewApp?: (slugs: string[]) => void;
  /** Who besides the owner, and from which chat apps, this bot takes messages: said before its limits are taken off. */
  hearsFrom?: (slug: string) => Promise<HearsFrom>;
  now?: () => Date;
}) {
  /** What an MCP server said it has, the last time its list went through the gateway. */
  const served = new Map<string, ToolFacts[]>();
  /** A list an MCP server gives in pages, until its last one: a part is never taken for the whole. */
  const pages = new Map<string, { tools: ToolFacts[]; next: string }>();
  /** The Executors whose list came empty: read, with nothing to write down. */
  const empty = new Set<string>();
  /** Whether T3 said it can't list MCP servers at all. */
  let noServers = false;
  /**
   * An Executor whose address alone changed (the same organization, and no bot at the old address any more) is the one there was: what
   * was written of it holds at the new one.
   */
  async function sameExecutor(key: string) {
    const file = await store.read();
    if (file === "unreadable" || file.baselines[key]) return;
    const organization = key.slice(key.lastIndexOf("|"));
    const inUse = new Set(file.bots.map((slug) => catalog.key(slug)));
    const old = Object.keys(file.baselines).findLast(
      (one) => one !== "mcp" && one.includes("|") && one.endsWith(organization) && !inUse.has(one),
    );
    if (!old) return;
    await store.change((next) => {
      if (next.baselines[key] || !next.baselines[old]) return false;
      for (const part of [next.baselines, next.idle, next.later])
        if (part[old]) {
          part[key] = part[old];
          delete part[old];
        }
    });
  }

  /** The apps of the bot's Executor, with what was there at their first list written down. */
  async function apps(slug: string): Promise<CatalogApp[] | null> {
    const key = catalog.key(slug);
    if (key) await sameExecutor(key);
    const list = await catalog.apps(slug);
    if (!key || !list) return null;
    // An Executor with nothing in it says nothing of what was there: it may be one that isn't ready yet.
    if (!list.length) return (empty.add(key), list);
    empty.delete(key);
    const file = await store.read();
    if (file === "unreadable") return list;
    const connected = list.filter((app) => app.connected).map((app) => app.id);
    const before = file.baselines[key];
    if (
      !before ||
      connected.some((id) => file.idle[key]?.includes(id) || (!before.includes(id) && !file.later[key]?.includes(id)))
    ) {
      let grew = false;
      const after = await store.change((next) => {
        const first = (next.baselines[key] ??= list.map((app) => app.id));
        next.idle[key] = (before ? (next.idle[key] ?? []) : first).filter((id) => !connected.includes(id));
        const since = [...new Set([...(next.later[key] ?? []), ...connected.filter((id) => !first.includes(id))])];
        grew = since.length > (next.later[key]?.length ?? 0);
        if (since.length) next.later[key] = since;
      });
      if (grew) onNewApp(after.bots.filter((one) => catalog.key(one) === key));
    }
    return list;
  }

  /** Whether the bot is limited by what is written down alone, with no question to Executor. */
  const knownLimited = (file: AccessFile, slug: string) => !unlimited(file, slug) && limitedUnder(file, slug);
  /** The same for what holds once "No limits" is off. */
  const limitedUnder = (file: AccessFile, slug: string) => {
    const key = catalog.key(slug) ?? "";
    if (Object.keys(file.settings[slug]?.apps ?? {}).some((id) => !id.startsWith("mcp:"))) return true;
    const apart = (id: string) => !file.free[slug]?.includes(id);
    if (file.later[key]?.some(apart)) return true;
    // Started over: free only when every app was put back.
    return !file.bots.includes(slug) && (!file.baselines[key] || file.baselines[key].some(apart));
  };

  /** The bots of before that would lose Executor's programs if this app, of any of these names, were connected to it now. */
  async function wouldLimit(key: string, ids: readonly string[]): Promise<string[]> {
    const file = await store.read();
    // With nothing written down yet, what is connected now will count as there before.
    if (file === "unreadable" || !file.baselines[key]) return [];
    if (ids.some((id) => file.baselines[key]?.includes(id) || file.later[key]?.includes(id))) return [];
    // One the owner took the limits off loses nothing by it.
    return freeOn(file, key).filter((slug) => !unlimited(file, slug));
  }
  /** The bots of before on this Executor with nothing limited, whether or not "No limits" is on. */
  const freeOn = (file: AccessFile, key: string) =>
    file.bots.filter((slug) => executorOn(slug) && catalog.key(slug) === key && !limitedUnder(file, slug));

  /** The bots of before that would get the first app of this Executor, which has none yet, with no limit. */
  async function wouldBeFree(key: string): Promise<string[]> {
    const file = await store.read();
    if (file === "unreadable" || file.baselines[key] || !empty.has(key)) return [];
    // With "No limits" on too: the app would stay free once it is off.
    return freeOn(file, key);
  }

  /**
   * Whether anything of this bot's is limited, which is when Executor's free-form programs can't run (nothing could be checked in
   * them). A bot of before, with nothing picked and no app connected since, is not, nor one the owner took the limits off. Errs to
   * limited whenever that can't be told.
   */
  async function limited(slug: string): Promise<boolean> {
    const file = await store.read();
    if (file === "unreadable") return true;
    if (unlimited(file, slug)) return false;
    if (Object.keys(file.settings[slug]?.apps ?? {}).some((id) => !id.startsWith("mcp:"))) return true;
    if (!file.bots.includes(slug) && !file.free[slug]?.length) {
      await store.noteLimit();
      return true;
    }
    const list = await withTimeout(apps(slug), listMs, "Executor didn't list its apps in time").catch(() => undefined);
    // Unlistable, and nobody limited this bot: it stays as it was, unless an app was already connected since.
    if (!list) {
      const known = await store.read();
      return known === "unreadable" || knownLimited(known, slug);
    }
    const after = await store.read();
    if (after === "unreadable") return true;
    const key = catalog.key(slug)!;
    return list.some((app) => app.connected && stateOf(after, slug, key, app.id) !== "unchanged");
  }

  /** The stored state of an app, writing down the defaults the first time it is seen with its tools. */
  async function settled(slug: string, key: string, app: string, tools: readonly ToolFacts[]): Promise<AppState> {
    const file = await store.read();
    if (file === "unreadable") throw failure("Kinbot can't read the bots' tool settings.", 409, "unreadable");
    const found = stateOf(file, slug, key, app);
    if (found !== "default") return found;
    const made: AppSetting = { ...withLevel("unchanged", "write", tools, now().toISOString()), auto: true };
    const next = await store.change((edit) => {
      const own = (edit.settings[slug] ??= { apps: {} });
      if (own.apps[app]) return false;
      own.apps[app] = made;
    });
    return next.settings[slug]!.apps[app]!;
  }

  /** What one tool of an app is allowed now. `level: "open"` is as before this existed. */
  async function check(
    slug: string,
    appId: string,
    name: string,
  ): Promise<
    | { ok: true; level: ToolLevel; app: { id: string; name: string }; tool: ToolFacts; marks: ToolMark[] }
    | { ok: false; why: "unreadable" | "unknown-app" | "unknown-tool" | "unlisted"; app: { id: string; name: string } }
  > {
    let app = { id: appId, name: appId };
    const file = await store.read();
    if (file === "unreadable") return { ok: false, why: "unreadable", app };
    // A call held for an answer when the limits went goes on: nothing of the app's needs reading to let it through.
    if (!appId.startsWith("mcp:") && unlimited(file, slug))
      return { ok: true, level: "yes", app, tool: { name }, marks: [] };
    let tools: ToolFacts[] | undefined;
    let key = "mcp";
    if (appId.startsWith("mcp:")) {
      app = { id: appId, name: appId.slice(4) };
      tools = served.get(servedKey(slug, appId.slice(4)));
    } else {
      const list = await apps(slug).catch(() => null);
      const known = catalog.key(slug);
      if (!list && known && stateOf(file, slug, known, appId) === "unchanged")
        return { ok: true, level: "yes", app, tool: { name }, marks: [] };
      const found = list?.find((one) => one.id === appId && one.connected);
      if (!found) return { ok: false, why: "unknown-app", app };
      app = { id: appId, name: found.name };
      key = catalog.key(slug)!;
      // As it was: nothing of the app's needs reading to let it through.
      if (stateOf(file, slug, key, appId) === "unchanged")
        return { ok: true, level: "yes", app, tool: { name }, marks: [] };
      tools = await catalog.tools(slug, found).catch(() => undefined);
      if (tools && !tools.some((tool) => tool.name === name))
        tools = await catalog.tools(slug, found, { fresh: true }).catch(() => tools);
    }
    if (!tools) return { ok: false, why: "unlisted", app };
    const tool = tools.find((one) => one.name === name);
    if (!tool) return { ok: false, why: "unknown-tool", app };
    const state = await settled(slug, key, appId, tools);
    const cls = classifyTool(tool);
    return { ok: true, level: toolState(state, name, cls).level, app, tool, marks: cls.marks };
  }

  /**
   * An MCP server's `tools/list` went through the gateway: what it has, and that it can be limited. A list in pages counts from its
   * last page on: `cursor` is the page asked for, `next` the one that follows.
   */
  async function sawServer(
    slug: string,
    name: string,
    tools: ToolFacts[],
    { cursor, next }: { cursor?: string; next?: string } = {},
  ) {
    const at = servedKey(slug, name);
    const before = cursor === undefined ? [] : pages.get(at)?.next === cursor ? pages.get(at)!.tools : null;
    if (before) {
      const whole = [...new Map([...before, ...tools].map((tool) => [tool.name, tool])).values()];
      if (next === undefined) {
        served.set(at, whole);
        pages.delete(at);
      } else pages.set(at, { tools: whole, next });
    }
    const file = await store.read();
    if (file === "unreadable" || file.routed[slug]?.includes(name)) return;
    await store.change((edit) => {
      edit.routed[slug] = [...new Set([...(edit.routed[slug] ?? []), name])];
    });
    onChange(slug);
  }

  /** Whether a limited "Always" of the bot covers this call. What can't be read covers nothing. */
  async function allowedByRule(slug: string, app: string, tool: string, input: unknown) {
    const file = await store.read();
    if (file === "unreadable") return false;
    return (file.always[slug] ?? []).some((rule) => rule.appId === app && rule.tool === tool && covers(rule, input));
  }

  async function addRule(slug: string, spec: AlwaysSpec, by: string) {
    await store.change((file) => {
      // The same tool and destination again is one rule, with the newer amount.
      const same = (rule: AlwaysRule) =>
        rule.appId === spec.appId && rule.tool === spec.tool && callHash(rule.fixed) === callHash(spec.fixed);
      file.always[slug] = [
        ...(file.always[slug] ?? []).filter((rule) => !same(rule)),
        { ...spec, id: randomUUID(), at: now().toISOString(), by },
      ].slice(-100);
    });
    onChange(slug);
  }

  /** The rule taken away, or null when there is none with that id. */
  async function removeRule(slug: string, id: string): Promise<AlwaysRule | null> {
    let gone: AlwaysRule | null = null;
    await store.change((file) => {
      const rules = file.always[slug] ?? [];
      gone = rules.find((rule) => rule.id === id) ?? null;
      if (!gone) return false;
      file.always[slug] = rules.filter((rule) => rule.id !== id);
    });
    if (gone) onChange(slug);
    return gone;
  }

  /** Where an MCP server of the owner's stands for this bot, and whether its tools are known here. */
  async function server(
    slug: string,
    name: string,
  ): Promise<{ state: AppState | "default" | "unreadable"; has: (tool: string) => boolean }> {
    await ensureServers();
    const file = await store.read();
    return {
      state: file === "unreadable" ? "unreadable" : stateOf(file, slug, "mcp", `mcp:${name}`),
      has: (tool) => served.get(servedKey(slug, name))?.some((one) => one.name === tool) === true,
    };
  }

  /**
   * Writes down the MCP servers there are, once: theirs stays as it was. Asked again until it can be told (T3 down at the start),
   * or a server added since would pass for one of before.
   */
  async function ensureServers() {
    const file = await store.read();
    if (!allServers || file === "unreadable" || file.baselines.mcp) return;
    const names = await allServers().catch((error: { unsupported?: unknown }) => {
      noServers = error?.unsupported === true;
      return null;
    });
    if (names)
      await store.change((next) => {
        if (next.baselines.mcp) return false;
        next.baselines.mcp = names.map((name) => `mcp:${name}`);
      });
  }

  async function view(slug: string, tightenOnly: boolean): Promise<ToolAccessView> {
    await ensureServers();
    let file = await store.read();
    if (file === "unreadable") {
      const missing = await store.missing();
      return { unreadable: true, missing, executor: "ok", limited: true, apps: [], tightenOnly };
    }
    let executor: ToolAccessView["executor"] = "ok";
    let list: CatalogApp[] = [];
    if (!executorOn(slug)) executor = "off";
    else
      try {
        const found = await apps(slug);
        if (found) list = found;
        else executor = "off";
      } catch {
        executor = "unreachable";
      }
    const key = catalog.key(slug) ?? "";
    const views: AppView[] = [];
    for (const app of list) {
      const stored = file.settings[slug]?.apps[app.id];
      // An app that was never connected for anyone has nothing to limit yet.
      const had = file.baselines[key]?.includes(app.id) && !file.idle[key]?.includes(app.id);
      if (!app.connected && !stored && !had) continue;
      const tools = app.connected ? await catalog.tools(slug, app).catch(() => null) : null;
      const state = tools ? await settled(slug, key, app.id, tools) : (stored ?? "unchanged");
      file = await store.read();
      if (file === "unreadable") return { unreadable: true, executor, limited: true, apps: [], tightenOnly };
      views.push({
        id: app.id,
        name: app.name,
        ...(app.icon ? { icon: app.icon } : {}),
        ...(app.domain ? { domain: app.domain } : {}),
        level: state === "unchanged" ? null : state.level,
        wasHere: wasHere(file, slug, key, app.id),
        connected: app.connected,
        limitable: true,
        tools:
          tools || (state !== "unchanged" && !app.connected)
            ? toolViews(state, tools, state === "unchanged" ? {} : state.known)
            : null,
        always: rulesView(file, slug, app.id),
      });
    }
    // The servers the bot has on, and those it was seen calling through the gateway: what is limited can always be seen here.
    const listed = (await mcpServers(slug).catch(() => [])).map((one) => one.name);
    for (const name of [...new Set([...listed, ...(file.routed[slug] ?? [])])].toSorted()) {
      const id = `mcp:${name}`;
      const limitable = file.routed[slug]?.includes(name) ?? false;
      const tools = served.get(servedKey(slug, name)) ?? null;
      const stored = file.settings[slug]?.apps[id];
      const state: AppState | "default" = stateOf(file, slug, "mcp", id);
      const shown: AppState =
        state !== "default" ? state : withLevel("unchanged", "write", tools ?? [], now().toISOString());
      views.push({
        id,
        name,
        level: !limitable || shown === "unchanged" ? null : shown.level,
        wasHere: wasHere(file, slug, "mcp", id),
        connected: true,
        limitable,
        tools:
          limitable && (tools || stored) ? toolViews(shown, tools, shown === "unchanged" ? {} : shown.known) : null,
        always: rulesView(file, slug, id),
      });
    }
    const hears = tightenOnly ? undefined : await hearsFrom?.(slug).catch(() => HEARS_IN_DOUBT);
    return {
      unreadable: false,
      executor,
      limited: await limited(slug),
      apps: views,
      tightenOnly,
      noLimits: unlimited(file, slug) ? file.noLimits[slug]! : null,
      ...(hears ? { hears } : {}),
    };
  }

  /** The tools an app can be judged by now; empty when they can't be listed (what was known still holds). */
  async function toolsFor(slug: string, id: string): Promise<{ tools: ToolFacts[]; key: string }> {
    if (id.startsWith("mcp:")) {
      const name = id.slice(4);
      const file = await store.read();
      if (file !== "unreadable" && !file.routed[slug]?.includes(name))
        throw failure("This server can't be limited here.", 409, "not-limitable");
      return { tools: served.get(servedKey(slug, name)) ?? [], key: "mcp" };
    }
    const app = (await apps(slug).catch(() => null))?.find((one) => one.id === id);
    const file = await store.read();
    if (!app && (file === "unreadable" || !file.settings[slug]?.apps[id]))
      throw failure("That app isn't connected.", 404, "no-app");
    return {
      tools: app?.connected ? await catalog.tools(slug, app).catch(() => []) : [],
      key: catalog.key(slug) ?? "",
    };
  }

  /**
   * The owner's choice for an app, or one of its tools. `tightenOnly` (someone invited): refused when it lets the bot do more
   * with any tool.
   */
  async function set(
    slug: string,
    id: string,
    choice: { level: AppLevel | null } | { tool: string; level: ToolLevel },
    { tightenOnly = false } = {},
  ): Promise<{ before: AppState; after: AppState; tightened: boolean }> {
    const { tools, key } = await toolsFor(slug, id);
    let result!: { before: AppState; after: AppState; tightened: boolean };
    await store.change((file) => {
      // A level saved now would hold nothing, and whoever set it would count on it.
      if (key !== "mcp" && unlimited(file, slug))
        throw failure("This bot has no limits now. Turn that off first.", 409, "no-limits");
      const found = stateOf(file, slug, key, id);
      const before: AppState =
        found === "default" ? withLevel("unchanged", "write", tools, now().toISOString()) : found;
      let after: AppState;
      if ("tool" in choice) {
        if (!tools.some((tool) => tool.name === choice.tool) && !(before !== "unchanged" && before.known[choice.tool]))
          throw failure("That tool isn't in the app.", 404, "no-tool");
        after = withTool(before, choice.tool, choice.level, tools, now().toISOString());
      } else if (choice.level === null) {
        if (!wasHere(file, slug, key, id))
          throw failure("This app wasn't there before, so there is no way it was.", 409, "not-before");
        after = "unchanged";
      } else after = withLevel(before, choice.level, tools, now().toISOString());
      if (tightenOnly && loosens(before, after, tools))
        throw failure(MORE_ACCESS_REFUSED.error, 403, MORE_ACCESS_REFUSED.code);
      // Taking the change back would let the bot do more: something of what it could do is gone.
      result = { before, after, tightened: loosens(after, before, tools) };
      const own = (file.settings[slug] ??= { apps: {} });
      const free = (file.free[slug] ?? []).filter((one) => one !== id);
      if (after === "unchanged") {
        delete own.apps[id];
        if (!file.bots.includes(slug)) free.push(id);
      } else own.apps[id] = after;
      if (free.length) file.free[slug] = free;
      else delete file.free[slug];
    });
    onChange(slug);
    return result;
  }

  /**
   * "No limits", on or off; whether that changed anything. Nothing else in the file is touched, so off is what there was before it.
   * Who may turn it on is the route's to say: nothing else calls this.
   */
  async function setNoLimits(slug: string, on: boolean, by: string): Promise<boolean> {
    // What is there now is written down first, or an app connected meanwhile would pass for one of before once it is off.
    if (on) await withTimeout(apps(slug), listMs, "Executor didn't list its apps in time").catch(() => {});
    let changed = false;
    await store.change((file) => {
      if (unlimited(file, slug) === on) return false;
      changed = true;
      if (on) file.noLimits[slug] = { at: now().toISOString(), by };
      else delete file.noLimits[slug];
    });
    if (changed) onChange(slug);
    return changed;
  }

  return {
    limited,
    /** The same by what is written down alone: for words about the bot, never for letting a call through. */
    limitedNow: async (slug: string) => {
      const file = await store.read();
      return file === "unreadable" || knownLimited(file, slug);
    },
    wouldLimit,
    wouldBeFree,
    /** The owner says this Executor really has nothing in it yet: what is connected from now on is new, and starts limited. */
    startEmpty: (key: string) =>
      store.change((next) => {
        if (next.baselines[key] || !empty.has(key)) return false;
        next.baselines[key] = [];
      }),
    check,
    view,
    set,
    setNoLimits,
    /**
     * A bot being made: a "No limits" left by one with its name, gone without Kinbot knowing, is taken away. It throws when there is
     * one and it can't be: the bot must not be made then. A file that can't be read gives no bot anything.
     */
    startsLimited: async (slug: string) => {
      const file = await store.read().catch(() => null); // the first one can't be written: nothing was left
      if (!file || file === "unreadable" || !unlimited(file, slug)) return;
      await store.change((next) => void delete next.noLimits[slug]);
    },
    allowedByRule,
    addRule,
    removeRule,
    sawServer,
    server,
    /** The bots there are now are written down (no network): a bot made from now on starts at the defaults. */
    seed: async () => {
      await store.read();
      await ensureServers();
    },
    /**
     * What each Executor has now, written down the first time it can be listed: that is what stays as it was. Asked before anything
     * is connected through Kinbot, so a new connection is never taken for an old one. One question to each Executor, and none to one
     * already written down.
     */
    baseline: async (slugs: readonly string[]) => {
      const file = await store.read();
      if (file === "unreadable") return;
      const firstOf = new Map<string, string>();
      for (const slug of slugs) {
        const key = executorOn(slug) ? catalog.key(slug) : null;
        if (key && !file.baselines[key] && !firstOf.has(key)) firstOf.set(key, slug);
      }
      await Promise.all([ensureServers(), ...[...firstOf.values()].map((slug) => apps(slug).catch(() => {}))]);
    },
    /**
     * Whether what there is now is written down, so that what is added next can be told from it: of this Executor, or of the MCP
     * servers ("mcp"). One with nothing in it, or a T3 that has no such list, has nothing to tell.
     */
    ready: async (key: string) => {
      const file = await store.read();
      if (file === "unreadable" || file.baselines[key]) return true;
      if (key === "mcp") return noServers;
      // With no bot of before on it, nothing there could be taken for one of theirs.
      return empty.has(key) || !file.bots.some((slug) => executorOn(slug) && catalog.key(slug) === key);
    },
    /** The levels of a bot that comes from another profile, as they were there. One with none written, a bot of before there included,
     * starts at the defaults, as every bot that is new here. "No limits" doesn't come along: it is turned on here or not at all. */
    adopt: (slug: string, from: BotAccess, always: readonly AlwaysRule[] = []) =>
      store.change((next) => {
        next.always[slug] = [...(next.always[slug] ?? []), ...always].slice(-100);
        next.settings[slug] = { apps: { ...from.apps, ...next.settings[slug]?.apps } };
      }),
    /** A bot that goes takes its settings with it, or one made later with its name would have them. */
    forget: (slug: string) =>
      store
        .change((next) => {
          const had =
            next.bots.includes(slug) ||
            next.startedOver.includes(slug) ||
            next.settings[slug] ||
            next.routed[slug] ||
            next.always[slug] ||
            next.free[slug] ||
            unlimited(next, slug);
          if (!had) return false;
          next.bots = next.bots.filter((one) => one !== slug);
          next.startedOver = next.startedOver.filter((one) => one !== slug);
          delete next.free[slug];
          delete next.noLimits[slug];
          delete next.settings[slug];
          delete next.routed[slug];
          delete next.always[slug];
        })
        .then(() => {}),
    reset: async () => {
      await store.reset();
      served.clear();
      pages.clear();
    },
    invalidate: () => catalog.invalidate(),
  };
}
export type ToolAccess = ReturnType<typeof createToolAccess>;

// ---------- routes ----------

const ROUTE = /^\/api\/bots\/([a-z0-9][a-z0-9-]{0,62})\/tool-access$/u;
const RULE_ROUTE = /^\/api\/bots\/([a-z0-9][a-z0-9-]{0,62})\/tool-access\/always\/([0-9a-f-]{36})$/u;

export function createToolAccessRoutes({
  access,
  send,
  readBody,
  requireJson,
  checkOrigin,
  knowsBot,
  changed = () => {},
  wasReset = () => {},
  ruleRemoved = () => {},
  noLimitsChanged = async () => {},
  ownerName = async () => "",
}: {
  access: ToolAccess;
  send: (res: ServerResponse, status: number, body: unknown, headers?: Record<string, string>) => void;
  readBody: (req: IncomingMessage, limit?: number) => Promise<any>;
  requireJson: (req: IncomingMessage) => void;
  checkOrigin: (req: IncomingMessage) => boolean;
  knowsBot: (slug: string) => Promise<boolean>;
  /** A level was changed, for the action log. */
  changed?: (
    req: IncomingMessage,
    slug: string,
    change: { app: string; tool?: string; level: string | null; tightened: boolean },
  ) => void;
  /** Every bot went to the defaults. */
  wasReset?: (req: IncomingMessage) => void;
  /** A limited "Always" was taken away, for the action log. */
  ruleRemoved?: (req: IncomingMessage, slug: string, rule: AlwaysRule) => void;
  /** "No limits" was turned on or off: what is running or waiting for the bot, and the action log. */
  noLimitsChanged?: (req: IncomingMessage, slug: string, on: boolean) => Promise<void>;
  ownerName?: () => Promise<string>;
}) {
  const noStore = { "cache-control": "no-store" };
  /** Each bot's last change of "No limits": on waits for Executor's list, and an off asked meanwhile must come after it. */
  const switching = new Map<string, Promise<unknown>>();
  const inOrder = <T,>(slug: string, job: () => Promise<T>): Promise<T> => {
    const next = (switching.get(slug) ?? Promise.resolve()).then(job);
    const settled = next.then(
      () => {},
      () => {},
    );
    switching.set(slug, settled);
    void settled.then(() => switching.get(slug) === settled && switching.delete(slug));
    return next;
  };
  return {
    async handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
      if (url.pathname === "/api/tool-access/reset" && req.method === "POST") {
        if (!checkOrigin(req)) return (send(res, 403, { error: "forbidden origin" }), true);
        if (askedByPerson(req)) return (send(res, 403, MORE_ACCESS_REFUSED, noStore), true);
        requireJson(req);
        await access.reset();
        wasReset(req);
        return (send(res, 200, { ok: true }, noStore), true);
      }
      const rule = RULE_ROUTE.exec(url.pathname);
      if (rule && req.method === "DELETE") {
        const [, bot, id] = rule;
        if (!checkOrigin(req)) return (send(res, 403, { error: "forbidden origin" }), true);
        if (!(await knowsBot(bot!))) return (send(res, 404, { error: "Bot not found" }), true);
        // Taking a rule away is anyone's who manages the bot.
        const gone = await access.removeRule(bot!, id!);
        if (!gone) return (send(res, 404, { error: "No such rule." }, noStore), true);
        ruleRemoved(req, bot!, gone);
        return (send(res, 200, await access.view(bot!, askedByPerson(req)), noStore), true);
      }
      const slug = ROUTE.exec(url.pathname)?.[1];
      if (!slug || (req.method !== "GET" && req.method !== "PUT")) return false;
      if (!(await knowsBot(slug))) return (send(res, 404, { error: "Bot not found" }), true);
      const person = askedByPerson(req);
      try {
        if (req.method === "GET") return (send(res, 200, await access.view(slug, person), noStore), true);
        if (!checkOrigin(req)) return (send(res, 403, { error: "forbidden origin" }), true);
        requireJson(req);
        const body = (await readBody(req, 4 << 10)) ?? {};
        if (body.noLimits !== undefined) {
          const on = body.noLimits;
          if (typeof on !== "boolean" || body.app !== undefined)
            return (send(res, 400, { error: "Send noLimits as true or false.", code: "bad-level" }, noStore), true);
          // On, only for the server's owner: never whoever else the gate may let in. Off is anyone's who manages the bot.
          if (on && !askedByOwner(req)) return (send(res, 403, MORE_ACCESS_REFUSED, noStore), true);
          await inOrder(slug, async () => {
            if (await access.setNoLimits(slug, on, on ? (await ownerName()).trim() : ""))
              await noLimitsChanged(req, slug, on);
          });
          return (send(res, 200, await access.view(slug, person), noStore), true);
        }
        const app = typeof body.app === "string" && body.app.length <= 200 ? body.app : null;
        const tool = typeof body.tool === "string" && body.tool.length <= 300 ? body.tool : null;
        const choice =
          app === null
            ? null
            : body.tool !== undefined
              ? tool !== null && isToolLevel(body.level)
                ? { tool, level: body.level as ToolLevel }
                : null
              : body.level === null || isAppLevel(body.level)
                ? { level: body.level as AppLevel | null }
                : null;
        if (!choice) return (send(res, 400, { error: "Send an app and a level.", code: "bad-level" }, noStore), true);
        const { tightened } = await access.set(slug, app!, choice, { tightenOnly: person });
        changed(req, slug, {
          app: app!,
          ...("tool" in choice ? { tool: choice.tool } : {}),
          level: choice.level,
          tightened,
        });
        return (send(res, 200, await access.view(slug, person), noStore), true);
      } catch (error) {
        const failed = error as { status?: number; code?: string; message?: string };
        if (!failed.status) throw error;
        return (send(res, failed.status, { error: failed.message, code: failed.code }, noStore), true);
      }
    },
  };
}
