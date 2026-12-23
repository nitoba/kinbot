// "Something new in an app" in the routine's editor (board `kdXYW`): which e-mail or calendar, only when what holds, and what that would
// have started in the last seven days, read by the gateway from the app itself. What is in the way (nothing connected, a sign-in that ran
// out, a bot with no access, a look that failed) is said here with the way out.
import { clsx } from "clsx";
import { useEffect, useId, useState } from "react";
import {
  CalendarDaysIcon,
  ClockIcon,
  EyeIcon,
  LoaderIcon,
  LockIcon,
  MailIcon,
  MailOpenIcon,
  PlugIcon,
  PlusIcon,
  RefreshCwIcon,
  RepeatIcon,
  SearchXIcon,
  TriangleAlertIcon,
  UnplugIcon,
  XIcon,
} from "../../icons";
import {
  CONDITION_FIELDS,
  LEAD_MINUTES,
  MAX_CONDITION,
  type AppPreview,
  type AppSource,
  type AppTrigger,
  type ConditionField,
  type TriggerProblem,
  type TriggerView,
  type WatchableAccount,
} from "../../../../shared/routine-triggers.mts";
import { t } from "../../lib/i18n";
import {
  startingConditions,
  triggerOf,
  type AppDraft,
  type DraftErrors,
  type RoutineDraft,
} from "../../lib/kinbot/routineDraft";
import { pastDayText } from "../../lib/kinbot/routines";
import { accountsOf, checkTrigger, lookTrigger, useRoutineTriggers } from "../../lib/kinbot/routineTriggers";
import { rovingKeys } from "../../lib/kinbot/roving";
import { hourText, lengthText } from "../../lib/kinbot/triggerWords";
import type { Bot } from "../../lib/types";
import { openBotApps, openDialog } from "../../store";
import { CardButton, ChoiceCard, LimitCard, TriggerCard } from "./RoutineTrigger";
import { Select } from "./Select";

const SOURCES = ["mail", "calendar"] as const;
const ICON = { mail: MailIcon, calendar: CalendarDaysIcon } as const;
const idOf = ({ app, account }: { app: string; account: string | null }) => `${app}\n${account ?? ""}`;

/** The accounts the bot can watch; null until they were read. Asked again when the page comes back from connecting one. */
function useAccounts(bot: string): { accounts: WatchableAccount[] | "failed" | null; again: () => void } {
  const [found, setFound] = useState<{ bot: string; accounts: WatchableAccount[] | "failed" } | null>(null);
  const [round, setRound] = useState(0);
  useEffect(() => {
    const again = () => document.visibilityState === "visible" && setRound((n) => n + 1);
    window.addEventListener("focus", again);
    return () => window.removeEventListener("focus", again);
  }, []);
  useEffect(() => {
    if (round < 0) return;
    const stop = new AbortController();
    accountsOf(bot, stop.signal)
      .then((accounts) => setFound({ bot, accounts }))
      .catch(() => !stop.signal.aborted && setFound((was) => (was?.bot === bot ? was : { bot, accounts: "failed" })));
    return () => stop.abort();
  }, [bot, round]);
  const again = () => {
    setFound(null);
    setRound((n) => n + 1);
  };
  return { accounts: found?.bot === bot ? found.accounts : null, again };
}

type Look = { preview?: AppPreview; problem: TriggerProblem | null };
/** What the form's trigger would have started; null while it is being read. */
function useLook(bot: string, trigger: AppTrigger | null, all: boolean, round = 0): Look | null {
  const key = trigger ? JSON.stringify([bot, trigger, all, round]) : "";
  const [seen, setSeen] = useState<{ key: string; look: Look } | null>(null);
  useEffect(() => {
    if (!key) return;
    const stop = new AbortController();
    const [slug, wanted, everything] = JSON.parse(key) as [string, AppTrigger, boolean];
    // Not at every letter typed: each look asks the app itself.
    const timer = setTimeout(() => {
      lookTrigger(slug, wanted, stop.signal, everything)
        .then((look) => setSeen({ key, look }))
        .catch(() => {});
    }, 700);
    return () => {
      clearTimeout(timer);
      stop.abort();
    };
  }, [key]);
  return seen?.key === key ? seen.look : null;
}

