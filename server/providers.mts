// The providers API's model and the controller behind it (docs/design/ROUND-APP.md, R2). The app shows every
// provider with its real state and can install it or sign in to it without a terminal.
//
// The data shape is `Provider`, built from T3's `server.getConfig` (state) with the gateway's own `task`: the install or
// sign-in in progress, or finished in the last minute. T3 does both for some providers (`provider.install.*`,
// `provider.auth.*`) and the gateway does them with the vendor's CLI for the rest (`providers-cli.mts`). The app
// sees one `task` either way. One task per provider at a time; asking for the one already running returns it.
import {
  CliUnavailable,
  cliAcceptsCode,
  cliCan,
  parseSignIn,
  stripAnsi,
  summarizeOutput,
  type CliAction,
  type CliProcess,
} from "./providers-cli.mts";
import { isFolderCopy } from "../shared/model.mts";

// ---------- the data shape ----------

export type ProviderAccount = { email: string | null; label: string | null; type: string | null };

/** What the person has to do next to finish a sign-in. */
export type ProviderInteraction =
  /** Open `url`. With `acceptsCode` the page it ends on shows a code to paste back; `consent`: T3 asks for a yes first. */
  | { kind: "link"; url: string; acceptsCode: boolean; consent: boolean }
  | { kind: "device-code"; url: string; userCode: string }
  | { kind: "terminal"; output: string }
  | { kind: "credentials"; fields: { name: string; label: string; secret: boolean }[] };

export type TaskPhase = "starting" | "waiting" | "running" | "succeeded" | "failed" | "cancelled";

export type ProviderTask = {
  kind: "install" | "sign-in";
  /** Who does the work: T3 itself, or the vendor's CLI run by the gateway. */
  via: "t3" | "cli";
  /** `waiting` is the person's turn (a link to open, a code to paste); `running` is the machine's. */
  phase: TaskPhase;
  /** T3's own step of an install: "downloading", "extracting", "verifying". */
  step: string | null;
  progress: { downloadedBytes: number; totalBytes: number | null } | null;
  interaction: ProviderInteraction | null;
  /** Why it failed, or null. Never holds a link. */
  message: string | null;
  startedAt: string;
  /** When a pending sign-in is stopped by itself. */
  expiresAt: string | null;
};

export type Provider = {
  /** T3's instance id. */
  id: string;
  driver: string;
  name: string;
  installed: boolean;
  version: string | null;
  enabled: boolean;
  /** T3's own word: "ready", "disabled", "warning", "error". */
  status: string;
  message: string | null;
  signedIn: boolean;
  /** T3's `auth.status`. "unknown" is T3 not knowing, which with a `ready` status is not the same as signed out. */
  auth: "authenticated" | "unauthenticated" | "unknown";
  account: ProviderAccount | null;
  /** Not installed, and T3 or the gateway can install it. */
  canInstall: boolean;
  /** Who signs in: T3, the vendor's CLI run by the gateway, or nobody (sign in with the provider's own tool). */
  signIn: "t3" | "cli" | "none";
  /** Signed in, and T3 can sign it out. */
  canSignOut: boolean;
  /** The app can add another account of the same provider (provider-accounts.mts). */
  canAddAnother: boolean;
  /** The app added it, so it can take it out. */
  canRemove: boolean;
  task: ProviderTask | null;
};

export type ProviderEvent =
  { type: "task"; id: string; task: ProviderTask | null } | { type: "providers"; providers: Provider[] };

/** What the person answers to a sign-in that waits: a pasted code, the answers to a form, or a yes/no. */
export type ProviderAnswer = { code?: string; values?: Record<string, string>; action?: "accept" | "decline" };

export class ProviderError extends Error {
  declare status: number;
  declare code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "ProviderError";
    this.status = status;
    this.code = code;
  }
}

