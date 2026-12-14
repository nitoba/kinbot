// The `browser` fixture scenario (#119): a fake T3 that gives Alpha a browser, and a fake stream server that talks T3's
// preview-stream protocol (frames paced by acks with the empty probe first, `viewport`, `control`, `pointer`, and the page's
// dialogs, downloads, pickers and menus). Nothing here is the owner's T3: no `preview_*` tool is called and no browser opens.
//   - Alpha's main chat has a run that is using the browser: navigate, snapshot (with element refs), clicks, typed text, scrolls,
//     and a click still running. The page is a generic invoice form (scripts/fixture-browser-page.png, and a phone-sized one).
//   - `preview.list`, `preview.open`, `preview.close`, `preview.clearProfile` and `subscribePreviewEvents` answer as T3 does.
//   - `/api/preview-stream/ws` is the stream. A connection with `interactive=false` can only watch (`canOperate: false`, as T3).
//   - `/fixture/browser` shows what the stream received and `/fixture/browser/state` (POST) drives it: who holds control, a
//     dialog, a download, a file picker, a select menu, a pointer move, a closed tab, a dropped link, a missing scope, a run that
//     ends. It is how a test or a screenshot reaches every state of the sheet.
import { readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Duplex } from "node:stream";
import { createRequire } from "node:module";
import type { FixtureItem, FixtureModel, FixtureRun, FixtureThread } from "./fixture-scenarios.mts";

const require = createRequire(new URL("../server/package.json", import.meta.url));
const { WebSocketServer } = require("ws");

export const BROWSER_SCENARIO = "browser";
export const BROWSER_THREAD = "thread-alpha";
export const BROWSER_RUN = "run-browser-1";
export const BROWSER_TOKEN = "fixture-only";
const PAGE = readFileSync(new URL("./fixture-browser-page.png", import.meta.url));
const PHONE = readFileSync(new URL("./fixture-browser-phone.png", import.meta.url));
const ago = (seconds: number) => new Date(Date.now() - seconds * 1000).toISOString();

type Session = { threadId: string; tabId: string; runtime: "server"; profileId: string; url: string; title: string };
type Json = Record<string, any>;
type Conn = {
  id: number;
  ws: any;
  url: URL;
  interactive: boolean;
  paused: boolean;
  portrait: boolean;
  inFlight: number;
  sent: boolean;
  received: Json[];
  acks: number;
  pointerSequence: number;
};

/** The page's own text, in the Bot's snapshot: the names the timeline reads (`button "Emitir nota" [ref=e12]`). */
const TREE = [
  "- banner",
  '  - heading "Emissor Nacional · NFS-e" [ref=e1]',
  '  - link "Nova NFS-e" [ref=e3]',
  "- main",
  '  - textbox "Tomador (CNPJ)" [ref=e5]',
  '  - textbox "Serviço" [ref=e6]',
  '  - textbox "Valor (R$)" [ref=e7]',
  '  - button "Emitir nota" [ref=e12]',
].join("\n");

