// "Tell me when a bot needs me", the step that turns notifications on. One bell, one button, and once it is on a
// "Send a test" button, so nobody has to wait for a real approval to find out it works. Settings › Notifications, the
// Home card and the onboarding (R6) all mount this; `onStage` tells the host where the device stands (the onboarding
// marks the step done on "on").
import { t } from "../../lib/i18n";
import { clsx } from "clsx";
import { BellIcon, BellOffIcon, BellRingIcon } from "../../icons";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  loadNotifyState,
  notifyCopy,
  sendTestNotification,
  turnOffNotifications,
  turnOnNotifications,
  type NotifyStage,
  type NotifyState,
  type TestOutcome,
} from "../../lib/kinbot/notifySetup";
import { Pill, Spinner, Switch } from "../ui";

/** The state of this device and the actions on it, shared by every place the step is drawn. */
export function useNotifySetup(onStage?: (stage: NotifyStage) => void) {
  const [state, setState] = useState<NotifyState | null>(null);
  const [busy, setBusy] = useState<"on" | "off" | "test" | null>(null);
  const [problem, setProblem] = useState("");
  const [test, setTest] = useState<TestOutcome | null>(null);
  const live = useRef(true);
  const report = useRef(onStage);
  useEffect(() => {
    report.current = onStage;
  });
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  const refresh = useCallback(async () => {
    const next = await loadNotifyState();
    if (!live.current) return next;
    setState(next);
    report.current?.(next.stage);
    return next;
  }, []);
  useEffect(() => {
    void refresh();
  }, [refresh]);
  const run = async (kind: "on" | "off", action: () => Promise<{ ok: boolean; reason?: string }>) => {
    setBusy(kind);
    setProblem("");
    setTest(null);
    const result = await action();
    if (!result.ok) setProblem(result.reason ?? t("notify.errChange"));
    await refresh();
    if (live.current) setBusy(null);
  };
  return {
    state,
    busy,
    problem,
    test,
    refresh,
    turnOn: () => run("on", turnOnNotifications),
    turnOff: () => run("off", turnOffNotifications),
    sendTest: async () => {
      setBusy("test");
      setTest(null);
      const outcome = await sendTestNotification(state?.endpoint);
      if (!live.current) return;
      setTest(outcome);
      setBusy(null);
    },
  };
}

const ICON = {
  on: BellRingIcon,
  blocked: BellOffIcon,
  insecure: BellOffIcon,
  unsupported: BellOffIcon,
  off: BellIcon,
} as const;

