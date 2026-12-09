// What the editor says about the routine's state ("30 · Routines · State sheet"): it failed, waits for you, is running,
// paused or blocked, or an action on it didn't go through. Each is one row card (the rich card's row: a tile, a title,
// one line under it, and the buttons that answer it), so the editor speaks the way the request cards do.
import { CloudOffIcon, TriangleAlertIcon } from "../../icons";
import type { ReactNode } from "react";
import { t } from "../../lib/i18n";
import type { RoutineView } from "../../lib/kinbot/routines";
import type { Bot } from "../../lib/types";
import { openNeeds, selectThread } from "../../store";
import { Avatar } from "../Avatar";
import { Pill } from "../ui";
import { RowCard } from "./Receipt";
import { IconTile } from "./RichCard";

export type StateTone = "danger" | "warn" | "plain";

/** One state, as a row card: `tone` is its colour (red, amber or the bot's own), `tile` what stands at its start. */
export function StateRow({
  tone,
  tile,
  title,
  detail,
  children,
}: {
  tone: StateTone;
  tile: ReactNode;
  title: string;
  detail?: string;
  children?: ReactNode;
}) {
  return (
    <RowCard
      role={tone === "danger" ? "alert" : "status"}
      tone={tone === "warn" ? "warn" : "bot"}
      data-state-tone={tone}
      className="routine-state"
      tile={tile}
      title={title}
      subtitle={detail}
      aside={children}
    />
  );
}

/** A button of a state row: the main answer is the filled one. */
export function StateButton({
  onClick,
  children,
  disabled,
  main = false,
}: {
  onClick: () => void;
  children: string;
  disabled?: boolean;
  main?: boolean;
}) {
  return (
    <Pill onClick={onClick} disabled={disabled} className={main ? "rich-primary h-9" : "rich-outline h-9"}>
      {children}
    </Pill>
  );
}

const alertTile = (tone: StateTone) => (
  <IconTile tint={tone === "danger" ? "danger" : "tint"} size={40}>
    {tone === "danger" ? <TriangleAlertIcon size={18} /> : <CloudOffIcon size={18} />}
  </IconTile>
);

/** An action on the routine that didn't go through (Save, Run now, delete): the form stays as it was. */
export function Failure({ what, why, onRetry }: { what: string; why: string; onRetry: (() => void) | null }) {
  return (
    <StateRow tone="danger" tile={alertTile("danger")} title={what} detail={why}>
      {onRetry && <StateButton onClick={onRetry}>{t("routines.state.tryAgain")}</StateButton>}
    </StateRow>
  );
}

/** The routine was deleted on another device while the form held changes. */
export function DeletedElsewhere({
  onSaveNew,
  onDiscard,
  locked,
  saving,
}: {
  onSaveNew: () => void;
  onDiscard: () => void;
  locked: boolean;
  saving: boolean;
}) {
  return (
    <StateRow
      tone="warn"
      tile={alertTile("warn")}
      title={t("routines.deleted.title")}
      detail={t("routines.deleted.body")}
    >
      <StateButton onClick={onDiscard}>{t("routines.discard.discard")}</StateButton>
      <StateButton onClick={onSaveNew} disabled={locked} main>
        {saving ? t("routines.saving") : t("routines.deleted.saveNew")}
      </StateButton>
    </StateRow>
  );
}

/** What the routine's state asks of the person, beside the action that answers it. */
export function StateBanner({
  view,
  offline,
  locked,
  onRun,
  onResume,
  bot,
}: {
  view: RoutineView;
  offline: boolean;
  locked: boolean;
  onRun: () => void;
  onResume: () => void;
  bot: Bot;
}) {
  const open = view.threadId ? () => selectThread(bot, view.threadId as string) : null;
  const webhook = view.task.schedule.type === "webhook";
  const face = (state: "failed" | "waiting" | "working" | "idle" | "sleeping") => (
    <IconTile bare size={40}>
      <Avatar
        shape={bot.shape}
        color={bot.color}
        material={bot.material}
        picture={bot.avatarImage}
        size={40}
        state={state}
        badge
      />
    </IconTile>
  );
  switch (view.status) {
    case "failed":
      return (
        <StateRow
          tone="danger"
          tile={face("failed")}
          title={t("routines.failed.title", { title: view.title })}
          detail={view.reason ?? t("routines.failed.body")}
        >
          {open && <StateButton onClick={open}>{t("routines.openRun")}</StateButton>}
          {!webhook && (
            <StateButton onClick={onRun} disabled={locked} main>
              {t("routines.tryNow")}
            </StateButton>
          )}
        </StateRow>
      );
    case "needs-you":
      return (
        <StateRow
          tone="warn"
          tile={face("waiting")}
          title={view.ask === "question" ? t("routines.waits.answer") : t("routines.waits.approval")}
          detail={t("routines.waits.body")}
        >
          <StateButton onClick={openNeeds} main>
            {t("routines.waits.review")}
          </StateButton>
        </StateRow>
      );
    case "running":
      return (
        <StateRow
          tone="plain"
          tile={face("working")}
          title={t("routines.running.title")}
          detail={t("routines.running.body")}
        >
          {open && <StateButton onClick={open}>{t("routines.running.watch")}</StateButton>}
        </StateRow>
      );
    case "paused":
      return (
        <StateRow
          tone="plain"
          tile={face("sleeping")}
          title={t("routines.paused.title")}
          detail={webhook ? t("routines.paused.webhook") : t("routines.paused.body")}
        >
          <StateButton onClick={onResume} disabled={locked || offline}>
            {t("routines.paused.resume")}
          </StateButton>
        </StateRow>
      );
    case "blocked":
      return (
        <StateRow
          tone="warn"
          tile={alertTile("warn")}
          title={t("routines.blocked.title")}
          detail={view.reason ?? undefined}
        />
      );
    default:
      return null;
  }
}
