// fork: the gateway's rules for T3's browser stream (#119). The stream is a screen share of a Bot's browser, so the
// gateway does not forward a request as the page wrote it:
//  - only a Bot's own thread and a tab that thread has open: the thread must belong to a Bot of this Kinbot, and its
//    `preview.list` must name the tab;
//  - a view is read-only. Only the control route (`/api/preview-stream/control/ws`, which the page opens after "Take
//    control") reaches T3 with `interactive=true`; every other route is `interactive=false` and may send nothing but the
//    link's own `ack`, `pause` and `resume`;
//  - quality is capped per use (a thumbnail, a view, a person in control), whatever the page asks for;
//  - nothing else of the query goes on: T3 reads only what is named here.
import type { WebSocket } from "ws";

export const PREVIEW_STREAM_PATH = "/api/preview-stream/ws";
/** The route a page opens to operate a tab: the only one that reaches T3 with `interactive=true`. */
export const PREVIEW_CONTROL_PATH = "/api/preview-stream/control/ws";

export type PreviewUse = "thumb" | "view" | "control";
type Cap = { width: number; height: number; quality: number };
/** What a use may ask for: `quality` is also what it gets when it says nothing. T3's own defaults are 1280×800 at 70. */
export const PREVIEW_CAPS: Record<PreviewUse, Cap> = {
  thumb: { width: 480, height: 300, quality: 40 },
  view: { width: 1920, height: 1200, quality: 70 },
  control: { width: 1920, height: 1200, quality: 80 },
};
const FLOOR = { width: 160, height: 100, quality: 10 };

const id = (value: string | null) =>
  value && value.length <= 200 && ![...value].some((char) => char <= " ") ? value : null;
const clamp = (value: string | null, floor: number, cap: number) => {
  const number = value === null ? NaN : Number(value);
  return Number.isFinite(number) ? Math.min(cap, Math.max(floor, Math.round(number))) : cap;
};

export type PreviewRequest = { threadId: string; tabId: string; use: PreviewUse; query: URLSearchParams };

/** The query T3 receives for what the page asked, or null when the request names no thread or tab. */
export function previewRequest(search: URLSearchParams, control: boolean): PreviewRequest | null {
  const threadId = id(search.get("threadId"));
  const tabId = id(search.get("tabId"));
  if (!threadId || !tabId) return null;
  const asked = search.get("use");
  const use: PreviewUse = control ? "control" : asked === "thumb" ? "thumb" : "view";
  const cap = PREVIEW_CAPS[use];
  const query = new URLSearchParams({
    threadId,
    tabId,
    maxWidth: String(clamp(search.get("maxWidth"), FLOOR.width, cap.width)),
    maxHeight: String(clamp(search.get("maxHeight"), FLOOR.height, cap.height)),
    quality: String(clamp(search.get("quality"), FLOOR.quality, cap.quality)),
    interactive: String(use === "control"),
  });
  if (search.get("paused") === "true") query.set("paused", "true");
  return { threadId, tabId, use, query };
}

/**
 * The ids of the requests in a chat-socket frame that ask T3 to `preview.clearProfile`, or null when none does. The frame is
 * parsed, never searched for the name: a JSON escape (`"preview\u002eclearProfile"`) spells it differently, and T3 also takes a
 * batch, an array of requests. A frame that is not JSON is none of this (T3 would refuse it), so it passes unchanged.
 */
export function clearProfileRequests(frame: string): unknown[] | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(frame);
  } catch {
    return null;
  }
  const hits = (Array.isArray(parsed) ? parsed : [parsed]).filter(
    (item): item is { tag: string; id?: unknown } =>
      !!item && typeof item === "object" && (item as { tag?: unknown }).tag === "preview.clearProfile",
  );
  return hits.length ? hits.map((item) => item.id) : null;
}

/** What a page may send up a read-only stream: the link's own acks and the pause that saves data. */
const READ_ONLY_MESSAGES = new Set(["ack", "pause", "resume"]);
export function mayForward(use: PreviewUse, data: string | Buffer | ArrayBuffer | Buffer[], binary: boolean): boolean {
  if (use === "control") return true;
  if (binary) return false;
  try {
    const message: unknown = JSON.parse(
      Buffer.isBuffer(data)
        ? data.toString()
        : typeof data === "string"
          ? data
          : Buffer.concat(Array.isArray(data) ? data : [Buffer.from(data)]).toString(),
    );
    const type = message && typeof message === "object" ? (message as { type?: unknown }).type : undefined;
    return typeof type === "string" && READ_ONLY_MESSAGES.has(type);
  } catch {
    return false;
  }
}

