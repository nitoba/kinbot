// (#120) The five real steps of an add, one under the other (board "Skills store · states", Adding), with the bot's
// face reading while it learns: fetched from GitHub, checked, copying into the bot's folders, recorded in its lock, and T3
// told. A step done draws its tick, the one running pulses, the ones waiting are quiet. No spinner: the pulse is the work.
import { t } from "../../lib/i18n";
import { BookOpenIcon, CheckIcon, XIcon } from "../../icons";
import { stepsOf, type Job } from "../../lib/kinbot/skillsStore";
import { Avatar } from "../Avatar";
import type { Bot } from "../../lib/types";

export function SkillProgress({
  job,
  bot,
  botCount,
  view,
}: {
  job: Job;
  bot: Pick<Bot, "name" | "shape" | "color" | "material" | "avatarImage">;
  botCount: number;
  view: { repo: string; shortSha: string; files: number | null };
}) {
  const steps = stepsOf(job, { botName: bot.name, ...view, folders: [] });
  return (
    <div className="kin-skill-progress">
      <div className="kin-skill-learning" role="status">
        <Avatar
          shape={bot.shape}
          color={bot.color}
          material={bot.material}
          picture={bot.avatarImage}
          size={32}
          state={job.status === "running" ? "humming" : "happy"}
        />
        <BookOpenIcon size={16} className="kin-skill-book" aria-hidden="true" />
        <span>
          {botCount > 1 ? t("skills.progress.many", { count: botCount }) : t("skills.progress.one", { name: bot.name })}
        </span>
        <span className="kin-skill-count tabular">{t("skills.progress.of", { at: job.at })}</span>
      </div>
      <ol className="kin-skill-steps">
        {steps.map((step) => (
          <li key={step.id} data-state={step.state}>
            <span className="kin-skill-step-dot" aria-hidden="true">
              {step.state === "done" && <CheckIcon size={12} />}
              {step.state === "failed" && <XIcon size={12} />}
            </span>
            <span className="kin-skill-step-text">
              <strong>{step.title}</strong>
              <small className="kin-skill-mono">{step.detail}</small>
            </span>
          </li>
        ))}
      </ol>
    </div>
  );
}
