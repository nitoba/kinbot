// (#306 stage 1.6) The shared memory is one per organization: what `memory_remember` with `everyBot` saves, and what the
// `<memory>` block of every bot of the organization carries. The first organization's is `.botapp/shared-memory.md`, the file
// every bot read before organizations, so an install with one organization (and a Kinbot put back) reads the same file. Each
// other organization's is `.botapp/orgs/<id>/shared-memory.md`, made the first time one of its bots needs it.
//
// The searchable copy (memory search, ai-memory's `shared` project) holds the first organization's only: a bot of another
// organization searches its own memory, and its organization's shared memory reaches it in the `<memory>` block. With two
// organizations or more, an isolated session no longer finds any shared file in `.botapp` (isolation.mts `botAppFiles`): the
// sandbox can't tell the bots apart there, and the `<memory>` block already carries each one's.
//
// While two organizations or more can't be told apart (organizations-guard.mts: the store isn't open yet, or another
// machine's organizations), only a bot `organizations.db` says is in the first keeps the first file; every other has none.
import { promises as fs } from "node:fs";
import path from "node:path";
import { storeView, type OrganizationsView } from "./organizations-guard.mts";
import { createFileOnce } from "./safe-write.mts";

export const SHARED_MEMORY = "shared-memory.md";
export const SHARED_MEMORY_HEADER = "# Shared facts (all Bots)\n\n";
const ORG_ID = /^org_[a-f0-9]{12}$/u;

/** Where an organization other than the first keeps its shared memory (the first's is `.botapp/shared-memory.md`). */
export const orgSharedMemoryFile = (appDir: string, org: string) => path.join(appDir, "orgs", org, SHARED_MEMORY);

/** The parts of the organizations' store the shared memory needs. */
export type SharedMemoryOrgStore = {
  count(): number;
  list(): ReadonlyArray<{ id: string }>;
  botOrganization(slug: string): string | null;
};

export function createSharedMemoryPlaces({
  appDir,
  store,
  view = storeView(store),
}: {
  /** `<botsRoot>/.botapp`. */
  appDir: string;
  /** The store, or null while it isn't open. */
  store: () => SharedMemoryOrgStore | null;
  /** Whether the organizations can be told apart now (organizations-guard.mts); without it, the store's count says. */
  view?: () => OrganizationsView<SharedMemoryOrgStore>;
}) {
  const first = path.join(appDir, SHARED_MEMORY);
  /** An organization's file (the first's is the one from before organizations). */
  const ofOrganization = (org: string, organizations: SharedMemoryOrgStore) =>
    org === organizations.list()[0]?.id || !ORG_ID.test(org) ? first : orgSharedMemoryFile(appDir, org);

  /** The file of a bot's organization. Null: with two organizations or more, a bot in none has no shared memory. */
  function pathFor(slug: string): string | null {
    const now = view();
    if (now.kind === "one") return first;
    if (now.kind === "closed") return now.first && now.botOrganization(slug) === now.first ? first : null;
    const org = now.store.botOrganization(slug);
    return org ? ofOrganization(org, now.store) : null;
  }

  return {
    /** The first organization's file: `.botapp/shared-memory.md`. */
    first,
    /** Whether shared memory is kept apart now (two organizations or more). */
    separate: () => view().kind !== "one",
    pathFor,
    /** `pathFor`, with the file made (and its folder) when it isn't there yet, so a save has somewhere to go. */
    async fileFor(slug: string): Promise<string | null> {
      const file = pathFor(slug);
      if (!file) return null;
      if (file !== first) await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o755 });
      await createFileOnce(file, SHARED_MEMORY_HEADER);
      return file;
    },
    /** Whether a bot's searchable shared memory (ai-memory's `shared`, the first organization's) is its organization's. */
    searchable: (slug: string) => pathFor(slug) === first,
  };
}
export type SharedMemoryPlaces = ReturnType<typeof createSharedMemoryPlaces>;
