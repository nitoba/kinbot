// A helper's face: a shape in the bot's colour (the variant shape the thread would have), in the mood of its state, with its
// badge. The engine's own badge says working, needs you, failed and no news; a finished helper wears a green check that
// pops in once. A stopped or finished-off helper rests in grey.
import { Avatar } from "../Avatar";
import { CheckIcon } from "../../icons";
import { faceOf, type HelperKind } from "../../lib/kinbot/helpers";
import type { FaceBadgeKind } from "../../lib/kinbot/faceBadge";
import type { AvatarMaterialName } from "../../../../shared/avatar-material.mts";

const BADGE: Partial<Record<HelperKind, FaceBadgeKind>> = {
  working: "working",
  retrying: "working",
  "waits-bot": "working",
  waiting: "working",
  "needs-you": "waiting",
  silent: "stuck",
  failed: "failed",
};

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
  return (
    <span
      className="kin-hface"
      data-kind={kind}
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
      {kind === "done" && (
        <span className="kin-hface-done" key="done">
          <CheckIcon size={Math.max(8, Math.round(size * 0.3))} />
        </span>
      )}
    </span>
  );
}
