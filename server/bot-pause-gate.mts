// The one question every way of starting a bot's work asks while a bot is paused (section 54). Kinbot reaches T3 by two doors, and
// each has it: the gateway's own client (`T3Client.gate`: rooms, private chats, chat apps, "Run now", what Kinbot itself sends) and
// the page's socket (`t3-proxy.mts`). What T3 starts by itself, or another program asks T3 for, is stopped by `bot-pause.mts`
// when it is seen.
import { BOT_PAUSED } from "../shared/bot-pause.mts";

type Payload = Record<string, any>;
/** What a call would start: a run in a conversation (or in a new one of a project), or a routine. */
export type Start = { threadId?: string; projectId?: string; taskId?: string };

/** The commands of T3's that make a run begin. Answers to a card aren't here: they go on with work under way. */
const STARTS = new Set([
  "message.dispatch",
  "queue.resume",
  "queued-run.start",
  "queued-message.promote-to-steer",
  "prepared-run.retry",
  "delegated_task.request",
]);
const text = (value: unknown) => (typeof value === "string" && value ? value : undefined);

/** What this call would start, or null when it starts nothing. */
export function startOf(tag: string, payload: Payload | null | undefined): Start | null {
  if (!payload || typeof payload !== "object") return null;
  switch (tag) {
    case "orchestration.dispatchCommand": {
      const begins =
        STARTS.has(payload.type) ||
        (payload.type === "thread.create" && payload.initialMessage !== undefined) ||
        (payload.type === "thread.metadata.update" && payload.continuation !== undefined);
      return begins
        ? { threadId: text(payload.threadId) ?? text(payload.parentThreadId), projectId: text(payload.projectId) }
        : null;
    }
    case "orchestration.launchThread":
      return payload.initialMessage || payload.message ? { projectId: text(payload.projectId) } : null;
    case "scheduledTasks.runNow":
      return { taskId: text(payload.id) };
    case "scheduledTasks.setEnabled":
      return payload.enabled === true ? { taskId: text(payload.id) } : null;
    default:
      return null;
  }
}

export class BotPausedError extends Error {
  readonly status = 409;
  readonly code = BOT_PAUSED;
  readonly slug: string;
  constructor(slug: string, message: string) {
    super(message);
    this.name = "BotPausedError";
    this.slug = slug;
  }
}
export const isBotPaused = (error: unknown): error is BotPausedError =>
  (error as { code?: unknown } | null)?.code === BOT_PAUSED;

export type StartGate = (environmentId: string | null, tag: string, payload: Payload) => Promise<void>;

type Request = { _tag?: unknown; id?: unknown; tag?: unknown; payload?: Payload };
const exit = (id: unknown, value: object) => JSON.stringify({ _tag: "Exit", requestId: String(id), exit: value });

/**
 * The page's socket: what in this frame may go on to T3 (null: nothing), and what the page is answered instead. A message of the
 * owner's for a paused bot is kept (`keep`) and answered as sent, so any page, an old one too, and the messages that waited offline
 * lose nothing. Whatever else would start something is refused. Null when nothing in the frame starts anything.
 */
export function createPageGate({
  quiet,
  check,
  keep,
}: {
  /** Whether no bot is paused and nothing waits: then nothing is looked at. */
  quiet: () => boolean;
  check: StartGate;
  /** Keeps the owner's message; false when this one can't be kept (`/compact`, which is no message). */
  keep: (environmentId: string | null, command: Payload) => Promise<boolean>;
}) {
  return (environmentId: string | null, frame: string): Promise<{ pass: string | null; answers: string[] }> | null => {
    if (quiet()) return null;
    let parsed: unknown;
    try {
      parsed = JSON.parse(frame);
    } catch {
      return null;
    }
    const list = (Array.isArray(parsed) ? parsed : [parsed]) as Request[];
    const starts = (one: Request) =>
      one?.["_tag"] === "Request" && typeof one.tag === "string" && startOf(one.tag, one.payload) !== null;
    if (!list.some(starts)) return null;
    return (async () => {
      const pass: Request[] = [];
      const answers: string[] = [];
      for (const one of list) {
        if (!starts(one)) {
          pass.push(one);
          continue;
        }
        try {
          await check(environmentId, one.tag as string, one.payload!);
          pass.push(one);
        } catch (error) {
          let refusal = error as Error;
          if (isBotPaused(error) && one.payload!.type === "message.dispatch")
            try {
              if (await keep(environmentId, one.payload!)) {
                answers.push(exit(one.id, { _tag: "Success", value: { sequence: 0, storedEvents: [], kept: true } }));
                continue;
              }
            } catch (failed) {
              refusal = failed as Error;
            }
          answers.push(
            exit(one.id, {
              _tag: "Failure",
              cause: [
                {
                  _tag: "Fail",
                  error: { _tag: isBotPaused(refusal) ? BOT_PAUSED : "KinbotNotStarted", message: refusal.message },
                },
              ],
            }),
          );
        }
      }
      return {
        pass: pass.length === 0 ? null : Array.isArray(parsed) ? JSON.stringify(pass) : JSON.stringify(pass[0]),
        answers,
      };
    })();
  };
}
export type PageGate = ReturnType<typeof createPageGate>;

// The addresses of a pause (server/bot-pause-routes.mts), here so that the list of routes doesn't load the pause itself.
export const PAUSES_ROUTE = "/api/bot-pauses";
export const PAUSE_ROUTE =
  /^\/api\/bots\/([a-z0-9][a-z0-9-]{0,62})\/pause(?:\/(retry|all|leave)|\/(kept|missed)\/([^/]{1,900}))?$/u;
