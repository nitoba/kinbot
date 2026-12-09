// The bodies of the onboarding's steps ("09 · Onboarding"), one per step; step 3 is OnboardingFirstBot.tsx. Each draws
// what the step needs from what is true now (`useStep().live`) and puts its footer under it. Nothing here keeps a fact of its
// own: connected, installed and notifying are read live, and a click goes through the page's `next`, `skip` and `send`.
import { t } from "../../lib/i18n";
import {
  CheckIcon,
  DownloadIcon,
  InfoIcon,
  MessageCircleIcon,
  MinusIcon,
  ServerIcon,
  ServerOffIcon,
  SmartphoneIcon,
} from "../../icons";
import { useEffect, useRef, useState, type PointerEvent } from "react";
import { useInstall } from "../../lib/kinbot/install";
import { summaryOf, t3Line } from "../../lib/kinbot/onboardingModel";
import { useProviders } from "../../lib/kinbot/providers";
import { statusOf } from "../../lib/kinbot/providersModel";
import { allT3Clients } from "../../lib/t3";
import { openHome, select, useApp } from "../../store";
import { modelDisplayName } from "../ModelPicker";
import { Pill } from "../ui";
import { Skeleton } from "./Shimmer";
import { NotificationsStep } from "./NotificationsStep";
import { Card, StepFrame, useStep } from "./OnboardingParts";
import { ProvidersList } from "./ProvidersList";
import { KinbotMark } from "./KinbotMark";
import { onboard } from "../../lib/kinbot/onboarding";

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
      footer={{ primary: { label: t("onboarding.continue"), onClick: () => step.next("t3"), disabled: t3 !== "open" } }}
    >
      {t3 === "connecting" && (
        <Card tone="busy" aria-busy="true" data-t3="connecting">
          <span className="kin-ob-icon">
            <ServerIcon size={18} aria-hidden="true" />
          </span>
          <div className="kin-ob-card-main">
            <p className="kin-ob-card-title">{t("onboarding.t3.connecting")}</p>
            <p className="kin-ob-card-text">{t("onboarding.t3.connectingText")}</p>
            <div className="shimmer-container kin-ob-shimmer" aria-hidden="true">
              <Skeleton width="55%" height={8} />
            </div>
          </div>
          <span className="kin-ob-chip">{t("onboarding.t3.checking")}</span>
        </Card>
      )}
      {t3 === "open" && (
        <Card tone="good" data-t3="open">
          <span className="kin-ob-icon">
            <CheckIcon size={18} aria-hidden="true" />
          </span>
          <div className="kin-ob-card-main">
            <p className="kin-ob-card-title">{t("onboarding.t3.connected")}</p>
            <p className="kin-ob-card-text">{t3Line(version)}</p>
          </div>
          <span className="kin-ob-chip" data-tone="good">
            {t("onboarding.t3.chip")}
          </span>
        </Card>
      )}
      {t3 === "down" && (
        <>
          <Card tone="bad" role="alert" data-t3="down">
            <span className="kin-ob-icon">
              <ServerOffIcon size={18} aria-hidden="true" />
            </span>
            <div className="kin-ob-card-main">
              <p className="kin-ob-card-title">{t("onboarding.t3.down")}</p>
              <p className="kin-ob-card-text">{t("onboarding.t3.downText")}</p>
            </div>
          </Card>
          <div className="kin-ob-actions">
            <Pill className="kin-ob-light" loading={asking} onClick={ask}>
              {asking ? t("onboarding.t3.checkingNow") : t("onboarding.t3.tryAgain")}
            </Pill>
            <details className="kin-disclosure kin-ob-details">
              <summary>{t("onboarding.t3.details")}</summary>
              <p>{t("onboarding.t3.restart")}</p>
              <code>{RESTART}</code>
              <p>
                {t("onboarding.t3.missing")} <code>t3 service install</code> {t("onboarding.t3.missingAfter")}
              </p>
            </details>
            <span className="kin-ob-quiet">{t("onboarding.t3.again", { seconds })}</span>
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
          label: t("onboarding.providers.skip"),
          onClick: () => step.skip("providers", t("onboarding.providers.skipNote")),
        },
        note:
          count > 0 ? (
            <span data-tone="good">{t("onboarding.providers.connectedNote", { count })}</span>
          ) : (
            t("onboarding.providers.connectOne")
          ),
        primary: {
          label: t("onboarding.continue"),
          onClick: () => step.next("providers"),
          disabled: !providersKnown || count === 0,
        },
      }}
    >
      <div className="kin-ob-list" onPointerOver={over} onPointerLeave={() => (row.current = -1)}>
        <ProvidersList guide />
      </div>
      <p className="kin-ob-hint">
        <InfoIcon size={14} aria-hidden="true" /> {t("onboarding.providers.hint")}
      </p>
    </StepFrame>
  );
}

// ---------- 4 · The app ----------

