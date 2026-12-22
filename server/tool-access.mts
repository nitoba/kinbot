// What each bot may do in each app, kept and read (DESIGN.md, 2026-12-21 "Acesso fino"; the rules are shared/tool-access.mts and
// the calls are checked in tool-gate.mts). The settings are in the keys' folder, out of a bot's reach.
//
// Bots and apps that were there before this existed stay as they were: at the first start the bots are written down, and at the
// first list of each Executor the apps it has connected. A bot made later, or an app connected later, starts at the defaults.
// A file that is there but can't be read refuses every limited path (fail closed) until the owner resets it on screen.
//   GET  /api/bots/:slug/tool-access                      -> ToolAccessView
//   PUT  /api/bots/:slug/tool-access  { app, level }      -> ToolAccessView   (level: a preset, "custom", or null: as before)
//   PUT  /api/bots/:slug/tool-access  { app, tool, level }-> ToolAccessView   (one tool: "no" | "ask" | "yes")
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
import { askedByPerson, MORE_ACCESS_REFUSED } from "./gate.mts";
import { replaceFile } from "./safe-write.mts";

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
  /** Per Executor, the apps it had connected at its first list; "mcp": the owner's MCP servers at the first start. */
  baselines: Record<string, string[]>;
  /** Per Executor, the apps seen connected after that: they stay limited for a bot of before even while the list can't be read. */
  later: Record<string, string[]>;
  settings: Record<string, BotAccess>;
  /** The MCP servers the gateway has seen a bot call through it: only those can be limited. */
  routed: Record<string, string[]>;
  always: Record<string, AlwaysRule[]>;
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
  return {
    version: 1,
    seededAt: value.seededAt,
    bots: value.bots,
    baselines: value.baselines,
    later: lists(value.later) ? value.later : {},
    settings,
    routed: value.routed,
    always: always as Record<string, AlwaysRule[]>,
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

const emptyFile = async (bots: readonly string[]): Promise<AccessFile> => ({
  version: 1,
  seededAt: new Date().toISOString(),
  bots: [...bots],
  baselines: {},
  later: {},
  settings: {},
  routed: {},
  always: {},
});

export function createToolAccessStore({
  file,
  existingBots,
  beforeWrite = () => {},
  log = () => {},
}: {
  file: string;
  existingBots: () => Promise<readonly string[]>;
  beforeWrite?: () => void;
  log?: (line: string) => void;
}) {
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
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      log(`[tool-access] couldn't read ${file}, so limited calls are refused: ${(error as Error).message}`);
      return "unreadable";
    }
    try {
      const parsed = parseFile(JSON.parse(text));
      if (parsed) return parsed;
    } catch {}
    log(`[tool-access] ${file} isn't what Kinbot wrote, so limited calls are refused.`);
    return "unreadable";
  }

  async function save(next: AccessFile) {
    beforeWrite();
    await fs.mkdir(path.dirname(file), { recursive: true });
    await replaceFile(file, JSON.stringify(next, null, 2) + "\n", 0o600);
  }

  /** The file, written at the first use when there is none. */
  async function seeded(): Promise<Read> {
    const found = await load();
    if (found !== null) return found;
    const made = await emptyFile(await existingBots());
    await save(made);
    return made;
  }

  return {
    read: (): Promise<Read> => exclusive(seeded),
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
        await save(await emptyFile([]));
      }),
  };
}
export type ToolAccessStore = ReturnType<typeof createToolAccessStore>;

/** What holds for one app of one bot; "default": nothing decided, and it wasn't there before. */
export function stateOf(file: AccessFile, slug: string, key: string, app: string): AppState | "default" {
  const stored = file.settings[slug]?.apps;
  if (stored && Object.hasOwn(stored, app)) return stored[app]!;
  const before = file.baselines[key];
  return file.bots.includes(slug) && (!before || before.includes(app)) ? "unchanged" : "default";
}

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

const APPS_MS = 30_000;
const TOOLS_MS = 60_000;

