// What the onboarding page shows for the guide's state and what is true now (docs/design/ROUND-APP.md, R6). The state
// (shared/onboarding.mts) says where the person is and what they settled; `Live` is what the app can see this moment:
// whether T3 answers, which providers can run a bot, whether the app is installed, whether notifications are on. The rail, the
// locks, the copy and the footer's rules are functions of the two, so the page draws and decides nothing.
import { t } from "../i18n.ts";
import { STEPS, type OnboardingState, type StepId } from "../../../../shared/onboarding.mts";
import type { CrewEvent } from "./crewReactions.ts";
import { canRun, isActive, type ProviderInfo } from "./providersModel.ts";

export type T3Link = "connecting" | "open" | "down";

/** What is true now, derived and never stored. */
export type Live = {
  t3: T3Link;
  /** The providers' list has been read once. */
  providersKnown: boolean;
  /** The names of the providers that can run a bot. */
  connected: string[];
  installed: boolean;
  /** The first bot's name, when it exists. */
  botName: string | null;
  /** How many tools other apps on this computer hold that could be imported; null until the search is over (0 if it failed), and where nobody asked. */
  toolsFound: number | null;
  /** The install has an account: "Create your access" was the guide's first step and is done (issue #240). */
  account?: boolean;
  /** The guide is open on a phone: its phone step installs the app too, so "Install the app" is left out (issue #288). */
  phone?: boolean;
};

export const noLive: Live = {
  t3: "connecting",
  providersKnown: false,
  connected: [],
  installed: false,
  botName: null,
  toolsFound: null,
};

export type StepCopy = { title: string; lede: string };

/** A step's title and lede, in the current language (read when drawn: the language can change). */
export const copyOf = (step: StepId): StepCopy => ({
  title: t(`onboarding.step.${step}.title`),
  lede: t(`onboarding.step.${step}.lede` as "onboarding.step.t3.lede"),
});

/** The rail's short titles. */
export const railTitle = (step: StepId): string => t(`onboarding.step.${step}.title`);

export type RailStatus = "done" | "current" | "next" | "locked" | "skipped";
/** The rail's first row, "Create your access", is not one of the guide's steps: the gateway keeps no state for it. */
export const ACCOUNT_ROW = "account" as const;
export type RailItem = {
  id: StepId | typeof ACCOUNT_ROW;
  number: number;
  title: string;
  status: RailStatus;
  sub: string | null;
  tone: "good" | "bad" | null;
};

/** Why a step can't be opened yet, in a few words for the rail, or null. Steps after T3 wait for T3; the bot waits for an AI account. */
export function lockedBy(step: StepId, live: Live): string | null {
  if (step === "t3") return null;
  if (live.t3 !== "open") return step === "providers" ? t("onboarding.locked.t3") : "";
  if (step === "bot" && live.providersKnown && live.connected.length === 0) return t("onboarding.locked.account");
  return null;
}

const skippedLine = (step: StepId): string | null =>
  step === "providers" || step === "bot"
    ? t("onboarding.skipped.later")
    : step === "connect"
      ? t("onboarding.skipped.connect")
      : step === "app"
        ? t("onboarding.skipped.install")
        : step === "notify"
          ? t("onboarding.skipped.notify")
          : null;

function subOf(step: StepId, status: RailStatus, state: OnboardingState, live: Live): string | null {
  if (status === "skipped") return skippedLine(step);
  const lock = lockedBy(step, live);
  if (status === "locked") return lock || null;
  switch (step) {
    case "t3":
      if (status === "done") return t("onboarding.sub.connected");
      return live.t3 === "open"
        ? t("onboarding.sub.connected")
        : live.t3 === "down"
          ? t("onboarding.sub.notAnswering")
          : t("onboarding.sub.checking");
    case "providers":
      if (status === "next") return null;
      if (live.connected.length === 0) return status === "current" ? t("onboarding.sub.noneYet") : null;
      return status === "done" && live.connected.length === 1
        ? t("onboarding.sub.oneConnected", { name: live.connected[0]! })
        : t("onboarding.sub.connectedCount", { count: live.connected.length });
    case "bot":
      if (status === "current" && lock) return lock;
      return status === "done" && live.botName ? t("onboarding.sub.botReady", { name: live.botName }) : null;
    case "connect":
      return status === "done" ? t("onboarding.sub.toolsAdded") : null;
    case "app":
      return status === "done" || live.installed ? t("onboarding.sub.installed") : null;
    case "notify":
      return status === "done" ? t("onboarding.sub.onPhone") : null;
    case "ready":
      return null;
  }
}

/** What the T3 step's card says under "T3 Code is connected": the version when the gateway knows it. */
export const t3Line = (version: string | null | undefined) =>
  version ? t("onboarding.t3.version", { version }) : t("onboarding.t3.local");

/**
 * The steps the person walks ("35 · First run", "41 · First wave"): five on the usual path. T3 Code shows only when it doesn't
 * answer (or while the person is on it), and "Connect your apps" only when another app on this computer has a tool to bring, or
 * they are on it or did it already. On a phone, "Take it on your phone" installs the app itself, so "Install the app" is left
 * out unless the person is on it or settled it on a computer.
 */
export function pathOf(state: OnboardingState, live: Live): StepId[] {
  return STEPS.filter((id) => {
    if (id === "t3") return state.at === "t3" || live.t3 === "down";
    if (id === "connect") return state.at === "connect" || state.outcomes.connect === "done" || !!live.toolsFound;
    if (id === "app") return !live.phone || state.at === "app" || !!state.outcomes.app;
    return true;
  });
}

