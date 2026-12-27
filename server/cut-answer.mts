// "The answer stopped here" (section 54): which of a conversation's answers was cut and why, by what T3 wrote of it, and the person's
// "Go on from here". What the answer had done, and the message that goes on, are the reserve model's (reserve.mts, reserve-continue.mts):
// the same list, the same id, written down before it is sent and sent once.
//
// Only an answer to the server's owner, in a conversation of theirs: a room's turn goes on by itself, and a routine or another bot that
// was cut has its own place to be run again.
import type { IncomingMessage, ServerResponse } from "node:http";
import { promises as fs } from "node:fs";
import path from "node:path";
import { originRun } from "../shared/reserve.mts";
import { CUT_KEPT, STOPPED_BY_PERSON, type CutAnswer, type CutSaid, type CutWhy } from "../shared/cut-answer.mts";
import { firstRead, readObject } from "./first-read.mts";
import { leftOpen, shownCall } from "./cut-calls.mts";
import type { StoppedProjection } from "./reserve-continue.mts";
import type { Reserve } from "./reserve.mts";
import { replaceFile } from "./safe-write.mts";

type Run = NonNullable<StoppedProjection["runs"]>[number] & { completedAt?: string | null };
type Item = NonNullable<StoppedProjection["turnItems"]>[number] & {
  text?: string | null;
  message?: string | null;
  failure?: { class?: string | null; message?: string | null } | null;
};
type Message = {
  id?: string;
  createdBy?: string;
  scheduledTaskId?: string | null;
  senderThreadId?: string | null;
};

const TOO_LONG = /\bexceeded the [\d,.]+ output token maximum\b|\bmax_output_tokens\b/iu;
const LINE =
  /\bconnection error\b|\bconnection (?:was )?(?:reset|closed|refused|lost)\b|\bECONNRESET\b|\bECONNREFUSED\b|\bENOTFOUND\b|\bEAI_AGAIN\b|\bETIMEDOUT\b|\bsocket hang up\b/iu;
/** T3's own words on a run it had going when it was switched off (its server bundle, nightly 0.1.17 of 2026-12-17). */
const SHUT_DOWN = /^Cancelled because the server (?:shut down|restarted)\b/u;
const ofError = (said: string): CutWhy | null =>
  TOO_LONG.test(said) ? "too-long" : LINE.test(said) ? "connection" : null;

/** Why T3 says an answer ended before its end; null for anything that isn't plainly one of these. */
export function whyCut(run: Run, items: readonly Item[]): CutWhy | null {
  const mine = items.filter((item) => item.runId === run.id).toSorted((a, b) => (a.ordinal ?? 0) - (b.ordinal ?? 0));
  const stop = mine.findLast(({ type }) => type === "run_interrupt_result" || type === "run_interrupt_request");
  if (stop) return stop.message === STOPPED_BY_PERSON ? "you" : null;
  if (run.status === "cancelled")
    return mine.some((item) => item.type === "system_notice" && SHUT_DOWN.test(item.message ?? "")) ? "restart" : null;
  if (run.status === "failed") {
    const failure = mine.findLast((item) => item.type === "error" && item.failure)?.failure;
    if (!failure || failure.class === "usage_limit") return null;
    return ofError(failure.message ?? "");
  }
  if (run.status !== "completed") return null;
  // Claude Code tells some errors as if they were its last words, and T3 calls the answer finished.
  const last = mine.findLast((item) => item.type === "assistant_message")?.text?.trim() ?? "";
  return /^API Error: [^\n]{1,400}$/u.test(last) ? ofError(last) : null;
}

const MAX_LEFT = 500;
/** How long T3 gets to go on by itself after it was started again. */
const T3_GOES_ON_MS = 20_000;
const fail = (message: string, status: number, code?: string) => Object.assign(new Error(message), { status, code });

