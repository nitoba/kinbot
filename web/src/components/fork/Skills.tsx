// fork: the Skills dialog (delivery 8, frame "07 · Modal · Skills"). Threebot's SkillsDialog keeps loading, searching
// and refreshing; this is what it draws: the title with a sentence about the bot, a search, and a row per skill
// (its mark, its name in mono, its provider, what it does, and Copy, or a label when it can't be copied).
import { clsx } from "clsx";
import { Search, Sparkles } from "lucide-react";
import type { ProviderSkill } from "../../lib/skillsApi";
import { copyText } from "../../lib/t3";
import { toast } from "../../store";
import { Modal, Pill, Spinner } from "../ui";
import { Skeleton } from "./Shimmer";
import { ModalFooter } from "./ModalFooter";

/** What stops a skill from being copied, or null when its command can be. */
export function skillBlock(skill: Pick<ProviderSkill, "enabled" | "invocable">): "Disabled" | "Agent only" | null {
  return !skill.enabled ? "Disabled" : !skill.invocable ? "Agent only" : null;
}

function copyCommand(skill: ProviderSkill) {
  void copyText(`/${skill.name}`)
    .then(() => toast("Skill command copied"))
    .catch(() => toast("Couldn't copy skill command"));
}

function SkillRow({ skill }: { skill: ProviderSkill }) {
  const block = skillBlock(skill);
  return (
    <div
      className={clsx("kin-skill-row", !skill.enabled && "is-off")}
      title={`${skill.scope}${skill.cwd ? " · This Bot" : " · Global"}`}
    >
      <span className="kin-skill-icon" aria-hidden="true">
        <Sparkles size={15} />
      </span>
      <div className="kin-skill-text">
        <div className="kin-skill-head">
          <span className="kin-skill-name">{skill.title}</span>
          <span className="kin-skill-provider">{skill.provider}</span>
        </div>
        {skill.description && <span className="kin-skill-desc">{skill.description}</span>}
      </div>
      {block ? (
        <span className="kin-skill-badge">{block}</span>
      ) : (
        <button
          type="button"
          className="kin-skill-copy"
          aria-label={`Copy command for ${skill.title}`}
          onClick={() => copyCommand(skill)}
        >
          Copy
        </button>
      )}
    </div>
  );
}

export function SkillsView({
  skills,
  query,
  onQuery,
  error,
  onRetry,
  botName,
  onRefresh,
  refreshing,
  onClose,
}: {
  /** The skills that match the search; null while they load. */
  skills: ProviderSkill[] | null;
  query: string;
  onQuery: (query: string) => void;
  error: string;
  onRetry: () => void;
  botName: string | null;
  /** Present when the bot has a model to ask T3 with. */
  onRefresh: (() => void) | null;
  refreshing: boolean;
  onClose: () => void;
}) {
  return (
    <Modal title="Skills" onClose={onClose} className="skills-sheet kin-skills w-full sm:w-[620px]">
      <p className="kin-modal-note">
        Extra abilities your providers give {botName ?? "your bots"}. Copy a command to use one in a chat.
      </p>
      <label className="kin-modal-search">
        <Search size={15} aria-hidden="true" />
        <input
          aria-label="Search skills"
          placeholder="Search skills"
          value={query}
          onChange={(event) => onQuery(event.target.value)}
        />
      </label>
      <div className="kin-skill-list">
        {error && (
          <p role="alert" className="kin-skill-error">
            <span>{error}</span>
            <Pill variant="soft" onClick={onRetry}>
              Retry
            </Pill>
          </p>
        )}
        {!skills && !error && (
          <div className="shimmer-container flex flex-col gap-2" aria-hidden="true">
            {[0, 1, 2, 3].map((row) => (
              <Skeleton key={row} width="100%" height={52} radius={8} />
            ))}
          </div>
        )}
        {skills?.map((skill) => (
          <SkillRow key={skill.key} skill={skill} />
        ))}
        {skills?.length === 0 && (
          <p className="kin-skill-empty">No skills{query ? " match your search" : " reported for this workspace"}.</p>
        )}
      </div>
      {onRefresh && (
        <ModalFooter>
          <span className="kin-skill-foot-note">Workspace skills appear when T3 has a snapshot for this bot.</span>
          <Pill variant="soft" disabled={refreshing} onClick={onRefresh}>
            {refreshing ? <Spinner /> : null}Refresh workspace skills
          </Pill>
        </ModalFooter>
      )}
    </Modal>
  );
}
