// Bot memory on Kinbot's own ai-memory, wired from what the gateway already has (issue #112, step 1). gateway.mts only
// calls this and mounts what it returns; the pieces are memory-*.mts: the pinned release, the process and its keys, the
// copy of the Markdown files, search, the bot tools, the routes and the Health row.
import { createMemoryMcpTools, type GuestPages } from "./memory-mcp.mts";
import { createMemoryRoutes } from "./memory-routes.mts";
import { createMemorySearch } from "./memory-search.mts";
import { createMemoryStore, type StoreDeps } from "./memory-store.mts";
import { createMemorySync, type SyncBot, type SyncJudge } from "./memory-sync.mts";
import type { SendFn } from "./routes/router.mts";

export function createMemoryWire({
  home,
  keysDir,
  sharedFile,
  roster,
  botExists,
  send,
  beforeKeysWrite,
  log = (line: string) => console.log(line),
  env,
  store: storeOverrides = {},
  sync: syncOptions = {},
  judge = null,
  mask,
  maskSnippet,
  sharedFor,
  guest,
}: {
  home: string;
  keysDir: string;
  /** `<botsRoot>/.botapp/shared-memory.md`. */
  sharedFile: string;
  /** Every bot the copy covers, with the folder its `memory/` is in. */
  roster: () => Promise<SyncBot[]>;
  botExists: (slug: string) => Promise<boolean>;
  send: SendFn;
  beforeKeysWrite?: () => void;
  log?: (line: string) => void;
  env?: NodeJS.ProcessEnv;
  store?: Partial<StoreDeps>;
  /** For a test: how soon a copy is compared with the store again. */
  sync?: { recheckMs?: number; now?: () => number };
  /** (#66) What the review ledger judged; the rest of a file stays out of the search copy. */
  judge?: SyncJudge | null;
  /** (#180) Masks a secret in a search hit or a page on its way to the Memory tab. */
  mask?: <T>(value: T) => T;
  /** (#180) The same for a hit's snippet, which may be cut inside a secret. */
  maskSnippet?: (text: string) => string;
  /** (#306) Whether a bot's organization's shared memory is the searchable one (the first organization's). */
  sharedFor?: (slug: string) => boolean;
  /** What the people the bot works for right now may be given of its memory; null in the server owner's turn. */
  guest?: (slug: string) => Promise<GuestPages | null>;
}) {
  // The sync is made after the store, but the store's `onReady` needs it: one late-bound call.
  let sync: ReturnType<typeof createMemorySync> | null = null;
  const store = createMemoryStore({
    home,
    keysDir,
    env,
    beforeKeysWrite,
    log,
    onReady: () => {
      sync?.reset();
      void roster()
        .then((bots) => sync?.run(bots))
        .catch((error) => log(`memory: first copy failed: ${(error as Error).message}`));
    },
    ...storeOverrides,
  });
  sync = createMemorySync({ store, sharedFile, roster, log, judge, ...syncOptions });
  const search = createMemorySearch({ store, ...(sharedFor ? { sharedFor } : {}) });
  return {
    store,
    search,
    /** Starts the store in the background. Never throws; the bots keep their files whatever happens. */
    start: () => store.start(),
    stop: () => store.stop(),
    /** The watcher's tick: copies what changed. A no-op while the store isn't ready. */
    sync: (bots: SyncBot[]) =>
      store.ready()
        ? sync!.run(bots).catch((error) => log(`memory: copy failed: ${(error as Error).message}`))
        : Promise.resolve(null),
    /** A bot was deleted or released: its key stops working and its copy is deleted. The Markdown files stay as they are. */
    async forget(slug: string) {
      sync?.forget(slug);
      await store.forgetBot(slug).catch((error) => log(`memory: couldn't forget ${slug}: ${(error as Error).message}`));
    },
    /** The bot tools, or null while memory search isn't on this machine (off, or not installed). */
    tools: createMemoryMcpTools({ search, guest, log }),
    enabled: () => store.enabled(),
    routes: createMemoryRoutes({ search, botExists, send, mask, maskSnippet }),
    status: () => store.status(),
  };
}

export type MemoryWire = ReturnType<typeof createMemoryWire>;
