// (#160) The bot sessions that keep the isolation setup they started with, and the buttons that restart them. Under the isolation switch
// (every bot) and in a bot's Access tab (its own). Restarting keeps the conversation; a bot in the middle of work asks first.
import { useState, type CSSProperties } from "react";
import { RefreshCwIcon, RotateCwIcon, TriangleAlertIcon } from "../../icons";
import { t } from "../../lib/i18n";
import {
  canRestart,
  exposed,
  restartSessions,
  type RestartOutcome,
  type RunningSession,
  type SessionsAnswer,
} from "../../lib/kinbot/runningSessions";
import { toast } from "../../store";
import { Modal, Pill } from "../ui";
import { ModalFooter } from "./ModalFooter";

type Restartable = RunningSession & { threadId: string };

/** What each outcome is called when it isn't what was asked for; the worst one is said. */
const SAY = ["failed", "busy", "ending"] as const satisfies RestartOutcome[];

export function RunningSessions({
  answer,
  onAnswer,
  slug,
  launching,
}: {
  answer: SessionsAnswer | null;
  onAnswer: (answer: SessionsAnswer) => void;
  /** Only this bot's. */
  slug?: string;
  /** False when T3 isn't starting the sandbox: a session would come back just as it was. */
  launching: boolean;
}) {
  const [asking, setAsking] = useState<Restartable[] | null>(null);
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  if (!answer) return null;
  if (!answer.checked)
    return (
      <p role="status" className="kin-rot kin-rot-note text-text-subtle" data-sessions="unknown">
        {t("sessions.unknown")}
      </p>
    );
  const rows = answer.sessions.filter((session) => !slug || session.slug === slug);
  if (!rows.length) return null;
  const able = launching ? rows.filter(canRestart) : [];
  const names = new Map(rows.map((row) => [row.threadId, row.name]));

  const run = async (wanted: Restartable[], stop: boolean) => {
    setAsking(null);
    const ids = wanted.map(({ threadId }) => threadId);
    setBusy((now) => new Set([...now, ...ids]));
    try {
      // Only one the owner was asked about is stopped: one that started working since then is left alone.
      const next = await restartSessions(
        wanted.map(({ threadId, work }) => (stop && work ? { id: threadId, stop: true } : { id: threadId })),
      );
      onAnswer({ checked: next.checked, sessions: next.sessions });
      const worst = SAY.find((outcome) => Object.values(next.results).includes(outcome));
      const of = ids.filter((id) => next.results[id] === worst);
      const bot = [...new Set(of.map((id) => names.get(id) ?? ""))].join(", ");
      toast(worst ? t(`sessions.said.${worst}`, { bot }) : t("sessions.said.ended", { count: ids.length }));
    } catch (error) {
      toast(error instanceof Error ? error.message : t("sessions.said.error"));
    } finally {
      setBusy((now) => new Set([...now].filter((id) => !ids.includes(id))));
    }
  };
  const ask = (wanted: Restartable[]) =>
    wanted.some(({ work }) => work) ? setAsking(wanted) : void run(wanted, false);
  const unprotected = rows.filter(exposed).length;
  const warn = unprotected > 0;

  return (
    <section className="kin-rot kin-sess" data-view={warn ? "blocked" : "offer"} data-sessions="" data-kin-trusted="">
      <div className="kin-rot-head">
        <span className="kin-rot-badge" aria-hidden="true">
          {warn ? <TriangleAlertIcon size={15} /> : <RefreshCwIcon size={15} />}
        </span>
        <div className="min-w-0 flex-1">
          <h3 className="kin-rot-title">
            {warn ? t("sessions.title", { count: unprotected }) : t("sessions.title.mild", { count: rows.length })}
          </h3>
          <p className="kin-rot-lead" role="status">
            {t(launching ? "sessions.lead" : "sessions.lead.notLaunching")}
          </p>
        </div>
      </div>
      <ul className="kin-rot-rows">
        {rows.map((row, index) => (
          <li
            key={row.threadId ?? `${row.slug}/${row.program}`}
            className="kin-rot-row"
            data-state={exposed(row) ? "partial" : "skipped"}
            data-reason={row.reason}
            style={{ ["--i" as string]: index } as CSSProperties}
          >
            <span className="min-w-0 flex-1">
              <span className="kin-rot-label" data-session-name="">
                {slug && row.title ? row.title : row.name}
                {!slug && row.title && row.title !== row.name ? (
                  <span className="text-muted"> · {row.title}</span>
                ) : null}
                {row.kind !== "chat" ? <span className="text-muted"> · {t(`sessions.kind.${row.kind}`)}</span> : null}
              </span>
              <span className="kin-rot-detail">
                {t(`sessions.reason.${row.reason}`)}
                {row.work ? ` ${t(row.work.asking ? "sessions.asking" : "sessions.working")}` : ""}
              </span>
            </span>
            {launching && canRestart(row) ? (
              <button
                type="button"
                className="kin-acc-action kin-sess-go"
                disabled={busy.has(row.threadId)}
                data-busy={busy.has(row.threadId) || undefined}
                aria-label={t("sessions.restart.one", { bot: row.name, title: row.title || row.name })}
                onClick={() => ask([row])}
              >
                <RotateCwIcon
                  size={13}
                  aria-hidden="true"
                  className={busy.has(row.threadId) ? "animate-spin" : undefined}
                />
                {t(busy.has(row.threadId) ? "sessions.restarting" : "sessions.restart")}
              </button>
            ) : null}
          </li>
        ))}
      </ul>
      {able.length > 1 ? (
        <div className="kin-rot-actions">
          <button type="button" className="kin-rot-go" disabled={busy.size > 0} onClick={() => ask(able)}>
            {t("sessions.restart.all", { count: able.length })}
          </button>
        </div>
      ) : null}
      {asking ? <Confirm sessions={asking} onClose={() => setAsking(null)} onRun={run} /> : null}
    </section>
  );
}

