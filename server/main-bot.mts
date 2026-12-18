import { promises as fs } from "node:fs";
import path from "node:path";
import { ADOPTED_DATA, readAdopted, type AdoptedBot } from "./adopted-bots.mts";
import {
  claimOf,
  homeOf,
  MAX_EPOCH,
  MAX_EPOCH_JUMP,
  memoryBotHomes,
  NO_HOME,
  onlyHome,
  samePlace,
  withoutHome,
  type BotHome,
  type BotHomeStore,
  type HomeClaim,
  type HomeFields,
  type HomeProblem,
  type HomeVerdict,
} from "./bot-homes.mts";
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
  /** Its project and main conversation in T3: the gateway's (bot-homes.mts), like the machine and the placements below. */
  projectId: string | null;
  mainThreadId: string | null;
  /** Why those two aren't known for sure; absent when they are. */
  homeProblem?: HomeProblem;
  /** The title of the conversation the owner is asked to confirm. */
  homeTitle?: string;
  /** The machine its bot.json says it is on, while that isn't known for sure: to show, never to act on. */
  homeMachine?: string;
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
const DERIVED = [
  "slug",
  "workspaceRoot",
  "adopted",
  "environmentId",
  "dataDir",
  "homeProblem",
  "homeTitle",
  "homeMachine",
] as const;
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
  homes = memoryBotHomes(),
  now = Date.now,
}: {
  botsRoot: string;
  /** The model and app approval of each bot: the gateway's file, which no bot can write (#197). */
  settings?: BotSettingsStore;
  /** Where each bot lives in T3: the gateway's file too (#237). */
  homes?: BotHomeStore;
  now?: () => number;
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

  let homesProblem = "";
  /** Every bot's home, or null when they can't be read: then no bot's conversation is known. */
  async function savedHomes(): Promise<ReadonlyMap<string, BotHome> | null> {
    try {
      return await homes.all();
    } catch (error) {
      const problem = String((error as Error)?.message ?? error);
      if (problem !== homesProblem) console.error(`[bots] ${problem}`);
      homesProblem = problem;
      return null;
    }
  }
  /** What a bot.json says about a home that isn't known for sure: never used, only kept in the file until it is. */
  const keptHome = new Map<string, Partial<HomeFields>>();
  /** The bots whose claim waits for T3, as of the last load, and since when T3 hasn't answered about each. */
  let unchecked = new Set<string>();
  const waiting = new Map<string, { since: number; told?: boolean }>();
  /** A T3 that is only slow to start is no news to the owner. */
  const PATIENCE_MS = 60_000;
  const overdue = (slug: string) => now() - (waiting.get(slug)?.since ?? Infinity) >= PATIENCE_MS;

  /** The bot's own name and label where they aren't shown as it wrote them: a save gives them back to its file as they were. */
  const written = new Map<string, { key: "name" | "label"; shown: string; own: string }[]>();

  async function loadBots() {
    const settings = await trustedSettings();
    const known = await savedHomes();
    const taken = new Map<string, BotHome>();
    kept.clear();
    keptHome.clear();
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
        const problem = metadataProblem(
          onDisk && typeof onDisk === "object" && !Array.isArray(onDisk) ? withoutHome(onDisk) : onDisk,
        );
        if (problem) throw new Error(problem);
        // Where it lives in T3 is read from the bot's file only for a bot the gateway doesn't know yet, and then checked (#237).
        let home = known?.get(slug);
        if (known && (!home || (home.lost && !home.claim && !home.mainThreadId))) {
          const claim = claimOf(onDisk) ?? (home?.lost ? { projectId: null, mainThreadId: null } : null);
          home = { ...NO_HOME, ...(home?.lost ? { lost: true } : {}), ...(claim ? { claim } : {}) };
          taken.set(slug, home);
        }
        const {
          claim,
          problem: ownersProblem,
          title: homeTitle,
          lost: _lost,
          refused: _refused,
          ...place
        } = home ?? (NO_HOME as BotHome);
        const homeProblem: HomeProblem | undefined = !known
          ? "unreadable"
          : (ownersProblem ?? (claim ? (overdue(slug) ? "waiting" : "unchecked") : undefined));
        if (homeProblem) keptHome.set(slug, onlyHome(onDisk));
        // The bot writes this file: what it says about its model or its app approval is never read (#197), but for "ask" below.
        const meta: Record<string, any> = withoutHome(withoutTrusted(onDisk));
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
          ...withoutDerived(meta),
          ...place,
          ...(homeProblem ? { homeProblem } : {}),
          ...(homeTitle !== undefined ? { homeTitle } : {}),
          ...(homeProblem && claim?.environmentId ? { homeMachine: claim.environmentId } : {}),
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
          environmentId: place.activeEnvironmentId ?? entry?.environmentId ?? "local",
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
    if (taken.size)
      await homes
        .change((all) => {
          for (const [slug, home] of taken) all.set(slug, home);
        })
        .catch((error) => {
          const problem = `couldn't save where new bots live: ${error?.message ?? error}`;
          if (problem !== homesProblem) console.error(`[bots] ${problem}`);
          homesProblem = problem;
        });
    unchecked = new Set(
      bots
        .filter(({ homeProblem }) => homeProblem === "unchecked" || homeProblem === "waiting")
        .map(({ slug }) => slug),
    );
    for (const slug of waiting.keys()) if (!unchecked.has(slug)) waiting.delete(slug);
    return bots.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.slug.localeCompare(b.slug));
  }

  /** `create`: the bot is being made, so its folder may be made too; any other write needs the folder there (#306). */
  async function persistMetadata(bot: { slug: string; [key: string]: unknown }, { create = false } = {}) {
    // The Bot owns its folder; a link it planted there must not steer this write out of it.
    const own = {
      ...withoutTrusted(withoutDerived(bot)),
      ...Object.fromEntries(
        (written.get(bot.slug) ?? []).filter(({ key, shown }) => bot[key] === shown).map(({ key, own }) => [key, own]),
      ),
      // A copy of where it lives, for a version from before #237 put back, another machine and the bot's own tools.
      ...keptHome.get(bot.slug),
      // A version from before #197, put back, reads it, and so does another machine: a bot that asked still asks there.
      ...(kept.get(bot.slug) ?? (bot.executorApproval === "ask" ? { executorApproval: "ask" } : {})),
    };
    await writeInside(directory(bot.slug), metadataFile(bot.slug), JSON.stringify(own, null, 2) + "\n", undefined, {
      makeRoot: create,
    });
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
  const forget = async (slug: string) => {
    await trusted.remove(slug).catch((error) => console.error(`[bots] ${slug}'s settings stayed:`, error));
    await homes
      .change((all) => void all.delete(slug))
      .catch((error) => console.error(`[bots] ${slug}'s conversation stayed:`, error));
  };

  /** The projects and conversations the other bots are known to have. */
  const othersPlaces = (all: ReadonlyMap<string, BotHome>, slug: string) =>
    new Set(
      [...all].flatMap(([other, { projectId, mainThreadId }]) =>
        other === slug ? [] : [projectId, mainThreadId].filter((id) => id !== null),
      ),
    );

  /** Saves where a bot lives, for good or with what is still to settle, and gives the bot back as it is now. */
  async function setHome(slug: string, home: BotHome): Promise<Bot | null> {
    await homes.change((all) => void all.set(slug, home));
    const bot = (await reconcile()).find((candidate) => candidate.slug === slug) ?? null;
    if (bot) await onBotChanged(bot);
    return bot;
  }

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
        const place = onlyHome(clean);
        if (!current || Object.keys(place).length)
          try {
            await homes.change((all) => {
              const {
                claim,
                problem: waits,
                title,
                lost,
                refused,
                ...before
              } = (current && all.get(slug)) || (NO_HOME as BotHome);
              // A conversation the gateway made or moved it to answers whatever was still to settle, or was refused before.
              const open = "mainThreadId" in place || !claim ? {} : { claim, problem: waits, title, lost };
              const no = "mainThreadId" in place || !refused ? {} : { refused };
              all.set(slug, { ...before, ...open, ...no, ...place });
            });
            keptHome.delete(slug);
          } catch (error) {
            if (current) throw error;
            console.error(`[bots] ${slug} was made, but where it lives couldn't be saved:`, error);
          }
        await persistMetadata(next, { create: !current });
        const updated =
          requestedMain === true ? await choose(slug) : await reconcile(patch.creator === true ? slug : undefined);
        // Just written, so the reload has it.
        const saved = updated.find((bot) => bot.slug === slug)!;
        await onBotChanged(saved);
        return saved;
      }),
    /** Whether a bot waits for `settle`, as of the last load. */
    unsettled: () => unchecked.size > 0,
    /** The bots whose claim T3 has to bear out. */
    claims: () =>
      exclusive(async () => {
        const bots = await reconcile();
        const all = await savedHomes();
        return bots.flatMap(({ slug, workspaceRoot }) => {
          const home = all?.get(slug);
          return home?.claim && !home.problem
            ? // Where a bot is known to live never changes by what a bot.json says, but by the owner.
              [
                {
                  slug,
                  workspaceRoot,
                  claim: home.claim,
                  lost: home.lost === true || home.mainThreadId !== null,
                  taken: othersPlaces(all!, slug),
                },
              ]
            : [];
        });
      }),
    /** T3 answered about a claim (or didn't: null). Nothing happens when the bot's home changed meanwhile. */
    settle: (slug: string, claim: HomeClaim, verdict: HomeVerdict | null) =>
      exclusive(async () => {
        const home = (await homes.all()).get(slug);
        if (!home?.claim || home.problem || JSON.stringify(home.claim) !== JSON.stringify(claim)) return null;
        if (!verdict) {
          const wait = waiting.get(slug) ?? { since: now() };
          waiting.set(slug, wait);
          if (wait.told || !overdue(slug)) return null;
          wait.told = true;
          return (await loadBots()).find((bot) => bot.slug === slug) ?? null;
        }
        if (!verdict.problem) return setHome(slug, verdict.home);
        if (!home.mainThreadId)
          return setHome(slug, {
            ...verdict.home,
            claim: verdict.claim ?? claim,
            problem: verdict.problem,
            ...(verdict.title ? { title: verdict.title } : {}),
            ...(home.lost ? { lost: true } : {}),
          });
        // It lives somewhere already: another machine's word that doesn't hold changes nothing, and one that may asks the owner.
        const { claim: _claim, ...place } = home;
        return setHome(
          slug,
          verdict.problem === "confirm"
            ? {
                ...place,
                claim: verdict.claim ?? claim,
                problem: "confirm",
                ...(verdict.title ? { title: verdict.title } : {}),
              }
            : place,
        );
      }),
    /**
     * The owner's answer about a bot that waits for one: `check` asks T3 again, `keep` takes the claim, `new` starts afresh
     * here, or leaves a bot that lives somewhere already where it is.
     */
    decideHome: (slug: string, choice: "check" | "keep" | "new") =>
      exclusive(async () => {
        directory(slug);
        const home = (await homes.all()).get(slug);
        if (!home?.claim) throw failure("Nothing is waiting about this bot's conversation.", 404);
        const { claim, problem, title: _title, lost, ...place } = home;
        if (choice === "check") return setHome(slug, { ...place, claim, ...(lost ? { lost } : {}) });
        if (choice === "keep") {
          if (problem !== "confirm") throw failure("That conversation can't be used.");
          const taken = claim.environmentId ? othersPlaces(await homes.all(), slug) : new Set<string>();
          if (taken.has(claim.projectId ?? "") || taken.has(claim.mainThreadId ?? ""))
            throw failure("That conversation is another bot's.");
          return setHome(slug, homeOf(claim));
        }
        if (!problem) throw failure("Kinbot is still checking this bot's conversation.");
        if (!place.mainThreadId) return setHome(slug, { projectId: place.projectId, mainThreadId: null });
        // The owner's word is the latest one: the other machine's isn't news again at the next sync.
        return setHome(slug, {
          ...place,
          placementEpoch: Math.min((claim.placementEpoch ?? 0) + 1, MAX_EPOCH),
          refused: claim,
        });
      }),
    /**
     * Another machine of the cluster sent this bot's bot.json. A later placement than ours is news of a move or a failover: it is
     * taken as a claim, and where the bot lives stays as it is until that holds.
     */
    heard: (slug: string) =>
      exclusive(async () => {
        const meta = await readJson(metadataFile(slug), null).catch(() => null);
        const claim = meta && typeof meta === "object" && !Array.isArray(meta) ? claimOf(meta) : null;
        const home = (await homes.all()).get(slug);
        if (!claim || !home || (home.refused && samePlace(claim, home.refused))) return;
        const last = Math.max(home.placementEpoch ?? 0, home.claim?.placementEpoch ?? 0);
        const epoch = claim.placementEpoch ?? 0;
        if (epoch <= last || epoch > last + MAX_EPOCH_JUMP) return;
        const { problem: _problem, title: _title, ...place } = home;
        await homes.change((all) => void all.set(slug, { ...place, claim }));
        unchecked.add(slug);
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
        // Its file leaves with the gateway's own copy of where it lived: the trash is read to draw old mentions.
        const last = persistMetadata({ ...current, creator: false });
        await (current.creator ? last : last.catch(() => {}));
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