export function createToolCatalog({
  source,
  now = () => Date.now(),
}: {
  /** The bot's Executor, or null when it has none. */
  source: (slug: string) => CatalogSource | null;
  now?: () => number;
}) {
  const apps = new Map<string, { at: number; value: Promise<CatalogApp[]> }>();
  const tools = new Map<string, { at: number; value: Promise<ToolFacts[]> }>();
  function cached<T>(
    map: Map<string, { at: number; value: Promise<T> }>,
    key: string,
    ms: number,
    read: () => Promise<T>,
  ) {
    const found = map.get(key);
    if (found && now() - found.at < ms) return found.value;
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
  mcpServers = async () => [],
  allServers,
  onChange = () => {},
  now = () => new Date(),
}: {
  store: ToolAccessStore;
  catalog: ToolCatalog;
  /** Whether this bot gets Executor at all. */
  executorOn: (slug: string) => boolean;
  /** Every MCP server of the owner's there is now, for the first list; it throws when that can't be told. */
  allServers?: () => Promise<readonly string[]>;
  /** The owner's MCP servers this bot has. */
  mcpServers?: (slug: string) => Promise<McpServerRef[]>;
  onChange?: (slug: string) => void;
  now?: () => Date;
}) {
  /** What an MCP server said it has, the last time its list went through the gateway. */
  const served = new Map<string, ToolFacts[]>();
  /** The apps of the bot's Executor, with what was connected at their first list written down. */
  async function apps(slug: string): Promise<CatalogApp[] | null> {
    const key = catalog.key(slug);
    const list = await catalog.apps(slug);
    if (!key || !list) return null;
    const file = await store.read();
    if (file === "unreadable") return list;
    const connected = list.filter((app) => app.connected).map((app) => app.id);
    const before = file.baselines[key];
    if (!before || connected.some((id) => !before.includes(id) && !file.later[key]?.includes(id)))
      await store.change((next) => {
        const first = (next.baselines[key] ??= connected);
        const since = [...new Set([...(next.later[key] ?? []), ...connected.filter((id) => !first.includes(id))])];
        if (since.length) next.later[key] = since;
      });
    return list;
  }

  /**
   * Whether anything of this bot's is limited, which is when Executor's free-form programs can't run (nothing could be checked in
   * them). A bot of before, with nothing picked and no app connected since, is not. Errs to limited whenever that can't be told.
   */
  async function limited(slug: string): Promise<boolean> {
    const file = await store.read();
    if (file === "unreadable") return true;
    if (Object.keys(file.settings[slug]?.apps ?? {}).some((id) => !id.startsWith("mcp:"))) return true;
    if (!file.bots.includes(slug)) return true;
    const list = await apps(slug).catch(() => undefined);
    // Unlistable, and nobody limited this bot: it stays as it was, unless an app was already connected since.
    if (!list) return Boolean(file.later[catalog.key(slug) ?? ""]?.length);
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

  /** An MCP server's `tools/list` went through the gateway: what it has, and that it can be limited. */
  async function sawServer(slug: string, name: string, tools: ToolFacts[]) {
    served.set(servedKey(slug, name), tools);
    const file = await store.read();
    if (file === "unreadable" || file.routed[slug]?.includes(name)) return;
    await store.change((next) => {
      next.routed[slug] = [...new Set([...(next.routed[slug] ?? []), name])];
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

  async function removeRule(slug: string, id: string) {
    let gone = false;
    await store.change((file) => {
      const rules = file.always[slug] ?? [];
      const kept = rules.filter((rule) => rule.id !== id);
      gone = kept.length !== rules.length;
      if (!gone) return false;
      file.always[slug] = kept;
    });
    if (gone) onChange(slug);
    return gone;
  }

  /** Where an MCP server of the owner's stands for this bot, and whether its tools are known here. */
  async function server(
    slug: string,
    name: string,
  ): Promise<{ state: AppState | "default" | "unreadable"; listed: boolean }> {
    await ensureServers();
    const file = await store.read();
    return {
      state: file === "unreadable" ? "unreadable" : stateOf(file, slug, "mcp", `mcp:${name}`),
      listed: served.has(servedKey(slug, name)),
    };
  }

  /**
   * Writes down the MCP servers there are, once: theirs stays as it was. Asked again until it can be told (T3 down at the start),
   * or a server added since would pass for one of before.
   */
  async function ensureServers() {
    const file = await store.read();
    if (!allServers || file === "unreadable" || file.baselines.mcp) return;
    const names = await allServers().catch(() => null);
    if (names)
      await store.change((next) => {
        if (next.baselines.mcp) return false;
        next.baselines.mcp = names.map((name) => `mcp:${name}`);
      });
  }

  async function view(slug: string, tightenOnly: boolean): Promise<ToolAccessView> {
    await ensureServers();
    let file = await store.read();
    if (file === "unreadable") return { unreadable: true, executor: "ok", limited: true, apps: [], tightenOnly };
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
      if (!app.connected && !stored && !file.baselines[key]?.includes(app.id)) continue;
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
        wasHere: file.bots.includes(slug) && (file.baselines[key]?.includes(app.id) ?? false),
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
        wasHere: file.bots.includes(slug) && (file.baselines.mcp?.includes(id) ?? true),
        connected: true,
        limitable,
        tools:
          limitable && (tools || stored) ? toolViews(shown, tools, shown === "unchanged" ? {} : shown.known) : null,
        always: rulesView(file, slug, id),
      });
    }
    return { unreadable: false, executor, limited: await limited(slug), apps: views, tightenOnly };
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
  ): Promise<{ before: AppState; after: AppState }> {
    const { tools, key } = await toolsFor(slug, id);
    let result!: { before: AppState; after: AppState };
    await store.change((file) => {
      const found = stateOf(file, slug, key, id);
      const before: AppState =
        found === "default" ? withLevel("unchanged", "write", tools, now().toISOString()) : found;
      let after: AppState;
      if ("tool" in choice) {
        if (!tools.some((tool) => tool.name === choice.tool) && !(before !== "unchanged" && before.known[choice.tool]))
          throw failure("That tool isn't in the app.", 404, "no-tool");
        after = withTool(before, choice.tool, choice.level, tools, now().toISOString());
      } else if (choice.level === null) {
        if (!(file.bots.includes(slug) && (file.baselines[key]?.includes(id) ?? key === "mcp")))
          throw failure("This app wasn't there before, so there is no way it was.", 409, "not-before");
        after = "unchanged";
      } else after = withLevel(before, choice.level, tools, now().toISOString());
      if (tightenOnly && loosens(before, after, tools))
        throw failure(MORE_ACCESS_REFUSED.error, 403, MORE_ACCESS_REFUSED.code);
      result = { before, after };
      const own = (file.settings[slug] ??= { apps: {} });
      if (after === "unchanged") delete own.apps[id];
      else own.apps[id] = after;
    });
    onChange(slug);
    return result;
  }

  return {
    limited,
    check,
    view,
    set,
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
     * What each bot's Executor has connected now, written down the first time it can be listed: that is what stays as it was.
     * Asked before anything is connected through Kinbot, so a new connection is never taken for an old one.
     */
    baseline: async (slugs: readonly string[]) => {
      await ensureServers();
      for (const slug of slugs) if (executorOn(slug)) await apps(slug).catch(() => {});
    },
    /** A bot that goes takes its settings with it, or one made later with its name would have them. */
    forget: (slug: string) =>
      store
        .change((next) => {
          const had = next.bots.includes(slug) || next.settings[slug] || next.routed[slug] || next.always[slug];
          if (!had) return false;
          next.bots = next.bots.filter((one) => one !== slug);
          delete next.settings[slug];
          delete next.routed[slug];
          delete next.always[slug];
        })
        .then(() => {}),
    reset: async () => {
      await store.reset();
      served.clear();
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
}: {
  access: ToolAccess;
  send: (res: ServerResponse, status: number, body: unknown, headers?: Record<string, string>) => void;
  readBody: (req: IncomingMessage, limit?: number) => Promise<any>;
  requireJson: (req: IncomingMessage) => void;
  checkOrigin: (req: IncomingMessage) => boolean;
  knowsBot: (slug: string) => Promise<boolean>;
  /** A level was changed, for the action log. */
  changed?: (req: IncomingMessage, slug: string, change: { app: string; tool?: string; level: string | null }) => void;
}) {
  const noStore = { "cache-control": "no-store" };
  return {
    async handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
      if (url.pathname === "/api/tool-access/reset" && req.method === "POST") {
        if (!checkOrigin(req)) return (send(res, 403, { error: "forbidden origin" }), true);
        if (askedByPerson(req)) return (send(res, 403, MORE_ACCESS_REFUSED, noStore), true);
        requireJson(req);
        await access.reset();
        return (send(res, 200, { ok: true }, noStore), true);
      }
      const rule = RULE_ROUTE.exec(url.pathname);
      if (rule && req.method === "DELETE") {
        const [, bot, id] = rule;
        if (!checkOrigin(req)) return (send(res, 403, { error: "forbidden origin" }), true);
        if (!(await knowsBot(bot!))) return (send(res, 404, { error: "Bot not found" }), true);
        // Taking a rule away is anyone's who manages the bot.
        if (!(await access.removeRule(bot!, id!))) return (send(res, 404, { error: "No such rule." }, noStore), true);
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
        await access.set(slug, app!, choice, { tightenOnly: person });
        changed(req, slug, { app: app!, ...("tool" in choice ? { tool: choice.tool } : {}), level: choice.level });
        return (send(res, 200, await access.view(slug, person), noStore), true);
      } catch (error) {
        const failed = error as { status?: number; code?: string; message?: string };
        if (!failed.status) throw error;
        return (send(res, failed.status, { error: failed.message, code: failed.code }, noStore), true);
      }
    },
  };
}