const bullets = () => [t("onboarding.app.b1"), t("onboarding.app.b2"), t("onboarding.app.b3")];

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
          label: t("onboarding.app.notNow"),
          onClick: () => step.skip("app", t("onboarding.app.later")),
          quiet: true,
        }
      : kind === "firefox"
        ? { label: t("onboarding.providers.skip"), onClick: () => step.skip("app"), quiet: true }
        : settled || phone
          ? { label: t("onboarding.continue"), onClick: () => step.next("app") }
          : { label: t("onboarding.continue"), onClick: () => step.skip("app") };
  return (
    <StepFrame step="app" footer={{ back: true, primary }}>
      {settled && (
        <Card tone="good" data-app="installed">
          <span className="kin-ob-icon">
            <CheckIcon size={18} aria-hidden="true" />
          </span>
          <div className="kin-ob-card-main">
            <p className="kin-ob-card-title">{t("onboarding.app.installed")}</p>
            <p className="kin-ob-card-text">{t("onboarding.app.installedText")}</p>
          </div>
          <span className="kin-ob-chip" data-tone="good">
            {t("onboarding.app.installedChip")}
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
              {bullets().map((line) => (
                <li key={line}>
                  <CheckIcon size={13} aria-hidden="true" /> {line}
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
            <DownloadIcon size={14} aria-hidden="true" />
            {progress === "asking"
              ? t("onboarding.app.waiting")
              : progress === "accepted"
                ? t("onboarding.app.installing")
                : t("onboarding.app.install")}
          </Pill>
        </Card>
      )}
      {!settled && kind === "firefox" && (
        <Card tone="warn" data-app="firefox">
          <div className="kin-ob-card-main">
            <p className="kin-ob-card-title">{t("onboarding.app.firefox")}</p>
            <p className="kin-ob-card-text">{t("onboarding.app.firefoxText")}</p>
          </div>
        </Card>
      )}
      {!settled && phone && (
        <Card data-app="phone">
          <span className="kin-ob-icon">
            <SmartphoneIcon size={18} aria-hidden="true" />
          </span>
          <div className="kin-ob-card-main">
            <p className="kin-ob-card-title">{t("onboarding.app.phone")}</p>
            <p className="kin-ob-card-text">{t("onboarding.app.phoneText")}</p>
          </div>
        </Card>
      )}
      {!settled && kind === "none" && !phone && (
        <Card data-app="none">
          <div className="kin-ob-card-main">
            <p className="kin-ob-card-title">{t("onboarding.app.none")}</p>
            <p className="kin-ob-card-text">{t("onboarding.app.noneText")}</p>
          </div>
        </Card>
      )}
    </StepFrame>
  );
}

// ---------- 5 · Notifications ----------

export function NotifyStep() {
  const step = useStep();
  const bot = step.live.botName ?? t("onboarding.notify.yourBot");
  const [stage, setStage] = useState<string>("off");
  const first = useRef(true);
  const report = (next: string) => {
    step.setNotifying(next === "on");
    // The first read says where the device already stands; only a change after it is news.
    if (!first.current && next !== stage) {
      if (next === "on")
        step.send({
          type: "connected",
          bubble: { title: t("onboarding.notify.on"), sub: t("onboarding.notify.onSub") },
        });
      else if (next === "blocked")
        step.send({
          type: "failed",
          bubble: { title: t("onboarding.notify.blocked"), sub: t("onboarding.notify.blockedSub") },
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
          ? { label: t("onboarding.continue"), onClick: () => step.next("notify") }
          : {
              label: t("onboarding.app.notNow"),
              onClick: () => step.skip("notify", t("onboarding.notify.later")),
              quiet: true,
            },
      }}
    >
      <Card className="kin-ob-preview" role="img" aria-label={t("onboarding.notify.preview")}>
        <span className="kin-ob-preview-icon">
          <KinbotMark size={28} />
        </span>
        <div className="kin-ob-card-main">
          <p className="kin-ob-quiet">{t("onboarding.notify.previewMeta")}</p>
          <p className="kin-ob-card-title">{t("onboarding.notify.previewTitle", { bot })}</p>
          <p className="kin-ob-card-text">{t("onboarding.notify.previewText")}</p>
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
      eyebrow={t("onboarding.ready.eyebrow")}
      lede={
        name
          ? chatless
            ? t("onboarding.ready.chatless", { name })
            : t("onboarding.ready.waiting", { name })
          : t("onboarding.ready.noBot")
      }
      footer={{
        note: t("onboarding.ready.note"),
        primary: {
          label: name && !chatless ? t("onboarding.ready.hi", { name }) : t("onboarding.ready.home"),
          onClick: finish,
          icon: name && !chatless ? <MessageCircleIcon size={15} aria-hidden="true" /> : undefined,
          arrow: !name || chatless,
        },
      }}
    >
      {chatless && (
        <Card tone="warn" className="kin-ob-warn-chat">
          <p className="kin-ob-card-title">{t("onboarding.ready.warn", { name: name ?? "" })}</p>
          <p className="kin-ob-card-text">{t("onboarding.ready.warnText")}</p>
        </Card>
      )}
      <Card className="kin-ob-summary" aria-label={t("onboarding.ready.summary")}>
        {rows.map((row) => (
          <div key={row.id} className="kin-ob-sumrow" data-status={row.status}>
            {row.status === "done" ? (
              <CheckIcon size={14} aria-hidden="true" />
            ) : (
              <MinusIcon size={14} aria-hidden="true" />
            )}
            <b>{row.name}</b>
            <span>{row.text}</span>
          </div>
        ))}
      </Card>
    </StepFrame>
  );
}