/** "Create your access" as a row of the rail: done, with what the person made. */
const accountRow = (): RailItem => ({
  id: ACCOUNT_ROW,
  number: 1,
  title: t("account.step.title"),
  status: "done",
  sub: t("account.step.done"),
  tone: "good",
});

/**
 * The rail before there is an account: "Create your access" is the one step and it is current, the steps the guide will go
 * through follow, none of them locked. T3 Code and "Connect your apps" are left out because the guide shows them only when they matter.
 */
export function setupRail(): RailItem[] {
  const later = STEPS.filter((id) => id !== "t3" && id !== "connect");
  return [
    { ...accountRow(), status: "current", sub: null, tone: null },
    ...later.map((id, index): RailItem => ({
      id,
      number: index + 2,
      title: railTitle(id),
      status: "next",
      sub: null,
      tone: null,
    })),
  ];
}

/** The rows of the left rail, numbered along the path (the top bar's progress on a phone reads it too). */
export function railOf(state: OnboardingState, live: Live): RailItem[] {
  const own = railSteps(state, live);
  return live.account ? [accountRow(), ...own.map((item) => ({ ...item, number: item.number + 1 }))] : own;
}

function railSteps(state: OnboardingState, live: Live): RailItem[] {
  return pathOf(state, live).map((id, index) => {
    const outcome = state.outcomes[id];
    const status: RailStatus =
      outcome === "done"
        ? "done"
        : outcome === "skipped"
          ? "skipped"
          : id === state.at
            ? "current"
            : lockedBy(id, live) !== null
              ? "locked"
              : "next";
    const sub = subOf(id, status, state, live);
    const bad = id === "t3" && live.t3 === "down" && status !== "done";
    return {
      id,
      number: index + 1,
      title: railTitle(id),
      status,
      sub,
      tone: bad ? "bad" : status === "done" || (id === "t3" && live.t3 === "open") ? "good" : null,
    };
  });
}

/** Whether the person may walk to the step from the rail: a step already settled, the current one, or one nothing locks. */
export const reachable = (item: RailItem) => item.status !== "locked";

/** The mobile top bar's "2 of 6" and the segments before the current one. */
export const progressOf = (state: OnboardingState, live: Live) => {
  const path = pathOf(state, live);
  const before = live.account ? 1 : 0; // "Create your access" counts as the first step
  return { at: path.indexOf(state.at) + 1 + before, total: path.length + before };
};

/** The step before this one on the path, or null on the first. */
export const stepBefore = (state: OnboardingState, live: Live): StepId | null => {
  const path = pathOf(state, live);
  return path[path.indexOf(state.at) - 1] ?? null;
};

/** What Home's card says. */
export function nextLine(state: OnboardingState, live: Live): string {
  const next = pathOf(state, live).find((step) => !state.outcomes[step]) ?? "ready";
  switch (next) {
    case "t3":
      return t("onboarding.next.t3");
    case "providers":
      return live.connected.length > 0 ? t("onboarding.next.checkAccounts") : t("onboarding.next.connectAccount");
    case "bot":
      return live.connected.length > 0 ? t("onboarding.next.bot") : t("onboarding.next.connectAccount");
    case "connect":
      return t("onboarding.next.connect");
    case "app":
      return t("onboarding.next.app");
    case "notify":
      return t("onboarding.next.notify");
    default:
      return t("onboarding.next.last");
  }
}

export const leftLabel = (state: OnboardingState, live: Live) =>
  t("onboarding.stepsLeft", { count: pathOf(state, live).filter((step) => !state.outcomes[step]).length });

/** The words for a provider the crew cheers: "Claude's in. Nice!". */
export const cheer = (name: string) => ({ title: t("crew.cheer.title", { name }), sub: t("crew.cheer.sub") });

/** What the crew says when a provider's install or sign-in failed. */
export const stumble = (name: string, kind: "install" | "sign-in") => ({
  title: kind === "install" ? t("crew.stumble.install", { name }) : t("crew.stumble.signIn", { name }),
  sub: t("crew.stumble.sub"),
});

// ---------- what the providers' list did ----------

const running = (list: ProviderInfo[]) => list.find((provider) => isActive(provider.task));
const failedTask = (provider: ProviderInfo) =>
  provider.task?.phase === "failed" ? `${provider.id}@${provider.task.startedAt}` : null;

/**
 * What the crew should do about a change in the providers' list, or null: a provider that can run now is cheered, a task that
 * failed is a stumble, one that was cancelled is a droop, a task that starts is work, and work that ended with nothing to say
 * lets the faces rest. The first list the page sees (`before` null) is not news.
 */
export function providerEvent(before: ProviderInfo[] | null, now: ProviderInfo[] | null): CrewEvent | null {
  if (!before || !now) return null;
  const ready = new Set(before.filter(canRun).map((provider) => provider.id));
  const arrived = now.find((provider) => canRun(provider) && !ready.has(provider.id));
  if (arrived) return { type: "connected", bubble: cheer(arrived.name) };
  const failedBefore = new Set(before.map(failedTask).filter(Boolean));
  const failed = now.find((provider) => failedTask(provider) && !failedBefore.has(failedTask(provider)));
  if (failed) return { type: "failed", bubble: stumble(failed.name, failed.task?.kind ?? "sign-in") };
  const cancelled = now.find((provider) => {
    const was = before.find((entry) => entry.id === provider.id)?.task;
    return provider.task?.phase === "cancelled" && was !== undefined && was?.phase !== "cancelled";
  });
  if (cancelled) return { type: "skip" };
  if (running(now) && !running(before)) return { type: "working" };
  if (running(before) && !running(now)) return { type: "rest" };
  return null;
}
