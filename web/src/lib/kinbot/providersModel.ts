// What the app knows about a provider and what it offers for it (docs/design/ROUND-APP.md, R3). The shape is the
// gateway's `Provider` (server/providers.mts, docs/internals.md "Providers API"), built from T3's `server.getConfig`. This
// file only reads it: one status per provider, the button that fixes it, which providers can run a bot, and the view
// of an install or sign-in in progress. The calls and the live updates are `providers.ts`.
import { t } from "../i18n.ts";

export type ProviderAccount = { email: string | null; label: string | null; type: string | null };

/** What the person has to do next to finish a sign-in. */
export type ProviderInteraction =
  | { kind: "link"; url: string; acceptsCode: boolean; consent: boolean }
  | { kind: "device-code"; url: string; userCode: string }
  | { kind: "terminal"; output: string }
  | { kind: "credentials"; fields: { name: string; label: string; secret: boolean }[] };

export type TaskPhase = "starting" | "waiting" | "running" | "succeeded" | "failed" | "cancelled";

export type ProviderTask = {
  kind: "install" | "sign-in";
  via: "t3" | "cli";
  phase: TaskPhase;
  step: string | null;
  progress: { downloadedBytes: number; totalBytes: number | null } | null;
  interaction: ProviderInteraction | null;
  message: string | null;
  startedAt: string;
  expiresAt: string | null;
};

export type ProviderInfo = {
  id: string;
  driver: string;
  name: string;
  installed: boolean;
  version: string | null;
  enabled: boolean;
  status: string;
  message: string | null;
  signedIn: boolean;
  /** T3's word on who is signed in. Absent from an older gateway. */
  auth?: "authenticated" | "unauthenticated" | "unknown";
  account: ProviderAccount | null;
  canInstall: boolean;
  signIn: "t3" | "cli" | "none";
  /** What can be done with it here (provider-accounts.mts). Absent from an older gateway. */
  canSignOut?: boolean;
  canAddAnother?: boolean;
  canRemove?: boolean;
  task: ProviderTask | null;
};

export type ProviderEvent =
  { type: "task"; id: string; task: ProviderTask | null } | { type: "providers"; providers: ProviderInfo[] };

// ---------- status ----------

/** `ready`: it runs and nothing says it is signed out: nothing here can sign it in (its own app does), or T3 says `ready` and can't tell who is. */
export type ProviderStatus = "connected" | "ready" | "needs-sign-in" | "not-installed" | "off";

export function statusOf(provider: ProviderInfo): ProviderStatus {
  if (!provider.enabled) return "off";
  if (!provider.installed) return "not-installed";
  if (provider.signedIn) return "connected";
  // T3 says it runs and doesn't know who is signed in: that is not "signed out", and a bot can run on it.
  if (provider.signIn === "none" || (provider.status === "ready" && provider.auth === "unknown")) return "ready";
  return "needs-sign-in";
}

/** Whether a bot can run on it. */
export const canRun = (provider: ProviderInfo) => {
  const status = statusOf(provider);
  return status === "connected" || status === "ready";
};

/** A task the person still has something to do with: the dialog and the row follow it. */
export const isActive = (task: ProviderTask | null | undefined): boolean =>
  !!task && (task.phase === "starting" || task.phase === "waiting" || task.phase === "running");

export type ProviderAction = { kind: "sign-in" | "install"; label: string };
export type Tone = "good" | "warn" | "bad" | "quiet" | "busy";
export type ProviderRow = {
  status: ProviderStatus;
  /** The word in the chip: "Connected · sample@example.com", "Needs sign-in", "Not installed"… */
  label: string;
  tone: Tone;
  /** A second line when there is something to say (why it failed, T3's own note). */
  detail: string | null;
  /** The button that fixes it, or null. */
  action: ProviderAction | null;
};

const statusLabel = (status: ProviderStatus): string => t(`provider.status.${status}`);

/** One line for a task that failed, without ever repeating a link. */
const failure = (task: ProviderTask) =>
  `${task.kind === "install" ? t("provider.failInstall") : t("provider.failSignIn")}${task.message ? ` · ${task.message}` : ""}`;

export function rowOf(provider: ProviderInfo): ProviderRow {
  const status = statusOf(provider);
  const task = provider.task;
  if (task && isActive(task)) {
    const installing = task.kind === "install";
    return {
      status,
      label: installing ? t("provider.installing") : t("provider.signingIn"),
      tone: "busy",
      detail: null,
      action: { kind: task.kind, label: installing ? t("provider.view") : t("provider.continue") },
    };
  }
  const failed = task?.phase === "failed" ? failure(task) : null;
  const email = provider.account?.email ?? null;
  const base: Omit<ProviderRow, "action"> = {
    status,
    label: status === "connected" && email ? t("provider.connectedEmail", { email }) : statusLabel(status),
    tone: status === "connected" || status === "ready" ? "good" : status === "needs-sign-in" ? "warn" : "quiet",
    detail: failed ?? (status === "connected" ? (provider.account?.label ?? null) : null),
  };
  if (status === "needs-sign-in")
    return { ...base, action: { kind: "sign-in", label: failed ? t("provider.tryAgain") : t("provider.signIn") } };
  if (status === "not-installed" && provider.canInstall)
    return { ...base, action: { kind: "install", label: failed ? t("provider.tryAgain") : t("provider.install") } };
  return { ...base, tone: failed ? "bad" : base.tone, action: null };
}

