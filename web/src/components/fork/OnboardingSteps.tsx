// fork: the bodies of the onboarding's steps ("09 · Onboarding"), one per step; step 3 is OnboardingFirstBot.tsx. Each draws
// what the step needs from what is true now (`useStep().live`) and puts its footer under it. Nothing here keeps a fact of its
// own: connected, installed and notifying are read live, and a click goes through the page's `next`, `skip` and `send`.
import { Check, Download, Info, MessageCircle, Minus, Server, ServerOff, Smartphone } from "lucide-react";
import { useEffect, useRef, useState, type PointerEvent } from "react";
import { useInstall } from "../../lib/fork/install";
import { summaryOf, t3Line } from "../../lib/fork/onboardingModel";
import { useProviders } from "../../lib/fork/providers";
import { statusOf } from "../../lib/fork/providersModel";
import { allT3Clients } from "../../lib/t3";
import { openHome, select, useApp } from "../../store";
import { modelDisplayName } from "../ModelPicker";
import { Pill } from "../ui";
import { Skeleton } from "./Shimmer";
import { FIREFOX_NOTE } from "./InstallApp";
import { NotificationsStep } from "./NotificationsStep";
import { Card, StepFrame, useStep } from "./OnboardingParts";
import { ProvidersList } from "./ProvidersList";
import { KinbotMark } from "./KinbotMark";
import { onboard } from "../../lib/fork/onboarding";

/** How often a T3 that doesn't answer is asked again, and what the page says while it waits. */
const RETRY_S = 10;

// ---------- 1 · T3 Code ----------

/** What a person can do from a terminal if "Try again" isn't enough: the unit's name is the installer's own (install.sh). */
const RESTART = "systemctl --user restart t3code";

/** Asks every T3 link whether it is alive; one that isn't reconnects now instead of at its next retry. */
const pingT3 = () => {
  for (const client of allT3Clients()) client.checkAlive();
};

export function T3Step() {
  const step = useStep();
  const { t3 } = step.live;
  // T3's version is what the gateway read from it (Settings › Machines); nothing new is asked.
  const version = useApp((s) => s.machines?.find((machine) => machine.route === "local")?.t3Version);
  const [seconds, setSeconds] = useState(RETRY_S);
  const [asking, setAsking] = useState(false);
  const deadline = useRef(0);
  const asked = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(asked.current), []);
  const ask = () => {
    setAsking(true);
    step.send({ type: "click" });
    pingT3();
    deadline.current = Date.now() + RETRY_S * 1_000;
    setSeconds(RETRY_S);
    clearTimeout(asked.current);
    asked.current = setTimeout(() => setAsking(false), 1_200);
  };
  // While T3 doesn't answer the page asks again every 10 s, and says so.
  useEffect(() => {
    if (t3 !== "down") return;
    deadline.current = Date.now() + RETRY_S * 1_000;
    const tick = setInterval(() => {
      if (Date.now() >= deadline.current) {
        pingT3();
        deadline.current = Date.now() + RETRY_S * 1_000;
      }
      setSeconds(Math.max(1, Math.ceil((deadline.current - Date.now()) / 1_000)));
    }, 1_000);
    return () => clearInterval(tick);
  }, [t3]);
  return (
    <StepFrame
      step="t3"
      footer={{ primary: { label: "Continue", onClick: () => step.next("t3"), disabled: t3 !== "open" } }}
    >
      {t3 === "connecting" && (
        <Card tone="busy" aria-busy="true" data-t3="connecting">
          <span className="kin-ob-icon">
            <Server size={18} aria-hidden="true" />
          </span>
          <div className="kin-ob-card-main">
            <p className="kin-ob-card-title">Connecting to T3 Code…</p>
            <p className="kin-ob-card-text">This takes a few seconds the first time.</p>
            <div className="shimmer-container kin-ob-shimmer" aria-hidden="true">
              <Skeleton width="55%" height={8} />
            </div>
          </div>
          <span className="kin-ob-chip">Checking</span>
        </Card>
      )}
      {t3 === "open" && (
        <Card tone="good" data-t3="open">
          <span className="kin-ob-icon">
            <Check size={18} aria-hidden="true" />
          </span>
          <div className="kin-ob-card-main">
            <p className="kin-ob-card-title">T3 Code is connected</p>
            <p className="kin-ob-card-text">{t3Line(version)}</p>
          </div>
          <span className="kin-ob-chip" data-tone="good">
            Connected
          </span>
        </Card>
      )}
      {t3 === "down" && (
        <>
          <Card tone="bad" role="alert" data-t3="down">
            <span className="kin-ob-icon">
              <ServerOff size={18} aria-hidden="true" />
            </span>
            <div className="kin-ob-card-main">
              <p className="kin-ob-card-title">T3 Code isn't answering</p>
              <p className="kin-ob-card-text">
                It may still be starting, or it stopped. Try again in a moment. If it keeps failing, restart this
                computer; T3 Code starts with it.
              </p>
            </div>
          </Card>
          <div className="kin-ob-actions">
            <Pill className="kin-ob-light" loading={asking} onClick={ask}>
              {asking ? "Checking…" : "Try again"}
            </Pill>
            <details className="kin-disclosure kin-ob-details">
              <summary>Details for technical help</summary>
              <p>T3 Code runs as a background service. To restart it, run this in a terminal:</p>
              <code>{RESTART}</code>
              <p>
                If the service is missing, <code>t3 service install</code> sets it up again.
              </p>
            </details>
            <span className="kin-ob-quiet">Checking again in {seconds} s</span>
          </div>
        </>
      )}
    </StepFrame>
  );
}

