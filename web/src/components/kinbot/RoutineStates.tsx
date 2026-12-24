// What the editor says about the routine's state ("30 · Routines · State sheet"): it failed, waits for you, is running,
// paused or blocked, or an action on it didn't go through. Each is one row card (the rich card's row: a tile, a title,
// one line under it, and the buttons that answer it), so the editor speaks the way the request cards do.
import { CloudOffIcon, LockIcon, SearchXIcon, TriangleAlertIcon } from "../../icons";
import type { ReactNode } from "react";
import { t } from "../../lib/i18n";
import { capStanding, type PausedCap } from "../../lib/kinbot/spend";
import { continueAnyway } from "../../lib/kinbot/spendStore";
import type { RoutineView } from "../../lib/kinbot/routines";
import type { RoleRoutine } from "../../../../shared/role-routines.mts";
import type { Bot } from "../../lib/types";
import { openNeeds, selectThread } from "../../store";
import { Avatar } from "../Avatar";
import { Pill } from "../ui";
import { RowCard } from "./Receipt";
import { IconTile } from "./RichCard";
import { CardButton, TriggerCard } from "./RoutineTrigger";
import { useBudgetAction } from "./useBudgetAction";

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
      tone={tone === "plain" ? "bot" : tone}
      data-state-tone={tone}
      className="routine-state"
      tile={tile}
      title={title}
      subtitle={detail}
      aside={children}
    />
  );
}

/** A button of a state row: the main answer is the filled one. A way to try again is filled but neutral, not red. */
export function StateButton({
  onClick,
  children,
  disabled,
  look = "outline",
}: {
  onClick: () => void;
  children: string;
  disabled?: boolean;
  look?: "outline" | "soft" | "primary";
}) {
  return (
    <Pill onClick={onClick} disabled={disabled} className={`rich-${look} h-9`}>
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
      {onRetry && (
        <StateButton onClick={onRetry} look="soft">
          {t("routines.state.tryAgain")}
        </StateButton>
      )}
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
      <StateButton onClick={onSaveNew} disabled={locked} look="primary">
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
  onTakeOver,
  bot,
  limit = null,
  role = null,
}: {
  view: RoutineView;
  offline: boolean;
  locked: boolean;
  onRun: () => void;
  onResume: () => void;
  /** (custom roles) Makes a routine paused with its author's access the server owner's. */
  onTakeOver: () => void;
  bot: Bot;
  /** The spending limit (the routine's, or its bot's) that stopped it: the real reason it doesn't run. */
  limit?: PausedCap | null;
  /** (custom roles) The routine as somebody's role has it. */
  role?: RoleRoutine | null;
}) {
  const open = view.threadId ? () => selectThread(bot, view.threadId as string) : null;
  // One another program calls: there is no running it from here, and no time it runs at.
  const webhook = view.task.schedule.type === "webhook" && !view.trigger;
  const action = useBudgetAction();
  const face = (state: "failed" | "waiting" | "working" | "sleeping" | "drowsy") => (
    <IconTile bare size={40}>
      <Avatar
        shape={bot.shape}
        color={bot.color}
        material={bot.material}
        picture={bot.avatarImage}
        size={40}
        state={state}
        badge={state === "drowsy" ? "paused" : true}
      />
    </IconTile>
  );
  if (view.author?.paused)
    return (
      <StateRow
        tone="warn"
        tile={face("sleeping")}
        title={t("routines.access.title")}
        detail={t(view.author.paused === "left" ? "routines.access.left" : "routines.access.noPermission", {
          name: view.author.name,
        })}
      >
        <StateButton onClick={onTakeOver} disabled={locked} look="primary">
          {t("routines.access.takeOver")}
        </StateButton>
      </StateRow>
    );
  if (role && !role.mayChange)
    return (
      <TriggerCard icon={LockIcon} title={t("roleRoutines.readOnly.title")}>
        {t("roleRoutines.readOnly.body", { room: role.room?.name ?? "" })}
      </TriggerCard>
    );
  if (role?.ownerPaused)
    return (
      <TriggerCard icon={LockIcon} title={t("roleRoutines.owners.paused")}>
        {t("roleRoutines.owners.pausedBody")}
      </TriggerCard>
    );
  // What goes on now speaks for itself; anything else is stopped, and the limit is why.
  if (limit && view.status !== "running" && view.status !== "needs-you") {
    const budget = limit.state.cause.kind === "budget";
    const standing = capStanding(limit).text.split(" · ").at(-1) ?? "";
    const why = !budget
      ? t("routines.limited.body")
      : limit.key.startsWith("bot:")
        ? t("routines.limited.bot", { bot: bot.name, standing })
        : t("routines.limited.run", { standing });
    return (
      <StateRow
        tone="warn"
        tile={face("drowsy")}
        title={t(budget ? "routines.limited.title" : "routines.limited.stuck")}
        detail={action.error || why}
      >
        <StateButton
          onClick={() => void action.run(() => continueAnyway(limit.key))}
          disabled={offline || action.pending}
          look="primary"
        >
          {t(action.pending ? "spend.continuing.busy" : "spend.continue")}
        </StateButton>
      </StateRow>
    );
  }
  if (view.lost)
    return (
      <TriggerCard icon={SearchXIcon} tone="warn" title={t("routines.trigger.lost")}>
        {t("routines.trigger.lostBody")}
      </TriggerCard>
    );
  // What is in the way of its trigger is said beside the trigger, with the way out.
  if (view.trigger?.problem && view.status === "blocked") return null;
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
            <StateButton onClick={onRun} disabled={locked} look="soft">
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
          <StateButton onClick={() => openNeeds(view.threadId)} look="primary">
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
          <StateButton onClick={onResume} disabled={locked || offline} look="soft">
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
      if (role)
        return role.author?.you ? null : (
          <TriggerCard
            icon={LockIcon}
            title={role.author ? t("routines.owner.title", { name: role.author.name }) : t("roleRoutines.owners.title")}
          >
            {role.author ? t("roleRoutines.others.body", { name: role.author.name }) : t("roleRoutines.owners.body")}
          </TriggerCard>
        );
      return view.author ? (
        <TriggerCard
          icon={LockIcon}
          title={t("routines.owner.title", { name: view.author.name })}
          actions={
            <CardButton onClick={onTakeOver} main disabled={locked}>
              {t("routines.owner.take")}
            </CardButton>
          }
        >
          {t("routines.owner.body", { name: view.author.name })}
        </TriggerCard>
      ) : null;
  }
}
