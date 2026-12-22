// Keeps T3 in step with the Bot folders, without a browser open:
// - a Bot folder with no projectId (for example a helper Bot another Bot just made)
//   gets a T3 project and a main thread, and its brief is delivered as its first message;
// - the T3 project title and favicon follow the profile in bot.json, except for a Bot made from an
//   existing project, whose project stays as the user named it.
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { isT3Timeout, T3Client } from "./t3rpc.mts";
import { syncBotProject } from "./bot-avatar.mts";
import type { Bot, BotPatch } from "./main-bot.mts";
import { effectiveRuntimeMode, globalRuntimeMode } from "../shared/access-level.mts";
import type { WithThreadAccess } from "./access-levels.mts";
import { isolatedModel } from "./isolation-control.mts";
import { DEFAULT_BOT_MODEL as DEFAULT_MODEL } from "../shared/default-model.mts";
import { onCodex, quiet } from "../shared/prompt-words.mts";

/** A project as T3's /api/projects lists it; only the fields used here. */
type T3Project = { id: string; workspaceRoot?: string; defaultModelSelection?: unknown; [key: string]: unknown };
/** The global settings the provisioner reads. */
type ProvisionerSettings = { defaultModel?: unknown; autoReview?: boolean; isolatedInstances?: string[] | null };

export type SeedDeps = {
  writeInstructions?: (bot: Bot, text: string) => Promise<unknown>;
  saveBot: (slug: string, patch: BotPatch) => Promise<unknown>;
  log?: (message: string) => void;
  error?: (message: string) => void;
};

/**
 * A main-thread launch reserved (with where the bot lives, bot-homes.mts) before it is sent, so a retry reuses its IDs.
 * goneSince: when T3 first said, after a failed launch, that the thread was not there.
 */
type MainOperation = { projectId: string; threadId: string; commandId: string; goneSince?: number };
/** A first-brief dispatch reserved in bot.json before it is sent, so a retry reuses its ID. */
type BriefOperation = { threadId: string; text: string; commandId: string };

const isString = (value: unknown): value is string => typeof value === "string" && value.length > 0;
const mainOperation = (value: unknown): MainOperation | null => {
  const op = value as Partial<MainOperation> | null;
  return op && typeof op === "object" && isString(op.projectId) && isString(op.threadId) && isString(op.commandId)
    ? (op as MainOperation)
    : null;
};
const briefOperation = (value: unknown): BriefOperation | null => {
  const op = value as Partial<BriefOperation> | null;
  return op && typeof op === "object" && isString(op.threadId) && isString(op.text) && isString(op.commandId)
    ? (op as BriefOperation)
    : null;
};
// T3 keeps a refusal against its command ID and replays it for every retry. Only that replay, or an ID reused on another
// thread, proves the saved ID can never work; any other T3 error can follow a commit, so the ID is kept (T3 replays the result).
// Both checks read the error class names (`name` or `_tag`) T3 keeps in the wire cause, never its message text.
const causeHas = (error: unknown, names: string[]) => {
  const seen = new Set<unknown>();
  const has = (value: unknown): boolean => {
    if (!value || typeof value !== "object" || seen.has(value)) return false;
    seen.add(value);
    const { name, _tag } = value as { name?: unknown; _tag?: unknown };
    return names.includes(name as string) || names.includes(_tag as string) || Object.values(value).some(has);
  };
  return has((error as { cause?: unknown })?.cause);
};
const refused = (error: unknown) =>
  causeHas(error, ["OrchestratorCommandPreviouslyRejectedError", "OrchestratorCommandIdConflictError"]);
// T3 answers this for a thread that was never created and for one that was deleted (it hides deleted threads).
const threadNotFound = (error: unknown) => causeHas(error, ["ProjectionStoreThreadNotFoundError"]);

/**
 * How long T3 must keep saying a reserved thread is not there before its launch is given up. A launch
 * still running in T3 (say, after a dropped socket) shows its thread within seconds; a deleted one never does.
 */
