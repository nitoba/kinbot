// The helpers a bot called together, as one card in the chat (issue #220 part 1; board "37 · Helpers"). One helper is a line;
// two to four are a tree of cards; five to nine are compact cards; ten or more are a summary with every face. When the bot
// answers, the card eases into a one-line receipt. A card's helpers are the ones the transcript grouped (lib/kinbot/helpers.ts:
// the same run, started close together, nothing written between), and its key is the first one's id, so it never remounts.
//
// A click on a helper (its card, a face in the receipt or the summary, "See") opens the helper's panel (HelperPanel; lib/kinbot/helperPanel.ts);
// `onOpen(subagentId)` overrides that for a caller that has its own place for it.
// Everything a helper wrote (title, progress, result) is untrusted: it is drawn as plain text, never inside a sealed card.
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { clsx } from "clsx";
import { Avatar } from "../Avatar";
import { t } from "../../lib/i18n";
import { useApp } from "../../store";
import { runtimeWork } from "../../lib/runtimeApi";
import { t3, uuid } from "../../lib/t3";
import { botTokens } from "../../lib/kinbot/botTokens";
import {
  coarse,
  isOpening,
  receiptOf,
  stopAll,
  stopTargets,
  type StopTarget,
  teamPhase,
  teamStats,
  tierOf,
  teamTitle,
  teamTone,
  type HelperKind,
} from "../../lib/kinbot/helpers";
import { MAX_LIGHTS, type LightMode } from "../../lib/kinbot/helperLight";
import { openHelperPanel, syncHelperTeam } from "../../lib/kinbot/helperPanel";
import { useHelperViews, type HelperView } from "../../lib/kinbot/useHelperViews";
import { useStableCallback } from "../../lib/useStableCallback";
import { usePhone } from "../../lib/kinbot/usePhone";
import { sameTaskBot } from "../../lib/threadFamily";
import { isActiveRun, type Entry } from "../../lib/transcript";
import { elapsed } from "../../lib/kinbot/workLog";
import type { Bot } from "../../lib/types";
import { HelperCard } from "./HelperCard";
import { FaceChip } from "./HelperFace";
import { easeHeight, flyFace, useAwake } from "./helperMotion";
import {
  FaceGrid,
  Receipt,
  Segments,
  Skeleton,
  StopControls,
  TeamFooter,
  returned,
  tally,
  type StopStage,
} from "./HelperTeamParts";
import { TeamAgo } from "./HelperTeamAgo";

export type HelperTeamEntry = Extract<Entry, { kind: "team" }>;

const ENDS: HelperKind[] = ["done", "failed", "stopped", "interrupted"];

