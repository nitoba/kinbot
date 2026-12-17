// The routes behind the phone's sign-in sheet (issue #72). The caller has already checked the user is signed in, except for the return
// page, which the authorization server sends the browser to: it carries no login, and a sign-in finishes there only with the one-use `state`
// Kinbot made for it (`oauth-signin.mts`).
//   GET    /api/oauth/return-address   where a sign-in started on this request comes back to: { kind: "local" | "remote" | "none", host?, via?, label?, reason? }
//   POST   /api/oauth/start            { server, environmentId?, onThisComputer? } -> the flow. 409 `local` (this computer: T3's own sign-in does it), `no-remote-access`
//                                      or `unlisted-address` (the page was opened by an address Kinbot isn't set up on). On this computer, with
//                                      `onThisComputer` (the Needs you card's sign-in, which has no chat whose agent could sign in), a server
//                                      T3's Labs MCP Gateway can't sign in is signed in by Kinbot, back to this gateway's loopback address.
//   GET    /api/oauth/flows/:id        how that flow stands (waiting, connected, elsewhere, failed, cancelled, expired); 404 once it is forgotten
//   DELETE /api/oauth/flows/:id        the person cancelled: the link stops working
//   GET    /api/oauth/needs            { servers, signedIn }: servers Kinbot signed in once whose refresh token was refused (they need the person again), and when each one now signed in was
//   GET    /oauth/callback             the return page (public)
import type { IncomingMessage, ServerResponse } from "node:http";
import { validServerName } from "./mcp-servers.mts";
import { VIA_LABEL, type ReturnAddress } from "./oauth-return.mts";
import type { FlowFailure, FlowView, OAuthSignIn } from "./oauth-signin.mts";

const FLOW = /^\/api\/oauth\/flows\/([A-Za-z0-9_-]{1,64})$/;

const failure = (message: string, status: number, code?: string) =>
  Object.assign(new Error(message), { status, ...(code ? { code } : {}) });

const WORDS: Record<"no-remote-access" | "unlisted-address" | "local", string> = {
  "no-remote-access": "Signing in from your phone needs remote access: Tailscale or Cloudflare.",
  "unlisted-address": "This page was opened by an address Kinbot isn't set up on, so a sign-in can't come back to it.",
  local: "On this computer, sign in the usual way.",
};

/** Why a sign-in failed, in the return page's words (the sheet in Kinbot says the same, in the person's language). */
const FAILED: Record<FlowFailure["reason"], string> = {
  "wrong-address":
    "The sign-in came back to another address than the one Kinbot asked for, so nothing was connected. Try again in Kinbot.",
  "redirect-rejected": "The app wouldn't take Kinbot's return address, so nothing was connected.",
  refused:
    "The app turned the sign-in down, or its code didn't trade for access. Nothing was connected: try again in Kinbot.",
  delivery: "Kinbot got access, but T3 Code didn't save it. Nothing was connected: try again in Kinbot.",
  changed: "The server's address changed while you were signing in, so nothing was connected. Try again in Kinbot.",
  unsupported: "Kinbot can't sign in to this app by itself. Sign in from a chat that uses it.",
  unreachable: "Kinbot couldn't reach the app's sign-in server. Check the connection and try again in Kinbot.",
};

/** What the return page says. Static text: the page shows nothing the address carried. */
function returnPage(flow: FlowView | null): { status: number; title: string; body: string } {
  if (!flow)
    return {
      status: 400,
      title: "This sign-in link isn't valid",
      body: "It was already used, or Kinbot didn't make it. Start the sign-in again in Kinbot.",
    };
  switch (flow.state) {
    case "connected":
      return { status: 200, title: "You're signed in", body: "You can close this tab and go back to Kinbot." };
    case "cancelled":
      return {
        status: 200,
        title: "Sign-in cancelled",
        body: "Nothing was connected. Go back to Kinbot to try again.",
      };
    case "expired":
      return {
        status: 410,
        title: "This sign-in link expired",
        body: "Sign-in links last 10 minutes. Start again in Kinbot and finish in one go.",
      };
    case "failed":
      return {
        status: 400,
        title: "Couldn't finish signing in",
        body: flow.failure
          ? FAILED[flow.failure.reason]
          : "Go back to Kinbot: it says what happened and how to try again.",
      };
    default:
      return { status: 200, title: "Almost there", body: "Go back to Kinbot to finish." };
  }
}

const page = ({ title, body }: { title: string; body: string }) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer"><title>${title}</title><style>:root{color-scheme:light dark}body{font:16px/1.5 system-ui,sans-serif;margin:0;min-height:100vh;display:grid;place-items:center;padding:24px;background:Canvas;color:CanvasText}main{max-width:360px}h1{font-size:20px;margin:0 0 8px}p{margin:0 0 20px;opacity:.75}a{display:inline-block;padding:10px 18px;border-radius:999px;background:#00c972;color:#04120b;text-decoration:none;font-weight:600}</style></head><body><main><h1>${title}</h1><p>${body}</p><a href="/">Back to Kinbot</a></main></body></html>`;

