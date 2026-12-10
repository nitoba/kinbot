// A helper's face: a shape in the bot's colour (the variant shape the thread would have), in the mood of its state, with its
// badge. The engine's own badge says working, needs you, failed and no news; the card's own say done (a check that pops in
// once), waiting for the bot (a speech bubble) and stopped (a square, on a face resting in grey).
import { Avatar } from "../Avatar";
import { CheckIcon, MessageCircleIcon, SquareIcon, XIcon } from "../../icons";
import { faceOf, type HelperKind } from "../../lib/kinbot/helpers";
import type { FaceBadgeKind } from "../../lib/kinbot/faceBadge";
import type { AvatarMaterialName } from "../../../../shared/avatar-material.mts";

const BADGE: Partial<Record<HelperKind, FaceBadgeKind>> = {
  working: "working",
  retrying: "working",
  "needs-you": "waiting",
  silent: "stuck",
  failed: "failed",
};

export type FaceChipKind = "done" | "waits" | "stopped" | "failed";

const CHIP: Partial<Record<HelperKind, FaceChipKind>> = {
  done: "done",
  "waits-bot": "waits",
  waiting: "waits",
  stopped: "stopped",
  interrupted: "stopped",
};

const CHIP_ICON = { done: CheckIcon, waits: MessageCircleIcon, stopped: SquareIcon, failed: XIcon };

/** The card's own badge at a face's bottom corner, where the engine has none for the state. */
export function FaceChip({ kind, size }: { kind: FaceChipKind; size: number }) {
  const Icon = CHIP_ICON[kind];
  return (
    <span className="kin-hface-chip" data-chip={kind} aria-hidden="true">
      <Icon size={Math.max(8, Math.round(size * 0.3))} />
    </span>
  );
}

export function HelperFace({
  shape,
  color,
  material,
  kind,
  size,
  still = false,
  label,
}: {
  shape: string;
  color: string;
  material?: AvatarMaterialName;
  kind: HelperKind;
  size: number;
  /** The engine's own motion is off: a face in a crowd, or a finished one. */
  still?: boolean;
  /** The words for the face when it stands alone (a summary's faces); beside its name it is decoration. */
  label?: string;
}) {
  const resting = kind === "stopped" || kind === "interrupted";
  const chip = CHIP[kind];
  return (
    <span
      className="kin-hface"
      data-kind={kind}
      data-avatar-shape={shape}
      data-avatar-color={color}
      data-resting={resting ? "" : undefined}
      style={{ width: size, height: size }}
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      <Avatar
        shape={shape}
        color={color}
        material={material}
        size={size}
        state={faceOf(kind)}
        badge={BADGE[kind] ?? null}
        badgeSurface="elevated"
        badgeSilent
        still={still || kind === "done" || resting}
      />
      {chip ? <FaceChip kind={chip} size={size} /> : null}
    </span>
  );
}
