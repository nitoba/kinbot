// Accounts the app adds to T3 (Settings › Models › "Add account"): a second Claude account as a provider instance of its own,
// with its own config folder, and turning on a provider T3 has off. Only through T3's own settings RPC, as isolation-control.mts does.
//
// A second account never shares anything with the first: its folder (`~/.claude-<name>`) is new, made here and never one that was
// there, and T3 runs both the sign-in and the bots with `CLAUDE_CONFIG_DIR` on it (the instance's `homePath`). It takes no Binary path from the
// first account either: that can be a script of the owner's that goes to one account whatever the folder. Only Claude: a second
// Codex's folder would be one the isolation doesn't hide (docs/design/ISOLATION.md).
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmdirSync, unlinkSync } from "node:fs";
import path from "node:path";
import { accountOf, isFolderCopy } from "../shared/model.mts";
import { ACCOUNT_PREFIX, addedHere, canHaveAnother, ProviderError, t3Detail, type Providers } from "./providers.mts";

type Rpc = { call(tag: string, payload: object, options?: { timeoutMs?: number }): Promise<any> };
type Instance = Record<string, any>;

const CALL_MS = 15_000;

const slugOf = (name: string) =>
  name
    .normalize("NFD")
    .replace(/[^\p{L}\p{N}]+/gu, (run) => (/^\p{M}+$/u.test(run) ? "" : "-"))
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, "")
    .replace(/^-+|-+$/g, "")
    .slice(0, 24) || "account";

/** The name a person gives an account: one short line. */
export function parseName(value: unknown): string {
  const name = typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "";
  if (!name || name.length > 40 || /\p{C}/u.test(name))
    throw new ProviderError(400, "bad-name", "Give the account a short name.");
  return name;
}

