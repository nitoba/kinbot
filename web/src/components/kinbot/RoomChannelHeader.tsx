// The channel's header (frame 03 · Room): "# infra · channel" on the left, the members' faces with "2 bots" and a
// search button on the right, instead of a centred pill ("infra · Panel · 3 Bots"). The faces open the member list
// (Kinbot's `RoomMembers`, still the way to a member's thread); the panel toggle is for screens too narrow for the
// room panel beside the channel. The mode (Panel or Roundtable) is in the faces' tooltip.
import { ChevronLeftIcon, HashIcon, SearchIcon } from "../../icons";
import { botTextColor } from "../../lib/character";
import type { RoomView } from "../../lib/rooms";
import { openDialog } from "../../store";
import { Avatar } from "../Avatar";
import { IconButton } from "../ui";
import { RoomPanelToggle } from "./RoomWorkspace";
import { RoomContextMeter, type RoomMemberRow } from "./ContextMeter"; // #65
import { useMemberContexts } from "../../lib/kinbot/useChatContext";
import { RoomRouterMenu } from "./RoomRouterMenu";
import { t } from "../../lib/i18n";

export function RoomChannelHeader({
  room,
  note,
  needsYou,
  onBack,
  onMembers,
}: {
  room: Pick<RoomView, "id" | "name" | "members" | "settings">;
  /** "Offline", "Saved copy": what is wrong with what is on screen; nothing when it is live. */
  note: string | null;
  needsYou: number;
  onBack?: () => void;
  onMembers: () => void;
}) {
  const count = room.members.length;
  const contexts: RoomMemberRow[] = useMemberContexts(room.members);
  const mode = room.settings.mode === "panel" ? t("words.panel") : t("words.roundtable");
  return (
    <header
      data-room-header=""
      className="chat-header kin-room-head pointer-events-none absolute inset-x-0 top-0 z-10 flex h-[52px] items-center gap-2 bg-gradient-to-b from-[var(--bg-chat)] from-50% to-transparent px-4"
    >
      {onBack && (
        <IconButton onClick={onBack} className="chat-back pointer-events-auto -ml-2" aria-label={t("words.back")}>
          <ChevronLeftIcon size={24} />
        </IconButton>
      )}
      <h1 className="pointer-events-auto flex min-w-0 items-baseline gap-1.5 text-[14px] leading-5">
        <HashIcon size={15} aria-hidden="true" className="shrink-0 self-center text-muted" />
        <span className="truncate font-display font-semibold">{room.name}</span>
        <span className="shrink-0 text-[13px] text-muted">{t("channelHead.channel")}</span>
        {note && <span className="shrink-0 text-[12px] text-text-subtle">· {note}</span>}
      </h1>
      <div className="pointer-events-auto ml-auto flex shrink-0 items-center gap-2">
        <RoomRouterMenu room={room} />
        <button
          type="button"
          onClick={onMembers}
          title={t("channelHead.detailsTitle", { mode })}
          aria-label={t("channelHead.detailsLabel", { count, noun: count === 1 ? "bot" : "bots" })}
          className="kin-room-faces flex h-8 items-center gap-2 rounded-full pr-2.5 pl-1 text-[12.5px] text-muted hover:bg-hover hover:text-fg"
        >
          <span aria-hidden="true" className="inline-flex items-center">
            {room.members.slice(0, 4).map((member, index) => (
              <span
                key={member.slug}
                className="rounded-full"
                style={{
                  marginLeft: index === 0 ? 0 : -6,
                  boxShadow: "0 0 0 1.5px var(--bg-chat)",
                  color: botTextColor(member.color),
                }}
              >
                <Avatar shape={member.shape} color={member.color} picture={member.avatarImage} size={22} />
              </span>
            ))}
          </span>
          <span className="max-sm:hidden">
            {count} {count === 1 ? "bot" : "bots"}
          </span>
        </button>
        {contexts.length > 0 && <RoomContextMeter rows={contexts} />}
        <RoomPanelToggle count={needsYou} />
        <button
          type="button"
          aria-label={t("words.search")}
          title={t("words.search")}
          onClick={() => openDialog("search")}
          className="grid size-8 place-items-center rounded-full border border-line bg-chat/80 text-muted backdrop-blur hover:bg-hover hover:text-fg"
        >
          <SearchIcon size={15} aria-hidden="true" />
        </button>
      </div>
    </header>
  );
}
