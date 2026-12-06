// fork: the @ picker of a room, in two sections: the bots "In #infra" and the ones "Not in #infra", which an @ adds to the
// room ("Adds to room"). The keys walk one list: the members first, then the others.
import { useMemo } from "react";
import { clsx } from "clsx";
import { Avatar } from "../Avatar";
import { useApp } from "../../store";
import { botTextColor } from "../../lib/character";
import { activityRows, memberStatus, type RoomMentionBot } from "../../lib/fork/roomDiscussions";
import type { MemberView } from "../../lib/rooms";

export type MentionSections = { inRoom: RoomMentionBot[]; outside: RoomMentionBot[]; all: RoomMentionBot[] };

export function RoomMentionMenu({
  id,
  roomId,
  roomName,
  members,
  sections,
  activeIndex,
  onPick,
  onHover,
}: {
  id: string;
  roomId: string;
  roomName: string;
  members: MemberView[];
  sections: MentionSections;
  activeIndex: number;
  onPick: (bot: RoomMentionBot) => void;
  onHover: (index: number) => void;
}) {
  const discussions = useApp((s) => s.rooms[roomId]?.discussions);
  const threads = useApp((s) => s.threads);
  const rows = useMemo(
    () => activityRows({ members, discussions: discussions ?? [], shells: threads }),
    [members, discussions, threads],
  );
  /** The second line of a member: what it is doing, or Ready. */
  const statusOf = (slug: string) => {
    const member = members.find((candidate) => candidate.slug === slug);
    return member ? memberStatus(member, rows, roomName).text : slug === "all" ? "Everyone in the room" : "";
  };
  const row = (bot: RoomMentionBot, index: number) => {
    const active = index === activeIndex;
    return (
      <div
        key={bot.slug}
        id={`${id}-opt-${index}`}
        role="option"
        aria-selected={active}
        aria-label={bot.outside ? `${bot.name}, adds to room` : bot.name}
        data-outside={bot.outside ? "" : undefined}
        onMouseEnter={() => onHover(index)}
        onMouseDown={(event) => {
          event.preventDefault();
          onPick(bot);
        }}
        className={clsx(
          "flex h-11 cursor-pointer select-none items-center gap-2.5 rounded-lg px-2.5",
          active && "bg-hover",
        )}
      >
        <Avatar shape={bot.shape} color={bot.color} picture={bot.avatarImage} size={26} />
        <span className="flex min-w-0 flex-1 flex-col gap-px">
          <span
            className="truncate font-display text-[13.5px] font-semibold"
            style={{ color: botTextColor(bot.color) }}
          >
            {bot.name}
          </span>
          <span className="truncate text-[12px] text-muted">
            {bot.outside ? bot.label || "Not in this room yet" : statusOf(bot.slug)}
          </span>
        </span>
        {bot.outside && (
          <span className="shrink-0 rounded-md bg-[var(--fill-2)] px-[7px] py-0.5 text-[11px] text-[var(--text-subtle)]">
            Adds to room
          </span>
        )}
        {active && (
          <kbd className="shrink-0 rounded border border-line px-[5px] py-px font-sans text-[10.5px] text-faint">↵</kbd>
        )}
      </div>
    );
  };
  return (
    <div
      id={id}
      role="listbox"
      aria-label="Bot suggestions"
      className="pop-in scroll-thin absolute bottom-full left-0 z-30 mb-2 max-h-[min(360px,50dvh)] w-[min(360px,100%)] overflow-y-auto rounded-xl border border-line bg-elevated p-1.5 shadow-[var(--shadow-pop)]"
    >
      {sections.all.length === 0 && (
        <div className="px-3 py-2 text-[13px] text-muted select-none" role="status">
          No Bots match
        </div>
      )}
      {sections.inRoom.length > 0 && <Label>In #{roomName}</Label>}
      {sections.inRoom.map((bot, index) => row(bot, index))}
      {sections.outside.length > 0 && <Label>Not in #{roomName}</Label>}
      {sections.outside.map((bot, index) => row(bot, sections.inRoom.length + index))}
      <div className="mt-1 px-2.5 py-1.5 text-[11px] text-faint">↑↓ move · ↵ pick · Esc close</div>
    </div>
  );
}

function Label({ children }: { children: React.ReactNode }) {
  return (
    <div role="presentation" className="px-2.5 pt-2 pb-1 text-[11px] font-semibold text-muted">
      {children}
    </div>
  );
}