export const MAIN_GONE_AFTER_MS = 60_000;

/**
 * How long the provisioner waits for any one T3 call. Generous, so a slow but healthy launch is not cut off;
 * bounded, so one call T3 never answers cannot stall every later tick and the Bot creation that awaits one.
 * See https://github.com/swk-tools/threebot/issues/164.
 */
export const T3_CALL_TIMEOUT_MS = 30_000;

/** The first message a Bot's brief becomes, or null when it has none. */
function briefText(bot: Bot): string | null {
  const brief = isString(bot.pendingBrief) ? bot.pendingBrief : isString(bot.brief) ? bot.brief : null;
  if (!brief) return null;
  // a brief is only ever written by a bot (the gateway's `bot_create`, or a `bot.json` a bot wrote), so it never reads
  // as the owner's: with no creator on record it says so.
  return (
    (bot.createdBy ? `From ${bot.createdBy}: ` : "From a Bot that wrote this Bot's file, not from the owner: ") + brief
  );
}

/** The reserved dispatch for this text on this thread, or a new one: a command ID only means "done" for the thread it ran on. */
function briefFor(bot: Bot, threadId: string, text: string): BriefOperation {
  const pending = briefOperation(bot.provisioningBrief);
  return pending?.text === text && pending.threadId === threadId
    ? pending
    : { threadId, text, commandId: randomUUID() };
}

/** A Bot with a main thread still owes its brief while one is pending, or while a reserved dispatch is unconfirmed. */
export const owesBrief = (bot: Bot) =>
  isString(bot.pendingBrief) || (isString(bot.brief) && briefOperation(bot.provisioningBrief) !== null);

/**
 * After a launch fails with an error that can follow a commit, decides whether its saved IDs can still work.
 * A thread T3 can read keeps them (T3 replays the launch). A thread T3 keeps reporting as not there, a minute
 * apart, was deleted or never launched; nothing will ever replay those IDs, so the next tick reserves new ones.
 * See https://github.com/swk-tools/threebot/issues/162.
 */
async function checkMainThread(
  c: T3Client,
  bot: Bot,
  operation: MainOperation,
  saveBot: SeedDeps["saveBot"],
  clock: () => number,
) {
  try {
    await c.call("orchestration.getThreadProjection", { threadId: operation.threadId });
  } catch (error) {
    // T3 stopped answering: let the tick end and reconnect rather than move on to the next Bot.
    if (isT3Timeout(error)) throw error;
    if (!threadNotFound(error)) return;
    const now = clock();
    if (!Number.isFinite(operation.goneSince)) {
      await saveBot(bot.slug, { provisioningMain: { ...operation, goneSince: now } });
    } else if (now - operation.goneSince! >= MAIN_GONE_AFTER_MS) {
      await saveBot(bot.slug, { provisioningMain: null });
      console.error(
        `[provisioner] ${bot.slug}: its main thread ${operation.threadId} is gone from T3 (deleted, or never launched); launching a new one`,
      );
    }
    return;
  }
  if (operation.goneSince !== undefined) {
    const { goneSince: _, ...live } = operation;
    await saveBot(bot.slug, { provisioningMain: live });
  }
}

