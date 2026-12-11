// Settings › Notifications (board "07 · Settings · Notifications", with the finish of 34): a card with this device's switch and
// what a notification looks like (and, when the browser can't notify, why), and the devices that get the push with "Send a test". The state of the device and the calls behind it
// are `useNotifySetup` (the same the Home card and the onboarding use), so there is one place that knows how push works.
import { clsx } from "clsx";
import { BellOffIcon, BellRingIcon, LaptopIcon, SendIcon, SmartphoneIcon, TrashIcon } from "../../icons";
import { t } from "../../lib/i18n";
import { useApp } from "../../store";
import { Avatar } from "../Avatar";
import { Pill, Switch } from "../ui";
import { Bone, BoneRows, Chip, Loading, Note, Row, Rows, Section, Tile } from "./finish";
import { KinbotMark } from "./KinbotMark";
import { useNotifySetup } from "./NotificationsStep";
import { entryOf, Target } from "./SettingRows";
import { Hero } from "./SettingsKit";

/** What stands between this browser and a notification, in words. */
const wallOf = (stage: "blocked" | "insecure" | "unsupported") => ({
  title: t(`notify.wall.${stage}.title`),
  text: t(`notify.wall.${stage}.text`),
});

const looksLikePhone = () => /iPhone|iPad|Android|Mobile/i.test(navigator.userAgent);

/** What arrives on a device: a notification of the lead bot's, over one that came before. Decoration. */
function NoticeArt({ off }: { off: boolean }) {
  const lead = useApp((state) => Object.values(state.bots).find((bot) => bot.primary && !bot.hidden));
  return (
    <span aria-hidden="true" className="kin-notice-art" data-off={off ? "" : undefined}>
      <span className="kin-notice-back" />
      <span className="kin-notice-card">
        {lead ? (
          <Avatar
            shape={lead.shape}
            color={lead.color}
            picture={lead.avatarImage}
            size={30}
            state={off ? "sleeping" : "happy"}
          />
        ) : (
          <KinbotMark size={30} mood={off ? "sleeping" : "happy"} />
        )}
        <span className="kin-notice-lines">
          <i />
          <i />
        </span>
        {off ? <BellOffIcon size={15} /> : <BellRingIcon size={15} className="kin-notice-bell" />}
      </span>
    </span>
  );
}

/** The card's shape while the browser is asked. */
function Shapes() {
  return (
    <>
      <div className="kf-card kin-hero">
        <div className="kin-hero-main">
          <Bone width={148} height={76} radius={18} />
          <div className="kin-hero-copy flex flex-col gap-3">
            <Bone width={240} height={18} radius={8} className="max-w-full" />
            <Bone width={300} height={10} radius={5} className="max-w-full" />
          </div>
          <Bone width={38} height={22} radius={11} />
        </div>
      </div>
      <div className="mb-3 flex h-6 items-center">
        <Bone width={96} height={13} radius={6} />
      </div>
      <BoneRows rows={1} end={70} />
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
  const Device = looksLikePhone() ? SmartphoneIcon : LaptopIcon;
  const others = Math.max(0, (state.devices ?? 0) - (on ? 1 : 0));
  const entry = entryOf("notifications.device");
  return (
    <>
      <Target id="notifications.device">
        <Hero
          on={on}
          tint={wall ? "var(--warn)" : "var(--bot)"}
          tone={wall ? "warn" : undefined}
          art={<NoticeArt off={!on} />}
          title={entry.label}
          action={
            <Switch
              checked={on}
              disabled={busy !== null || (stage !== "on" && stage !== "off")}
              onChange={(next) => void (next ? setup.turnOn() : setup.turnOff())}
              label={t("notify.switch")}
              busy={busy === "on" || busy === "off"}
            />
          }
          foot={
            wall && (
              <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-4 gap-y-2" role="status">
                <p className="min-w-0 flex-[1_1_240px] text-warn-text">
                  <strong className="font-semibold">{wall.title}.</strong> {wall.text}
                </p>
                {stage === "blocked" && (
                  <Pill variant="soft" disabled={busy !== null} onClick={() => void setup.refresh()}>
                    {t("notify.checkAgain")}
                  </Pill>
                )}
              </div>
            )
          }
        >
          {entry.helper}
        </Hero>
      </Target>
      <p role="alert" className={clsx("-mt-5 mb-6 text-[12.5px] text-danger-text", !problem && "sr-only")}>
        {problem}
      </p>
      <Section
        title={t("notify.devices")}
        action={
          on && (
            <Pill
              variant="tonal"
              loading={busy === "test"}
              disabled={busy !== null}
              onClick={() => void setup.sendTest()}
              className="max-md:h-11"
            >
              <SendIcon size={14} aria-hidden="true" /> {t("notify.sendTest")}
            </Pill>
          )
        }
      >
        <Rows>
          <Row
            data-device="this"
            lead={
              <Tile tint={on ? "success" : undefined}>
                <Device size={19} />
              </Tile>
            }
            title={t("notify.thisBrowser")}
            detailTone={stage === "blocked" ? "warn" : undefined}
            detail={
              <>
                {on
                  ? t("notify.getting")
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
              on ? (
                <>
                  <Chip tone="ok" dot>
                    {t("notify.on")}
                  </Chip>
                  <button
                    type="button"
                    aria-label={t("notify.turnOff")}
                    disabled={busy !== null}
                    onClick={() => void setup.turnOff()}
                    className="kf-icon-btn"
                    data-danger=""
                  >
                    <TrashIcon size={16} aria-hidden="true" />
                  </button>
                </>
              ) : (
                stage === "blocked" && <Chip tone="warn">{t("notify.blockedWord")}</Chip>
              )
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
        {test && (
          <div key={test.text} data-test-cause={test.cause} className="mt-3">
            <Note tone={test.ok ? "success" : "danger"} role="status">
              {test.text}
              {test.hint && <span className="block text-muted">{test.hint}</span>}
            </Note>
          </div>
        )}
      </Section>
    </>
  );
}
