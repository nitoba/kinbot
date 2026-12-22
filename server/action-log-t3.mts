// What the server owner does straight through T3 (their page talks to it on T3's own socket, behind /t3/): the approvals they
// answer and the routines they make, change and delete. The T3 proxy hands each frame here; an entry is written only when T3
// says the request worked. Nothing of a frame is kept but the ids that name the thread, the request and the routine: the rest
// (a prompt, a title, a command) is never read into the log.

/** The requests of the page that change something the log records. */
export type RoutineRequest = {
  action: "upsert" | "delete" | "setEnabled";
  id: string | null;
  projectId: string | null;
  enabled: boolean | null;
  /** An edit of a routine there is (T3's `requireExisting`), not a new one. */
  existing: boolean;
};
export type ApprovalRequest = {
  threadId: string;
  requestId: string;
  decision: "accept" | "acceptForSession" | "acceptAlways" | "decline" | "cancel";
};

/**
 * Called when the page asks, before T3 has acted (what is being answered or deleted is still there to look at). Returns what
 * writes the entry, run only if T3 says it worked, or null for nothing to write.
 */
export type T3WatchHandlers = {
  routine: (request: RoutineRequest) => (() => void) | null;
  approval: (request: ApprovalRequest) => Promise<(() => void) | null>;
  /**
   * (custom roles) Whose a routine is after the owner's own page changed, deleted or started it (`routine-authors.mts`). It gets the
   * request as sent, to tell a new prompt from a new name, and keeps none of it.
   */
  ownerRoutine?: (
    action: "upsert" | "delete" | "runNow",
    id: string,
    asked: Readonly<Record<string, unknown>>,
  ) => (() => void) | null;
};

export type T3Watch = { fromPage(frame: string): void; fromT3(frame: string): void };

const MAX_PENDING = 100;
const DECISIONS = new Set(["accept", "acceptForSession", "acceptAlways", "decline", "cancel"]);
const ROUTINES: Record<string, RoutineRequest["action"]> = {
  "scheduledTasks.upsert": "upsert",
  "scheduledTasks.delete": "delete",
  "scheduledTasks.setEnabled": "setEnabled",
};

const messages = (frame: string): Record<string, any>[] => {
  try {
    const data: unknown = JSON.parse(frame);
    return (Array.isArray(data) ? data : [data]).filter(
      (one): one is Record<string, any> => Boolean(one) && typeof one === "object",
    );
  } catch {
    return [];
  }
};
const string = (value: unknown) => (typeof value === "string" && value ? value : null);

/** One connection's watch. */
export function createT3Watch(handlers: T3WatchHandlers, warn: (line: string) => void = console.warn): T3Watch {
  const pending = new Map<string, Promise<(() => void) | null>>();
  let warned = false;
  /** Past `MAX_PENDING` unanswered requests nothing more is watched on this connection: said once, so a gap is known. */
  const full = () => {
    if (pending.size < MAX_PENDING) return false;
    if (!warned) warn(`action-log: ${MAX_PENDING} requests wait on T3's answer; more on this connection go unrecorded`);
    warned = true;
    return true;
  };

  function intent(tag: string, payload: Record<string, any>): Promise<(() => void) | null> | null {
    const action = ROUTINES[tag];
    const id = string(payload.id);
    const owned = action ?? (tag === "scheduledTasks.runNow" ? "runNow" : undefined);
    const whose = id && owned && owned !== "setEnabled" ? (handlers.ownerRoutine?.(owned, id, payload) ?? null) : null;
    if (action) {
      const write = handlers.routine({
        action,
        id,
        projectId: string(payload.projectId),
        enabled: typeof payload.enabled === "boolean" ? payload.enabled : null,
        existing: payload.requireExisting === true,
      });
      return Promise.resolve(() => {
        whose?.();
        write?.();
      });
    }
    if (whose) return Promise.resolve(whose);
    if (tag !== "orchestration.dispatchCommand" || payload.type !== "runtime-request.respond") return null;
    const threadId = string(payload.threadId);
    const requestId = string(payload.requestId);
    // A question's answers are no approval.
    if (!threadId || !requestId || !DECISIONS.has(payload.decision)) return null;
    return handlers.approval({ threadId, requestId, decision: payload.decision });
  }

  return {
    fromPage(frame) {
      if (!frame.includes("scheduledTasks.") && !frame.includes("runtime-request.respond")) return;
      try {
        for (const message of messages(frame)) {
          // oxlint-disable-next-line no-underscore-dangle -- T3's own RPC envelope
          if (message._tag !== "Request" || !message.payload || full()) continue;
          const found = intent(String(message.tag), message.payload);
          if (found)
            pending.set(
              String(message.id),
              found.catch(() => null),
            );
        }
      } catch {
        /* the log never gets in the way of the page's request */
      }
    },
    fromT3(frame) {
      if (!pending.size || !frame.includes('"Exit"')) return;
      for (const message of messages(frame)) {
        // oxlint-disable-next-line no-underscore-dangle -- T3's own RPC envelope
        if (message._tag !== "Exit") continue;
        const found = pending.get(String(message.requestId));
        if (!found) continue;
        pending.delete(String(message.requestId));
        // oxlint-disable-next-line no-underscore-dangle -- T3's own RPC envelope
        if (message.exit?._tag === "Success") void found.then((write) => write?.()).catch(() => {});
      }
    },
  };
}
