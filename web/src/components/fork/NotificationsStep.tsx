// fork: "Tell me when a bot needs me", the step that turns notifications on. One bell, one button, and once it is on a
// "Send a test" button, so nobody has to wait for a real approval to find out it works. Settings › Notifications, the
// Home card and the onboarding (R6) all mount this; `onStage` tells the host where the device stands (the onboarding
// marks the step done on "on").
import { clsx } from "clsx";
import { Bell, BellOff, BellRing } from "lucide-react";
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
} from "../../lib/fork/notifySetup";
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
    if (!result.ok) setProblem(result.reason ?? "Couldn't change notifications.");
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

const ICON = { on: BellRing, blocked: BellOff, insecure: BellOff, unsupported: BellOff, off: Bell } as const;

export function NotificationsStep({
  onStage,
  onDone,
  compact = false,
  details = false,
}: {
  onStage?: (stage: NotifyStage) => void;
  /** Called once the device is on, for a host that moves to the next step. */
  onDone?: () => void;
  compact?: boolean;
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
      <div role="status" aria-label="Checking notifications" className="grid h-24 place-items-center">
        <Spinner />
      </div>
    );
  const copy = notifyCopy(stage);
  const Icon = ICON[stage];
  const permission = { granted: "Allowed", denied: "Blocked", default: "Not asked yet", unsupported: "Not available" }[
    state.permission
  ];
  return (
    <div
      data-notify-stage={stage}
      className={clsx(
        "flex items-start gap-3.5 rounded-[16px] border border-line bg-surface-raised",
        compact ? "p-3.5" : "p-4",
      )}
    >
      <span
        aria-hidden="true"
        // The bell rings when the device turns on or the test goes out: the one place this step "moves".
        data-ring={stage === "on" ? (test?.ok ? "test" : "on") : undefined}
        key={`${stage}-${test?.ok ? "test" : ""}`}
        className={clsx(
          "kin-bell grid size-10 shrink-0 place-items-center rounded-full",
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
          <p className="text-[13px] leading-5 text-text-subtle">{copy.text}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {stage === "off" && (
            <Pill loading={busy === "on"} disabled={busy !== null} onClick={() => void setup.turnOn()}>
              Turn on notifications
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
                Send a test
              </Pill>
              {!details && (
                <Pill variant="ghost" disabled={busy !== null} onClick={() => void setup.turnOff()}>
                  Turn off
                </Pill>
              )}
            </>
          )}
          {stage === "blocked" && (
            <Pill variant="soft" disabled={busy !== null} onClick={() => void setup.refresh()}>
              Check again
            </Pill>
          )}
          {stage === "off" && <span className="text-[12px] text-text-subtle">Your browser will ask once.</span>}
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
              <span>This device</span>
              <Switch
                checked={stage === "on"}
                disabled={busy !== null || (stage !== "on" && stage !== "off")}
                onChange={(on) => void (on ? setup.turnOn() : setup.turnOff())}
                label="Push notifications on this device"
              />
            </div>
            <p className="text-[12px] text-text-subtle">
              Browser permission: {permission} · Devices that get notifications: {state.devices ?? "—"}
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
