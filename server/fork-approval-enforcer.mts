// fork: where "Always allow" and "Never allow" (issue #62) are enforced. T3 has no per-tool or per-command policy to set, and in
// Full access it asks nothing, so the gateway watches T3's shell stream and answers T3's own approval request with the
// bot's rules, through the same `runtime-request.respond` command the person's button sends:
//   - a request a "Never" rule covers is declined, whatever the bot's level (the level never reaches this: Never wins);
//   - a request an "Always allow" rule covers is accepted;
//   - with a "Never" rule the bot runs at T3's `approval-required` mode (shared/fork-approval-rules.mts `modeUnderRules`), so T3
//     does ask about every action. Full access then accepts what no rule covers, and the other levels leave it to the person.
// A bot with no rules is never touched: its requests reach the person as before and nothing here reads them.
// Only what a rule covers *exactly* is answered, and the request is read again right before the answer: if what it would
// do changed in between, the answer is decided again on the new request, never sent for the old one.
import {
  decide,
  factsOf,
  fingerprint,
  unmatchedAnswer,
  type ApprovalRule,
  type RequestFacts,
} from "../shared/fork-approval-rules.mts";
import type { Decision } from "./fork-approval-rules.mts";

type PendingRequest = { id?: string; kind?: string; userOnly?: boolean; [key: string]: unknown };
export type ShellThread = {
  id: string;
  projectId?: string | null;
  archivedAt?: string | null;
  pendingRuntimeRequest?: PendingRequest | null;
  lineage?: { rootThreadId?: string | null; parentThreadId?: string | null } | null;
};
export type ShellEvent = {
  kind: string;
  snapshot?: { threads?: ShellThread[] } | null;
  thread?: ShellThread | null;
  threadId?: string;
};

/** The bot a thread belongs to and the level it runs at. Null for a thread Kinbot doesn't own: an adopted project also holds the person's own conversations. */
export type ThreadOwner = { slug: string; level: string };

/** T3's question or sign-in requests are the person's to answer; only these kinds are approvals. */
const APPROVAL_KINDS = new Set(["command", "file-change", "file-read", "permission", "mcp-elicitation"]);

/**
 * The approval item for exactly this request in a thread projection's rows (each a turn item, or `{ item }`). The same id and nothing
 * that only ends the same way, and never for an empty id (it would match every row).
 */
export function findApproval(rows: readonly unknown[], requestId: string): unknown {
  if (!requestId) return undefined;
  return rows
    .map((row) => (row as { item?: unknown } | null)?.item ?? row)
    .find((item) => {
      const found = item as { type?: unknown; requestId?: unknown } | null;
      return found?.type === "approval_request" && found.requestId === requestId;
    });
}

export function createApprovalEnforcer({
  rules,
  owner,
  approval,
  respond,
  record,
  log = () => {},
}: {
  rules: (slug: string) => Promise<readonly ApprovalRule[]>;
  owner: (thread: ShellThread) => Promise<ThreadOwner | null>;
  /** The approval item T3 holds for that request now (null when it has none, or isn't an approval). */
  approval: (threadId: string, requestId: string) => Promise<unknown>;
  respond: (threadId: string, requestId: string, decision: "accept" | "decline") => Promise<unknown>;
  record: (requestId: string, effect: Decision["effect"], scope: ApprovalRule["scope"] | null) => Promise<void>;
  log?: (line: string) => void;
}) {
  /** `thread:request` pairs already answered or being answered: one answer per request. */
  const handled = new Set<string>();
  /** Requests judged and left to the person, with the rules' version they were judged by: a rule that changes judges them again. */
  const left = new Map<string, number>();
  let version = 0;
  const MAX_HANDLED = 2_000;
  let work: Promise<unknown> = Promise.resolve();

  async function answer(thread: ShellThread, request: PendingRequest & { id: string }) {
    const key = `${thread.id}:${request.id}`;
    if (handled.has(key) || left.get(key) === version) return;
    const mine = await owner(thread);
    if (!mine) return;
    const bot = await rules(mine.slug);
    if (!bot.length) return;
    handled.add(key);
    left.delete(key);
    try {
      const read = async (): Promise<RequestFacts | null> => factsOf(await approval(thread.id, request.id));
      const first = await read();
      if (!first) return void handled.delete(key); // not readable yet: the next event tries again
      const decision = (facts: RequestFacts) => {
        const ruled = decide(bot, facts);
        // A Never rule's program is on the line but out of the rule's sight: the person's, and no level accepts it.
        if (ruled?.decision === "ask") return null;
        if (ruled)
          return { decision: ruled.decision, effect: ruled.effect as Decision["effect"], scope: ruled.rule.scope };
        const level = unmatchedAnswer(mine.level, bot, facts);
        return level ? { decision: level, effect: "level" as const, scope: null } : null;
      };
      const chosen = decision(first);
      if (!chosen) {
        // the person's to answer
        handled.delete(key);
        left.set(key, version);
        return;
      }
      // Only the request that was judged is answered: if it changed while it was read, judge the new one.
      const again = await read();
      if (!again || fingerprint(again) !== fingerprint(first)) {
        handled.delete(key);
        return;
      }
      await respond(thread.id, request.id, chosen.decision);
      await record(request.id, chosen.effect, chosen.scope).catch((error) =>
        log(`[approvals] couldn't note ${request.id}: ${error?.message ?? error}`),
      );
      log(
        `[approvals] ${mine.slug}: ${chosen.decision === "decline" ? "declined (Never)" : chosen.effect === "allow" ? "accepted (Always allow)" : "accepted (Full access)"}`,
      );
    } catch (error) {
      // T3 refused or didn't answer (the person may have answered first): try again on the next event.
      handled.delete(key);
      log(`[approvals] ${thread.id}: ${(error as Error)?.message ?? error}`);
    } finally {
      if (handled.size > MAX_HANDLED) handled.delete(handled.values().next().value!);
    }
  }

  function look(thread: ShellThread | null | undefined) {
    const request = thread?.pendingRuntimeRequest;
    if (!thread || thread.archivedAt || !request?.id || !request.kind || !APPROVAL_KINDS.has(request.kind)) return;
    // One at a time, in the order T3 spoke: two requests of one chat never race each other's answers.
    work = work.then(() => answer(thread, request as PendingRequest & { id: string })).catch(() => {});
  }
  /** Forgets answers for requests that are gone, so a new request that reuses an id is judged. */
  function forget(thread: ShellThread) {
    const live = `${thread.id}:${thread.pendingRuntimeRequest?.id}`;
    for (const key of [...handled, ...left.keys()])
      if (key.startsWith(`${thread.id}:`) && key !== live) {
        handled.delete(key);
        left.delete(key);
      }
  }

  return {
    /** Every event of T3's shell stream. */
    noticeShell(event: ShellEvent) {
      if (event.kind === "snapshot") {
        for (const thread of event.snapshot?.threads ?? []) {
          forget(thread);
          look(thread);
        }
      } else if (event.kind === "thread.updated" && event.thread) {
        forget(event.thread);
        look(event.thread);
      }
    },
    /** A bot's rules changed: every request waiting now is judged again by the new rules. */
    rulesChanged(threads: readonly ShellThread[]) {
      version += 1;
      for (const thread of threads) look(thread);
    },
    /** Resolves when everything noticed so far has been answered (the tests wait on it). */
    idle: () => work.then(() => undefined),
  };
}
export type ApprovalEnforcer = ReturnType<typeof createApprovalEnforcer>;
