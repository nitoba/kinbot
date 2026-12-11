// The small pieces the room panel, the channel and the discussion panel share.
import { Avatar } from "../Avatar";
import { useApp } from "../../store";
import { KeyRoundIcon } from "../../icons";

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
    <span className="inline-flex shrink-0 items-center" aria-hidden="true">
      {slugs.slice(0, 4).map((slug, index) => {
        const bot = bots[slug];
        return (
          <span
            key={slug}
            className="rounded-full"
            style={{ marginLeft: index === 0 ? 0 : -overlap, boxShadow: "0 0 0 1.5px var(--bg-chat)" }}
          >
            <Avatar
              shape={bot?.shape ?? "sphere"}
              color={bot?.color ?? "gray"}
              picture={bot?.avatarImage}
              size={size}
            />
          </span>
        );
      })}
    </span>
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

/** The mark of one of the user's programs, where a message came in with an access key. */
export function KeyMark({ size = 24 }: { size?: number }) {
  return (
    <span
      aria-hidden="true"
      className="grid shrink-0 place-items-center rounded-full bg-[var(--fill-2)] text-fg"
      style={{ width: size, height: size }}
    >
      <KeyRoundIcon size={size / 2} />
    </span>
  );
}
