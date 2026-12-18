// Every path the gateway names, and who it is for (#306). The gateway answers `/api`, `/t3`, `/mcp`, `/oauth`, `/go` and
// `/welcome` in many modules, as `p === "..."`, `router.get(...)`, a regex or a `new RegExp(`...`)`; route-classes.test.mts
// reads them all from the code and fails when one is missing here, or when a row here no longer is in the code. A new route
// is then classified before it ships, and stage 2 opens to people only what is `org` (deny by default: everything else stays
// the server owner's). `requestClass` answers for a request's path, for stage 2's gatekeeper.
//
// A row's key is the literal as the code writes it: the path of a string, the regex itself, or a template's text. A prefix
// (`"/api/vault/"`) stands for the routes under it that its module matches by the rest of the path.
import { PEOPLE_ROUTES } from "./people-route-classes.mts";
import { NAME, PROJECT } from "./routes/mcp.mts";

/**
 * `public`: answered before any sign-in (the health check, signing in, a webhook's or a cluster peer's own token).
 * `bot`: the bots' own tool servers, local callers with a bot's or a session's token only.
 * `owner`: the server's owner only: the machine, its access, updates, other machines, T3 itself, the owner's account.
 * `org`: inside one organization; stage 2 checks the organization (and the person's role) before it answers.
 * `not-a-route`: a path the gateway asks another program for (T3, the memory service, Executor), or only checks a prefix of.
 */
export type RouteClass = "public" | "bot" | "owner" | "org" | "not-a-route";

/** A `new RegExp(`...`)` in the code: its key is the template as written, and it matches what the code builds. */
export type RouteTemplate = { template: string; pattern: RegExp };
const template = (text: string, values: Record<string, string>): RouteTemplate => ({
  template: text,
  pattern: new RegExp(
    text.replace(/\$\{(\w+)\}/g, (_, name: string) => {
      if (!(name in values)) throw new Error(`route template ${text}: no value for ${name}`);
      return values[name]!;
    }),
  ),
});

