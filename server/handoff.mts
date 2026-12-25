// Native T3 Code Thread Handoff wrapper: moves any thread (or a Bot's main thread) between
// linked/paired environments via T3's `threadHandoff.*` RPCs, updating Bot placement metadata
// when a Bot's main thread moves.
import type { EnvironmentPool } from "./environment-pool.mts";
import type { T3HandoffOption, T3HandoffState } from "./t3-adapter.mts";
import type { Bot, BotPatch } from "./main-bot.mts";
import { commitBotState } from "./bot-git.mts";
import { recordMovePlacement } from "./bot-placement.mts";
import { holdsHome, looksLikeHome } from "./home-folder.mts";
import { tr } from "./owner-language.mts";

const failure = (message: string, status = 400) => Object.assign(new Error(message), { status });

export function createHandoffService({
  pool,
  getBot,
  saveBot,
  localEnvironmentId,
  afterMove,
  commitLocalBot = commitBotState,
  now = () => new Date().toISOString(),
}: {
  pool: Pick<EnvironmentPool, "adapter">;
  getBot: (slug: string) => Promise<Bot | null>;
  saveBot: (slug: string, patch: BotPatch) => Promise<Bot>;
  localEnvironmentId: () => Promise<string | null | undefined>;
  /** Runs once a bot's main thread has moved and its placement is saved (its access level is applied on the machine it is on now). */
  afterMove?: (bot: Bot) => void | Promise<void>;
  commitLocalBot?: (dir: string, message?: string) => Promise<boolean>;
  now?: () => string;
}) {
  async function options(input: {
    environmentId?: string | null;
    threadId: string;
  }): Promise<{ supported: boolean; options: T3HandoffOption[] }> {
    const adapter = pool.adapter(input.environmentId);
    try {
      const result = await adapter.threadHandoffOptions(input.threadId);
      return { supported: true, options: Array.isArray(result?.options) ? result.options : [] };
    } catch (error) {
      const msg = String((error as Error)?.message ?? "");
      if (/not found|unknown rpc|method not found|unimplemented/i.test(msg)) {
        return { supported: false, options: [] };
      }
      throw error;
    }
  }

  async function start(input: {
    sourceEnvironmentId?: string | null;
    threadId: string;
    targetEnvironmentId: string;
    projectId?: string;
    turnItemId?: string;
    botSlug?: string;
  }): Promise<{ handoff: T3HandoffState; bot?: Bot }> {
    if (!input.threadId) throw failure("threadId is required");
    if (!input.targetEnvironmentId) throw failure("targetEnvironmentId is required");
    const bot = input.botSlug ? await getBot(input.botSlug) : null;
    const localId = await localEnvironmentId().catch(() => null);
    const sourceEnv = input.sourceEnvironmentId || (bot?.activeEnvironmentId ?? bot?.environmentId) || "local";
    const isSourceLocal = sourceEnv === "local" || (Boolean(localId) && sourceEnv === localId);
    // (#280) The bot goes with its main conversation, so its new folder is checked. T3 may not say which one that is (an older one, or
    // a project it is yet to make): nothing is known to be wrong then, and the move goes on.
    if (bot && input.threadId === bot.mainThreadId) {
      const known = await options({ environmentId: sourceEnv, threadId: input.threadId }).catch(() => null);
      const projects = known?.options.find((option) => option.environmentId === input.targetEnvironmentId)?.projects;
      const folder = projects?.find((project) =>
        input.projectId ? project.id === input.projectId : project.matching,
      )?.workspaceRoot;
      const here = input.targetEnvironmentId === "local" || input.targetEnvironmentId === localId;
      if (folder && (here ? await holdsHome(folder) : looksLikeHome(folder)))
        throw failure(tr(here ? "adoptUi.homeFolder" : "adoptUi.homeFolderAway"), 409);
    }
    // Ensure non-adopted local Bot workspaces are clean Git repos with >=1 commit so T3's HandoffGit succeeds.
    if (bot && !bot.adopted && isSourceLocal && bot.workspaceRoot) {
      await commitLocalBot(
        bot.workspaceRoot,
        `Snapshot before moving ${bot.name} to ${input.targetEnvironmentId}`,
      ).catch(() => {});
    }

    const handoff = await pool.adapter(sourceEnv).threadHandoffStart({
      threadId: input.threadId,
      environmentId: input.targetEnvironmentId,
      ...(input.projectId ? { projectId: input.projectId } : {}),
      ...(input.turnItemId ? { turnItemId: input.turnItemId } : {}),
    });

    // If moving a Bot's main thread and T3 returned a target thread, update its placement immediately.
    if (bot && input.threadId === bot.mainThreadId && handoff?.targetThreadId) {
      const patch = recordMovePlacement(bot, {
        sourceEnvironmentId: isSourceLocal && localId ? localId : sourceEnv,
        targetEnvironmentId: handoff.targetEnvironmentId ?? input.targetEnvironmentId,
        targetProjectId: handoff.targetProjectId ?? input.projectId ?? bot.projectId ?? "",
        targetThreadId: handoff.targetThreadId,
        at: now(),
      });
      const updated = await saveBot(bot.slug, patch);
      await afterMove?.(updated);
      return { handoff, bot: updated };
    }
    return { handoff };
  }

  async function cancel(input: { environmentId?: string | null; threadId: string; turnItemId?: string }) {
    if (!input.threadId) throw failure("threadId is required");
    return pool.adapter(input.environmentId).threadHandoffCancel({
      threadId: input.threadId,
      ...(input.turnItemId ? { turnItemId: input.turnItemId } : {}),
    });
  }

  async function adopt(input: { environmentId?: string | null; threadId: string }) {
    if (!input.threadId) throw failure("threadId is required");
    return pool.adapter(input.environmentId).threadHandoffAdopt(input.threadId);
  }

  return { options, start, cancel, adopt };
}

export type HandoffService = ReturnType<typeof createHandoffService>;
