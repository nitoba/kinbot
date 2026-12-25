// Machine, remote thread, T3 ThreadHandoff, Bot failover, and Kinbot cluster routes:
// /api/machines*, /api/thread-link, /api/handoff/*, /api/bots/:slug/(failover|snapshot), /api/cluster/*.
import { randomUUID } from "node:crypto";
import { PRODUCT_NAME } from "../../shared/brand.mts";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createRouter, type SendFn } from "./router.mts";
import type { EventStream } from "./events.mts";
import type { EnvironmentTarget } from "../environment-routes.mts";
import type { AuditInput } from "../db.mts";
import type { Machine } from "../machines.mts";
import type { HandoffService } from "../handoff.mts";
import { readMarks } from "../memory-sync-lines.mts";
import type { NodeSync } from "../node-sync.mts";
import type { T3StreamHandle } from "../t3-adapter.mts";
import { T3ToolError } from "../t3-mcp.mts";

/**
 * A thread id, as thread-meta reads it: a delegated task's id holds `%3A` as T3 wrote it (never an encoding of ours), so
 * `%` is part of the alphabet. A path carries the id encoded once by the page (`encodeURIComponent`).
 */
const THREAD_ID = /^[\w:%.-]{1,300}$/;
/** The id a path segment carries, decoded once; null when it isn't a thread id. */
export function threadIdFromPath(segment: string): string | null {
  try {
    const id = decodeURIComponent(segment);
    return THREAD_ID.test(id) ? id : null;
  } catch {
    return null;
  }
}

