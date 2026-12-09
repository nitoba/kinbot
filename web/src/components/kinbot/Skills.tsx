// a skill the AI provider reports for this bot (delivery 8, frame "07 · Modal · Skills"): its mark, its name in mono, its
// provider, what it does, and Copy, or a label when it can't be copied. The dialog around it is SkillsShell (#120).
import { clsx } from "clsx";
import { SparklesIcon } from "../../icons";
import type { ProviderSkill } from "../../lib/skillsApi";
import { copyText } from "../../lib/t3";
import { toast } from "../../store";

/** What stops a skill from being copied, or null when its command can be. */
export function skillBlock(skill: Pick<ProviderSkill, "enabled" | "invocable">): "Disabled" | "Agent only" | null {
  return !skill.enabled ? "Disabled" : !skill.invocable ? "Agent only" : null;
}

function copyCommand(skill: ProviderSkill) {
  void copyText(`/${skill.name}`)
    .then(() => toast("Skill command copied"))
    .catch(() => toast("Couldn't copy skill command"));
}

export function SkillRow({ skill }: { skill: ProviderSkill }) {
  const block = skillBlock(skill);
  return (
    <div
      className={clsx("kin-skill-row", !skill.enabled && "is-off")}
      title={`${skill.scope}${skill.cwd ? " · This Bot" : " · Global"}`}
    >
      <span className="kin-skill-icon" aria-hidden="true">
        <SparklesIcon size={15} />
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
