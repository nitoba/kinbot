// What each organization connects (#306, stage 1, part 2): its AI account (the T3 provider instances its bots may run on),
// its Executor and its MCP servers. Kept in `organization-connections.json` in the keys' folder (mode 600, checked before each
// write), where no bot can change what it may use; a Kinbot from before this file never reads it, so going back loses nothing.
//
// The rules, the same for AI accounts and MCP servers:
//  - With one organization nothing is limited: an install that never made a second one runs exactly as before.
//  - The first organization keeps today's: everything there is, but what another organization took for itself. Its own list,
//    once the owner chose one, replaces that.
//  - Any other starts with nothing. The owner gives it its own (an account or a server is in one organization's list at most,
//    so a login or a token is never in two), or says it uses the first organization's (`shared`), on purpose.
//  - A bot with no organization (only the server's owner reaches it) is counted in the first.
// Executor is one connection, not a list: the first organization keeps `executor.json`, another has its own file
// (`executor-<id>.json`, the same shape) or, when the owner chose it, the first organization's.
import { lstatSync } from "node:fs";
import { readPrivate } from "./executor-saved.mts";
import type { OrgId } from "./organizations.mts";
import { replaceFile } from "./safe-write.mts";

export const CONNECTIONS_FILE = "organization-connections.json";
/** A T3 provider instance id (`providers.mts`) or an MCP server name (`mcp-servers.mts`). */
const ID = /^[A-Za-z0-9_.-]{1,64}$/;
const MAX_IDS = 64;
const HELD_KEY = /^[\w-]{1,128}:[\w:.-]{1,256}$/;

export type ListKind = "ai" | "mcp";
/** An organization's own list, or the first organization's on purpose. */
export type ListChoice = { ids: string[] } | { shared: true };
export type OrgConnections = { ai?: ListChoice; mcp?: ListChoice; executor?: { shared: true } };
export type ConnectionsState = {
  organizations: Record<string, OrgConnections>;
  /** T3's fallback model as it was before a second organization turned it off; there only while it is off. */
  fallbackBefore?: unknown;
  /**
   * What Kinbot set in each bot's T3 project (`<environment>:<project>`) to hold it to its organization's accounts: the
   * accounts it switched off, and the model it gave T3's text writing (titles, commit messages). Only that is undone when
   * the bot may use the others again; a switch the owner set in T3 is never touched.
   */
  held?: Record<string, Held>;
};
export type Held = { instances: string[]; text?: { instanceId: string; model: string } };
/** The organizations there are, oldest first: the first is where everything from before organizations is. */
export type OrgLayout = { ids: readonly string[] };

export class ConnectionsError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.name = "ConnectionsError";
    this.status = status;
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

function parseIds(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length > MAX_IDS) return null;
  if (!value.every((id): id is string => typeof id === "string" && ID.test(id))) return null;
  return [...new Set(value)].toSorted();
}

/** A list choice as sent or saved, or null for anything else. */
export function parseChoice(value: unknown): ListChoice | null {
  if (!isRecord(value)) return null;
  if (value.shared === true) return { shared: true };
  const ids = parseIds(value.ids);
  return ids ? { ids } : null;
}

export function parseConnections(raw: unknown): ConnectionsState {
  const organizations: Record<string, OrgConnections> = {};
  const listed = isRecord(raw) && isRecord(raw.organizations) ? raw.organizations : {};
  for (const [id, entry] of Object.entries(listed)) {
    if (!/^org_[a-f0-9]{12}$/.test(id) || !isRecord(entry)) continue;
    const ai = parseChoice(entry.ai);
    const mcp = parseChoice(entry.mcp);
    const executor = isRecord(entry.executor) && entry.executor.shared === true;
    organizations[id] = {
      ...(ai ? { ai } : {}),
      ...(mcp ? { mcp } : {}),
      ...(executor ? { executor: { shared: true as const } } : {}),
    };
  }
  const held: Record<string, Held> = {};
  for (const [key, entry] of Object.entries(isRecord(raw) && isRecord(raw.held) ? raw.held : {})) {
    const parsed = HELD_KEY.test(key) && isRecord(entry) ? parseHeld(entry) : null;
    if (parsed) held[key] = parsed;
  }
  return {
    organizations,
    ...(isRecord(raw) && "fallbackBefore" in raw ? { fallbackBefore: raw.fallbackBefore } : {}),
    ...(Object.keys(held).length ? { held } : {}),
  };
}
function parseHeld(entry: Record<string, unknown>): Held | null {
  const instances = parseIds(entry.instances) ?? [];
  const text = isRecord(entry.text) ? entry.text : null;
  const model =
    text && typeof text.instanceId === "string" && ID.test(text.instanceId) && typeof text.model === "string"
      ? { instanceId: text.instanceId, model: text.model.slice(0, 200) }
      : undefined;
  return instances.length || model ? { instances, ...(model ? { text: model } : {}) } : null;
}
/** The key of a project in `held`. */
export const heldKey = (environmentId: string | null | undefined, projectId: string) =>
  `${environmentId || "local"}:${projectId}`;