export async function launchMain(
  c: T3Client,
  bot: Bot,
  settings: ProvisionerSettings,
  model: unknown,
  saveBot: SeedDeps["saveBot"],
  clock: () => number = Date.now,
  withAccess?: WithThreadAccess,
) {
  const reserved = mainOperation(bot.provisioningMain);
  const pending = reserved?.projectId === bot.projectId ? reserved : null;
  const operation = pending ?? { projectId: bot.projectId!, threadId: randomUUID(), commandId: randomUUID() };
  if (!pending) await saveBot(bot.slug, { provisioningMain: operation });
  const { threadId, commandId } = operation;
  try {
    await c.call("orchestration.launchThread", {
      commandId,
      threadId,
      projectId: bot.projectId,
      title: bot.name,
      modelSelection: isolatedModel(
        model ?? settings.defaultModel ?? DEFAULT_MODEL,
        settings.isolatedInstances,
        DEFAULT_MODEL,
      ), // On the wrapped Claude while isolation is on
      runtimeMode: effectiveRuntimeMode(bot.accessLevel, globalRuntimeMode(settings)), // The bot's own level wins
      interactionMode: "default",
      workspaceStrategy: { type: "root" },
    });
  } catch (error) {
    // Nothing was launched under these IDs; the next tick reserves new ones.
    if (refused(error)) await saveBot(bot.slug, { provisioningMain: null });
    // A timeout keeps the IDs, so the next tick replays the launch T3 may have run; asking about the thread
    // on a socket that just stopped answering would only wait out another timeout.
    else if (!isT3Timeout(error))
      await checkMainThread(c, bot, operation, saveBot, clock).catch((checkError) => {
        if (isT3Timeout(checkError)) throw checkError;
      });
    throw error;
  }
  // Reserve the brief in the same write that records the thread, so it is never left unowed.
  const text = briefText(bot);
  const brief = text ? briefFor(bot, threadId, text) : null;
  await saveBot(bot.slug, {
    mainThreadId: threadId,
    provisioningMain: null,
    model: null,
    ...(brief ? { provisioningBrief: brief } : {}),
  });
  console.log(`[provisioner] started main thread for ${bot.slug}`);
  // The bot's saved mode is on the thread before anything is sent to it. A failure leaves the brief owed (the next tick sends it).
  if (brief) await deliverBrief(c, { ...bot, mainThreadId: threadId, provisioningBrief: brief }, saveBot, withAccess);
  else await withAccess?.(bot.slug, threadId, async () => {});
}

export async function deliverBrief(c: T3Client, bot: Bot, saveBot: SeedDeps["saveBot"], withAccess?: WithThreadAccess) {
  const text = briefText(bot);
  if (!text || !isString(bot.mainThreadId)) return;
  const operation = briefFor(bot, bot.mainThreadId, text);
  if (operation !== bot.provisioningBrief) await saveBot(bot.slug, { provisioningBrief: operation });
  const threadId = bot.mainThreadId;
  const send = () =>
    c.dispatch({
      commandId: operation.commandId,
      type: "message.dispatch",
      threadId,
      messageId: operation.commandId,
      text: quiet(text, onCodex(bot.model)), // A bot wrote it, maybe with other people's words
      attachments: [],
      createdBy: "agent",
      creationSource: "server",
      dispatchMode: { type: "queue_after_active" },
    });
  try {
    // The mode is acknowledged and the brief sent in one turn of the bot's queue, so a level change can't land between them.
    await (withAccess ? withAccess(bot.slug, threadId, send) : send());
  } catch (error) {
    // Still owed: the next tick sends it under a new ID.
    if (refused(error)) await saveBot(bot.slug, { provisioningBrief: { ...operation, commandId: randomUUID() } });
    throw error;
  }
  await saveBot(bot.slug, { brief: null, pendingBrief: null, provisioningBrief: null });
}

/**
 * Writes the standing instructions a helper Bot brought in its bot.json, before T3 starts it.
 * A permanent 400 drops the field and lets the Bot start without them. Anything else is
 * "retry": the caller holds the Bot back this tick, so its first session never misses them.
 */
