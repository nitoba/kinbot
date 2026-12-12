// The first run's "Take it on your phone" step (issue #288, Pencil section 41) and Home's reminder for whoever skipped it.
// On a computer: the code to scan, three rows that tick by themselves as the phone opens Kinbot, installs it and shows a test
// notification, and "Use away from home". On the phone itself: add to the home screen, allow notifications, get the test. What
// the phone did is the gateway's (lib/kinbot/phoneLink.ts); the way in is Settings › Remote access's, through the same calls.
import { useCallback, useEffect, useRef, useState } from "react";
import { BellOffIcon, CheckIcon, GlobeIcon, MailIcon, QrCodeIcon, SmartphoneIcon, XIcon } from "../../icons";
import { api, type AccessState } from "../../lib/api";
import { t } from "../../lib/i18n";
import { deviceKind } from "../../lib/kinbot/activity";
import { useInstall } from "../../lib/kinbot/install";
import { loadNotifyState, turnOnNotifications, type NotifyStage } from "../../lib/kinbot/notifySetup";
import { onboard, useOnboardingStore } from "../../lib/kinbot/onboarding";
import {
  awayOn,
  awayRoute,
  computerRows,
  dismissPhoneNudge,
  hostOf,
  mailLink,
  phoneApi,
  phoneNudgeDismissed,
  phoneUrl,
  shouldTest,
  testLate,
  type PhoneRow,
  type PhoneStatus,
} from "../../lib/kinbot/phoneLink";
import { openDialog, useApp } from "../../store";
import { QrCode } from "../QrCode";
import { Pill, Switch } from "../ui";
import { Bone, Card, Note, Tile } from "./finish";
import { StepFrame, useStep } from "./OnboardingParts";

/** How often the step asks the gateway what the phone did. */
const POLL_MS = 2_000;

/** What the gateway knows about the phone, asked again every 2 s while the step is open, and a clock for "didn't arrive". */
function usePhoneStatus() {
  const [status, setStatus] = useState<PhoneStatus | null>(null);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    let open = true;
    const ask = () =>
      phoneApi.status().then(
        (next) => open && setStatus(next),
        () => {},
      );
    void ask();
    const poll = setInterval(() => {
      setNow(Date.now());
      void ask();
    }, POLL_MS);
    return () => {
      open = false;
      clearInterval(poll);
    };
  }, []);
  // The first test goes by itself once a phone can get one; "Send again" sends another.
  const asked = useRef(false);
  const send = useCallback((again: boolean) => {
    asked.current = true;
    phoneApi.test(again).then(setStatus, () => {});
  }, []);
  useEffect(() => {
    if (shouldTest(status, asked.current)) send(false);
  }, [status, send]);
  return { status, now, send };
}

/** The way in for the phone (Settings › Remote access's state) and the switch that turns one on. */
function useAway() {
  const [access, setAccess] = useState<AccessState | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let open = true;
    api.access().then(
      (next) => open && setAccess(next),
      () => {},
    );
    return () => {
      open = false;
    };
  }, []);
  const turn = async (on: boolean) => {
    if (!access || busy) return;
    setBusy(true);
    setError("");
    try {
      if (on) {
        const route = awayRoute(access);
        if (route === "tailscale") setAccess(await api.tailscale(true));
        else if (route === "tunnel") setAccess(await api.tunnel(true));
      } else {
        let next = access;
        if (next.tailscale.enabled) next = await api.tailscale(false);
        if (next.tunnel.enabled) next = await api.tunnel(false);
        setAccess(next);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("words.somethingWrong"));
    }
    setBusy(false);
  };
  return { access, busy, error, turn };
}

function openRemoteAccess() {
  useApp.setState({ settingsPane: "access" });
  openDialog("settings");
}

/** "Use away from home": the switch, what is on, or where to set it up when this computer has neither way in. */
function AwayRow({ away, here }: { away: ReturnType<typeof useAway>; here: boolean }) {
  const { access, busy, error, turn } = away;
  if (access?.localOnly) return null;
  const url = phoneUrl(access);
  const on = awayOn(access);
  const none = !!access && !on && awayRoute(access) === null;
  const line = !access
    ? null
    : on && url
      ? t(here ? "onboarding.phone.awayHere" : "onboarding.phone.awayOn", { host: hostOf(url) })
      : none
        ? t("onboarding.phone.awayNone")
        : t(here ? "onboarding.phone.awayShort" : "onboarding.phone.awayText");
  return (
    <Card className="kin-ob-away" data-on={on || undefined}>
      <Tile size={38} tint={on ? "bot" : undefined}>
        <GlobeIcon size={17} aria-hidden="true" />
      </Tile>
      <div className="kin-ob-away-copy">
        <b id="kin-ob-away">{t("onboarding.phone.away")}</b>
        {line === null ? <Bone width="60%" height={10} /> : <span>{line}</span>}
        {error && (
          <span role="alert" className="kin-ob-away-error">
            {error}
          </span>
        )}
      </div>
      {none ? (
        <Pill variant="soft" onClick={openRemoteAccess}>
          {t("onboarding.phone.awayOpen")}
        </Pill>
      ) : (
        <Switch
          checked={on}
          busy={busy}
          // The phone that came in this way would lose the page it is on: it can only be turned off on the computer.
          disabled={!access || busy || (here && on)}
          labelledBy="kin-ob-away"
          onChange={(value) => void turn(value)}
        />
      )}
    </Card>
  );
}

