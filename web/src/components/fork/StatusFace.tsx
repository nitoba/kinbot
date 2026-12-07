// fork: a bot's face for a surface that knows the bot's status but not its thread (Home, Needs you, All chats, Work,
// the bot map, a room's members). It picks the character's state from the status, earns the one-shot cheer when its
// thread's run completes, and wears the status badge. A surface that has a thread uses ActivityAvatar instead; both draw the same
// badge from the same state.
import type { ComponentProps } from "react";
import { type FaceStatus, PAUSED_STATE, badgeForState, stateOfStatus } from "../../lib/fork/faceBadge";
import { usePausedFace } from "../../lib/fork/spendHooks";
import { CHEER_MS } from "../../lib/avatarActivity";
import { useFinishCheer } from "../../lib/fork/faceMotion";
import { Avatar } from "../Avatar";

type FaceLook = {
  shape: string;
  color: string;
  avatarImage?: string | null;
  material?: ComponentProps<typeof Avatar>["material"];
};

export function StatusFace({
  bot,
  status,
  size,
  badge = true,
  cheerMs = CHEER_MS,
  threadId,
  ...rest
}: Omit<ComponentProps<typeof Avatar>, "shape" | "color" | "picture" | "material" | "state" | "badge" | "size"> & {
  bot: FaceLook;
  status: FaceStatus;
  size: number;
  /** Wear the status badge (default), or only act the status out. */
  badge?: boolean;
  /** How long the finish cheer lasts; the default is the one every other face uses. */
  cheerMs?: number;
  /** The thread whose run the status follows: only a run it says completed earns the cheer. */
  threadId?: string | null;
}) {
  const cheer = useFinishCheer(status, threadId, cheerMs);
  // A bot the budget has stopped rests with a "Paused by budget" badge, whatever its status says.
  const paused = usePausedFace(threadId);
  const state = paused ? PAUSED_STATE : (cheer ?? stateOfStatus(status));
  return (
    <Avatar
      {...rest}
      shape={bot.shape}
      color={bot.color}
      material={bot.material}
      picture={bot.avatarImage}
      size={size}
      state={state}
      badge={badge ? (paused ? "paused" : badgeForState(stateOfStatus(status))) : undefined}
      badgeLabel={paused?.label}
    />
  );
}