export const ROUTE_CLASSES: ReadonlyArray<readonly [string | RegExp | RouteTemplate, RouteClass]> = [
  // ---------- public ----------
  ["/", "public"], // the web app's files, which need no sign-in (they hold no data)
  ["/oauth/callback", "public"], // a sign-in's return page; its one-use state is the credential
  ["/welcome", "public"],
  ["/welcome/", "public"],
  [/^\/go\/([A-Za-z0-9_-]{16,64})$/u, "public"], // a chat app's one-time link; it leads to a page that asks for the sign-in
  [/^\/welcome(\/|\\|%2f|%5c)/i, "public"],
  [/^\/welcome\/(img|fonts)\/[A-Za-z0-9][A-Za-z0-9._-]*$/, "public"],
  [/^\/welcome\/?$/, "public"],
  ["/api/account/code", "public"],
  ["/api/account/link", "public"],
  // An account's own: what a person who came by an invite does about themselves. Each route answers only for the session
  // that asks, and the owner's access keys (`/api/account/keys`) stay the owner's.
  ["/api/account/me", "public"],
  ["/api/account/password", "public"],
  ["/api/account/sign-out", "public"],
  ["/api/account/sign-out-others", "public"],
  ["/api/account/two-steps", "public"],
  ["/api/account/two-steps/codes", "public"],
  ["/api/account/two-steps/confirm", "public"],
  [/^\/api\/account\/devices\/([0-9a-f-]{36})$/, "public"],
  ["/api/account/password/reset", "public"],
  ["/api/account/sign-in", "public"],
  ["/api/cluster/file", "public"],
  ["/api/cluster/manifest", "public"],
  ["/api/cluster/redeem", "public"],
  ["/api/health", "public"],
  ["/api/health/ready", "public"],
  ["/api/login", "public"],
  ["/api/logout", "public"],
  ["/api/session", "public"],
  [/^\/api\/(login|account|account\/(sign-in|code|password\/reset))$/, "public"],
  [/^\/api\/(login|logout|session)$/, "public"],
  [/^\/api\/webhooks\/([\w:%.-]{1,600})$/, "public"],
  // ---------- bot ----------
  ["/mcp/bot", "bot"],
  ["/mcp/executor", "bot"],
  ["/mcp/t3", "bot"],
  ["/mcp/t3/", "bot"],
  ["/mcp/t3/session", "bot"],
  [/^\/mcp\/t3\/up\/([\w.-]{1,64})$/, "bot"],
  // ---------- owner ----------
  ["/api/access", "owner"],
  ["/api/access/password", "owner"],
  ["/api/access/tailscale", "owner"],
  ["/api/access/tailscale/service", "owner"],
  ["/api/access/tunnel", "owner"],
  ["/api/account", "owner"],
  ["/api/account/", "owner"],
  ["/api/account/keys", "owner"],
  ["/api/adoptable-projects", "owner"],
  ["/api/bot-homes/remake", "owner"],
  ["/api/bots/adopt", "owner"],
  ["/api/bots/import", "owner"], // a bot from a file runs what the file says on this machine
  ["/api/bots/import/preview", "owner"],
  ["/api/channels", "owner"],
  ["/api/channels/", "owner"],
  ["/api/channels/telegram", "owner"],
  ["/api/channels/telegram/pair", "owner"],
  ["/api/channels/telegram/test", "owner"],
  ["/api/channels/whatsapp", "owner"],
  ["/api/channels/whatsapp/test", "owner"],
  ["/api/cluster/join", "owner"],
  ["/api/cluster/join-code", "owner"],
  ["/api/cluster/peers", "owner"],
  ["/api/cluster/status", "owner"],
  ["/api/cluster/sync", "owner"],
  ["/api/config", "owner"],
  ["/api/dev-servers", "owner"],
  ["/api/handoff/adopt", "owner"],
  ["/api/handoff/cancel", "owner"],
  ["/api/handoff/options", "owner"],
  ["/api/handoff/start", "owner"],
  ["/api/isolation", "owner"],
  ["/api/isolation/criteria", "owner"],
  ["/api/isolation/rotation", "owner"],
  ["/api/isolation/sessions", "owner"],
  ["/api/isolation/sessions/restart", "owner"],
  ["/api/keep-awake", "owner"],
  ["/api/machines", "owner"],
  ["/api/machines/auto-pair", "owner"],
  ["/api/mcp", "owner"],
  ["/api/mcp/", "owner"],
  ["/api/mcp/gateway", "owner"],
  ["/api/mcp/import", "owner"],
  ["/api/mcp/import/sources", "owner"],
  ["/api/mcp/probe", "owner"],
  ["/api/mcp/sync", "owner"],
  ["/api/mcp/verify", "owner"],
  ["/api/preview-stream/control/ws", "owner"],
  ["/api/preview-stream/download", "owner"],
  ["/api/preview-stream/upload", "owner"],
  ["/api/preview-stream/ws", "owner"],
  ["/api/preview/clear-profile", "owner"],
  ["/api/profile-connections", "owner"],
  ["/api/profiles", "owner"],
  ["/api/settings", "owner"],
  ["/api/system", "owner"],
  ["/api/system/auto-update", "owner"],
  ["/api/system/update", "owner"],
  ["/api/system/update-notice", "owner"],
  ["/api/telemetry", "owner"],
  ["/api/telemetry/preview", "owner"],
  ["/api/telemetry/reset-id", "owner"],
  ["/api/thread-link", "owner"],
  ["/api/usage/accounts", "owner"],
  ["/api/voice/disk", "owner"],
  ["/t3/", "owner"],
  ["/t3/environments/", "owner"],
  [/^\/api\/access\/(tailscale|tunnel)$/, "owner"],
  [/^\/api\/account\/keys\/([0-9a-f]{12})$/, "owner"],
  [/^\/api\/bots\/([a-z0-9][a-z0-9-]{0,62})\/containers$/u, "owner"],
  [/^\/api\/bots\/([a-z0-9][a-z0-9-]{0,62})\/failover$/, "owner"],
  [/^\/api\/bots\/([a-z0-9][a-z0-9-]{0,62})\/home$/u, "owner"],
  [/^\/api\/bots\/([a-z0-9][a-z0-9-]{0,62})\/release$/, "owner"],
  [/^\/api\/bots\/([a-z0-9][a-z0-9-]{0,62})\/snapshot$/, "owner"],
  [/^\/api\/health\/(?:(report)|checks\/([^/]+)|actions\/([^/]+))$/, "owner"],
  [/^\/api\/machines\/([a-zA-Z0-9_-]{1,128})\/auto-pair$/, "owner"],
  [/^\/api\/machines\/([a-zA-Z0-9_-]{1,128})\/pair$/, "owner"],
  [/^\/api\/machines\/([a-zA-Z0-9_-]{1,128})\/threads\/([\w:%.-]{1,900})(\/messages)?$/, "owner"],
  [/^\/api\/machines\/([a-zA-Z0-9_-]{1,128})\/threads\/([\w:%.-]{1,900})\/stream$/, "owner"],
  [/^\/api\/mcp\/gateway\/(start|complete|sign-out)$/, "owner"],
  [/^\/api\/mcp\/machines\/([a-zA-Z0-9_-]{1,128})$/, "owner"],
  [/^\/api\/mcp\/sign-in\/(start|complete|check)$/, "owner"],
  [template("^/api/mcp/projects/${PROJECT}/effective$", { PROJECT }), "owner"],
  [template("^/api/mcp/projects/${PROJECT}/servers/${NAME}$", { PROJECT, NAME }), "owner"],
  [template("^/api/mcp/servers/${NAME}$", { NAME }), "owner"],
  [/^\/api\/plan-usage$/, "owner"],
  [/^\/api\/profiles(?:\/([a-z][a-z0-9-]{0,31})(?:\/(restart|open))?)?$/, "owner"],
  [/^\/api\/providers(?:\/(events)|\/([^/]+)(?:\/(install|sign-in|sign-in\/code|sign-out|turn-on))?)?$/, "owner"],
  [/^\/t3\/(environments\/[^/]+\/)?api\/assets\/[^/.]+\.[^/.]+\/./, "owner"],
  [/^\/t3\/environments\/([a-zA-Z0-9_-]{1,128})(\/.*)$/, "owner"],
  ["/api/organizations", "owner"],
  ["/api/organizations/", "owner"],
  ["/api/organizations/current", "owner"],
  [/^\/api\/organizations\/(org_[a-f0-9]{12})$/, "owner"],
  [/^\/api\/organizations\/(org_[a-f0-9]{12})\/logo$/, "owner"],
  [/^\/api\/organizations\/(org_[a-f0-9]{12})\/connections$/, "owner"], // its AI account, Executor and MCP servers
  [/^\/api\/profile-moves$/u, "owner"], // a profile (beta) moved into a new organization
  [/^\/api\/profile-moves\/([a-z][a-z0-9-]{0,31})$/u, "owner"],
  [/^\/api\/profile-moves\/([a-z][a-z0-9-]{0,31})\/(resume|undo)$/u, "owner"],
  // ---------- org ----------
  ["/api/approval-decisions", "org"],
  ["/api/approval-notice", "org"],
  ["/api/approval-notice/keep", "org"],
  ["/api/approval-rules", "org"],
  ["/api/audit", "org"],
  ["/api/bot-identities", "org"],
  ["/api/bot-map", "org"],
  ["/api/bot-talk", "org"],
  ["/api/bots", "org"],
  ["/api/bots/changes", "org"],
  [/^\/api\/bots\/([a-z0-9][a-z0-9-]{0,62})\/vault$/u, "org"], // which vault items a bot may use (#306 stage 0.3)
  ["/api/bots/changes/undo", "org"],
  ["/api/chat-links", "org"],
  ["/api/chat-titles", "org"],
  ["/api/connectors/bots", "org"],
  ["/api/connectors/executor-bots", "org"],
  ["/api/dashboard", "org"],
  ["/api/events", "org"],
  ["/api/executor", "org"],
  ["/api/executor/catalog", "org"],
  ["/api/executor/copies", "org"],
  ["/api/executor/copies/revoked", "org"],
  ["/api/executor/install", "org"],
  ["/api/executor/resolve-link", "org"],
  ["/api/executor/settings", "org"],
  ["/api/executor/settings/detect", "org"],
  ["/api/helper-requests", "org"],
  ["/api/instructions", "org"],
  ["/api/link-preview", "org"],
  ["/api/link-preview/image", "org"],
  ["/api/main-bot", "org"],
  ["/api/memory", "org"],
  ["/api/memory/status", "org"],
  ["/api/memory/tidy", "org"],
  ["/api/needs/dismissed", "org"],
  ["/api/oauth/", "org"],
  ["/api/oauth/needs", "org"],
  ["/api/oauth/return-address", "org"],
  ["/api/oauth/start", "org"],
  ["/api/onboarding", "org"],
  ["/api/phone", "org"],
  ["/api/phone/test", "org"],
  ["/api/projects", "org"],
  ["/api/projects/", "org"],
  ["/api/projects/delete", "org"],
  ["/api/projects/events", "org"],
  ["/api/projects/items", "org"],
  ["/api/push", "org"],
  ["/api/push/badge.png", "org"],
  ["/api/push/key", "org"],
  ["/api/push/presence", "org"],
  ["/api/push/received", "org"],
  ["/api/push/subscribe", "org"],
  ["/api/push/test", "org"],
  ["/api/push/unsubscribe", "org"],
  ["/api/rooms", "org"],
  ["/api/router", "org"],
  ["/api/router/", "org"],
  ["/api/router/resume", "org"],
  ["/api/router/test", "org"],
  ["/api/routine-alerts", "org"],
  ["/api/routine-alerts/", "org"],
  ["/api/routine-checks", "org"],
  ["/api/routine-checks/", "org"],
  ["/api/routine-history", "org"],
  ["/api/routine-history/health", "org"],
  ["/api/routine-history/latest", "org"],
  ["/api/secrets/reveal", "org"],
  ["/api/site-icon", "org"],
  ["/api/thread-meta", "org"],
  ["/api/thread-meta/reactions", "org"],
  ["/api/thread-meta/voice-calls", "org"],
  ["/api/thread-previews", "org"],
  ["/api/to-read", "org"],
  ["/api/usage/bots", "org"],
  ["/api/vault", "org"],
  ["/api/vault/", "org"],
  ["/api/vault/export.csv", "org"],
  ["/api/vault/import", "org"],
  ["/api/voice/cloud", "org"],
  ["/api/voice/cloud/live", "org"],
  ["/api/voice/cloud/transcribe", "org"],
  ["/api/voice/service", "org"],
  ["/api/voice/service/", "org"],
  ["/api/voice/service/test", "org"],
  ["/api/voice/service/transcribe", "org"],
  ["/api/watchdog", "org"],
  ["/api/whats-new", "org"],
  [/^\/api\/access\/threads\/([^/]+)\/ensure$/, "org"],
  [/^\/api\/bots\/([^/]+)$/, "org"],
  [/^\/api\/bots\/([^/]+)\/access$/, "org"],
  [/^\/api\/bots\/([^/]+)\/approval-rules(?:\/([^/]+))?$/, "org"],
  [/^\/api\/bots\/([^/]+)\/chats(?:\/([^/]+)\/(reopen|ensure))?$/, "org"],
  [
    /^\/api\/bots\/([^/]+)\/memory\/(review|settings|turn|entries)(?:\/([^/]+?)(?:\/(keep|decline|forget|restore))?)?$/u,
    "org",
  ],
  [/^\/api\/bots\/([^/]+)\/memory\/notes(?:\/([^/]+))?$/u, "org"],
  [/^\/api\/bots\/([^/]+)\/memory\/page$/u, "org"],
  [/^\/api\/bots\/([^/]+)\/memory\/search$/u, "org"],
  [/^\/api\/bots\/([^/]+)\/skills(?:\/(updates)|\/([^/]+)(?:\/(diff))?)?$/, "org"],
  [/^\/api\/bots\/([a-z0-9][a-z0-9-]{0,62})\/access$/u, "org"],
  [/^\/api\/bots\/([a-z0-9][a-z0-9-]{0,62})\/avatar\.png$/, "org"],
  [/^\/api\/bots\/([a-z0-9][a-z0-9-]{0,62})\/avatar\/([a-f0-9]{64})\.png$/, "org"],
  [/^\/api\/bots\/([a-z0-9][a-z0-9-]{0,62})\/badge\.png$/, "org"],
  [/^\/api\/bots\/([a-z0-9][a-z0-9-]{0,62})\/evidence\/files$/, "org"],
  [/^\/api\/bots\/([a-z0-9][a-z0-9-]{0,62})\/export$/, "org"],
  [/^\/api\/bots\/([a-z0-9][a-z0-9-]{0,62})\/mcp-token\/revoke$/, "org"],
  [/^\/api\/bots\/[a-z0-9][a-z0-9-]{0,62}\/avatar\/([a-f0-9]{64})\.png$/, "org"],
  [/^\/api\/dashboard\/cards\/(card_[a-z0-9]{8,16})(\/restore|\/refresh)?$/, "org"],
  [/^\/api\/dashboard\/tabs\/(tab_[a-z0-9]{8,16})$/, "org"],
  [/^\/api\/executor\/apps\/([^/]+)(?:\/(accounts|connections))?$/, "org"],
  [/^\/api\/executor\/connections\/([^/]+)$/, "org"],
  [/^\/api\/helper-requests\/([\w-]{1,100})\/(approve|decline)$/u, "org"],
  [/^\/api\/oauth\/flows\/([A-Za-z0-9_-]{1,64})$/, "org"],
  [/^\/api\/rooms\/([A-Za-z0-9_-]{1,64})(\/messages)?$/, "org"],
  [/^\/api\/routine-models(?:\/([^/]+))?$/, "org"],
  [/^\/api\/skills\/(search|detail|repo|where|install|jobs\/[^/]+(?:\/cancel)?)$/, "org"],
  [/^\/api\/spend(?:\/(config)|\/caps\/([^/]+)(?:\/(continue|seen))?)?$/, "org"],
  [/^\/api\/themes(?:\/([^/]+))?$/, "org"],
  [/^\/api\/vault(?:\/|$)/, "org"],
  [/^\/api\/vault\/([\w-]+)$/, "org"],
  // ---------- people, roles and invites (people-route-classes.mts has each one's action) ----------
  ...PEOPLE_ROUTES.map((route) => [route.pattern, route.class] as const),
  // ---------- not a route ----------
  ["/api/", "not-a-route"],
  ["/api/auth/websocket-ticket/rpc", "not-a-route"],
  ["/api/context", "not-a-route"],
  ["/api/orchestration/", "not-a-route"],
  ["/api/v1/search", "not-a-route"],
  ["/mcp", "not-a-route"],
  ["/oauth/mcp/approval", "not-a-route"], // T3's own sign-in, asked by t3-mcp.mts
  ["/oauth/mcp/decision", "not-a-route"],
  ["/oauth/mcp/register", "not-a-route"],
  ["/oauth/mcp/token", "not-a-route"],
  ["/oauth/token", "not-a-route"], // another machine's T3, asked when pairing
  ["/ws", "not-a-route"], // T3's own socket, behind /t3/
];

