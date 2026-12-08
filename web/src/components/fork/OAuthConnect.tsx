// fork: "Connect" right when adding an MCP server that signs in with OAuth (issue #82, part 2). The address is asked about as soon as it is
// whole (`useProbe`); a server that wants a sign-in gets a Connect button here, in the add dialog, instead of the sign-in turning up in a
// chat the first time a bot needs the server. Connect saves the server, then opens T3's own sign-in (`GatewaySignInDialog`, the flow the
// Connectors page already uses: open the sign-in page, finish by itself when the browser is on this machine, paste the address after).
//
// What T3 allows decides what Connect can do. The only sign-in T3 offers that doesn't need a running chat is its Labs MCP Gateway
// (`mcpGateway.*`, read through `GET /api/mcp` as `gateway.supported`). Without it, T3 signs a server in only when an agent session asks
// (`provider.mcpSignIn.*` takes a thread and its provider session), so the box says so, adds the server, and leaves the sign-in to the
// first chat that uses it. Nothing here can turn the Gateway on: T3 has no setting for it that Kinbot may write.
import { clsx } from "clsx";
import { Check, KeyRound, ShieldCheck, TriangleAlert } from "lucide-react";
import { useEffect, useState } from "react";
import { applyBots, signInHost, type BotsChoice, type Target } from "../../lib/fork/connectorsAdd";
import { gatewaySignIn, mcpApi, notifyMcpChange, type McpServerInput } from "../../lib/mcp";
import { Pill } from "../ui";
import { GatewaySignInDialog } from "../McpServers";
import { Skeleton } from "./Shimmer";
import { useProbe } from "./useProbe";

type Phase =
  | { kind: "idle" }
  | { kind: "saving" }
  | { kind: "signing" }
  | { kind: "connected" }
  | { kind: "later" }
  /** `saved`: the server is already added, so Try again goes straight to the sign-in. */
  | { kind: "failed"; reason: string; saved: boolean };

const words = (error: unknown, fallback: string) =>
  error instanceof Error && error.message ? error.message : fallback;

/** What Connect does at each step, for the tests and the screen reader. */
export const CONNECT_WORDS = {
  checking: "Checking whether it needs a sign-in…",
  open: "No sign-in needed.",
  signing: "Signing in…",
  connected: "Connected",
  later: "Added. This T3 Code can only sign a server in when a chat first uses it, so the sign-in page opens there.",
} as const;