/** A folder that wasn't there: never one another account could be signed in to. `projects` marks it as an account's (own-files.mts). */
function newFolder(home: string, slug: string): { dir: string; slug: string } {
  for (let n = 1; n < 100; n++) {
    const name = n === 1 ? slug : `${slug}-${n}`;
    const dir = path.join(home, `.claude-${name}`);
    try {
      mkdirSync(dir, { mode: 0o700 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") continue;
      throw new ProviderError(500, "no-folder", "Couldn't make the account's folder on this computer.");
    }
    mkdirSync(path.join(dir, "projects"), { mode: 0o700 });
    return { dir, slug: name };
  }
  throw new ProviderError(409, "name-taken", "There is an account with that name already.");
}

/** Whether a sign-in to Claude is in an account's folder. A file that can't be read counts as one. */
function loginIn(dir: string): boolean {
  const file = path.join(dir, ".credentials.json");
  if (!existsSync(file)) return false;
  try {
    return !!JSON.parse(readFileSync(file, "utf8"))?.claudeAiOauth;
  } catch {
    return true;
  }
}

/**
 * Only while nothing of the person's is in it. Claude writes a `.claude.json` and a copy of it as soon as T3 asks whether anybody is
 * signed in; those go with the folder unless they hold a sign-in.
 */
function dropFolder(dir: string) {
  const at = (name: string) => path.join(dir, name);
  const backups = at("backups");
  try {
    const held = readdirSync(dir);
    if (held.some((name) => !["projects", "backups", ".claude.json"].includes(name))) return;
    if (["projects", "backups"].some((name) => held.includes(name) && !lstatSync(at(name)).isDirectory())) return;
    const copies = held.includes("backups") ? readdirSync(backups) : [];
    if (copies.some((name) => !name.startsWith(".claude.json.backup."))) return;
    const files = [
      ...(held.includes(".claude.json") ? [at(".claude.json")] : []),
      ...copies.map((name) => path.join(backups, name)),
    ];
    for (const file of files)
      if (!lstatSync(file).isFile() || /"(primaryApiKey|oauthAccount)"/.test(readFileSync(file, "utf8"))) return;
    // Fails, before anything else goes, on one with a conversation in it.
    if (held.includes("projects")) rmdirSync(at("projects"));
    for (const file of files) unlinkSync(file);
    if (held.includes("backups")) rmdirSync(backups);
    rmdirSync(dir);
  } catch {
    // something is in it
  }
}

export function createProviderAccounts({
  rpc,
  providers,
  home,
  here,
  isolation,
  waitMs = 10_000,
}: {
  rpc: () => Promise<Rpc>;
  providers: Pick<Providers, "list" | "cancelSignIn" | "refresh" | "announce" | "forget">;
  home: string;
  /** Whether T3 runs on this computer: elsewhere, the folder would be made on the wrong one. */
  here: () => boolean;
  /** "Isolate bots from Kinbot's secrets": an account added while it is on starts in the wrapper, never outside it. */
  isolation: {
    exclusive: <T>(change: () => Promise<T>) => Promise<T>;
    /** The Binary path the new account must have (its wrapper), or null while isolation is off. */
    cover: (id: string, folder: string) => Promise<string | null>;
    forget: (id: string) => Promise<void>;
  };
  /** How long T3 may take to list a change. */
  waitMs?: number;
}) {
  const call = async (tag: string, payload: object) => {
    let client: Rpc;
    try {
      client = await rpc();
    } catch {
      throw new ProviderError(502, "t3-unavailable", "T3 isn't answering.");
    }
    try {
      return await client.call(tag, payload, { timeoutMs: CALL_MS });
    } catch (error) {
      throw new ProviderError(502, "t3-failed", t3Detail(error));
    }
  };
  const instances = async (): Promise<Record<string, Instance>> =>
    (await call("server.getSettings", {}))?.providerInstances ?? {};
  const mutate = (providerInstanceMutation: object) =>
    call("server.updateSettings", { patch: {}, providerInstanceMutation });
  /**
   * A change whose answer may be lost (T3 slow, the connection gone) after T3 made it: `done` looks at T3's own settings then. `undo` runs
   * only when they say it wasn't made; when they can't be read either, nothing is taken out.
   */
  async function settle(
    mutation: object,
    done: (all: Record<string, Instance>) => boolean,
    undo?: () => Promise<void>,
  ) {
    try {
      await mutate(mutation);
    } catch (error) {
      const all = await instances().catch(() => null);
      if (all && done(all)) return;
      if (all) await undo?.();
      throw error;
    }
  }

  const found = async (id: string) => (await providers.list()).find((provider) => provider.id === id);
  async function need(id: string) {
    const provider = await found(id);
    if (!provider) throw new ProviderError(404, "unknown-provider", "No such provider.");
    return provider;
  }
  /** Until T3's own list says it. */
  async function until(id: string, ready: (provider: Awaited<ReturnType<typeof found>>) => boolean) {
    const end = Date.now() + waitMs;
    for (;;) {
      if (ready(await found(id))) return true;
      if (Date.now() >= end) return false;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }

  return {
    /** Another account of a provider that is here already. Answers its id, signed out. */
    async add(body: unknown): Promise<{ id: string }> {
      const input = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
      const name = parseName(input.name);
      const driver = String(input.driver ?? "");
      if (!canHaveAnother(driver))
        throw new ProviderError(409, "cannot-add", "Another account of this provider can't be added from here.");
      if (!here()) throw new ProviderError(409, "elsewhere", "T3 Code is on another computer. Add the account there.");
      const id = await isolation.exclusive(async () => {
        const all = await providers.list();
        // T3 signs it in with its own folder; the gateway's own way to run `claude` only knows the first account's.
        if (!all.some((provider) => provider.driver === driver && provider.installed && provider.signIn === "t3"))
          throw new ProviderError(409, "cannot-add", "Another account of this provider can't be added from here.");
        if (all.some((provider) => provider.name.toLowerCase() === name.toLowerCase()))
          throw new ProviderError(409, "name-taken", "There is an account with that name already.");
        const taken = new Set([...all.map((provider) => provider.id), ...Object.keys(await instances())]);
        const { dir, slug } = newFolder(home, slugOf(name));
        let next = `${ACCOUNT_PREFIX}${slug}`;
        for (let n = 2; taken.has(next); n++) next = `${ACCOUNT_PREFIX}${slug}-${n}`;
        const undo = async () => {
          await isolation.forget(next).catch(() => {});
          dropFolder(dir);
        };
        let binaryPath: string | null;
        try {
          binaryPath = await isolation.cover(next, dir);
        } catch (error) {
          await undo();
          throw error;
        }
        await settle(
          {
            // `create`, not `upsert`: T3 refuses it over an instance that exists.
            operation: "create",
            instanceId: next,
            instance: {
              driver,
              displayName: name,
              enabled: true,
              config: { homePath: dir, ...(binaryPath ? { binaryPath } : {}) },
            },
          },
          (now) => now[next]?.config?.homePath === dir,
          undo,
        );
        return next;
      });
      if (!(await until(id, (provider) => provider !== undefined)))
        throw new ProviderError(
          504,
          "t3-slow",
          "T3 Code is taking long to show the account. It will appear in the list.",
        );
      await providers.announce();
      return { id };
    },

    /** Takes out an account `add` made, while it is signed out. Its folder stays if anything is in it. */
    async remove(id: string): Promise<void> {
      if (!addedHere(id))
        throw new ProviderError(409, "not-ours", "This account was made in T3 Code. Remove it there.");
      await need(id);
      await providers.cancelSignIn(id);
      // What T3 last saw may be older than a sign-in that just ended.
      if (!(await providers.refresh(id)))
        throw new ProviderError(
          502,
          "cannot-check",
          "T3 Code couldn't check whether somebody is signed in. Try again.",
        );
      await isolation.exclusive(async () => {
        if ((await need(id)).signedIn) throw new ProviderError(409, "signed-in", "Sign out of the account first.");
        const all = await instances();
        const folder = all[id]?.config?.homePath;
        // T3 may not see a sign-in that is there (one that expired, say), and it would be left on the disk with nothing to sign it out.
        if (typeof folder === "string" && loginIn(folder))
          throw new ProviderError(
            409,
            "login-left",
            "Its sign-in is still on this computer. Sign in again, then sign out.",
          );
        // Its copies first (room-folder.mts): one left behind would go on signed out, with nobody to see it.
        for (const one of [...Object.keys(all).filter((copy) => isFolderCopy(copy) && accountOf(copy) === id), id]) {
          await settle({ operation: "remove", instanceId: one }, (now) => !(one in now));
          await isolation.forget(one);
        }
        providers.forget(id);
        if (typeof folder === "string" && path.dirname(folder) === home) dropFolder(folder);
      });
      await until(id, (provider) => provider === undefined);
      await providers.announce();
    },

    /** Turns on a provider that is off in T3. */
    async turnOn(id: string): Promise<void> {
      const provider = await need(id);
      if (!provider.enabled) {
        await isolation.exclusive(async () => {
          const instance: Instance = (await instances())[id] ?? { driver: provider.driver };
          // The write replaces the whole instance, so a value T3 hides would be lost.
          if (
            (instance.environment ?? []).some((one: Instance) => one?.valueRedacted === true || one?.sensitive === true)
          )
            throw new ProviderError(
              409,
              "cannot-turn-on",
              "T3 Code keeps secret values for this one, so turn it on there.",
            );
          const { config } = instance;
          await mutate({
            operation: "upsert",
            instanceId: id,
            instance: {
              ...instance,
              enabled: true,
              ...(config?.enabled === false ? { config: { ...config, enabled: true } } : {}),
            },
          });
        });
        if (!(await until(id, (now) => now?.enabled === true)))
          throw new ProviderError(504, "t3-slow", "T3 Code is taking long to turn it on. Try again in a moment.");
        await providers.refresh(id);
      }
      await providers.announce();
    },
  };
}

export type ProviderAccounts = ReturnType<typeof createProviderAccounts>;
