// The editor beside the Routines list ("30 · Routines" in docs/design). It edits one routine, or starts a new one:
// Settings (three blocks: what it does, when, where it answers; the technical rest behind "More options") and
// History, "Run now" in the header, delete, Cancel and Save in the footer. The row above the blocks is the routine's
// state: what failed, what it waits for, that it is paused or running (`RoutineStates.tsx`).
import { ArrowLeftIcon, PlayIcon, TrashIcon, XIcon } from "../../icons";
import { t } from "../../lib/i18n";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { botTokens } from "../../lib/kinbot/botTokens";
import {
  draftErrors,
  draftOf,
  emptyDraft,
  isDirty,
  rebase,
  scheduleOf,
  type DraftErrors,
  type RoutineDraft,
} from "../../lib/kinbot/routineDraft";
import { canRun, deleteRoutine, finishedAlert, runNow, saveDraft, setPaused } from "../../lib/kinbot/routineActions";
import { rovingKeys } from "../../lib/kinbot/roving";
import { nextText, upperFirst, type RoutineView } from "../../lib/kinbot/routines";
import { botCapKey, isCapPaused, routineCapKey } from "../../lib/kinbot/spend";
import { setCapLimit, useSpend, useWatchSpend } from "../../lib/kinbot/spendStore";
import type { EndingTask, RoutineEndView } from "../../../../shared/routine-end.mts";
import { slotTimes } from "../../../../shared/routine-run-state.mts";
import { endAsIs, loadRoutineEnds, runLastAgain, saveEnd, useRoutineEnds } from "../../lib/kinbot/routineEnds";
import { RoutineEndBanner, RoutineEndBlock, RoutineEndDialog, type EndChoice } from "./RoutineEnd";
import { loadRoutineModels, useRoutineModels } from "../../lib/kinbot/routineModels";
import type { TriggerView } from "../../../../shared/routine-triggers.mts";
import { cheaperModel, sameModel as sameChoice } from "../../../../shared/model.mts";
import { routineDestination, copyWebhookUrl, chatModelFrom, type RoutineTask } from "../../lib/routines";
import type { Bot, ModelSelection, ScheduledTask } from "../../lib/types";
import { selectThread, toast, useApp } from "../../store";
import { Avatar } from "../Avatar";
import { modelDisplayName } from "../ModelPicker";
import { RoutineRuns } from "./RoutineRuns";
import { RoutineSetup } from "./RoutineSetup";
import { capDraft, spendProblem } from "./SpendParts";
import { DeletedElsewhere, Failure, StateBanner } from "./RoutineStates";
import { RoutineCheckBlock } from "./RoutineCheck";
import { takeOverRoutine } from "../../lib/kinbot/routineAuthors";
import { checkTrigger, useRoutineTriggers } from "../../lib/kinbot/routineTriggers";
import { fetchRoom, updateRoom } from "../../lib/rooms";
import { useServerOwnerOnly } from "../../lib/kinbot/people/serverOwnerOnly";
import { useRoleRoutine } from "../../lib/kinbot/people/roleRoutines";
import { saveCheckOn, useRoutineChecks } from "../../lib/kinbot/routineChecks";

const TABS = ["setup", "history"] as const;
/** The face wears what the routine is doing: working, waiting on you, failed, asleep (paused). */
const FACE = { running: "working", "needs-you": "waiting", failed: "failed", paused: "sleeping" } as const;
type Tab = (typeof TABS)[number];
export type NewRoutine = { idea?: Partial<RoutineDraft>; /** The bot a new routine starts on. */ bot?: string };

const message = (cause: unknown, fallback: string) =>
  cause instanceof Error && cause.message ? cause.message : fallback;

