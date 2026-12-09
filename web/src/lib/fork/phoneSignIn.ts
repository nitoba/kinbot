// fork: signing in to a connected app from the phone (issue #72, boards `20 · Phone sign-in`). Kinbot does the OAuth itself over remote access, so
// the sign-in comes back to the Tailscale or Cloudflare address the person is on, not to `localhost`. This is the client side of
// server/fork-oauth-routes.mts: the calls, and what each way a sign-in can end says. No React here, so the words and the steps are tested alone.

export type FlowFailure =
  | { reason: "wrong-address"; sentTo: string | null }
  | { reason: "redirect-rejected" }
  | { reason: "refused" }
  | { reason: "delivery" }
  | { reason: "unsupported" }
  | { reason: "unreachable" };

export type FlowState = "waiting" | "connected" | "elsewhere" | "failed" | "cancelled" | "expired";
export type Flow = {
  /** Empty when the sign-in never started (the answer is a failure). */
  id: string;
  server: string;
  state: FlowState;
  expiresAt: string;
  authorizationUrl: string | null;
  returnAddress: { host: string; via: string; label: string };
  /** The host of the sign-in page, kept after the link is gone. */
  providerHost: string;
  connectedAt: string | null;
  failure: FlowFailure | null;
};

/** The server said no with a code the sheet reads (`local`, `no-remote-access`, `unlisted-address`, `other-machine`, `gone`). */
export class OAuthError extends Error {
  code: string | null;
  constructor(message: string, code: string | null) {
    super(message);
    this.code = code;
  }
}

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(path, {
    ...init,
    headers: init.body ? { "content-type": "application/json" } : undefined,
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok)
    throw new OAuthError(body.error ?? `HTTP ${response.status}`, typeof body.code === "string" ? body.code : null);
  return body as T;
}

export const oauthApi = {
  start: (server: string) => call<Flow>("/api/oauth/start", { method: "POST", body: JSON.stringify({ server }) }),
  status: (id: string) => call<Flow>(`/api/oauth/flows/${encodeURIComponent(id)}`),
  cancel: (id: string) => call<Flow>(`/api/oauth/flows/${encodeURIComponent(id)}`, { method: "DELETE" }),
  /** The servers Kinbot signed in once whose refresh token was refused: they need the person again. */
  needs: () => call<{ servers: string[]; signedIn: { server: string; at: string }[] }>("/api/oauth/needs"),
};

// ---- What the sheet shows ----

/** Which screen the sheet is on (`GET /api/oauth/return-address` says where a sign-in would come back to; `start` checks it itself and answers 409 with a `code`). `legacy` is T3's own sign-in, for the computer Kinbot runs on and for a server Kinbot can't sign in itself. */
export type SheetState =
  | { kind: "legacy"; why: "local" | "unsupported" | "other-machine" }
  | { kind: "no-remote"; reason: "no-remote-access" | "unlisted-address" }
  | { kind: "starting" }
  | { kind: "waiting"; flow: Flow; opened: boolean }
  | { kind: "connected"; flow: Flow }
  | { kind: "elsewhere"; flow: Flow }
  | { kind: "failed"; flow: Flow | null; failure: FlowFailure | { reason: "network" } }
  | { kind: "expired" }
  | { kind: "cancelled" };

/** The sheet after the server's answer about a flow. */
export function afterFlow(flow: Flow, opened: boolean): SheetState {
  switch (flow.state) {
    case "waiting":
      return { kind: "waiting", flow, opened };
    case "connected":
      return { kind: "connected", flow };
    case "elsewhere":
      return { kind: "elsewhere", flow };
    case "cancelled":
      return { kind: "cancelled" };
    case "expired":
      return { kind: "expired" };
    default:
      // A sign-in Kinbot can't do itself isn't a failure the person can fix: T3's sign-in is offered instead.
      return flow.failure?.reason === "unsupported"
        ? { kind: "legacy", why: "unsupported" }
        : { kind: "failed", flow, failure: flow.failure ?? { reason: "refused" } };
  }
}

/** The three steps of a sign-in and how far along each is, for the list under the title. */
export type StepState = "done" | "current" | "later";
export function stepsOf(state: SheetState): [StepState, StepState, StepState] {
  if (state.kind === "connected") return ["done", "done", "done"];
  if (state.kind === "waiting") return state.opened ? ["done", "current", "later"] : ["current", "later", "later"];
  return ["current", "later", "later"];
}

