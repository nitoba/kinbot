// The place an empty page is, instead of a void: a hill under a sky with the person's own bots on it (the language of board
// "39 · Entrar"), asleep when there is nothing to do, happy when all is done. It only draws, and says nothing to a screen reader:
// the words beside it do. Everything that moves is CSS (scene.css) and stops under reduced motion.
import { clsx } from "clsx";
import { useMemo, type CSSProperties, type ReactNode } from "react";
import { botTokens } from "../../lib/kinbot/botTokens";
import { isObjectShape } from "../../lib/objectAvatars";
import type { Bot } from "../../lib/types";
import { archivedInT3, useApp } from "../../store";
import { Avatar } from "../Avatar";

type Actor = Pick<Bot, "shape" | "color" | "material" | "avatarImage"> & { slug: string };
export type SceneMood = "happy" | "sleeping" | "idle";

/** Who stands there while there is no bot yet. */
const STRANGERS: Actor[] = [
  { slug: "a", shape: "sphere", color: "green" },
  { slug: "b", shape: "squircle", color: "blue" },
  { slug: "c", shape: "hex", color: "orange" },
];
/** Where each one stands, the first in the middle: how far from it and how big. The hill's curve says how high. */
const PLACES = {
  page: {
    radius: 1500,
    spots: [
      [0, 108],
      [-124, 76],
      [122, 72],
      [-216, 56],
      [212, 58],
    ],
  },
  card: {
    radius: 560,
    spots: [
      [0, 60],
      [-68, 44],
      [67, 42],
    ],
  },
} as const;
const STARS = Array.from({ length: 30 }, (_, index) => ({
  left: `${(index * 61.803 + 4) % 100}%`,
  top: `${5 + ((index * index * 3.7 + index * 11) % 62)}%`,
  animationDelay: `${-((index * 0.83) % 5)}s`,
  scale: index % 7 === 0 ? "1.5" : "1",
}));

/** The bots to draw: the main one first, then the others by name. */
export function useSceneBots(): Bot[] {
  const bots = useApp((state) => state.bots);
  const projects = useApp((state) => state.projects);
  return useMemo(
    () =>
      Object.values(bots)
        .filter((bot) => !bot.hidden && !archivedInT3(bot, projects))
        .toSorted((a, b) => Number(b.primary) - Number(a.primary) || a.name.localeCompare(b.name)),
    [bots, projects],
  );
}

/** A face with the board's soft eyes: closed asleep, smiling when happy. The engine's own are flat bars and slanted ones. */
export function SceneFace({ bot, mood, size }: { bot: Actor; mood: SceneMood; size: number }) {
  const drawn = !bot.avatarImage && !isObjectShape(bot.shape ?? "");
  return (
    <span className="kin-scene-face" data-feel={drawn ? mood : undefined} aria-hidden="true">
      <Avatar
        shape={bot.shape}
        color={bot.color}
        material={bot.material}
        picture={bot.avatarImage}
        size={size}
        state={drawn ? (mood === "sleeping" ? "sleeping" : "idle") : mood}
      />
      {drawn && mood !== "idle" && (
        <svg className="kin-scene-lids" viewBox="0 0 100 100">
          {mood === "sleeping" ? (
            <path d="M28 51 Q37 60 46 51 M54 51 Q63 60 72 51" />
          ) : (
            <path d="M28 54 Q37 42 46 54 M54 54 Q63 42 72 54" />
          )}
        </svg>
      )}
    </span>
  );
}

/** The picture itself. It fills the box it is put in, which must be `position: relative`. */
export function Scene({
  bots,
  mood,
  size = "page",
  guest,
  className,
}: {
  bots: readonly Actor[];
  mood: SceneMood;
  size?: "page" | "card";
  /** Someone else on the hill instead of the bots (Kinbot itself, while the app opens), 118 px wide. */
  guest?: ReactNode;
  className?: string;
}) {
  const { radius, spots } = PLACES[size];
  const crew = guest ? [] : (bots.length ? bots : STRANGERS).slice(0, spots.length);
  return (
    <div
      aria-hidden="true"
      data-feel={mood}
      data-size={size}
      className={clsx("kin-scene", className)}
      style={{ ...(crew[0] && botTokens(crew[0].color)), "--radius": `${radius}px` } as CSSProperties}
    >
      <div className="kin-scene-sky" />
      <div className="kin-scene-stars">
        {STARS.slice(0, size === "card" ? 14 : 30).map((star) => (
          <i key={star.left} style={star} />
        ))}
        {size === "page" && <b />}
      </div>
      <div className="kin-scene-orb" />
      <div className="kin-scene-hill" data-back="" />
      <div className="kin-scene-hill" />
      <div className="kin-scene-crew">
        {guest && <span className="kin-scene-guest">{guest}</span>}
        {crew.map((bot, index) => {
          const [x, wide] = spots[index]!;
          return (
            <span
              key={bot.slug}
              className="kin-scene-bot"
              style={
                {
                  ...botTokens(bot.color),
                  "--x": `${x}px`,
                  "--drop": `${Math.round((x * x) / (2 * radius) + wide * 0.07)}px`,
                  "--wide": `${wide}px`,
                  "--i": index,
                } as CSSProperties
              }
            >
              <span className="kin-scene-body">
                <SceneFace bot={bot} mood={mood} size={wide} />
              </span>
              {mood === "sleeping" && index < 2 && (
                <span className="kin-scene-z">
                  <i>z</i>
                  <i>z</i>
                  <i>z</i>
                </span>
              )}
            </span>
          );
        })}
      </div>
    </div>
  );
}

/** A whole page (or a pane) with nothing in it: the words and the one action over the scene. */
export function ScenePage({
  bots,
  mood,
  title,
  text,
  action,
  children,
  className,
  heading: Heading = "h2",
}: {
  bots: readonly Actor[];
  mood: SceneMood;
  title: ReactNode;
  text?: ReactNode;
  action?: ReactNode;
  /** More than words: a list of what the bots do meanwhile, ideas to start from. */
  children?: ReactNode;
  className?: string;
  heading?: "h1" | "h2";
}) {
  return (
    <div className={clsx("kin-scene-page", className)} data-full={children ? "" : undefined}>
      <Scene bots={bots} mood={mood} />
      <div role="status" className="kin-scene-words kf-enter">
        <Heading className="kin-scene-title">{title}</Heading>
        {text && <p className="kin-scene-text">{text}</p>}
        {action && <div className="kin-scene-action">{action}</div>}
        {children}
      </div>
    </div>
  );
}