function Rows({ rows }: { rows: PhoneRow[] }) {
  return (
    <ol className="kin-ob-phone-rows">
      {rows.map((row, index) => (
        <li key={row.id} data-row={row.id} data-state={row.state}>
          <span className="kin-ob-phone-num" aria-hidden="true">
            {row.state === "done" ? <CheckIcon size={14} /> : index + 1}
          </span>
          <span className="kin-ob-phone-copy">
            <b>{row.title}</b>
            <span key={row.sub} className="kin-swap">
              {row.sub}
            </span>
          </span>
        </li>
      ))}
    </ol>
  );
}

function Late({ onAgain }: { onAgain: () => void }) {
  return (
    <Note
      tone="warn"
      icon={<BellOffIcon size={16} aria-hidden="true" />}
      title={t("onboarding.phone.lateTitle")}
      action={
        <Pill variant="soft" onClick={onAgain}>
          {t("onboarding.phone.again")}
        </Pill>
      }
      className="kin-ob-late"
    >
      {t("onboarding.phone.lateText")}
    </Note>
  );
}

/** On a computer: the code, the three rows, and the way in. */
function ComputerPhone() {
  const step = useStep();
  const { status, now, send } = usePhoneStatus();
  const away = useAway();
  const url = phoneUrl(away.access);
  const rows = computerRows(status, now);
  const arrived = !!status?.test?.arrivedAt;
  const late = testLate(status, now);
  return (
    <StepFrame
      step="notify"
      heading={t("onboarding.phone.title")}
      footer={{
        back: true,
        primary: arrived
          ? { label: t("onboarding.continue"), onClick: () => step.next("notify") }
          : { label: t("onboarding.phone.later"), onClick: () => step.skip("notify"), quiet: true },
      }}
    >
      <Card tint="var(--bot)" className="kin-ob-phone" data-arrived={arrived || undefined}>
        <div className="kin-ob-qr-col">
          {url ? (
            <QrCode url={url} className="kin-ob-qr" />
          ) : (
            <div className="kin-ob-qr" data-empty="">
              {away.access ? (
                <>
                  <QrCodeIcon size={30} aria-hidden="true" />
                  <span>{t("onboarding.phone.noLink")}</span>
                </>
              ) : (
                <Bone width={176} height={176} radius={18} />
              )}
            </div>
          )}
          {url && (
            <span className="kin-ob-qr-host">
              <GlobeIcon size={12} aria-hidden="true" />
              <span className="truncate">{hostOf(url)}</span>
            </span>
          )}
        </div>
        <div className="kin-ob-phone-main">
          <Rows rows={rows} />
          {late && <Late onAgain={() => send(true)} />}
          {url && !arrived && (
            <a className="kin-ob-mail" href={mailLink(url)}>
              <MailIcon size={13} aria-hidden="true" />
              {t("onboarding.phone.mail")}
            </a>
          )}
        </div>
      </Card>
      <AwayRow away={away} here={false} />
    </StepFrame>
  );
}

/** An iPhone adds to the home screen from Share; everything else from the browser's menu. */
const addHow = () =>
  /iPhone|iPad|iPod/i.test(navigator.userAgent)
    ? t("onboarding.phone.here.addIos")
    : t("onboarding.phone.here.addAndroid");

