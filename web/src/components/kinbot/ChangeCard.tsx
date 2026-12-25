// (#297, board 42 · "Mudança numa frase, com Desfazer") A bot's change to itself as one line in the chat: its sentence, what
// it means, "What changed" (a short diff the gateway kept) and Undo. Undo puts back what was there only while nothing else
// changed it since; when it can't, the card says why in amber and what to do instead. An undone change stays, quiet, as
// "Undone · Back as it was." The same state is read by "What I did" (lib/kinbot/selfChanges.ts).
import { clsx } from "clsx";
import { createContext, useContext, useState } from "react";
import {
  ChevronDownIcon,
  PenLineIcon,
  RotateCcwIcon,
  SettingsIcon,
  TriangleAlertIcon,
  WandSparklesIcon,
} from "../../icons";
import { t } from "../../lib/i18n";
import {
  undoChange,
  useChange,
  type ChangeDiffLine,
  type ChangeView,
  type UndoProblem,
} from "../../lib/kinbot/selfChanges";
import type { SelfChangeSubject } from "../../lib/transcript";
import type { Bot } from "../../lib/types";
import { richButton } from "./richButton";
import { IconTile, Settle, usePanelId } from "./RichCard";
import { RowCard } from "./Receipt";
import { ShimmerText } from "./Shimmer";

const ICONS: Record<SelfChangeSubject, typeof PenLineIcon> = {
  instructions: PenLineIcon,
  skill: WandSparklesIcon,
  setting: SettingsIcon,
};

export function ChangeIcon({ subject, size = 18 }: { subject: SelfChangeSubject; size?: number }) {
  const Icon = ICONS[subject];
  return <Icon size={size} aria-hidden="true" />;
}

/** Why Undo didn't go through, in words, with what to do. */
export function undoProblem(problem: UndoProblem, subject: SelfChangeSubject, bot: string) {
  if (problem === "failed") return t("chg.why.failed");
  if (problem === "unknown") return t("chg.why.unknown", { bot });
  return t(problem === "gone" ? "chg.why.gone" : "chg.why.stale", { subject, bot });
}

export function DiffLines({ diff }: { diff: readonly ChangeDiffLine[] }) {
  if (diff.length === 0) return <p className="chg-diff-none">{t("chg.noDiff")}</p>;
  return (
    <ol className="chg-diff-lines">
      {diff.map((line, index) => (
        <li key={index} data-op={line.op === "+" ? "add" : "remove"}>
          <span className="chg-diff-op" aria-hidden="true">
            {line.op === "+" ? "+" : "−"}
          </span>
          <span className="chg-diff-text">{line.text}</span>
        </li>
      ))}
    </ol>
  );
}

function Diff({ change, id }: { change: ChangeView; id: string }) {
  return (
    <div id={id} className="chg-diff">
      <DiffLines diff={change.diff} />
      {change.more > 0 && <p className="chg-diff-more">{t("chg.more", { count: change.more })}</p>}
    </div>
  );
}

export function ChangeCard({
  bot,
  subject,
  changeId,
  summary,
  detail,
  readOnly,
}: {
  bot: Pick<Bot, "slug" | "name" | "color">;
  subject: SelfChangeSubject;
  changeId: string;
  summary: string;
  detail: string;
  /** An archived chat: the card is only for reading. */
  readOnly?: boolean;
}) {
  const state = useChange(bot.slug, changeId);
  const [open, setOpen] = useState(false);
  const panel = usePanelId();
  const change = state.phase === "ready" ? state.change : null;
  const problem = state.phase === "ready" ? state.problem : null;
  const undone = !!change?.undoneAt;
  const undoing = state.phase === "ready" && state.undoing;
  const stateKey = undone ? "undone" : problem ? "problem" : "ready";

  if (problem)
    return (
      <Settle stateKey={stateKey}>
        <RowCard
          tone="warn"
          data-change-card=""
          data-change-phase="problem"
          aria-label={t("chg.label", { bot: bot.name, summary })}
          tile={
            <IconTile tint="tint">
              <TriangleAlertIcon size={18} aria-hidden="true" />
            </IconTile>
          }
          title={t("chg.cantUndo")}
          subtitle={undoProblem(problem, subject, bot.name)}
          aside={
            problem === "failed" && !readOnly ? (
              <button
                type="button"
                className={richButton("outline", "chg-undo")}
                onClick={() => void undoChange(bot.slug, changeId)}
              >
                {t("chg.tryAgain")}
              </button>
            ) : undefined
          }
        />
      </Settle>
    );

  const canUndo = state.phase === "ready" && !undone && !readOnly;
  return (
    <Settle stateKey={stateKey}>
      <RowCard
        color={bot.color}
        data-change-card=""
        data-change-phase={undone ? "undone" : state.phase === "missing" ? "kept" : "ready"}
        data-open={open ? "" : undefined}
        aria-label={t("chg.label", { bot: bot.name, summary })}
        className={clsx("chg-card", undone && "chg-undone")}
        tile={
          <IconTile tint="tint">
            <ChangeIcon subject={subject} />
          </IconTile>
        }
        title={summary}
        subtitle={undone ? t("chg.undoneLine") : detail || undefined}
        aside={
          undone ? (
            <span className="chg-undone-chip">{t("chg.undone")}</span>
          ) : (
            <>
              {change && (
                <button
                  type="button"
                  className="chg-toggle"
                  aria-expanded={open}
                  aria-controls={open ? panel : undefined}
                  onClick={() => setOpen((value) => !value)}
                >
                  <ChevronDownIcon size={14} aria-hidden="true" className="chg-caret" />
                  <span>{open ? t("chg.hide") : t("chg.whatChanged")}</span>
                </button>
              )}
              {state.phase !== "missing" && !readOnly && (
                <button
                  type="button"
                  className={richButton("outline", "chg-undo")}
                  disabled={!canUndo || undoing}
                  aria-busy={undoing || undefined}
                  onClick={() => void undoChange(bot.slug, changeId)}
                >
                  <RotateCcwIcon size={14} aria-hidden="true" />
                  {undoing ? <ShimmerText>{t("chg.undoing")}</ShimmerText> : t("chg.undo")}
                </button>
              )}
            </>
          )
        }
      >
        {change && open && !undone && <Diff change={change} id={panel} />}
      </RowCard>
    </Settle>
  );
}

/** The bot whose "What I did" block this is: its change rows carry Undo. */
export const ChangeBot = createContext<{ slug: string; name: string } | null>(null);

/** A change's Undo in a row of "What I did": the same state as its card in the chat. */
export function ChangeUndo({ changeId }: { changeId: string }) {
  const bot = useContext(ChangeBot);
  const slug = bot?.slug ?? "";
  const state = useChange(slug, changeId);
  if (!slug || state.phase !== "ready") return <span className="kin-did-meta" />;
  const { change, undoing, problem } = state;
  if (change.undoneAt) return <span className="kin-did-meta chg-row-done">{t("chg.undone")}</span>;
  if (problem)
    return (
      <span className="kin-did-meta chg-row-problem" title={undoProblem(problem, change.kind, bot!.name)}>
        {t("chg.cantUndo")}
      </span>
    );
  return (
    <button
      type="button"
      className="kin-did-meta chg-row-undo"
      disabled={undoing}
      aria-busy={undoing || undefined}
      onClick={() => void undoChange(slug, changeId)}
    >
      {undoing ? <ShimmerText>{t("chg.undoing")}</ShimmerText> : t("chg.didMeta")}
    </button>
  );
}
