// fork: what the onboarding page shows for the guide's state and what is true now (docs/design/ROUND-APP.md, R6). The state
// (shared/fork-onboarding.mts) says where the person is and what they settled; `Live` is what the app can see this moment:
// whether T3 answers, which providers can run a bot, whether the app is installed, whether notifications are on. The rail, the
// locks, the copy and the footer's rules are functions of the two, so the page draws and decides nothing.
import { STEPS, stepIndex, stepsLeft, type OnboardingState, type StepId } from "../../../../shared/fork-onboarding.mts";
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
  /** Notifications on this device are on. */
  notifying: boolean;
  /** The first bot's name, when it exists. */
  botName: string | null;
};

export const noLive: Live = {
  t3: "connecting",
  providersKnown: false,
  connected: [],
  installed: false,
  notifying: false,
  botName: null,
};

export type StepCopy = { title: string; lede: string };

export const COPY: Record<StepId, StepCopy> = {
  t3: {
    title: "Connect to T3 Code",
    lede: "Kinbot runs your bots through T3 Code on this computer. The installer set it up; this checks that it answers.",
  },
  providers: {
    title: "Connect an AI account",
    lede: "Your bots think with an AI account you already pay for, like Claude or ChatGPT. Connect at least one. You can add more later in Settings.",
  },
  bot: {
    title: "Meet your first bot",
    lede: "A bot is an assistant that remembers you and works on its own. Pick a face, a name and what it should help with.",
  },
  connect: {
    title: "Connect your apps",
    lede: "Give your bots the tools you already use. You can change this anytime in Settings › Connectors.",
  },
  app: {
    title: "Install the app",
    lede: "Kinbot opens in its own window with its own icon, like any other app on your computer. No browser tab to lose.",
  },
  notify: {
    title: "Turn on notifications",
    lede: "Hear from your bots when one asks for approval, finishes a job, or a routine fails, even with Kinbot closed.",
  },
  ready: {
    title: "You're ready",
    lede: "",
  },
};

/** The rail's short titles. */
export const RAIL_TITLE: Record<StepId, string> = {
  t3: "Connect to T3 Code",
  providers: "Connect an AI account",
  bot: "Meet your first bot",
  connect: "Connect your apps",
  app: "Install the app",
  notify: "Turn on notifications",
  ready: "You're ready",
};

export type RailStatus = "done" | "current" | "next" | "locked" | "skipped";
export type RailItem = {
  id: StepId;
  number: number;
  title: string;
  status: RailStatus;
  sub: string | null;
  tone: "good" | "bad" | null;
};

/** Why a step can't be opened yet, in a few words for the rail, or null. Steps after T3 wait for T3; the bot waits for an AI account. */
export function lockedBy(step: StepId, live: Live): string | null {
  if (step === "t3") return null;
  if (live.t3 !== "open") return step === "providers" ? "Needs T3 Code" : "";
  if (step === "bot" && live.providersKnown && live.connected.length === 0) return "Needs an AI account";
  return null;
}

const SKIPPED: Partial<Record<StepId, string>> = {
  providers: "Skipped · come back anytime",
  bot: "Skipped · come back anytime",
  connect: "Skipped · connect anytime",
  app: "Skipped · install anytime",
  notify: "Skipped · turn on anytime",
};

function subOf(step: StepId, status: RailStatus, state: OnboardingState, live: Live): string | null {
  if (status === "skipped") return SKIPPED[step] ?? null;
  const lock = lockedBy(step, live);
  if (status === "locked") return lock || null;
  switch (step) {
    case "t3":
      if (status === "done") return "Connected";
      return live.t3 === "open" ? "Connected" : live.t3 === "down" ? "Not answering" : "Checking…";
    case "providers":
      if (status === "next") return null;
      if (live.connected.length === 0) return status === "current" ? "None connected yet" : null;
      return status === "done" && live.connected.length === 1
        ? `${live.connected[0]} connected`
        : `${live.connected.length} connected`;
    case "bot":
      if (status === "current" && lock) return lock;
      return status === "done" && live.botName ? `${live.botName} is ready` : null;
    case "connect":
      return status === "done" ? "Tools added" : null;
    case "app":
      return status === "done" || live.installed ? "Installed" : null;
    case "notify":
      return status === "done" && live.notifying ? "Turned on" : null;
    case "ready":
      return null;
  }
}

/** "Skip setup for now" (the rail's link, the phone's "Skip") is for a guide still going: the last step is the end of it. */
export const canPause = (step: StepId) => step !== "ready";