export function createCutAnswers({
  reserve,
  file,
  now = Date.now,
}: {
  reserve: Pick<Reserve, "cutWork" | "cutGoing" | "goOnCut" | "cancel">;
  file: string;
  now?: () => number;
}) {
  /** The answers a person left as they are. */
  let left: string[] | null = null;
  const load = firstRead(
    () => left,
    async () => {
      const saved = (await readObject(file)) as { left?: unknown } | null;
      return (left = Array.isArray(saved?.left) ? saved.left.filter((id) => typeof id === "string") : []);
    },
  );

  /** `of`: the run the call the person is asked about belongs to. */
  async function look(threadId: string): Promise<{ cut: CutAnswer; of?: string } | null> {
    const cause = (seen: StoppedProjection, id: string) => {
      const run = ((seen.runs ?? []) as Run[]).find((one) => one.id === id);
      return run ? whyCut(run, (seen.turnItems ?? []) as Item[]) : null;
    };
    const found = await reserve.cutWork(threadId, (window, id) => cause(window, id) !== null);
    if (!found) return null; // answering, or the reserve model has it
    const { projection, work, runId, held } = found;
    const runs = (projection.runs ?? []) as Run[];
    const run = runs.find((one) => one.id === runId);
    if (!run || !work.begun) return null;
    const asked = (projection.messages as Message[] | null | undefined)?.find(
      (one) => one.id === originRun(runs, run).userMessageId,
    );
    // One whose message can't be read isn't taken for the owner's.
    if (asked?.createdBy !== "user" || asked.scheduledTaskId || asked.senderThreadId) return null;
    const why = cause(projection, runId);
    if (!why) return null;
    // Started again, T3 goes on by itself with most of what it cut: it gets the time to.
    if (why === "restart" && now() - Date.parse(run.completedAt ?? "") < T3_GOES_ON_MS) return null;
    const { ask, again, calls, gap } = leftOpen(work);
    const cut: CutAnswer = {
      runId,
      why,
      at: run.completedAt ?? null,
      ...(ask ? { open: shownCall(ask)! } : {}),
      ...(again ? { again } : {}),
      calls: calls.flatMap((call) => shownCall(call) ?? []),
      ...(gap ? { gap: true } : {}),
      ...(held ? { kept: { said: held.said ?? null } } : {}),
    };
    return { cut, ...(ask ? { of: ask.runId } : {}) };
  }

  return {
    async of(threadId: string): Promise<CutAnswer | null> {
      const cut = (await look(threadId))?.cut;
      return cut && !(await load()).includes(cut.runId) ? cut : null;
    },
    async leave(threadId: string, runId: string): Promise<void> {
      // On a device that hadn't heard: already answered, it would go all the same.
      const going = await reserve.cutGoing(threadId, runId);
      if (going && !going.held) throw fail("It is already going on.", 409, "going");
      if (going)
        await reserve.cancel(threadId).catch((error: Error & { code?: string }) => {
          throw error.code === "already-sent" ? fail("It is already going on.", 409, "going") : error;
        });
      const before = await load();
      if (before.includes(runId)) return;
      left = [...before, runId].slice(-MAX_LEFT);
      await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
      await replaceFile(file, `${JSON.stringify({ version: 1, left })}\n`, 0o600);
    },
    /** Goes on from it. `said`: what the person answered about the one call nobody knows the end of. */
    async goOn(threadId: string, runId: string, said: CutSaid): Promise<"sent" | "held"> {
      const going = await reserve.cutGoing(threadId, runId);
      if (going) {
        // Pressed again, or on another device: it is on its way, or kept till the bot is back, with what was said first.
        if ((going.note.said ?? null) === said) return going.held ? "held" : "sent";
        throw fail("Something else was already answered about it.", 409, "answered");
      }
      const found = await look(threadId);
      if (found?.cut.runId !== runId)
        throw fail("This answer already went on, or something came after it.", 409, "moved");
      if (said && !found.of) throw fail("There is no such call.", 409, "moved");
      if (!said && found.of) throw fail("Say whether it went through first.", 400);
      return reserve.goOnCut(threadId, runId, {
        why: found.cut.why,
        ...(said ? { said } : {}),
        ...(said && found.of !== runId ? { of: found.of } : {}),
      });
    },
    /** Takes back what was said while its bot is paused: the card asks again. */
    async takeBack(threadId: string, runId: string): Promise<void> {
      if (!(await reserve.cutGoing(threadId, runId))?.held)
        throw fail("This answer already went on, or something came after it.", 409, "moved");
      await reserve.cancel(threadId);
    },
  };
}
export type CutAnswers = ReturnType<typeof createCutAnswers>;

/**
 * `/api/cut-answers/:threadId`, and its `/go-on`, `/leave` and `/take-back` with `{ runId, said? }`. A `/go-on` for a bot that is paused
 * is answered 202 with `CUT_KEPT`: it goes by itself when the bot is back.
 */
const ROUTE = /^\/api\/cut-answers\/([^/]{1,300})(?:\/(go-on|leave|take-back))?$/;
export function createCutAnswerRoutes({
  cuts,
  send,
  readBody,
  requireJson,
  checkOrigin,
}: {
  cuts: CutAnswers;
  send: (res: ServerResponse, status: number, body: unknown, headers?: Record<string, string>) => void;
  readBody: (req: IncomingMessage, limit?: number) => Promise<any>;
  requireJson: (req: IncomingMessage) => void;
  checkOrigin: (req: IncomingMessage) => boolean;
}) {
  return {
    async handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
      const route = ROUTE.exec(url.pathname);
      if (!route) return false;
      const [, thread, verb] = route;
      const allow = verb ? "POST" : "GET";
      if (req.method !== allow) return (send(res, 405, { error: `Use ${allow}` }, { allow }), true);
      try {
        const threadId = decodeURIComponent(thread!);
        if (!verb) return (send(res, 200, { cut: await cuts.of(threadId) }, { "cache-control": "no-store" }), true);
        if (!checkOrigin(req)) return (send(res, 403, { error: "cross-origin request refused" }), true);
        requireJson(req);
        const { runId, said = null } = (await readBody(req, 4096)) ?? {};
        if (typeof runId !== "string" || !runId || runId.length > 300 || ![null, "went", "not"].includes(said))
          throw fail("Send { runId, said? }.", 400);
        if (verb === "leave") await cuts.leave(threadId, runId);
        else if (verb === "take-back") await cuts.takeBack(threadId, runId);
        else if ((await cuts.goOn(threadId, runId, said)) === "held")
          return (send(res, 202, { ok: true, code: CUT_KEPT }), true);
        send(res, 200, { ok: true });
      } catch (error) {
        const { status = 500, code, message } = error as Error & { status?: number; code?: string };
        if (status === 500) console.error("[cut answer]", message);
        send(res, status, { error: status === 500 ? "Couldn't do that." : message, ...(code ? { code } : {}) });
      }
      return true;
    },
  };
}
