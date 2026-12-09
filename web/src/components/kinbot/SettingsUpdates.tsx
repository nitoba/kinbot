// Settings › Updates (board "07 · Settings · Updates"): a card that says whether a newer version is ready, with
// "Install and restart" and what it adds; the options; and what the last update did. It does what Kinbot's
// `UpdatesPane` did and calls the same routes: check now, update (the gateway restarts and the page reloads once it
// answers with the new version), update automatically, why the last update didn't stay, the notes of this version, and the
// T3 Code server's version. The board's Channel row isn't here: the gateway has one channel.
import { BotIcon, ChevronRightIcon, CircleCheckIcon, DownloadIcon, Undo2Icon } from "../../icons";
import { clsx } from "clsx";
import { useEffect, useState } from "react";
import { api, type SystemInfo } from "../../lib/api";
import { timeAgo } from "../../lib/projects";
import { PRODUCT_NAME } from "../../../../shared/brand.mts";
import { runUpdate } from "../RemoteAccess";
import { ReleaseNotesView } from "../ReleaseNotes";
import { EnvironmentError, useEnvironment } from "../SettingsDialog";
import { Pill, Switch } from "../ui";
import { Setting, Target } from "./SettingRows";
import { Group, IconTile, ListRow, Notice, Panel } from "./SettingsKit";
import { ShimmerText, Skeleton } from "./Shimmer";
import { UpdateOutcome } from "./UpdateOutcome";

const message = (error: unknown) => (error instanceof Error ? error.message : "Something went wrong");

function Hero({ children, on }: { children: React.ReactNode; on?: boolean }) {
  return (
    <div className="mb-6">
      <Panel tone={on ? "on" : undefined}>{children}</Panel>
    </div>
  );
}