function Confirm({
  sessions,
  onClose,
  onRun,
}: {
  sessions: Restartable[];
  onClose: () => void;
  onRun: (sessions: Restartable[], stop: boolean) => Promise<void>;
}) {
  const working = sessions.filter(({ work }) => work);
  const free = sessions.filter(({ work }) => !work);
  const bots = [...new Set(working.map(({ name }) => name))].join(", ");
  const lost = (["turn", "asking", "background"] as const).filter((what) => working.some(({ work }) => work?.[what]));
  return (
    <Modal onClose={onClose} title={t("sessions.confirm", { bot: bots })} className="w-[480px] max-w-full">
      <div className="flex flex-col gap-3 px-5 pt-1 pb-4 text-[13.5px] leading-5">
        <p>{t("sessions.confirm.lose")}</p>
        <ul className="flex list-disc flex-col gap-1.5 rounded-xl border border-warn/30 bg-warn-bg py-2.5 pr-3 pl-7">
          {lost.map((what) => (
            <li key={what}>{t(`sessions.confirm.lose.${what}`)}</li>
          ))}
          <li>{t("sessions.confirm.lose.queue")}</li>
        </ul>
        <p className="text-muted">{t("sessions.confirm.keep")}</p>
      </div>
      <ModalFooter className="kin-delete-foot">
        <Pill variant="soft" onClick={onClose}>
          {t("access.confirm.cancel")}
        </Pill>
        {free.length ? (
          <Pill variant="soft" onClick={() => void onRun(free, false)}>
            {t("sessions.confirm.free", { count: free.length })}
          </Pill>
        ) : null}
        <Pill
          onClick={() => void onRun(sessions, true)}
          className="kin-state-btn bg-warn whitespace-nowrap text-on-warn"
        >
          <RotateCwIcon size={14} aria-hidden="true" /> {t("sessions.confirm.stop")}
        </Pill>
      </ModalFooter>
    </Modal>
  );
}
