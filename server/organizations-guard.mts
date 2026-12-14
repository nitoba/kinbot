// (#306) Whether the organizations can be told apart right now, for what keeps them apart: the Vault (vault-organizations.mts)
// and the shared memory (shared-memory-places.mts).
//
// - One organization (or none yet): nothing is checked, as before organizations. The owner's single-organization install
//   never changes here.
// - Two or more, and the store open (organizations-live.mts): each bot is in its own.
// - Two or more and no way to tell, which fails closed: the store isn't open yet (the start, or a placing that fails and is
//   tried again every minute), so `peek` reads `organizations.db` directly; or this machine of a cluster doesn't hold the
//   organizations another machine made (`organizations.db` isn't synced: the marker below is). Bots then see and save
//   nothing in the Vault, and only a bot known to be in the first organization keeps the first shared memory.
//
// The marker, `.botapp/organizations.json`, lists the organizations' ids of the machine where they were changed last, its
// first one first. It is synced to the other machines (node-sync.mts) before the Vault, so a machine that gets another's
// items knows first that it can't tell them apart. Each machine makes its own first organization, so a marker whose first
// is this machine's is its own (or one it wrote a moment ago, before a change): only another machine's closes it. Two
// machines that each make organizations close each other until one has a single one.
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import type { OrganizationsPeek } from "./organizations-store.mts";
import { replaceFile } from "./safe-write.mts";

export const ORGANIZATIONS_MARKER = "organizations.json";
const ORG_ID = /^org_[a-f0-9]{12}$/u;
const PEEK_MS = 5_000;

/** What the guard needs of the store. */
export type GuardedStore = { count(): number; list(): ReadonlyArray<{ id: string }> };

export type OrganizationsView<S> =
  | { kind: "one" }
  | { kind: "ready"; store: S }
  /** Two or more that can't be told apart: `first` and `botOrganization` say what `organizations.db` knows, if anything. */
  | { kind: "closed"; first: string | null; botOrganization: (slug: string) => string | null };

const NOTHING_KNOWN = { kind: "closed", first: null, botOrganization: () => null } as const;

/** The view from the store alone (tests, and a gateway without a guard): one organization, or each in its own. */
export function storeView<S extends { count(): number }>(store: () => S | null): () => OrganizationsView<S> {
  return () => {
    const opened = store();
    return opened && opened.count() > 1 ? { kind: "ready", store: opened } : { kind: "one" };
  };
}

export function createOrganizationsGuard<S extends GuardedStore>({
  store,
  peek,
  marker = () => null,
  now = () => Date.now(),
  log = () => {},
}: {
  /** The store, or null while it isn't open. */
  store: () => S | null;
  /** `organizations.db` read directly (organizations-store.mts `peekOrganizations`). */
  peek: () => OrganizationsPeek | null;
  /** The ids in the cluster's marker (`readOrganizationsMarker`), or null. */
  marker?: () => readonly string[] | null;
  now?: () => number;
  log?: (line: string) => void;
}): () => OrganizationsView<S> {
  let peeked: { at: number; value: OrganizationsPeek | null } | null = null;
  /** Read again every few seconds while the store is closed; a read that fails keeps the last one. */
  function peekNow() {
    const at = now();
    if (peeked && at - peeked.at < PEEK_MS) return peeked.value;
    try {
      peeked = { at, value: peek() };
    } catch (error) {
      log(`[organizations] Couldn't read the organizations: ${(error as Error).message}`);
      peeked = { at, value: peeked?.value ?? null };
    }
    return peeked.value;
  }

  /** Another machine's organizations, two or more, that this one doesn't hold (its first organization isn't theirs). */
  const elsewhere = (localFirst: string | null | undefined) => {
    const ids = marker();
    return Boolean(ids && ids.length > 1 && ids[0] !== localFirst);
  };

  return () => {
    const opened = store();
    if (opened) {
      peeked = null;
      if (elsewhere(opened.list()[0]?.id)) return NOTHING_KNOWN;
      return opened.count() > 1 ? { kind: "ready", store: opened } : { kind: "one" };
    }
    const local = peekNow();
    if (elsewhere(local?.ids[0])) return NOTHING_KNOWN;
    if (!local || local.ids.length < 2) return { kind: "one" };
    return { kind: "closed", first: local.ids[0] ?? null, botOrganization: (slug) => local.bots.get(slug) ?? null };
  };
}

/** The marker's ids, read again when the file changes; null when there is none (or it isn't one). */
export function organizationsMarkerReader(appDir: string): () => readonly string[] | null {
  const file = path.join(appDir, ORGANIZATIONS_MARKER);
  let seen: { stamp: string; ids: readonly string[] | null } | null = null;
  return () => {
    let stamp: string;
    try {
      const stats = statSync(file);
      stamp = `${stats.mtimeMs}:${stats.size}`;
    } catch {
      return null;
    }
    if (seen?.stamp === stamp) return seen.ids;
    let ids: readonly string[] | null = null;
    try {
      const parsed = JSON.parse(readFileSync(file, "utf8")) as { organizations?: unknown };
      if (Array.isArray(parsed.organizations))
        ids = parsed.organizations.filter((id): id is string => typeof id === "string" && ORG_ID.test(id));
    } catch {
      // A marker that can't be read is no marker: a peer writes it whole (node-sync.mts), so this passes.
    }
    seen = { stamp, ids };
    return ids;
  };
}

/**
 * Writes this machine's organizations in the marker, for the cluster. `onlyIfMissing`: at the start, only when there is no
 * marker yet, so a machine starting up doesn't take the marker from the one where the organizations were changed.
 */
export async function writeOrganizationsMarker(
  appDir: string,
  ids: readonly string[],
  { onlyIfMissing = false }: { onlyIfMissing?: boolean } = {},
): Promise<boolean> {
  const file = path.join(appDir, ORGANIZATIONS_MARKER);
  if (onlyIfMissing && existsSync(file)) return false;
  await replaceFile(file, `${JSON.stringify({ version: 1, organizations: ids })}\n`, 0o644); // never through a link
  return true;
}