/**
 * Requests a code row is too wide for: the skills route matches installing with searching, and installing runs code on the
 * machine (so does following and cancelling an install's job). Each one is checked to fall under a code row.
 */
export const REQUEST_REFINEMENTS: ReadonlyArray<readonly [RegExp, RouteClass]> = [
  [/^\/api\/skills\/install$/, "owner"],
  [/^\/api\/skills\/jobs\/[^/]+(?:\/cancel)?$/, "owner"],
];

const patternOf = (pattern: string | RegExp | RouteTemplate) =>
  typeof pattern === "string" || pattern instanceof RegExp ? pattern : pattern.pattern;
/** Where the gateway's own routes are; a path outside them is one of the web app's files. */
const GATEWAY_PATH = /^\/(api|t3|oauth|go)(\/|$)|^\/mcp(\/|$)|^\/welcome(\/|\\|%2f|%5c|$)/i;
/** Most open to most closed: when two patterns that disagree match a request, the closed one wins. */
const STRICTNESS: ReadonlyArray<RouteClass> = ["public", "org", "bot", "owner"];

/** The key a row has: a string's path, the regex as the code writes it, or a template's text between backticks. */
export const routeKey = (pattern: string | RegExp | RouteTemplate) =>
  typeof pattern === "string" ? pattern : pattern instanceof RegExp ? String(pattern) : `\`${pattern.template}\``;