export function NotificationsStep({
  onStage,
  onDone,
  compact = false,
  flat = false,
  details = false,
}: {
  onStage?: (stage: NotifyStage) => void;
  /** Called once the device is on, for a host that moves to the next step. */
  onDone?: () => void;
  compact?: boolean;
  /** Inside a card that already says what this is (the first run): no box of its own, and "off" is only the button. */
  flat?: boolean;
  /** Settings also says what the browser allows and how many devices get the push. */
  details?: boolean;
}) {
  const setup = useNotifySetup((stage) => {
    onStage?.(stage);
  });
  const { state, busy, problem, test } = setup;
  const stage = state?.stage ?? "off";
  const wasOn = useRef(false);
  useEffect(() => {
    if (stage === "on" && !wasOn.current) onDone?.();
    wasOn.current = stage === "on";
  }, [stage, onDone]);
  if (!state)
    return (
      <div role="status" aria-label={t("notify.checking")} className="grid h-24 place-items-center">
        <Spinner />
      </div>
    );
  if (flat && stage === "off")
    return (
      <div data-notify-stage="off" className="kin-swap flex w-full flex-col items-center gap-2.5 text-center">
        <Pill
          // i18n-ok: class names
          className="h-11 gap-2 rounded-xl bg-bot! px-5 text-on-bot!"
          loading={busy === "on"}
          disabled={busy !== null}
          onClick={() => void setup.turnOn()}
        >
          <BellIcon size={16} aria-hidden="true" /> {t("notify.turnOn")}
        </Pill>
        <span className="text-[12.5px] text-text-subtle">{t("notify.askOnce")}</span>
        <p role="alert" className={problem ? "kin-swap text-[12.5px] text-danger-text" : "sr-only"}>
          {problem}
        </p>
      </div>
    );
  const copy = notifyCopy(stage);
  const Icon = ICON[stage];
  const permission = t(`notify.perm.${state.permission}`);
  return (
    <div
      data-notify-stage={stage}
      className={clsx(
        "flex items-start gap-3.5",
        flat
          ? "kin-swap w-full max-w-[440px]"
          : clsx("kf-card", compact ? "p-4" : "p-[18px]"),
      )}
    >
      <span
        aria-hidden="true"
        // The bell rings when the device turns on or the test goes out: the one place this step "moves".
        data-ring={stage === "on" ? (test?.ok ? "test" : "on") : undefined}
        key={`${stage}-${test?.ok ? "test" : ""}`}
        className={clsx(
          "kin-bell grid size-11 shrink-0 place-items-center rounded-[13px]",
          stage === "on"
            ? "bg-success-bg text-success-text"
            : stage === "off"
              ? "bg-bot-bg text-bot-text"
              : "bg-fill-2 text-text-subtle",
        )}
      >
        <Icon size={20} />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-2.5">
        <div key={stage} className="kin-swap flex flex-col gap-1">
          <h3 className="text-[14.5px] font-semibold">{copy.title}</h3>
          <p className="text-[13px] leading-5 text-muted">{copy.text}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {stage === "off" && (
            // On Home the main button is another: this is an offer.
            <Pill
              variant={compact ? "soft" : "primary"}
              loading={busy === "on"}
              disabled={busy !== null}
              onClick={() => void setup.turnOn()}
            >
              {t("notify.turnOn")}
            </Pill>
          )}
          {stage === "on" && (
            <>
              <Pill
                variant="soft"
                loading={busy === "test"}
                disabled={busy !== null}
                onClick={() => void setup.sendTest()}
              >
                {t("notify.sendTest")}
              </Pill>
              {!details && (
                <Pill variant="ghost" disabled={busy !== null} onClick={() => void setup.turnOff()}>
                  {t("notify.turnOff")}
                </Pill>
              )}
            </>
          )}
          {stage === "blocked" && (
            <Pill variant="soft" disabled={busy !== null} onClick={() => void setup.refresh()}>
              {t("notify.checkAgain")}
            </Pill>
          )}
          {stage === "off" && <span className="text-[12px] text-muted">{t("notify.askOnce")}</span>}
        </div>
        {test && (
          <p
            key={test.text}
            role="status"
            data-test-cause={test.cause}
            className={clsx("kin-swap text-[12.5px]", test.ok ? "text-success-text" : "text-danger-text")}
          >
            {test.text}
            {test.hint && <span className="mt-0.5 block text-text-subtle">{test.hint}</span>}
          </p>
        )}
        {details && (
          <div className="flex flex-col gap-2 border-t border-line pt-2.5">
            <div className="flex items-center justify-between gap-3 text-[13px]">
              <span>{t("notify.thisDevice")}</span>
              <Switch
                checked={stage === "on"}
                disabled={busy !== null || (stage !== "on" && stage !== "off")}
                onChange={(on) => void (on ? setup.turnOn() : setup.turnOff())}
                label={t("notify.pushLabel")}
              />
            </div>
            <p className="text-[12px] text-text-subtle">
              {t("notify.details", { permission, devices: state.devices ?? "—" })}
            </p>
          </div>
        )}
        <p role="alert" className={problem ? "kin-swap text-[12.5px] text-danger-text" : "sr-only"}>
          {problem}
        </p>
      </div>
    </div>
  );
}