// ---------- what a provider is, in a few words ----------

/** The onboarding's short line under a provider that isn't connected, by T3's instance id: which plan or app it uses. */
const providerHint = (id: string): string | undefined =>
  id === "claudeAgent" || id === "codex" || id === "antigravity" ? t(`provider.hint.${id}`) : undefined;

/** The hint goes before the row's own detail ("Uses Antigravity · Installing, 64%"); a connected provider and a failure keep their own words. */
export function withHint(provider: ProviderInfo, row: ProviderRow, detail: string): string {
  const hint = row.status === "connected" || provider.task?.phase === "failed" ? undefined : providerHint(provider.id);
  return [hint, detail].filter(Boolean).join(" · ");
}

// ---------- the accounts, as Settings shows them ----------

/** The order of the accounts: always the same, whatever order T3 lists them in. One this doesn't know comes after. */
const ORDER = ["claudeAgent", "codex", "antigravity", "cursor", "opencode", "kiro", "pi"];
const rank = (provider: ProviderInfo) => {
  const at = ORDER.indexOf(provider.driver);
  return at < 0 ? ORDER.length : at;
};
export const inOrder = (list: ProviderInfo[]): ProviderInfo[] =>
  list.toSorted(
    (a, b) =>
      rank(a) - rank(b) ||
      a.driver.localeCompare(b.driver) ||
      // The first account of a provider, then the others.
      Number(b.id === b.driver) - Number(a.id === a.driver) ||
      a.id.localeCompare(b.id),
  );

/** An account set up here: signed in, or one sign-in away, or being installed right now. The rest wait in "Add account". */
export const isSetUp = (provider: ProviderInfo) => {
  const status = statusOf(provider);
  return status === "connected" || status === "ready" || status === "needs-sign-in" || !!provider.task;
};

/** One entry per thing that can be connected (a driver), with the accounts of it that T3 has. */
export function byDriver(list: ProviderInfo[]): { driver: string; accounts: ProviderInfo[] }[] {
  const groups: { driver: string; accounts: ProviderInfo[] }[] = [];
  for (const provider of inOrder(list)) {
    const group = groups.find(({ driver, accounts }) =>
      // Every agent of T3's registry is something else.
      driver === "acpRegistry" ? accounts[0].id === provider.id : driver === provider.driver,
    );
    if (group) group.accounts.push(provider);
    else groups.push({ driver: provider.driver, accounts: [provider] });
  }
  return groups;
}

// ---------- who can run a bot ----------

/** The providers that can run a bot, by T3's instance id. Null until the gateway has answered: nothing is hidden then. */
export function runnableIds(list: ProviderInfo[] | null | undefined): Set<string> | null {
  if (!list) return null;
  return new Set(list.filter(canRun).map((provider) => provider.id));
}

/** What a picker may offer: T3's providers, minus the ones the gateway says can't run. All of them while it hasn't said. */
export function pickable<T extends { instanceId: string }>(
  providers: T[],
  list: ProviderInfo[] | null | undefined,
): T[] {
  const ids = runnableIds(list);
  if (!ids) return providers;
  // A provider T3 lists and the gateway doesn't know is left in: it is T3's word against nothing.
  const known = new Set((list ?? []).map((provider) => provider.id));
  return providers.filter((provider) => ids.has(provider.instanceId) || !known.has(provider.instanceId));
}

/** Whether the gateway has said this provider can run. False for one it doesn't list and while it hasn't answered. */
export const confirmedRuns = (list: ProviderInfo[] | null | undefined, instanceId: string) =>
  !!list?.some((provider) => provider.id === instanceId && canRun(provider));

/** Whether a model's provider can run it. True while nobody has said otherwise. */
export function runs(list: ProviderInfo[] | null | undefined, instanceId: string): boolean {
  const provider = list?.find((entry) => entry.id === instanceId);
  return !provider || canRun(provider);
}

/** The providers a picker shows dimmed: they can't run yet and something here fixes that. */
export const lockedProviders = (list: ProviderInfo[] | null | undefined) =>
  (list ?? []).filter((provider) => !canRun(provider) && rowOf(provider).action !== null);

/** The words on a dimmed provider's button. */
export const lockedLabel = (provider: ProviderInfo) =>
  statusOf(provider) === "not-installed" ? t("provider.installToUse") : t("provider.signInToUse");

// ---------- live updates ----------