/** The driver the app can add another account of (provider-accounts.mts). */
export const canHaveAnother = (driver: string) => driver === "claudeAgent";
/**
 * An account the app added is told from what T3 or the owner did by its id, so only that can be taken out from here. T3 makes an id from
 * the name it is given, every `-` turned to `_`, so the hyphen is what it never makes.
 */
export const ACCOUNT_PREFIX = "claudeAgent_kinbot-";
export const addedHere = (id: string) => id.startsWith(ACCOUNT_PREFIX);

/** T3's provider record as the app's `Provider`, without the task. */
export function toProvider(raw: any, t3Here = true): Omit<Provider, "task"> {
  const id = String(raw?.instanceId ?? "");
  const driver = String(raw?.driver ?? id);
  const installed = raw?.installed ?? raw?.status === "ready";
  const auth = raw?.auth ?? {};
  const signedIn = auth.status === "authenticated";
  const authState = signedIn || auth.status === "unauthenticated" ? auth.status : "unknown";
  const account =
    signedIn && (auth.email || auth.label || auth.type)
      ? { email: auth.email ?? null, label: auth.label ?? null, type: auth.type ?? null }
      : null;
  return {
    id,
    driver,
    name: String(raw?.displayName ?? id),
    installed: installed === true,
    version: typeof raw?.version === "string" ? raw.version : null,
    enabled: raw?.enabled === true,
    status: String(raw?.status ?? "unknown"),
    message: typeof raw?.message === "string" ? raw.message : null,
    signedIn,
    auth: authState,
    account,
    canInstall: installed !== true && (raw?.setup?.canInstall === true || cliCan(id, driver, "install")),
    signIn: raw?.setup?.canAuthenticate === true ? "t3" : cliCan(id, driver, "login") ? "cli" : "none",
    // T3 says no for some it can sign in to; where it doesn't say, the two go together.
    canSignOut: signedIn && (auth.canLogout ?? raw?.setup?.canAuthenticate) === true,
    canAddAnother: t3Here && installed === true && raw?.setup?.canAuthenticate === true && canHaveAnother(driver),
    canRemove: addedHere(id),
  };
}

// ---------- the controller ----------

type Rpc = {
  call(tag: string, payload: object, options?: { timeoutMs?: number }): Promise<any>;
  stream(tag: string, payload: unknown, onItem: (item: any) => void): { done: Promise<unknown>; cancel: () => void };
};

type Op = {
  id: string;
  kind: ProviderTask["kind"];
  via: ProviderTask["via"];
  task: ProviderTask;
  finished: boolean;
  finishedAt: number;
  /** T3's flow id (sign-in) or operation id (install). */
  flowId: string | null;
  /** T3's own interaction, which carries the id its answer needs. */
  raw: any;
  timer: ReturnType<typeof setTimeout> | undefined;
  /** Asks the work to stop: T3 cancels the flow, the CLI's process group is killed. */
  abort: () => Promise<void>;
  /** Lets go of what the gateway holds: T3's stream. */
  release: () => void;
  respond: ((answer: ProviderAnswer) => Promise<void>) | null;
};

/** The line a CLI prints when it waits for a pasted code. */
const PROMPT = /paste code here/i;
const CALL_MS = 15_000;
const REFRESH_MS = 30_000;
const ID_RE = /^[A-Za-z0-9_.-]{1,64}$/;
const hasControl = (text: string) => [...text].some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127);

const iso = (ms: number) => new Date(ms).toISOString();

/** T3's `ProviderSetupError` travels as JSON text in the error's message; its `detail` is the sentence to show. */
export function t3Detail(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  try {
    const parsed = JSON.parse(message);
    if (typeof parsed?.detail === "string") return parsed.detail.slice(0, 300);
  } catch {
    // not JSON
  }
  return message.slice(0, 300);
}

async function viaT3<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof ProviderError) throw error;
    throw new ProviderError(502, "t3-failed", t3Detail(error));
  }
}

