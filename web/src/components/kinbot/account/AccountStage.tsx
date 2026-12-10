// The night scene behind the sign-in (board "39 · Entrar"): a starry sky, a green hill and Kinbot with the five bots on it, asleep
// until someone types. The scene only draws what its props say (who is awake, Kinbot's mood, what he says, whether it is day);
// the screens in front decide. Everything that moves is CSS keyed on `data-*` (account.css) and stops under reduced motion;
// the faces still change.
import type { CSSProperties, ReactNode } from "react";
import type { AvatarState } from "../../../lib/character";
import type { KinbotMood } from "../../../lib/kinbot/kinbotMood";
import { t } from "../../../lib/i18n";
import { Avatar } from "../../Avatar";
import { KinbotMark } from "../KinbotMark";

/** The five, left to right. Where each stands on the hill and how big it is are account.css's (`data-pal`). */
const CREW = [
  { shape: "hex", color: "orange" },
  { shape: "squircle", color: "blue" },
  { shape: "sphere", color: "green" },
  { shape: "drop", color: "magenta" },
  { shape: "tablet", color: "violet" },
] as const;
/** The size the faces are drawn for; the stylesheet stretches them to the window. */
const DRAWN = 120;

export type StageBubble = { title: string; sub?: string };
export type StageProps = {
  /** How many of the five are awake, in the order they wake: the middle one first. */
  awake: number;
  kinbot: KinbotMood;
  bubble: StageBubble | null;
  /** The sun is up: the sky turns green and everybody is happy. */
  day?: boolean;
  /** A reaction that plays once on all of them, and a number that restarts it. */
  reaction?: { kind: "no" | "joy"; seq: number } | null;
  /** The card, in front. */
  children: ReactNode;
};

/** Who wakes first: the middle, then the ones beside it. */
const WAKE_ORDER = [2, 1, 3, 0, 4] as const;
export const awakeFace = (index: number, awake: number): boolean => WAKE_ORDER.indexOf(index as 0) < awake;

const STARS = Array.from({ length: 34 }, (_, index) => ({
  left: (index * 61.803) % 100,
  top: (index * index * 3.7 + index * 11) % 60,
  delay: -((index * 0.43) % 3),
}));

export function AccountStage({ awake, kinbot, bubble, day = false, reaction, children }: StageProps) {
  return (
    <div className="acc-stage" data-day={day || undefined}>
      <div className="acc-scene">
        <div className="acc-sky" aria-hidden="true" />
        <div className="acc-stars" aria-hidden="true">
          {STARS.map((star, index) => (
            <i key={index} style={{ left: `${star.left}%`, top: `${star.top}%`, animationDelay: `${star.delay}s` }} />
          ))}
        </div>
        <div className="acc-sun" aria-hidden="true" />
        <div className="acc-hill" aria-hidden="true" />
        <div className="acc-crew" data-reaction={reaction ? `${reaction.kind}-${reaction.seq % 2}` : undefined}>
          <div role="img" aria-label={t("account.stage.label")}>
            <span className="acc-pal" data-pal="kinbot">
              <KinbotMark size={DRAWN} mood={kinbot} state="ok" follow />
            </span>
            {CREW.map((bot, index) => {
              const up = day || awakeFace(index, awake);
              const state: AvatarState = day ? "happy" : up ? "idle" : "sleeping";
              return (
                <span
                  key={bot.shape}
                  className="acc-pal"
                  data-pal={bot.shape}
                  data-up={up || undefined}
                  style={{ "--i": index } as CSSProperties}
                >
                  <Avatar shape={bot.shape} color={bot.color} size={DRAWN} state={state} glow />
                  {/* Asleep: the engine's closed eyes are flat bars, and the board's are soft curves. */}
                  {!up && (
                    <svg className="acc-lids" viewBox="0 0 100 100" aria-hidden="true">
                      <path d="M29 50 Q37.5 58 46 50 M54 50 Q62.5 58 71 50" />
                    </svg>
                  )}
                </span>
              );
            })}
          </div>
          {bubble && !day && (
            <div className="acc-say" key={bubble.title} role="status">
              <b>{bubble.title}</b>
              {bubble.sub && <span>{bubble.sub}</span>}
            </div>
          )}
        </div>
      </div>
      {children}
    </div>
  );
}
