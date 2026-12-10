// What the gateway trusts about a bot and the bot must not set for itself (#197): how Executor answers its app approvals
// (`executorApproval`) and the model it runs on (`model`). They used to be in the bot's own `.bot/bot.json`, which the bot edits (its
// name and its face are there), so a bot could turn "ask" into "automatic". Now they are operator state in the keys' folder,
// `~/.config/kinbot/keys/<install>/bot-settings.json`, beside access-levels.json, which the isolation wrapper hides whole.
// Nothing reads them from `bot.json` again after `migrateBotSettings` took them in, once.
import { constants, promises as fs } from "node:fs";
import path from "node:path";
import { replaceFile } from "./safe-write.mts";

export type ExecutorApproval = "ask" | "automatic";
export type BotModel = { instanceId: string; model: string; [key: string]: unknown };
export type BotSettings = { executorApproval?: ExecutorApproval; model?: BotModel };

/** The fields that live here, wherever they show up: never read from a bot's `bot.json`, never written to it. */
export const TRUSTED_FIELDS = ["executorApproval", "model"] as const;

export const isExecutorApproval = (value: unknown): value is ExecutorApproval =>
  value === "ask" || value === "automatic";

export function isBotModel(value: unknown): value is BotModel {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const { instanceId, model } = value as Record<string, unknown>;
  return (
    typeof instanceId === "string" &&
    instanceId !== "" &&
    typeof model === "string" &&
    model !== "" &&
    JSON.stringify(value).length <= 8192
  );
}

/** `value` without the trusted fields: what may come from a bot's file, or go to it. */
export function withoutTrusted<T extends object>(value: T): Omit<T, (typeof TRUSTED_FIELDS)[number]> {
  const { executorApproval: _approval, model: _model, ...rest } = value as T & Record<string, unknown>;
  return rest as Omit<T, (typeof TRUSTED_FIELDS)[number]>;
}

/** An entry of the gateway's own file. A value that isn't one of the two approvals asks, the strict one. */
function parseSettings(value: unknown): BotSettings {
  if (!value || typeof value !== "object" || Array.isArray(value)) return { executorApproval: "ask" };
  const { executorApproval, model } = value as Record<string, unknown>;
  return {
    ...(executorApproval === undefined
      ? {}
      : { executorApproval: isExecutorApproval(executorApproval) ? executorApproval : "ask" }),
    ...(isBotModel(model) ? { model } : {}),
  };
}

export type BotSettingsStore = {
  /** Every bot's settings. Rejects when the file isn't there or can't be read: the caller then asks for every bot. */
  all: () => Promise<ReadonlyMap<string, BotSettings>>;
  /** Replaces a bot's settings. Rejects, and writes nothing, when the file can't be read. */
  set: (slug: string, settings: BotSettings) => Promise<void>;
  remove: (slug: string) => Promise<void>;
};

/** The saved settings, one writer at a time and replaced atomically. */
export function createBotSettingsStore({
  file,
  beforeWrite = () => {},
}: {
  file: string;
  /** Run before every write: it throws when the keys' folder is no longer the real, closed one (`assertAppKeys`). */
  beforeWrite?: () => void;
}): BotSettingsStore {
  let pending: Promise<unknown> = Promise.resolve();
  function exclusive<T>(operation: () => Promise<T>): Promise<T> {
    const result = pending.then(operation);
    pending = result.catch(() => {});
    return result;
  }
  async function read(): Promise<Map<string, BotSettings>> {
    try {
      const parsed: unknown = JSON.parse(await fs.readFile(file, "utf8"));
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not a JSON object");
      return new Map(Object.entries(parsed).map(([slug, value]) => [slug, parseSettings(value)]));
    } catch (error) {
      // A missing file is one too: `migrateBotSettings` always leaves one, so somebody took it away.
      throw new Error(
        `Kinbot couldn't read ${file}, so every bot's connected apps ask and no bot's model or approval can be changed. Fix or remove that file, then restart Kinbot.`,
        { cause: error },
      );
    }
  }
  async function write(all: ReadonlyMap<string, BotSettings>) {
    beforeWrite();
    await replaceFile(file, JSON.stringify(Object.fromEntries(all), null, 2) + "\n", 0o600);
  }
  return {
    all: () => exclusive(read),
    set: (slug, settings) =>
      exclusive(async () => {
        const all = await read();
        if (Object.values(settings).some((value) => value !== undefined)) all.set(slug, settings);
        else if (!all.delete(slug)) return;
        await write(all);
      }),
    remove: (slug) =>
      exclusive(async () => {
        const all = await read();
        if (all.delete(slug)) await write(all);
      }),
  };
}

/** A store that keeps nothing on disk, for a registry made without the gateway's. */
export function memoryBotSettings(): BotSettingsStore {
  const all = new Map<string, BotSettings>();
  return {
    all: async () => new Map(all),
    set: async (slug, settings) => void all.set(slug, settings),
    remove: async (slug) => void all.delete(slug),
  };
}

const READ_NO_LINK = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0);

