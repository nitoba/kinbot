// The onboarding's stage ("09 · Onboarding"): Kinbot's mark on the left hosting the setup, its speech bubble beside it,
// and five bots on a faint floor that watch and react. What each face wears now comes from the crew reducer
// (lib/kinbot/crewReactions.ts); this draws it. Only Kinbot speaks, one line at a time. Moving parts are CSS keyed on
// `data-motion` (onboarding.css) and all of them stop under reduced motion; the moods still change.
import { t } from "../../lib/i18n";
import type { CSSProperties } from "react";
import { clsx } from "clsx";
import type { MarkState } from "../../lib/kinbot/markState";
import { CREW_SIZE, LEAD, type CrewView } from "../../lib/kinbot/crewReactions";
import { lampFor } from "../../lib/kinbot/kinbotMood";
import { Avatar } from "../Avatar";
import { KinbotMark } from "./KinbotMark";

/** The five who watch, left to right: hexagon, squircle, sphere (the lead), drop and tablet. */
const BOTS = [
  { shape: "hex", color: "orange" },
  { shape: "squircle", color: "blue" },
  { shape: "sphere", color: "green" },
  { shape: "drop", color: "magenta" },
  { shape: "tablet", color: "violet" },
] as const;

/** A bot the person made, who takes the lead's place on the last step. */
export type NewcomerLook = { name: string; shape: string; color: string; material?: string; picture?: string | null };

const SIZES = {
  desktop: { host: 128, lead: 74, other: 60 },
  phone: { host: 64, lead: 38, other: 32 },
  party: { host: 168, lead: 70, other: 68 },
  partyPhone: { host: 104, lead: 46, other: 44 },
} as const;

/** The last step's paper: left and top in percent of the stage, the turn it rests at and its colour. */
const PAPER = [
  [4, 44, 12, "#00c972"],
  [13, 14, -28, "#ffb224"],
  [18, 38, 34, "#9b6bff"],
  [27, 2, -28, "#ff3f9e"],
  [34, 22, 22, "#3b8cff"],
  [53, -6, -42, "#12b5a5"],
  [66, 26, 30, "#ff6700"],
  [71, 4, -20, "#3b8cff"],
  [84, 18, -20, "#9b6bff"],
  [91, 52, 24, "#ff6700"],
  [97, 20, -36, "#ffb224"],
] as const;

/** Bits of paper around the crew: they drop in once and stay. Decoration; reduced motion draws them in place. */
function Confetti() {
  return (
    <span className="kin-ob-confetti" aria-hidden="true">
      {PAPER.map(([left, top, turn, color], index) => (
        <i
          key={index}
          style={
            {
              "--i": index,
              "--turn": `${turn}deg`,
              left: `${left}%`,
              top: `${top}%`,
              background: color,
            } as CSSProperties
          }
        />
      ))}
    </span>
  );
}

export function OnboardingCrew({
  view,
  lamp,
  newcomer,
  narrow,
  party = false,
}: {
  view: CrewView;
  /** The link's own state: the bulb keeps telling the truth under any mood. */
  lamp: MarkState;
  newcomer?: NewcomerLook | null;
  narrow: boolean;
  /** The last step: Kinbot in the middle, the bots on both sides and paper all around. */
  party?: boolean;
}) {
  const size = SIZES[party ? (narrow ? "partyPhone" : "party") : narrow ? "phone" : "desktop"];
  return (
    <div
      className="kin-crew"
      data-narrow={narrow || undefined}
      data-newcomer={newcomer ? "" : undefined}
      data-party={party || undefined}
      data-motion={view.motion ?? undefined}
      data-reacting={view.reacting ?? undefined}
    >
      {party && <Confetti />}
      <div className="kin-crew-host" key={`host-${view.motion === "hop" || view.motion === "wave" ? view.seq : ""}`}>
        <KinbotMark size={size.host} mood={view.host} state={lampFor(view.host, lamp)} follow />
      </div>
      <div className="kin-crew-bubble" role="status" aria-live="polite">
        <span key={view.bubble.title} className="kin-swap kin-crew-line">
          <b>{view.bubble.title}</b>
          {view.bubble.sub && <span>{view.bubble.sub}</span>}
        </span>
      </div>
      <div className="kin-crew-floor" aria-hidden="true">
        {Array.from({ length: CREW_SIZE }, (_, index) => {
          const lead = index === LEAD;
          const joined = lead && newcomer;
          const look = joined ? newcomer : BOTS[index]!;
          return (
            <span
              key={`${index}-${joined ? newcomer.name : "crew"}-${view.motion === "hop" || view.motion === "wave" || view.motion === "pop-in" ? view.seq : ""}`}
              className={clsx("kin-crew-bot", lead && "kin-crew-lead")}
              data-bot={index}
              data-leaning={view.lean === index || undefined}
              style={{ "--i": index } as CSSProperties}
            >
              <Avatar
                shape={look.shape}
                color={look.color}
                {...(joined && newcomer.material ? { material: newcomer.material as never } : {})}
                {...(joined ? { picture: newcomer.picture } : {})}
                size={joined ? Math.round(size.lead * 1.35) : lead ? size.lead : size.other}
                state={view.bots[index]}
                glow
              />
              {joined && (
                <span className="kin-crew-tag" title={newcomer.name}>
                  {t("onboarding.crewNew")}
                </span>
              )}
            </span>
          );
        })}
      </div>
    </div>
  );
}
