// The tab that rises beside the bots from behind a room's composer: who is at work and on what, with how long; while someone
// writes, to whom it goes. With two or more bots at work it is a row each (so a bot in a discussion and one in the channel are
// both seen); otherwise one sentence. `inline` is the same line inside the composer, while a question stands behind it.
// With nobody at work and nothing being written there is nothing to show: the sentence is only for screen readers.
import { useEffect, useMemo, type ReactNode } from "react";
import { SquareIcon } from "../../icons";
import { roomThreadIds, useShells } from "../../lib/kinbot/threadParts";
import { t } from "../../lib/i18n";
import type { ComposerTone } from "../../lib/kinbot/useComposerLife";
import { usePresence } from "../../lib/kinbot/presence";
import { StatusFace } from "./StatusFace";
import { useApp } from "../../store";
import { activityRows, activityText, elapsed, presenceLine } from "../../lib/kinbot/roomDiscussions";
import type { RoomView } from "../../lib/rooms";
import { useNow } from "./useNeedsYou";
import { usePickPhase } from "../../lib/kinbot/routerMotion";

const TAB_LEAVE_MS = 260;

export function RoomActivity({
  room,
  toWhom = null,
  onStop,
  stopping = false,
  inline = false,
  onTone,
}: {
  room: Pick<RoomView, "id" | "name" | "members">;
  /** Who gets what is being written. */
  toWhom?: ReactNode;
  /** Stop, where the composer's own button can't be it (there is something written). */
  onStop?: () => void;
  stopping?: boolean;
  inline?: boolean;
  onTone?: (tone: ComposerTone) => void;
}) {
  const summary = useApp((s) => s.rooms[room.id]);
  const threads = useShells(roomThreadIds(room.members, summary?.discussions));
  const bots = useApp((s) => s.bots);
  const now = useNow(5000);
  const rows = useMemo(
    () =>
      activityRows({
        members: room.members,
        discussions: summary?.discussions ?? [],
        shells: threads,
        joinedSlugs: (summary?.joins ?? [])
          .filter((join) => join.undoneAt === null && join.canUndo)
          .map((join) => join.slug),
      }),
    [room.members, summary?.discussions, summary?.joins, threads],
  );
  // (#125) In a room on the router the faces show the decision: they glance at the message, the chosen one perks up.
  const view = useApp((state) => (state.roomView?.id === room.id ? state.roomView : null));
  const onRouter = view?.settings.defaultResponder === "router";
  const { phase, chosen } = usePickPhase({
    responder: view?.settings.defaultResponder ?? "lead",
    turn: view?.turns.at(-1),
    names: room.members.map((member) => member.name),
  });
  const faceOf = (slug: string) => bots[slug] ?? room.members.find((member) => member.slug === slug);
  const nameOf = (slug: string) =>
    room.members.find((member) => member.slug === slug)?.name ?? bots[slug]?.name ?? slug;
  const atWork = rows.length > 0 || phase !== null;
  const tone: ComposerTone = !atWork
    ? null
    : rows.some((row) => row.state === "working") || phase
      ? "working"
      : "waiting";
  const { leaving, mounted } = usePresence(atWork || !!toWhom, inline ? undefined : TAB_LEAVE_MS);
  useEffect(() => {
    onTone?.(inline ? null : tone);
    return () => onTone?.(null);
  }, [onTone, inline, tone]);
  return (
    <div
      data-room-activity=""
      data-quiet={mounted ? undefined : ""}
      data-leaving={leaving ? "" : undefined}
      data-inline={inline ? "" : undefined}
      data-tone={tone ?? undefined}
      data-pick={phase ?? undefined}
      className={onRouter ? "kin-room-activity kin-room-activity-router" : "kin-room-activity"}
      role="status"
    >
      {onRouter && (
        <span data-router-faces="" aria-hidden="true" className="kin-room-doing kin-router-faces">
          {room.members.map((member) => {
            const face = faceOf(member.slug);
            const working = rows.some((row) => row.slug === member.slug);
            return (
              <span
                key={member.slug}
                data-face={member.slug}
                data-chosen={phase === "chosen" && chosen.includes(member.slug) ? "" : undefined}
                className="kin-router-face"
              >
                <StatusFace
                  bot={{ shape: face?.shape ?? "sphere", color: face?.color ?? "gray", avatarImage: face?.avatarImage }}
                  status={working ? "working" : "idle"}
                  size={18}
                  badgeSilent
                />
              </span>
            );
          })}
        </span>
      )}
      {rows.length >= 2 ? (
        <ul className="kin-room-doing m-0 flex list-none flex-col gap-1.5 p-0">
          {rows.map((row) => {
            const face = faceOf(row.slug);
            return (
              <li key={row.key} className="flex min-w-0 items-center gap-2">
                <StatusFace
                  bot={{ shape: face?.shape ?? "sphere", color: face?.color ?? "gray", avatarImage: face?.avatarImage }}
                  status={row.state}
                  size={18}
                  badgeSilent
                />
                <span className="min-w-0 truncate text-[12px] text-muted">
                  {nameOf(row.slug)}
                  {row.joined ? " · joined" : ""} · {activityText(row, room.name)}
                </span>
                <span className="tabular ml-auto shrink-0 font-mono text-[11px] text-faint">
                  {elapsed(row.since, now)}
                </span>
              </li>
            );
          })}
        </ul>
      ) : toWhom && !atWork ? (
        <span className="kin-cmp-whom">{toWhom}</span>
      ) : (
        <span className="kin-room-doing min-w-0 flex-1 truncate text-[12px] text-muted">
          {presenceLine(
            room.members.map((member) => ({ slug: member.slug, name: member.name })),
            rows,
            room.name,
          )}
        </span>
      )}
      {toWhom && atWork && <span className="kin-cmp-whom">{toWhom}</span>}
      {onStop && (
        <button type="button" className="kin-stop" disabled={stopping} onClick={onStop} aria-label={t("chat.stop")}>
          <SquareIcon size={10} aria-hidden="true" className="kin-icon-solid" /> {t("chat.stop")}
        </button>
      )}
    </div>
  );
}
