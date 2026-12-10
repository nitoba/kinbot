// Settings › Notifications (board "07 · Settings · Notifications"): a banner when the browser can't notify, this
// device's switch, and the devices that get the push with t("notify.sendTest"). The state of the device and the calls behind it
// are `useNotifySetup` (the same the Home card and the onboarding use), so there is one place that knows how push works.
import { BellOffIcon, LaptopIcon, SendIcon, SmartphoneIcon, TrashIcon } from "../../icons";
import { clsx } from "clsx";
import { Pill, Switch } from "../ui";
import { useNotifySetup } from "./NotificationsStep";
import { Setting } from "./SettingRows";
import { Group, IconTile, ListRow, Notice, Panel, RowsSkeleton, StatusPill } from "./SettingsKit";
import { t } from "../../lib/i18n";

/** What stands between this browser and a notification, in words. */
const wallOf = (stage: "blocked" | "insecure" | "unsupported") => ({
  title: t(`notify.wall.${stage}.title`),
  text: t(`notify.wall.${stage}.text`),
});

const looksLikePhone = () => /iPhone|iPad|Android|Mobile/i.test(navigator.userAgent);

export function NotificationsSection() {
  const setup = useNotifySetup();
  const { state, busy, problem, test } = setup;
  if (!state) return <RowsSkeleton rows={2} label={t("notify.checking")} />;
  const stage = state.stage;
  const wall = stage === "blocked" || stage === "insecure" || stage === "unsupported" ? wallOf(stage) : null;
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
                {t("notify.checkAgain")}
              </Pill>
            </div>
          )}
        </Notice>
      )}
      <Group title={t("notify.thisDevice")}>
        <Panel>
          <Setting id="notifications.device">
            <Switch
              checked={stage === "on"}
              disabled={busy !== null || (stage !== "on" && stage !== "off")}
              onChange={(on) => void (on ? setup.turnOn() : setup.turnOff())}
              label={t("notify.switch")}
              busy={busy === "on" || busy === "off"}
            />
          </Setting>
        </Panel>
        <p role="alert" className={clsx("mt-2 pl-1 text-[12.5px] text-danger-text", !problem && "sr-only")}>
          {problem}
        </p>
      </Group>
      <Group
        title={t("notify.devices")}
        action={
          stage === "on" && (
            <Pill
              variant="soft"
              loading={busy === "test"}
              disabled={busy !== null}
              onClick={() => void setup.sendTest()}
            >
              <SendIcon size={14} aria-hidden="true" /> {t("notify.sendTest")}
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
            title={t("notify.thisBrowser")}
            sub={
              <>
                {stage === "on" ? (
                  t("notify.getting")
                ) : stage === "blocked" ? (
                  <span className="text-warn-text">{t("notify.blockedWord")}</span>
                ) : stage === "off" ? (
                  t("notify.offAsk")
                ) : (
                  t("notify.cant")
                )}
                <span className="block">
                  {t("notify.browserPermission", { state: t(`notify.permission.${state.permission}`) })}
                </span>
              </>
            }
            end={
              stage === "on" ? (
                <>
                  <StatusPill tone="ok" dot>
                    {t("notify.on")}
                  </StatusPill>
                  <button
                    type="button"
                    aria-label={t("notify.turnOff")}
                    disabled={busy !== null}
                    onClick={() => void setup.turnOff()}
                    className="grid size-8 place-items-center rounded-lg text-text-subtle hover:bg-hover hover:text-fg disabled:opacity-50"
                  >
                    <TrashIcon size={15} aria-hidden="true" />
                  </button>
                </>
              ) : stage === "blocked" ? (
                <StatusPill tone="warn">{t("notify.blockedWord")}</StatusPill>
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
              title={t("notify.others", { count: others })}
              sub={t("notify.registered")}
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
