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
    return (
      !!message && typeof message === "object" && READ_ONLY_MESSAGES.has(String((message as { type?: unknown }).type))
    );
  } catch {
    return false;
  }
}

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

/** Close the page's socket with a code the page maps to a state. */
export function refuse(client: Pick<WebSocket, "close">, verdict: Extract<PreviewVerdict, { ok: false }>) {
  try {
    client.close(verdict.code, verdict.reason);
  } catch {
    /* already gone */
  }
}