const ownIds = (state: ConnectionsState, org: string, kind: ListKind) => {
  const choice = state.organizations[org]?.[kind];
  return choice && "ids" in choice ? choice.ids : null;
};

/** Every id an organization other than `except` has in its own list. */
export function claimedBesides(state: ConnectionsState, layout: OrgLayout, kind: ListKind, except: string | null) {
  return new Set(layout.ids.filter((id) => id !== except).flatMap((id) => ownIds(state, id, kind) ?? []));
}

/** The organization a bot counts in: its own, else (none, or one that is gone) the first. */
export const homeOf = (layout: OrgLayout, org: OrgId) =>
  org && layout.ids.includes(org) ? org : (layout.ids[0] ?? null);

/**
 * What an organization's bots may use, of `all` there is. Null: nothing is limited (one organization, or none yet).
 */
export function allowedIds(
  state: ConnectionsState,
  layout: OrgLayout,
  org: OrgId,
  kind: ListKind,
  all: readonly string[],
): Set<string> | null {
  if (layout.ids.length < 2) return null;
  const first = layout.ids[0]!;
  const home = homeOf(layout, org)!;
  const taken = claimedBesides(state, layout, kind, first);
  const firstIds = (ownIds(state, first, kind) ?? all).filter((id) => !taken.has(id));
  if (home === first) return new Set(firstIds);
  const choice = state.organizations[home]?.[kind];
  if (choice && "shared" in choice) return new Set(firstIds);
  return new Set(ownIds(state, home, kind) ?? []);
}

/** How an organization stands for one kind, as Settings › Organization shows it. */
export type ChoiceView = { kind: "own" | "shared" | "everything" | "none"; ids: string[] };

export function choiceView(
  state: ConnectionsState,
  layout: OrgLayout,
  org: string,
  kind: ListKind,
  all: readonly string[],
): ChoiceView {
  const ids = [...(allowedIds(state, layout, org, kind, all) ?? all)].toSorted();
  const choice = state.organizations[org]?.[kind];
  if (choice && "shared" in choice && org !== layout.ids[0]) return { kind: "shared", ids };
  if (choice && "ids" in choice) return { kind: ids.length ? "own" : "none", ids };
  if (org === layout.ids[0] || layout.ids.length < 2) return { kind: "everything", ids };
  return { kind: "none", ids };
}

/** Where an organization's Executor comes from: the first organization's (`executor.json`), its own file, or none. */
export function executorSource(state: ConnectionsState, layout: OrgLayout, org: OrgId): "main" | "own" {
  if (layout.ids.length < 2) return "main";
  const home = homeOf(layout, org);
  if (!home || home === layout.ids[0] || state.organizations[home]?.executor?.shared) return "main";
  return "own";
}

/** An organization's own Executor file, in the keys' folder next to `executor.json`. */
export const executorFileOf = (org: string) => {
  if (!/^org_[a-f0-9]{12}$/.test(org)) throw new ConnectionsError("Organization not found.", 404);
  return `executor-${org}.json`;
};