// ---------- 2 · AI accounts ----------

export function ProvidersStep() {
  const step = useStep();
  const { connected, providersKnown } = step.live;
  // Hovering a provider's row, or "Skip this step", is something the crew watches.
  const row = useRef(-1);
  const over = (event: PointerEvent<HTMLElement>) => {
    const target = (event.target as HTMLElement).closest<HTMLElement>("[data-provider]");
    if (!target) return;
    const index = [...(target.parentElement?.children ?? [])].indexOf(target);
    if (index === row.current) return;
    row.current = index;
    step.send({ type: "hover-row", row: index });
  };
  const count = connected.length;
  return (
    <StepFrame
      step="providers"
      footer={{
        back: true,
        secondary: {
          label: "Skip this step",
          onClick: () => step.skip("providers", "But your first bot will need one."),
        },
        note: count > 0 ? <span data-tone="good">{count} connected</span> : "Connect one to continue",
        primary: { label: "Continue", onClick: () => step.next("providers"), disabled: !providersKnown || count === 0 },
      }}
    >
      <div className="kin-ob-list" onPointerOver={over} onPointerLeave={() => (row.current = -1)}>
        <ProvidersList guide />
      </div>
      <p className="kin-ob-hint">
        <Info size={14} aria-hidden="true" /> No AI account yet? Claude Pro or ChatGPT Plus is the easiest start.
      </p>
    </StepFrame>
  );
}

// ---------- 4 · The app ----------

const BULLETS = [
  "Its own window, away from browser tabs",
  "Notifications even with the browser closed",
  "Updates itself",
];

/** An iPhone or an Android phone has no install button to press: it says how to add the app by hand. */
const onPhone = () => /iPhone|iPad|Android/i.test(navigator.userAgent);