/** The list with one task replaced (null clears it). The same list when nothing changed. */
export function withTask(list: ProviderInfo[] | null, id: string, task: ProviderTask | null): ProviderInfo[] | null {
  if (!list) return list;
  const at = list.findIndex((provider) => provider.id === id);
  if (at < 0 || list[at].task === task) return list;
  return list.map((provider, index) => (index === at ? { ...provider, task } : provider));
}

/**
 * A whole list from the gateway, with the tasks the page already holds that are still going. A list read just before a task
 * started can reach the page just after the task's own event; its empty `task` must not wipe the running one (a running
 * task ends with an event of its own, so nothing is held for good).
 */
export function keepRunning(next: ProviderInfo[], before: ProviderInfo[] | null): ProviderInfo[] {
  if (!before) return next;
  return next.map((provider) => {
    const held = before.find((entry) => entry.id === provider.id)?.task;
    return !provider.task && isActive(held) ? { ...provider, task: held ?? null } : provider;
  });
}

/** Whether two lists tell the same story about who can do what (a task moving along doesn't count). */
export function sameStates(a: ProviderInfo[] | null, b: ProviderInfo[] | null): boolean {
  if (!a || !b || a.length !== b.length) return a === b;
  return a.every((provider, index) => {
    const other = b[index];
    return (
      provider.id === other.id &&
      provider.installed === other.installed &&
      provider.enabled === other.enabled &&
      provider.signedIn === other.signedIn &&
      provider.account?.email === other.account?.email &&
      provider.status === other.status
    );
  });
}

// ---------- the flow in a dialog ----------

export type FlowKind = "sign-in" | "install";

export type FlowView =
  /** Nothing has started: the dialog asks for the task. */
  | { step: "idle" }
  | { step: "starting" }
  | { step: "link"; url: string; acceptsCode: boolean; consent: boolean; message: string | null }
  | { step: "device"; url: string; userCode: string }
  | { step: "terminal"; output: string }
  | { step: "credentials"; fields: { name: string; label: string; secret: boolean }[]; message: string | null }
  | { step: "working"; label: string }
  | { step: "installing"; label: string; percent: number | null }
  | { step: "connected"; who: string | null }
  | { step: "installed" }
  | { step: "failed"; message: string }
  | { step: "cancelled" };

const installStep = (step: string | null | undefined): string | undefined =>
  step === "downloading" || step === "extracting" || step === "verifying" ? t(`provider.step.${step}`) : undefined;

/** The percent of an install that has downloaded, or null when the size isn't known. */
export function percentOf(progress: ProviderTask["progress"]): number | null {
  if (!progress?.totalBytes || progress.totalBytes <= 0) return null;
  return Math.max(0, Math.min(100, Math.floor((progress.downloadedBytes / progress.totalBytes) * 100)));
}

/** "Connected" for an account: its e-mail, else its plan or name. */
export const whoOf = (account: ProviderAccount | null | undefined) => account?.email ?? account?.label ?? null;

/**
 * What the dialog shows for `kind`. `asked` is whether this dialog already asked for the task (its request may still be
 * on its way); a task of the other kind is not this flow's.
 */
export function viewOf(provider: ProviderInfo | undefined, kind: FlowKind, asked: boolean): FlowView {
  const task = provider?.task && provider.task.kind === kind ? provider.task : null;
  if (!task) {
    // The list says it is done, whatever the task did or doesn't say (a gateway that restarted forgot its tasks).
    if (kind === "sign-in" && provider?.signedIn) return { step: "connected", who: whoOf(provider.account) };
    if (kind === "install" && provider?.installed) return { step: "installed" };
    return asked ? { step: "starting" } : { step: "idle" };
  }
  if (task.phase === "succeeded")
    return kind === "sign-in" ? { step: "connected", who: whoOf(provider?.account) } : { step: "installed" };
  if (task.phase === "failed")
    return {
      step: "failed",
      message:
        kind === "sign-in" && /too long|expired/i.test(task.message ?? "")
          ? t("provider.flow.expired")
          : (task.message ?? t("provider.wrong")),
    };
  if (task.phase === "cancelled") return { step: "cancelled" };
  if (kind === "install") {
    return {
      step: "installing",
      label: installStep(task.step) || t("provider.installing"),
      percent: percentOf(task.progress),
    };
  }
  const interaction = task.interaction;
  if (interaction?.kind === "link")
    return {
      step: "link",
      url: interaction.url,
      acceptsCode: interaction.acceptsCode,
      consent: interaction.consent,
      message: task.message,
    };
  if (interaction?.kind === "device-code")
    return { step: "device", url: interaction.url, userCode: interaction.userCode };
  if (interaction?.kind === "terminal") return { step: "terminal", output: interaction.output };
  if (interaction?.kind === "credentials")
    return { step: "credentials", fields: interaction.fields, message: task.message };
  return task.phase === "starting" ? { step: "starting" } : { step: "working", label: t("provider.finishing") };
}

/** A link that is safe to hand to the browser: http or https only. */
export function safeUrl(url: string): string | null {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.href : null;
  } catch {
    return null;
  }
}
