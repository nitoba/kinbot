// (#120) One skill in the store's grid (board "Skills store · Store", redrawn as "33 · Skills" in #210): its mark in the colour of
// its subject, its name, whether it is official or from the community, what it does in a line or two (the author's words,
// plain text), then how many people added it or that it runs programs, and Add (or Added). Where it is from is small, in the
// card's name for a screen reader and on hover. Cards rise in with a 30 ms stagger and lift 2 px on hover (skills.css).
import { clsx } from "clsx";
import { BadgeCheckIcon, CheckIcon, PlusIcon, TerminalIcon } from "../../icons";
import { t } from "../../lib/i18n";
import { compactInstalls, iconKey, type Hit } from "../../lib/kinbot/skillsStore";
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
      data-subject={iconKey(hit.skill)}
      style={{ "--i": Math.min(index, 12) } as React.CSSProperties}
    >
      <button
        type="button"
        className="kin-skill-card-open"
        onClick={onOpen}
        title={hit.repo}
        aria-label={t("skills.card.open", { name: hit.skill, repo: hit.repo })}
      >
        <span className="kin-skill-card-head">
          <SkillIcon name={hit.skill} />
          <span className="kin-skill-card-title">
            <span className="kin-skill-card-name">{hit.skill}</span>
            {hit.official ? (
              <span className="kin-skill-official">
                <BadgeCheckIcon size={13} aria-hidden="true" />
                {t("skills.official")}
              </span>
            ) : (
              <span className="kin-skill-card-source">{t("skills.community")}</span>
            )}
            {/* A phone's card has no foot for its words: that it runs programs stands here. */}
            {hit.scripts !== null && hit.scripts > 0 && (
              <span className="kin-skill-runs kin-skill-card-runs" aria-hidden="true">
                <TerminalIcon size={13} />
                {t("skills.card.runs")}
              </span>
            )}
          </span>
        </span>
        <span className="kin-skill-card-desc" dir="auto">
          {hit.description ?? ""}
        </span>
      </button>
      <span className="kin-skill-card-foot">
        {hit.scripts !== null && hit.scripts > 0 ? (
          <span className="kin-skill-runs">
            <TerminalIcon size={13} aria-hidden="true" />
            {t("skills.card.runs")}
          </span>
        ) : (
          <span className="kin-skill-meta">
            {hit.installs > 0 ? t("skills.card.installs", { count: compactInstalls(hit.installs) }) : ""}
          </span>
        )}
        {added ? (
          <span className="kin-skill-added" role="status">
            <CheckIcon size={14} aria-hidden="true" />
            {t("skills.card.added")}
          </span>
        ) : (
          <button
            type="button"
            className="kin-skill-add"
            disabled={!canAdd}
            onClick={onAdd}
            aria-label={t("skills.card.addNamed", { name: hit.skill })}
          >
            <PlusIcon size={14} aria-hidden="true" />
            {t("skills.card.add")}
          </button>
        )}
      </span>
    </article>
  );
}
