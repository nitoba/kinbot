// a room with no messages yet: what it is for and three ways to start (the "New room, first time" frame).
import { HashIcon } from "../../icons";
import { openDialog, useApp } from "../../store";
import { fillRoomComposer } from "../../lib/kinbot/composerFill";
import { outsideBots } from "../../lib/kinbot/roomDiscussions";
import type { RoomView } from "../../lib/rooms";

export function RoomWelcome({ room }: { room: Pick<RoomView, "id" | "name" | "description" | "members"> }) {
  const bots = useApp((s) => s.bots);
  const first = room.members[0];
  const others = outsideBots(
    Object.values(bots),
    room.members.map((member) => member.slug),
  ).slice(0, 2);
  const edit = () => openDialog({ kind: "room", id: room.id });
  const starters: { key: string; title: string; hint: string; run: () => void }[] = [
    ...(first
      ? [
          {
            key: "ask",
            title: `@${first.name} when should I plant tomatoes?`,
            hint: "Ask a bot in the channel",
            run: () => fillRoomComposer(room.id, `@${first.name} `),
          },
        ]
      : []),
    ...(others.length > 0
      ? [
          {
            key: "add",
            title: `Add ${others.map((bot) => bot.name).join(" or ")}`,
            hint: "Bring more bots into this room",
            run: edit,
          },
        ]
      : []),
    ...(room.description.trim()
      ? []
      : [{ key: "topic", title: "Set the room topic", hint: "Helps bots stay on subject", run: edit }]),
  ];
  return (
    <div
      data-room-welcome=""
      className="mx-auto flex w-full max-w-[520px] flex-col items-center gap-3.5 py-10 text-center"
    >
      <span
        className="grid size-[72px] place-items-center rounded-[22px] bg-[var(--fill-2)] text-muted"
        aria-hidden="true"
      >
        <HashIcon size={32} />
      </span>
      <h2 className="font-display text-[24px] leading-8 font-semibold">Welcome to #{room.name}</h2>
      <p className="max-w-[460px] text-[13.5px] leading-[20px] text-muted">
        Bots in a room read every message and answer in the channel. Call one with @, or add more bots for a shared
        topic.
      </p>
      <div className="mt-2 flex w-full flex-col gap-2 text-left">
        {starters.map((starter) => (
          <button
            key={starter.key}
            type="button"
            onClick={starter.run}
            className="flex flex-col gap-0.5 rounded-xl border border-line px-3.5 py-3 text-left hover:bg-hover focus-visible:outline-2 focus-visible:outline-[var(--focus)]"
          >
            <span className="text-[13px] font-medium">{starter.title}</span>
            <span className="text-[12px] text-muted">{starter.hint}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
