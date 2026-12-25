// Settings › Updates (board "34 · Settings · Updates"): a card that says whether a newer version is ready, with your bots'
// faces, "Install and restart" and what it adds; how to update; and the versions this copy has had. It calls the same routes
// as before: check now, update (the gateway restarts and the page reloads once it answers with the new version), update
// automatically, why the last update didn't stay, the notes of this version and the engine's. The board's
// "Test versions" switch isn't here (the gateway has one channel), and the bar while installing doesn't show a percentage:
// the gateway doesn't report one.
import { CheckIcon, ChevronDownIcon, DownloadIcon, InfoIcon, Undo2Icon } from "../../icons";
import { clsx } from "clsx";
import { useEffect, useState } from "react";
import { api, type SystemInfo } from "../../lib/api";
import { dots, fmt, t } from "../../lib/i18n";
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
import { Bone, BoneRows, Chip, ErrorNote, Loading, Row, Section, Slot, Tile, useRemembered } from "./finish";
import { Setting, Target } from "./SettingRows";
import { Hero, Panel } from "./SettingsKit";
import { UpdateOutcome } from "./UpdateOutcome";

const message = (error: unknown) => (error instanceof Error ? error.message : t("updates.wentWrong"));

const dateOf = (at: string) => fmt.date(new Date(at), "monthDay");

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

/** The card while the gateway is asked: its own shape. */
function HeroSkeleton() {
  return (
    <div className="kf-card kin-hero">
      <div className="kin-hero-main">
        <Bone width={132} height={76} radius={38} />
        <div className="kin-hero-copy flex flex-col gap-3">
          <Bone width={230} height={18} radius={8} className="max-w-full" />
          <Bone width={170} height={10} radius={5} className="max-w-full" />
        </div>
        <Bone width={122} height={36} radius={10} />
      </div>
    </div>
  );
}

/** What the bots run on, by what it does and not by its name; its long version waits behind Details. */
function EngineRow() {
  const { state, retry } = useEnvironment();
  const [open, setOpen] = useState(false);
  return (
    <>
      {state.kind === "error" && <EnvironmentError retry={retry} />}
      <Setting id="updates.t3">
        {state.kind === "loading" ? (
          <Bone width={150} height={10} radius={5} />
        ) : state.kind === "ready" ? (
          <Unfold open={open} onToggle={() => setOpen((was) => !was)}>
            {t("words.details")}
          </Unfold>
        ) : (
          <span className="kin-swap text-[12.5px] text-muted">{t("updates.unavailable")}</span>
        )}
      </Setting>
      <Slot open={open && state.kind === "ready"}>
        {state.kind === "ready" && (
          <p className="px-4 pb-4 text-[12.5px] text-muted tabular-nums [overflow-wrap:anywhere]">
            {t("updates.server", {
              version: state.value.serverVersion,
              protocol: state.value.protocol === "Not reported" ? t("computer.notReported") : state.value.protocol,
            })}
          </p>
        )}
      </Slot>
    </>
  );
}