export function AppStep() {
  const step = useStep();
  const { kind, step: progress, install } = useInstall();
  const phone = kind === "none" && (step.narrow || onPhone());
  const done = step.state.outcomes.app !== undefined;
  const [accepted, setAccepted] = useState(false);
  const settle = useRef(step.next);
  useEffect(() => {
    settle.current = step.next;
  });
  // An app that is installed settles the step on its own, after a moment to read it; so does an install the person accepted.
  useEffect(() => {
    if (done || (kind !== "installed" && !accepted)) return;
    const wait = setTimeout(() => settle.current("app"), 1_400);
    return () => clearTimeout(wait);
  }, [kind, accepted, done]);
  const press = async () => {
    step.send({ type: "working" });
    const answer = await install();
    if (answer === "accepted") setAccepted(true);
    else step.send({ type: "rest" });
  };
  const settled = kind === "installed" || accepted;
  const primary =
    kind === "ready" && !settled
      ? {
          label: "Not now",
          onClick: () => step.skip("app", "You can install it anytime from the sidebar."),
          quiet: true,
        }
      : kind === "firefox"
        ? { label: "Skip this step", onClick: () => step.skip("app"), quiet: true }
        : settled || phone
          ? { label: "Continue", onClick: () => step.next("app") }
          : { label: "Continue", onClick: () => step.skip("app") };
  return (
    <StepFrame step="app" footer={{ back: true, primary }}>
      {settled && (
        <Card tone="good" data-app="installed">
          <span className="kin-ob-icon">
            <Check size={18} aria-hidden="true" />
          </span>
          <div className="kin-ob-card-main">
            <p className="kin-ob-card-title">Kinbot is installed</p>
            <p className="kin-ob-card-text">You're using the app now. This step completes on its own.</p>
          </div>
          <span className="kin-ob-chip" data-tone="good">
            Installed
          </span>
        </Card>
      )}
      {!settled && kind === "ready" && (
        <Card data-app="ready" className="kin-ob-app">
          <span className="kin-ob-appicon">
            <KinbotMark size={44} />
          </span>
          <div className="kin-ob-card-main">
            <p className="kin-ob-card-title">Kinbot</p>
            <ul className="kin-ob-bullets">
              {BULLETS.map((line) => (
                <li key={line}>
                  <Check size={13} aria-hidden="true" /> {line}
                </li>
              ))}
            </ul>
          </div>
          <Pill
            className="kin-ob-light"
            disabled={progress !== "idle"}
            loading={progress !== "idle"}
            onClick={() => void press()}
          >
            <Download size={14} aria-hidden="true" />
            {progress === "asking" ? "Waiting for your browser…" : progress === "accepted" ? "Installing…" : "Install"}
          </Pill>
        </Card>
      )}
      {!settled && kind === "firefox" && (
        <Card tone="warn" data-app="firefox">
          <div className="kin-ob-card-main">
            <p className="kin-ob-card-title">Firefox can't install apps on Linux</p>
            <p className="kin-ob-card-text">{FIREFOX_NOTE.replace(/^Firefox can't install apps on Linux\. /, "")}</p>
          </div>
        </Card>
      )}
      {!settled && phone && (
        <Card data-app="phone">
          <span className="kin-ob-icon">
            <Smartphone size={18} aria-hidden="true" />
          </span>
          <div className="kin-ob-card-main">
            <p className="kin-ob-card-title">Add Kinbot to your Home Screen</p>
            <p className="kin-ob-card-text">
              iPhone: tap Share, then Add to Home Screen. Android: tap the menu ⋮, then Install app.
            </p>
          </div>
        </Card>
      )}
      {!settled && kind === "none" && !phone && (
        <Card data-app="none">
          <div className="kin-ob-card-main">
            <p className="kin-ob-card-title">This browser can't install Kinbot from here</p>
            <p className="kin-ob-card-text">
              Kinbot works fine in a tab. You can install it later from Chromium, Edge or Brave.
            </p>
          </div>
        </Card>
      )}
    </StepFrame>
  );
}

// ---------- 5 · Notifications ----------

export function NotifyStep() {
  const step = useStep();
  const bot = step.live.botName ?? "Your bot";
  const [stage, setStage] = useState<string>("off");
  const first = useRef(true);
  const report = (next: string) => {
    step.setNotifying(next === "on");
    // The first read says where the device already stands; only a change after it is news.
    if (!first.current && next !== stage) {
      if (next === "on")
        step.send({
          type: "connected",
          bubble: { title: "Notifications are on.", sub: "I'll tap you on the shoulder." },
        });
      else if (next === "blocked")
        step.send({
          type: "failed",
          bubble: { title: "Notifications are blocked.", sub: "Allow them in your browser, then check again." },
        });
    }
    first.current = false;
    setStage(next);
  };
  const on = stage === "on";
  return (
    <StepFrame
      step="notify"
      footer={{
        back: true,
        primary: on
          ? { label: "Continue", onClick: () => step.next("notify") }
          : { label: "Not now", onClick: () => step.skip("notify", "Turn them on anytime in Settings."), quiet: true },
      }}
    >
      <Card className="kin-ob-preview" role="img" aria-label="Preview of a notification">
        <span className="kin-ob-preview-icon">
          <KinbotMark size={28} />
        </span>
        <div className="kin-ob-card-main">
          <p className="kin-ob-quiet">Kinbot · now</p>
          <p className="kin-ob-card-title">{bot} wants to run a command</p>
          <p className="kin-ob-card-text">Tap to approve or deny.</p>
        </div>
      </Card>
      <NotificationsStep compact onStage={report} />
    </StepFrame>
  );
}

// ---------- 6 · Ready ----------

export function ReadyStep() {
  const step = useStep();
  const { state, live } = step;
  // The bot this guide made; with none (Set up again on an install that has bots) the main bot is the one to say hi to.
  const bot = useApp((s) =>
    state.botSlug ? s.bots[state.botSlug] : Object.values(s.bots).find((entry) => entry.primary),
  );
  const providers = useApp((s) => s.providers);
  const list = useProviders((s) => s.list);
  const connectedProvider = list?.find((provider) => statusOf(provider) === "connected");
  const rows = summaryOf(
    state,
    { ...live, botName: bot?.name ?? null },
    {
      account: connectedProvider?.account?.email ?? connectedProvider?.account?.label ?? null,
      botRole: bot?.label || null,
      botModel: bot?.model ? modelDisplayName(bot.model, providers) : null,
    },
  );
  // The page asks the crew to celebrate when it gets here.
  const name = bot?.name ?? null;
  // T3 made the bot but never started its conversation (the dialog toasts the same): there is no chat to say hi in.
  const chatless = bot?.mainThreadId === null;
  const finish = () => {
    step.send({ type: "click" });
    void onboard({ op: "finish" });
    if (bot && !chatless) select(bot.slug);
    else openHome();
  };
  return (
    <StepFrame
      step="ready"
      eyebrow="ALL SET"
      lede={
        name
          ? chatless
            ? `${name} is made, but T3 didn't start its first chat. Open ${name} from the sidebar to try again.`
            : `${name} is waiting in its first chat. Ask it anything: plan your week, sort your inbox, research a trip.`
          : "Your setup is done. Make a bot from the sidebar whenever you want to start."
      }
      footer={{
        note: "Settings › Set up again brings this back",
        primary: {
          label: name && !chatless ? `Say hi to ${name}` : "Go to Home",
          onClick: finish,
          icon: name && !chatless ? <MessageCircle size={15} aria-hidden="true" /> : undefined,
          arrow: !name || chatless,
        },
      }}
    >
      {chatless && (
        <Card tone="warn" className="kin-ob-warn-chat">
          <p className="kin-ob-card-title">T3 didn't start {name}'s first chat</p>
          <p className="kin-ob-card-text">
            The bot is in your sidebar. Open it to start the chat once T3 is answering.
          </p>
        </Card>
      )}
      <Card className="kin-ob-summary" aria-label="What is set up">
        {rows.map((row) => (
          <div key={row.id} className="kin-ob-sumrow" data-status={row.status}>
            {row.status === "done" ? <Check size={14} aria-hidden="true" /> : <Minus size={14} aria-hidden="true" />}
            <b>{row.name}</b>
            <span>{row.text}</span>
          </div>
        ))}
      </Card>
    </StepFrame>
  );
}