/** The state with one organization's choice changed, or an error when it can't be (another has one of those ids). */
export function withChoice(
  state: ConnectionsState,
  layout: OrgLayout,
  org: string,
  kind: ListKind,
  choice: ListChoice | null,
): ConnectionsState {
  if (!layout.ids.includes(org)) throw new ConnectionsError("Organization not found.", 404);
  const first = layout.ids[0];
  if (choice && "shared" in choice && org === first)
    throw new ConnectionsError("The first organization can't share another's.");
  if (choice && "ids" in choice) {
    const taken = claimedBesides(state, layout, kind, org);
    if (choice.ids.some((id) => taken.has(id)))
      throw new ConnectionsError(
        kind === "ai"
          ? "That account is another organization's. Take it out there first."
          : "That server is another organization's. Take it out there first.",
        409,
      );
  }
  const entry = { ...state.organizations[org] };
  if (choice) entry[kind] = choice;
  else delete entry[kind];
  return { ...state, organizations: { ...state.organizations, [org]: entry } };
}

/**
 * The file, read on every question (it is small) and written whole. It never fails open: a file that is there but refused
 * (a link, not private, broken) keeps the last one read and, with none, counts as empty, which leaves every organization
 * but the first with nothing.
 */
export function createConnectionsStore(
  file: string,
  { beforeWrite, warn = console.warn }: { beforeWrite?: () => void; warn?: (message: string) => void } = {},
) {
  let lastKnown: ConnectionsState | undefined;
  let warned = false;
  const read = (): ConnectionsState => {
    const text = readPrivate(file);
    if (text !== null) {
      try {
        lastKnown = parseConnections(JSON.parse(text));
        warned = false;
        return lastKnown;
      } catch {}
    } else if (!lstatSync(file, { throwIfNoEntry: false })) {
      lastKnown = parseConnections(null);
      warned = false;
      return lastKnown;
    }
    if (!warned) {
      warned = true;
      warn("Organizations: the connections file is not a private file of yours, so the last one read is kept.");
    }
    return lastKnown ?? parseConnections(null);
  };
  let queue: Promise<unknown> = Promise.resolve();
  /** One change at a time: read, change, write. */
  const change = (fn: (now: ConnectionsState) => ConnectionsState): Promise<ConnectionsState> => {
    const run = queue.then(async () => {
      const next = fn(read());
      beforeWrite?.();
      await replaceFile(file, JSON.stringify(next, null, 2) + "\n", 0o600);
      lastKnown = next;
      return next;
    });
    queue = run.catch(() => undefined);
    return run;
  };
  return {
    file,
    read,
    setChoice: (layout: OrgLayout, org: string, kind: ListKind, choice: ListChoice | null) =>
      change((now) => withChoice(now, layout, org, kind, choice)),
    setExecutorShared: (layout: OrgLayout, org: string, shared: boolean) =>
      change((now) => {
        if (!layout.ids.includes(org)) throw new ConnectionsError("Organization not found.", 404);
        if (org === layout.ids[0]) throw new ConnectionsError("The first organization can't share another's.");
        const entry = { ...now.organizations[org] };
        if (shared) entry.executor = { shared: true };
        else delete entry.executor;
        return { ...now, organizations: { ...now.organizations, [org]: entry } };
      }),
    /** What Kinbot holds in one bot project now (null: nothing, the entry goes). */
    setHeld: (key: string, value: Held | null) =>
      change((now) => {
        const held = { ...now.held };
        const parsed = value ? parseHeld(value) : null;
        if (parsed) held[key] = parsed;
        else delete held[key];
        const { held: _old, ...rest } = now;
        return Object.keys(held).length ? { ...rest, held } : rest;
      }),
    /** A deleted organization takes its choices with it: its accounts and servers go back to the first. */
    forget: (org: string) =>
      change((now) => {
        const organizations = { ...now.organizations };
        delete organizations[org];
        return { ...now, organizations };
      }),
    /** Keeps (or, with undefined, drops) T3's fallback model from before it was turned off. */
    setFallbackBefore: (value: unknown) =>
      change((now) => {
        const { fallbackBefore: _old, ...next }: ConnectionsState = now;
        return value === undefined ? next : { ...next, fallbackBefore: value };
      }),
  };
}
export type ConnectionsStore = ReturnType<typeof createConnectionsStore>;