/** Checks what the app sent as an answer; the same rules guard the CLI's stdin. */
export function parseAnswer(body: unknown): ProviderAnswer {
  const input = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  const answer: ProviderAnswer = {};
  if (input.code !== undefined) {
    const code = typeof input.code === "string" ? input.code.trim() : "";
    // A newline would end the CLI's line early and let the rest through as more input.
    if (!code || code.length > 4096 || hasControl(code))
      throw new ProviderError(400, "bad-code", "That code isn't valid.");
    answer.code = code;
  }
  if (input.action !== undefined) {
    if (input.action !== "accept" && input.action !== "decline")
      throw new ProviderError(400, "bad-action", "action must be accept or decline.");
    answer.action = input.action;
  }
  if (input.values !== undefined) {
    const values = input.values;
    if (
      !values ||
      typeof values !== "object" ||
      Array.isArray(values) ||
      Object.keys(values).length > 16 ||
      Object.entries(values).some(
        ([name, value]) => !ID_RE.test(name) || typeof value !== "string" || value.length > 16_384,
      )
    ) {
      throw new ProviderError(400, "bad-values", "values must be an object of short text fields.");
    }
    answer.values = values as Record<string, string>;
  }
  return answer;
}

/** T3's own interaction as the app's. */
const toInteraction = (state: any): ProviderInteraction | null => {
  const interaction = state?.interaction;
  if (interaction?.type === "browser") {
    return {
      kind: "link",
      url: interaction.url,
      acceptsCode: interaction.acceptsCallback === true,
      consent: interaction.requiresConsent === true,
    };
  }
  if (interaction?.type === "deviceCode")
    return { kind: "device-code", url: interaction.url, userCode: interaction.userCode };
  if (interaction?.type === "terminal") return { kind: "terminal", output: String(interaction.output ?? "") };
  if (interaction?.type === "credentials") return { kind: "credentials", fields: interaction.fields ?? [] };
  return state?.authorizationUrl
    ? { kind: "link", url: state.authorizationUrl, acceptsCode: false, consent: false }
    : null;
};

