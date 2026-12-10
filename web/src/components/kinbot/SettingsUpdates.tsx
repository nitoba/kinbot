// Settings › Updates (board "34 · Settings · Updates"): a card that says whether a newer version is ready, with your bots'
// faces, "Install and restart" and what it adds; how to update; and the versions this copy has had. It calls the same routes
// as before: check now, update (the gateway restarts and the page reloads once it answers with the new version), update
// automatically, why the last update didn't stay, the notes of this version and the T3 Code server's version. The board's
// "Test versions" switch isn't here (the gateway has one channel), and the bar while installing doesn't show a percentage:
// the gateway doesn't report one.
import { CircleCheckIcon, DownloadIcon, InfoIcon, Undo2Icon } from "../../icons";
import { clsx } from "clsx";
import { useEffect, useState } from "react";
import { api, type SystemInfo } from "../../lib/api";
import { fmt, t } from "../../lib/i18n";
import { readSystem } from "../../lib/kinbot/systemInfo";
import { timeAgo } from "../../lib/projects";
import type { AvatarState } from "../../lib/character";
import { PRODUCT_NAME } from "../../../../shared/brand.mts";
import { useApp } from "../../store";
import { Avatar } from "../Avatar";
import { runUpdate } from "../RemoteAccess";
import { ReleaseNotesView } from "../ReleaseNotes";
import { EnvironmentError, useEnvironment } from "../SettingsDialog";
import { Pill, Switch } from "../ui";
import { KinbotMark } from "./KinbotMark";
import { Setting, Target } from "./SettingRows";
import { Group, ListRow, Notice, Panel, StatusPill } from "./SettingsKit";
import { Skeleton } from "./Shimmer";
import { UpdateOutcome } from "./UpdateOutcome";

const message = (error: unknown) => (error instanceof Error ? error.message : t("updates.wentWrong"));

/** Up to three of your bots, the first one bigger and in the middle. With no bot yet, Kinbot's own face. */
function Faces({ state }: { state: AvatarState }) {
  const bots = useApp((app) => app.bots);
  const shown = Object.values(bots)
    .filter((bot) => !bot.hidden)
    .slice(0, 3);
  const [lead, left, right] = shown;
  if (!lead) return <KinbotMark size={64} />;
  return (
    <span aria-hidden="true" className="kin-update-faces flex shrink-0 items-end">
      {[left, lead, right].map(
        (bot, index) =>
          bot && (
            <span key={bot.slug} className={clsx(index === 1 ? "z-10" : index === 0 ? "-mr-3" : "-ml-3")}>
              <Avatar
                shape={bot.shape}
                color={bot.color}
                picture={bot.avatarImage}
                size={index === 1 ? 76 : 52}
                state={state}
              />
            </span>
          ),
      )}
    </span>
  );
}

function Hero({
  face,
  title,
  children,
  action,
  on,
  below,
}: {
  face: AvatarState;
  title: React.ReactNode;
  children: React.ReactNode;
  action?: React.ReactNode;
  on?: boolean;
  below?: React.ReactNode;
}) {
  return (
    <div data-on={on || undefined} className="kin-update-hero mb-8 overflow-hidden rounded-[24px] border border-line">
      <div className="flex flex-wrap items-center gap-x-5 gap-y-3 p-5">
        <Faces state={face} />
        <div className="min-w-0 flex-1 basis-[220px]">
          <div className="font-display text-[22px] leading-7 font-semibold">{title}</div>
          <div className="mt-0.5 text-[13.5px] text-text-subtle">{children}</div>
        </div>
        {action}
      </div>
      {below}
    </div>
  );
}

function HeroSkeleton() {
  return (
    <div role="status" aria-label={t("updates.checkingLabel")} className="shimmer-container mb-8">
      <Panel>
        <div className="flex min-h-[116px] items-center gap-5 p-5">
          <Skeleton width={76} height={76} radius={38} />
          <div className="flex flex-1 flex-col gap-2.5">
            <Skeleton width={210} height={16} radius={6} />
            <Skeleton width={260} height={10} radius={4} />
          </div>
          <Skeleton width={110} height={40} radius={12} />
        </div>
      </Panel>
    </div>
  );
}

function T3Row() {
  const { state, retry } = useEnvironment();
  return (
    <>
      {state.kind === "error" && <EnvironmentError retry={retry} />}
      <Setting id="updates.t3">
        <span className="text-[12.5px] text-text-subtle">
          {state.kind === "loading"
            ? t("updates.loading")
            : state.kind === "ready"
              ? t("updates.server", {
                  version: state.value.serverVersion,
                  protocol: state.value.protocol === "Not reported" ? t("computer.notReported") : state.value.protocol,
                })
              : t("updates.unavailable")}
        </span>
      </Setting>
    </>
  );
}

