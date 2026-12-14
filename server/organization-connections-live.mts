// The gateway's answers about what each organization connects (#306): which AI accounts, Executor and MCP servers a bot
// may use, by its organization (organization-connections.mts has the rules). With one organization, or before the
// organizations could be read, nothing is limited: the install runs as before. It also keeps T3's fallback model off while
// there are two organizations or more: T3 uses it for a conversation whose model is gone and to write titles, so one
// organization's conversation would go to the account of the first.
import path from "node:path";
import type { ExecutorConfiguration } from "./executor-config.mts";
import { createSavedExecutorStore, executorConfigurationWith, type SavedExecutorStore } from "./executor-saved.mts";
import {
  allowedIds,
  choiceView,
  claimedBesides,
  executorFileOf,
  executorSource,
  homeOf,
  type ConnectionsStore,
  type OrgLayout,
} from "./organization-connections.mts";
import type { OrgId } from "./organizations.mts";
import type { OrganizationsStore } from "./organizations-store.mts";

type T3Settings = { fallbackModelSelection?: unknown } | null | undefined;

export function linkConnections({
  organizations,
  connections,
  keysDir,
  beforeWrite,
  mainExecutor,
  t3Settings,
  log = (message) => console.warn("[organizations]", message),
}: {
  organizations: () => OrganizationsStore | null;
  connections: ConnectionsStore;
  keysDir: string;
  beforeWrite?: () => void;
  /** The first organization's Executor: `executor.json`, else the `EXECUTOR_*` variables. */
  mainExecutor: () => ExecutorConfiguration;
  /** T3's settings: read them, and patch them. */
  t3Settings: { read: () => Promise<T3Settings>; update: (patch: object) => Promise<T3Settings> };
  log?: (message: string) => void;
}) {
  const layout = (): OrgLayout => {
    try {
      return {
        ids:
          organizations()
            ?.list()
            .map((org) => org.id) ?? [],
      };
    } catch {
      return { ids: [] };
    }
  };
  const botOrg = (slug: string): OrgId => {
    try {
      return organizations()?.botOrganization(slug) ?? null;
    } catch {
      return null;
    }
  };
  const stores = new Map<string, SavedExecutorStore>();
  /** An organization's own Executor setup, in the keys' folder. */
  const savedExecutor = (org: string) => {
    let store = stores.get(org);
    if (!store) {
      store = createSavedExecutorStore(path.join(keysDir, executorFileOf(org)), { beforeWrite });
      stores.set(org, store);
    }
    return store;
  };
  /** An organization's own Executor configuration: only what it saved, never the environment's (the first one's). */
  const ownExecutor = (org: string): ExecutorConfiguration => executorConfigurationWith(savedExecutor(org).read(), {});
  const executorOfOrg = (org: OrgId): ExecutorConfiguration => {
    const now = layout();
    const home = homeOf(now, org);
    return executorSource(connections.read(), now, org) === "main" || !home ? mainExecutor() : ownExecutor(home);
  };

  let syncing: Promise<void> | null = null;
  /** T3's fallback model off with two organizations or more; back as it was with one. */
  async function syncFallback() {
    const now = layout();
    if (now.ids.length === 0) return;
    const state = connections.read();
    // One organization, and nothing to put back: T3 isn't even asked.
    if (now.ids.length < 2 && state.fallbackBefore === undefined) return;
    const settings = await t3Settings.read();
    if (!settings) return;
    const current = settings.fallbackModelSelection ?? null;
    if (now.ids.length >= 2) {
      if (current === null) return;
      // Kept before T3 is changed: a crash in between leaves it saved, never lost.
      if (state.fallbackBefore === undefined) await connections.setFallbackBefore(current);
      await t3Settings.update({ fallbackModelSelection: null });
      log("T3's fallback model is off while there is more than one organization.");
      return;
    }
    if (state.fallbackBefore === undefined) return;
    if (current === null && state.fallbackBefore !== null)
      await t3Settings.update({ fallbackModelSelection: state.fallbackBefore });
    await connections.setFallbackBefore(undefined);
  }

  return {
    layout,
    botOrg,
    /** The AI accounts a bot may run on, of `all`; null: no limit. */
    instancesFor: (slug: string, all: readonly string[]) =>
      allowedIds(connections.read(), layout(), botOrg(slug), "ai", all),
    /** The MCP servers a bot may have on, of `all`; null: no limit. */
    serversFor: (slug: string, all: readonly string[]) =>
      allowedIds(connections.read(), layout(), botOrg(slug), "mcp", all),
    /** The MCP servers an organization may use, of `all`; null: no limit. */
    serversOfOrg: (org: OrgId, all: readonly string[]) => allowedIds(connections.read(), layout(), org, "mcp", all),
    /** The bot's Executor: its organization's. */
    executorFor: (slug: string) => executorOfOrg(botOrg(slug)),
    executorOfOrg,
    /** Whether the organization keeps its own Executor (not the first one's). */
    ownsExecutor: (org: string) => executorSource(connections.read(), layout(), org) === "own",
    savedExecutor,
    view(org: string, all: { instances: readonly string[]; servers: readonly string[] }) {
      const state = connections.read();
      const now = layout();
      const executor = executorOfOrg(org);
      // What the organization could take: what no other one has in its own list.
      const free = (kind: "ai" | "mcp", ids: readonly string[]) => {
        const taken = claimedBesides(state, now, kind, org);
        return ids.filter((id) => !taken.has(id));
      };
      return {
        ai: { ...choiceView(state, now, org, "ai", all.instances), available: free("ai", all.instances) },
        mcp: { ...choiceView(state, now, org, "mcp", all.servers), available: free("mcp", all.servers) },
        executor: {
          kind:
            executorSource(state, now, org) === "own"
              ? executor.profile
                ? "own"
                : "none"
              : org === now.ids[0] || now.ids.length < 2
                ? executor.profile
                  ? "everything"
                  : "none"
                : "shared",
          configured: Boolean(executor.profile),
        },
      };
    },
    /** Runs `syncFallback`, one at a time; never throws. */
    syncFallback(): Promise<void> {
      syncing ??= syncFallback()
        .catch((error) => log(`Couldn't set T3's fallback model: ${error instanceof Error ? error.message : error}`))
        .finally(() => {
          syncing = null;
        });
      return syncing;
    },
  };
}
export type ConnectionsLink = ReturnType<typeof linkConnections>;