export function createProviders({
  rpc,
  cli,
  now = Date.now,
  ttlMs = 10 * 60_000,
  retainMs = 60_000,
  settleMs = 15_000,
  t3Here = () => true,
  log = () => {},
}: {
  rpc: () => Promise<Rpc>;
  /** Starts a CLI, or throws `CliUnavailable`. */
  cli: (action: CliAction) => CliProcess;
  now?: () => number;
  /** A pending sign-in (and a CLI install) is stopped after this long. */
  ttlMs?: number;
  /** A finished task stays in the list this long. */
  retainMs?: number;
  /** How long a request that starts a sign-in waits for its link. */
  settleMs?: number;
  /** Whether T3 runs on this computer. */
  t3Here?: () => boolean;
  log?: (line: string) => void;
}) {
  const ops = new Map<string, Op>();
  const starting = new Map<string, { kind: Op["kind"]; promise: Promise<Op> }>();
  const listeners = new Set<(event: ProviderEvent) => void>();

  function emit(event: ProviderEvent) {
    for (const listener of listeners) {
      try {
        listener(event);
      } catch (error) {
        log(`providers: a listener failed: ${error instanceof Error ? error.message : error}`);
      }
    }
  }
  function subscribe(listener: (event: ProviderEvent) => void) {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  }

  async function client(): Promise<Rpc> {
    try {
      return await rpc();
    } catch {
      throw new ProviderError(502, "t3-unavailable", "T3 isn't answering.");
    }
  }
  async function rawProviders(): Promise<any[]> {
    const c = await client();
    const config = await viaT3(() => c.call("server.getConfig", {}, { timeoutMs: CALL_MS }));
    return (Array.isArray(config?.providers) ? config.providers : []).filter(
      (raw: any) => !isFolderCopy(raw?.instanceId),
    );
  }
  const visible = (op: Op | undefined) => (op && (!op.finished || now() - op.finishedAt < retainMs) ? op.task : null);

  async function list(): Promise<Provider[]> {
    return (await rawProviders()).map((raw) => ({
      ...toProvider(raw, t3Here()),
      task: visible(ops.get(String(raw?.instanceId))),
    }));
  }
  /** Tells every page what the list is now. */
  async function announce() {
    emit({ type: "providers", providers: await list() });
  }
  async function find(id: string) {
    if (!ID_RE.test(id)) throw new ProviderError(404, "unknown-provider", "No such provider.");
    const raw = (await rawProviders()).find((entry) => entry?.instanceId === id);
    if (!raw) throw new ProviderError(404, "unknown-provider", "No such provider.");
    return { raw, provider: toProvider(raw) };
  }

  /** T3 re-reads one provider, so the next list says what is true now. Whether it did. */
  async function refresh(id: string): Promise<boolean> {
    try {
      await (await client()).call("server.refreshProviders", { instanceId: id }, { timeoutMs: REFRESH_MS });
      return true;
    } catch (error) {
      log(`providers: couldn't refresh ${id}: ${t3Detail(error)}`);
      return false;
    }
  }

  // ---------- one task ----------

  function register(id: string, kind: Op["kind"], via: Op["via"], timed: boolean): Op {
    const startedAt = now();
    const op: Op = {
      id,
      kind,
      via,
      finished: false,
      finishedAt: 0,
      flowId: null,
      raw: null,
      timer: undefined,
      abort: async () => {},
      release: () => {},
      respond: null,
      task: {
        kind,
        via,
        phase: "starting",
        step: null,
        progress: null,
        interaction: null,
        message: null,
        startedAt: iso(startedAt),
        expiresAt: timed ? iso(startedAt + ttlMs) : null,
      },
    };
    if (timed) {
      op.timer = setTimeout(
        () =>
          void finish(
            op,
            "failed",
            kind === "sign-in"
              ? "The sign-in took too long and was stopped."
              : "The installation took too long and was stopped.",
            true,
          ),
        ttlMs,
      );
      op.timer.unref?.();
    }
    ops.set(id, op);
    emit({ type: "task", id, task: op.task });
    return op;
  }

  function update(op: Op, patch: Partial<ProviderTask>) {
    if (op.finished) return;
    op.task = { ...op.task, ...patch };
    emit({ type: "task", id: op.id, task: op.task });
  }

  /** Ends a task once. `stop`: the work is still going and has to be stopped (cancel, expiry); else it ended by itself. */
  async function finish(op: Op, phase: "succeeded" | "failed" | "cancelled", message: string | null, stop = false) {
    if (op.finished) return;
    op.finished = true;
    op.finishedAt = now();
    clearTimeout(op.timer);
    op.task = { ...op.task, phase, message, interaction: null, expiresAt: null };
    if (stop) await op.abort().catch((error) => log(`providers: couldn't stop ${op.id}: ${t3Detail(error)}`));
    op.release();
    if (phase === "succeeded") await refresh(op.id);
    emit({ type: "task", id: op.id, task: op.task });
    if (phase === "succeeded") emit({ type: "providers", providers: await list().catch(() => []) });
  }

  // A second request for what is already starting or running shares it; for something else, it waits its turn.
  async function begin(id: string, kind: Op["kind"], start: () => Promise<Op>): Promise<Op> {
    const active = ops.get(id);
    const pending = starting.get(id);
    const current = active && !active.finished ? active : null;
    const busy = (other: Op["kind"]) =>
      new ProviderError(409, "busy", `This provider is already ${other === "install" ? "installing" : "signing in"}.`);
    if (current) {
      if (current.kind === kind) return current;
      throw busy(current.kind);
    }
    if (pending) {
      if (pending.kind === kind) return pending.promise;
      throw busy(pending.kind);
    }
    const promise = start().finally(() => starting.delete(id));
    starting.set(id, { kind, promise });
    return promise;
  }

  /** Resolves with the task once it has something to show (a link, a result), or after `settleMs`. */
  function settle(op: Op): Promise<ProviderTask> {
    if (op.task.phase !== "starting") return Promise.resolve(op.task);
    return new Promise((resolve) => {
      const done = () => {
        off();
        clearTimeout(timer);
        resolve(op.task);
      };
      const off = subscribe(
        (event) => event.type === "task" && event.id === op.id && event.task?.phase !== "starting" && done(),
      );
      const timer = setTimeout(done, settleMs);
      timer.unref?.();
    });
  }

  // ---------- through the vendor's CLI ----------

  function runCli(
    op: Op,
    proc: CliProcess,
    { device = false, acceptsCode = false }: { device?: boolean; acceptsCode?: boolean },
  ) {
    let output = "";
    // What the CLI printed since the last code went in: a prompt in it means the code wasn't taken.
    let afterCode: string | null = null;
    let asked: ProviderInteraction | null = null;
    proc.onOutput((text) => {
      output = (output + text).slice(-16_384);
      if (afterCode !== null && !op.finished && op.task.phase === "running" && op.task.interaction === null) {
        afterCode = (afterCode + text).slice(-1024);
        if (PROMPT.test(stripAnsi(afterCode))) {
          afterCode = null;
          return update(op, {
            phase: "waiting",
            interaction: asked,
            message: "That code wasn't accepted. Open the link again and paste the new code.",
          });
        }
      }
      if (op.finished || op.kind !== "sign-in" || op.task.phase !== "starting") return;
      const hint = parseSignIn(output, { device });
      if (!hint) return;
      asked = hint.userCode
        ? { kind: "device-code", url: hint.url, userCode: hint.userCode }
        : { kind: "link", url: hint.url, acceptsCode, consent: false };
      update(op, { phase: "waiting", interaction: asked });
    });
    op.abort = () => proc.kill();
    if (acceptsCode) {
      op.respond = async (answer) => {
        if (!answer.code) throw new ProviderError(400, "bad-code", "Paste the code the page shows.");
        proc.write(`${answer.code}\n`);
        afterCode = "";
        update(op, { phase: "running", interaction: null, message: null });
      };
    }
    void proc.exited.then((exit) => {
      if (op.finished) return;
      if (exit.error) return void finish(op, "failed", "Couldn't run it on this machine.");
      if (exit.code === 0) return void finish(op, "succeeded", null);
      void finish(op, "failed", summarizeOutput(output, `It stopped with code ${exit.code ?? exit.signal}.`));
    });
    if (op.kind === "install") update(op, { phase: "running" });
  }

  function startCli(action: CliAction) {
    try {
      return cli(action);
    } catch (error) {
      if (error instanceof CliUnavailable) throw new ProviderError(409, error.code, error.message);
      throw new ProviderError(500, "cli-failed", "Couldn't start it on this machine.");
    }
  }

  // ---------- through T3 ----------

  /** One state T3 reports for a sign-in. A state of another flow, or an idle one, is not about this task. */
  function applyAuth(op: Op, state: any) {
    if (op.finished || !state) return;
    if (state.flowId && op.flowId && state.flowId !== op.flowId) return;
    if (state.flowId) op.flowId = state.flowId;
    const message = typeof state.message === "string" ? state.message : null;
    switch (state.phase) {
      case "starting":
        return update(op, { phase: "starting" });
      case "waiting":
        op.raw = state.interaction ?? null;
        return update(op, { phase: "waiting", interaction: toInteraction(state), message });
      case "verifying":
        return update(op, { phase: "running", interaction: null });
      case "succeeded":
        return void finish(op, "succeeded", null);
      case "failed":
        return void finish(op, "failed", message ?? "The sign-in failed.");
      case "cancelled":
        return void finish(op, "cancelled", null);
    }
  }

  function applyInstall(op: Op, state: any) {
    if (op.finished || !state) return;
    if (state.operationId && op.flowId && state.operationId !== op.flowId) return;
    if (state.operationId) op.flowId = state.operationId;
    const message = typeof state.message === "string" ? state.message : null;
    switch (state.phase) {
      case "downloading":
      case "extracting":
      case "verifying":
        return update(op, {
          phase: "running",
          step: state.phase,
          progress: { downloadedBytes: Number(state.downloadedBytes) || 0, totalBytes: state.totalBytes ?? null },
        });
      case "succeeded":
        return void finish(op, "succeeded", null);
      case "failed":
        return void finish(op, "failed", message ?? "The installation failed.");
      case "cancelled":
        return void finish(op, "cancelled", null);
    }
  }

  /** Follows T3's stream for the task until it ends; a stream that dies ends the task. */
  function follow(op: Op, c: Rpc, tag: string, apply: (op: Op, state: any) => void) {
    const stream = c.stream(tag, { instanceId: op.id }, (state) => apply(op, state));
    op.release = () => {
      try {
        stream.cancel();
      } catch {
        // the socket is already closed
      }
    };
    stream.done.then(
      () => {},
      (error) => void finish(op, "failed", `T3 stopped reporting: ${t3Detail(error)}`),
    );
  }

  async function respondT3(op: Op, c: Rpc, answer: ProviderAnswer) {
    const raw = op.raw;
    const base = { instanceId: op.id, flowId: op.flowId };
    const respond = (response: object) =>
      c.call("provider.auth.respond", { ...base, interactionId: raw.id, response }, { timeoutMs: CALL_MS });
    let state: any;
    if (raw?.type === "browser" && answer.action) state = await respond({ type: "browser", action: answer.action });
    else if (raw?.type === "browser" && raw.acceptsCallback && answer.code) {
      state = await c.call("provider.auth.complete", { ...base, callbackUrl: answer.code }, { timeoutMs: CALL_MS });
    } else if (raw?.type === "terminal" && answer.code)
      state = await respond({ type: "terminal", data: `${answer.code}\r` });
    else if (raw?.type === "credentials" && answer.values)
      state = await respond({ type: "credentials", values: answer.values });
    else throw new ProviderError(409, "nothing-to-answer", "This sign-in isn't waiting for that.");
    applyAuth(op, state);
  }

  async function startT3SignIn(id: string, input: Record<string, unknown>): Promise<Op> {
    const c = await client();
    const methodId = typeof input.methodId === "string" && ID_RE.test(input.methodId) ? input.methodId : undefined;
    const state = await viaT3(() =>
      c.call("provider.auth.start", { instanceId: id, ...(methodId ? { methodId } : {}) }, { timeoutMs: CALL_MS }),
    );
    const op = register(id, "sign-in", "t3", true);
    op.flowId = state?.flowId ?? null;
    op.abort = async () => {
      if (op.flowId)
        await c.call("provider.auth.cancel", { instanceId: id, flowId: op.flowId }, { timeoutMs: CALL_MS });
    };
    op.respond = (answer) => viaT3(() => respondT3(op, c, answer));
    applyAuth(op, state);
    if (!op.finished) follow(op, c, "provider.auth.subscribe", applyAuth);
    return op;
  }

  async function startT3Install(id: string): Promise<Op> {
    const c = await client();
    const state = await viaT3(() => c.call("provider.install.start", { instanceId: id }, { timeoutMs: CALL_MS }));
    const op = register(id, "install", "t3", false);
    op.flowId = state?.operationId ?? null;
    op.abort = async () => {
      if (op.flowId)
        await c.call("provider.install.cancel", { instanceId: id, operationId: op.flowId }, { timeoutMs: CALL_MS });
    };
    applyInstall(op, state);
    if (!op.finished) follow(op, c, "provider.install.subscribe", applyInstall);
    return op;
  }

  // ---------- what the routes call ----------

  return {
    list,
    subscribe,

    async install(id: string): Promise<ProviderTask> {
      const op = await begin(id, "install", async () => {
        const { raw, provider } = await find(id);
        if (provider.installed)
          throw new ProviderError(409, "already-installed", `${provider.name} is already installed.`);
        if (!provider.canInstall)
          throw new ProviderError(409, "cannot-install", `${provider.name} can't be installed from here.`);
        if (raw.setup?.canInstall === true) return startT3Install(id);
        const proc = startCli({ driver: provider.driver, kind: "install" });
        const started = register(id, "install", "cli", true);
        runCli(started, proc, {});
        return started;
      });
      return op.task;
    },

    /**
     * `remote`: the request didn't come from this machine. Codex's browser sign-in comes back to the server's own
     * localhost:1455, which a phone can't reach (and the process would hold the port until it expires), so it signs in
     * with a device code instead.
     */
    async signIn(id: string, body: unknown = {}, { remote = false }: { remote?: boolean } = {}): Promise<ProviderTask> {
      const input = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
      if (input.method !== undefined && input.method !== "browser" && input.method !== "device") {
        throw new ProviderError(400, "bad-method", "method must be browser or device.");
      }
      const op = await begin(id, "sign-in", async () => {
        const { provider } = await find(id);
        if (provider.signIn === "none")
          throw new ProviderError(409, "cannot-sign-in", `${provider.name} can't be signed in to from here.`);
        if (provider.signIn === "t3") return startT3SignIn(id, input);
        const device = provider.driver === "codex" && (input.method === "device" || remote);
        const proc = startCli({ driver: provider.driver, kind: "login", method: device ? "device" : "browser" });
        const started = register(id, "sign-in", "cli", true);
        runCli(started, proc, { device, acceptsCode: cliAcceptsCode(provider.driver) });
        return started;
      });
      return settle(op);
    },

    /** The person's answer to a sign-in that waits. */
    async answer(id: string, body: unknown): Promise<ProviderTask> {
      await starting.get(id)?.promise.catch(() => {});
      const op = ops.get(id);
      if (!op || op.finished || op.kind !== "sign-in")
        throw new ProviderError(409, "no-sign-in", "No sign-in is waiting for an answer.");
      if (!op.respond || op.task.phase !== "waiting")
        throw new ProviderError(409, "nothing-to-answer", "This sign-in isn't waiting for that.");
      await op.respond(parseAnswer(body));
      return op.task;
    },

    /** Stops the sign-in, and the CLI process with it. Answers once it is gone. */
    async cancelSignIn(id: string): Promise<ProviderTask | null> {
      await starting.get(id)?.promise.catch(() => {});
      const op = ops.get(id);
      if (op && !op.finished && op.kind === "sign-in") await finish(op, "cancelled", null, true);
      return visible(ops.get(id));
    },

    /** Signs out of an account T3 keeps the sign-in of. The bots on it stop working until somebody signs in again. */
    async signOut(id: string): Promise<void> {
      const { provider } = await find(id);
      if (!provider.canSignOut)
        throw new ProviderError(409, "cannot-sign-out", `${provider.name} can't be signed out of from here.`);
      const active = ops.get(id);
      if ((active && !active.finished) || starting.has(id))
        throw new ProviderError(409, "busy", "This provider is already signing in.");
      const c = await client();
      await viaT3(() => c.call("provider.auth.logout", { instanceId: id }, { timeoutMs: REFRESH_MS }));
      ops.delete(id);
      await refresh(id);
      await announce();
    },

    refresh,
    announce,
    /** The provider is gone: another of the same id starts with no task of this one's. */
    forget: (id: string) => void ops.delete(id),

    /** The gateway is stopping: no CLI the app started outlives it. T3's own work goes on without us. */
    async close() {
      await Promise.all(
        [...ops.values()]
          .filter((op) => !op.finished)
          .map(async (op) => {
            clearTimeout(op.timer);
            op.release();
            if (op.via === "cli") await op.abort().catch(() => {});
          }),
      );
    },
  };
}

export type Providers = ReturnType<typeof createProviders>;