export function UpdatesSection() {
  const [info, setInfo] = useState<SystemInfo | null>(null);
  const [error, setError] = useState("");
  const [checking, setChecking] = useState(false);
  const [updating, setUpdating] = useState<string | null>(null);
  const [notes, setNotes] = useState(false);

  const check = async (force: boolean) => {
    setChecking(true);
    try {
      setInfo(await readSystem(force));
      setError("");
    } catch (cause) {
      setError(message(cause));
    } finally {
      setChecking(false);
    }
  };
  useEffect(() => {
    let live = true;
    readSystem()
      .then((value) => live && setInfo(value))
      .catch((cause) => live && setError(message(cause)));
    return () => {
      live = false;
    };
  }, []);

  const update = async () => {
    setError("");
    try {
      let started = false;
      // The gateway restarts on the new version; runUpdate reloads once it answers with it.
      const failed = await runUpdate((version) => {
        started = true;
        setUpdating(version);
      });
      if (!started) return void check(true);
      if (failed) {
        setUpdating(null);
        setError(failed);
      }
    } catch (cause) {
      setUpdating(null);
      setError(message(cause));
    }
  };
  const setAuto = async (auto: boolean) => {
    setInfo((current) => current && { ...current, auto });
    try {
      const saved = await api.setAutoUpdate(auto);
      setInfo((current) => current && { ...current, ...saved });
    } catch (cause) {
      setInfo((current) => current && { ...current, auto: !auto });
      setError(message(cause));
    }
  };

  const latest = info?.latest;
  const canUpdate = !!info?.installed && info.service;
  const last = info?.lastUpdate;
  const history = last && (last.phase === "done" || last.phase === "rolledBack") && last.to !== last.from ? last : null;
  const checkNow = (
    <Pill variant="soft" className="h-10 px-4 max-md:h-11" disabled={checking} onClick={() => void check(true)}>
      {checking ? t("updates.checking") : t("updates.checkNow")}
    </Pill>
  );

  let hero: React.ReactNode;
  if (!info) {
    hero = error ? (
      <Hero face="failed" title={t("updates.checkFailed")} action={checkNow}>
        <span role="alert">
          {t("updates.tryInAMoment", { reason: error ? error.replace(/[.\s]+$/, "") : t("updates.noAnswer") })}
        </span>
      </Hero>
    ) : (
      <HeroSkeleton />
    );
  } else if (updating) {
    hero = (
      <Hero
        on
        face="sleeping"
        title={t("updates.updatingTo", { version: updating })}
        below={
          <div className="px-5 pb-5">
            <div
              role="progressbar"
              aria-label={t("updates.updatingTo", { version: updating })}
              className="kin-update-bar"
            >
              <span />
            </div>
          </div>
        }
      >
        <span role="status">{t("updates.restarts", { product: PRODUCT_NAME })}</span>
      </Hero>
    );
  } else if (info.updateAvailable && latest) {
    hero = (
      <Hero
        on
        face="happy"
        title={t("updates.ready", { product: PRODUCT_NAME, version: latest.version })}
        action={
          canUpdate ? (
            // i18n-ok: class names
            <Pill className="h-11 bg-bot! px-5 text-on-bot!" onClick={() => void update()}>
              <DownloadIcon size={15} aria-hidden="true" /> {t("updates.install")}
            </Pill>
          ) : (
            checkNow
          )
        }
        below={
          <>
            <div className="px-5 pb-4">
              <ReleaseNotesView release={latest} />
            </div>
            <div className="flex items-start gap-2.5 border-t border-line px-5 py-3.5 text-[12.5px] leading-5 text-text-subtle">
              <InfoIcon size={15} aria-hidden="true" className="mt-0.5 shrink-0" />
              <p className="min-w-0">
                {info.waiting ? (
                  t("updates.waiting", { version: info.waiting.version })
                ) : canUpdate ? (
                  t("updates.pauses", { product: PRODUCT_NAME })
                ) : info.installed ? (
                  <>
                    {t("updates.runOnServer")} <code>kinbot update</code>
                  </>
                ) : (
                  <>
                    {t("updates.fromCheckout")} <code>git pull &amp;&amp; bun run setup</code>
                  </>
                )}
              </p>
            </div>
          </>
        }
      >
        {t("updates.youHave", { version: info.version })}
        {latest.publishedAt && <> · {t("updates.released", { when: timeAgo(latest.publishedAt) })}</>}
        {info.checkedAt && <> · {t("updates.checked", { when: timeAgo(info.checkedAt) })}</>}
      </Hero>
    );
  } else {
    hero = (
      <Hero
        face={info.error ? "failed" : "idle"}
        title={info.error ? `${PRODUCT_NAME} ${info.version}` : t("updates.upToDate", { product: PRODUCT_NAME })}
        action={checkNow}
      >
        {info.error
          ? t("updates.checkFailedBecause", { reason: info.error })
          : [
              t("updates.version", { version: info.version }),
              info.checkedAt ? t("updates.checked", { when: timeAgo(info.checkedAt) }) : "",
            ]
              .filter(Boolean)
              .join(" · ")}
      </Hero>
    );
  }

  return (
    <>
      {/* With no answer at all the card says why, once. */}
      {error && info && (
        <Notice tone="danger">
          <span role="alert">{error}</span>
        </Notice>
      )}
      {info && <UpdateOutcome last={info.lastUpdate} running={info.version} /> /* why the last update didn't stay */}
      <Target id="updates.version">{hero}</Target>
      {info?.runtimeNote && <p className="-mt-5 mb-6 text-[12.5px] leading-5 text-text-subtle">{info.runtimeNote}</p>}
      <Group title={t("updates.how")}>
        <Panel>
          <Setting id="updates.auto">
            {info ? (
              <Switch checked={info.auto} onChange={(on) => void setAuto(on)} label={t("updates.autoSwitch")} />
            ) : error ? (
              <span className="text-[12.5px] text-text-subtle">{t("updates.unavailable")}</span>
            ) : (
              <Skeleton width={38} height={22} radius={11} />
            )}
          </Setting>
          <T3Row />
        </Panel>
        {info && !canUpdate && (
          <p className="mt-2 pl-1 text-[12.5px] text-text-subtle">
            {t("updates.needsInstaller", { product: PRODUCT_NAME })}
          </p>
        )}
      </Group>
      {(history || info?.current) && (
        <Group title={t("updates.versions")}>
          <Panel>
            {history && (
              <ListRow
                data-history={history.phase}
                className="min-h-[60px] px-4"
                lead={
                  <span
                    className={clsx(
                      "grid size-9 shrink-0 place-items-center rounded-full",
                      history.phase === "done" ? "bg-success-bg text-success-text" : "bg-warn-bg text-warn-text",
                    )}
                  >
                    {history.phase === "done" ? (
                      <CircleCheckIcon size={18} aria-hidden="true" />
                    ) : (
                      <Undo2Icon size={18} aria-hidden="true" />
                    )}
                  </span>
                }
                title={history.to}
                sub={`${fmt.date(new Date(history.at), "monthDay")} · ${
                  history.phase === "done"
                    ? t("updates.installed")
                    : history.reason
                      ? t("updates.rolledBackBecause", { reason: history.reason.replace(/[.\s]+$/, "") })
                      : t("updates.rolledBack")
                }`}
                end={
                  history.phase === "rolledBack" ? (
                    <StatusPill tone="warn">{t("updates.backOn", { version: history.from })}</StatusPill>
                  ) : undefined
                }
              />
            )}
            {info?.current && (
              <>
                <ListRow
                  className="min-h-[60px] px-4"
                  lead={
                    <span className="grid size-9 shrink-0 place-items-center rounded-full bg-success-bg text-success-text">
                      <CircleCheckIcon size={18} aria-hidden="true" />
                    </span>
                  }
                  title={info.current.version}
                  sub={t("updates.runningNow")}
                  end={
                    <button
                      type="button"
                      aria-expanded={notes}
                      onClick={() => setNotes((value) => !value)}
                      className="kin-press h-9 rounded-lg px-2.5 text-[13px] text-text-subtle hover:bg-hover hover:text-fg max-md:h-11"
                    >
                      {info.updateAvailable
                        ? t("updates.yourVersion")
                        : t("updates.whatsNew", { version: info.current.version })}
                    </button>
                  }
                />
                {notes && (
                  <div className="kin-swap border-t border-line">
                    <ReleaseNotesView release={info.current} className="px-4 py-3.5" />
                  </div>
                )}
              </>
            )}
          </Panel>
        </Group>
      )}
      {info && !info.current && latest && !info.updateAvailable && (
        <p className="text-[12.5px] text-text-subtle">
          <a href={latest.url} target="_blank" rel="noopener noreferrer" className="underline-offset-2 hover:underline">
            {t("updates.whatsNew", { version: latest.version })}
          </a>
        </p>
      )}
    </>
  );
}