export async function seedInstructions(
  bot: Bot,
  { writeInstructions, saveBot, log = console.log, error = console.error }: SeedDeps,
): Promise<"none" | "written" | "dropped" | "retry"> {
  const text = typeof bot.instructions === "string" ? bot.instructions : "";
  if (!text.trim() || !writeInstructions) return "none";
  try {
    await writeInstructions(bot, text);
  } catch (cause) {
    error(`[provisioner] ${bot.slug}: could not write its instructions: ${(cause as Error).message ?? cause}`);
    if ((cause as { status?: number }).status === 400) {
      await saveBot(bot.slug, { instructions: null }).catch((clearError) =>
        error(
          `[provisioner] ${bot.slug}: could not drop its invalid instruction seed: ${(clearError as Error).message ?? clearError}`,
        ),
      );
      error(`[provisioner] ${bot.slug}: dropped an invalid instruction seed`);
      return "dropped";
    }
    return "retry";
  }
  await saveBot(bot.slug, { instructions: null }).catch((cause) =>
    error(`[provisioner] ${bot.slug}: could not clear its instruction seed: ${(cause as Error).message ?? cause}`),
  );
  log(`[provisioner] wrote instructions for ${bot.slug}`);
  return "written";
}

export function startProvisioner({
  t3Url,
  token,
  listBots,
  saveBot,
  getSettings,
  writeInstructions,
  beforeRequest,
  localEnvironmentId,
  intervalMs = 5000,
  callTimeoutMs = T3_CALL_TIMEOUT_MS,
  withAccess,
  beforeLaunch,
  modelFor,
}: {
  t3Url: string;
  token: string;
  beforeRequest?: () => Promise<unknown>;
  listBots: () => Promise<Bot[]>;
  saveBot: (slug: string, patch: BotPatch) => Promise<unknown>;
  getSettings: () => Promise<ProvisionerSettings>;
  intervalMs?: number;
  callTimeoutMs?: number;
  /** Writes a Bot's standing instructions into its AGENTS.md; absent in tests that don't need files. */
  writeInstructions?: (bot: Bot, text: string) => Promise<unknown>;
  /** Local T3's environmentId so Bots active on another machine are never clobbered by this host's provisioner. */
  localEnvironmentId?: () => Promise<string | null | undefined>;
  /** Sets the bot's saved access mode on a thread, waits for T3's acknowledgement and sends the brief in the same turn of the bot's queue. */
  withAccess?: WithThreadAccess;
  /** Throws while the bot's first conversation must wait (its project's MCP servers not off yet, #306); the next tick tries again. */
  beforeLaunch?: (bot: Bot & { projectId: string }) => Promise<void>;
  /**
   * (#306) The model the bot may launch on, given the one it would: one of its organization's AI accounts. Rejects when
   * it has none: its first conversation waits (the next tick asks again).
   */
  modelFor?: (bot: Bot, proposed: unknown) => Promise<unknown>;
}) {
  let client: T3Client | null = null;
  let inFlight: Promise<void> | null = null;

  async function connect() {
    if (client) return client;
    const c = new T3Client({
      baseUrl: t3Url,
      token,
      clientLabel: "bot-gateway",
      beforeRequest,
      timeoutMs: callTimeoutMs,
    });
    await c.connect();
    c.ws.addEventListener("close", () => {
      if (client === c) client = null;
    });
    client = c;
    return c;
  }

  async function tick() {
    try {
      const bots = await listBots();
      const c = await connect();
      const { projects } = await c.http("/api/projects");
      const byId = new Map<string, T3Project>(projects.map((p: T3Project) => [p.id, p]));
      const settings = await getSettings();
      const localId = localEnvironmentId ? await localEnvironmentId().catch(() => null) : null;
      for (const bot of bots) {
        // A Bot whose active machine is another host (synced from a peer or moved via ThreadHandoff)
        // is owned by that host's T3: never recreate or overwrite its project/thread here.
        const activeEnv = bot.activeEnvironmentId ?? bot.environmentId;
        if (activeEnv && activeEnv !== "local" && activeEnv !== localId) continue;
        // Which conversation is the Bot's isn't known yet (bot-homes.mts): a new one would leave its own behind.
        if (bot.homeProblem && !(bot.projectId && bot.mainThreadId)) continue;
        // One bad Bot (a malformed seed, an unavailable project) must not starve the rest of the roster.
        try {
          // Seed the standing role before either path can launch a session.
          if (
            typeof bot.instructions === "string" &&
            bot.instructions.trim() &&
            (await seedInstructions(bot, { writeInstructions, saveBot })) === "retry"
          )
            continue;
          if (!bot.projectId || !byId.has(bot.projectId)) {
            await provision(c, bot, settings, byId);
          } else {
            const p = byId.get(bot.projectId)!;
            // A project the Bot was made from keeps its own title and icon.
            if (!bot.adopted) await syncBotProject(c, bot, p);
            if (!bot.mainThreadId) {
              await beforeLaunch?.({ ...bot, projectId: bot.projectId });
              const model = modelFor
                ? await modelFor(bot, p.defaultModelSelection ?? settings.defaultModel ?? DEFAULT_MODEL)
                : p.defaultModelSelection;
              await launchMain(c, bot, settings, model, saveBot, Date.now, withAccess);
            } else if (owesBrief(bot)) await deliverBrief(c, bot, saveBot, withAccess);
          }
        } catch (error) {
          // A T3 that stopped answering would make every later Bot wait out its own timeout: end the tick and reconnect.
          if (isT3Timeout(error)) throw error;
          // Deleted since the list was read (#306): its writes found no folder, and made none. The next tick won't list it.
          if ((error as NodeJS.ErrnoException).code === "ENOENT" && !existsSync(bot.workspaceRoot)) continue;
          console.error(`[provisioner] ${bot.slug}:`, (error as Error).message ?? error);
        }
      }
    } catch (err) {
      console.error("[provisioner]", (err as Error).message ?? err);
      try {
        client?.close();
      } catch {}
      client = null;
    }
  }

  async function provision(c: T3Client, bot: Bot, settings: ProvisionerSettings, byId: Map<string, T3Project>) {
    const existing = [...byId.values()].find((p) => p.workspaceRoot === bot.workspaceRoot);
    const proposed = isolatedModel(
      bot.model ?? settings.defaultModel ?? DEFAULT_MODEL,
      settings.isolatedInstances,
      DEFAULT_MODEL,
    );
    // (#306) The project's default is one of its organization's accounts when there is one; the launch below waits for one.
    const model = modelFor ? ((await modelFor(bot, proposed).catch(() => null)) ?? proposed) : proposed;
    let projectId = existing?.id;
    if (!projectId) {
      projectId = randomUUID();
      await c.call("projects.mutate", {
        type: "project.create",
        commandId: randomUUID(),
        projectId,
        title: bot.name,
        workspaceRoot: bot.workspaceRoot,
        // (#306) A bot's folder is there before its project: one that isn't was deleted since the list was read, and T3 must
        // not make it again (a folder with no bot reads as a bot of the first organization).
        createWorkspaceRootIfMissing: false,
        defaultModelSelection: model,
      });
      console.log(`[provisioner] created project for ${bot.slug}`);
    }
    await saveBot(bot.slug, { projectId });
    if (!bot.adopted) await syncBotProject(c, bot, { ...existing, id: projectId });
    await beforeLaunch?.({ ...bot, projectId });
    const launch = modelFor ? await modelFor(bot, model) : model;
    await launchMain(c, { ...bot, projectId }, settings, launch, saveBot, Date.now, withAccess);
  }

  function runTick() {
    if (inFlight) return inFlight;
    const p = tick().finally(() => {
      if (inFlight === p) inFlight = null;
    });
    inFlight = p;
    return p;
  }
  const runNow = async () => {
    if (inFlight) await inFlight;
    await runTick();
  };
  const timer = setInterval(() => {
    void runTick();
  }, intervalMs);
  void runTick();
  return {
    stop: () => {
      clearInterval(timer);
      client?.close();
      client = null;
    },
    runNow,
  };
}