export function OAuthConnect({
  address,
  name,
  build,
  choice,
  targets,
  environmentId,
  onAdded,
  onDone,
}: {
  /** What the person typed. */
  address: string;
  /** The name the server is saved under. */
  name: string;
  /** The body to save, with the OAuth client when the platform needs one; throws words when something is missing. */
  build: (client?: { clientId: string; clientSecret?: string }) => McpServerInput;
  choice: BotsChoice;
  targets: readonly Target[];
  environmentId?: string;
  onAdded: (names: string[]) => void;
  onDone: (name: string) => void;
}) {
  const { view, again } = useProbe(address);
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  // The name it was saved under: once it is in the list the panel's own name for it would become `name-2`, so every later step uses this.
  const [saved, setSaved] = useState<string | null>(null);
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  // Whether T3 here can sign a server in before a chat uses it. Asked once the server is known to want a sign-in.
  const oauth = view.kind === "result" && view.probe.status === "oauth";
  const [gateway, setGateway] = useState<boolean | null>(null);
  useEffect(() => {
    if (!oauth) return;
    let live = true;
    mcpApi.list(environmentId).then(
      (list) => live && setGateway(list.gateway?.supported === true),
      () => live && setGateway(false),
    );
    return () => {
      live = false;
    };
  }, [oauth, environmentId]);

  if (view.kind === "idle") return null;
  if (view.kind === "checking")
    return (
      <div
        role="status"
        aria-label={CONNECT_WORDS.checking}
        data-oauth="checking"
        className="shimmer-container flex items-center gap-2.5 rounded-xl border border-line px-3.5 py-3"
      >
        <Skeleton width={16} height={16} radius={5} />
        <Skeleton width={190} height={10} radius={5} />
      </div>
    );
  const probe = view.probe;
  if (probe.status === "open")
    return (
      <p data-oauth="open" className="flex items-center gap-2 text-[12.5px] text-text-subtle">
        <Check size={14} aria-hidden="true" /> {CONNECT_WORDS.open}
      </p>
    );
  if (probe.status === "credentials" || probe.status === "unreachable")
    return (
      <div
        data-oauth={probe.status}
        className="flex flex-wrap items-start gap-2.5 rounded-xl border border-line px-3.5 py-3 text-[12.5px] text-warn-text"
      >
        <TriangleAlert size={15} aria-hidden="true" className="mt-0.5 shrink-0" />
        <span className="min-w-0 flex-1">
          {probe.status === "unreachable" ? `Couldn't reach this address. ${probe.reason}` : probe.reason}
        </span>
        {probe.status === "unreachable" && (
          <button type="button" onClick={again} className="text-text-subtle underline-offset-2 hover:underline">
            Check again
          </button>
        )}
      </div>
    );

  const host = signInHost(probe.authorizationServer);
  const manual = probe.registration === "manual";
  const canSignIn = gateway === true;
  const connect = async () => {
    if (manual && !clientId.trim()) {
      setPhase({ kind: "failed", reason: "Enter the Client ID from their platform first.", saved: false });
      return;
    }
    setPhase({ kind: "saving" });
    try {
      const body = build(manual ? { clientId: clientId.trim(), ...(clientSecret ? { clientSecret } : {}) } : undefined);
      await mcpApi.save(name, body, environmentId);
      setSaved(name);
      if (choice.mode !== "all") await applyBots(name, choice, targets, environmentId);
      onAdded([name]);
      notifyMcpChange();
      setPhase(canSignIn ? { kind: "signing" } : { kind: "later" });
      if (!canSignIn) onDone(name);
    } catch (error) {
      setPhase({ kind: "failed", reason: words(error, "Couldn't add it."), saved: false });
    }
  };
  const afterSignIn = async () => {
    try {
      const gatewayNow = await mcpApi.gateway(environmentId);
      if (gatewaySignIn({ gateway: gatewayNow }, saved ?? name) === "signed-in") {
        setPhase({ kind: "connected" });
        onDone(saved ?? name);
      } else
        setPhase({ kind: "failed", reason: "The sign-in wasn't finished. Nothing was lost: try again.", saved: true });
    } catch {
      setPhase({
        kind: "failed",
        reason: "Kinbot couldn't tell whether the sign-in finished. Try again.",
        saved: true,
      });
    }
  };
  // Saved already: Try again goes straight to the sign-in.
  const retry = () => setPhase({ kind: "signing" });
  const failedAfterSaving = phase.kind === "failed" && phase.saved;

  return (
    <div
      data-oauth="needed"
      data-phase={phase.kind}
      className="flex flex-col gap-2.5 rounded-xl border border-line bg-fill-1 px-3.5 py-3"
    >
      <div className="flex items-start gap-3">
        <span
          aria-hidden="true"
          className={clsx("mt-0.5", phase.kind === "connected" ? "text-success-text" : "text-text-subtle")}
        >
          {phase.kind === "connected" ? <Check size={17} strokeWidth={2.6} /> : <ShieldCheck size={17} />}
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-[13.5px] font-semibold">
            {phase.kind === "connected" ? CONNECT_WORDS.connected : "This server asks you to sign in"}
          </p>
          <p className="text-[12.5px] leading-[18px] text-text-subtle">
            {phase.kind === "connected"
              ? `Signed in with ${host}. It is added, and bots can use it now.`
              : `You sign in on ${host}'s own page. Kinbot never sees your password.`}
          </p>
        </div>
        {phase.kind === "idle" || phase.kind === "failed" ? (
          <Pill
            onClick={() => (failedAfterSaving ? retry() : void connect())}
            disabled={gateway === null}
            className="max-md:h-11"
          >
            {phase.kind === "failed" ? "Try again" : canSignIn ? "Connect" : "Add now"}
          </Pill>
        ) : null}
      </div>
      {manual && phase.kind !== "connected" && phase.kind !== "later" && !failedAfterSaving && (
        <div data-oauth-client className="flex flex-col gap-2">
          <p className="flex items-start gap-1.5 text-[12.5px] leading-[18px] text-text-subtle">
            <KeyRound size={13} aria-hidden="true" className="mt-0.5 shrink-0" />
            {host} doesn't let apps register themselves. Create an OAuth client on their platform and paste its Client
            ID (and Client secret, if it has one).
          </p>
          <input
            aria-label="Client ID"
            value={clientId}
            onChange={(event) => setClientId(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                void connect();
              }
            }}
            autoComplete="off"
            spellCheck={false}
            placeholder="Client ID"
            className="settings-input h-9 font-mono text-[12.5px]"
          />
          <input
            aria-label="Client secret"
            value={clientSecret}
            onChange={(event) => setClientSecret(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                void connect();
              }
            }}
            type="password"
            autoComplete="off"
            spellCheck={false}
            placeholder="Client secret (optional)"
            className="settings-input h-9 font-mono text-[12.5px]"
          />
        </div>
      )}
      {gateway === false && phase.kind === "idle" && (
        <p data-oauth-limit className="text-[12.5px] leading-[18px] text-warn-text">
          This T3 Code can't start a sign-in before a chat uses the server. Kinbot adds it now; the sign-in page opens
          in the first chat that needs it.
        </p>
      )}
      {(phase.kind === "saving" || phase.kind === "signing") && (
        <p
          role="status"
          data-oauth-working
          className="shimmer-container flex items-center gap-2.5 text-[12.5px] text-text-subtle"
        >
          <Skeleton width={14} height={14} radius={5} />
          {phase.kind === "saving" ? "Adding it…" : CONNECT_WORDS.signing}
        </p>
      )}
      {phase.kind === "later" && (
        <p role="status" data-oauth-later className="text-[12.5px] leading-[18px] text-text-subtle">
          {CONNECT_WORDS.later}
        </p>
      )}
      {phase.kind === "failed" && (
        <p role="alert" data-oauth-failed className="text-[12.5px] leading-[18px] text-danger-text">
          {phase.reason}
        </p>
      )}
      {phase.kind === "signing" && (
        <GatewaySignInDialog
          key={saved ?? name}
          server={saved ?? name}
          environmentId={environmentId}
          onClose={() => void afterSignIn()}
        />
      )}
    </div>
  );
}
