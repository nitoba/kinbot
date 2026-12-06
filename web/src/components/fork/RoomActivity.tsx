// fork: the strip on top of the composer: who is at work and on what, with how long. With two or more bots at work
// it is a row each (so a bot in a discussion and one in the channel are both seen); otherwise one sentence.
import { useMemo } from "react";
import { StatusFace } from "./StatusFace";
import { useApp } from "../../store";
import { activityRows, activityText, elapsed, presenceLine } from "../../lib/fork/roomDiscussions";
import type { RoomView } from "../../lib/rooms";
import { useNow } from "./useNeedsYou";

export function RoomActivity({ room }: { room: Pick<RoomView, "id" | "name" | "members"> }) {
  const summary = useApp((s) => s.rooms[room.id]);
  const threads = useApp((s) => s.threads);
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
  const faceOf = (slug: string) => bots[slug] ?? room.members.find((member) => member.slug === slug);
  const nameOf = (slug: string) =>
    room.members.find((member) => member.slug === slug)?.name ?? bots[slug]?.name ?? slug;
  return (
    <div data-room-activity="" className="kin-room-activity" role="status">
      {rows.length >= 2 ? (
        <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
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
      ) : (
        <span className="truncate text-[12px] text-muted">
          {presenceLine(
            room.members.map((member) => ({ slug: member.slug, name: member.name })),
            rows,
            room.name,
          )}
        </span>
      )}
    </div>
  );
}
