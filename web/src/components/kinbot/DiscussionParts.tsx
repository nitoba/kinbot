// The small pieces the room panel, the channel and the discussion panel share.
import { Avatar } from "../Avatar";
import { FaceStack } from "./FaceStack";
import { useApp } from "../../store";
import { usePerson } from "../../lib/kinbot/people/personStore";
import { KeyRoundIcon } from "../../icons";

/** The faces of a discussion's participants, overlapping. */
export function Faces({
  slugs,
  size = 16,
  overlap = 5,
  most = 4,
}: {
  slugs: readonly string[];
  size?: number;
  overlap?: number;
  /** How many are drawn. */
  most?: number;
}) {
  const bots = useApp((s) => s.bots);
  return (
    <FaceStack
      overlap={overlap}
      ring={1.5}
      faces={slugs.slice(0, most).map((slug) => {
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
  const own = useApp((s) => s.settings?.userName ?? "");
  const person = usePerson((s) => s.person?.name ?? ""); // someone invited has no settings: their account's name
  const name = own || person;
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
