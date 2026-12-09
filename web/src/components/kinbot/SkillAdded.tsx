// (#120) The sheet's good ending (board "Skills store · states", Added): the face's happy blink with a spark over it, where the
// skill landed, something to say to try it, and Undo (which removes it again) or "Open a chat". Added to several bots, each gets its row.
import { CheckIcon, MessageCircleIcon, SparklesIcon, Undo2Icon } from "../../icons";
import { useState } from "react";
import { t } from "../../lib/i18n";
import { removeInstalled, type Detail, type Job } from "../../lib/kinbot/skillsStore";
import { useApp } from "../../store";
import { Avatar } from "../Avatar";
import { Pill } from "../ui";

export function SkillAdded({
  job,
  detail,
  skill,
  onClose,
  onChanged,
  open,
}: {
  job: Job;
  detail: Detail;
  skill: string;
  onClose: () => void;
  onChanged: () => void;
  open: (slug: string) => void;
}) {
  const bots = useApp((s) => s.bots);
  const [undone, setUndone] = useState<"idle" | "working" | "done">("idle");
  const added = job.bots.filter((bot) => bot.state === "added");
  const failed = job.bots.filter((bot) => bot.state === "failed" || bot.state === "skipped");
  const one = added.length === 1 ? bots[added[0].slug] : null;
  const undo = async () => {
    setUndone("working");
    await Promise.allSettled(added.map((bot) => removeInstalled(bot.slug, skill)));
    setUndone("done");
    onChanged();
    onClose();
  };
  return (
    <>
      <div className="kin-skill-learned">
        <span className="kin-skill-face" data-learned="">
          {one ? (
            <Avatar
              shape={one.shape}
              color={one.color}
              material={one.material}
              picture={one.avatarImage}
              size={36}
              state="happy"
            />
          ) : (
            <CheckIcon size={20} />
          )}
          <SparklesIcon size={14} className="kin-skill-spark" aria-hidden="true" />
        </span>
        <div>
          <h3 className="kin-skill-sheet-title">
            {one
              ? t("skills.added.one", { name: one.name, skill })
              : t("skills.added.many", { count: added.length, skill })}
          </h3>
          <p className="kin-skill-mono kin-skill-where">
            {one
              ? `${one.adopted ? "" : `bots/${added[0].slug}/`}${added[0].folders[0] ?? ".claude/skills"} · ${detail.shortSha}`
              : `${t("skills.added.bots", { count: added.length })} · ${detail.shortSha}`}
          </p>
        </div>
      </div>
      {added.length > 1 && (
        <ul className="kin-skill-outcomes">
          {added.map((bot) => (
            <li key={bot.slug}>
              <CheckIcon size={13} aria-hidden="true" /> {bots[bot.slug]?.name ?? bot.slug}
            </li>
          ))}
        </ul>
      )}
      {failed.length > 0 && (
        <ul className="kin-skill-outcomes is-failed">
          {failed.map((bot) => (
            <li key={bot.slug}>
              {bots[bot.slug]?.name ?? bot.slug}: {bot.message ?? t("skills.added.notAdded")}
            </li>
          ))}
        </ul>
      )}
      {one && <p className="kin-skill-try">{t("skills.added.try", { name: one.name, skill })}</p>}
      <div className="kin-skill-sheet-actions">
        <Pill variant="soft" disabled={undone === "working"} onClick={() => void undo()}>
          <Undo2Icon size={14} aria-hidden="true" />
          {t("skills.undo")}
        </Pill>
        <Pill onClick={() => (one ? open(one.slug) : onClose())}>
          {one ? (
            <>
              <MessageCircleIcon size={14} aria-hidden="true" />
              {t("skills.added.open")}
            </>
          ) : (
            t("skills.added.done")
          )}
        </Pill>
      </div>
    </>
  );
}