/** The class of a literal from the code, or null when nobody classified it. */
export function routeClass(literal: string): RouteClass | null {
  return ROUTE_CLASSES.find(([pattern]) => routeKey(pattern) === literal)?.[1] ?? null;
}

/**
 * Who a request's path is for, for stage 2's gatekeeper (`routeClass` compares the code's literals). The most specific row
 * answers: the path itself, then a refinement, then the patterns that match it (the most closed when they disagree), then
 * the longest prefix. Outside the gateway's routes it is one of the web app's files (public); anything else nobody
 * classified is the server owner's. A `not-a-route` row never answers a request: it names a path the gateway asks for.
 */
export function requestClass(pathname: string): Exclude<RouteClass, "not-a-route"> {
  const rows = ROUTE_CLASSES.filter(
    (row): row is readonly [string | RegExp | RouteTemplate, Exclude<RouteClass, "not-a-route">] =>
      row[1] !== "not-a-route",
  );
  const exact = rows.find(([pattern]) => pattern === pathname);
  if (exact) return exact[1];
  const refined = REQUEST_REFINEMENTS.find(([pattern]) => pattern.test(pathname));
  if (refined) return refined[1] as Exclude<RouteClass, "not-a-route">;
  const matched = rows.flatMap(([pattern, kind]) => {
    const tested = patternOf(pattern);
    return tested instanceof RegExp && tested.test(pathname) ? [kind] : [];
  });
  if (matched.length) return matched.toSorted((a, b) => STRICTNESS.indexOf(b) - STRICTNESS.indexOf(a))[0]!;
  const prefix = rows
    .filter(
      ([pattern]) =>
        typeof pattern === "string" && pattern.endsWith("/") && pattern !== "/" && pathname.startsWith(pattern),
    )
    .toSorted(([a], [b]) => String(b).length - String(a).length)[0];
  if (prefix) return prefix[1];
  return GATEWAY_PATH.test(pathname) ? "owner" : "public";
}

/**
 * Whether a WebSocket upgrade goes to T3 (its socket, and a bot's browser tab): only under `/t3/`. The gateway opens one
 * other socket, live dictation at `/api/voice/cloud/live`, and refuses the rest, so every socket is classified by
 * `requestClass` like any request.
 */
export const t3Socket = (pathname: string) => pathname.startsWith("/t3/");
