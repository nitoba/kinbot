// a room with no messages yet: what it is for and three ways to start (the "New room, first time" frame).
import type { CSSProperties } from "react";
import { ArrowUpRightIcon, AtSignIcon, HashIcon, UserPlusIcon, type IconComponent } from "../../icons";
import { openDialog, useApp } from "../../store";
import { fillRoomComposer } from "../../lib/kinbot/composerFill";
import { outsideBots } from "../../lib/kinbot/roomDiscussions";
import type { RoomView } from "../../lib/rooms";
import { t } from "../../lib/i18n";
import { Avatar } from "../Avatar";
import { Card, Tile } from "./finish";

const STARTER_ICONS: Record<string, IconComponent> = { ask: AtSignIcon, add: UserPlusIcon, topic: HashIcon };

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
            title: t("welcome.tomatoes", { name: first.name }),
            hint: t("welcome.askBot"),
            run: () => fillRoomComposer(room.id, `@${first.name} `),
          },
        ]
      : []),
    ...(others.length > 0
      ? [
          {
            key: "add",
            title: t("welcome.add", { names: others.map((bot) => bot.name).join(t("welcome.or")) }),
            hint: t("welcome.bring"),
            run: edit,
          },
        ]
      : []),
    ...(room.description.trim()
      ? []
      : [{ key: "topic", title: t("welcome.topic"), hint: t("welcome.topicHint"), run: edit }]),
  ];
  return (
    <div
      data-room-welcome=""
      className="kin-chat-state mx-auto flex w-full max-w-[560px] flex-col items-center text-center"
    >
      {/* Who is in it, side by side in their own light */}
      <div className="kin-room-crew" aria-hidden="true">
        {room.members.slice(0, 5).map((member, index) => (
          <span key={member.slug} style={{ "--i": index } as CSSProperties}>
            <Avatar shape={member.shape} color={member.color} picture={member.avatarImage} size={72} state="happy" />
          </span>
        ))}
      </div>
      <h2 className="font-display mt-6 text-[28px] leading-9 font-semibold tracking-[-0.015em] text-balance">
        {t("welcome.welcome", { name: room.name })}
      </h2>
      <p className="mt-1.5 max-w-[460px] text-[14px] leading-[22px] text-balance text-muted">{t("welcome.text")}</p>
      <div className="mt-7 flex w-full flex-col gap-2.5 text-left">
        {starters.map((starter, index) => {
          const Icon = STARTER_ICONS[starter.key] ?? HashIcon;
          return (
            <div key={starter.key} className="kin-starter" style={{ "--kin-step-i": index } as CSSProperties}>
              <Card onClick={starter.run} className="flex w-full items-center gap-3.5 p-3.5">
                <Tile>
                  <Icon size={18} aria-hidden="true" />
                </Tile>
                <span className="min-w-0 flex-1">
                  <span className="block text-[14px] leading-5 font-medium">{starter.title}</span>
                  <span className="block text-[12.5px] leading-[18px] text-muted">{starter.hint}</span>
                </span>
                <ArrowUpRightIcon size={15} aria-hidden="true" className="kin-starter-go" />
              </Card>
            </div>
          );
        })}
      </div>
    </div>
  );
}
