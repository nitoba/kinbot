import { promises as fs } from "node:fs";
import path from "node:path";
import { ADOPTED_DATA, readAdopted, type AdoptedBot } from "./adopted-bots.mts";
import { avatarMaterial, type AvatarMaterialName } from "../shared/avatar-material.mts";
import { shownBotLabel, shownBotName } from "../shared/bot-name.mts";
import {
  isBotModel,
  isExecutorApproval,
  memoryBotSettings,
  TRUSTED_FIELDS,
  withoutTrusted,
  type BotModel,
  type BotSettings,
  type BotSettingsStore,
  type ExecutorApproval,
} from "./bot-settings.mts";
import { replaceFile, writeInside } from "./safe-write.mts";

/** A Bot as the app sees it: its `.bot/bot.json`, with defaults filled in, plus where its folder is. */
export interface Bot {
  slug: string;
  workspaceRoot: string;
  name: string;
  label: string;
  shape: string;
  color: string;
  material?: AvatarMaterialName;
  section: string | null;
  pinned: boolean;
  hidden: boolean;
  primary: boolean;
  creator: boolean;
  notifications: boolean;
  projectId: string | null;
  mainThreadId: string | null;
  createdAt: string;
  updatedAt?: string;
  /** Made from an existing T3 project: it lives in that project's folder, with its own things in `.bot/`. */
  adopted: boolean;
  /** The machine the Bot is currently active on ("local": this one, or a remote T3 environmentId). */
  environmentId: string;
  /** Portable placement metadata: where the Bot is homed, currently active, and its per-machine placements. */
  policy?: "pinned" | "portable";
  homeEnvironmentId?: string;
  activeEnvironmentId?: string;
  fallbackOrder?: string[];
  placementEpoch?: number;
  placements?: Record<
    string,
    { environmentId: string; projectId: string; mainThreadId: string; role: string; updatedAt: string }
  >;
  /** Where its memory/ and library/ are: the folder itself, or `<folder>/.bot` for an adopted Bot. */
  dataDir: string;
  /** How Executor answers app approval prompts for this Bot; absent keeps the configured URL's default. The gateway's (bot-settings.mts). */
  executorApproval?: ExecutorApproval;
  /** The model it runs on; absent follows the default. The gateway's too, never bot.json's. */
  model?: BotModel;
  // Whatever else the Bot or the app keeps in bot.json (brief, avatarImage, ...).
  [key: string]: unknown;
}
/** Fields a caller asks to change. It comes from request bodies and provisioning, so nothing is assumed. */
export type BotPatch = { [key: string]: unknown };

const SLUG = /^[a-z0-9][a-z0-9-]{0,62}$/;
/** Fields the registry works out from where the Bot lives; never written to bot.json. */
const DERIVED = ["slug", "workspaceRoot", "adopted", "environmentId", "dataDir"] as const;
const withoutDerived = (value: { [key: string]: unknown }) =>
  Object.fromEntries(Object.entries(value).filter(([key]) => !(DERIVED as readonly string[]).includes(key)));
const failure = (message: string, status = 409) => Object.assign(new Error(message), { status });

