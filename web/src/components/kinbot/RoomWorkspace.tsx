// a room as three columns: its panel (members and discussions), the channel, and the open discussion. The channel
// is Kinbot's own RoomView; this wraps it. Opening a discussion's own link (`?room=<discussion>`, what a push notification
// carries) lands on the channel with that discussion open.
import { useEffect, useState } from "react";
import { MessagesSquareIcon } from "../../icons";
import { selectRoom, useApp } from "../../store";
import {
  openDiscussionPanel,
  setRoomPanelShown,
  useOpenDiscussion,
  useRoomPanelShown,
} from "../../lib/kinbot/discussionPanel";
import { RoomView } from "../RoomView";
import { besideClosed, useFocusView } from "../../lib/kinbot/focusView";
import { PANEL_LEAVE_MS, usePresence } from "../../lib/kinbot/presence";
import { Spinner } from "../ui";
import { DiscussionPanel } from "./DiscussionPanel";
import { HelperPanelHost } from "./HelperPanelHost";
import { RoomPanel } from "./RoomPanel";
import { t } from "../../lib/i18n";

export function RoomWorkspace({ roomId, onBack }: { roomId: string; onBack?: () => void }) {
  const room = useApp((s) => (s.roomView?.id === roomId ? s.roomView : null));
  const open = useOpenDiscussion(roomId);
  const shown = useRoomPanelShown();
  const parentId = room?.parentId ?? null;
  // The discussion panel slides in and out: it stays mounted for the length of its leave, on the discussion it showed.
  const { mounted: panelMounted, leaving: panelLeaving } = usePresence(!!open, PANEL_LEAVE_MS);
  const [held, setHeld] = useState(open);
  if (open && open !== held) setHeld(open);
  useEffect(() => {
    if (!parentId) return;
    openDiscussionPanel(parentId, roomId);
    selectRoom(parentId);
  }, [parentId, roomId]);
  const focus = useFocusView();
  useEffect(() => {
    if (!open) besideClosed();
  }, [open]);
  // (beta) On a phone a room with a project folder is its topics first, and closing one comes back to them.
  const topicsFirst = room?.folder && !parentId ? roomId : null;
  useEffect(() => {
    if (!topicsFirst || open || !window.matchMedia("(max-width: 760px)").matches) return;
    setRoomPanelShown(true);
    return () => setRoomPanelShown(false);
  }, [topicsFirst, open]);
  if (parentId) {
    return (
      <div className="grid min-w-0 flex-1 place-items-center bg-chat">
        <Spinner size={18} />
      </div>
    );
  }
  return (
    <div
      className="kin-room-workspace"
      data-discussion-open={open ? "" : undefined}
      data-panel-open={shown ? "" : undefined}
      data-folder={room?.folder ? "" : undefined}
      data-topic-whole={room?.folder || focus === "whole" ? "" : undefined}
    >
      {room && <RoomPanel room={room} onBack={topicsFirst ? onBack : undefined} />}
      {room && shown && (
        <button
          type="button"
          className="kin-room-scrim"
          aria-label={t("workspace.closePanel")}
          onClick={() => setRoomPanelShown(false)}
        />
      )}
      <div className="kin-room-channel">
        <RoomView roomId={roomId} onBack={onBack} topicBeside={!!open && !room?.folder} />
      </div>
      {room && panelMounted && (open ?? held) && (
        <DiscussionPanel channel={room} discussionId={(open ?? held)!} leaving={panelLeaving} />
      )}
      {room && <HelperPanelHost scope={{ kind: "room", roomId }} />}
    </div>
  );
}

/** The header's way to the room panel (`RoomChannelHeader` places it) where it does not fit beside the channel. */
export function RoomPanelToggle({ count }: { count: number }) {
  const shown = useRoomPanelShown();
  return (
    <button
      type="button"
      className="kin-room-panel-toggle pointer-events-auto relative grid size-8 place-items-center rounded-full border border-line bg-chat/80 text-muted backdrop-blur hover:bg-hover"
      aria-label={count > 0 ? t("workspace.waiting", { count }) : t("workspace.members")}
      title={t("workspace.members")}
      onClick={() => setRoomPanelShown(!shown)}
    >
      <MessagesSquareIcon size={15} aria-hidden="true" />
      {count > 0 && (
        <span className="absolute -top-0.5 -right-0.5 size-2.5 rounded-full bg-[var(--warn)]" aria-hidden="true" />
      )}
    </button>
  );
}
