// The fake T3's providers for the `providers` scenario (docs/design/ROUND-APP.md, R2): the `server.getConfig`
// entries and the `provider.auth.*`, `provider.install.*` and `server.refreshProviders` RPCs, as the real T3 answers them
// (the shapes are T3's own schemas: ProviderAuthState, ProviderInstallState, ProviderSetupError).
//   claudeAgent   installed, signed out; T3 can't sign it in (the gateway does, through the CLI)
//   codex         installed, signed in
//   cursor        disabled, not installed; T3 signs it in (a browser link)
//   antigravity   not installed; T3 installs it and signs it in
//   opencode      installed, signed in, no account details
// A test drives a flow to its end with `finishSignIn`, `stepInstall` and `failSignIn`; nothing here talks to a real
// provider. A running fixture does it over HTTP (`/fixture/providers/:id/finish-sign-in | fail-sign-in | step-install |
// credentials`, in fixture-t3.mts): `credentials` is a CLI having written its login, which the next
// `server.refreshProviders` for that instance finds, as T3 would.

export const PROVIDERS_SCENARIO = "providers";
/** The `providers` scenario's providers as Settings › Models shows them in use (`accountsSeed`). */
export const ACCOUNTS_SCENARIO = "accounts";

type Raw = Record<string, any>;
type AuthState = Record<string, any>;
type InstallState = Record<string, any>;
type Io = {
  exit(value: unknown): void;
  fail(error: object): void;
  chunk(value: unknown): void;
  /** Registers a stream the fake keeps pushing to until it is interrupted or the socket closes. */
  watch(key: string, send: (value: unknown) => void): () => void;
};

const seed = (): Raw[] => [
  {
    instanceId: "claudeAgent",
    driver: "claudeAgent",
    displayName: "Claude",
    enabled: true,
    installed: true,
    version: "2.1.0",
    status: "error",
    message: "Claude is not signed in. Run `claude auth login`.",
    auth: { status: "unauthenticated" },
    setup: { canAuthenticate: false, canInstall: false },
    models: [],
  },
  {
    instanceId: "codex",
    driver: "codex",
    displayName: "Codex",
    enabled: true,
    installed: true,
    version: "0.173.0",
    status: "ready",
    auth: { status: "authenticated", type: "chatgpt", label: "ChatGPT Plus", email: "sample@example.invalid" },
    setup: { canAuthenticate: false, canInstall: false },
    models: [],
  },
  {
    instanceId: "cursor",
    driver: "cursor",
    displayName: "Grok Build",
    enabled: false,
    installed: false,
    version: null,
    status: "disabled",
    message: "Grok Build is disabled in T3 Code settings.",
    auth: { status: "unknown", canLogout: true },
    setup: { canAuthenticate: true, canInstall: false },
    models: [],
  },
  {
    instanceId: "antigravity",
    driver: "antigravity",
    displayName: "Antigravity",
    enabled: true,
    installed: false,
    version: null,
    status: "warning",
    auth: { status: "unknown" },
    setup: { canAuthenticate: true, canInstall: true },
    models: [],
  },
  {
    instanceId: "opencode",
    driver: "opencode",
    displayName: "OpenCode",
    enabled: true,
    installed: true,
    version: "2.4.4",
    status: "ready",
    auth: { status: "authenticated" },
    setup: { canAuthenticate: false, canInstall: false },
    models: [],
  },
];

/** What is left of a plan, the shape T3 reports it in. */
const limits = (session: number, week: number) => ({
  checkedAt: new Date().toISOString(),
  windows: [
    {
      id: "five-hour",
      label: "Session",
      usedPercent: session,
      resetsAt: new Date(Date.now() + 2 * 3_600_000).toISOString(),
    },
    {
      id: "weekly",
      label: "Weekly",
      usedPercent: week,
      resetsAt: new Date(Date.now() + 3 * 86_400_000).toISOString(),
    },
  ],
});

/**
 * Every state an account's card can be in: a plan with room (Claude, which another account can be added of), one nearly used up and a second
 * account of the same provider (Codex), one signed out (Antigravity, whose sign-in `fail-sign-in` turns down), and what waits behind "Add
 * account": one T3 has off (Grok Build) and one not installed (OpenCode).
 */
