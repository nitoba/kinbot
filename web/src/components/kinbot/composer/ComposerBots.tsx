// The bot behind the composer. It isn't there at rest; it rises from behind the top-left edge when someone writes, dictates
// or brings a file, and while it works, and it hops when a message leaves. In a room it is the bot that will answer, or up
// to three of them. It is the app's own face, so it blinks, looks and works as it does everywhere else.
import { useEffect, useRef, useSyncExternalStore, type CSSProperties } from "react";
import { botTokens } from "../../../lib/kinbot/botTokens";
import { pageWindow } from "../../../lib/kinbot/pageUnits";
import { usePresence } from "../../../lib/kinbot/presence";
import { usePausedFace } from "../../../lib/kinbot/spendHooks";
import { reducedMotion } from "../../../lib/kinbot/faceMotion";
import type { AvatarState } from "../../../lib/character";
import type { ComposerLife } from "../../../lib/kinbot/useComposerLife";
import { Avatar } from "../../Avatar";

export type ComposerFace = {
  slug: string;
  shape?: string;
  color?: string;
  avatarImage?: string | null;
};

const LEAVE_MS = 320;
export const MAX_FACES = 3;
/** Under this width, in the page's own pixels, the third face takes the room of the words beside them. */
const NARROW = 290;
/** Read as the window or the page's zoom changes and not as the composer is drawn: asking for the zoom styles the whole page. */
let narrow = false;
const onResize = (told: () => void) => {
  const read = () => {
    narrow = pageWindow().width < NARROW;
    told();
  };
  read();
  window.addEventListener("resize", read);
  const zoomed = typeof ResizeObserver === "function" ? new ResizeObserver(read) : null;
  zoomed?.observe(document.documentElement);
  return () => {
    window.removeEventListener("resize", read);
    zoomed?.disconnect();
  };
};

function Face({
  face,
  index,
  state,
  gaze,
}: {
  face: ComposerFace;
  index: number;
  state: AvatarState;
  gaze: ComposerLife["gaze"];
}) {
  // Paused, it is asleep here too, whatever is being written; what it still finishes is work, and isn't paused yet.
  const paused = usePausedFace(null, face.slug);
  return (
    <span className="kin-cmp-peek-face" style={{ ...botTokens(face.color), "--i": index } as CSSProperties}>
      <span className="kin-cmp-peek-body">
        <Avatar
          shape={face.shape}
          color={face.color}
          picture={face.avatarImage}
          size={54}
          state={paused?.state ?? state}
          gaze={gaze}
        />
      </span>
    </span>
  );
}

export function ComposerBots({
  faces,
  life,
  dictating,
  working,
}: {
  faces: readonly ComposerFace[];
  life: ComposerLife;
  dictating: boolean;
  working: boolean;
}) {
  const { mounted, leaving } = usePresence(life.up && faces.length > 0, LEAVE_MS);
  const most = useSyncExternalStore(
    onResize,
    () => (narrow ? 2 : MAX_FACES),
    () => MAX_FACES,
  );
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!life.hops || reducedMotion()) return;
    for (const body of box.current?.querySelectorAll<HTMLElement>(".kin-cmp-peek-body") ?? []) {
      body.animate?.(
        [
          { transform: "none" },
          { transform: "translateY(12px) scale(1.1, 0.86)", offset: 0.22 },
          { transform: "translateY(-27px) scale(0.94, 1.08)", offset: 0.54 },
          { transform: "translateY(3px) scale(1.05, 0.95)", offset: 0.82 },
          { transform: "none" },
        ],
        { duration: 620, easing: "cubic-bezier(.3,.8,.3,1)" },
      );
    }
  }, [life.hops]);
  if (!mounted || !faces.length) return null;
  const state: AvatarState = life.dropping
    ? "excited"
    : dictating
      ? "listening"
      : life.tab === "waiting"
        ? "waiting"
        : working
          ? "working"
          : life.hopping
            ? "happy"
            : "idle";
  return (
    <div
      ref={box}
      aria-hidden="true"
      className="kin-cmp-peek"
      data-leaving={leaving ? "" : undefined}
      data-count={Math.min(faces.length, most)}
    >
      {faces.slice(0, most).map((face, index) => (
        <Face key={face.slug} face={face} index={index} state={state} gaze={life.gaze} />
      ))}
    </div>
  );
}
