/** A conservative interpretation of one live T3 projection. Never infer inactivity from missing timestamps. */
type Item = {
  id?: string;
  runId?: string | null;
  ordinal?: number;
  type?: string;
  status?: string;
  title?: string | null;
  toolName?: string;
  input?: unknown;
  output?: unknown;
  startedAt?: string | null;
  updatedAt?: string | null;
  completedAt?: string | null;
  requestId?: string;
};
type Request = { id?: string; status?: string };
type Projection = {
  runs?: Array<{ id?: string; status?: unknown; startedAt?: string | null; requestedAt?: string | null }> | null;
  turnItems?: Item[] | null;
  visibleTurnItems?: Array<{ item: Item }> | null;
  runtimeRequests?: Request[] | null;
  subagents?: Array<{ status?: unknown; remoteChild?: { stoppedThere?: unknown } | null }> | null;
};
export type WatchdogSignal = {
  signal: "looping" | "failing" | "quiet" | "card";
  detail: string;
  /** (#57) The run the signal is about, so an action on it can tell a stale notice from the run now going. */ runId?: string;
  /** When that run started (ISO), the key a dismissal of this notice is for. */ since?: string;
};
const time = (value: string | null | undefined) => (value ? Date.parse(value) || 0 : 0);
const activeTool = (item: Item) => ["pending", "running", "in_progress"].includes(item.status ?? "");
const isTool = (item: Item) =>
  ["dynamic_tool", "command_execution", "file_change", "tool_call"].includes(item.type ?? "");
const isCard = (item: Item) =>
  ["approval_request", "user_input_request", "command_approval_request", "file_change_approval_request"].includes(
    item.type ?? "",
  );

/** How long a run may be silent before it is "quiet" (#57: the limit is the person's to set, `KINBOT_STUCK_MINUTES`). */
export const QUIET_MS = 60 * 60_000;
const quietWords = (ms: number) =>
  ms === QUIET_MS
    ? "an hour"
    : ms % 60_000 === 0 && ms >= 120 * 60_000
      ? `${ms / 3_600_000} hours`
      : `${Math.round(ms / 60_000)} minutes`;

export function detectStuckThread(projection: Projection, now = Date.now(), quietMs = QUIET_MS): WatchdogSignal | null {
  const run = [...(projection.runs ?? [])]
    .reverse()
    .find((r) => ["running", "preparing", "starting", "waiting"].includes(String(r.status)));
  if (!run?.id) return null;
  const about = {
    runId: run.id,
    ...(run.startedAt || run.requestedAt ? { since: (run.startedAt || run.requestedAt)! } : {}),
  };
  const rows = projection.turnItems?.length
    ? projection.turnItems
    : (projection.visibleTurnItems ?? []).map((row) => row.item);
  const items = rows.filter((item) => item.runId === run.id).sort((a, b) => (a.ordinal ?? 0) - (b.ordinal ?? 0));
  const requests = projection.runtimeRequests ?? [];
  const cards = items.filter(
    (item) =>
      isCard(item) &&
      ["waiting", "running", "pending"].includes(item.status ?? "") &&
      (!item.requestId || !requests.some((request) => request.id === item.requestId && request.status !== "pending")),
  );
  if (cards.length) {
    if (
      cards.some((card) => {
        const since = time(card.startedAt) || time(card.updatedAt);
        return since > 0 && now - since >= 2 * 60 * 60_000;
      })
    )
      return { signal: "card", detail: "Waiting for an answer for over 2 hours", ...about };
    return null;
  }
  const tools = items.filter(isTool);
  if (tools.some(activeTool)) return null;
  const last = tools.at(-1);
  // A later message or card is progress, even if the last tools were repetitive.
  const progressAfterTools = last && items.some((item) => (item.ordinal ?? 0) > (last.ordinal ?? 0));
  if (!progressAfterTools && tools.length >= 5 && tools.slice(-5).every((item) => item.status === "failed"))
    return { signal: "failing", detail: "Several tool calls failed", ...about };
  if (!progressAfterTools && tools.length >= 6) {
    const recent = tools.slice(-6);
    const signature = (item: Item) => JSON.stringify([item.type, item.toolName ?? item.title, item.input, item.output]);
    if (
      recent.every(
        (item) =>
          item.status === "completed" &&
          (item.toolName || (item.title && item.title !== "Tool")) &&
          signature(item) === signature(recent[0]),
      )
    )
      return { signal: "looping", detail: "Repeated tool calls have the same result", ...about };
  }
  // A parent waiting on a delegated child that is still working is not idle.
  if (
    (projection.subagents ?? []).some(
      (agent) =>
        !agent.remoteChild?.stoppedThere &&
        ["running", "pending", "starting", "queued", "preparing", "waiting", "in_progress"].includes(
          String(agent.status),
        ),
    )
  )
    return null;
  const lastProgress = Math.max(
    time(run.startedAt) || time(run.requestedAt),
    ...items.map((item) => Math.max(time(item.updatedAt), time(item.completedAt), time(item.startedAt))),
  );
  if (lastProgress > 0 && now - lastProgress >= quietMs)
    return { signal: "quiet", detail: `No progress for over ${quietWords(quietMs)}`, ...about }; // The limit is configurable
  return null;
}