/** What the T3 step's card says under "T3 Code is connected": the version when the gateway knows it. */
export const t3Line = (version: string | null | undefined) =>
  version ? `Version ${version} · running on this computer` : "Kinbot talks to it on this computer.";

/** The six rows of the left rail (the top bar's progress on a phone reads `status` too). */
export function railOf(state: OnboardingState, live: Live): RailItem[] {
  return STEPS.map((id) => {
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
      number: stepIndex(id) + 1,
      title: RAIL_TITLE[id],
      status,
      sub,
      tone: bad ? "bad" : status === "done" || (id === "t3" && live.t3 === "open") ? "good" : null,
    };
  });
}

/** Whether the person may walk to the step from the rail: a step already settled, the current one, or one nothing locks. */
export const reachable = (item: RailItem) => item.status !== "locked";

/** The mobile top bar's "2 of 6" and the segments before the current one. */
export const progressOf = (state: OnboardingState) => ({
  at: stepIndex(state.at) + 1,
  total: STEPS.length,
});

/** What Home's card says. */
export function nextLine(state: OnboardingState, live: Live): string {
  const next = STEPS.find((step) => !state.outcomes[step]) ?? "ready";
  switch (next) {
    case "t3":
      return "Next: check that T3 Code answers.";
    case "providers":
      return live.connected.length > 0
        ? "Next: check your AI accounts."
        : "Next: connect an AI account, so your first bot can think.";
    case "bot":
      return live.connected.length > 0
        ? "Next: meet your first bot."
        : "Next: connect an AI account, so your first bot can think.";
    case "connect":
      return "Next: connect your tools (optional).";
    case "app":
      return "Next: install the app.";
    case "notify":
      return "Next: turn on notifications.";
    default:
      return "Almost done: one last look.";
  }
}

export const leftLabel = (state: OnboardingState) => {
  const left = stepsLeft(state);
  return `${left} ${left === 1 ? "step" : "steps"} left`;
};

/** The words for a provider the crew cheers: "Claude's in. Nice!". */
export const cheer = (name: string) => ({ title: `${name}'s in. Nice!`, sub: "Add another, or keep going." });

/** What the crew says when a provider's install or sign-in failed. */
export const stumble = (name: string, kind: "install" | "sign-in") => ({
  title: kind === "install" ? `${name} didn't install.` : `${name} didn't sign in.`,
  sub: "Try again, or pick another one.",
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

// ---------- the last step's summary ----------

export type SummaryRow = { id: StepId; name: string; text: string; status: "done" | "skipped" };

/** What was set and what was skipped, one row each, for "You're ready". Steps the person never reached count as skipped. */
export function summaryOf(
  state: OnboardingState,
  live: Live,
  extra: { account: string | null; botRole: string | null; botModel: string | null },
): SummaryRow[] {
  const done = (id: StepId) => state.outcomes[id] === "done";
  const rows: SummaryRow[] = [
    {
      id: "t3",
      name: "T3 Code",
      text: done("t3") || live.t3 === "open" ? "Connected on this computer" : "Not checked",
      status: done("t3") || live.t3 === "open" ? "done" : "skipped",
    },
    {
      id: "providers",
      name: live.connected[0] ?? "AI account",
      text: live.connected.length > 0 ? (extra.account ?? "Connected") : "Skipped. Connect one in Settings › Models.",
      status: live.connected.length > 0 ? "done" : "skipped",
    },
    {
      id: "bot",
      name: live.botName ?? "First bot",
      text: live.botName
        ? [extra.botRole, extra.botModel ? `thinks with ${extra.botModel}` : null].filter(Boolean).join(" · ") ||
          "Ready"
        : "Skipped. Make one from New bot.",
      status: live.botName ? "done" : "skipped",
    },
    {
      id: "connect",
      name: "Connectors",
      text: done("connect") ? "Tools added from your other apps" : "Skipped. Add them in Settings › Connectors.",
      status: done("connect") ? "done" : "skipped",
    },
    {
      id: "app",
      name: "Kinbot app",
      text:
        live.installed || done("app") ? "Installed · opens in its own window" : "Skipped. Install it from the sidebar.",
      status: live.installed || done("app") ? "done" : "skipped",
    },
    {
      id: "notify",
      name: "Notifications",
      text: live.notifying ? "On for this device" : "Skipped. Turn them on in Settings › Notifications.",
      status: live.notifying ? "done" : "skipped",
    },
  ];
  return rows;
}
