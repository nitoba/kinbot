// (#120) One skill in the store's grid (board "Skills store · Store"): its mark, name, where it is from, what it does
// in a line or two, how many people added it, whether it runs scripts, and Add (or Added). Cards rise in with a 30 ms
// stagger and lift 2 px on hover (skills.css); the index sets the stagger.
import { clsx } from "clsx";
import { BadgeCheckIcon, CheckIcon, DownloadIcon, PlusIcon, TerminalIcon } from "../../icons";
import { compactInstalls, type Hit } from "../../lib/kinbot/skillsStore";
import { SkillIcon } from "./SkillIcon";

export function SkillCard({
  hit,
  index,
  added,
  canAdd,
  onOpen,
  onAdd,
}: {
  hit: Hit;
  index: number;
  /** This bot has it already. */
  added: boolean;
  /** False offline: adding needs a connection. */
  canAdd: boolean;
  onOpen: () => void;
  onAdd: () => void;
}) {
  return (
    <article
      className={clsx("kin-skill-card", added && "is-added")}
      style={{ "--i": Math.min(index, 12) } as React.CSSProperties}
    >
      <button
        type="button"
        className="kin-skill-card-open"
        onClick={onOpen}
        aria-label={`${hit.skill}, from ${hit.repo}. See details`}
      >
        <span className="kin-skill-card-head">
          <SkillIcon name={hit.skill} />
          <span className="kin-skill-card-title">
            <span className="kin-skill-card-name">{hit.skill}</span>
            <span className="kin-skill-card-source">{hit.repo}</span>
          </span>
          {hit.official && (
            <span className="kin-skill-official">
              <BadgeCheckIcon size={12} aria-hidden="true" />
              Official
            </span>
          )}
        </span>
        <span className="kin-skill-card-desc">{hit.description ?? ""}</span>
      </button>
      <span className="kin-skill-card-foot">
        <span className="kin-skill-meta">
          <DownloadIcon size={12} aria-hidden="true" />
          {compactInstalls(hit.installs)} installs
        </span>
        {hit.scripts !== null && hit.scripts > 0 && (
          <span className="kin-skill-runs">
            <TerminalIcon size={12} aria-hidden="true" />
            Runs scripts
          </span>
        )}
        {added ? (
          <span className="kin-skill-added" role="status">
            <CheckIcon size={13} aria-hidden="true" />
            Added
          </span>
        ) : (
          <button
            type="button"
            className="kin-skill-add"
            disabled={!canAdd}
            onClick={onAdd}
            aria-label={`Add ${hit.skill}`}
          >
            <PlusIcon size={13} aria-hidden="true" />
            Add
          </button>
        )}
      </span>
    </article>
  );
}
