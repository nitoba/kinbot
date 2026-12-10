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

/** The five, left to right, with where each stands on the hill (percent of the width) and how high (px), and its size. */
const CREW = [
  { shape: "hex", color: "orange", left: 26, lift: 22, size: 72 },
  { shape: "squircle", color: "blue", left: 39, lift: 30, size: 76 },
  { shape: "sphere", color: "green", left: 52, lift: 30, size: 92 },
  { shape: "drop", color: "magenta", left: 69, lift: 18, size: 76 },
  { shape: "tablet", color: "violet", left: 83, lift: 0, size: 74 },
] as const;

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
      <div className="acc-sky" aria-hidden="true" />
      <div className="acc-stars" aria-hidden="true">
        {STARS.map((star, index) => (
          <i key={index} style={{ left: `${star.left}%`, top: `${star.top}%`, animationDelay: `${star.delay}s` }} />
        ))}
      </div>
      <div className="acc-sun" aria-hidden="true" />
      <div className="acc-hill" aria-hidden="true" />
      <div
        className="acc-crew"
        role="img"
        aria-label={t("account.stage.label")}
        data-reaction={reaction ? `${reaction.kind}-${reaction.seq % 2}` : undefined}
      >
        <span className="acc-pal acc-pal-kinbot" style={{ left: "5%", bottom: -6 }}>
          <KinbotMark size={104} mood={kinbot} state="ok" follow />
        </span>
        {CREW.map((bot, index) => {
          const up = day || awakeFace(index, awake);
          const state: AvatarState = day ? "happy" : up ? "idle" : "sleeping";
          return (
            <span
              key={bot.shape}
              className="acc-pal"
              data-up={up || undefined}
              style={{ left: `${bot.left}%`, bottom: bot.lift, "--i": index } as CSSProperties}
            >
              <Avatar shape={bot.shape} color={bot.color} size={bot.size} state={state} glow />
            </span>
          );
        })}
        {bubble && !day && (
          <div className="acc-say" key={bubble.title} role="status">
            <b>{bubble.title}</b>
            {bubble.sub && <span>{bubble.sub}</span>}
          </div>
        )}
      </div>
      {children}
    </div>
  );
}