const accountsSeed = (): Raw[] => {
  const [claude, codex, cursor, antigravity, opencode] = seed();
  const own = { canAuthenticate: true, canInstall: false };
  return [
    {
      ...codex,
      setup: own,
      usageLimits: limits(82, 40),
    },
    {
      ...claude,
      setup: own,
      status: "ready",
      message: undefined,
      auth: { status: "authenticated", type: "claude", label: "Claude Max", email: "sample@example.invalid" },
      usageLimits: limits(38, 21),
    },
    {
      ...codex,
      setup: own,
      instanceId: "codex_work",
      displayName: "ChatGPT work",
      auth: { status: "authenticated", type: "chatgpt", label: "ChatGPT Pro", email: "work@example.invalid" },
    },
    { ...antigravity, installed: true, version: "1.5.25", auth: { status: "unauthenticated" } },
    { ...cursor, installed: true, version: "1.0.0" },
    { ...opencode, installed: false, version: null, status: "warning", auth: { status: "unknown" } },
  ] as Raw[];
};

const INSTALL_STEPS = ["downloading", "extracting", "verifying", "succeeded"] as const;

const idleAuth = (id: string): AuthState => ({
  instanceId: id,
  phase: "idle",
  flowId: null,
  authorizationUrl: null,
  expiresAt: null,
  message: null,
  interaction: null,
  credentialOwner: "t3",
});
const setupError = (id: string, operation: string, detail: string) => ({
  _tag: "ProviderSetupError",
  instanceId: id,
  operation,
  detail,
});

