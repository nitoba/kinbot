// What a bot's face says about its status (Guide · Characters, S8lw1G). One table turns the avatar's own state
// into the small badge at the face's bottom-right, so the badge and the character can never disagree: working "…",
// waiting for you (amber hand), asleep (moon), failed (red ×). Sizes follow the guide's size row: nothing below 16 px,
// a plain coloured chip at 16-23 px, the glyph from 24 px; the glow starts at 24 px too.
import type { AvatarState } from "../character";
import { t } from "../i18n.ts";
import { BUSY_STATES } from "../avatarActivity";

export type FaceBadgeKind = "working" | "waiting" | "sleeping" | "failed" | "paused" | "stuck" | "offline"; // Paused by a spending cap; stuck by the watchdog (#57)

export const FACE_BADGE_LABEL: Record<FaceBadgeKind, string> = {
  get working() {
    return t("fb.working");
  },
  get waiting() {
    return t("fb.waiting");
  },
  get sleeping() {
    return t("fb.sleeping");
  },
  get failed() {
    return t("fb.failed");
  },
  get paused() {
    return t("fb.paused");
  },
  get stuck() {
    return t("fb.stuck");
  },
  get offline() {
    return t("fb.offline");
  },
};

/** A face this small has no room for a badge. */
export const BADGE_MIN_SIZE = 16;
/** Below this the chip is a plain coloured dot: a glyph would be noise. */
export const BADGE_GLYPH_MIN = 11;
/** No glow, and no inner shading, on faces smaller than this. */
export const GLOW_MIN_SIZE = 24;

// The user's own typing or a sleeper opening its eyes are not "working".
const NOT_WORK = new Set<AvatarState>(["listening", "waking"]);
const OF_STATE: Partial<Record<AvatarState, FaceBadgeKind>> = {
  waiting: "waiting",
  notifying: "waiting",
  failed: "failed",
  alerting: "failed",
  sleeping: "sleeping",
};

/** The badge a face in this state wears, or null when it wears none. */
export function badgeForState(state: AvatarState | null | undefined): FaceBadgeKind | null {
  if (!state) return null;
  if (state === STUCK_STATE) return "stuck";
  return OF_STATE[state] ?? (BUSY_STATES.has(state) && !NOT_WORK.has(state) ? "working" : null);
}

/**
 * The mood a bot wears while its cap has stopped it: drowsy, the existing "resting" pose of shared/avatar-config.json (it is not
 * asleep, and not failed). `sleeping` is kept for a bot that was quiet; this one is held, and says why in its badge.
 */
export const PAUSED_STATE: AvatarState = "drowsy";

/**
 * The mood a bot wears while the watchdog says its run may be stuck (#57): `confused`, the engine's own pose for "this is
 * not going anywhere", with an amber "May be stuck" chip. It is not `failed`: nothing has failed yet, and the person may
 * be able to wait it out.
 */
export const STUCK_STATE: AvatarState = "confused";

/** The chip's diameter in px for a face of this size; 0 when there is no room. */
export function badgeDiameter(size: number) {
  if (!(size >= BADGE_MIN_SIZE)) return 0;
  return Math.min(22, Math.max(9, Math.round(size * 0.44)));
}

/** A bot's status in the words every list already uses, as the face state it wears. */
export type FaceStatus = "working" | "waiting" | "sleeping" | "failed" | "idle" | "stuck";

export const stateOfStatus = (status: FaceStatus): AvatarState => (status === "stuck" ? STUCK_STATE : status);

/** A BotStatus or a chat row's state, folded to what a face can show. */
export function faceStatusOf(status: string | null | undefined): FaceStatus {
  switch (status) {
    case "working":
    case "running":
    case "starting":
    case "queued":
    case "preparing":
    case "pending":
      return "working";
    case "waiting":
    case "approval":
    case "question":
      return "waiting";
    case "failed":
    case "error":
      return "failed";
    case "sleeping":
      return "sleeping";
    default:
      return "idle";
  }
}