/** The card of one team. `onOpen` is the seam for the helper's panel; left out, a click opens the helper's conversation. */
export const HelperTeam = memo(
  function HelperTeam({
    entry,
    bot,
    threadId,
    onOpen,
  }: {
    entry: HelperTeamEntry;
    bot: Bot;
    threadId: string;
    onOpen?: (subagentId: string, from?: Element) => void;
  }) {
    const { views } = useHelperViews(entry.members, threadId, bot);
    const offline = useApp((s) => s.offline);
    // The conversation is here but the list of threads is not yet: the faces and states would jump as it arrives.
    const loading = useApp((s) => s.shellPending && !s.offline);
    // Read only: the bot was archived, or this conversation was.
    const archived = useApp(
      (s) => s.bots[bot.slug]?.mainThreadId !== bot.mainThreadId || !!s.threads[threadId]?.archivedAt,
    );
    // The room this card is in, when it is in one: its panel then opens beside the room's channel.
    const roomId = useApp((s) => (s.page === "room" ? s.selectedRoom : null));
    const runActive = useApp((s) => {
      const run = entry.runId ? s.threadData[threadId]?.runs?.[entry.runId] : undefined;
      return run ? isActiveRun(run) : !!s.threads[threadId]?.activeRunId;
    });
    const stats = useMemo(() => teamStats(views.map((view) => view.state.kind)), [views]);
    const tier = tierOf(views.length);
    // Offline the last state stays on screen, dimmed: nothing asks for the person until it is back.
    const felt = teamTone(stats);
    const tone = offline && felt === "warn" ? "live" : felt;
    const phase = teamPhase(stats, entry.answered || !runActive);
    const [expanded, setExpanded] = useState(false);
    const showReceipt = phase === "receipt" && !expanded && tier !== "one";
    const readonly = phase === "receipt" || archived;

    const root = useRef<HTMLElement>(null);
    const trunk = useRef<HTMLElement>(null);
    const tree = useRef<HTMLUListElement>(null);
    const getTrunk = useCallback(() => trunk.current, []);
    const getTree = useCallback(() => tree.current, []);
    const getNone = useCallback(() => null, []);
    const awake = useAwake(root);
    const phone = usePhone();

    // Both keep their identity, so a card draws again only for its own helper. `id` null opens the list of all of them.
    const open = useStableCallback((id: string | null, from?: Element) => {
      if (onOpen && id !== null) return onOpen(id, from);
      openHelperPanel(
        { slug: bot.slug, threadId, roomId, team: entry.id, ids: views.map((view) => view.id), id },
        from ?? document.activeElement,
      );
    });
    // "See": the helper needs the person. Its panel holds the request, so it is the same as opening the helper.
    const see = useStableCallback((view: HelperView, from?: Element) => open(view.id, from));
    // The panel of this team follows its members: a helper that joins late gets its place in "3 of 4".
    const idsKey = views.map((view) => view.id).join("\n");
    useEffect(() => {
      syncHelperTeam(entry.id, threadId, idsKey ? idsKey.split("\n") : []);
    }, [entry.id, threadId, idsKey]);

    // ---- Stop all: ask in place, send one `subagent.stop` per helper still going in this card, say what happened. ----
    const [stage, setStage] = useState<StopStage>("idle");
    const [note, setNote] = useState<{ kind: "done" | "partial"; failed: number; count: number } | null>(null);
    const commandIds = useRef(new Map<string, string>());
    // The helpers the question named when it opened. One that is called meanwhile is not among them; one that ends is left alone.
    const [asked, setAsked] = useState<{ targets: StopTarget[]; unreachable: number }>({ targets: [], unreachable: 0 });
    const over = new Set(views.filter((view) => !view.state.active).map((view) => view.id));
    const stopping = stage === "sending" ? asked.targets : asked.targets.filter((one) => !over.has(one.subagentId));
    const nothingLeft = stats.active === 0 || stopping.length + asked.unreachable === 0;
    const ask = useStableCallback(() => {
      setAsked(stopTargets(threadId, views));
      setStage("confirm");
    });
    const cancel = useStableCallback(() => setStage("idle"));
    useEffect(() => {
      if (stage === "confirm" && nothingLeft) setStage("idle");
    }, [stage, nothingLeft]);
    useEffect(() => {
      if (note?.kind !== "done") return;
      const timer = window.setTimeout(() => setNote(null), 8000);
      return () => window.clearTimeout(timer);
    }, [note]);
    const confirmStop = useStableCallback(async () => {
      if (stage === "sending") return;
      const targets = stopping;
      const { unreachable } = asked;
      setAsked({ targets, unreachable });
      setStage("sending");
      setNote(null);
      const outcome = await stopAll(
        targets,
        (command) => t3.dispatch(command, { timeoutMs: 30_000 }),
        commandIds.current,
        uuid,
      );
      void runtimeWork(threadId)
        .refresh()
        .catch(() => {});
      const failed = outcome.failed.length + unreachable;
      setStage("idle");
      setNote(
        failed > 0
          ? { kind: "partial", failed, count: targets.length + unreachable }
          : { kind: "done", failed: 0, count: outcome.stopped },
      );
    });

    // ---- Motion: a finished helper's face flies to its slot and the light takes a lap; everyone back, every card glows once. ----
    const before = useRef<Map<string, HelperKind> | null>(null);
    const lastPhase = useRef<typeof phase | null>(null);
    const [finishing, setFinishing] = useState<ReadonlySet<string>>(new Set());
    const [joined, setJoined] = useState(false);
    useLayoutEffect(() => {
      const previous = before.current;
      before.current = new Map(views.map((view) => [view.id, view.state.kind]));
      if (!previous || !root.current) return;
      const slots = returned(views);
      const done = views.filter(
        (view) => view.state.kind === "done" && previous.has(view.id) && previous.get(view.id) !== "done",
      );
      for (const view of done) {
        const slot = slots.findIndex((candidate) => candidate?.id === view.id);
        if (slot >= 0 && awake) flyFace(root.current, view.id, slot);
      }
      if (done.length && awake) setFinishing((held) => new Set([...held, ...done.map((view) => view.id)]));
    }, [views, awake]);
    useEffect(() => {
      if (lastPhase.current === "live" && phase === "joining" && awake) setJoined(true);
      lastPhase.current = phase;
    }, [phase, awake]);
    const lightDone = useCallback((id: string) => {
      setFinishing((held) => {
        if (!held.has(id)) return held;
        const next = new Set(held);
        next.delete(id);
        return next;
      });
      setJoined(false);
    }, []);

    // ---- The height eases between the team and its receipt. ----
    const height = useRef(0);
    const lastView = useRef(showReceipt);
    useLayoutEffect(() => {
      const element = root.current;
      if (!element) return;
      const now = element.offsetHeight;
      if (lastView.current !== showReceipt) easeHeight(element, height.current, now);
      lastView.current = showReceipt;
      height.current = now;
    });

    // ---- Said once, politely, when the group changes: never per tick. ----
    const [said, setSaid] = useState("");
    const seen = useRef<{ needs: Set<string>; ended: boolean } | null>(null);
    useEffect(() => {
      const needs = new Set(views.filter((view) => view.state.kind === "needs-you").map((view) => view.id));
      const ended = stats.total > 0 && stats.active === 0;
      const last = seen.current;
      seen.current = { needs, ended };
      if (!last) return;
      const fresh = views.find((view) => needs.has(view.id) && !last.needs.has(view.id));
      if (fresh) setSaid(t("team.say.needs", { name: fresh.name }));
      else if (ended && !last.ended)
        setSaid(
          t("team.say.allBack", {
            count: stats.total,
            summary: tally(
              { ...stats, stopped: stats.cancelled + stats.interrupted, queued: 0, working: 0, needs: 0, waits: 0 },
              ", ",
            ),
          }),
        );
    }, [views, stats]);

    const lit = new Set<string>();
    const lightFor = (view: HelperView): LightMode => {
      if (readonly || offline || tier === "summary") return "off";
      if (finishing.has(view.id)) return "finish";
      if (joined && ENDS.includes(view.state.kind)) return view.state.kind === "done" ? "join" : "off";
      const kind = view.state.kind;
      if (kind !== "needs-you" && kind !== "working" && kind !== "retrying" && kind !== "starting" && kind !== "silent")
        return "off";
      if (lit.size >= MAX_LIGHTS) return "off";
      lit.add(view.id);
      return kind === "needs-you" ? "wait" : "loop";
    };

    // Ten or more say how many need the person in the count under the title; offline says only who was called.
    const title = teamTitle(stats, offline || tier === "summary");
    const facts = useMemo(() => receiptOf(views), [views]);
    const remote = views.filter((view) => view.machine);
    const started = views.map((view) => view.record.startedAt).filter((at): at is number => at !== null);
    const ends = views.map((view) => view.record.completedAt).filter((at): at is number => at !== null);
    // Nobody at work yet: the card is only splitting up the tasks, with nothing to stop or to put together.
    const opening =
      phase === "live" &&
      isOpening(
        stats,
        views.map((view) => view.state.kind),
      );
    const sub = (() => {
      if (stage !== "idle") return t("team.stopAll.hint");
      if (offline) return t("team.sub.offline");
      if (opening) return t("team.sub.splitting");
      if (tier === "summary")
        return tally({ ...stats, stopped: stats.cancelled + stats.interrupted, working: stats.working });
      if (stats.active === 0) {
        if (stats.done === stats.total && facts.durationMs !== null)
          return t("team.sub.back", { time: elapsed(facts.durationMs) });
        // Some came back and some didn't: count them, don't say they all did.
        if (stats.done > 0) return tally({ ...stats, stopped: stats.cancelled + stats.interrupted, working: 0 });
        // Nothing came back: say when it ended. A receipt opened days later says how long it took instead.
        if (phase === "joining" && ends.length) return <TeamAgo since={Math.max(...ends)} live />;
        return facts.durationMs === null ? null : elapsed(coarse(facts.durationMs));
      }
      const when = started.length ? <TeamAgo since={Math.min(...started)} live /> : null;
      if (remote.length)
        return remote.length === 1
          ? t("team.sub.remote", { machine: remote[0]!.machine ?? "" })
          : t("team.sub.remoteMany", { count: remote.length });
      if (stats.failed > 0)
        return (
          <>
            {t("team.sub.failed", { count: stats.failed })}
            {when ? " · " : null}
            {when}
          </>
        );
      return when;
    })();
    // A phone has no room for the whole sentence: a team at work is just "4 helpers" there.
    const short = phone && title.key === "team.title.many";
    const heading =
      stage !== "idle"
        ? t("team.stopAll.title", { count: stopping.length })
        : short
          ? t("chip.helpers", { count: title.count })
          : t(title.key, { bot: bot.name, count: title.count });
    // The bot's face: it waits on the person, failed, was stopped, works (also while it writes the answer) or is happy.
    const mood =
      tone === "warn"
        ? "waiting"
        : tone === "danger"
          ? "failed"
          : tone === "quiet"
            ? "sleeping"
            : phase === "receipt"
              ? "happy"
              : "working";
    const stopVisible = !readonly && !opening && stats.active > 0;
    const trailing = useMemo(
      () => (
        <StopControls
          stage={stage}
          offline={offline}
          label={t(tier === "one" ? "team.stopAll.confirm" : "team.stopAll")}
          onAsk={ask}
          onCancel={cancel}
          onConfirm={confirmStop}
        />
      ),
      [stage, offline, tier, ask, cancel, confirmStop],
    );
    // On a phone the tree's cards are two lines each (face, name, what it is doing, the clock), as the board draws them.
    const treeVariant = tier === "compact" || phone ? "compact" : "full";
    const card = (view: HelperView, variant: "full" | "compact" | "one", at: number, hang = true) => (
      <HelperCard
        key={view.id}
        view={view}
        bot={bot}
        botName={bot.name}
        variant={variant}
        lead={variant === "one" ? t("team.title.one", { bot: bot.name }) : undefined}
        onOpen={open}
        onSee={see}
        light={lightFor(view)}
        lightDelay={at * 600}
        onLightDone={lightDone}
        awake={awake}
        trunk={variant === "one" || !hang ? getNone : getTrunk}
        tree={variant === "one" || !hang ? getNone : getTree}
        quiet={archived}
        hang={hang}
        trailing={variant === "one" && stopVisible && view.state.kind !== "needs-you" ? trailing : undefined}
      />
    );

    const stopNote = note ? (
      <p className="kin-ht-note" data-kind={note.kind} role="status">
        {note.kind === "partial"
          ? note.count === 1
            ? t("team.stopAll.failedOne")
            : t("team.stopAll.partial", { failed: note.failed, count: note.count })
          : t("team.stopAll.done", { count: note.count })}
      </p>
    ) : null;

    if (loading)
      return (
        <section
          ref={root}
          className="kin-ht"
          style={botTokens(bot.color)}
          aria-label={t("team.loading")}
          aria-busy="true"
          data-helper-team={entry.id}
          data-tier={tier}
          data-view="loading"
        >
          <Skeleton count={views.length} />
        </section>
      );

    return (
      <section
        ref={root}
        className={clsx("kin-ht fade-up")}
        style={botTokens(bot.color)}
        aria-label={t("team.label", { bot: bot.name })}
        data-helper-team={entry.id}
        data-tier={tier}
        data-tone={tone}
        data-phase={phase}
        data-view={showReceipt ? "receipt" : "team"}
        data-awake={awake ? "true" : "false"}
        data-offline={offline ? "" : undefined}
        data-readonly={readonly ? "" : undefined}
      >
        {phase === "live" && !readonly && (
          <span className="kin-ht-lap" aria-hidden="true">
            <i />
          </span>
        )}
        {showReceipt ? (
          <Receipt
            bot={bot}
            views={views}
            facts={facts}
            open={false}
            onToggle={() => setExpanded(true)}
            onOpen={open}
          />
        ) : tier === "one" && views[0] ? (
          <>
            <ul className="kin-ht-one">{card(views[0], "one", 0, false)}</ul>
            {stopNote}
          </>
        ) : (
          <>
            <header className="kin-ht-head">
              <span className="kin-ht-lead" data-helper-lead="">
                <Avatar
                  shape={bot.shape}
                  color={bot.color}
                  material={bot.material}
                  picture={bot.avatarImage}
                  size={40}
                  state={mood}
                  badge={tone !== "quiet"} // stopped: the card's own square, below
                  badgeSurface="elevated"
                  badgeSilent
                />
                {tone === "quiet" ? <FaceChip kind="stopped" size={40} /> : null}
              </span>
              <span className="kin-ht-head-text">
                <b className="kin-ht-title">{heading}</b>
                <small className="kin-ht-sub">{sub}</small>
              </span>
              <span className="kin-ht-aside">
                {tier === "summary" && stage === "idle" ? (
                  <button type="button" className="kin-ht-btn" onClick={(event) => open(null, event.currentTarget)}>
                    {t("team.seeAll")}
                  </button>
                ) : null}
                {phase === "receipt" ? (
                  <button type="button" className="kin-ht-btn" onClick={() => setExpanded(false)}>
                    {t("team.receipt.hide")}
                  </button>
                ) : stopVisible ? (
                  trailing
                ) : null}
              </span>
            </header>
            <Segments views={views} empty={opening} />
            {tier === "summary" ? (
              <>
                <FaceGrid views={views} bot={bot} onOpen={open} />
              </>
            ) : (
              <div className="kin-ht-treewrap">
                <ul ref={tree} className="kin-ht-tree" data-compact={treeVariant === "compact" ? "" : undefined}>
                  <i ref={trunk} className="kin-ht-trunk" aria-hidden="true" />
                  {views.map((view, at) => card(view, treeVariant, at))}
                </ul>
              </div>
            )}
            {/* Below the cards, so none of them moves under the pointer when it comes or goes. */}
            {stopNote}
            {tier !== "summary" && !opening && phase !== "receipt" && (stats.done > 0 || stats.active > 0) ? (
              <TeamFooter bot={bot} views={views} joining={phase !== "live"} short={phone} />
            ) : null}
          </>
        )}
        <div role="status" aria-live="polite" className="sr-only">
          {said}
        </div>
      </section>
    );
  },
  (previous, next) =>
    previous.entry.id === next.entry.id &&
    previous.entry.answered === next.entry.answered &&
    previous.entry.runId === next.entry.runId &&
    previous.entry.members.length === next.entry.members.length &&
    previous.entry.members.every((item, at) => item === next.entry.members[at]) &&
    previous.threadId === next.threadId &&
    previous.onOpen === next.onOpen &&
    sameTaskBot(previous.bot, next.bot),
);