type Props = {
  draft: RoutineDraft;
  set: (patch: Partial<RoutineDraft>) => void;
  errors: DraftErrors;
  bot: Bot;
  now: number;
  zone: string;
  field: string;
  locked: boolean;
  /** Pauses the routine; null while it isn't saved, or is paused. */
  onPause: (() => void) | null;
};

export function AppFields({ draft, set, errors, bot, now, zone, field, locked, onPause }: Props) {
  const id = useId();
  const { accounts, again } = useAccounts(bot.slug);
  const { app } = draft;
  const change = (patch: Partial<AppDraft>) => set({ app: { ...app, ...patch } });
  const all = Array.isArray(accounts) ? accounts : [];
  const of = (source: AppSource) => all.filter((one) => one.source === source);
  const mine = of(app.source);
  const chosen = app.pick ? mine.find((one) => idOf(one) === idOf(app.pick!)) : undefined;
  // One account there is needs no choosing.
  const only = !app.pick && mine.length === 1 ? mine[0]! : null;
  useEffect(() => {
    if (only) set({ app: { ...app, pick: { app: only.app, account: only.account } } });
  });

  const found = triggerOf(draft);
  const trigger = found?.kind === "app" ? found : null;
  const saved = useRoutineTriggers((s) => (draft.taskId ? s.views[draft.taskId] : undefined));
  const isSaved = !!saved && JSON.stringify(saved.trigger) === JSON.stringify(trigger);
  const name = chosen?.accountName ?? (isSaved ? saved.place : "");

  if (accounts === null)
    return (
      <p role="status" className="trigger-now" data-idle="">
        <LoaderIcon size={17} aria-hidden="true" className="trigger-spin shrink-0" />
        {t("routines.app.loading")}
      </p>
    );
  // Not being told which there are isn't there being none.
  if (accounts === "failed" && !isSaved)
    return (
      <TriggerCard
        icon={RefreshCwIcon}
        tone="warn"
        title={t("routines.app.unlisted")}
        actions={
          <CardButton main onClick={again}>
            {t("routines.app.tryNow")}
          </CardButton>
        }
      >
        {t("routines.app.unlistedBody")}
      </TriggerCard>
    );
  if (!all.length && !isSaved)
    return (
      <TriggerCard
        icon={PlugIcon}
        title={t("routines.app.connect")}
        actions={
          <CardButton main onClick={() => openDialog("connect-apps")}>
            {t("routines.app.connectButton")}
          </CardButton>
        }
      >
        {t("routines.app.connectBody", { bot: bot.name })}
      </TriggerCard>
    );
  const pickSource = (source: AppSource) => {
    if (source !== app.source) change({ source, pick: null, conditions: startingConditions(source) });
  };
  return (
    <>
      <div role="radiogroup" aria-label={t("routines.event.app.title")} className="grid grid-cols-2 gap-2">
        {SOURCES.map((source, index) => {
          const Icon = ICON[source];
          const there = of(source);
          const on = app.source === source;
          return (
            <button
              key={source}
              type="button"
              role="radio"
              aria-checked={on}
              tabIndex={on ? 0 : -1}
              disabled={!there.length && !on}
              onClick={() => pickSource(source)}
              onKeyDown={rovingKeys(index, SOURCES.length, (next) => pickSource(SOURCES[next]!))}
              className="trigger-app"
            >
              <Icon size={21} aria-hidden="true" className="shrink-0" />
              <span className="min-w-0">
                <span className="block text-[14px] leading-5 font-semibold">{t(`routines.app.${source}`)}</span>
                <span className="block truncate text-[12.5px] leading-[18px] text-muted">
                  {on && name ? name : there.length ? there[0]!.accountName : t("routines.app.none")}
                </span>
              </span>
            </button>
          );
        })}
      </div>
      {mine.length > 1 && (
        <Select
          aria-label={t("routines.app.which")}
          value={app.pick ? idOf(app.pick) : ""}
          onChange={(next) => {
            const one = mine.find((account) => idOf(account) === next);
            if (one) change({ pick: { app: one.app, account: one.account } });
          }}
          placeholder={t(app.source === "mail" ? "routines.error.mail" : "routines.error.calendar")}
          className={clsx(field, "h-[46px]", errors.app && "border-danger")}
          options={mine.map((one) => ({ value: idOf(one), label: one.accountName }))}
        />
      )}
      {errors.app && (
        <p role="alert" className="routine-error">
          {errors.app}
        </p>
      )}
      {app.source === "calendar" && <CalendarWhen app={app} change={change} />}
      <div className="flex flex-col gap-1.5">
        <span id={`${id}-only`} className="text-[12.5px] font-medium text-muted">
          {t("routines.app.only")}
        </span>
        <Conditions app={app} change={change} labelled={`${id}-only`} />
      </div>
      <AppNow
        key={app.source}
        bot={bot}
        trigger={trigger}
        saved={isSaved ? saved : undefined}
        taskId={draft.taskId}
        name={name}
        state={chosen?.state ?? null}
        now={now}
        zone={zone}
        locked={locked}
        onPause={onPause}
      />
      <p className="text-[12.5px] leading-[18px] text-muted">{t("routines.app.hint")}</p>
    </>
  );
}

