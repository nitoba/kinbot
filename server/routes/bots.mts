// Bot routes: /api/bots*, /api/bot-identities, /api/adoptable-projects, /api/main-bot, /api/memory*, /api/instructions, /api/bot-map.
import { isDeepStrictEqual } from "node:util";
import { plainName } from "../person-words.mts";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { createRouter, type SendFn } from "./router.mts";
import type { EventStream } from "./events.mts";
import { withoutHome } from "../bot-homes.mts";
import { gatePrincipalOf, MORE_ACCESS_REFUSED } from "../gate.mts";
import type { Bot, BotPatch } from "../main-bot.mts";
import type { TemplateSettings } from "../bot-template.mts";
import type { InstructionsTarget } from "../instructions.mts";
import type { MemoryTidyFrequency } from "../memory-tidy.mts";

const ENVIRONMENT_ID = /^[a-zA-Z0-9_-]{1,128}$/;
const badRequest = (message: string) => Object.assign(new Error(message), { status: 400 });

/** A machine named in a request: undefined when none is named, "local" for this one, or a valid environmentId. */
export function environmentParam(value: unknown): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (value === "local") return "local";
  if (typeof value !== "string" || !ENVIRONMENT_ID.test(value)) throw badRequest("Invalid machine.");
  return value;
}

/** The request body with its `environmentId` checked: kept for another machine, dropped for this one. */
function withEnvironment(body: unknown) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return body;
  const { environmentId: raw, ...rest } = body as Record<string, unknown>;
  const environmentId = environmentParam(raw);
  return environmentId && environmentId !== "local" ? { ...rest, environmentId } : rest;
}

/**
 * (#306) What a person (an organization's admin) may change of a bot with `PUT /api/bots/:slug`: how it looks, where it sits in
 * the list, what it tells and how it uses its organization's apps. Everything else is the server owner's: which bot is the
 * Main Bot or the Bot Creator, where it lives in T3 (its project, conversation and machine), its model (an AI account may be
 * another organization's) and whatever else a bot.json holds. A body that names anything else is refused whole (400), so a
 * page never believes a change was kept that wasn't.
 */
export const PERSON_BOT_FIELDS: ReadonlySet<string> = new Set([
  "name",
  "label",
  "shape",
  "color",
  "material",
  "avatarImage",
  "avatarDefinition",
  "section",
  "pinned",
  "hidden",
  "notifications",
  "executorApproval",
]);
/** A bot as somebody who manages it is told it: what they may change, and never where it works on this machine. */
const forPeople = (bot: Bot) =>
  Object.fromEntries(
    Object.entries(bot).filter(([key]) => PERSON_BOT_FIELDS.has(key) || SHOWN_TO_PEOPLE.has(key)),
  ) as Partial<Bot>;
const SHOWN_TO_PEOPLE: ReadonlySet<string> = new Set(["slug", "primary", "accessLevel", "accessPending"]);
/** The fields of a person's bot change that aren't theirs to change. */
export const fieldsNotForPeople = (patch: unknown): string[] =>
  patch && typeof patch === "object" && !Array.isArray(patch)
    ? Object.keys(patch).filter((key) => !PERSON_BOT_FIELDS.has(key))
    : [];

/** What only says how the bot sits in a list, or whether it notifies. */
const LIST_ONLY: ReadonlySet<string> = new Set(["section", "pinned", "hidden", "notifications"]);
/** What the page lets a person write of what a bot does. */
const MAX_LABEL = 100;