export function seedBrowser({
  threads,
  items,
  runs,
  model,
}: {
  threads: FixtureThread[];
  items: Map<string, FixtureItem[]>;
  runs: Map<string, FixtureRun[]>;
  model: FixtureModel;
}) {
  const alpha = threads.find((thread) => thread.id === BROWSER_THREAD)!;
  const list = items.get(alpha.id)!;
  // Alpha's conversation is this run alone, so the board's picture is the whole screen.
  list.length = 0;
  let ordinal = 0;
  const add = (type: string, secondsAgo: number, extra: Partial<FixtureItem>) => {
    ordinal += 1;
    const at = ago(secondsAgo);
    list.push({
      id: `${alpha.id}-${ordinal}`,
      threadId: alpha.id,
      ordinal,
      type,
      runId: BROWSER_RUN,
      status: "completed",
      title: null,
      startedAt: at,
      completedAt: at,
      updatedAt: at,
      parentItemId: null,
      ...extra,
    } as FixtureItem);
  };
  const tool = (name: string, input: Json, secondsAgo: number, extra: Partial<FixtureItem> = {}) =>
    add("dynamic_tool", secondsAgo, { toolName: `mcp__t3-code__preview_${name}`, input, ...extra });
  add("user_message", 70, {
    messageId: "browser-user",
    createdBy: "user",
    creationSource: "web",
    attachments: [],
    text: "Issue the March invoice for the sample institute on the NFS-e site, same as last month.",
  });
  add("command_execution", 64, { title: "Read last month’s invoice", input: "cat notes/invoices.md" });
  tool("navigate", { url: "https://www.nfse.gov.br/EmissorNacional" }, 56, {
    output: { toolIcon: { _tag: "website", pageUrl: "https://www.nfse.gov.br/EmissorNacional" } },
  });
  tool("snapshot", {}, 50, { output: { accessibilityTree: TREE } });
  tool("act", { action: "click", locator: "aria-ref=e3" }, 44);
  tool("navigate", { url: "https://www.nfse.gov.br/EmissorNacional/Notas/Emitir" }, 38, {
    output: { toolIcon: { _tag: "website", pageUrl: "https://www.nfse.gov.br/EmissorNacional/Notas/Emitir" } },
  });
  tool("act", { action: "type", locator: "aria-ref=e5", text: "12.345.678/0001-90 (a made-up number)" }, 30);
  tool("act", { action: "scroll", deltaY: 300 }, 24);
  tool("act", { action: "scroll", deltaY: 300 }, 20);
  tool("act", { action: "type", locator: "aria-ref=e7", text: "12.500,00" }, 12);
  tool("act", { action: "click", locator: "aria-ref=e12" }, 3, { status: "running", completedAt: null });
  Object.assign(alpha, {
    status: "running",
    activityRunStatus: "running",
    activeRunId: BROWSER_RUN,
    latestRunId: BROWSER_RUN,
    latestRunCompletedAt: null,
    latestRunStartedAt: ago(70),
  });
  runs.get(alpha.id)!.push({
    id: BROWSER_RUN,
    threadId: alpha.id,
    ordinal: 1,
    status: "running",
    requestedAt: ago(70),
    startedAt: ago(70),
    completedAt: null,
    modelSelection: model,
    userMessageId: "browser-user",
  });
  return { threadId: alpha.id };
}