function CalendarWhen({ app, change }: { app: AppDraft; change: (patch: Partial<AppDraft>) => void }) {
  const choices = ["changed", "starting"] as const;
  const keys = (index: number) => rovingKeys(index, 2, (next) => change({ when: choices[next]! }));
  return (
    <div className="flex flex-col gap-2">
      <div role="radiogroup" aria-label={t("routines.app.when")} className="flex flex-col gap-2">
        <span className="text-[12.5px] font-medium text-muted">{t("routines.app.when")}</span>
        <ChoiceCard
          icon={PlusIcon}
          title={t("routines.app.changed")}
          detail={t("routines.app.changedBody")}
          checked={app.when === "changed"}
          onPick={() => change({ when: "changed" })}
          tabIndex={app.when === "changed" ? 0 : -1}
          onKeyDown={keys(0)}
        />
        <ChoiceCard
          icon={ClockIcon}
          title={t("routines.app.starting")}
          detail={t("routines.app.startingBody", { time: lengthText(app.lead) })}
          checked={app.when === "starting"}
          onPick={() => change({ when: "starting" })}
          tabIndex={app.when === "starting" ? 0 : -1}
          onKeyDown={keys(1)}
        />
      </div>
      {app.when === "starting" && (
        <div role="radiogroup" aria-label={t("routines.app.lead")} className="trigger-lengths" data-four="">
          {LEAD_MINUTES.map((minutes, index) => (
            <button
              key={minutes}
              type="button"
              role="radio"
              aria-checked={app.lead === minutes}
              tabIndex={app.lead === minutes ? 0 : -1}
              onClick={() => change({ lead: minutes })}
              onKeyDown={rovingKeys(index, LEAD_MINUTES.length, (next) => change({ lead: LEAD_MINUTES[next]! }))}
              className="trigger-length"
            >
              {lengthText(minutes)}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** "Only when": a row for each condition, and one more from those left. */
function Conditions({
  app,
  change,
  labelled,
}: {
  app: AppDraft;
  change: (patch: Partial<AppDraft>) => void;
  labelled: string;
}) {
  const [adding, setAdding] = useState(false);
  const { conditions } = app;
  const left = CONDITION_FIELDS[app.source].filter((field) => !conditions.some((one) => one.field === field));
  const put = (field: ConditionField, words: string) =>
    change({ conditions: conditions.map((one) => (one.field === field ? { field, words } : one)) });
  return (
    <>
      {conditions.length > 0 && (
        <div role="group" aria-labelledby={labelled} className="trigger-conditions">
          {conditions.map(({ field, words }) => {
            const label = t(`routines.app.field.${field}`);
            return (
              <div key={field} className="trigger-condition">
                <span aria-hidden="true" className="w-[92px] shrink-0 text-[13px] text-muted">
                  {label}
                </span>
                {field === "attachment" ? (
                  <span className="min-w-0 flex-1 text-[14px]">
                    <span className="sr-only">{label}: </span>
                    {t("routines.app.yes")}
                  </span>
                ) : (
                  <input
                    aria-label={label}
                    value={words}
                    maxLength={MAX_CONDITION}
                    onChange={(event) => put(field, event.target.value)}
                    placeholder={t(`routines.app.any.${field}`)}
                    className="min-w-0 flex-1 bg-transparent text-[14px] outline-none"
                  />
                )}
                <button
                  type="button"
                  aria-label={t("routines.app.remove", { name: label })}
                  onClick={() => change({ conditions: conditions.filter((one) => one.field !== field) })}
                  className="trigger-condition-x"
                >
                  <XIcon size={14} aria-hidden="true" />
                </button>
              </div>
            );
          })}
        </div>
      )}
      {left.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" aria-expanded={adding} onClick={() => setAdding(!adding)} className="trigger-add">
            <PlusIcon size={15} aria-hidden="true" />
            {t("routines.app.add")}
          </button>
          {adding &&
            left.map((field) => (
              <button
                key={field}
                type="button"
                onClick={() => {
                  change({ conditions: [...conditions, { field, words: "" }] });
                  setAdding(false);
                }}
                className="trigger-length trigger-field px-3"
              >
                {t(`routines.app.field.${field}`)}
              </button>
            ))}
        </div>
      )}
    </>
  );
}

/** What an account's own state says. One whose tools can't be told is asked: the look says how it went. */
const OF_ACCOUNT: Record<WatchableAccount["state"], TriggerProblem | null> = {
  ok: null,
  unlisted: null,
  "signed-out": { why: "signed-out", since: null },
  "app-level": { why: "app-level" },
  unsupported: { why: "unrecognized" },
};

/** How the trigger stands: what is in the way, what the last run was handed, and the last seven days. */
function AppNow({
  bot,
  trigger,
  saved,
  taskId,
  name,
  state,
  now,
  zone,
  locked,
  onPause,
}: {
  bot: Bot;
  trigger: AppTrigger | null;
  saved: TriggerView | undefined;
  taskId: string | null;
  name: string;
  state: WatchableAccount["state"] | null;
  now: number;
  zone: string;
  locked: boolean;
  onPause: (() => void) | null;
}) {
  const [recent, setRecent] = useState(false);
  const [trying, setTrying] = useState(false);
  const [round, setRound] = useState(0);
  // Where it answers is said where that is chosen (RoutineSetup.tsx).
  const kept = saved?.problem?.why === "answer-left" ? null : saved?.problem;
  const known = kept ?? (state ? OF_ACCOUNT[state] : null);
  const look = useLook(bot.slug, known ? null : trigger, false, round);
  const everything = useLook(bot.slug, recent && !known ? trigger : null, true);
  if (!trigger) return null;
  const problem = known ?? look?.problem ?? null;
  const source = trigger.source;
  if (problem)
    return (
      <AppProblem
        problem={problem}
        source={source}
        starting={trigger.when === "starting"}
        bot={bot}
        name={name}
        now={now}
        zone={zone}
        locked={locked || trying}
        onPause={onPause}
        onTry={
          taskId && saved
            ? () => {
                setTrying(true);
                void checkTrigger(taskId)
                  .catch(() => {})
                  .finally(() => setTrying(false));
              }
            : look?.problem
              ? () => setRound(round + 1)
              : null
        }
      />
    );
  const last = saved?.app?.last;
  const skipped = saved?.app?.skipped;
  const lost = saved?.app?.lost;
  const preview = look?.preview;
  return (
    <>
      {last && last.count > 1 && <Together source={source} last={last} />}
      {lost && now - Date.parse(lost.at) < SAID_MS && (
        <TriggerCard icon={TriangleAlertIcon} tone="warn" title={t("routines.app.unread", { count: lost.count })}>
          {t("routines.app.unreadBody")}
        </TriggerCard>
      )}
      {skipped && now - Date.parse(skipped.at) < SAID_MS && <Skipped source={source} skipped={skipped} />}
      {!preview ? (
        <p role="status" className="trigger-now" data-idle="">
          <LoaderIcon size={17} aria-hidden="true" className="trigger-spin shrink-0" />
          {t("routines.app.previewLoading")}
        </p>
      ) : preview.items.length ? (
        <div className="trigger-preview">
          <p role="status" className="flex items-center gap-2.5 text-[13.5px] font-semibold text-bot-text">
            <EyeIcon size={17} aria-hidden="true" className="shrink-0" />
            {t(preview.more ? "routines.app.previewMore" : "routines.app.preview", { count: preview.runs })}
          </p>
          <Items items={preview.items} now={now} zone={zone} />
        </div>
      ) : (
        <TriggerCard
          icon={SearchXIcon}
          title={t(`routines.app.empty.${source}`)}
          actions={
            !recent && (
              <CardButton main onClick={() => setRecent(true)}>
                {t(`routines.app.recent.${source}`)}
              </CardButton>
            )
          }
        >
          {t("routines.app.emptyBody")}
          {recent && (
            <div className="mt-3 text-fg">
              <p className="mb-1 text-[12.5px] font-medium text-muted">{t(`routines.app.recentTitle.${source}`)}</p>
              {!everything ? (
                <LoaderIcon size={17} aria-label={t("routines.app.previewLoading")} className="trigger-spin" />
              ) : everything.preview?.items.length ? (
                <Items items={everything.preview.items} now={now} zone={zone} />
              ) : (
                t("routines.app.recentNone")
              )}
            </div>
          )}
        </TriggerCard>
      )}
    </>
  );
}

function Items({ items, now, zone }: { items: AppPreview["items"]; now: number; zone: string }) {
  return (
    <ul className="flex w-full flex-col gap-2">
      {items.map((item, index) => (
        <li key={index} className="flex items-baseline gap-3 text-[13.5px] leading-5">
          <span className="min-w-0 flex-1 truncate">{item.title || t("routines.app.noTitle")}</span>
          <span className="shrink-0 text-[12.5px] text-muted">{pastDayText(item.at, now, zone)}</span>
        </li>
      ))}
    </ul>
  );
}

/** How long the page goes on saying what started nothing, or couldn't be read. */
const SAID_MS = 24 * 60 * 60_000;
/** What came and started nothing, since a routine made it: said, or an e-mail left out by mistake would only be missing. */
function Skipped({ source, skipped }: { source: AppSource; skipped: { count: number; titles: string[] } }) {
  const rest = skipped.count - Math.min(3, skipped.titles.length);
  return (
    <TriggerCard icon={RepeatIcon} title={t(`routines.app.skipped.${source}`, { count: skipped.count })}>
      {t(`routines.app.skippedBody.${source}`)} {t("routines.app.skippedRun")}
      <ul className="mt-2 flex flex-col gap-1 text-[13.5px] text-fg">
        {skipped.titles.slice(0, 3).map((title, index) => (
          <li key={index} className="truncate">
            {title || t("routines.app.noTitle")}
          </li>
        ))}
        {rest > 0 && <li className="text-muted">{t("routines.app.andMore", { count: rest })}</li>}
      </ul>
    </TriggerCard>
  );
}

/** Several came at once: one run, and what they were. */
function Together({ source, last }: { source: AppSource; last: { count: number; titles: string[] } }) {
  const [open, setOpen] = useState(false);
  const rest = last.count - last.titles.length;
  return (
    <TriggerCard
      icon={MailOpenIcon}
      tone="ok"
      title={t(`routines.app.many.${source}`, { count: last.count })}
      actions={
        !open && (
          <CardButton main onClick={() => setOpen(true)}>
            {t("routines.app.seeAll", { count: last.count })}
          </CardButton>
        )
      }
    >
      {t("routines.app.manyBody", { count: last.count })}
      {open && (
        <ul className="mt-3 flex flex-col gap-1.5 text-[13.5px] text-fg">
          {last.titles.map((title, index) => (
            <li key={index} className="truncate">
              {title || t("routines.app.noTitle")}
            </li>
          ))}
          {rest > 0 && <li className="text-muted">{t("routines.app.andMore", { count: rest })}</li>}
        </ul>
      )}
    </TriggerCard>
  );
}

function AppProblem({
  problem,
  source,
  starting,
  bot,
  name,
  now,
  zone,
  locked,
  onPause,
  onTry,
}: {
  problem: TriggerProblem;
  source: AppSource;
  /** It waits for an event about to start: one that starts meanwhile is past. */
  starting: boolean;
  bot: Bot;
  name: string;
  now: number;
  zone: string;
  locked: boolean;
  onPause: (() => void) | null;
  onTry: (() => void) | null;
}) {
  const tryNow = (main: boolean) =>
    onTry && (
      <CardButton main={main} onClick={onTry} disabled={locked}>
        {t("routines.app.tryNow")}
      </CardButton>
    );
  switch (problem.why) {
    case "limit":
      return (
        <LimitCard
          problem={problem}
          now={now}
          zone={zone}
          note={starting ? t("routines.app.limitStarting") : undefined}
        />
      );
    case "unrecognized":
      return (
        <TriggerCard
          icon={TriangleAlertIcon}
          tone="warn"
          title={t(`routines.app.unrecognized.${source}`)}
          actions={tryNow(true)}
        >
          {t("routines.app.unrecognizedBody")}
        </TriggerCard>
      );
    case "no-app":
    case "signed-out":
      return (
        <TriggerCard
          icon={UnplugIcon}
          tone="danger"
          title={t(`routines.app.signedOut.${source}`, { account: name })}
          actions={
            <>
              <CardButton main onClick={() => openDialog("connect-apps")}>
                {t("routines.app.reconnect")}
              </CardButton>
              {tryNow(false)}
              {onPause && (
                <CardButton onClick={onPause} disabled={locked}>
                  {t("routines.app.pause")}
                </CardButton>
              )}
            </>
          }
        >
          {problem.why === "signed-out" && problem.since
            ? t("routines.app.signedOutSince", {
                when: t("routines.app.sinceAt", {
                  day: pastDayText(problem.since, now, zone),
                  time: hourText(problem.since, zone),
                }),
              })
            : t("routines.app.signedOutBody")}
        </TriggerCard>
      );
    case "app-level":
      return (
        <TriggerCard
          icon={LockIcon}
          tone="warn"
          title={t("routines.app.level", { bot: bot.name })}
          actions={
            <>
              <CardButton main onClick={() => openBotApps(bot.slug)}>
                {t("routines.app.levelOpen")}
              </CardButton>
              {tryNow(false)}
            </>
          }
        >
          {t("routines.app.levelBody")}
        </TriggerCard>
      );
    case "app-person":
      return (
        <TriggerCard icon={LockIcon} tone="warn" title={t("routines.app.person", { name: problem.name })}>
          {t("routines.app.personBody", { name: problem.name })}
        </TriggerCard>
      );
    case "look-failed":
      return (
        <TriggerCard
          icon={RefreshCwIcon}
          tone="warn"
          title={t(`routines.app.failed.${source}`, { at: hourText(problem.at, zone) })}
          actions={tryNow(true)}
        >
          {t("routines.app.failedBody", {
            left: lengthText(Math.max(1, Math.ceil((Date.parse(problem.nextAt) - now) / 60_000))),
          })}
        </TriggerCard>
      );
    default:
      return null;
  }
}