const NAMES: Record<string, string> = {
  "google.com": "Google",
  "googleapis.com": "Google",
  "github.com": "GitHub",
  "notion.so": "Notion",
  "notion.com": "Notion",
  "linear.app": "Linear",
  "atlassian.com": "Atlassian",
  "slack.com": "Slack",
  "microsoft.com": "Microsoft",
  "microsoftonline.com": "Microsoft",
};

/** Who the sign-in page belongs to, as a person says it ("Google"), from the page's address. */
export function providerName(authorization: string | null | undefined, fallback = "The sign-in page"): string {
  const text = authorization ? (authorization.includes("://") ? authorization : `https://${authorization}`) : "";
  const host = (URL.canParse(text) ? new URL(text).hostname : "").replace(/^\[|\]$/g, "").toLowerCase();
  if (!host) return fallback;
  const parts = host.split(".");
  const registrable = parts.length <= 2 ? host : parts.slice(-2).join(".");
  if (NAMES[registrable]) return NAMES[registrable];
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host) || parts.length < 2) return host;
  return registrable.split(".")[0]!.replace(/^./, (letter) => letter.toUpperCase());
}

/** "Atlas", "Atlas and Dev", "Atlas, Dev and 2 more". */
export function nameList(names: readonly string[], limit = 3): string {
  if (!names.length) return "your bots";
  if (names.length === 1) return names[0]!;
  if (names.length <= limit) return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
  return `${names.slice(0, limit - 1).join(", ")} and ${names.length - (limit - 1)} more`;
}

const cap = (text: string) => text.replace(/^./, (letter) => letter.toUpperCase());

/** The text of the failure card ("Couldn't finish signing in to Gmail") for each way a sign-in fails. */
export function failureWords(
  failure: FlowFailure | { reason: "network" },
  { app, provider, expected }: { app: string; provider: string; expected: string | null },
): { title: string; body: string; again: boolean } {
  const title = `Couldn't finish signing in to ${app}`;
  switch (failure.reason) {
    case "wrong-address": {
      const sentTo = failure.sentTo ?? "an address this phone can't open";
      const back = expected ? `Kinbot asks ${provider} to return to ${expected}.` : "";
      return {
        title,
        body: `${cap(provider)} sent you back to ${sentTo}, which only opens on your computer. ${back} Try again.`
          .replace(/\s+/g, " ")
          .trim(),
        again: true,
      };
    }
    case "redirect-rejected":
      return {
        title,
        body: `${cap(provider)} didn't accept ${expected ?? "this address"} as the place to send you back. Sign in on your computer instead.`,
        again: false,
      };
    case "delivery":
      return {
        title,
        body: `${cap(provider)} accepted the sign-in, but T3 Code didn't take it. Check that T3 Code is running, then try again.`,
        again: true,
      };
    case "unreachable":
    case "network":
      return { title, body: `Kinbot couldn't reach ${provider}. Check the connection and try again.`, again: true };
    default:
      return {
        title,
        body: `${cap(provider)} turned the sign-in down. Nothing was connected: try again.`,
        again: true,
      };
  }
}

/** Where a sign-in can't start from this page, and what to do. */
export function noRemoteWords(reason: "no-remote-access" | "unlisted-address"): {
  title: string;
  body: string;
  setup: boolean;
} {
  return reason === "no-remote-access"
    ? {
        title: "Signing in from your phone needs remote access",
        body: "The app has to send you back to Kinbot, and outside home only Tailscale or Cloudflare can reach it.",
        setup: true,
      }
    : {
        title: "Open Kinbot by its remote address",
        body: "This page was opened by an address Kinbot isn't set up on, so the sign-in couldn't come back to it. Open Kinbot from its Tailscale or Cloudflare link.",
        setup: false,
      };
}

/** The clock time of a connected flow, "9:12", in the viewer's own zone. */
export function timeOf(iso: string | null | undefined): string {
  const at = iso ? new Date(iso) : null;
  return at && !Number.isNaN(at.getTime())
    ? at.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
    : "just now";
}
