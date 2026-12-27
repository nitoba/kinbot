// Unified SSE stream for gateway state changes (bots, rooms, machines).
import type { IncomingMessage, ServerResponse } from "node:http";

export type GatewayEventName =
  | "bots"
  | "rooms"
  | "machines"
  | "mcp"
  | "onboarding"
  | "needs-dismissed"
  | "routine-health"
  | "approval-rules"
  | "router"
  | "memory"
  | "to-read" // a routine's result to read on Home was added or read (to-read.mts, #292)
  | "reserve" // a conversation went to its reserve model or came back, or the owner changed the choices (reserve.mts, #423)
  | "dashboard" // a card was pinned, changed, refreshed or unpinned (dashboard.mts, #307)
  | "chat-titles" // a chat's name was given by its bot or by hand (chat-titles.mts, #293)
  | "organizations" // an organization was made, renamed, recoloured, deleted or chosen (organization-routes.mts, #306)
  | "call-approvals" // a call waits for a person, was answered, or was refused (call-approvals.mts, "Acesso fino")
  | "skill-offers" // a bot offers to learn something, or the owner answered (skill-offers.mts)
  | "tool-access" // a bot's levels changed (tool-access.mts)
  | "bot-pauses" // a bot was paused or is back, or what waited for it changed (bot-pause.mts)
  | "receipts" // what a bot did in its apps without asking grew or was undone (receipts.mts); says nothing of what
  | "helper-requests"; // a bot asked for a helper bot, or the owner answered (helper-requests.mts);  memory reviews (memory-review.mts, #66); Always allow and Never rules (approval-rules.mts); the first-run guide (onboarding.mts); failures dismissed from Needs you (needs-dismissed.mts); a routine's runs changed (routine-history.mts)

/** Whether an event is for a stream that may not see everything (an access key's). */
export type EventFilter = (event: GatewayEventName) => Promise<boolean>;

export function createEventStream({
  heartbeatMs = 25_000,
  onEmit,
}: {
  heartbeatMs?: number;
  /** Told of every event, with or without a page listening (#306: a change of bots places them in an organization). */
  onEmit?: (event: GatewayEventName) => void;
} = {}) {
  /** Each open stream, and (for one an access key opened) whether an event is for it. */
  const streams = new Map<ServerResponse, EventFilter | null>();
  const closers = new Map<ServerResponse, () => void>();

  function handle(req: IncomingMessage, res: ServerResponse, filter: EventFilter | null = null) {
    res.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-store, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no",
      "x-content-type-options": "nosniff",
    });
    res.write("retry: 3000\n\n");
    streams.set(res, filter);
    const beat = setInterval(() => {
      try {
        res.write(": keep-alive\n\n");
      } catch {
        /* stream closing */
      }
    }, heartbeatMs);
    beat.unref?.();
    const close = () => {
      clearInterval(beat);
      streams.delete(res);
      closers.delete(res);
    };
    req.on("close", close);
    res.on("error", close);
    closers.set(res, () => {
      close();
      try {
        res.end();
      } catch {
        /* already ended */
      }
    });
    res.write(`event: hello\ndata: ${JSON.stringify({ ok: true })}\n\n`);
  }

  function emit(event: GatewayEventName, data: unknown = {}) {
    onEmit?.(event);
    if (!streams.size) return;
    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const [res, filter] of streams) {
      const write = () => {
        try {
          if (streams.has(res)) res.write(payload);
        } catch {
          /* stream closing */
        }
      };
      if (!filter) write();
      else
        void filter(event)
          .then((wanted) => wanted && write())
          .catch(() => {}); // not known to be for it: not sent
    }
  }

  function closeAll() {
    for (const close of [...closers.values()]) close();
  }

  return {
    handle,
    emit,
    closeAll,
    clientCount: () => streams.size,
  };
}

export type EventStream = ReturnType<typeof createEventStream>;
