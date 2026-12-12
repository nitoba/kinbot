// Settings › Notifications (board 41 "Notificações", #289): this device's switch and "Send a test" (and, when the browser can't
// notify, why), the other devices, then the quiet hours and the choices per kind and per bot (NotifyRules.tsx). The state of
// the device and the calls behind it are `useNotifySetup` (the same the Home card and the onboarding use), so there is one
// place that knows how push works.
import { clsx } from "clsx";
import { BellOffIcon, LaptopIcon, SendIcon, SmartphoneIcon } from "../../icons";
import { t } from "../../lib/i18n";
import { Pill, Switch } from "../ui";
import { Bone, BoneRows, Card, Loading, Note, Row, Rows, Section, Tile } from "./finish";
import { useNotifySetup } from "./NotificationsStep";
import { NotifyRulesSections } from "./NotifyRules";
import { Target } from "./SettingRows";

/** What stands between this browser and a notification, in words. */
const wallOf = (stage: "blocked" | "insecure" | "unsupported") => ({
  title: t(`notify.wall.${stage}.title`),
  text: t(`notify.wall.${stage}.text`),
});

const looksLikePhone = () => /iPhone|iPad|Android|Mobile/i.test(navigator.userAgent);

/** The page's shape while the browser is asked: the devices' heading and their rows. */
function Shapes() {
  return (
    <>
      <div className="mb-3 flex h-6 items-center">
        <Bone width={120} height={13} radius={6} />
      </div>
      <BoneRows rows={2} end={70} />
    </>
  );
}

export function NotificationsSection() {
  const setup = useNotifySetup();
  return (
    <Loading loading={!setup.state} label={t("notify.checking")} skeleton={<Shapes />}>
      {() => setup.state && <Notifications setup={setup} state={setup.state} />}
    </Loading>
  );
}

/** "Chrome on Linux": what the page can tell about the browser it runs in. */
function browserName(): string {
  const agent = navigator.userAgent;
  const browser = /Edg\//.test(agent)
    ? "Edge"
    : /OPR\//.test(agent)
      ? "Opera"
      : /Firefox\//.test(agent)
        ? "Firefox"
        : /Chrome\//.test(agent)
          ? "Chrome"
          : /Safari\//.test(agent)
            ? "Safari"
            : null;
  const system = /Android/.test(agent)
    ? "Android"
    : /iPhone|iPad/.test(agent)
      ? "iOS"
      : /Mac OS X/.test(agent)
        ? "macOS"
        : /Windows/.test(agent)
          ? "Windows"
          : /CrOS/.test(agent)
            ? "ChromeOS"
            : /Linux/.test(agent)
              ? "Linux"
              : null;
  if (browser && system) return t("notify.browserOn", { browser, system });
  return browser ?? system ?? t("notify.thisBrowser");
}

function Notifications({
  setup,
  state,
}: {
  setup: ReturnType<typeof useNotifySetup>;
  state: NonNullable<ReturnType<typeof useNotifySetup>["state"]>;
}) {
  const { busy, problem, test } = setup;
  const stage = state.stage;
  const on = stage === "on";
  const wall = stage === "blocked" || stage === "insecure" || stage === "unsupported" ? wallOf(stage) : null;
  const phone = looksLikePhone();
  const Device = phone ? SmartphoneIcon : LaptopIcon;
  const others = Math.max(0, (state.devices ?? 0) - (on ? 1 : 0));
  return (
    <>
      <Target id="notifications.device">
        <Section title={t("notify.here")}>
          {wall && (
            <Card tone={stage === "blocked" ? "danger" : "warn"} className="kin-notify-wall mb-3" role="status">
              <Tile tint={stage === "blocked" ? "danger" : "warn"}>
                <BellOffIcon size={18} />
              </Tile>
              <p className="min-w-0 flex-1">
                <strong className="block font-medium">{wall.title}</strong>
                <span className="text-[12.5px] text-muted">{wall.text}</span>
              </p>
              {stage === "blocked" && (
                <Pill variant="soft" disabled={busy !== null} onClick={() => void setup.refresh()}>
                  {t("notify.checkAgain")}
                </Pill>
              )}
            </Card>
          )}
          <Rows>
            <Row
              data-device="this"
              lead={
                <Tile tint={on ? "success" : undefined}>
                  <Device size={19} />
                </Tile>
              }
              title={phone ? t("notify.thisPhone") : t("notify.thisComputer")}
              detailTone={stage === "blocked" ? "warn" : undefined}
              detail={
                <>
                  {on
                    ? t("notify.onIn", { browser: browserName() })
                    : stage === "blocked"
                      ? t("notify.blockedWord")
                      : stage === "off"
                        ? t("notify.offAsk")
                        : t("notify.cant")}
                  <span className="block text-muted">
                    {t("notify.browserPermission", { state: t(`notify.permission.${state.permission}`) })}
                  </span>
                </>
              }
              end={
                <>
                  {on && (
                    <Pill
                      variant="soft"
                      loading={busy === "test"}
                      disabled={busy !== null}
                      onClick={() => void setup.sendTest()}
                    >
                      <SendIcon size={14} aria-hidden="true" /> {t("notify.sendTest")}
                    </Pill>
                  )}
                  <Switch
                    checked={on}
                    disabled={busy !== null || (stage !== "on" && stage !== "off")}
                    onChange={(next) => void (next ? setup.turnOn() : setup.turnOff())}
                    label={t("notify.switch")}
                    busy={busy === "on" || busy === "off"}
                  />
                </>
              }
            />
            {others > 0 && (
              <Row
                data-device="others"
                lead={
                  <Tile>
                    <SmartphoneIcon size={19} />
                  </Tile>
                }
                title={t("notify.others", { count: others })}
                detail={t("notify.registered")}
              />
            )}
          </Rows>
          <p role="alert" className={clsx("mt-2 text-[12.5px] text-danger-text", !problem && "sr-only")}>
            {problem}
          </p>
          {test && (
            <div key={test.text} data-test-cause={test.cause} className="mt-3">
              <Note tone={test.ok ? "success" : "danger"} role="status">
                {test.text}
                {test.hint && <span className="block text-muted">{test.hint}</span>}
              </Note>
            </div>
          )}
        </Section>
      </Target>
      <NotifyRulesSections />
    </>
  );
}
