// The small pieces the room panel, the channel and the discussion panel share.
import { Avatar } from "../Avatar";
import { FaceStack } from "./FaceStack";
import { useApp } from "../../store";

/** The faces of a discussion's participants, overlapping. */
export function Faces({
  slugs,
  size = 16,
  overlap = 5,
}: {
  slugs: readonly string[];
  size?: number;
  overlap?: number;
}) {
  const bots = useApp((s) => s.bots);
  return (
    <FaceStack
      overlap={overlap}
      ring={1.5}
      faces={slugs.slice(0, 4).map((slug) => {
        const bot = bots[slug];
        return {
          key: slug,
          face: (
            <Avatar
              shape={bot?.shape ?? "sphere"}
              color={bot?.color ?? "gray"}
              picture={bot?.avatarImage}
              size={size}
            />
          ),
        };
      })}
    />
  );
}

/** The user's own mark: their initial, as the frames draw "You". */
export function YouMark({ size = 24 }: { size?: number }) {
  const name = useApp((s) => s.settings?.userName ?? "");
  return (
    <span
      aria-hidden="true"
      className="grid shrink-0 place-items-center rounded-full bg-[var(--fill-2)] font-bold text-fg"
      style={{ width: size, height: size, fontSize: Math.round(size * 0.46) }}
    >
      {name.trim().charAt(0).toUpperCase() || "Y"}
    </span>
  );
}
