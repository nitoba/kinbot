// a sign-in to an MCP server that Kinbot does itself, so it can come back to the address the person is on (issue #72).
//
// T3's own sign-in (`provider.mcpSignIn.*`, `mcpGateway.signIn.*`) can't: the agent picks a `localhost` return page on its own machine
// and binds the request to it and to a PKCE verifier only it holds (docs/mcp.md, "Sign-in (OAuth)"), so from a phone the browser lands on
// a page that doesn't open and the person pastes its address. Here Kinbot is the OAuth client instead, following the MCP authorization
// spec the probe already follows (`mcp-oauth-probe.mts`): it discovers the server's authorization server, registers itself
// there (Dynamic Client Registration) with the return address, sends the person to the sign-in page with PKCE (S256) and a one-use
// `state`, takes the code at `<origin>/oauth/callback`, trades it for a token and gives the token to T3 as the server's `Authorization`
// header (a `sensitive` value T3 keeps in its secret store). A refresh token is kept here (0600) and trades for a new token before the old
// one expires; when the authorization server refuses it the server is listed as needing a sign-in again.
//
// What it will not do: start without a return address that `oauth-return.mts` accepted (the page's `Host` checked against the
// configured origins); register or ask anything but `https` public addresses (or this computer's own for a server on this computer, the
// probe's rule); keep an access token; put a code, token or verifier in an answer, an error or a log line. A server that doesn't take
// Dynamic Client Registration (it wants a Client ID made on its platform) is not done here: `unsupported`, and the phone falls back to T3's.
import { createHash, randomBytes } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { firstRead } from "./first-read.mts";
import { replaceFile } from "./safe-write.mts";
import { callbackUrl, VIA_LABEL, type ReturnVia } from "./oauth-return.mts";
import type { DiscoveredClient, OAuthDetails, Probe } from "./mcp-oauth-probe.mts";

/** A sign-in link lasts this long: the code has to come back within it. */
export const FLOW_TTL_MS = 10 * 60_000;
/** A token that expires within this is traded for a new one. */
export const REFRESH_AHEAD_MS = 10 * 60_000;
const MAX_FLOWS = 50;

export type FlowFailure =
  /** The authorization server sent the browser to an address other than the one asked for (or the return page was reached by another name). */
  | { reason: "wrong-address"; sentTo: string | null }
  /** The authorization server wouldn't take the return address when registering. */
  | { reason: "redirect-rejected" }
  /** It answered the sign-in with an error, or the code didn't trade for a token. */
  | { reason: "refused" }
  /** T3 Code wouldn't take the token. */
  | { reason: "delivery" }
  /** The server's address changed (or it was removed) while the person was signing in: the token is for the address it was asked for. */
  | { reason: "changed" }
  /** Not done here: the server wants a Client ID made on its platform, or isn't OAuth. The phone uses T3's sign-in. */
  | { reason: "unsupported" }
  | { reason: "unreachable" };

export type FlowState = "waiting" | "connected" | "elsewhere" | "failed" | "cancelled" | "expired";

/** What the app is told about a flow. Never a code, token, verifier or state. */
export type FlowView = {
  id: string;
  server: string;
  state: FlowState;
  expiresAt: string;
  /** The sign-in page, while waiting. */
  authorizationUrl: string | null;
  returnAddress: { host: string; via: ReturnVia; label: string };
  /** The host of the sign-in page ("accounts.google.com"), so a finished or failed sign-in can still say whose it was. */
  providerHost: string;
  /** When it was connected (here, or by another device for `elsewhere`). */
  connectedAt: string | null;
  failure: FlowFailure | null;
};

type Flow = {
  id: string;
  server: string;
  environmentId: string | null;
  origin: string;
  host: string;
  via: ReturnVia;
  redirectUri: string;
  clientId: string;
  stateToken: string;
  verifier: string;
  tokenEndpoint: string;
  resource: string;
  issuer: string;
  /** The issuer the metadata named, and whether answers must carry it as `iss` (RFC 9207). */
  issuerId: string;
  issRequired: boolean;
  loopbackOnly: boolean;
  authorizationUrl: string;
  createdAt: number;
  expiresAt: number;
  state: "waiting" | "connected" | "failed" | "cancelled";
  connectedAt: number | null;
  failure: FlowFailure | null;
};