export function createMachineRoutes({
  machines,
  machineFor,
  readLinkedThread,
  streamLinkedThread,
  t3McpCall,
  resolveEnvironment,
  resolveThreadLink,
  handoff,
  failoverBot,
  snapshotBot,
  nodeSync,
  selfNodeInfo,
  recordAudit,
  events,
  send,
  readBody,
  requireJson,
  mask = { item: (value) => value, read: (value) => value },
}: {
  /** (#67) Masks a secret in the items of a linked thread (what a bot printed there): the stream and the read. The person's own messages keep their text. */
  mask?: { item: <T>(value: T) => T; read: <T>(value: T) => T };
  machines: {
    list: (opts?: { maxAge?: number }) => Promise<{ machines: Machine[]; linksSupported: boolean }>;
    pair: (environmentId: string, code: string, url?: string) => Promise<{ baseUrl: string } & Record<string, unknown>>;
    autoPair?: (environmentId: string) => Promise<{ environmentId: string; baseUrl: string }>;
    autoPairEligible?: () => Promise<Array<{ environmentId: string; baseUrl: string }>>;
    unpair: (environmentId: string) => Promise<unknown>;
  };
  machineFor: (environmentId: string) => Promise<Machine>;
  readLinkedThread: (environmentId: string, threadId: string, after: number | null) => Promise<unknown>;
  streamLinkedThread?: (
    environmentId: string,
    threadId: string,
    onItem: (item: unknown) => void,
  ) => Promise<T3StreamHandle | null>;
  t3McpCall: (tool: string, args: Record<string, unknown>) => Promise<unknown>;
  resolveEnvironment: (environmentId: string) => Promise<EnvironmentTarget>;
  resolveThreadLink: (ref: { environmentId: string; threadId: string }) => Promise<string>;
  handoff?: HandoffService;
  failoverBot?: (slug: string, input: { targetEnvironmentId?: string; userMessage?: string }) => Promise<unknown>;
  snapshotBot?: (slug: string) => Promise<unknown>;
  nodeSync?: NodeSync;
  recordAudit?: (entry: AuditInput) => void;
  selfNodeInfo?: () => Promise<{ id: string; label: string; url: string }>;
  events: EventStream;
  send: SendFn;
  readBody: (req: IncomingMessage, limit?: number) => Promise<any>;
  requireJson: (req: IncomingMessage) => void;
}) {
  const router = createRouter();

  router.get("/api/machines", async ({ res, url }) => {
    const { machines: list, linksSupported } = await machines.list({
      maxAge: url.searchParams.get("fresh") === "1" ? 0 : 15_000,
    });
    return send(res, 200, { machines: list, linksSupported }, { "cache-control": "no-store" });
  });

  router.post("/api/machines/auto-pair", async ({ res }) => {
    if (!machines.autoPairEligible) return send(res, 409, { error: "Automatic pairing is unavailable." });
    const paired = await machines.autoPairEligible();
    if (paired.length) events.emit("machines", { action: "paired" });
    return send(res, 200, { paired }, { "cache-control": "no-store" });
  });

  router.post(/^\/api\/machines\/([a-zA-Z0-9_-]{1,128})\/auto-pair$/, async ({ res, match }) => {
    if (!machines.autoPair) return send(res, 409, { error: "Automatic pairing is unavailable." });
    const paired = await machines.autoPair(match![1]);
    console.log(`machines: auto-paired ${match![1]} via T3 peer link at ${new URL(paired.baseUrl).host}`);
    events.emit("machines", { action: "paired", environmentId: match![1] });
    return send(res, 200, paired, { "cache-control": "no-store" });
  });

  router.post(/^\/api\/machines\/([a-zA-Z0-9_-]{1,128})\/pair$/, async ({ req, res, match }) => {
    requireJson(req);
    const body = await readBody(req, 8192);
    const paired = await machines.pair(
      match![1],
      body?.code,
      typeof body?.url === "string" && body.url ? body.url : undefined,
    );
    console.log(`machines: paired ${match![1]} directly at ${new URL(paired.baseUrl).host}`);
    events.emit("machines", { action: "paired", environmentId: match![1] });
    return send(res, 200, paired);
  });

  router.delete(/^\/api\/machines\/([a-zA-Z0-9_-]{1,128})\/pair$/, async ({ res, match }) => {
    const result = await machines.unpair(match![1]);
    events.emit("machines", { action: "unpaired", environmentId: match![1] });
    return send(res, 200, result);
  });

  // Live SSE stream for a linked thread via T3's native `peerLinks.subscribeThread` (`linkThreadStream`).
  router.get(
    /^\/api\/machines\/([a-zA-Z0-9_-]{1,128})\/threads\/([\w:%.-]{1,900})\/stream$/,
    async ({ req, res, match }) => {
      const [, environmentId, rawThreadId] = match!;
      const threadId = threadIdFromPath(rawThreadId);
      if (!threadId) return send(res, 400, { error: "Invalid thread id" });
      const machine = await machineFor(environmentId);
      if (machine.route === "none")
        return send(res, 409, { error: `The link to ${machine.label} has expired. Link it again in T3 Code.` });
      if (!streamLinkedThread)
        return send(res, 409, { error: "Live linked thread streaming is not available on this T3 Code." });
      let closed = false;
      let handle: T3StreamHandle | null = null;
      try {
        handle = await streamLinkedThread(environmentId, threadId, (item) => {
          if (!closed) res.write(`event: item\ndata: ${JSON.stringify(mask.item(item))}\n\n`);
        });
      } catch (error) {
        return send(res, machine.status === "online" ? 502 : 503, {
          error: (error as Error).message || "Couldn't open linked thread stream.",
        });
      }
      if (!handle) return send(res, 409, { error: "Live linked thread streaming is not supported by this T3 Code." });
      res.writeHead(200, {
        "content-type": "text/event-stream",
        "cache-control": "no-cache, no-transform",
        connection: "keep-alive",
        "x-accel-buffering": "no",
      });
      res.write(`event: hello\ndata: ${JSON.stringify({ environmentId, threadId, machine })}\n\n`);
      const heartbeat = setInterval(() => {
        if (!closed) res.write(": keepalive\n\n");
      }, 20_000);
      const cleanup = () => {
        if (closed) return;
        closed = true;
        clearInterval(heartbeat);
        try {
          handle?.cancel();
        } catch {}
      };
      req.on("close", cleanup);
      handle.done
        .then(() => {
          if (!closed) {
            res.write("event: end\ndata: {}\n\n");
            res.end();
            cleanup();
          }
        })
        .catch((error) => {
          if (!closed) {
            res.write(
              `event: error\ndata: ${JSON.stringify({ error: (error as Error)?.message ?? "Stream ended" })}\n\n`,
            );
            res.end();
            cleanup();
          }
        });
    },
  );

  router.any(
    /^\/api\/machines\/([a-zA-Z0-9_-]{1,128})\/threads\/([\w:%.-]{1,900})(\/messages)?$/,
    async ({ req, res, url, match }) => {
      const [, environmentId, rawThreadId, messages] = match!;
      const threadId = threadIdFromPath(rawThreadId);
      if (!threadId) return send(res, 400, { error: "Invalid thread id" });
      const machine = await machineFor(environmentId);
      if (machine.route === "none")
        return send(res, 409, { error: `The link to ${machine.label} has expired. Link it again in T3 Code.` });
      try {
        if (!messages && req.method === "GET") {
          const after = url.searchParams.get("after");
          return send(
            res,
            200,
            {
              machine,
              read: mask.read(
                await readLinkedThread(
                  environmentId,
                  threadId,
                  after !== null && /^\d{1,9}$/.test(after) ? Number(after) : null,
                ),
              ),
            },
            { "cache-control": "no-store" },
          );
        }
        if (messages && req.method === "POST") {
          requireJson(req);
          const text = String((await readBody(req, 256 * 1024))?.text ?? "").trim();
          if (!text) return send(res, 400, { error: "Write a message first" });
          return send(
            res,
            200,
            await t3McpCall("t3_thread_send", {
              environmentId,
              threadId,
              message: text,
              mode: "auto",
              clientRequestId: randomUUID(),
            }),
          );
        }
      } catch (error) {
        if (error instanceof T3ToolError)
          return send(res, machine.status === "online" ? error.status : 503, {
            error:
              machine.status === "online"
                ? error.message
                : `${machine.label} isn't reachable right now${machine.status === "asleep" ? " (it's asleep)" : ""}.`,
          });
        throw error;
      }
      return send(res, 405, { error: "method not allowed" });
    },
  );

  // ---------- Native T3 ThreadHandoff (move a thread or Bot across linked machines) ----------
  router.get("/api/handoff/options", async ({ res, url }) => {
    if (!handoff) return send(res, 200, { supported: false, options: [] }, { "cache-control": "no-store" });
    const threadId = url.searchParams.get("threadId") ?? "";
    const environmentId = url.searchParams.get("environmentId") || undefined;
    if (!THREAD_ID.test(threadId)) return send(res, 400, { error: "Invalid threadId" });
    return send(res, 200, await handoff.options({ environmentId, threadId }), { "cache-control": "no-store" });
  });

  router.post("/api/handoff/start", async ({ req, res }) => {
    if (!handoff) return send(res, 409, { error: "Thread handoff is not available." });
    requireJson(req);
    const body = await readBody(req, 16_384);
    const input = {
      sourceEnvironmentId: typeof body?.sourceEnvironmentId === "string" ? body.sourceEnvironmentId : undefined,
      threadId: String(body?.threadId ?? ""),
      targetEnvironmentId: String(body?.targetEnvironmentId ?? ""),
      projectId: typeof body?.projectId === "string" ? body.projectId : undefined,
      turnItemId: typeof body?.turnItemId === "string" ? body.turnItemId : undefined,
      botSlug: typeof body?.botSlug === "string" ? body.botSlug : undefined,
    };
    const result = await handoff.start(input);
    recordAudit?.({
      action: "handoff.start",
      botSlug: input.botSlug,
      threadId: input.threadId,
      target: input.targetEnvironmentId,
      details: { state: result.handoff.state },
    });
    if (result.bot) events.emit("bots", { action: "moved", slug: result.bot.slug });
    return send(res, 200, result, { "cache-control": "no-store" });
  });

  router.post("/api/handoff/cancel", async ({ req, res }) => {
    if (!handoff) return send(res, 409, { error: "Thread handoff is not available." });
    requireJson(req);
    const body = await readBody(req, 8192);
    return send(
      res,
      200,
      await handoff.cancel({
        environmentId: typeof body?.environmentId === "string" ? body.environmentId : undefined,
        threadId: String(body?.threadId ?? ""),
        turnItemId: typeof body?.turnItemId === "string" ? body.turnItemId : undefined,
      }),
    );
  });

  router.post("/api/handoff/adopt", async ({ req, res }) => {
    if (!handoff) return send(res, 409, { error: "Thread handoff is not available." });
    requireJson(req);
    const body = await readBody(req, 8192);
    return send(
      res,
      200,
      await handoff.adopt({
        environmentId: typeof body?.environmentId === "string" ? body.environmentId : undefined,
        threadId: String(body?.threadId ?? ""),
      }),
    );
  });

  // ---------- Unplanned Bot failover & portable context snapshot ----------
  router.post(/^\/api\/bots\/([a-z0-9][a-z0-9-]{0,62})\/failover$/, async ({ req, res, match }) => {
    if (!failoverBot) return send(res, 409, { error: "Bot failover is not configured." });
    requireJson(req);
    const body = await readBody(req, 65_536);
    const result = await failoverBot(match![1], {
      targetEnvironmentId: typeof body?.targetEnvironmentId === "string" ? body.targetEnvironmentId : undefined,
      userMessage: typeof body?.userMessage === "string" ? body.userMessage : undefined,
    });
    events.emit("bots", { action: "failover", slug: match![1] });
    return send(res, 200, result, { "cache-control": "no-store" });
  });

  router.post(/^\/api\/bots\/([a-z0-9][a-z0-9-]{0,62})\/snapshot$/, async ({ res, match }) => {
    if (!snapshotBot) return send(res, 409, { error: "Context snapshots are not configured." });
    return send(res, 200, await snapshotBot(match![1]), { "cache-control": "no-store" });
  });

  // ---------- Kinbot peer node cluster management ----------
  router.get("/api/cluster/status", async ({ res }) => {
    if (!nodeSync) return send(res, 200, { enabled: false, peers: [] }, { "cache-control": "no-store" });
    return send(res, 200, { enabled: true, ...(await nodeSync.status()) }, { "cache-control": "no-store" });
  });

  router.post("/api/cluster/join-code", async ({ res }) => {
    if (!nodeSync) return send(res, 409, { error: "Cluster sync is not enabled." });
    return send(res, 200, await nodeSync.createJoinCode(), { "cache-control": "no-store" });
  });

  router.post("/api/cluster/join", async ({ req, res }) => {
    if (!nodeSync || !selfNodeInfo) return send(res, 409, { error: "Cluster sync is not enabled." });
    requireJson(req);
    const body = await readBody(req, 8192);
    const self = await selfNodeInfo();
    const result = await nodeSync.joinPeer({
      peerUrl: String(body?.peerUrl ?? ""),
      code: String(body?.code ?? ""),
      self,
    });
    recordAudit?.({ action: "cluster.join", target: result.peer.id, details: { clusterId: result.clusterId } });
    events.emit("bots", { action: "synced" });
    events.emit("machines", { action: "cluster" });
    return send(res, 200, result, { "cache-control": "no-store" });
  });

  router.post("/api/cluster/sync", async ({ res }) => {
    if (!nodeSync) return send(res, 409, { error: "Cluster sync is not enabled." });
    const results = await nodeSync.syncAll();
    events.emit("bots", { action: "synced" });
    return send(res, 200, { results }, { "cache-control": "no-store" });
  });

  router.delete("/api/cluster/peers", async ({ req, res }) => {
    if (!nodeSync) return send(res, 409, { error: "Cluster sync is not enabled." });
    requireJson(req);
    const body = await readBody(req, 4096);
    return send(res, 200, await nodeSync.removePeer(String(body?.peer ?? "")));
  });

  router.get("/api/thread-link", async ({ res, url }) => {
    const environmentId = url.searchParams.get("environmentId") ?? "";
    const threadId = url.searchParams.get("threadId") ?? "";
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(environmentId) || !/^[\w:%.-]{1,1024}$/.test(threadId))
      return send(res, 400, { error: "Invalid thread reference" });
    // Machines the gateway can reach (paired, configured, or linked in T3) stay inside the app;
    // anything else keeps the existing T3 handoff.
    const reachable =
      url.searchParams.get("handoff") !== "t3" &&
      ((await resolveEnvironment(environmentId).then(
        () => true,
        () => false,
      )) ||
        (await machines.list().catch(() => null))?.machines.some(
          (machine) => machine.environmentId === environmentId && !machine.local && machine.route !== "none",
        ));
    if (reachable) {
      res.writeHead(302, {
        location: `/?environment=${encodeURIComponent(environmentId)}&thread=${encodeURIComponent(threadId)}`,
        "cache-control": "no-store",
      });
      return res.end();
    }
    const href = await resolveThreadLink({ environmentId, threadId });
    res.writeHead(302, { location: href, "cache-control": "no-store", "referrer-policy": "no-referrer" });
    return res.end();
  });

  return { handle: router.handle };
}