export function createProviderFixture(scenario: string = PROVIDERS_SCENARIO) {
  const providers = scenario === ACCOUNTS_SCENARIO ? accountsSeed() : seed();
  /** T3's own settings of its instances (`providerInstances`): the accounts a person added, and what they changed. */
  const instances: Record<string, Raw> = {};
  const auth = new Map<string, AuthState>();
  const install = new Map<string, InstallState>();
  const watchers = new Set<{ key: string; send: (value: unknown) => void }>();
  /** Instances whose CLI has written its credentials: the next refresh of one finds them and signs it in. */
  const credentials = new Set<string>();
  /** Every provider RPC the fake received, in order. */
  const calls: { tag: string; payload: any }[] = [];
  let counter = 0;

  const provider = (id: string) => providers.find((entry) => entry.instanceId === id);
  const idleInstall = (id: string): InstallState => ({
    driver: provider(id)?.driver ?? id,
    operationId: null,
    phase: "idle",
    downloadedBytes: 0,
    totalBytes: null,
    version: null,
    installedVersion: null,
    canRemove: false,
    message: null,
  });
  const authOf = (id: string) => auth.get(id) ?? idleAuth(id);
  const installOf = (id: string) => install.get(id) ?? idleInstall(id);
  const push = (key: string, value: unknown) => {
    for (const watcher of watchers) if (watcher.key === key) watcher.send(value);
  };
  const setAuth = (id: string, patch: AuthState) => {
    auth.set(id, { ...authOf(id), ...patch });
    push(`auth:${id}`, authOf(id));
    return authOf(id);
  };
  const setInstall = (id: string, patch: InstallState) => {
    install.set(id, { ...installOf(id), ...patch });
    push(`install:${id}`, installOf(id));
    return installOf(id);
  };

  /** Handles one provider RPC; false when the tag isn't one of theirs. */
  function handle(tag: string, payload: any, io: Io): boolean {
    if (tag === "server.getSettings") return (io.exit({ providerInstances: instances }), true);
    const mutation = tag === "server.updateSettings" ? payload?.providerInstanceMutation : undefined;
    if (mutation) {
      calls.push({ tag, payload });
      const { operation, instanceId, instance } = mutation;
      if (operation === "create" && (instances[instanceId] || provider(instanceId)))
        return (io.fail(setupError(instanceId, "create", "That provider instance exists.")), true);
      if (operation === "remove") {
        delete instances[instanceId];
        const at = providers.findIndex((entry) => entry.instanceId === instanceId);
        if (at >= 0) providers.splice(at, 1);
      } else {
        instances[instanceId] = instance;
        const known = provider(instanceId);
        const main = provider(instance.driver);
        if (known) {
          Object.assign(known, {
            enabled: instance.enabled !== false,
            status: known.installed ? "error" : "warning",
            message: undefined,
            auth: { status: "unauthenticated" },
          });
        } else
          providers.push({
            ...main,
            instanceId,
            displayName: instance.displayName,
            status: "error",
            auth: { status: "unauthenticated" },
            usageLimits: undefined,
          });
      }
      return (io.exit({ providerInstances: instances }), true);
    }
    if (!tag.startsWith("provider.auth.") && !tag.startsWith("provider.install.") && tag !== "server.refreshProviders")
      return false;
    calls.push({ tag, payload });
    const id: string = payload?.instanceId;
    if (tag === "server.refreshProviders") {
      if (credentials.delete(id) && provider(id)) signIn(id);
      return (io.exit({ providers }), true);
    }
    const entry = provider(id);
    if (!entry) return (io.fail(setupError(String(id), tag, "No such provider instance.")), true);

    if (tag.startsWith("provider.auth.")) {
      if (!entry.setup.canAuthenticate)
        return (io.fail(setupError(id, tag.slice(14), "This provider does not support sign-in in T3 Code.")), true);
      if (tag === "provider.auth.subscribe") {
        io.chunk(authOf(id));
        return (io.watch(`auth:${id}`, io.chunk), true);
      }
      if (tag === "provider.auth.start") {
        const flowId = `flow-${++counter}`;
        const url = `https://fixture.invalid/authorize?flow=${flowId}`;
        return (
          io.exit(
            setAuth(id, {
              phase: "waiting",
              flowId,
              authorizationUrl: url,
              expiresAt: "2099-01-01T00:00:00.000Z",
              interaction: {
                type: "browser",
                id: `interaction-${counter}`,
                url,
                requiresConsent: false,
                acceptsCallback: true,
              },
            }),
          ),
          true
        );
      }
      if (tag === "provider.auth.logout") {
        Object.assign(entry, { status: "error", auth: { status: "unauthenticated" }, usageLimits: undefined });
        return (io.exit(setAuth(id, { phase: "idle", flowId: null, interaction: null, message: "Signed out." })), true);
      }
      const state = authOf(id);
      if (payload.flowId !== state.flowId)
        return (io.fail(setupError(id, tag.slice(14), "No such sign-in flow.")), true);
      if (tag === "provider.auth.cancel")
        return (io.exit(setAuth(id, { phase: "cancelled", interaction: null, authorizationUrl: null })), true);
      if (tag === "provider.auth.complete") {
        // The pasted callback URL: "bad" is what a wrong paste looks like.
        return (
          io.exit(
            payload.callbackUrl === "bad"
              ? setAuth(id, { phase: "failed", interaction: null, message: "That callback didn't match the sign-in." })
              : signIn(id),
          ),
          true
        );
      }
      if (tag === "provider.auth.respond") {
        const { response } = payload;
        if (response?.type === "browser" && response.action === "decline")
          return (io.exit(setAuth(id, { phase: "cancelled", interaction: null })), true);
        return (io.exit(state), true);
      }
      return (io.fail(setupError(id, tag.slice(14), "Not supported by the fixture.")), true);
    }

    // provider.install.*
    if (!entry.setup.canInstall)
      return (
        io.fail(setupError(id, tag.slice(17), "Managed installation is not available for this provider instance.")),
        true
      );
    if (tag === "provider.install.subscribe") {
      io.chunk(installOf(id));
      return (io.watch(`install:${id}`, io.chunk), true);
    }
    if (tag === "provider.install.start") {
      return (
        io.exit(
          setInstall(id, {
            operationId: `operation-${++counter}`,
            phase: "downloading",
            downloadedBytes: 10,
            totalBytes: 100,
            version: "1.5.25",
          }),
        ),
        true
      );
    }
    if (tag === "provider.install.cancel") return (io.exit(setInstall(id, { phase: "cancelled" })), true);
    return (io.fail(setupError(id, tag.slice(17), "Not supported by the fixture.")), true);
  }

  function signIn(id: string) {
    Object.assign(provider(id)!, {
      status: "ready",
      message: undefined,
      auth: { status: "authenticated", label: "Sample account", email: "sample@example.invalid" },
    });
    return setAuth(id, { phase: "succeeded", interaction: null, authorizationUrl: null, message: "Signed in." });
  }

  return {
    /** The entries `server.getConfig` lists (live: a finished flow changes them). */
    config: () => providers,
    calls,
    /** T3's settings of its instances, by id. */
    instances,
    handle,
    watch(key: string, send: (value: unknown) => void) {
      const watcher = { key, send };
      watchers.add(watcher);
      return () => void watchers.delete(watcher);
    },
    /** A CLI wrote its credentials: the instance is signed in when T3 next re-reads it. */
    leaveCredentials: (id: string) => void credentials.add(id),
    /** The person finished the sign-in in their browser. */
    finishSignIn: (id: string) => void signIn(id),
    failSignIn: (id: string, message: string) => void setAuth(id, { phase: "failed", interaction: null, message }),
    /** Moves the install along: downloading, extracting, verifying, succeeded (the provider becomes installed). */
    stepInstall(id: string) {
      const next = INSTALL_STEPS[INSTALL_STEPS.indexOf(installOf(id).phase) + 1] ?? INSTALL_STEPS[0];
      if (next === "succeeded") Object.assign(provider(id)!, { installed: true, version: "1.5.25", status: "ready" });
      setInstall(id, {
        phase: next,
        downloadedBytes: next === "downloading" ? 10 : 100,
        totalBytes: 100,
        installedVersion: next === "succeeded" ? "1.5.25" : null,
      });
    },
  };
}

export type ProviderFixture = ReturnType<typeof createProviderFixture>;