/** On the phone itself: add to the home screen, allow notifications, get the test. */
function HerePhone() {
  const step = useStep();
  const { status, now, send } = usePhoneStatus();
  const away = useAway();
  const { kind } = useInstall();
  const [acked, setAcked] = useState(false);
  const [stage, setStage] = useState<NotifyStage | null>(null);
  const [asking, setAsking] = useState(false);
  const [problem, setProblem] = useState("");
  useEffect(() => {
    let open = true;
    void loadNotifyState().then((state) => open && setStage(state.stage));
    return () => {
      open = false;
    };
  }, []);
  const installed = kind === "installed";
  const added = installed || acked;
  const allowed = stage === "on";
  const noPush = stage === "unsupported" || stage === "insecure";
  const arrived = !!status?.test?.arrivedAt;
  const late = testLate(status, now);
  const allow = async () => {
    setAsking(true);
    setProblem("");
    const result = await turnOnNotifications();
    if (!result.ok) setProblem(result.reason ?? t("notify.errChange"));
    setStage((await loadNotifyState()).stage);
    setAsking(false);
  };
  const finish = () => {
    // The app went to the home screen here, so the computer's "Install the app" is settled too.
    if (installed && !step.state.outcomes.app) void onboard({ op: "complete", step: "app" });
    step.next("notify");
  };
  const rows: PhoneRow[] = [
    {
      id: "install",
      title: t("onboarding.phone.here.add"),
      sub: added ? t("onboarding.phone.here.added") : addHow(),
      state: added ? "done" : "current",
    },
    {
      id: "scan",
      title: t("onboarding.phone.here.allow"),
      sub: allowed
        ? t("onboarding.phone.here.allowed")
        : stage === "blocked"
          ? t("onboarding.phone.here.blocked")
          : t("onboarding.phone.here.allowText"),
      state: allowed ? "done" : stage === "blocked" ? "failed" : added ? "current" : "next",
    },
    {
      id: "test",
      title: t("onboarding.phone.test"),
      sub: arrived
        ? t("onboarding.phone.arrived")
        : late
          ? t("onboarding.phone.late")
          : status?.test
            ? t("onboarding.phone.waitingTest")
            : t("onboarding.phone.testText"),
      state: arrived ? "done" : late ? "failed" : allowed ? "current" : "next",
    },
  ];
  const primary = arrived
    ? { label: t("onboarding.continue"), onClick: finish }
    : !added
      ? { label: t("onboarding.phone.here.addedButton"), onClick: () => setAcked(true), arrow: false }
      : !allowed && !noPush && stage !== "blocked"
        ? { label: t("onboarding.phone.here.allow"), onClick: () => void allow(), busy: asking, arrow: false }
        : { label: t("onboarding.continue"), onClick: finish, disabled: !arrived };
  return (
    <StepFrame
      step="notify"
      heading={t("onboarding.phone.here.title")}
      lede={t("onboarding.phone.here.lede")}
      footer={{
        back: true,
        secondary: arrived ? undefined : { label: t("onboarding.phone.later"), onClick: () => step.skip("notify") },
        primary,
      }}
    >
      {noPush && !installed && (
        <Note
          tone="warn"
          icon={<SmartphoneIcon size={16} aria-hidden="true" />}
          title={t("onboarding.phone.noPush.title")}
        >
          {t("onboarding.phone.noPush.text")}
        </Note>
      )}
      <Card tint="var(--bot)" className="kin-ob-phone" data-here="">
        <div className="kin-ob-phone-main">
          <Rows rows={rows} />
          {late && <Late onAgain={() => send(true)} />}
          {problem && (
            <p role="alert" className="kin-ob-away-error">
              {problem}
            </p>
          )}
        </div>
      </Card>
      <AwayRow away={away} here />
    </StepFrame>
  );
}

export function PhoneStep() {
  return useStep().live.phone ? <HerePhone /> : <ComputerPhone />;
}

// ---------- Home ----------

/**
 * Home's reminder for whoever skipped the phone step: "Take your crew on your phone", with the code a tap away, until a phone
 * can get notifications or the X is pressed (remembered on this device). Anywhere else it leaves its place to `fallback`.
 */
export function PhoneNudge({ fallback }: { fallback: React.ReactNode }) {
  const skipped = useOnboardingStore((store) => store.state?.outcomes.notify === "skipped");
  const [hidden, setHidden] = useState(phoneNudgeDismissed);
  const [phones, setPhones] = useState<number | null>(null);
  const asks = skipped && !hidden && deviceKind() !== "phone";
  useEffect(() => {
    if (!asks) return;
    let open = true;
    phoneApi.status().then(
      (status) => open && setPhones(status.phones),
      () => open && setPhones(0),
    );
    return () => {
      open = false;
    };
  }, [asks]);
  if (!asks || phones !== 0) return phones === null && asks ? null : fallback;
  return (
    <Card className="kin-phone-nudge kin-swap" data-testid="phone-nudge" tint="var(--action)">
      <Tile size={40} tint="var(--action)">
        <SmartphoneIcon size={18} aria-hidden="true" />
      </Tile>
      <div className="kin-phone-nudge-copy">
        <b>{t("onboarding.phone.nudge.title")}</b>
        <span>{t("onboarding.phone.nudge.text")}</span>
      </div>
      <Pill variant="soft" onClick={() => openDialog("mobile")}>
        <QrCodeIcon size={14} aria-hidden="true" />
        {t("onboarding.phone.nudge.show")}
      </Pill>
      <button
        type="button"
        className="kf-icon-btn"
        aria-label={t("common.dismiss")}
        onClick={() => {
          dismissPhoneNudge();
          setHidden(true);
        }}
      >
        <XIcon size={15} aria-hidden="true" />
      </button>
    </Card>
  );
}