/**
 * Peer-to-peer cluster sync routes mounted before browser session auth.
 * Protected by either a one-time join code (`/api/cluster/redeem`) or the cluster bearer token
 * (`/api/cluster/manifest`, `/api/cluster/file`).
 */
export function createClusterPeerRoutes({
  nodeSync,
  recordAudit,
  selfLabel,
  onSynced,
  send,
  readBody,
  requireJson,
}: {
  nodeSync: NodeSync;
  recordAudit?: (entry: AuditInput) => void;
  selfLabel: () => Promise<{ id: string; label: string }>;
  onSynced?: (paths: string[]) => Promise<unknown> | unknown;
  send: SendFn;
  readBody: (req: IncomingMessage, limit?: number) => Promise<any>;
  requireJson: (req: IncomingMessage) => void;
}) {
  const router = createRouter();

  router.post("/api/cluster/redeem", async ({ req, res }) => {
    requireJson(req);
    const body = await readBody(req, 8192);
    const redeemed = await nodeSync.redeemJoinCode({
      code: String(body?.code ?? ""),
      id: String(body?.id ?? ""),
      label: String(body?.label ?? ""),
      url: String(body?.url ?? ""),
    });
    recordAudit?.({
      action: "cluster.join",
      target: String(body?.id || body?.label || "peer"),
      details: { clusterId: redeemed.clusterId },
    });
    const me = await selfLabel().catch(() => ({ id: "local", label: PRODUCT_NAME }));
    return send(res, 200, { ...redeemed, peerId: me.id, peerLabel: me.label }, { "cache-control": "no-store" });
  });

  router.get("/api/cluster/manifest", async ({ req, res, url }) => {
    if (!(await nodeSync.verifyBearer(req.headers.authorization)))
      return send(res, 401, { error: "invalid cluster token" });
    const bare = url.searchParams.get("bare") === "1";
    const [files, apart] = [await nodeSync.manifest({ bare }), await nodeSync.apartHere()];
    const more = apart.length ? { apart, offers: await nodeSync.offers() } : {};
    return send(
      res,
      200,
      { files, ...(bare ? { bare } : {}), ...more, ...(await nodeSync.memories()) },
      { "cache-control": "no-store" },
    );
  });

  router.get("/api/cluster/file", async ({ req, res, url }) => {
    if (!(await nodeSync.verifyBearer(req.headers.authorization)))
      return send(res, 401, { error: "invalid cluster token" });
    const rel = url.searchParams.get("path") ?? "";
    const file = await nodeSync.readSyncFile(rel, { bare: url.searchParams.get("bare") === "1" });
    if (!file) return send(res, 404, { error: "not found" });
    res.writeHead(200, {
      "content-type": "application/octet-stream",
      "x-sync-sha256": file.sha256,
      "x-sync-mtime": String(file.mtimeMs),
      "cache-control": "no-store",
    });
    res.end(file.bytes);
  });

  router.put("/api/cluster/file", async ({ req, res }) => {
    if (!(await nodeSync.verifyBearer(req.headers.authorization)))
      return send(res, 401, { error: "invalid cluster token" });
    requireJson(req);
    const body = await readBody(req, 15 * 1024 * 1024);
    const rel = String(body?.path ?? "");
    const mtimeMs = Number(body?.mtimeMs) || Date.now();
    const epoch = typeof body?.epoch === "number" ? body.epoch : undefined;
    const bytes = Buffer.from(String(body?.contentBase64 ?? ""), "base64");
    const applied = await nodeSync.applyIncomingFile(rel, bytes, mtimeMs, epoch, {
      first: body?.first === true,
      marks: readMarks(body?.marks),
    });
    if (applied) await onSynced?.([rel]);
    return send(res, 200, { applied }, { "cache-control": "no-store" });
  });

  return { handle: router.handle };
}