/**
 * What a path under /api/preview-stream may be. The stream's own HTTP routes are exactly two, and nothing else of that name is
 * served: not `//`, not `./`, not a percent-encoded or differently-cased spelling, not a trailing slash. Returns "gate" for the
 * two, "deny" for any other spelling or path that decodes to something under the stream, and null for a path that is not the
 * stream's at all. T3 may decode more than this does, so a doubtful path is never forwarded.
 */
export function previewHttpRoute(rawPath: string): "gate" | "deny" | null {
  if (rawPath === "/api/preview-stream/download" || rawPath === "/api/preview-stream/upload") return "gate";
  let decoded = rawPath;
  try {
    for (let pass = 0; pass < 3; pass++) decoded = decodeURIComponent(decoded);
  } catch {
    return /preview|stream/i.test(rawPath) ? "deny" : null;
  }
  const flat = decoded.replace(/\\/g, "/").replace(/\/+/g, "/");
  return /preview[-_ ]?stream/i.test(flat) || /preview[-_ ]?stream/i.test(rawPath) ? "deny" : null;
}

/**
 * Who is watching which tab, and who holds control there. A tab has at most `max` viewers (a screen share is not for a crowd:
 * each one is an encode on the host), and an upload is taken only while a control stream says "you".
 */
export function createStreamRegistry(max = 4) {
  const viewers = new Map<string, Set<number>>();
  /** Who holds control of a tab: each control stream that T3 told "you", with the session that opened it. */
  const holders = new Map<string, Map<number, string>>();
  let next = 0;
  return {
    max,
    /** A slot for a new viewer, or null when the tab is full. */
    open(key: string): number | null {
      const set = viewers.get(key) ?? new Set<number>();
      if (set.size >= max) return null;
      const slot = ++next;
      set.add(slot);
      viewers.set(key, set);
      return slot;
    },
    close(key: string, viewer: number) {
      viewers.get(key)?.delete(viewer);
      if (viewers.get(key)?.size === 0) viewers.delete(key);
      this.release(key, viewer);
    },
    hold(key: string, viewer: number, session = "") {
      holders.set(key, (holders.get(key) ?? new Map<number, string>()).set(viewer, session));
    },
    release(key: string, viewer: number) {
      holders.get(key)?.delete(viewer);
      if (holders.get(key)?.size === 0) holders.delete(key);
    },
    held: (key: string) => (holders.get(key)?.size ?? 0) > 0,
    /** Whether this session's own control stream holds the tab: another session's does not give it the right. */
    heldBy: (key: string, session: string) => [...(holders.get(key)?.values() ?? [])].includes(session),
    count: (key: string) => viewers.get(key)?.size ?? 0,
  };
}
export type StreamRegistry = ReturnType<typeof createStreamRegistry>;
export const streamKey = (environment: string, request: Pick<PreviewRequest, "threadId" | "tabId">) =>
  JSON.stringify([environment, request.threadId, request.tabId]);
/** A viewer is refused when its tab is full: the page treats it as a connection that can't watch. */
export const CLOSE_BUSY = 4429;

export type PreviewVerdict = { ok: true } | { ok: false; code: 4403 | 4404; reason: string };

/** Close codes the page already understands: 4403 "this connection cannot watch", 4404 "this page was closed". */
export function createPreviewGate({
  ownsThread,
  serverTabs,
}: {
  /** Whether the thread belongs to a Bot of this Kinbot, on that environment (null: this machine). */
  ownsThread: (environmentId: string | null, threadId: string) => Promise<boolean>;
  /** The ids of the tabs the thread has open in T3's own browser. */
  serverTabs: (environmentId: string | null, threadId: string) => Promise<string[]>;
}) {
  return async function check(
    environmentId: string | null,
    request: Pick<PreviewRequest, "threadId" | "tabId">,
  ): Promise<PreviewVerdict> {
    let owned = false;
    try {
      owned = await ownsThread(environmentId, request.threadId);
    } catch {
      /* an unknown thread is refused below */
    }
    if (!owned) return { ok: false, code: 4403, reason: "That thread isn't one of your Bots'." };
    let tabs: string[] = [];
    try {
      tabs = await serverTabs(environmentId, request.threadId);
    } catch {
      /* no list, no tab */
    }
    if (!tabs.includes(request.tabId)) return { ok: false, code: 4404, reason: "That browser tab isn't open." };
    return { ok: true };
  };
}
export type PreviewGate = ReturnType<typeof createPreviewGate>;
/** How often an open stream is checked again: a thread that stops being a Bot's, or a tab that closed, ends the share. */
export const RECHECK_MS = 30_000;

/** Close the page's socket with a code the page maps to a state. */
export function refuse(client: Pick<WebSocket, "close">, verdict: Extract<PreviewVerdict, { ok: false }>) {
  try {
    client.close(verdict.code, verdict.reason);
  } catch {
    /* already gone */
  }
}