/** The model a routine runs on, from where it runs: the chat's, its own conversation's, or what T3 stored. */
function useRoutineModel(task: ScheduledTask | null, bot: Bot | undefined): ModelSelection | null {
  const chat = useApp((s) => (bot?.mainThreadId ? s.threads[bot.mainThreadId] : undefined));
  const own = useApp((s) => (task?.threadId ? s.threads[task.threadId] : undefined));
  const project = useApp((s) => (bot?.projectId ? s.projects[bot.projectId] : undefined));
  if (!bot) return null;
  const chatModel = chatModelFrom(bot, chat, project);
  if (!task) return chatModel;
  const place = routineDestination(task, bot);
  return place === "chat"
    ? chatModel
    : place === "own"
      ? (own?.modelSelection ?? task.modelSelection ?? null)
      : (task.modelSelection ?? null);
}

const isoOf = (at: number | undefined) => (at === undefined ? null : new Date(at).toISOString());

export function RoutineEditor({
  view,
  creating,
  bots,
  now,
  zone,
  zoneNote,
  narrow,
  overlay = false,
  offline,
  onBack,
  onClose,
  onSaved,
  onDeleted,
  onDirty,
  deleted = false,
}: {
  view: RoutineView | null;
  creating: NewRoutine | null;
  bots: Bot[];
  now: number;
  /** The T3 server's zone: every time in the form is on its clock. */
  zone: string;
  /** That zone, named, when it reads differently from the person's own. */
  zoneNote: string | null;
  narrow: boolean;
  /** Drawn over the list (#148): it closes on Cancel and has its own close button. */
  overlay?: boolean;
  offline: boolean;
  onBack: () => void;
  /** After Cancel on a new routine, or when the routine is gone. */
  onClose: () => void;
  onSaved: (id: string) => void;
  onDeleted: () => void;
  /** Whether the form holds changes not yet saved, so the page can ask before it closes the form. */
  onDirty: (dirty: boolean) => void;
  /** The routine was deleted elsewhere while the form held changes: they can only be saved as a new routine. */
  deleted?: boolean;
}) {
  const records = useApp((s) => s.routineAlerts);
  const task = view?.task ?? null;
  // (custom roles) Somebody whose role manages routines: no model, limit, check, notice or conversation of the owner's here.
  const role = useServerOwnerOnly();
  const own = useRoleRoutine(role ? task?.id : undefined);
  const [slug, setSlug] = useState(() => creating?.bot ?? bots[0]?.slug ?? "");
  // A routine deleted elsewhere saves as new: on its own bot while that bot is still here, else on one that is.
  const [chosen, setChosen] = useState<string | null>(null);
  const held = view?.bot && (!deleted || (!chosen && bots.some((b) => b.slug === view.bot.slug))) ? view.bot : null;
  const bot = held ?? bots.find((b) => b.slug === (chosen ?? slug)) ?? bots[0];
  const model = useRoutineModel(task, bot);
  // Saved as new, a routine deleted elsewhere answers in the chosen bot's chat on its model: say that, not the old place.
  const live = deleted ? null : task;
  const chatModel = useRoutineModel(null, bot);
  const notify = bot ? finishedAlert(task, bot, records) : true;

  const triggers = useRoutineTriggers((s) => s.views);
  const kept = task ? triggers[task.id] : undefined;
  // What it watches, not where that stands now: the count going on must not touch the form.
  const triggerKey = kept ? JSON.stringify({ trigger: kept.trigger, answer: kept.answer }) : "";
  const trigger = useMemo(
    () => (triggerKey ? (JSON.parse(triggerKey) as Pick<TriggerView, "trigger" | "answer">) : null),
    [triggerKey],
  );
  // What the form opens with. It follows T3 (a save, another device) until the person has changed something.
  const initial = useMemo<RoutineDraft | null>(() => {
    if (!bot) return null;
    const open = { botSlug: bot.slug, notifyFinished: notify, model, zone };
    return task ? draftOf(task, open, trigger) : emptyDraft(open, creating?.idea);
  }, [task, bot, notify, model, zone, creating, trigger]);
  const [draft, setDraft] = useState(initial);
  const [base, setBase] = useState(initial);
  // T3 moved on (a save, another device): the form follows it, keeping only what the person has changed.
  const stamp = JSON.stringify(initial);
  const [seen, setSeen] = useState(stamp);
  if (seen !== stamp) {
    setSeen(stamp);
    setDraft(draft && base && initial && isDirty(draft, base) ? rebase(draft, base, initial) : initial);
    setBase(initial);
  }

  const [tab, setTab] = useState<Tab>("setup");
  const ids = useId();
  const [pending, setPending] = useState<"save" | "run" | "pause" | "delete" | null>(null);
  const [failure, setFailure] = useState<{ what: string; why: string; retry: () => void } | null>(null);
  const [shown, setShown] = useState<DraftErrors>({});
  const [confirmDelete, setConfirmDelete] = useState(false);
  const busy = useRef(false);

  // The routine's spending limit is the gateway's, not T3's, but it is in the same form: the one Save saves both.
  useWatchSpend();
  const cap = useSpend((s) => (task && !deleted ? s.view?.caps[routineCapKey(task.id)] : undefined));
  const botCap = useSpend((s) => (bot ? s.view?.caps[botCapKey(bot.slug)] : undefined));
  const [capText, setCapText] = useState<string | null>(null);
  const [more, setMore] = useState(false);
  const limit = capDraft(task && !deleted ? capText : null, cap);
  const limited = isCapPaused(cap) ? cap : isCapPaused(botCap) ? botCap : null;

  // (#296) The routine's check is the gateway's too: its switch is saved by the same Save.
  const check = useRoutineChecks((s) => (task && !deleted ? (s.checks[task.id] ?? null) : null));
  const [checkOn, setCheckOn] = useState<boolean | null>(null);
  const checkDirty = !!check && checkOn !== null && checkOn !== check.on;

  const changed = !!draft && !!base && isDirty(draft, base);
  const dirty = changed || limit.dirty || checkDirty;
  // (#71) The hint offers a cheaper model of the chosen one's provider; the check says when T3 ran a run elsewhere.
  const providers = useApp((s) => s.providers);
  const preferences = useApp((s) => s.providerModelPreferences);
  const draftModel = draft?.model ?? null;
  const cheaper = useMemo(
    () => (draftModel ? cheaperModel(draftModel, providers, preferences) : null),
    [draftModel, providers, preferences],
  );
  const lastRun = useRoutineModels((s) => (task ? s.runs[task.id] : undefined));
  const lastRunKey = `${task?.id ?? ""}:${task?.lastRunAt ?? ""}`;
  useEffect(() => {
    void loadRoutineModels(lastRunKey);
  }, [lastRunKey]);
  // (section 54) When it ends is the gateway's, on a page of its own with its own Save; a new routine's is kept until it is created.
  const savedEnd = useRoutineEnds((s) => (task && !deleted ? (s.ends[task.id] ?? null) : null));
  const [newEnd, setNewEnd] = useState<EndChoice | null>(null);
  const [ending, setEnding] = useState(false);
  useEffect(() => void loadRoutineEnds(), []);
  useEffect(() => onDirty(dirty), [dirty, onDirty]);
  useEffect(() => () => onDirty(false), [onDirty]);

  if (!bot || !draft || !initial || !base) {
    return <p className="p-4 text-[13px] text-muted">{t("routines.needBot")}</p>;
  }

  const act = async (label: NonNullable<typeof pending>, what: string, work: () => Promise<void>) => {
    if (busy.current) return;
    busy.current = true;
    setPending(label);
    setFailure(null);
    try {
      await work();
    } catch (cause) {
      // The form stays as it was: Try again does the same thing again.
      setFailure({ what, why: message(cause, t("routines.err.t3")), retry: () => void act(label, what, work) });
    } finally {
      busy.current = false;
      setPending(null);
    }
  };

  const save = () => {
    const found = draftErrors(draft, now);
    setShown(found);
    if (Object.keys(found).length) return;
    // The wrong field is in "More options": a save that doesn't go through shows why.
    if (limit.invalid) return setMore(true);
    void act("save", t("routines.err.save", { title: draft.title || t("routines.thisRoutine") }), async () => {
      const over = deleted ? null : task;
      if (over && checkDirty) {
        await saveCheckOn(over.id, checkOn!);
        setCheckOn(null);
      }
      if (over && (limit.dirty || checkDirty)) {
        if (limit.dirty) {
          await setCapLimit(routineCapKey(over.id), limit.parsed ?? null);
          setCapText(null);
        }
        if (!changed) {
          toast(t("routines.toast.saved", { title: over.title }));
          onSaved(over.id);
          return;
        }
      }
      const saved = await saveDraft({
        draft: over ? draft : { ...draft, taskId: null, botSlug: bot.slug },
        task: over,
        bot,
        base,
        now,
      });
      if (!over && newEnd?.rule) await saveEnd(saved.id, newEnd.rule, newEnd.notify).catch(() => toast(t("end.error"))); // the routine is there without it
      setNewEnd(null);
      setBase(draft);
      setShown({});
      const next =
        saved.nextRunAt && saved.enabled
          ? ` · ${t("routines.toast.nextRun", { at: nextText(saved.nextRunAt, now, zone) })}`
          : "";
      const alert = saved.alertUnsaved ? ` · ${t("routines.toast.alertUnsaved")}` : "";
      toast(`${t(over ? "routines.toast.saved" : "routines.toast.created", { title: saved.title })}${next}${alert}`);
      onSaved(saved.id);
    });
  };
  const cancel = () => {
    setDraft(base);
    setCapText(null);
    setCheckOn(null);
    setShown({});
    setFailure(null);
    if (!task || narrow || overlay) onClose();
  };
  const run = () => {
    if (!task) return;
    void act("run", t("routines.err.run", { title: task.title }), async () => {
      await runNow(task);
      toast(t("routines.toast.started", { title: task.title }));
    });
  };
  const pause = (paused: boolean) => {
    if (!task) return;
    void act(
      "pause",
      t(paused ? "routines.toast.pauseFailed" : "routines.toast.resumeFailed", { title: task.title }),
      async () => void (await setPaused(task, paused)),
    );
  };

  const takeOver = () => {
    if (!task) return;
    void act("pause", t("routines.access.failed", { title: task.title }), async () => {
      if (role) await setPaused(task, false);
      else await takeOverRoutine(task.id);
      toast(t("routines.access.done", { title: task.title }));
    });
  };

  /** The bot goes back to the room its routine watches, last among the bots there. */
  const join = (roomId: string) =>
    void act("pause", t("routines.err.join", { bot: bot.name }), async () => {
      const room = await fetchRoom(roomId);
      await updateRoom(roomId, { members: [...room.members.map((member) => member.slug), bot.slug] });
      if (task) await checkTrigger(task.id);
    });

  const drawnSchedule = scheduleOf(draft, now);
  /** A new routine as T3 would have it, for the last date: the clock's first time after now. */
  const planned: EndingTask = live ?? {
    enabled: true,
    schedule: drawnSchedule as EndingTask["schedule"],
    nextRunAt:
      drawnSchedule?.type === "fixed_time"
        ? isoOf(slotTimes(drawnSchedule, zone, now, Infinity, 1)?.[0])
        : drawnSchedule?.type === "interval"
          ? isoOf(now + drawnSchedule.everyMs)
          : null,
  };
  const end: RoutineEndView | null =
    savedEnd ?? (newEnd?.rule ? { rule: newEnd.rule, notify: newEnd.notify, done: 0, phase: "on" } : null);
  const repeats = !role && !deleted && (live ? live.schedule.type : draft.frequency) !== "once";
  const act2 = (what: "more" | "one" | "never" | "again" | "finish") => {
    if (!task || !savedEnd) return;
    void act("pause", t("end.error"), async () => {
      if (what === "again") await runLastAgain(task.id);
      else if (what === "finish") await endAsIs(task.id);
      else
        await saveEnd(
          task.id,
          what === "never" ? null : what === "one" ? { type: "times", times: 1 } : savedEnd.rule,
          savedEnd.notify,
        );
      toast(t("end.toast"));
    });
  };

  const place = live ? routineDestination(live, bot) : "chat";
  const where = {
    text:
      place === "chat"
        ? t("routines.where.chat", { bot: bot.name })
        : place === "new-thread"
          ? t("routines.where.newThread")
          : t("routines.where.own"),
    open: live?.threadId && place === "own" ? () => selectThread(bot, live.threadId as string) : null,
  };
  const roleWhere = own?.room ? t("roleRoutines.where.room", { room: own.room.name }) : t("roleRoutines.where.history");
  const answersIn = kept?.answer?.type === "room" ? kept.answer.id : null;
  const placeWords = answersIn
    ? t(
        kept!.trigger.kind === "quiet" && kept!.trigger.where.type === "room" && kept!.trigger.where.id === answersIn
          ? "routines.sub.room"
          : "routines.sub.otherRoom",
      )
    : place === "chat"
      ? t("routines.sub.chat", { bot: bot.name })
      : t(place === "new-thread" ? "routines.sub.newThread" : "routines.sub.own");
  const modelNote = !live
    ? t("routines.model.noteNew", { bot: bot.name })
    : place === "chat"
      ? t("routines.model.noteChat", { bot: bot.name })
      : place === "own"
        ? t("routines.model.noteOwn")
        : place === "own-pending"
          ? t("routines.model.notePending")
          : t("routines.model.noteThread");
  const canPick = !live || place !== "chat";
  const modelCheck =
    live && lastRun && !lastRun.matches && (!lastRun.ranOn || !sameChoice(lastRun.ranOn, lastRun.pinned))
      ? `${t("routines.model.check", { used: lastRun.ranOn ? modelDisplayName(lastRun.ranOn, providers) : t("routines.model.another"), pinned: modelDisplayName(lastRun.pinned, providers) })}${place === "chat" ? ` ${t("routines.model.checkChat", { bot: bot.name })}` : ""}`
      : null;
  const webhook =
    task?.schedule.type === "webhook" && draft.frequency === "webhook" && draft.event === "webhook" && !kept
      ? {
          copy: () =>
            void act("run", t("routines.err.copy"), async () => {
              await copyWebhookUrl(task);
              toast(t("routines.toast.copied"));
            }),
          signed: (task as Partial<RoutineTask>).webhook?.hasSecret === true,
          url: (task as Partial<RoutineTask>).webhook?.url ?? null,
        }
      : null;
  const status = view?.status;
  const running = status === "running" || task?.lastRunStatus === "running";
  const locked = offline || pending !== null || own?.mayChange === false;
  /** The server owner's routine is not somebody else's to delete. */
  const mayDelete = !role || own?.mayDelete === true;

  return (
    <section
      aria-label={task ? t("routines.edit", { title: task.title }) : t("routines.newRoutine")}
      style={botTokens(bot.color)}
      className="routine-editor flex min-h-0 flex-1 flex-col"
    >
      <header className="routine-editor-head">
        {narrow && (
          <button
            type="button"
            aria-label={t("routines.backToList")}
            onClick={onBack}
            className="-ml-2 grid size-11 shrink-0 place-items-center rounded-full hover:bg-hover"
          >
            <ArrowLeftIcon size={20} aria-hidden="true" />
          </button>
        )}
        {!narrow && (
          <Avatar
            shape={bot.shape}
            color={bot.color}
            material={bot.material}
            picture={bot.avatarImage}
            size={52}
            state={FACE[status as keyof typeof FACE] ?? "idle"}
          />
        )}
        <div className="routine-editor-title min-w-0 flex-1">
          <h2 className="font-display line-clamp-2 text-[18px] leading-6 font-semibold">
            {task ? task.title : t("routines.newRoutine")}
          </h2>
          <p className="text-[12.5px] leading-[17px] text-muted">
            {view
              ? narrow
                ? upperFirst(view.when)
                : t("routines.sub", {
                    when: upperFirst(view.when),
                    where: role ? roleWhere.charAt(0).toLocaleLowerCase() + roleWhere.slice(1) : placeWords,
                  })
              : t("routines.forBot", { bot: bot.name })}
            {view?.author &&
              ` · ${own?.author?.you ? t("roleRoutines.runsForYou") : t("routines.access.runsFor", { name: view.author.name })}`}
          </p>
        </div>
        {task && !deleted && canRun(task, triggers) && (
          <button
            type="button"
            onClick={run}
            disabled={
              locked || running || own?.ownerPaused === true || !!task.blockedByPolicy || !!view?.author?.paused
            }
            className="routine-run"
          >
            <PlayIcon size={17} aria-hidden="true" />
            {running || pending === "run" ? t("routines.running") : t("routines.runNow")}
          </button>
        )}
        {overlay && (
          <button
            type="button"
            aria-label={t("routines.close")}
            onClick={onBack}
            className="kf-hit -mr-1.5 grid size-8 shrink-0 place-items-center rounded-lg text-muted hover:bg-hover"
          >
            <XIcon size={16} aria-hidden="true" />
          </button>
        )}
      </header>

      {task && !deleted && (
        <div className="shrink-0 px-4 pt-1 pb-2">
          <div role="tablist" aria-label={t("routines.tabs")} className="routine-tabs">
            {TABS.map((name, index) => (
              <button
                key={name}
                id={`${ids}-tab-${name}`}
                type="button"
                role="tab"
                aria-selected={tab === name}
                aria-controls={`${ids}-panel`}
                tabIndex={tab === name ? 0 : -1}
                onClick={() => setTab(name)}
                onKeyDown={rovingKeys(index, TABS.length, (next) => setTab(TABS[next]))}
                className="routine-tab"
              >
                {name === "setup" ? t("routines.tab.setup") : t("routines.tab.history")}
                {name === "history" && <span className="tabular whitespace-pre">{` · ${task.runCount ?? 0}`}</span>}
              </button>
            ))}
          </div>
        </div>
      )}

      <div
        className="scroll-thin min-h-0 flex-1 overflow-y-auto px-4 py-4"
        {...(task ? { id: `${ids}-panel`, role: "tabpanel", "aria-labelledby": `${ids}-tab-${tab}` } : {})}
      >
        {tab === "history" && task && !deleted ? (
          <RoutineRuns
            task={task}
            ran={view?.ran ?? ""}
            now={now}
            zone={zone}
            botName={bot.name}
            onOpen={(threadId) => selectThread(bot, threadId)}
          />
        ) : (
          <div className="flex flex-col gap-4">
            {failure && (
              <Failure what={failure.what} why={failure.why} onRetry={pending === null ? failure.retry : null} />
            )}
            {deleted && pending !== "delete" ? (
              <DeletedElsewhere onSaveNew={save} onDiscard={onClose} locked={locked} saving={pending === "save"} />
            ) : (
              view &&
              !failure &&
              (savedEnd && savedEnd.phase !== "on" ? (
                <RoutineEndBanner
                  end={savedEnd}
                  title={view.title}
                  event={view.task.schedule.type === "webhook"}
                  locked={locked}
                  onAct={act2}
                  onChange={() => setEnding(true)}
                />
              ) : (
                <StateBanner
                  view={view}
                  offline={offline}
                  locked={locked}
                  onRun={run}
                  onResume={() => pause(false)}
                  onTakeOver={takeOver}
                  bot={bot}
                  limit={limited}
                  role={own}
                />
              ))
            )}
            <RoutineSetup
              draft={draft}
              onChange={setDraft}
              errors={shown}
              bot={bot}
              choices={task && !deleted ? null : bots}
              onBot={(next) => {
                if (!bots.some((b) => b.slug === next)) return;
                setSlug(next);
                setChosen(next);
                setDraft({ ...draft, botSlug: next });
              }}
              now={now}
              zone={zone}
              onDelete={task && !deleted ? () => setConfirmDelete(true) : null}
              onPause={task?.enabled && !deleted ? () => pause(true) : null}
              onJoin={join}
              zoneNote={zoneNote}
              where={role ? { text: roleWhere, open: null } : where}
              role={role}
              model={{
                own: canPick,
                note: modelNote,
                shown: live ? model : chatModel,
                cheaper: canPick ? cheaper : null,
                check: modelCheck,
              }}
              webhook={webhook}
              notifications={bot.notifications !== false}
              disabled={locked}
              spend={
                deleted || role
                  ? null
                  : {
                      taskId: task?.id ?? null,
                      title: task?.title ?? t("routines.thisRoutine"),
                      provider: (live ? model : chatModel)?.instanceId,
                      text: capText,
                      onText: setCapText,
                      problem: spendProblem(cap, limit),
                    }
              }
              more={more}
              onMore={setMore}
              end={
                repeats ? (
                  <RoutineEndBlock
                    end={end}
                    task={planned}
                    zone={zone}
                    disabled={locked}
                    onOpen={() => setEnding(true)}
                  />
                ) : null
              }
              check={
                task &&
                !deleted &&
                !role &&
                (task.schedule.type === "fixed_time" || task.schedule.type === "interval") ? (
                  <RoutineCheckBlock
                    check={check}
                    on={checkOn ?? check?.on ?? false}
                    onChange={setCheckOn}
                    bot={bot}
                    disabled={locked}
                  />
                ) : null
              }
            />
            {narrow && task && mayDelete && !deleted && !confirmDelete && (
              <button
                type="button"
                onClick={() => setConfirmDelete(true)}
                disabled={locked}
                className="routine-delete-row"
              >
                <TrashIcon size={17} aria-hidden="true" />
                {t("routines.delete.action")}
              </button>
            )}
          </div>
        )}
      </div>

      {(!deleted || pending === "delete") && !(narrow && tab === "history" && !confirmDelete) && (
        <footer className="routine-editor-foot">
          {task && mayDelete && !confirmDelete && !narrow && (
            <button
              type="button"
              onClick={() => setConfirmDelete(true)}
              disabled={locked}
              aria-label={t("routines.delete.action")}
              title={t("routines.delete.action")}
              className="routine-trash"
            >
              <TrashIcon size={18} aria-hidden="true" />
            </button>
          )}
          {task && confirmDelete && (
            <>
              <span className="text-[13px]">{t("routines.delete.ask")}</span>
              <button
                type="button"
                onClick={() => setConfirmDelete(false)}
                className="h-10 rounded-xl border border-line px-3 text-[13px] hover:bg-hover max-md:h-11"
              >
                {t("routines.delete.keep")}
              </button>
              <button
                type="button"
                disabled={locked}
                onClick={() =>
                  void act("delete", t("routines.err.delete", { title: task.title }), async () => {
                    await deleteRoutine(task);
                    setConfirmDelete(false);
                    toast(t("routines.toast.deleted", { title: task.title }));
                    onDeleted();
                  })
                }
                className="h-10 rounded-xl bg-danger px-3 text-[13px] font-semibold text-white disabled:opacity-50 max-md:h-11"
              >
                {pending === "delete" ? t("routines.delete.deleting") : t("routines.delete.action")}
              </button>
            </>
          )}
          {(!narrow || confirmDelete) && <span className="flex-1" />}
          {tab === "setup" && !confirmDelete && (
            <>
              <button type="button" onClick={cancel} className="routine-cancel">
                {t("routines.cancel")}
              </button>
              <button type="button" onClick={save} disabled={locked || (!!task && !dirty)} className="routine-save">
                {pending === "save" ? t("routines.saving") : task ? t("routines.save") : t("routines.create")}
              </button>
            </>
          )}
        </footer>
      )}
      {ending && (
        <RoutineEndDialog
          bot={bot}
          title={task?.title ?? draft.title}
          when={view?.when ?? ""}
          end={end}
          task={planned}
          zone={zone}
          now={now}
          onSave={async (choice) => {
            if (task && !deleted) await saveEnd(task.id, choice.rule, choice.notify);
            else setNewEnd(choice);
            toast(t("end.toast"));
          }}
          onClose={() => setEnding(false)}
        />
      )}
    </section>
  );
}