export function createBrowserFixture({
  publish,
  threads,
  runs,
  items,
}: {
  /** Tell every subscribed page the threads changed. */
  publish: () => void;
  threads: FixtureThread[];
  runs: Map<string, FixtureRun[]>;
  items: Map<string, FixtureItem[]>;
}) {
  const serverEpoch = "fixture-epoch";
  let revision = 1;
  let operate = true; // does the token carry preview:operate?
  let holder: number | null = null; // the connection that has control
  let agentHolds = true;
  let mute = false; // no picture is sent (a slow first frame)
  // T3 Code's desktop app draws the tabs in its window, which is off screen: T3 doesn't say `headless`, and no picture comes.
  let inT3Window = false;
  let reject = false; // every new stream is closed at once (a browser that can't be reached)
  let nextConn = 1;
  const sessions: Session[] = [
    {
      threadId: BROWSER_THREAD,
      tabId: "tab-1",
      runtime: "server",
      profileId: "default",
      url: "https://www.nfse.gov.br/EmissorNacional/Notas/Emitir",
      title: "Emissor Nacional",
    },
    {
      threadId: BROWSER_THREAD,
      tabId: "tab-2",
      runtime: "server",
      profileId: "default",
      url: "https://mail.example.test/inbox",
      title: "Inbox · Gmail",
    },
  ];
  const conns = new Set<Conn>();
  const log: Json[] = []; // what streams received, for a test
  const cleared: string[] = [];
  const watchers = new Set<(event: Json) => void>();
  const wss = new WebSocketServer({ noServer: true });

  const snapshot = (session: Session) => ({
    threadId: session.threadId,
    tabId: session.tabId,
    runtime: session.runtime,
    profileId: session.profileId,
    ...(inT3Window ? {} : { headless: true }),
    navStatus: { _tag: "Success", url: session.url, title: session.title },
  });
  const emit = (type: string, session: Session) => {
    revision += 1;
    for (const watch of watchers)
      watch({
        type,
        serverEpoch,
        revision,
        threadId: session.threadId,
        tabId: session.tabId,
        createdAt: new Date().toISOString(),
        ...(type === "closed" ? {} : { snapshot: snapshot(session) }),
      });
  };

  const controllerFor = (conn: Conn) =>
    holder === conn.id ? "you" : holder !== null ? "another-viewer" : agentHolds ? "agent" : "unclaimed";
  const control = (conn: Conn, dialog: Json | null = null) => ({
    type: "control",
    canOperate: conn.interactive && operate,
    controller: controllerFor(conn),
    generation: 1,
    dialog,
  });
  const sendJson = (conn: Conn, value: Json) => {
    if (conn.ws.readyState === 1) conn.ws.send(JSON.stringify(value));
  };
  const broadcastControl = () => {
    for (const conn of conns) sendJson(conn, control(conn, dialog));
  };
  let dialog: Json | null = null;

  /** T3 sends an empty message before a frame, to time the link, and nothing more until every binary message is acked. */
  const sendFrame = (conn: Conn) => {
    if (mute || conn.paused || conn.inFlight > 0 || conn.ws.readyState !== 1) return;
    conn.inFlight = 2;
    conn.ws.send(Buffer.alloc(0), { binary: true });
    conn.ws.send(conn.portrait ? PHONE : PAGE, { binary: true });
  };
  const viewport = (conn: Conn) =>
    sendJson(
      conn,
      conn.portrait ? { type: "viewport", width: 390, height: 844 } : { type: "viewport", width: 1280, height: 800 },
    );
  const buttonAt = (conn: Conn) => (conn.portrait ? { x: 326, y: 329 } : { x: 1204, y: 329 });
  /** The Bot clicks: T3 moves the cursor, waits 160 ms, then clicks. */
  const agentClick = (conn: Conn) => {
    if (!agentHolds || holder !== null || conn.paused) return;
    const at = buttonAt(conn);
    conn.pointerSequence += 1;
    sendJson(conn, { type: "pointer", phase: "move", ...at, sequence: conn.pointerSequence });
    setTimeout(() => {
      conn.pointerSequence += 1;
      sendJson(conn, { type: "pointer", phase: "click", ...at, sequence: conn.pointerSequence });
    }, 160);
  };

  function upgrade(req: IncomingMessage, socket: Duplex, head: Buffer) {
    const url = new URL(req.url!, "http://127.0.0.1");
    const threadId = url.searchParams.get("threadId") ?? "",
      tabId = url.searchParams.get("tabId") ?? "";
    if (req.headers.authorization !== `Bearer ${BROWSER_TOKEN}`) {
      socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
      return socket.destroy();
    }
    if (!threadId || !tabId) {
      socket.write("HTTP/1.1 404 Not Found\r\n\r\n");
      return socket.destroy();
    }
    wss.handleUpgrade(req, socket, head, (ws: any) => {
      const session = sessions.find((entry) => entry.threadId === threadId && entry.tabId === tabId);
      if (!session) return ws.close(4404, "tab closed");
      if (reject) return ws.close(1011, "fixture: unreachable");
      const height = Number(url.searchParams.get("maxHeight")),
        width = Number(url.searchParams.get("maxWidth"));
      const conn: Conn = {
        id: nextConn++,
        ws,
        url,
        interactive: url.searchParams.get("interactive") !== "false",
        paused: url.searchParams.get("paused") === "true",
        portrait: height > width * 1.15,
        inFlight: 0,
        sent: false,
        received: [],
        acks: 0,
        pointerSequence: 0,
      };
      conns.add(conn);
      log.push({ event: "open", id: conn.id, query: Object.fromEntries(url.searchParams), authorized: true });
      viewport(conn);
      sendJson(conn, control(conn, dialog));
      sendFrame(conn);
      const settle = setTimeout(() => agentClick(conn), 350);
      const again = setInterval(() => agentClick(conn), 6000);
      ws.on("message", (raw: Buffer, isBinary: boolean) => {
        if (isBinary) return;
        let message: Json;
        try {
          message = JSON.parse(raw.toString());
        } catch {
          return;
        }
        if (message.type === "ack") {
          conn.acks += 1;
          conn.inFlight = Math.max(0, conn.inFlight - 1);
          if (conn.inFlight === 0) setTimeout(() => sendFrame(conn), 400);
          return;
        }
        // What a person typed is a count in the log too.
        log.push({
          event: "message",
          id: conn.id,
          ...(message.type === "text" ? { type: "text", length: String(message.text).length } : message),
        });
        conn.received.push(message);
        if (message.type === "pause") conn.paused = true;
        else if (message.type === "resume") {
          conn.paused = false;
          sendFrame(conn);
        } else if (message.type === "takeControl" && conn.interactive && operate && holder === null) {
          holder = conn.id;
          broadcastControl();
        } else if (message.type === "releaseControl" && holder === conn.id) {
          holder = null;
          broadcastControl();
        } else if (message.type === "navigate" && holder === conn.id) {
          session.url = String(message.url);
          session.title = new URL(session.url).hostname;
          emit("navigated", session);
        } else if (message.type === "resize" && holder === conn.id) {
          conn.portrait = Number(message.height) > Number(message.width) * 1.15;
          viewport(conn);
          conn.inFlight = 0;
          sendFrame(conn);
        } else if (message.type === "probe")
          sendJson(conn, { type: "probe", x: message.x, y: message.y, editable: true });
        else if (message.type === "dialog" && holder === conn.id) {
          dialog = null;
          broadcastControl();
        }
      });
      ws.on("close", () => {
        clearTimeout(settle);
        clearInterval(again);
        conns.delete(conn);
        if (holder === conn.id) {
          holder = null;
          broadcastControl();
        }
        log.push({ event: "close", id: conn.id });
      });
    });
  }

  /** The RPCs a page uses to list, open and close tabs, and watch them. */
  function handle(
    tag: string,
    payload: Json,
    ctx: {
      exit: (value: unknown) => void;
      fail: (message: string) => void;
      chunk: (value: unknown) => void;
      hold: (close: () => void) => void;
    },
  ): boolean {
    if (tag === "preview.list") {
      ctx.exit({
        serverEpoch,
        revision,
        sessions: sessions.filter((entry) => entry.threadId === payload.threadId).map(snapshot),
      });
      return true;
    }
    if (tag === "preview.open") {
      const session: Session = {
        threadId: payload.threadId,
        tabId: `tab-${sessions.length + 1}-${revision}`,
        runtime: "server",
        profileId: payload.profileId ?? "default",
        url: "about:blank",
        title: "New tab",
      };
      sessions.push(session);
      emit("opened", session);
      ctx.exit(snapshot(session));
      return true;
    }
    if (tag === "preview.close") {
      const at = sessions.findIndex((entry) => entry.threadId === payload.threadId && entry.tabId === payload.tabId);
      if (at >= 0) {
        const [gone] = sessions.splice(at, 1);
        emit("closed", gone!);
        for (const conn of conns)
          if (conn.url.searchParams.get("tabId") === payload.tabId) conn.ws.close(4404, "tab closed");
      }
      ctx.exit(null);
      return true;
    }
    if (tag === "preview.clearProfile") {
      cleared.push(String(payload.profileId));
      ctx.exit(null);
      return true;
    }
    if (tag === "subscribePreviewEvents") {
      const watch = (event: Json) => ctx.chunk(event);
      watchers.add(watch);
      ctx.hold(() => watchers.delete(watch));
      return true;
    }
    return false;
  }

  /** Drive the stream and the run from a test or a screenshot. */
  function drive(op: Json) {
    switch (op.op) {
      case "holder":
        holder = op.holder === "other" ? -1 : null;
        agentHolds = op.holder !== "none";
        broadcastControl();
        break;
      case "mute":
        mute = op.on !== false;
        if (!mute) for (const conn of conns) sendFrame(conn);
        break;
      case "reject":
        reject = op.on !== false;
        break;
      case "t3Window":
        inT3Window = mute = op.on !== false;
        for (const session of sessions) emit("resized", session);
        if (!mute) for (const conn of conns) sendFrame(conn);
        break;
      case "scope":
        operate = op.operate !== false;
        broadcastControl();
        break;
      case "dialog":
        dialog = op.dialog ?? null;
        broadcastControl();
        break;
      case "send":
        for (const conn of conns) sendJson(conn, op.message);
        break;
      case "pointer":
        for (const conn of conns) {
          conn.pointerSequence += 1;
          sendJson(conn, {
            type: "pointer",
            phase: op.phase ?? "move",
            x: op.x,
            y: op.y,
            sequence: conn.pointerSequence,
          });
        }
        break;
      case "close":
        for (const conn of conns) conn.ws.close(op.code ?? 1012, op.reason ?? "");
        break;
      case "closeTab": {
        const at = sessions.findIndex((entry) => entry.tabId === (op.tabId ?? "tab-1"));
        if (at >= 0) {
          const [gone] = sessions.splice(at, 1);
          emit("closed", gone!);
          for (const conn of conns) conn.ws.close(4404, "tab closed");
        }
        break;
      }
      case "refuse":
        for (const conn of conns) conn.ws.close(4403, "refused");
        break;
      case "endRun": {
        const now = ago(0);
        for (const run of runs.get(BROWSER_THREAD) ?? [])
          if (run.id === BROWSER_RUN) Object.assign(run, { status: "completed", completedAt: now });
        for (const item of items.get(BROWSER_THREAD) ?? [])
          if (item.runId === BROWSER_RUN && item.status === "running")
            Object.assign(item, { status: "completed", completedAt: now, updatedAt: now });
        const thread = threads.find((entry) => entry.id === BROWSER_THREAD);
        if (thread)
          Object.assign(thread, {
            status: "idle",
            activityRunStatus: null,
            activeRunId: null,
            latestRunCompletedAt: now,
          });
        agentHolds = false;
        broadcastControl();
        publish();
        break;
      }
      case "act": {
        // The Bot does one more thing: the running call (if any) finishes, and a new one starts.
        const list = items.get(BROWSER_THREAD)!;
        const now = ago(0);
        for (const item of list)
          if (item.runId === BROWSER_RUN && item.status === "running")
            Object.assign(item, { status: "completed", completedAt: now, updatedAt: now });
        list.push({
          id: `${BROWSER_THREAD}-act-${list.length}`,
          threadId: BROWSER_THREAD,
          ordinal: Math.max(...list.map((item) => item.ordinal)) + 1,
          type: "dynamic_tool",
          runId: BROWSER_RUN,
          status: "running",
          title: null,
          startedAt: now,
          completedAt: null,
          updatedAt: now,
          parentItemId: null,
          toolName: "mcp__t3-code__preview_act",
          input: op.input ?? { action: "scroll", deltaY: 300 },
        } as FixtureItem);
        publish();
        break;
      }
      case "recording": {
        const at = ago(op.secondsAgo ?? 102);
        const list = items.get(BROWSER_THREAD)!;
        list.push({
          id: `${BROWSER_THREAD}-rec-${list.length}`,
          threadId: BROWSER_THREAD,
          ordinal: Math.max(...list.map((item) => item.ordinal)) + 1,
          type: "dynamic_tool",
          runId: BROWSER_RUN,
          status: "completed",
          title: null,
          startedAt: at,
          completedAt: at,
          updatedAt: at,
          parentItemId: null,
          toolName: "mcp__t3-code__preview_recording_start",
          input: {},
        } as FixtureItem);
        publish();
        break;
      }
    }
  }

  /** The stream's HTTP side (a download, an upload) and the fixture's own routes. */
  function http(req: IncomingMessage, res: ServerResponse, url: URL, body: () => Promise<string>): boolean {
    const json = (status: number, value: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(value));
    };
    if (url.pathname === "/fixture/browser" && req.method === "GET") {
      json(200, {
        log,
        cleared,
        sessions: sessions.map((entry) => ({ tabId: entry.tabId, url: entry.url })),
        holder,
        operate,
      });
      return true;
    }
    if (url.pathname === "/fixture/browser/state" && req.method === "POST") {
      void body().then((text) => {
        drive(JSON.parse(text));
        json(200, { ok: true });
      });
      return true;
    }
    if (url.pathname === "/api/preview-stream/download" && req.method === "GET") {
      res.writeHead(200, {
        "content-type": "application/pdf",
        "content-disposition": 'attachment; filename="nfse-2026-031.pdf"',
      });
      res.end("%PDF-1.4 fixture");
      return true;
    }
    if (url.pathname === "/api/preview-stream/upload" && req.method === "POST") {
      void body().then((text) => {
        log.push({ event: "upload", bytes: text.length });
        json(200, { ok: true });
      });
      return true;
    }
    return false;
  }

  return {
    upgrade,
    handle,
    http,
    drive,
    close: () => {
      for (const conn of conns) conn.ws.terminate();
      wss.close();
    },
  };
}
