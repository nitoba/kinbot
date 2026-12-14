// (#306 stage 1.6) The shared memory is one per organization: what `memory_remember` with `everyBot` saves, and what the
// `<memory>` block of every bot of the organization carries. The first organization's is `.botapp/shared-memory.md`, the file
// every bot read before organizations, so an install with one organization (and a Kinbot put back) reads the same file. Each
// other organization's is `.botapp/orgs/<id>/shared-memory.md`, made the first time one of its bots needs it.
//
// The searchable copy (memory search, ai-memory's `shared` project) holds the first organization's only: a bot of another
// organization searches its own memory, and its organization's shared memory reaches it in the `<memory>` block. With two
// organizations or more, an isolated session no longer finds any shared file in `.botapp` (isolation.mts `botAppFiles`): the
// sandbox can't tell the bots apart there, and the `<memory>` block already carries each one's.
import { promises as fs } from "node:fs";
import path from "node:path";
import { createFileOnce } from "./safe-write.mts";

export const SHARED_MEMORY = "shared-memory.md";
export const SHARED_MEMORY_HEADER = "# Shared facts (all Bots)\n\n";
const ORG_ID = /^org_[a-f0-9]{12}$/u;

/** The parts of the organizations' store the shared memory needs. */
export type SharedMemoryOrgStore = {
  count(): number;
  list(): ReadonlyArray<{ id: string }>;
  botOrganization(slug: string): string | null;
};

export function createSharedMemoryPlaces({
  appDir,
  store,
}: {
  /** `<botsRoot>/.botapp`. */
  appDir: string;
  /** The store, or null while it isn't open: then every bot reads the first file, as before organizations. */
  store: () => SharedMemoryOrgStore | null;
}) {
  const first = path.join(appDir, SHARED_MEMORY);
  /** The store when there is something to keep apart: two organizations or more. */
  const many = () => {
    const opened = store();
    return opened && opened.count() > 1 ? opened : null;
  };
  /** An organization's file (the first's is the one from before organizations). */
  const ofOrganization = (org: string, organizations: SharedMemoryOrgStore) =>
    org === organizations.list()[0]?.id || !ORG_ID.test(org) ? first : path.join(appDir, "orgs", org, SHARED_MEMORY);

  /** The file of a bot's organization. Null: with two organizations or more, a bot in none has no shared memory. */
  function pathFor(slug: string): string | null {
    const organizations = many();
    if (!organizations) return first;
    const org = organizations.botOrganization(slug);
    return org ? ofOrganization(org, organizations) : null;
  }

  return {
    /** The first organization's file: `.botapp/shared-memory.md`. */
    first,
    /** Whether shared memory is kept apart now (two organizations or more). */
    separate: () => many() !== null,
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