function HeroSkeleton() {
  return (
    <div role="status" aria-label="Checking for updates" className="shimmer-container mb-6">
      <Panel>
        <div className="flex min-h-[74px] items-center gap-3.5 px-4 py-3">
          <Skeleton width={36} height={36} radius={10} />
          <div className="flex flex-1 flex-col gap-2">
            <Skeleton width={190} height={12} radius={5} />
            <Skeleton width={260} height={9} radius={4} />
          </div>
          <Skeleton width={96} height={36} radius={8} />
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
        <span className="flex items-center gap-2 text-[12.5px] text-text-subtle">
          <BotIcon size={14} aria-hidden="true" />
          {state.kind === "loading"
            ? "Loading…"
            : state.kind === "ready"
              ? `Server ${state.value.serverVersion} · protocol ${state.value.protocol}`
              : "Unavailable"}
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
      setInfo(await api.system(force));
      setError("");
    } catch (cause) {
      setError(message(cause));
    } finally {
      setChecking(false);
    }
  };
  useEffect(() => {
    let live = true;
    api
      .system(false)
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

  let hero: React.ReactNode;
  if (!info) {
    hero = error ? (
      <Hero>
        <div className="flex min-h-[74px] items-center gap-3.5 px-4 py-3 max-sm:flex-wrap">
          <IconTile>
            <CircleCheckIcon size={17} />
          </IconTile>
          <div className="min-w-0 flex-1">
            <div className="text-[15px] leading-5 font-semibold">Couldn't check for updates</div>
            <div className="text-[12.5px] text-text-subtle" role="alert">
              {error ? `${error.replace(/[.\s]+$/, "")}.` : "The gateway didn't answer."} Try again in a moment.
            </div>
          </div>
          <Pill variant="soft" disabled={checking} onClick={() => void check(true)}>
            {checking ? "Checking…" : "Check now"}
          </Pill>
        </div>
      </Hero>
    ) : (
      <HeroSkeleton />
    );
  } else if (updating) {
    hero = (
      <Hero on>
        <div className="flex min-h-[74px] items-center gap-3.5 px-4 py-3">
          <IconTile tone="on">
            <DownloadIcon size={17} />
          </IconTile>
          <div className="min-w-0 flex-1">
            <div className="text-[14px] leading-5 font-semibold">Updating to {updating}</div>
            <div className="text-[12.5px] text-text-subtle">
              <ShimmerText>{PRODUCT_NAME} restarts and this page reloads.</ShimmerText>
            </div>
          </div>
        </div>
      </Hero>
    );
  } else if (info.updateAvailable && latest) {
    hero = (
      <Hero on>
        <div className="flex min-h-[74px] items-center gap-3.5 px-4 py-3 max-sm:flex-wrap">
          <IconTile tone="on">
            <DownloadIcon size={17} />
          </IconTile>
          <div className="min-w-0 flex-1">
            <div className="text-[15px] leading-5 font-semibold">
              {PRODUCT_NAME} {latest.version} is ready
            </div>
            <div className="text-[12.5px] text-text-subtle">
              You have {info.version}
              {latest.publishedAt && <> · released {timeAgo(latest.publishedAt)}</>}
              {info.checkedAt && <> · checked {timeAgo(info.checkedAt)}</>}
            </div>
          </div>
          {canUpdate ? (
            <Pill className="bg-bot! text-on-bot!" onClick={() => void update()}>
              <DownloadIcon size={15} aria-hidden="true" /> Install and restart
            </Pill>
          ) : (
            <Pill variant="soft" disabled={checking} onClick={() => void check(true)}>
              {checking ? "Checking…" : "Check now"}
            </Pill>
          )}
        </div>
        <div className="border-t border-line px-4 py-3.5">
          <ReleaseNotesView release={latest} />
          {info.waiting ? (
            <p className="mt-3 text-[12.5px] text-text-subtle">
              {info.waiting.version} is waiting for your Bots to finish what they're doing.
            </p>
          ) : !canUpdate ? (
            <p className="mt-3 text-[12.5px] leading-5 text-text-subtle">
              {info.installed ? (
                <>
                  Run <code>kinbot update</code> on the server to install it.
                </>
              ) : (
                <>
                  This copy runs from a git checkout. Update it with <code>git pull &amp;&amp; bun run setup</code>,
                  then restart it.
                </>
              )}
            </p>
          ) : (
            <p className="mt-3 text-[12.5px] text-text-subtle">
              Bots working now pause while {PRODUCT_NAME} restarts and continue after it.
            </p>
          )}
        </div>
      </Hero>
    );
  } else {
    hero = (
      <Hero>
        <div className="flex min-h-[74px] items-center gap-3.5 px-4 py-3 max-sm:flex-wrap">
          <IconTile>
            <CircleCheckIcon size={17} />
          </IconTile>
          <div className="min-w-0 flex-1">
            <div className="text-[15px] leading-5 font-semibold">
              {info.error ? `${PRODUCT_NAME} ${info.version}` : `${PRODUCT_NAME} is up to date`}
            </div>
            <div className="text-[12.5px] text-text-subtle">
              {info.error
                ? `Couldn't check for updates: ${info.error}`
                : `Version ${info.version}${info.checkedAt ? ` · checked ${timeAgo(info.checkedAt)}` : ""}`}
            </div>
          </div>
          <Pill variant="soft" disabled={checking} onClick={() => void check(true)}>
            {checking ? "Checking…" : "Check now"}
          </Pill>
        </div>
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
      {info?.runtimeNote && <p className="-mt-3 mb-6 text-[12.5px] leading-5 text-text-subtle">{info.runtimeNote}</p>}
      <Group title="Options">
        <Panel>
          <Setting id="updates.auto">
            {info ? (
              <Switch checked={info.auto} onChange={(on) => void setAuto(on)} label="Update automatically" />
            ) : error ? (
              <span className="text-[12.5px] text-text-subtle">Unavailable</span>
            ) : (
              <Skeleton width={38} height={22} radius={11} />
            )}
          </Setting>
          <T3Row />
        </Panel>
        {info && !canUpdate && (
          <p className="mt-2 pl-1 text-[12.5px] text-text-subtle">
            Needs {PRODUCT_NAME} installed with the installer and running as a service.
          </p>
        )}
      </Group>
      {history && (
        <Group title="History">
          <Panel>
            <ListRow
              data-history={history.phase}
              lead={
                history.phase === "done" ? (
                  <CircleCheckIcon size={18} aria-hidden="true" className="shrink-0 text-success-text" />
                ) : (
                  <Undo2Icon size={18} aria-hidden="true" className="shrink-0 text-warn-text" />
                )
              }
              title={history.to}
              sub={`${new Date(history.at).toLocaleDateString(undefined, { month: "short", day: "numeric" })} · ${
                history.phase === "done"
                  ? "installed"
                  : `rolled back${history.reason ? `, ${history.reason.replace(/[.\s]+$/, "")}` : ""}`
              }`}
              end={
                history.phase === "rolledBack" ? (
                  <span className="text-[12.5px] text-text-subtle">Back on {history.from}</span>
                ) : undefined
              }
            />
          </Panel>
        </Group>
      )}
      {info?.current && (
        <div className="mb-6">
          <button
            type="button"
            aria-expanded={notes}
            onClick={() => setNotes((value) => !value)}
            className="flex h-9 items-center gap-1.5 text-[13px] text-text-subtle hover:text-fg"
          >
            <ChevronRightIcon
              size={14}
              aria-hidden="true"
              className={clsx("transition-transform", notes && "rotate-90")}
            />
            {info.updateAvailable ? "Your version" : `What's new in ${info.current.version}`}
          </button>
          {notes && (
            <Panel className="mt-1.5">
              <ReleaseNotesView release={info.current} className="px-4 py-3.5" />
            </Panel>
          )}
        </div>
      )}
      {info && !info.current && latest && !info.updateAvailable && (
        <p className="text-[12.5px] text-text-subtle">
          <a href={latest.url} target="_blank" rel="noopener noreferrer" className="underline-offset-2 hover:underline">
            What's new in {latest.version}
          </a>
        </p>
      )}
    </>
  );
}