/** What is kept for a server signed in by Kinbot: how to trade the refresh token. No access token. */
export type SignInRecord = {
  server: string;
  environmentId: string | null;
  clientId: string;
  redirectUri: string;
  issuer: string;
  tokenEndpoint: string;
  resource: string;
  loopbackOnly: boolean;
  refreshToken: string | null;
  /** When the access token T3 holds stops working (ms). */
  expiresAt: number;
  signedInAt: number;
  /** The authorization server refused the refresh token: only a new sign-in helps. */
  needsSignIn?: boolean;
};

const json = (body: Buffer): Record<string, unknown> | null => {
  try {
    const parsed: unknown = JSON.parse(body.toString("utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
};

const form = (fields: Record<string, string>) => new URLSearchParams(fields).toString();
/** The server's address in T3 is no longer the one a token was obtained for. */
export class ServerChangedError extends Error {
  constructor() {
    super("The server's address changed.");
  }
}
const hrefOf = (address: string | null | undefined) => (address ? (URL.parse(address)?.href ?? null) : null);
/** An issuer as RFC 9207 compares it, forgiving only a trailing slash. */
const issuerKey = (issuer: string) => {
  const url = URL.parse(issuer);
  return url ? url.origin + url.pathname.replace(/\/$/, "") : null;
};
const failure = (message: string, status = 400) => Object.assign(new Error(message), { status });
const b64url = (bytes: Buffer) => bytes.toString("base64url");
const keyOf = (server: string, environmentId: string | null) => `${environmentId ?? "local"}\n${server}`;

export type OAuthSignInDeps = {
  /** Where the records are kept (0600). */
  file: string;
  /** The gateway's check before it writes into its keys folder. */
  beforeWrite?: () => void;
  now?: () => number;
  /** Reads an MCP server's address from T3's settings; null when there is no such server or it has no address. */
  serverUrl: (server: string, environmentId: string | null) => Promise<string | null>;
  /** Follows the MCP authorization discovery for an address. */
  discover: (address: string) => Promise<{ probe: Probe; details: OAuthDetails | null }>;
  /** Makes the requests after discovery, under the probe's rules about which addresses may be asked. */
  clientFor: (loopbackOnly: boolean) => DiscoveredClient;
  /**
   * Gives T3 the server's `Authorization: Bearer <token>`. `expectedUrl` is the address the token was obtained for: the delivery
   * throws `ServerChangedError` when the server's address in T3 is another one by then, so a token never goes to a new address.
   */
  deliver: (server: string, environmentId: string | null, token: string, expectedUrl: string) => Promise<void>;
  /** Told when a server's state changes, so every open page re-reads. */
  changed?: (server: string) => void;
  /**
   * One line for each way a sign-in fails, with the reason (the gateway's log). Never a code, state, verifier, token or the address the
   * browser came back on: only Kinbot's own words, a server's name, an HTTP status and an OAuth error code.
   */
  log?: (line: string) => void;
};

export function createOAuthSignIn(deps: OAuthSignInDeps) {
  const now = deps.now ?? Date.now;
  const say = (server: string, what: string) => deps.log?.(`oauth: sign-in to ${server} ${what}`);
  const flows = new Map<string, Flow>();
  const byState = new Map<string, string>();
  let records: Record<string, SignInRecord> | null = null;
  // Records change one at a time: a refresh and a sign-in finishing together mustn't undo each other.
  let writing: Promise<unknown> = Promise.resolve();
  // A record is refreshed by one call at a time: the authorization server may rotate the refresh token on every trade.
  const refreshing = new Set<string>();
  /** A refused refresh token, or an access token that ran out with no refresh token to renew it: only the person helps. */
  const needsPerson = (record: SignInRecord) =>
    record.needsSignIn === true || (!record.refreshToken && record.expiresAt <= now());

  const load = firstRead(() => records, readStore);
  async function readStore(): Promise<Record<string, SignInRecord>> {
    try {
      const parsed: unknown = JSON.parse(await fs.readFile(deps.file, "utf8"));
      records =
        parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, SignInRecord>) : {};
    } catch {
      records = {};
    }
    return records;
  }
  const mutate = (change: (all: Record<string, SignInRecord>) => void) => {
    const next = writing.then(async () => {
      const all = await load();
      change(all);
      await fs.mkdir(path.dirname(deps.file), { recursive: true });
      deps.beforeWrite?.();
      await replaceFile(deps.file, JSON.stringify(all, null, 2) + "\n", 0o600);
    });
    writing = next.catch(() => {});
    return next;
  };

  function view(flow: Flow, record?: SignInRecord): FlowView {
    let state: FlowState = flow.state;
    let connectedAt = flow.connectedAt;
    if (state === "waiting" && now() > flow.expiresAt) state = "expired";
    // Signed in by another sign-in of this server since this one began (another device): nothing left to do here.
    if (state === "waiting" && record && record.signedInAt >= flow.createdAt && !needsPerson(record)) {
      state = "elsewhere";
      connectedAt = record.signedInAt;
    }
    return {
      id: flow.id,
      server: flow.server,
      state,
      expiresAt: new Date(flow.expiresAt).toISOString(),
      authorizationUrl: state === "waiting" ? flow.authorizationUrl : null,
      returnAddress: { host: flow.host, via: flow.via, label: VIA_LABEL[flow.via] },
      providerHost: new URL(flow.authorizationUrl).hostname,
      connectedAt: connectedAt === null ? null : new Date(connectedAt).toISOString(),
      failure: state === "failed" ? flow.failure : null,
    };
  }

  function prune() {
    const at = now();
    // A finished or expired flow stays a minute past its time so the page that is waiting reads how it ended.
    for (const [id, flow] of flows) {
      if (at <= flow.expiresAt + 60_000) continue;
      flows.delete(id);
      byState.delete(flow.stateToken);
    }
    while (flows.size > MAX_FLOWS) {
      const oldest = flows.keys().next().value as string;
      byState.delete(flows.get(oldest)!.stateToken);
      flows.delete(oldest);
    }
  }

  /** A failed start still tells the page why, in the same shape as a flow that failed later. */
  const refusedStart = (server: string, origin: string, via: ReturnVia, why: FlowFailure, detail: string): FlowView => {
    say(server, `didn't start: ${detail}`);
    return refused(server, origin, via, why);
  };
  const refused = (server: string, origin: string, via: ReturnVia, why: FlowFailure): FlowView => ({
    id: "",
    server,
    state: "failed",
    expiresAt: new Date(now()).toISOString(),
    authorizationUrl: null,
    returnAddress: { host: new URL(origin).host, via, label: VIA_LABEL[via] },
    providerHost: "",
    connectedAt: null,
    failure: why,
  });

  async function start({
    server,
    environmentId = null,
    origin,
    via,
  }: {
    server: string;
    environmentId?: string | null;
    /** The return origin `oauth-return.mts` accepted for this request. */
    origin: string;
    via: ReturnVia;
  }): Promise<FlowView> {
    const address = await deps.serverUrl(server, environmentId);
    if (!address) {
      say(server, "didn't start: the server has no web address in T3 Code");
      throw failure("That server has no web address to sign in to.");
    }
    let found: Awaited<ReturnType<OAuthSignInDeps["discover"]>>;
    try {
      found = await deps.discover(address);
    } catch {
      return refusedStart(server, origin, via, { reason: "unreachable" }, "the server couldn't be reached");
    }
    const { probe, details } = found;
    if (probe.status === "unreachable")
      return refusedStart(server, origin, via, { reason: "unreachable" }, "the server couldn't be reached");
    if (
      probe.status !== "oauth" ||
      !details?.authorizationEndpoint ||
      !details.tokenEndpoint ||
      !details.registrationEndpoint
    )
      return refusedStart(
        server,
        origin,
        via,
        { reason: "unsupported" },
        probe.status === "oauth"
          ? "its authorization server takes no Dynamic Client Registration (T3 Code's own sign-in is used)"
          : "the server doesn't ask for an OAuth sign-in",
      );
    const authorize = URL.parse(details.authorizationEndpoint);
    if (
      !authorize ||
      authorize.username ||
      authorize.password ||
      (authorize.protocol !== "https:" && !(details.loopbackOnly && authorize.protocol === "http:"))
    )
      return refusedStart(server, origin, via, { reason: "unsupported" }, "its sign-in page isn't an https address");

    const redirectUri = callbackUrl(origin);
    const client = deps.clientFor(details.loopbackOnly);
    const saved = (await load())[keyOf(server, environmentId)];
    // A server whose address changed is a new server: nothing of the old sign-in is reused.
    let clientId =
      saved &&
      saved.redirectUri === redirectUri &&
      saved.issuer === details.issuer &&
      saved.resource === details.resource
        ? saved.clientId
        : "";
    if (!clientId) {
      let reply;
      try {
        reply = await client(
          details.registrationEndpoint,
          "POST",
          { "content-type": "application/json", accept: "application/json" },
          JSON.stringify({
            client_name: "Kinbot",
            redirect_uris: [redirectUri],
            grant_types: ["authorization_code", "refresh_token"],
            response_types: ["code"],
            token_endpoint_auth_method: "none",
            ...(details.scopes.length ? { scope: details.scopes.join(" ") } : {}),
          }),
        );
      } catch {
        return refusedStart(
          server,
          origin,
          via,
          { reason: "unreachable" },
          "its registration endpoint couldn't be reached",
        );
      }
      if (reply.status === 400)
        return refusedStart(
          server,
          origin,
          via,
          { reason: "redirect-rejected" },
          `its registration endpoint refused Kinbot (HTTP 400${oauthError(reply.body)}) for the return address ${redirectUri}`,
        );
      const registered = reply.status >= 200 && reply.status < 300 ? json(reply.body) : null;
      if (typeof registered?.client_id !== "string" || !registered.client_id)
        return refusedStart(
          server,
          origin,
          via,
          { reason: "unreachable" },
          `its registration endpoint answered HTTP ${reply.status}${oauthError(reply.body)} with no client id`,
        );
      clientId = registered.client_id;
    }

    const verifier = b64url(randomBytes(32));
    const stateToken = b64url(randomBytes(24));
    const query = new URLSearchParams({
      response_type: "code",
      client_id: clientId,
      redirect_uri: redirectUri,
      state: stateToken,
      code_challenge: b64url(createHash("sha256").update(verifier).digest()),
      code_challenge_method: "S256",
      resource: details.resource,
    });
    if (details.scopes.length) query.set("scope", details.scopes.join(" "));
    authorize.search = query.toString();

    const at = now();
    const flow: Flow = {
      id: b64url(randomBytes(12)),
      server,
      environmentId,
      origin,
      host: new URL(origin).host,
      via,
      redirectUri,
      clientId,
      stateToken,
      verifier,
      tokenEndpoint: details.tokenEndpoint,
      resource: details.resource,
      issuer: details.issuer,
      issuerId: details.issuerId,
      issRequired: details.issParameterSupported,
      loopbackOnly: details.loopbackOnly,
      authorizationUrl: authorize.href,
      createdAt: at,
      expiresAt: at + FLOW_TTL_MS,
      state: "waiting",
      connectedAt: null,
      failure: null,
    };
    prune();
    flows.set(flow.id, flow);
    byState.set(stateToken, flow.id);
    return view(flow);
  }

  type Tokens = { accessToken: string; refreshToken: string | null; expiresAt: number };
  function tokens(reply: { status: number; body: Buffer }): Tokens | null {
    if (reply.status < 200 || reply.status >= 300) return null;
    const body = json(reply.body);
    if (!body || typeof body.access_token !== "string" || !body.access_token) return null;
    if (typeof body.token_type === "string" && body.token_type.toLowerCase() !== "bearer") return null;
    const seconds =
      typeof body.expires_in === "number" && body.expires_in > 0 ? Math.min(body.expires_in, 30 * 86_400) : 3600;
    return {
      accessToken: body.access_token,
      refreshToken: typeof body.refresh_token === "string" && body.refresh_token ? body.refresh_token : null,
      expiresAt: now() + seconds * 1000,
    };
  }

  /** The browser came back with a code. What the page it lands on says: the flow it belonged to, and how it ended. */
  async function callback(query: URLSearchParams, requestHost: string | undefined): Promise<{ flow: FlowView | null }> {
    const stateToken = query.get("state") ?? "";
    const id = stateToken ? byState.get(stateToken) : undefined;
    const flow = id ? flows.get(id) : undefined;
    // A state Kinbot didn't make, or already used: nothing to finish, and nothing about it is said (but to the log, without the state).
    if (!flow || flow.state !== "waiting") {
      deps.log?.(
        stateToken
          ? "oauth: a sign-in came back that Kinbot isn't waiting for (already used, cancelled in Kinbot, expired, or started before a restart)"
          : "oauth: a sign-in came back with no state, so Kinbot can't tell which sign-in it finishes",
      );
      return { flow: null };
    }
    if (now() > flow.expiresAt) {
      say(flow.server, "came back after its link expired (10 minutes)");
      return { flow: view(flow) };
    }
    const end = (state: "connected" | "failed" | "cancelled", why: FlowFailure | null = null, detail = "") => {
      // A flow that was cancelled meanwhile stays cancelled.
      if (flow.state !== "waiting") {
        if (state !== "connected") say(flow.server, "was cancelled in Kinbot before it came back");
        return { flow: view(flow) };
      }
      if (state === "failed") say(flow.server, `failed: ${detail}`);
      if (state === "cancelled") say(flow.server, "was declined on the sign-in page");
      flow.state = state;
      flow.failure = why;
      if (state === "connected") flow.connectedAt = now();
      byState.delete(flow.stateToken);
      deps.changed?.(flow.server);
      return { flow: view(flow) };
    };
    // RFC 9207: an answer that names another authorization server than the one asked is one this flow didn't start (a mix-up), and an
    // authorization server that says it always names itself has no answer without it. Either way the code is never traded.
    const iss = query.get("iss");
    if (iss === null && flow.issRequired)
      return end(
        "failed",
        { reason: "refused" },
        "the answer carries no `iss`, though the authorization server says it always names itself (RFC 9207)",
      );
    if (iss !== null && (issuerKey(iss) === null || issuerKey(iss) !== issuerKey(flow.issuerId)))
      return end(
        "failed",
        { reason: "refused" },
        `the answer names another authorization server than ${flow.issuerId} (RFC 9207 \`iss\`)`,
      );
    const error = query.get("error");
    if (error)
      return error === "access_denied"
        ? end("cancelled")
        : end("failed", { reason: "refused" }, `the authorization server answered error=${word(error)}`);
    const code = query.get("code");
    if (!code) return end("failed", { reason: "refused" }, "the answer carries no code");
    // The return page must have been reached by the name Kinbot asked for. Another name means the sign-in didn't go where it was told to.
    if (normalHost(requestHost) !== flow.host)
      return end(
        "failed",
        { reason: "wrong-address", sentTo: safeHost(requestHost) },
        `the browser came back on ${safeHost(requestHost) ?? "another address"} instead of ${flow.host}`,
      );

    // The state is used from here on: a second answer with it, arriving while this one trades the code, finds nothing.
    byState.delete(flow.stateToken);
    let got: Tokens | null;
    let traded: { status: number; body: Buffer };
    try {
      const reply = await deps.clientFor(flow.loopbackOnly)(
        flow.tokenEndpoint,
        "POST",
        { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
        form({
          grant_type: "authorization_code",
          code,
          redirect_uri: flow.redirectUri,
          client_id: flow.clientId,
          code_verifier: flow.verifier,
          resource: flow.resource,
        }),
      );
      traded = reply;
      got = tokens(reply);
    } catch {
      return end("failed", { reason: "unreachable" }, "its token endpoint couldn't be reached");
    }
    // Cancelled while the code was being traded: nothing is given to T3 and nothing is kept.
    if (flow.state !== "waiting") return end("cancelled");
    if (!got)
      return end(
        "failed",
        { reason: "refused" },
        traded.status >= 200 && traded.status < 300
          ? `its token endpoint answered HTTP ${traded.status} without a bearer access token`
          : `its token endpoint answered HTTP ${traded.status}${oauthError(traded.body)}`,
      );
    const given = await deliverBound(flow, got.accessToken);
    if (given !== "delivered")
      return end(
        "failed",
        { reason: given === "changed" ? "changed" : "delivery" },
        given === "changed"
          ? "the server's address in T3 Code changed (or it was removed) while the person signed in"
          : "T3 Code didn't save the token",
      );
    const at = now();
    // T3 holds the token from here on: the sign-in is done even when keeping its record (for the refresh) fails.
    await mutate((all) => {
      all[keyOf(flow.server, flow.environmentId)] = {
        server: flow.server,
        environmentId: flow.environmentId,
        clientId: flow.clientId,
        redirectUri: flow.redirectUri,
        issuer: flow.issuer,
        tokenEndpoint: flow.tokenEndpoint,
        resource: flow.resource,
        loopbackOnly: flow.loopbackOnly,
        refreshToken: got.refreshToken,
        expiresAt: got.expiresAt,
        signedInAt: at,
      };
    }).catch((problem: unknown) =>
      say(
        flow.server,
        `connected, but keeping its record failed (${(problem as { code?: unknown })?.code ?? "write error"}): it can't be renewed`,
      ),
    );
    return end("connected");
  }

  /**
   * Gives T3 a token for the address it was obtained for, and only while the server still has that address. The server is read again
   * here and the delivery checks again as it writes. `failed` is T3 not answering: it may be asked again.
   */
  async function deliverBound(
    target: { server: string; environmentId: string | null; resource: string },
    token: string,
  ): Promise<"delivered" | "changed" | "failed"> {
    let current: string | null;
    try {
      current = await deps.serverUrl(target.server, target.environmentId);
    } catch {
      return "failed";
    }
    const wanted = hrefOf(target.resource);
    if (!wanted || hrefOf(current) !== wanted) return "changed";
    try {
      await deps.deliver(target.server, target.environmentId, token, target.resource);
      return "delivered";
    } catch (error) {
      return error instanceof ServerChangedError ? "changed" : "failed";
    }
  }

  async function status(id: string): Promise<FlowView | null> {
    const flow = flows.get(id);
    if (!flow) return null;
    return view(flow, (await load())[keyOf(flow.server, flow.environmentId)]);
  }

  /** The person closed the sheet. The link stops working at once. */
  function cancel(id: string): FlowView | null {
    const flow = flows.get(id);
    if (!flow) return null;
    if (flow.state === "waiting") {
      flow.state = "cancelled";
      byState.delete(flow.stateToken);
    }
    return view(flow);
  }

  /** Trades the refresh token of every record whose access token is about to expire. Returns the servers it touched. */
  async function refreshDue(): Promise<string[]> {
    const touched: string[] = [];
    for (const key of Object.keys(await load())) {
      if (refreshing.has(key)) continue;
      refreshing.add(key);
      try {
        const server = await refreshOne(key);
        if (server) touched.push(server);
      } finally {
        refreshing.delete(key);
      }
    }
    return touched;
  }

  async function refreshOne(key: string): Promise<string | null> {
    const record = (await load())[key];
    if (!record?.refreshToken || record.needsSignIn || record.expiresAt - now() > REFRESH_AHEAD_MS) return null;
    // The record this refresh is about: a sign-in that finished meanwhile replaced it, and then none of what follows applies.
    const mine = (own: SignInRecord | undefined): own is SignInRecord => own?.signedInAt === record.signedInAt;
    const drop = async () => {
      await mutate((all) => {
        if (mine(all[key])) delete all[key];
      });
      deps.changed?.(record.server);
      return record.server;
    };
    // A token is for the address it was obtained for: when the server has another one (or none) the record goes, and nothing is asked or sent.
    let current: string | null;
    try {
      current = await deps.serverUrl(record.server, record.environmentId);
    } catch {
      return null;
    }
    if (!hrefOf(record.resource) || hrefOf(current) !== hrefOf(record.resource)) return drop();

    let reply;
    try {
      reply = await deps.clientFor(record.loopbackOnly)(
        record.tokenEndpoint,
        "POST",
        { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
        form({
          grant_type: "refresh_token",
          refresh_token: record.refreshToken,
          client_id: record.clientId,
          resource: record.resource,
        }),
      );
    } catch {
      return null; // Not reachable now: the next round asks again, while the old token still works.
    }
    const got = tokens(reply);
    if (!got) {
      // 400/401 is the authorization server saying no; anything else (a 5xx) is its trouble and is asked again.
      if (reply.status !== 400 && reply.status !== 401) return null;
      let marked = false;
      await mutate((all) => {
        // Only the refresh token this call used: a newer one (another sign-in) is not the one that was refused.
        const own = all[key];
        if (mine(own) && own.refreshToken === record.refreshToken) {
          own.needsSignIn = true;
          marked = true;
        }
      });
      if (!marked) return null;
      say(
        record.server,
        `needs the person again: its refresh token was refused (HTTP ${reply.status}${oauthError(reply.body)})`,
      );
      deps.changed?.(record.server);
      return record.server;
    }
    // The authorization server has used up the refresh token it was given: the new one is kept before anything else can fail.
    let kept = false;
    await mutate((all) => {
      const own = all[key];
      if (mine(own) && got.refreshToken) own.refreshToken = got.refreshToken;
      kept = mine(own);
    });
    if (!kept) return null; // A new sign-in took the record: its token is the one T3 should have.
    const given = await deliverBound(record, got.accessToken);
    if (given === "changed") return drop();
    if (given === "failed") return null; // The next round trades the new refresh token again, the old access token still working.
    await mutate((all) => {
      const own = all[key];
      if (mine(own)) own.expiresAt = got.expiresAt;
    });
    return record.server;
  }

  /** The servers whose refresh token was refused: signed in once, and need the person again. */
  async function needSignIn(): Promise<{ server: string; environmentId: string | null }[]> {
    return Object.values(await load())
      .filter(needsPerson)
      .map(({ server, environmentId }) => ({ server, environmentId }));
  }

  /** Every server Kinbot signed in, and when, for the pages that decide whether a sign-in notice is still open. */
  async function signedIn(): Promise<
    { server: string; environmentId: string | null; at: number; needsSignIn: boolean }[]
  > {
    return Object.values(await load()).map((record) => ({
      server: record.server,
      environmentId: record.environmentId,
      at: record.signedInAt,
      needsSignIn: needsPerson(record),
    }));
  }

  /** A server that was removed: its record goes with it. */
  const forget = (server: string, environmentId: string | null = null) =>
    mutate((all) => {
      delete all[keyOf(server, environmentId)];
    });

  return { start, callback, status, cancel, refreshDue, needSignIn, signedIn, forget };
}
export type OAuthSignIn = ReturnType<typeof createOAuthSignIn>;

/** An OAuth error code as it may go to the log: a short word, never a description the server wrote. */
const word = (text: unknown) =>
  typeof text === "string" && /^[A-Za-z0-9_.:-]{1,64}$/.test(text) ? text : "(unreadable)";
/** `, error=invalid_grant` from an OAuth error answer, or nothing. */
function oauthError(body: Buffer): string {
  const error = json(body)?.error;
  return error === undefined ? "" : `, error=${word(error)}`;
}

/** A `Host` the way a URL spells it (a default port dropped), so `x.ts.net:443` and `x.ts.net` are one name. */
const normalHost = (host: string | undefined) => (host ? (URL.parse(`https://${host}`)?.host ?? null) : null);

/** A `Host` as it may be shown back: letters, digits, dots, dashes and a port, or null. */
function safeHost(host: string | undefined): string | null {
  return host && /^[a-z0-9.-]{1,253}(:\d{1,5})?$/i.test(host) ? host.toLowerCase() : null;
}