export function createBotRoutes({
  appDir,
  listBots,
  getBot,
  saveBot,
  createBot,
  selectMainBot,
  removeBot,
  archivedBotIdentities,
  adoptableProjects,
  roomProjects,
  remoteAdoptableProjects,
  adoptProject,
  releaseAdopted,
  readAvatarImage,
  sendBotImage,
  botFace,
  botBadgePng,
  avatarBodyLimit,
  codingWorkPatch,
  readMemoryFiles,
  sharedMemoryOf,
  listMemoryNotes,
  readMemoryNote,
  saveMemoryFile,
  memoryTidyPrompt,
  setMemoryTidy,
  loadInstructions,
  instructionsTarget,
  saveInstructions,
  writeAgentsMd,
  getSettings,
  t3rpc,
  withTimeout,
  botMapRead,
  events,
  send,
  readBody,
  requireJson,
  maskValue = (value) => value,
  restore = (value) => value,
  told = () => {},
  writes = (_req, _slug, _words, save) => save(),
  orgOf = () => null,
}: {
  /** (custom roles) A bot was changed or deleted, for the action log. `name`: as it was called before. `words`: its name or job line. */
  told?: (
    req: IncomingMessage,
    slug: string,
    what: "changed" | "deleted",
    name: string,
    org: string | null,
    words?: boolean,
  ) => void;
  /** (custom roles) Saves a bot whose words, which it reads in its instructions, somebody is changing: whose they are is kept with them. */
  writes?: <T>(
    req: IncomingMessage,
    slug: string,
    words: readonly { what: "name" | "label"; text: string; was: string }[],
    save: () => Promise<T>,
  ) => Promise<T>;
  /** (custom roles) The organization a bot is in, read before it goes. */
  orgOf?: (slug: string) => string | null;
  /** (#67) Masks a secret in what the Memory tab reads (a bot can write any text there; the tab's own saves refuse it). */
  maskValue?: <T>(value: T) => T;
  /** (#180) A save puts back each mark the tab was shown as the value the file holds there, never the mark over it. */
  restore?: <T>(incoming: T, original: unknown) => T;
  appDir: string;
  listBots: () => Promise<Bot[]>;
  getBot: (slug: string) => Promise<Bot | null>;
  saveBot: (slug: string, patch: BotPatch) => Promise<Bot>;
  createBot: (input: any) => Promise<Bot>;
  selectMainBot: (slug: string) => Promise<Bot[]>;
  removeBot: (slug: string) => Promise<Bot[]>;
  archivedBotIdentities: (
    trashDir: string,
  ) => Promise<Array<{ slug: string; workspaceRoot: string; [key: string]: any }>>;
  adoptableProjects: () => Promise<unknown[]>;
  /** (beta) Those a room could work in: a project that is a Bot already too. */
  roomProjects: () => Promise<unknown[]>;
  /** Projects on other online, directly paired machines (see remote-bots.mts); absent lists only this machine's. */
  remoteAdoptableProjects?: () => Promise<unknown[]>;
  adoptProject: (input: any) => Promise<unknown>;
  releaseAdopted: (slug: string) => Promise<unknown>;
  readAvatarImage: (bot: Bot, urlPath: string) => Promise<Buffer>;
  sendBotImage: (res: ServerResponse, image: Promise<Buffer | { png: Buffer; fallback: boolean }>) => Promise<void>;
  botFace: (bot: Bot) => Promise<Buffer | { png: Buffer; fallback: boolean }>;
  botBadgePng: (bot: Bot) => Promise<Buffer | { png: Buffer; fallback: boolean }>;
  avatarBodyLimit: number;
  codingWorkPatch: (value: unknown) => any;
  readMemoryFiles: (opts: {
    botDir: string;
    sharedFile: string | null;
    botPath?: string;
    sharedPath?: string;
  }) => Promise<{ [scope in "bot" | "shared"]: { text: string } }>;
  /**
   * (#306) The shared memory of a bot's organization, and how the Memory tab names it; null when the bot has none. Without it,
   * `.botapp/shared-memory.md`.
   */
  sharedMemoryOf?: (slug: string) => Promise<{ file: string; label: string } | null>;
  listMemoryNotes: (botDir: string) => Promise<string[]>;
  readMemoryNote: (botDir: string, name: string) => Promise<string | null>;
  saveMemoryFile: (opts: {
    botDir: string;
    sharedFile: string;
    scope: "shared" | "bot";
    text: unknown;
    expectedRevision: unknown;
    source?: "user" | "automated";
  }) => Promise<{ ok: boolean; code?: string; [key: string]: unknown }>;
  memoryTidyPrompt: (bot: Bot) => string;
  setMemoryTidy: (opts: {
    client: any;
    bot: Bot;
    frequency: MemoryTidyFrequency;
    modelSelection: unknown;
  }) => Promise<{ task?: { id: string } | null }>;
  loadInstructions: (bot: Bot) => Promise<{ revision: string; [key: string]: unknown }>;
  instructionsTarget: (bot: Bot) => InstructionsTarget;
  saveInstructions: (
    target: InstructionsTarget,
    opts: { text: unknown; expectedRevision: unknown },
  ) => Promise<{ ok: boolean; code?: string; [key: string]: unknown }>;
  writeAgentsMd: (bot: Bot, settings: TemplateSettings) => Promise<void>;
  getSettings: () => Promise<TemplateSettings>;
  t3rpc: () => Promise<any>;
  withTimeout: <T>(promise: Promise<T>, ms: number, message: string) => Promise<T>;
  botMapRead: () => Promise<unknown>;
  events: EventStream;
  send: SendFn;
  readBody: (req: IncomingMessage, limit?: number) => Promise<any>;
  requireJson: (req: IncomingMessage) => void;
}) {
  const router = createRouter();
  const sharedOf = async (slug: string) =>
    sharedMemoryOf
      ? sharedMemoryOf(slug)
      : { file: path.join(appDir, "shared-memory.md"), label: ".botapp/shared-memory.md" };

  router.put("/api/main-bot", async ({ req, res }) => {
    requireJson(req);
    const body = await readBody(req);
    const bots = await selectMainBot(body?.slug);
    events.emit("bots", { action: "main-bot" });
    return send(res, 200, { bots }, { "cache-control": "no-store" });
  });

  router.get("/api/bot-map", async ({ res }) => {
    return send(res, 200, maskValue(await botMapRead()), { "cache-control": "no-store" });
  });

  router.get("/api/bots", async ({ res }) => {
    return send(res, 200, { bots: await listBots() }, { "cache-control": "no-store" });
  });

  router.get("/api/memory", async ({ res, url }) => {
    const bot = await getBot(url.searchParams.get("slug") ?? "");
    if (!bot) return send(res, 404, { error: "Bot not found" });
    const shared = await sharedOf(bot.slug);
    const files = await readMemoryFiles({
      botDir: bot.dataDir,
      sharedFile: shared?.file ?? null,
      botPath: bot.adopted ? ".bot/memory/MEMORY.md" : undefined,
      ...(shared ? { sharedPath: shared.label } : {}),
    });
    return send(res, 200, { ...maskValue(files), tidyPrompt: memoryTidyPrompt(bot) }, { "cache-control": "no-store" });
  });

  router.get(/^\/api\/bots\/([^/]+)\/memory\/notes(?:\/([^/]+))?$/u, async ({ res, match }) => {
    let slug: string, name: string | undefined;
    try {
      slug = decodeURIComponent(match![1]);
      name = match![2] === undefined ? undefined : decodeURIComponent(match![2]);
    } catch {
      return send(res, 400, { error: "Invalid path" });
    }
    const bot = await getBot(slug);
    if (!bot) return send(res, 404, { error: "Bot not found" });
    if (name === undefined)
      return send(res, 200, { notes: await listMemoryNotes(bot.dataDir) }, { "cache-control": "no-store" });
    const text = await readMemoryNote(bot.dataDir, name);
    if (text === null) return send(res, 404, { error: "Note not found" });
    return send(res, 200, { name, text: maskValue(text) }, { "cache-control": "no-store" });
  });

  router.post("/api/memory/tidy", async ({ req, res }) => {
    requireJson(req);
    const body = await readBody(req, 4096);
    const bot = await getBot(String(body?.slug ?? ""));
    if (!bot) return send(res, 404, { error: "Bot not found" });
    const frequency = body?.frequency;
    if (frequency !== "off" && frequency !== "weekly" && frequency !== "nightly")
      return send(res, 400, { error: "frequency must be off, weekly or nightly" });
    if (bot.environmentId !== "local")
      return send(res, 409, { error: "Memory tidy is only available for Bots on this machine." });
    if (!bot.projectId || !bot.mainThreadId)
      return send(res, 409, { error: "This Bot needs a main conversation first." });
    const client = await withTimeout(t3rpc(), 10_000, "T3 timed out");
    const projection = (await withTimeout(
      client.call("orchestration.getThreadProjection", { threadId: bot.mainThreadId }),
      15_000,
      "T3 timed out",
    )) as { thread?: { modelSelection?: unknown } } | null;
    const modelSelection = projection?.thread?.modelSelection ?? bot.model;
    if (!modelSelection) return send(res, 409, { error: "Pick a model for this Bot first." });
    const result = await setMemoryTidy({ client, bot, frequency: frequency as MemoryTidyFrequency, modelSelection });
    if (result.task && result.task.id !== bot.memoryTidyRoutineId) {
      await saveBot(bot.slug, { memoryTidyRoutineId: result.task.id });
      events.emit("bots", { action: "updated", slug: bot.slug });
    }
    return send(res, 200, { frequency, task: result.task }, { "cache-control": "no-store" });
  });

  router.get("/api/instructions", async ({ res, url }) => {
    const bot = await getBot(url.searchParams.get("slug") ?? "");
    if (!bot) return send(res, 404, { error: "Bot not found" });
    return send(res, 200, maskValue(await loadInstructions(bot)), { "cache-control": "no-store" });
  });

  router.put("/api/instructions", async ({ req, res }) => {
    requireJson(req);
    const body = await readBody(req);
    const bot = await getBot(String(body?.slug ?? ""));
    if (!bot) return send(res, 404, { error: "Bot not found" });
    const stored = await loadInstructions(bot);
    // An adopted Bot's text is copied into its managed files, which are written from the settings: read them before saving.
    const settings = bot.adopted ? await getSettings() : null;
    const result = await saveInstructions(instructionsTarget(bot), {
      text: restore(body?.text, stored.text), // (#180) never a mark over the secret it stands for
      expectedRevision: body?.expectedRevision,
    });
    // Write the managed files now, not on the next watcher tick.
    if (result.ok && settings) await writeAgentsMd(bot, settings);
    return send(res, result.ok ? 200 : result.code === "conflict" ? 409 : 400, maskValue(result), {
      "cache-control": "no-store",
    });
  });

  router.put("/api/memory", async ({ req, res }) => {
    requireJson(req);
    const body = await readBody(req);
    const bot = await getBot(String(body?.slug ?? ""));
    if (!bot) return send(res, 404, { error: "Bot not found" });
    const scope = body?.scope === "shared" ? "shared" : "bot";
    const shared = await sharedOf(bot.slug);
    if (scope === "shared" && !shared)
      return send(res, 409, { error: "There is no shared memory for this bot's organization right now." });
    const sharedFile = shared?.file ?? path.join(appDir, "shared-memory.md");
    const text =
      typeof body?.text === "string" && body.text.includes("⟦")
        ? restore(
            body.text,
            (
              await readMemoryFiles({
                botDir: bot.dataDir,
                sharedFile,
                botPath: bot.adopted ? ".bot/memory/MEMORY.md" : undefined,
              })
            )[scope].text,
          )
        : body?.text;
    const result = await saveMemoryFile({
      botDir: bot.dataDir,
      sharedFile,
      scope,
      text,
      expectedRevision: body?.expectedRevision,
      source: "user",
    });
    // A conflict's answer carries the file as it is now.
    return send(res, result.ok ? 200 : result.code === "conflict" ? 409 : 400, maskValue(result), {
      "cache-control": "no-store",
    });
  });

  router.get("/api/bot-identities", async ({ res }) => {
    return send(
      res,
      200,
      { bots: await archivedBotIdentities(path.join(appDir, "trash")) },
      { "cache-control": "no-store" },
    );
  });

  router.post("/api/bots", async ({ req, res }) => {
    requireJson(req);
    const created = await createBot(withEnvironment(await readBody(req, avatarBodyLimit)));
    events.emit("bots", { action: "created", slug: created.slug });
    return send(res, 200, created);
  });

  router.get("/api/adoptable-projects", async ({ res, url }) => {
    if (url.searchParams.get("for") === "room")
      return send(res, 200, { projects: await roomProjects() }, { "cache-control": "no-store" });
    const only = environmentParam(url.searchParams.get("environmentId"));
    // One machine failing must not hide the others: this machine's error only surfaces when nothing else answered.
    const [local, remote] = await Promise.allSettled([
      only && only !== "local" ? Promise.resolve([]) : adoptableProjects(),
      !remoteAdoptableProjects || only === "local" ? Promise.resolve([]) : remoteAdoptableProjects(),
    ]);
    if (local.status === "rejected" && (remote.status === "rejected" || remote.value.length === 0)) throw local.reason;
    const all = [
      ...(local.status === "fulfilled" ? local.value : []),
      ...(remote.status === "fulfilled" ? remote.value : []),
    ];
    const projects = only
      ? all.filter((project) => ((project as { environmentId?: string }).environmentId ?? "local") === only)
      : all;
    return send(res, 200, { projects }, { "cache-control": "no-store" });
  });

  router.post("/api/bots/adopt", async ({ req, res }) => {
    requireJson(req);
    const adopted = await adoptProject(withEnvironment(await readBody(req, avatarBodyLimit)));
    events.emit("bots", { action: "adopted" });
    return send(res, 200, adopted);
  });

  router.post(/^\/api\/bots\/([a-z0-9][a-z0-9-]{0,62})\/release$/, async ({ req, res, match }) => {
    requireJson(req);
    const released = await releaseAdopted(match![1]);
    events.emit("bots", { action: "released", slug: match![1] });
    return send(res, 200, released, { "cache-control": "no-store" });
  });

  router.get(
    /^\/api\/bots\/([a-z0-9][a-z0-9-]{0,62})\/avatar\/([a-f0-9]{64})\.png$/,
    async ({ res, path: p, match }) => {
      const candidates = [await getBot(match![1]), ...(await archivedBotIdentities(path.join(appDir, "trash")))].filter(
        (b): b is NonNullable<typeof b> => b?.slug === match![1],
      );
      for (const bot of candidates) {
        try {
          return send(res, 200, await readAvatarImage(bot as Parameters<typeof readAvatarImage>[0], p), {
            "content-type": "image/png",
            "content-security-policy": "default-src 'none'",
            "cache-control": "private, max-age=31536000, immutable",
          });
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        }
      }
      return send(res, 404, { error: "not found" });
    },
  );

  router.get(/^\/api\/bots\/([a-z0-9][a-z0-9-]{0,62})\/avatar\.png$/, async ({ res, match }) => {
    const bot = await getBot(match![1]);
    return bot ? await sendBotImage(res, botFace(bot)) : send(res, 404, { error: "not found" });
  });

  router.get(/^\/api\/bots\/([a-z0-9][a-z0-9-]{0,62})\/badge\.png$/, async ({ res, match }) => {
    const bot = await getBot(match![1]);
    return bot ? await sendBotImage(res, botBadgePng(bot)) : send(res, 404, { error: "not found" });
  });

  router.get(/^\/api\/bots\/([^/]+)$/, async ({ req, res, match }) => {
    const b = await getBot(match![1]);
    return b
      ? send(res, 200, gatePrincipalOf(req)?.kind === "person" ? forPeople(b) : b)
      : send(res, 404, { error: "not found" });
  });

  router.put(/^\/api\/bots\/([^/]+)$/, async ({ req, res, match }) => {
    requireJson(req);
    const patch = await readBody(req, avatarBodyLimit);
    if (gatePrincipalOf(req)?.kind === "person") {
      const refused = fieldsNotForPeople(patch);
      if (refused.length)
        return send(res, 400, {
          error: `Only the server's owner changes ${refused.join(", ")}.`,
          code: "bot-field-not-yours",
          fields: refused,
        });
      // Executor's automatic approval runs a bot's apps with nobody asked: the server owner's to turn on (kept when it is on).
      if (
        (patch as { executorApproval?: unknown }).executorApproval === "automatic" &&
        (await getBot(match![1]))?.executorApproval !== "automatic"
      )
        return send(res, 403, MORE_ACCESS_REFUSED);
      const words = (patch ?? {}) as { name?: unknown; label?: unknown };
      if (words.name !== undefined && !plainName(words.name))
        return send(res, 400, { error: "A name takes letters, numbers and simple punctuation.", code: "plain-name" });
      if (words.label !== undefined && (typeof words.label !== "string" || words.label.length > MAX_LABEL))
        return send(res, 400, { error: `Say what it does in up to ${MAX_LABEL} characters.`, code: "bad-label" });
    }
    const before = await getBot(match![1]);
    const words = (["name", "label"] as const).flatMap((what) => {
      const text: unknown = (patch as Record<string, unknown> | null)?.[what];
      return before && typeof text === "string" ? [{ what, text, was: before[what] ?? "" }] : [];
    });
    if (patch && typeof patch === "object" && "codingWork" in patch)
      patch.codingWork = codingWorkPatch(patch.codingWork);
    // Where a bot lives in T3 is the gateway's to say (bot-homes.mts), never a form's.
    const updated = await writes(req, match![1], words, () =>
      saveBot(match![1], patch && typeof patch === "object" ? withoutHome(patch) : patch),
    );
    events.emit("bots", { action: "updated", slug: match![1] });
    // Where it sits in a list, and whether it notifies, isn't the organization's to be told.
    const changes = Object.keys(patch ?? {}).filter(
      (key) => !LIST_ONLY.has(key) && !isDeepStrictEqual(before?.[key as keyof Bot], updated[key as keyof Bot]),
    );
    if (changes.length)
      told(
        req,
        match![1],
        "changed",
        updated.name,
        orgOf(match![1]),
        changes.includes("name") || changes.includes("label"),
      );
    return send(res, 200, gatePrincipalOf(req)?.kind === "person" ? forPeople(updated) : updated);
  });

  router.delete(/^\/api\/bots\/([^/]+)$/, async ({ req, res, match }) => {
    // (#306) The Main Bot is the whole server's: only its owner deletes it.
    if (gatePrincipalOf(req)?.kind === "person" && (await getBot(match![1]))?.primary)
      return send(res, 400, { error: "Only the server's owner deletes the Main Bot.", code: "bot-field-not-yours" });
    const gone = { name: (await getBot(match![1]).catch(() => null))?.name ?? match![1], org: orgOf(match![1]) };
    const bots = await removeBot(match![1]);
    told(req, match![1], "deleted", gone.name, gone.org);
    events.emit("bots", { action: "deleted", slug: match![1] });
    // The list is every bot of the server: a person is told only that theirs is gone.
    return send(res, 200, gatePrincipalOf(req)?.kind === "person" ? { ok: true } : { ok: true, bots });
  });

  return { handle: router.handle };
}
