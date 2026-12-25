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
import { STOPPED_BY_PERSON, sendsMail, type CutAnswer, type CutSaid, type CutWhy } from "../shared/cut-answer.mts";
import { firstRead, readObject } from "./first-read.mts";
import { openCalls, type StoppedProjection } from "./reserve-continue.mts";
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

/** An address as it is shown: one plain address, or nothing. */
const address = (input: unknown): string | undefined => {
  let value = input;
  if (typeof value === "string")
    try {
      value = JSON.parse(value);
    } catch {
      return undefined;
    }
  const to = (value as { to?: unknown } | null)?.to;
  const one = Array.isArray(to) ? (to.length === 1 ? to[0] : undefined) : to;
  return typeof one === "string" && /^[\w.+-]{1,64}@[\w.-]{3,120}$/u.test(one) ? one : undefined;
};

const MAX_LEFT = 500;
const fail = (message: string, status: number, code?: string) => Object.assign(new Error(message), { status, code });

export function createCutAnswers({ reserve, file }: { reserve: Pick<Reserve, "cutWork" | "goOnCut">; file: string }) {
  /** The answers a person left as they are. */
  let left: string[] | null = null;
  const load = firstRead(
    () => left,
    async () => {
      const saved = (await readObject(file)) as { left?: unknown } | null;
      return (left = Array.isArray(saved?.left) ? saved.left.filter((id) => typeof id === "string") : []);
    },
  );

  async function look(threadId: string) {
    const found = await reserve.cutWork(threadId);
    if (!found) return null; // answering, or the reserve model has it
    const { projection, work, runId } = found;
    const runs = (projection.runs ?? []) as Run[];
    const run = runs.find((one) => one.id === runId);
    if (!run || !work.begun) return null;
    const asked = (projection.messages as Message[] | null | undefined)?.find(
      (one) => one.id === originRun(runs, run).userMessageId,
    );
    // One whose message can't be read isn't taken for the owner's.
    if (asked?.createdBy !== "user" || asked.scheduledTaskId || asked.senderThreadId) return null;
    const why = whyCut(run, (projection.turnItems ?? []) as Item[]);
    if (!why) return null;
    const open = openCalls(projection, runId);
    // A person can go and see about one call of the bot's own; not about several, nor a helper's.
    const [one] = work.unsure.length === 1 && open.length === 1 ? open : [];
    const to = one && sendsMail(one.tool) ? address(one.raw) : undefined;
    const cut: CutAnswer = {
      runId,
      why,
      at: run.completedAt ?? null,
      unsure: work.unsure,
      ...(one ? { open: { tool: one.tool, ...(to ? { to } : {}) } } : {}),
    };
    return { cut, call: one ? { tool: one.tool, input: one.input } : null };
  }

  return {
    async of(threadId: string): Promise<CutAnswer | null> {
      const cut = (await look(threadId))?.cut ?? null;
      return cut && !(await load()).includes(cut.runId) ? cut : null;
    },
    async leave(runId: string): Promise<void> {
      const now = await load();
      if (now.includes(runId)) return;
      left = [...now, runId].slice(-MAX_LEFT);
      await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
      await replaceFile(file, `${JSON.stringify({ version: 1, left })}\n`, 0o600);
    },
    /** Goes on from it. `said`: what the person answered about the one call nobody knows the end of. */
    async goOn(threadId: string, runId: string, said: CutSaid): Promise<void> {
      const found = await look(threadId);
      if (found?.cut.runId !== runId)
        throw fail("This answer already went on, or something came after it.", 409, "moved");
      if (said && !found.call) throw fail("There is no such call.", 409, "moved");
      await reserve.goOnCut(threadId, runId, {
        why: found.cut.why,
        ...(said && found.call ? { said, ...found.call } : {}),
      });
    },
  };
}
export type CutAnswers = ReturnType<typeof createCutAnswers>;

/** `/api/cut-answers/:threadId`, and its `/go-on` and `/leave` with `{ runId, said? }`. */
const ROUTE = /^\/api\/cut-answers\/([^/]{1,300})(?:\/(go-on|leave))?$/;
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
        if (verb === "leave") await cuts.leave(runId);
        else await cuts.goOn(threadId, runId, said);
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