// The parsed file is whatever JSON is on disk; callers check the fields they use.
async function readJson<T>(file: string, fallback: T): Promise<any> {
  try {
    return JSON.parse(await fs.readFile(file, "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return fallback;
    throw error;
  }
}

/** Why a parsed bot.json can't be loaded as a Bot, or null when its known fields have usable types. */
function metadataProblem(meta: any): string | null {
  if (!meta || typeof meta !== "object" || Array.isArray(meta)) return "metadata must be an object";
  for (const key of ["name", "label", "shape", "color", "createdAt", "updatedAt"]) {
    if (meta[key] !== undefined && typeof meta[key] !== "string") return `${key} must be a string`;
  }
  for (const key of ["section", "projectId", "mainThreadId"]) {
    if (meta[key] !== undefined && meta[key] !== null && typeof meta[key] !== "string")
      return `${key} must be a string or null`;
  }
  for (const key of ["pinned", "hidden", "primary", "creator", "notifications"]) {
    if (meta[key] !== undefined && typeof meta[key] !== "boolean") return `${key} must be a boolean`;
  }
  return null;
}

async function writeJson(file: string, value: unknown) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await replaceFile(file, JSON.stringify(value, null, 2) + "\n");
}

/** One writer owns the selection and its compatibility flags, including provisioning writes. */
export function createMainBotRegistry({
  botsRoot,
  onBotChanged = async () => {},
  archivedProjects = async () => new Set<string>(),
  settings: trusted = memoryBotSettings(),
}: {
  botsRoot: string;
  /** The model and app approval of each bot: the gateway's file, which no bot can write (#197). */
  settings?: BotSettingsStore;
  onBotChanged?: (bot: Bot) => Promise<unknown>;
  archivedProjects?: () => Promise<ReadonlySet<string>>;
}) {
  const selectionFile = path.join(botsRoot, ".botapp", "main-bot.json");
  let pending: Promise<unknown> = Promise.resolve();
  function exclusive<T>(operation: () => T | Promise<T>): Promise<T> {
    const result = pending.then(operation);
    pending = result.catch(() => {});
    return result;
  }
  // Adopted Bots by slug, as of the last load. Every operation loads first, so this is current.
  let adopted = new Map<string, AdoptedBot>();
  let unreadable = new Set<string>();
  const reportedUnreadable = new Set<string>();
  function directory(slug: unknown): string {
    if (typeof slug !== "string" || !SLUG.test(slug)) throw failure("bad slug", 400);
    return adopted.get(slug)?.path ?? path.join(botsRoot, slug);
  }
  const metadataFile = (slug: string) => path.join(directory(slug), ".bot", "bot.json");

  let settingsProblem = "";
  /** Every bot's trusted settings, or null when they can't be read: then every bot asks. */
  async function trustedSettings(): Promise<ReadonlyMap<string, BotSettings> | null> {
    try {
      const all = await trusted.all();
      settingsProblem = "";
      return all;
    } catch (error) {
      const problem = String((error as Error)?.message ?? error);
      if (problem !== settingsProblem) console.error(`[bots] ${problem}`);
      settingsProblem = problem;
      return null;
    }
  }

  /** What a bot.json still says while the trusted settings can't be read: never used, only kept, so a move that failed finds it at the next start. */
  const kept = new Map<string, Partial<Record<(typeof TRUSTED_FIELDS)[number], unknown>>>();

  /** The bot's own name and label where they aren't shown as it wrote them: a save gives them back to its file as they were. */
  const written = new Map<string, { key: "name" | "label"; shown: string; own: string }[]>();

  async function loadBots() {
    const settings = await trustedSettings();
    kept.clear();
    written.clear();
    adopted = new Map((await readAdopted(botsRoot)).map((entry) => [entry.slug, entry]));
    unreadable = new Set();
    const entries = await fs.readdir(botsRoot, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return [];
      throw error;
    });
    const bots: Bot[] = [];
    const add = async (slug: string, entry: AdoptedBot | null) => {
      try {
        const file = metadataFile(slug);
        const onDisk = JSON.parse(await fs.readFile(file, "utf8"));
        const problem = metadataProblem(onDisk);
        if (problem) throw new Error(problem);
        // The bot writes this file: what it says about its model or its app approval is never read (#197), but for "ask" below.
        const meta: Record<string, any> = withoutTrusted(onDisk);
        if (!settings)
          kept.set(
            slug,
            Object.fromEntries(TRUSTED_FIELDS.flatMap((key) => (key in onDisk ? [[key, onDisk[key]]] : []))),
          );
        const name = shownBotName(meta.name, slug);
        const label = shownBotLabel(meta.label, slug);
        written.set(
          slug,
          (
            [
              ["name", name],
              ["label", label],
            ] as const
          ).flatMap(([key, shown]) =>
            typeof meta[key] === "string" && meta[key] !== shown ? [{ key, shown, own: meta[key] }] : [],
          ),
        );
        const workspaceRoot = directory(slug);
        const createdAt =
          typeof meta.createdAt === "string" && meta.createdAt
            ? meta.createdAt
            : (await fs.stat(file)).birthtime.toISOString();
        bots.push({
          shape: "sphere",
          color: "teal",
          section: null,
          pinned: false,
          hidden: false,
          primary: false,
          notifications: true,
          projectId: null,
          mainThreadId: null,
          ...meta,
          name,
          label,
          ...settings?.get(slug),
          // The file may tighten, never loosen: "ask" there is the owner's from an older version or another machine, or the bot's own.
          ...(!settings || onDisk.executorApproval === "ask" ? { executorApproval: "ask" as const } : {}),
          ...(meta.material !== undefined ? { material: avatarMaterial(meta.material) } : {}),
          creator: meta.creator === true,
          createdAt,
          slug,
          workspaceRoot,
          adopted: Boolean(entry),
          environmentId:
            typeof meta.activeEnvironmentId === "string" && meta.activeEnvironmentId
              ? meta.activeEnvironmentId
              : (entry?.environmentId ?? "local"),
          dataDir: entry ? path.join(workspaceRoot, ADOPTED_DATA) : workspaceRoot,
        });
        reportedUnreadable.delete(slug);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
          try {
            await fs.access(directory(slug));
          } catch (directoryError) {
            if ((directoryError as NodeJS.ErrnoException).code === "ENOENT") {
              reportedUnreadable.delete(slug);
              return;
            }
          }
        }
        unreadable.add(slug);
        if (!reportedUnreadable.has(slug)) {
          reportedUnreadable.add(slug);
          console.error(`Skipping Bot ${slug}: unreadable metadata`);
        }
      }
    };
    for (const entry of entries) {
      if (!entry.isDirectory() || !SLUG.test(entry.name)) continue;
      // An adopted Bot owns its slug; a BOTS_ROOT folder with the same name waits until it's renamed.
      if (adopted.has(entry.name)) continue;
      await add(entry.name, null);
    }
    for (const entry of adopted.values()) if (SLUG.test(entry.slug)) await add(entry.slug, entry);
    return bots.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.slug.localeCompare(b.slug));
  }

  async function persistMetadata(bot: { slug: string; [key: string]: unknown }) {
    // The Bot owns its folder; a link it planted there must not steer this write out of it.
    const own = {
      ...withoutTrusted(withoutDerived(bot)),
      ...Object.fromEntries(
        (written.get(bot.slug) ?? []).filter(({ key, shown }) => bot[key] === shown).map(({ key, own }) => [key, own]),
      ),
      // A version from before #197, put back, reads it, and so does another machine: a bot that asked still asks there.
      ...(kept.get(bot.slug) ?? (bot.executorApproval === "ask" ? { executorApproval: "ask" } : {})),
    };
    await writeInside(directory(bot.slug), metadataFile(bot.slug), JSON.stringify(own, null, 2) + "\n");
  }

  async function reconcile(preferredCreator?: string) {
    const bots = await loadBots();
    const selection = await readJson(selectionFile, null);
    // A persisted choice outranks every legacy/self-written primary flag.
    const visible = bots.filter((bot) => !bot.hidden);
    const unavailableMain = typeof selection?.slug === "string" && unreadable.has(selection.slug);
    const main = unavailableMain
      ? null
      : (bots.find((bot) => bot.slug === selection?.slug) ??
        (selection === null ? visible.find((bot) => bot.primary) : null) ??
        visible[0] ??
        bots[0] ??
        null);
    if (!unavailableMain && (selection === null || selection.slug !== (main?.slug ?? null))) {
      await writeJson(selectionFile, { slug: main?.slug ?? null });
    }
    const candidates = bots.filter((bot) => bot.creator && !bot.hidden && bot.slug !== main?.slug);
    const archived = candidates.some((bot) => bot.projectId) ? await archivedProjects() : null;
    const eligible = candidates.filter((bot) => !bot.projectId || !archived?.has(bot.projectId));
    const creator =
      eligible.find((bot) => bot.slug === preferredCreator) ??
      eligible.sort((a, b) => (b.updatedAt ?? b.createdAt).localeCompare(a.updatedAt ?? a.createdAt))[0];
    for (const bot of bots) {
      const primary = bot.slug === main?.slug;
      const isCreator = bot.slug === creator?.slug;
      if (bot.primary !== primary || bot.creator !== isCreator || (primary && bot.hidden)) {
        bot.primary = primary;
        bot.creator = isCreator;
        if (primary) bot.hidden = false;
        await persistMetadata(bot);
        await onBotChanged(bot);
      }
    }
    return bots;
  }

  /** The bot is gone: its trusted settings go with it. One that stays (an unreadable file) is replaced if the name is used again. */
  const forget = (slug: string) =>
    trusted.remove(slug).catch((error) => console.error(`[bots] ${slug}'s settings stayed:`, error));

  async function choose(slug: string): Promise<Bot[]> {
    directory(slug);
    const bots = await reconcile();
    const target = bots.find((bot) => bot.slug === slug);
    if (!target) throw failure("Bot not found", 404);
    // Commit the authority first. A restart repairs flags if interrupted afterward.
    await writeJson(selectionFile, { slug });
    if (target.hidden) {
      target.hidden = false;
      await persistMetadata(target);
    }
    return reconcile();
  }

  return {
    roster: () => exclusive(loadBots),
    list: () => exclusive(reconcile),
    refreshInstructions: () =>
      exclusive(async () => {
        for (const bot of await reconcile()) await onBotChanged(bot);
      }),
    get: (slug: string) =>
      exclusive(async () => {
        directory(slug);
        return (await reconcile()).find((bot) => bot.slug === slug) ?? null;
      }),
    select: (slug: string) => exclusive(() => choose(slug)),
    save: (slug: string, patch: BotPatch, { create = false }: { create?: boolean } = {}) =>
      exclusive(async () => {
        directory(slug);
        const bots = await reconcile();
        const current = bots.find((bot) => bot.slug === slug);
        if (!current && !create) throw failure("Bot not found", 404);
        if ("primary" in patch && typeof patch.primary !== "boolean") throw failure("primary must be a boolean", 400);
        if ("creator" in patch && typeof patch.creator !== "boolean") throw failure("creator must be a boolean", 400);
        if (patch.creator === true && (current?.primary || patch.primary === true)) {
          throw failure("The Main Bot cannot be the Bot Creator.");
        }
        if ("hidden" in patch && typeof patch.hidden !== "boolean") throw failure("hidden must be a boolean", 400);
        if (current?.primary && (patch.hidden === true || patch.primary === false)) {
          throw failure("Choose another main Bot first.");
        }
        const { primary: requestedMain, ...clean } = withoutDerived(patch);
        const { executorApproval, model } = clean;
        if (executorApproval != null && !isExecutorApproval(executorApproval))
          throw failure("executorApproval must be ask or automatic", 400);
        if (model != null && !isBotModel(model)) throw failure("model must name an instanceId and a model", 400);
        const changesTrusted = "executorApproval" in clean || "model" in clean;
        if ("material" in clean) clean.material = avatarMaterial(clean.material);
        const next = {
          ...current,
          ...clean,
          slug,
          primary: current?.primary ?? false,
          updatedAt: new Date().toISOString(),
        };
        if (requestedMain === true) next.hidden = false;
        // The loader skips a record with the wrong field types, so never write one.
        const problem = metadataProblem(withoutDerived(next));
        if (problem) throw failure(problem, 400);
        // Before the bot's file. A bot made under a name that was used before never inherits what that one had.
        if (changesTrusted || !current)
          try {
            await trusted.set(slug, {
              executorApproval: (next.executorApproval as ExecutorApproval | null | undefined) ?? undefined,
              model: (next.model as BotModel | null | undefined) ?? undefined,
            });
          } catch (error) {
            if (current) throw error;
            // A new bot is made all the same, asking (its file says so) and on the default model, like every bot meanwhile.
            console.error(`[bots] ${slug} was made without its model:`, error);
            Object.assign(next, { executorApproval: "ask", model: null });
          }
        await persistMetadata(next);
        const updated =
          requestedMain === true ? await choose(slug) : await reconcile(patch.creator === true ? slug : undefined);
        // Just written, so the reload has it.
        const saved = updated.find((bot) => bot.slug === slug)!;
        await onBotChanged(saved);
        return saved;
      }),
    remove: (slug: string) =>
      exclusive(async () => {
        directory(slug);
        const bots = await reconcile();
        const current = bots.find((bot) => bot.slug === slug);
        if (!current) throw failure("Bot not found", 404);
        // Its folder is the user's project: it is never moved to the trash.
        if (current.adopted)
          throw failure("This Bot was made from a project. Turn it back into a plain project instead.");
        if (current.primary && bots.length > 1) throw failure("Choose another main Bot before deleting this Bot.");
        const trash = path.join(botsRoot, ".botapp", "trash");
        await fs.mkdir(trash, { recursive: true });
        if (current.creator) await persistMetadata({ ...current, creator: false });
        await fs.rename(directory(slug), path.join(trash, `${slug}-${Date.now()}`));
        await forget(slug);
        return reconcile();
      }),
    /**
     * Turns an adopted Bot back into a plain project: `undo` takes its files away and unregisters it,
     * while no other change to the Bots can run.
     */
    release: (slug: string, undo: (bot: Bot) => Promise<unknown>) =>
      exclusive(async () => {
        directory(slug);
        const bots = await reconcile();
        const current = bots.find((bot) => bot.slug === slug);
        if (!current) throw failure("Bot not found", 404);
        if (!current.adopted) throw failure("Only a Bot made from a project can be turned back into one.");
        if (current.primary && bots.length > 1) throw failure("Choose another main Bot first.");
        if (current.creator) await persistMetadata({ ...current, creator: false });
        await undo(current);
        await forget(slug);
        return reconcile();
      }),
  };
}
