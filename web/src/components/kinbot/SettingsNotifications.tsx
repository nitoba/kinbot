// Settings › Notifications (board "07 · Settings · Notifications"): a banner when the browser can't notify, this
// device's switch, and the devices that get the push with "Send a test". The state of the device and the calls behind it
// are `useNotifySetup` (the same the Home card and the onboarding use), so there is one place that knows how push works.
import { BellOffIcon, LaptopIcon, SendIcon, SmartphoneIcon, TrashIcon } from "../../icons";
import { clsx } from "clsx";
import { Pill, Switch } from "../ui";
import { useNotifySetup } from "./NotificationsStep";
import { Setting } from "./SettingRows";
import { Group, IconTile, ListRow, Notice, Panel, RowsSkeleton, StatusPill } from "./SettingsKit";

const WALL = {
  blocked: {
    title: "Notifications are blocked in this browser",
    text: "Allow them in the address bar (lock icon › Notifications), then come back.",
  },
  insecure: {
    title: "Notifications need a secure address",
    text: "Open Kinbot through its HTTPS address (Tailscale or a Cloudflare link), or from this computer at 127.0.0.1.",
  },
  unsupported: {
    title: "This browser can't notify a closed app",
    text: "Use Chrome, Edge or Brave, or install Kinbot as an app. On iPhone and iPad, add Kinbot to the Home Screen first.",
  },
} as const;

/** What the browser says about notifications for this site. */
const PERMISSION = {
  granted: "Allowed",
  denied: "Blocked",
  default: "Not asked yet",
  unsupported: "Not available",
} as const;

const looksLikePhone = () => /iPhone|iPad|Android|Mobile/i.test(navigator.userAgent);

export function NotificationsSection() {
  const setup = useNotifySetup();
  const { state, busy, problem, test } = setup;
  if (!state) return <RowsSkeleton rows={2} label="Checking notifications" />;
  const stage = state.stage;
  const wall = stage === "blocked" || stage === "insecure" || stage === "unsupported" ? WALL[stage] : null;
  const Device = looksLikePhone() ? SmartphoneIcon : LaptopIcon;
  const others = Math.max(0, (state.devices ?? 0) - (stage === "on" ? 1 : 0));
  return (
    <>
      {wall && (
        <Notice icon={<BellOffIcon size={16} />} title={wall.title}>
          {wall.text}
          {stage === "blocked" && (
            <div className="mt-2">
              <Pill variant="soft" disabled={busy !== null} onClick={() => void setup.refresh()}>
                Check again
              </Pill>
            </div>
          )}
        </Notice>
      )}
      <Group title="This device">
        <Panel>
          <Setting id="notifications.device">
            <Switch
              checked={stage === "on"}
              disabled={busy !== null || (stage !== "on" && stage !== "off")}
              onChange={(on) => void (on ? setup.turnOn() : setup.turnOff())}
              label="Push notifications on this device"
              busy={busy === "on" || busy === "off"}
            />
          </Setting>
        </Panel>
        <p role="alert" className={clsx("mt-2 pl-1 text-[12.5px] text-danger-text", !problem && "sr-only")}>
          {problem}
        </p>
      </Group>
      <Group
        title="Devices"
        action={
          stage === "on" && (
            <Pill
              variant="soft"
              loading={busy === "test"}
              disabled={busy !== null}
              onClick={() => void setup.sendTest()}
            >
              <SendIcon size={14} aria-hidden="true" /> Send a test
            </Pill>
          )
        }
      >
        <Panel>
          <ListRow
            data-device="this"
            lead={
              <IconTile>
                <Device size={17} />
              </IconTile>
            }
            title="This browser"
            sub={
              <>
                {stage === "on" ? (
                  "Getting push, even with the tab closed"
                ) : stage === "blocked" ? (
                  <span className="text-warn-text">Blocked</span>
                ) : stage === "off" ? (
                  "Off · your browser asks once when you turn it on"
                ) : (
                  "Can't receive push"
                )}
                <span className="block">Browser permission: {PERMISSION[state.permission]}</span>
              </>
            }
            end={
              stage === "on" ? (
                <>
                  <StatusPill tone="ok" dot>
                    On
                  </StatusPill>
                  <button
                    type="button"
                    aria-label="Turn off notifications on this device"
                    disabled={busy !== null}
                    onClick={() => void setup.turnOff()}
                    className="grid size-8 place-items-center rounded-lg text-text-subtle hover:bg-hover hover:text-fg disabled:opacity-50"
                  >
                    <TrashIcon size={15} aria-hidden="true" />
                  </button>
                </>
              ) : stage === "blocked" ? (
                <StatusPill tone="warn">Blocked</StatusPill>
              ) : undefined
            }
          />
          {others > 0 && (
            <ListRow
              data-device="others"
              lead={
                <IconTile>
                  <SmartphoneIcon size={17} />
                </IconTile>
              }
              title={`${others} other ${others === 1 ? "device" : "devices"}`}
              sub="Registered at the gateway. Turn one off from the device itself."
            />
          )}
        </Panel>
        {test && (
          <p
            key={test.text}
            role="status"
            data-test-cause={test.cause}
            className={clsx("kin-swap mt-2 pl-1 text-[12.5px]", test.ok ? "text-success-text" : "text-danger-text")}
          >
            {test.text}
            {test.hint && <span className="mt-0.5 block text-text-subtle">{test.hint}</span>}
          </p>
        )}
      </Group>
    </>
  );
}