/** The quiet button at the end of a row that shows more under it. */
function Unfold({ open, onToggle, children }: { open: boolean; onToggle: () => void; children: React.ReactNode }) {
  return (
    <Pill variant="ghost" aria-expanded={open} onClick={onToggle} className="text-muted hover:text-fg max-md:h-11">
      {children}
      <ChevronDownIcon
        size={15}
        aria-hidden="true"
        className="transition-transform duration-200"
        style={{ rotate: open ? "180deg" : undefined }}
      />
    </Pill>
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
    <Pill variant="soft" loading={checking} className="max-md:h-11" onClick={() => void check(true)}>
      {checking ? t("updates.checking") : t("updates.checkNow")}
    </Pill>
  );

  let hero: React.ReactNode = null;
  if (!info) {
    hero = error && (
      <Hero tone="warn" art={<Faces state="failed" />} title={t("updates.checkFailed")} action={checkNow}>
        <span role="alert">{t("updates.tryInAMoment", { reason: error.replace(/[.\s]+$/, "") })}</span>
      </Hero>
    );
  } else if (updating) {
    hero = (
      <Hero
        on
        tint="var(--bot)"
        art={<Faces state="sleeping" />}
        title={t("updates.updatingTo", { version: updating })}
        below={
          <div className="px-6 pb-6">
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
        tint="var(--bot)"
        art={<Faces state="happy" />}
        title={t("updates.ready", { product: PRODUCT_NAME, version: latest.version })}
        action={
          canUpdate ? (
            <Pill className="h-10 px-4 max-md:h-11" onClick={() => void update()}>
              <DownloadIcon size={16} aria-hidden="true" /> {t("updates.install")}
            </Pill>
          ) : (
            checkNow
          )
        }
        below={<ReleaseNotesView release={latest} className="kin-update-notes" />}
        foot={
          <>
            <InfoIcon size={16} aria-hidden="true" />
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
        tint={info.error ? undefined : "var(--bot)"}
        tone={info.error ? "warn" : undefined}
        art={<Faces state={info.error ? "failed" : "idle"} />}
        title={info.error ? `${PRODUCT_NAME} ${info.version}` : t("updates.upToDate", { product: PRODUCT_NAME })}
        action={checkNow}
      >
        {info.error
          ? t("updates.checkFailedBecause", { reason: info.error })
          : dots([
              t("updates.version", { version: info.version }),
              info.checkedAt && t("updates.checked", { when: timeAgo(info.checkedAt) }),
            ])}
      </Hero>
    );
  }
  // The version that is running is one row, also when the last update is what put it here.
  const current = info?.current ?? null;
  const installed = history?.phase === "done" && history.to === current?.version ? history : null;
  const other = installed ? null : history;
  const versions = useRemembered("updates.versions", info ? Number(!!current) + Number(!!other) : undefined, 0);

  return (
    <>
      {/* With no answer at all the card says why, once. */}
      {error && info && (
        <div className="mb-4">
          <ErrorNote>{error}</ErrorNote>
        </div>
      )}
      {info && <UpdateOutcome last={info.lastUpdate} running={info.version} /> /* why the last update didn't stay */}
      <Target id="updates.version">
        <Loading loading={!info && !error} label={t("updates.checkingLabel")} skeleton={<HeroSkeleton />}>
          {hero}
        </Loading>
      </Target>
      <Section
        title={t("updates.how")}
        note={
          (info?.runtimeNote || (info && !canUpdate)) && (
            <>
              {info && !canUpdate && t("updates.needsInstaller", { product: PRODUCT_NAME })}
              {info?.runtimeNote && <span className="block">{info.runtimeNote}</span>}
            </>
          )
        }
      >
        <Panel>
          <Setting id="updates.auto">
            {info ? (
              <Switch checked={info.auto} onChange={(on) => void setAuto(on)} label={t("updates.autoSwitch")} />
            ) : error ? (
              <span className="text-[12.5px] text-muted">{t("updates.unavailable")}</span>
            ) : (
              <Bone width={38} height={22} radius={11} />
            )}
          </Setting>
          <EngineRow />
        </Panel>
      </Section>
      {versions > 0 && !(error && !info) ? (
        <Section title={t("updates.versions")}>
          <Loading loading={!info} skeleton={<BoneRows rows={versions} end={120} />}>
            <Panel>
              {current && (
                <Row
                  data-history={installed ? "done" : undefined}
                  lead={
                    <Tile tint="success">
                      <CheckIcon size={19} />
                    </Tile>
                  }
                  title={current.version}
                  detail={dots([
                    t("updates.runningNow"),
                    installed && `${dateOf(installed.at)}, ${t("updates.installed")}`,
                  ])}
                  end={
                    <Unfold open={notes} onToggle={() => setNotes((value) => !value)}>
                      {info?.updateAvailable
                        ? t("updates.yourVersion")
                        : t("updates.whatsNew", { version: current.version })}
                    </Unfold>
                  }
                />
              )}
              {current && (
                <Slot open={notes}>
                  <ReleaseNotesView release={current} className="kin-version-notes" />
                </Slot>
              )}
              {other && (
                <Row
                  data-history={other.phase}
                  lead={
                    <Tile tint={other.phase === "done" ? "success" : "warn"}>
                      {other.phase === "done" ? <CheckIcon size={19} /> : <Undo2Icon size={19} />}
                    </Tile>
                  }
                  title={other.to}
                  detail={`${dateOf(other.at)} · ${
                    other.phase === "done"
                      ? t("updates.installed")
                      : other.reason
                        ? t("updates.rolledBackBecause", { reason: other.reason.replace(/[.\s]+$/, "") })
                        : t("updates.rolledBack")
                  }`}
                  end={
                    other.phase === "rolledBack" && (
                      <Chip tone="warn">{t("updates.backOn", { version: other.from })}</Chip>
                    )
                  }
                />
              )}
            </Panel>
          </Loading>
        </Section>
      ) : null}
      {info && !current && latest && !info.updateAvailable && (
        <p className="kf-section-note">
          <a href={latest.url} target="_blank" rel="noopener noreferrer" className="underline-offset-2 hover:underline">
            {t("updates.whatsNew", { version: latest.version })}
          </a>
        </p>
      )}
    </>
  );
}
