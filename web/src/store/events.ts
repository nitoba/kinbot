// Unified gateway SSE client (/api/events) with automatic reconnect.
let source: EventSource | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let backoffMs = 1_000;
let hadConnection = false;
let connect: (() => void) | null = null;

export type GatewayEventHandlers = {
  onBots: () => void;
  onRooms: () => void;
  onMachines: () => void;
  onMcp: () => void;
  onReconnect: () => void;
  /** fork: the first-run guide changed (on this device or another): its whole state. */
  onOnboarding?: (state: unknown) => void;
  /** fork: a failure was dismissed from Needs you on this device or another: the whole list. */
  onNeedsDismissed?: (dismissed: unknown) => void;
  /** fork: what a bot remembers changed: saved, waiting, kept, forgotten, edited (#66). */
  onMemory?: (event: unknown) => void;
  /** fork: a bot's Always allow / Never rules changed, or the gateway answered a request with one (#62). */
  onApprovalRules?: () => void;
  /** fork (#125): the room router was set up, changed or removed (on this device or another): read it again. */
  onRouter?: () => void;
  /** a bot asked for a helper bot, or the owner answered (here or on another device). */
  onHelperRequests?: () => void;
  /** fork: a routine's runs changed on the gateway (a run finished, a missed one was found): read the health dots again. */
  onRoutineHealth?: () => void;
};

export function startGatewayEvents(handlers: GatewayEventHandlers) {
  if (source || connect || typeof EventSource === "undefined") return;

  const open = () => {
    if (source || typeof EventSource === "undefined") return;
    if (typeof navigator !== "undefined" && navigator.onLine === false) return;
    const es = new EventSource("/api/events");
    source = es;

    es.addEventListener("hello", () => {
      backoffMs = 1_000;
      if (hadConnection) handlers.onReconnect();
      hadConnection = true;
    });
    es.addEventListener("bots", () => handlers.onBots());
    es.addEventListener("rooms", () => handlers.onRooms());
    es.addEventListener("machines", () => handlers.onMachines());
    es.addEventListener("mcp", () => handlers.onMcp());
    es.addEventListener("onboarding", (event) => { // fork
      try { handlers.onOnboarding?.(JSON.parse((event as MessageEvent).data)); } catch { /* a bad frame says nothing */ }
    });
    es.addEventListener("needs-dismissed", (event) => { // fork
      try { handlers.onNeedsDismissed?.(JSON.parse((event as MessageEvent).data)); } catch { /* a bad frame says nothing */ }
    });
    es.addEventListener("approval-rules", () => handlers.onApprovalRules?.()); // fork
    es.addEventListener("memory", (event) => { // fork (#66)
      try { handlers.onMemory?.(JSON.parse((event as MessageEvent).data)); } catch { /* a bad frame says nothing */ }
    });
    es.addEventListener("router", () => handlers.onRouter?.()); // fork (#125)
    es.addEventListener("helper-requests", () => handlers.onHelperRequests?.());
    es.addEventListener("routine-health", () => handlers.onRoutineHealth?.()); // fork
    es.onerror = () => {
      if (source !== es) return;
      es.close();
      source = null;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      const delay = backoffMs;
      backoffMs = Math.min(30_000, backoffMs * 2);
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        open();
      }, delay);
    };
  };

  connect = open;
  open();
}

/** Back online: a retry that fired while offline gave up, so reopen the stream now if it is closed. */
export function resumeGatewayEvents() {
  if (!connect || source) return;
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  backoffMs = 1_000;
  connect();
}

export function stopGatewayEvents() {
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  if (source) {
    source.close();
    source = null;
  }
  connect = null;
  hadConnection = false;
  backoffMs = 1_000;
}