/** What a bot's `bot.json` holds now; null when there is none. A link on the way, or a file that isn't one, throws. */
async function readOldSettings(dir: string): Promise<BotSettings | null> {
  const file = path.join(dir, ".bot", "bot.json");
  if (!(await fs.lstat(file).catch(missing))) return null;
  if (!(await fs.lstat(path.dirname(file))).isDirectory()) throw new Error(`${path.dirname(file)} is a link`);
  const handle = await fs.open(file, READ_NO_LINK);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > 1 << 20) throw new Error("not a regular file of a sensible size");
    const parsed: unknown = JSON.parse(await handle.readFile("utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not a JSON object");
    const { executorApproval, model } = parsed as Record<string, unknown>;
    return {
      ...(isExecutorApproval(executorApproval) ? { executorApproval } : {}),
      ...(isBotModel(model) ? { model } : {}),
    };
  } finally {
    await handle.close();
  }
}

const missing = (error: NodeJS.ErrnoException) => {
  if (error.code === "ENOENT" || error.code === "ENOTDIR") return null;
  throw error;
};
const exists = (file: string) =>
  fs.lstat(file).then(
    () => true,
    () => false,
  );

/**
 * Takes the trusted fields out of every bot's `bot.json` into the gateway's file, **once**: the file being there is what says it was
 * done, and it is written even when there is no bot. From then on what a `bot.json` says about them is never read, so a bot can't
 * plant the old field to raise itself later.
 *  - `mark` is a second note of it, with the app's data (read-only to an isolated bot). When the mark is there and the file isn't (the
 *    keys' folder was removed, or KINBOT_HOME moved), nothing is read from the bots again: every bot asks, on the default model.
 *  - A bot whose `bot.json` can't be read, or is reached through a link, asks: a strict setting is never the price of a bad file.
 *  - A bot's `bot.json` isn't touched here (it may be versioned, and an older version put back still finds it); the fields leave it the
 *    next time Kinbot writes it.
 *  - The bots can't be listed, or the file can't be written: nothing is kept, every bot asks, and the next start tries again.
 */
export async function migrateBotSettings({
  file,
  mark,
  bots,
  notice,
  beforeWrite = () => {},
  warn = () => {},
}: {
  file: string;
  mark: string;
  /** Where the bots that came over as "automatic" are kept for the owner to look at (`createApprovalNotice`). */
  notice?: string;
  /** Every bot there is, by its folder, whatever its metadata says. */
  bots: () => Promise<{ slug: string; dir: string }[]>;
  beforeWrite?: () => void;
  warn?: (message: string) => void;
}): Promise<"moved" | "already-moved" | "asking"> {
  if (await exists(file)) {
    if (!(await exists(mark))) await replaceFile(mark, "");
    return "already-moved";
  }
  const again = await exists(mark);
  const all = new Map<string, BotSettings>();
  for (const { slug, dir } of await bots()) {
    if (again) {
      all.set(slug, { executorApproval: "ask" });
      continue;
    }
    try {
      const old = await readOldSettings(dir);
      if (old && Object.keys(old).length) all.set(slug, old);
    } catch (error) {
      warn(`[bots] Couldn't read ${slug}'s bot.json (${(error as Error)?.message ?? error}): its connected apps ask.`);
      all.set(slug, { executorApproval: "ask" });
    }
  }
  const automatic = [...all].filter(([, settings]) => settings.executorApproval === "automatic").map(([slug]) => slug);
  beforeWrite();
  // First, so a move that stops half way never loses it.
  if (notice && automatic.length) await replaceFile(notice, JSON.stringify(automatic) + "\n", 0o600);
  await replaceFile(file, JSON.stringify(Object.fromEntries(all), null, 2) + "\n", 0o600);
  await replaceFile(mark, "");
  if (again) {
    warn(
      `[bots] ${file} was gone, so every bot's connected apps ask and its model is the default. Set them again in each bot's details.`,
    );
    return "asking";
  }
  warn(
    `[bots] Moved the model and app approval of ${all.size} bot${all.size === 1 ? "" : "s"} from their bot.json to the keys' folder${automatic.length ? `. Approved automatically, as it was: ${automatic.join(", ")}` : ""}.`,
  );
  return "moved";
}

/**
 * The bots the move found with "automatic" (#197): a bot could have written that itself, so the owner is shown them once, in Needs
 * you. A bot leaves the list when the owner sets its approval, and the notice goes when they keep it as it is.
 */
export function createApprovalNotice({ file, beforeWrite = () => {} }: { file: string; beforeWrite?: () => void }) {
  let pending: Promise<unknown> = Promise.resolve();
  const read = async (): Promise<string[]> => {
    try {
      const parsed: unknown = JSON.parse(await fs.readFile(file, "utf8"));
      return Array.isArray(parsed) ? parsed.filter((slug): slug is string => typeof slug === "string") : [];
    } catch {
      return [];
    }
  };
  const leave = (change: (slugs: string[]) => string[]): Promise<void> => {
    const result = pending.then(async () => {
      const slugs = await read();
      const left = change(slugs);
      if (left.length === slugs.length) return;
      beforeWrite();
      await replaceFile(file, JSON.stringify(left) + "\n", 0o600);
    });
    pending = result.catch(() => {});
    return result;
  };
  return {
    list: read,
    /** The owner chose this bot's approval. */
    settled: (slug: string) => leave((slugs) => slugs.filter((entry) => entry !== slug)),
    /** The owner keeps the rest as they are. */
    keep: () => leave(() => []),
  };
}
