// The bodies of the onboarding's T3 Code, app and notification steps ("35 · First run"). The others have files of their own:
// OnboardingAccounts.tsx, OnboardingFirstBot.tsx, OnboardingConnect.tsx and OnboardingReady.tsx. Each draws
// what the step needs from what is true now (`useStep().live`) and puts its footer under it. Nothing here keeps a fact of its
// own: connected, installed and notifying are read live, and a click goes through the page's `next`, `skip` and `send`.
import { t } from "../../lib/i18n";
import { CheckIcon, DownloadIcon, ServerIcon, ServerOffIcon, SmartphoneIcon } from "../../icons";
import { useEffect, useRef, useState } from "react";
import { useInstall } from "../../lib/kinbot/install";
import { t3Line } from "../../lib/kinbot/onboardingModel";
import { allT3Clients } from "../../lib/t3";
import { useApp } from "../../store";
import { Avatar } from "../Avatar";
import { Pill } from "../ui";
import { Skeleton } from "./Shimmer";
import { NotificationsStep } from "./NotificationsStep";
import { Card, StepFrame, useStep } from "./OnboardingParts";
import { KinbotMark } from "./KinbotMark";

/** How often a T3 that doesn't answer is asked again, and what the page says while it waits. */
const RETRY_S = 10;

// ---------- 1 · T3 Code ----------

/** What a person can do from a terminal if "Try again" isn't enough: T3 Code's own command, the same on Linux and on a Mac. */
const RESTART = "t3 service restart";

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
                {t("onboarding.t3.missing")} <code>t3 service install</code> {t("onboarding.t3.missingAfter")}{" "}
                {t("onboarding.t3.desktop")}
              </p>
            </details>
            <span className="kin-ob-quiet">{t("onboarding.t3.again", { seconds })}</span>
          </div>
        </>
      )}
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
      : kind === "firefox" || kind === "safari"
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
      {!settled && kind === "safari" && (
        <Card data-app="safari">
          <span className="kin-ob-icon">
            <DownloadIcon size={18} aria-hidden="true" />
          </span>
          <div className="kin-ob-card-main">
            <p className="kin-ob-card-title">{t("onboarding.app.safari")}</p>
            <p className="kin-ob-card-text">{t("onboarding.app.safariText")}</p>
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
  const made = useApp((s) => (step.state.botSlug ? s.bots[step.state.botSlug] : undefined));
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
      {/* What a notification looks like: a sample, with your bot's face. */}
      <div className="kin-ob-notify">
        <div className="kin-ob-samples" role="img" aria-label={t("onboarding.notify.preview")}>
          {(["asks", "done"] as const).map((kind) => (
            <div key={kind} className="kin-ob-preview" data-kind={kind}>
              <span className="kin-ob-preview-icon">
                {made ? (
                  <Avatar shape={made.shape} color={made.color} picture={made.avatarImage} size={32} state="waiting" />
                ) : (
                  <KinbotMark size={30} />
                )}
              </span>
              <div className="kin-ob-card-main">
                <p className="kin-ob-card-title">
                  {kind === "asks"
                    ? t("onboarding.notify.previewTitle", { bot })
                    : t("onboarding.notify.doneTitle", { bot })}
                </p>
                <p className="kin-ob-card-text">
                  {kind === "asks" ? t("onboarding.notify.previewText") : t("onboarding.notify.doneText")}
                </p>
              </div>
              <span className="kin-ob-quiet">
                {kind === "asks" ? t("onboarding.notify.previewMeta") : t("onboarding.notify.doneMeta")}
              </span>
            </div>
          ))}
        </div>
        <NotificationsStep flat onStage={report} />
      </div>
    </StepFrame>
  );
}
