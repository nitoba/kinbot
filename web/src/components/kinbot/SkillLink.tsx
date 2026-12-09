// (#120) "Add from a GitHub link": for a skill that isn't in the store, or when skills.sh doesn't answer. A link to a repository
// or to one skill's folder; if the repository holds several skills, they are listed to pick from. Only GitHub works: the
// gateway pins everything it adds to a commit, and says so in words when it can't.
import { ArrowLeftIcon, Link2Icon } from "../../icons";
import { useState } from "react";
import { getRepoSkills } from "../../lib/kinbot/skillsStore";
import { Pill } from "../ui";
import { Note } from "./SkillsParts";
import { SkillIcon } from "./SkillIcon";

export function SkillLink({ onBack, onPick }: { onBack: () => void; onPick: (repo: string, skill: string) => void }) {
  const [link, setLink] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [found, setFound] = useState<{ repo: string; skills: { name: string; description: string }[] } | null>(null);
  const look = async () => {
    setBusy(true);
    setProblem(null);
    setFound(null);
    try {
      const result = await getRepoSkills(link.trim());
      const named = result.skill && result.skills.find((skill) => skill.name === result.skill);
      if (named || result.skills.length === 1) return onPick(result.repo, (named || result.skills[0]).name);
      if (result.skills.length === 0) setProblem("There are no skills in that repository.");
      else setFound({ repo: result.repo, skills: result.skills });
    } catch (error) {
      setProblem((error as Error).message || "Couldn't look at that link.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="kin-skill-link-screen">
      <button type="button" className="kin-skill-back" onClick={onBack}>
        <ArrowLeftIcon size={14} aria-hidden="true" />
        Back
      </button>
      <h3 className="kin-skill-sheet-title">Add from a GitHub link</h3>
      <p className="kin-skill-quiet">
        Paste a link to a GitHub repository, or to the folder of one skill in it. Kinbot looks at it first; nothing is
        added yet.
      </p>
      <form
        className="kin-skill-link-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (link.trim() && !busy) void look();
        }}
      >
        <label className="kin-skill-search">
          <Link2Icon size={15} aria-hidden="true" />
          <input
            aria-label="GitHub link"
            placeholder="https://github.com/owner/repo"
            value={link}
            onChange={(event) => setLink(event.target.value)}
          />
        </label>
        <Pill disabled={!link.trim()} loading={busy} onClick={() => void look()}>
          Look
        </Pill>
      </form>
      {problem && (
        <Note tone="danger" icon={<Link2Icon size={14} />}>
          {problem}
        </Note>
      )}
      {found && (
        <ul className="kin-skill-found" aria-label={`Skills in ${found.repo}`}>
          {found.skills.map((skill) => (
            <li key={skill.name}>
              <button type="button" className="kin-skill-row" onClick={() => onPick(found.repo, skill.name)}>
                <SkillIcon name={skill.name} />
                <span className="kin-skill-text">
                  <span className="kin-skill-name">{skill.name}</span>
                  <span className="kin-skill-desc">{skill.description}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
