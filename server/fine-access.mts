// "Acesso fino" (DESIGN.md, 2026-12-21) put together for the gateway: the levels (tool-access.mts), where they are enforced
// (tool-gate.mts), the approvals the gateway holds (call-approvals.mts), who may answer them, their pushes and the action log.
import path from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createCallApprovalRoutes, createCallApprovals, type CallRequest } from "./call-approvals.mts";
import { createExecutorClient } from "./executor-client.mts";
import type { ExecutorProfile } from "./executor-config.mts";
import { gatePrincipalOf } from "./gate.mts";
import { can } from "./permission-check.mts";
import { createToolAccess, createToolAccessRoutes, createToolAccessStore, createToolCatalog } from "./tool-access.mts";
import { createToolGate } from "./tool-gate.mts";
import { createVaultAskRoutes, createVaultAskStore, createVaultUseGate } from "./vault-asks.mts";
import { tr } from "./owner-language.mts";
import type { Held } from "../shared/permissions.mts";
import type { LogKind } from "../shared/action-log.mts";

export type FineAccessDeps = {
  keysDir: string;
  checkKeys: () => void;
  /** Every bot there is, by its folder: theirs stays as it was. */
  existingBots: () => Promise<readonly string[]>;
  /** The bot's Executor (its organization's), or null. */
  executorProfile: (slug: string) => ExecutorProfile | null | undefined;
  executorOn: (slug: string) => boolean;
  /** Every MCP server of the owner's, on any bot; it throws when T3 can't say. */
  allServers: () => Promise<readonly string[]>;
  /** The owner's MCP servers this bot has on. */
  mcpServers: (slug: string) => Promise<{ name: string }[]>;
  bot: (slug: string) => Promise<{ slug: string; name: string } | null>;
  /** The rooms of the people whose turn the bot answers now. */
  guestRooms: (slug: string) => Promise<string[]>;
  /** What a person holds in the bot's organization. */
  rights: (personId: string, slug: string) => Held | null;
  /** The people who may approve for this bot (its organization's), for their pushes. */
  organizationPeople: (slug: string) => string[];
  personName: (personId: string) => string;
  ownerName: () => Promise<string>;
  mask: (text: string) => string;
  push: (payload: Record<string, unknown>, audience: { people: Set<string>; owner: boolean }) => Promise<unknown>;
  /** Tells a bot, in its own conversation. */
  tellBot: (slug: string, text: string) => Promise<void>;
  emit: (event: "call-approvals" | "tool-access", data?: unknown) => void;
  /** An entry of the organization's action log, by the one who did it. */
  record: (
    req: IncomingMessage,
    slug: string,
    kind: LogKind,
    details: Record<string, unknown>,
    subject?: { id?: string; name?: string },
  ) => void;
  /** Every login in the Vault, and the items the organization of a request holds. */
  loginIds: () => Promise<readonly string[]>;
  vaultVisible: (req: IncomingMessage) => (id: string) => boolean;
  send: (res: ServerResponse, status: number, body: unknown, headers?: Record<string, string>) => void;
  readBody: (req: IncomingMessage, limit?: number) => Promise<any>;
  requireJson: (req: IncomingMessage) => void;
  checkOrigin: (req: IncomingMessage) => boolean;
  log?: (line: string) => void;
  holdMs?: number;
};

const executorKey = (profile: ExecutorProfile) => `${profile.apiUrl}|${profile.organization}`;

const about = (request: CallRequest) =>
  request.subject.kind === "tool"
    ? tr("call.push.body", { app: request.subject.appName, tool: request.subject.toolTitle })
    : request.subject.title;