export function createOAuthRoutes({
  signin,
  returnAddress,
  send,
  readBody,
  requireJson,
  allowsServer = async () => true,
  loopbackOrigin = () => null,
  gatewaySignsIn = async () => false,
  log = () => {},
}: {
  signin: OAuthSignIn;
  /** (#306) Whether the request's organization may use this server: a sign-in is the server's, so it is that organization's. */
  allowsServer?: (req: IncomingMessage, server: string) => Promise<boolean>;
  /** Where a sign-in started on this request comes back to (the gateway knows its configured origins and whether the request is remote). */
  returnAddress: (req: IncomingMessage) => Promise<ReturnAddress>;
  /** This gateway's own loopback origin (`loopbackReturnOrigin`), or null when it has none. */
  loopbackOrigin?: () => string | null;
  /** Whether T3's Labs MCP Gateway can sign this server in on this computer (on, and the server not `unavailable`). */
  gatewaySignsIn?: (server: string) => Promise<boolean>;
  send: (res: ServerResponse, status: number, body: unknown, headers?: Record<string, string>) => void;
  readBody: (req: IncomingMessage, limit?: number) => Promise<any>;
  requireJson: (req: IncomingMessage) => void;
  /** The gateway's log: one line for a sign-in route that broke. Never the request's query or body. */
  log?: (line: string) => void;
}) {
  const noStore = { "cache-control": "no-store" };
  const safe = async (res: ServerResponse, work: () => Promise<unknown>) => {
    try {
      return send(res, 200, await work(), noStore);
    } catch (error) {
      const status = Number((error as { status?: number }).status) || 500;
      const code = (error as { code?: unknown }).code;
      // These routes carry no code or token (the return page is apart), so the message may go to the log.
      if (status === 500)
        log(`oauth: a sign-in route broke: ${String((error as Error)?.message ?? error).slice(0, 200)}`);
      return send(
        res,
        status,
        {
          error: status === 500 ? "Something went wrong with the sign-in." : String((error as Error).message),
          ...(typeof code === "string" ? { code } : {}),
        },
        noStore,
      );
    }
  };

  /** The return page: public, GET only, and static text. The code in its address was already used (or refused) by the time it shows. */
  async function callback(req: IncomingMessage, res: ServerResponse, url: URL) {
    let flow: FlowView | null;
    let broke = false;
    try {
      ({ flow } = await signin.callback(url.searchParams, req.headers.host));
    } catch (error) {
      // Never the error's message: it may quote what the address carried.
      log(`oauth: finishing a sign-in broke: ${error instanceof Error ? error.name : "error"}`);
      flow = null;
      broke = true;
    }
    const { status, ...content } = broke
      ? {
          status: 500,
          title: "Couldn't finish signing in",
          body: "Something went wrong in Kinbot. Nothing was connected: try again in Kinbot.",
        }
      : returnPage(flow);
    res.writeHead(status, {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      // The address carries a code: nothing on this page may send it on.
      "referrer-policy": "no-referrer",
      "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'",
      "x-content-type-options": "nosniff",
    });
    res.end(page(content));
  }

  async function handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
    const p = url.pathname;
    if (p === "/oauth/callback" && req.method === "GET") return (await callback(req, res, url), true);
    if (!p.startsWith("/api/oauth/")) return false;
    if (p === "/api/oauth/return-address" && req.method === "GET") {
      await safe(res, async () => {
        const found = await returnAddress(req);
        return found.kind === "remote"
          ? { kind: "remote", host: found.host, via: found.via, label: VIA_LABEL[found.via] }
          : found.kind === "none"
            ? { kind: "none", reason: found.reason }
            : { kind: "local" };
      });
      return true;
    }
    if (p === "/api/oauth/start" && req.method === "POST") {
      await safe(res, async () => {
        requireJson(req);
        const body = await readBody(req, 4096);
        const server = typeof body?.server === "string" ? body.server : "";
        if (!validServerName(server)) throw failure("Pick one of your servers to sign in to.", 400);
        if (!(await allowsServer(req, server)))
          throw failure("That MCP server is another organization's.", 409, "other-organization");
        const environmentId =
          typeof body?.environmentId === "string" &&
          /^[a-zA-Z0-9_-]{1,128}$/.test(body.environmentId) &&
          body.environmentId !== "local"
            ? body.environmentId
            : null;
        // A server on another machine isn't signed in from here: its refresh would have to travel back to that machine's T3.
        if (environmentId)
          throw failure("Sign in to a server on another machine from that machine.", 409, "other-machine");
        const found = await returnAddress(req);
        if (found.kind === "local") {
          const origin = body?.onThisComputer === true ? loopbackOrigin() : null;
          if (!origin || (await gatewaySignsIn(server))) throw failure(WORDS.local, 409, "local");
          return signin.start({ server, environmentId, origin, via: "this-computer" });
        }
        if (found.kind === "none") throw failure(WORDS[found.reason], 409, found.reason);
        return signin.start({ server, environmentId, origin: found.origin, via: found.via });
      });
      return true;
    }
    const flow = FLOW.exec(p);
    if (flow && (req.method === "GET" || req.method === "DELETE")) {
      await safe(res, async () => {
        const answer = req.method === "GET" ? await signin.status(flow[1]!) : signin.cancel(flow[1]!);
        if (!answer) throw failure("That sign-in is over.", 404, "gone");
        return answer;
      });
      return true;
    }
    if (p === "/api/oauth/needs" && req.method === "GET") {
      await safe(res, async () => ({
        servers: (await signin.needSignIn()).map((entry) => entry.server),
        // So a page decides whether a sign-in notice from a chat is still open, on every device, not only the one that signed in.
        signedIn: (await signin.signedIn())
          .filter((entry) => !entry.needsSignIn)
          .map((entry) => ({ server: entry.server, at: new Date(entry.at).toISOString() })),
      }));
      return true;
    }
    return false;
  }
  return { handle };
}
