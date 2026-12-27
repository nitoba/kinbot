// Unified gateway SSE client (/api/events) with automatic reconnect.
import { openEventSource } from "../lib/pageKey.ts";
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
  /** The first-run guide changed (on this device or another): its whole state. */
  onOnboarding?: (state: unknown) => void;
  /** a failure was dismissed from Needs you on this device or another: the whole list. */
  onNeedsDismissed?: (dismissed: unknown) => void;
  /** What a bot remembers changed: saved, waiting, kept, forgotten, edited (#66). */
  onMemory?: (event: unknown) => void;
  /** a bot's Always allow / Never rules changed, or the gateway answered a request with one (#62). */
  onApprovalRules?: () => void;
  /** (#125) The room router was set up, changed or removed (on this device or another): read it again. */
  onRouter?: () => void;
  /** a bot asked for a helper bot, or the owner answered (here or on another device). */
  onHelperRequests?: () => void;
  /** a routine's runs changed on the gateway (a run finished, a missed one was found): read the health dots again. */
  onRoutineHealth?: () => void;
  /** (#292) A routine's result to read on Home came, or was read here or on another device. */
  onToRead?: () => void;
  onReserve?: () => void;
  /** (#307) A dashboard card was pinned, changed, redrawn or unpinned. */
  onDashboard?: () => void;
  /** (#293) A chat's name was given by its bot or by hand: whose it is changed. */
  onChatTitles?: () => void;
  /** (#306) An organization was made, renamed, deleted or chosen (here or on another device). */
  onOrganizations?: () => void;
  /** The stream closed (the gateway ended it, or the connection broke): it is opened again, and the page may ask why. */
  onClosed?: () => void;
  /** ("Acesso fino") A call waits for a person, was answered, or was refused; or a bot's levels changed. */
  onCallApprovals?: () => void;
  onReceipts?: () => void;
  onSkillOffers?: () => void;
  onBotPauses?: () => void;
  onToolAccess?: (data?: { slug?: string }) => void;
};

export function startGatewayEvents(handlers: GatewayEventHandlers) {
  if (source || connect || typeof EventSource === "undefined") return;

  const open = () => {
    if (source || typeof EventSource === "undefined") return;
    if (typeof navigator !== "undefined" && navigator.onLine === false) return;
    const es = openEventSource("/api/events");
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
    es.addEventListener("onboarding", (event) => {
      try {
        handlers.onOnboarding?.(JSON.parse((event as MessageEvent).data));
      } catch {
        /* a bad frame says nothing */
      }
    });
    es.addEventListener("needs-dismissed", (event) => {
      try {
        handlers.onNeedsDismissed?.(JSON.parse((event as MessageEvent).data));
      } catch {
        /* a bad frame says nothing */
      }
    });
    es.addEventListener("approval-rules", () => handlers.onApprovalRules?.());
    es.addEventListener("skill-offers", () => handlers.onSkillOffers?.());
    es.addEventListener("bot-pauses", () => handlers.onBotPauses?.());
    es.addEventListener("call-approvals", () => handlers.onCallApprovals?.());
    es.addEventListener("receipts", () => handlers.onReceipts?.());
    es.addEventListener("tool-access", (event) => {
      try {
        handlers.onToolAccess?.(JSON.parse((event as MessageEvent).data));
      } catch {
        /* a bad frame says nothing */
      }
    });
    es.addEventListener("memory", (event) => {
      try {
        handlers.onMemory?.(JSON.parse((event as MessageEvent).data));
      } catch {
        /* a bad frame says nothing */
      }
    });
    es.addEventListener("router", () => handlers.onRouter?.());
    es.addEventListener("helper-requests", () => handlers.onHelperRequests?.());
    es.addEventListener("routine-health", () => handlers.onRoutineHealth?.());
    es.addEventListener("to-read", () => handlers.onToRead?.());
    es.addEventListener("reserve", () => handlers.onReserve?.());
    es.addEventListener("organizations", () => handlers.onOrganizations?.());
    es.addEventListener("dashboard", () => handlers.onDashboard?.());
    es.addEventListener("chat-titles", () => handlers.onChatTitles?.());
    es.onerror = () => {
      if (source !== es) return;
      es.close();
      source = null;
      handlers.onClosed?.();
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