export function createFineAccess(deps: FineAccessDeps) {
  const log = deps.log ?? ((line: string) => console.log(line));
  const catalog = createToolCatalog({
    source(slug) {
      const profile = deps.executorProfile(slug);
      if (!profile || !deps.executorOn(slug)) return null;
      return {
        key: executorKey(profile),
        apps: () => createExecutorClient(profile).apps(),
        tools: (id) => createExecutorClient(profile).tools(id),
      };
    },
  });
  const store = createToolAccessStore({
    file: path.join(deps.keysDir, "tool-access.json"),
    existingBots: deps.existingBots,
    beforeWrite: deps.checkKeys,
    log,
  });
  const access = createToolAccess({
    store,
    catalog,
    executorOn: deps.executorOn,
    mcpServers: deps.mcpServers,
    allServers: deps.allServers,
    onChange: (slug) => deps.emit("tool-access", { slug }),
  });

  /** Who may approve this: the server's owner always; a person by their role in the bot's organization. */
  const mayAnswerAs = (personId: string, request: CallRequest) => {
    const held = deps.rights(personId, request.bot.slug);
    if (request.subject.kind === "vault") return can(held, "org.vault");
    return can(held, "bots.manage", request.bot.slug) || request.rooms.some((room) => can(held, "rooms.approve", room));
  };
  const audience = (request: CallRequest) => ({
    people: new Set(deps.organizationPeople(request.bot.slug).filter((id) => mayAnswerAs(id, request))),
    owner: true,
  });

  const approvals = createCallApprovals({
    file: path.join(deps.keysDir, "call-approvals.json"),
    beforeWrite: deps.checkKeys,
    log,
    onChange: () => deps.emit("call-approvals"),
    onAsked(request) {
      void deps
        .push(
          {
            title: tr("call.push.title", { bot: request.bot.name }),
            body: about(request),
            url: "/?page=needs",
            tag: `call-approval:${request.id}`,
            kind: "waiting",
            bot: request.bot.slug,
            expiresAt: request.expiresAt,
            timestamp: Date.now(),
          },
          audience(request),
        )
        .catch((error: Error) => log(`[approvals] push: ${error.message}`));
    },
    onSettled(request, waited) {
      void deps
        .push(
          {
            title: request.bot.name,
            body: "",
            url: "/?page=needs",
            tag: `call-approval:${request.id}`,
            kind: "resolved",
            bot: request.bot.slug,
            timestamp: Date.now(),
          },
          audience(request),
        )
        .catch(() => {});
      // The bot stopped holding its call: it is told, so the approval is used before it runs out.
      if (request.state === "approved" && !waited)
        void deps
          .tellBot(
            request.bot.slug,
            `Kinbot: your request was approved (${about(request)}). Make the same call again, with exactly the same arguments, before ${request.expiresAt}.`,
          )
          .catch((error: Error) => log(`[approvals] couldn't tell ${request.bot.slug}: ${error.message}`));
    },
  });

  const gate = createToolGate({
    access,
    approvals,
    botName: async (slug) => (await deps.bot(slug).catch(() => null))?.name ?? slug,
    rooms: deps.guestRooms,
    executorKey: (slug) => catalog.key(slug),
    mask: deps.mask,
    allowedByRule: access.allowedByRule,
    holdMs: deps.holdMs,
    log,
  });

  const toolRoutes = createToolAccessRoutes({
    access,
    send: deps.send,
    readBody: deps.readBody,
    requireJson: deps.requireJson,
    checkOrigin: deps.checkOrigin,
    knowsBot: async (slug) => Boolean(await deps.bot(slug).catch(() => null)),
    changed(req, slug, change) {
      approvals.unblock(slug, change.app);
      deps.record(req, slug, "tool.level", {
        app: change.app.replace(/^mcp:/, ""),
        ...(change.tool ? { tool: change.tool } : {}),
        level: change.level ?? "before",
      });
    },
  });

  const vaultAsks = createVaultAskStore({
    file: path.join(deps.keysDir, "vault-ask.json"),
    beforeWrite: deps.checkKeys,
    log,
  });
  const vaultUse = createVaultUseGate({
    store: vaultAsks,
    approvals,
    botName: async (slug) => (await deps.bot(slug).catch(() => null))?.name ?? slug,
    rooms: deps.guestRooms,
    holdMs: deps.holdMs,
  });
  const vaultRoutes = createVaultAskRoutes({
    store: vaultAsks,
    send: deps.send,
    readBody: deps.readBody,
    requireJson: deps.requireJson,
    checkOrigin: deps.checkOrigin,
    loginIds: deps.loginIds,
    visible: deps.vaultVisible,
  });

  const approvalRoutes = createCallApprovalRoutes({
    approvals,
    async approver(req) {
      const principal = gatePrincipalOf(req);
      if (principal?.kind !== "person")
        return {
          name: (await deps.ownerName().catch(() => "")).trim(),
          mayAnswer: () => true,
          mayAlways: true,
          manages: () => true,
        };
      const { personId } = principal;
      return {
        name: deps.personName(personId),
        mayAnswer: (request) => mayAnswerAs(personId, request),
        mayAlways: false,
        manages: (slug) => can(deps.rights(personId, slug), "bots.manage", slug),
      };
    },
    send: deps.send,
    readBody: deps.readBody,
    requireJson: deps.requireJson,
    checkOrigin: deps.checkOrigin,
    async always(request) {
      if (request.rule) await access.addRule(request.bot.slug, request.rule, (await deps.ownerName()).trim());
    },
    answered(req, request, decision, always) {
      if (request.subject.kind === "vault")
        return deps.record(
          req,
          request.bot.slug,
          decision === "approve" ? "vault.use-approved" : "vault.use-denied",
          { site: request.subject.site },
          { id: request.subject.itemId, name: request.subject.title },
        );
      deps.record(req, request.bot.slug, decision === "approve" ? "tool.approved" : "tool.denied", {
        app: request.subject.appName,
        tool: request.subject.toolTitle,
        ...(decision === "approve" ? { always } : {}),
      });
    },
  });

  return {
    access,
    approvals,
    gate,
    /** The `/up/` side of the gate (t3-tools-proxy.mts). */
    upGate: { server: gate.server, saw: access.sawServer },
    /** Asked by the Vault's tools before a login is used (vault-mcp.mts). */
    askUse: vaultUse.use,
    vaultAsks,
    handle: async (req: IncomingMessage, res: ServerResponse, url: URL) =>
      (await toolRoutes.handle(req, res, url)) ||
      (await approvalRoutes.handle(req, res, url)) ||
      (await vaultRoutes.handle(req, res, url)),
    seed: () => access.seed(),
    /** Before Kinbot changes what is connected (Executor, MCP servers): what is connected now is written down. */
    baseline: async () => access.baseline(await deps.existingBots()).catch(() => {}),
    async forget(slug: string) {
      await Promise.all([access.forget(slug), approvals.forget(slug)]);
    },
  };
}
export type FineAccess = ReturnType<typeof createFineAccess>;
