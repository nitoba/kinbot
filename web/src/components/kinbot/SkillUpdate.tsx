// (#120) An update, or a look at what a bot changed ("Changed here") (board "Skills store · states", Update available): the two
// commits, the files that differ with their line counts, anything that matters more than the counts (a new script), and what
// the audits say now. "Update" adds the new commit the way an add does; "Not now" leaves things as they are.
import { ArrowRightIcon, ShieldAlertIcon } from "../../icons";
import { useEffect, useState } from "react";
import { t } from "../../lib/i18n";
import {
  getDetail,
  getDiff,
  verdictWords,
  type Detail,
  type Diff,
  type InstalledSkill,
} from "../../lib/kinbot/skillsStore";
import { useSkillInstall } from "../../lib/kinbot/useSkillInstall";
import { useApp } from "../../store";
import { Modal, Pill } from "../ui";
import { Skeleton } from "./Shimmer";
import { Outcome } from "./SkillAdd";
import { SkillProgress } from "./SkillProgress";
import { Note } from "./SkillsParts";

const MARK = { added: "+", removed: "−", changed: "~" } as const;

export function SkillUpdate({
  slug,
  skill,
  to,
  onClose,
  onChanged,
}: {
  slug: string;
  skill: InstalledSkill;
  /** The commit to update to; null looks at what was changed in the bot's own copy. */
  to: string | null;
  onClose: () => void;
  onChanged: () => void;
}) {
  const bot = useApp((s) => s.bots[slug]);
  const [diff, setDiff] = useState<Diff | null>(null);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const install = useSkillInstall(() => onChanged());
  useEffect(() => {
    let live = true;
    getDiff(slug, skill.name, to ?? undefined).then(
      (value) => live && setDiff(value),
      (error: Error) => live && setProblem(error.message),
    );
    if (to && skill.repo)
      getDetail(skill.repo, skill.name, to).then(
        (value) => live && setDetail(value),
        () => {},
      );
    return () => {
      live = false;
    };
  }, [slug, skill.name, skill.repo, to]);

  if (install.job && detail && bot) {
    return (
      <Modal
        onClose={onClose}
        bare
        label={t("skills.update.label", { name: skill.name })}
        className="skills-add-sheet w-full sm:w-[460px]"
      >
        <div className="kin-skill-sheet-body">
          {install.job.status === "running" ? (
            <>
              <h3 className="kin-skill-sheet-title">
                {t("skills.update.running", { skill: skill.name, bot: bot.name })}
              </h3>
              <SkillProgress
                job={install.job}
                bot={bot}
                botCount={1}
                view={{ repo: skill.repo ?? "", shortSha: detail.shortSha, files: detail.files.length }}
              />
              <div className="kin-skill-sheet-actions">
                <Pill variant="soft" onClick={install.cancel}>
                  {t("skills.cancel")}
                </Pill>
              </div>
            </>
          ) : (
            <Outcome
              job={install.job}
              detail={detail}
              target={{ repo: skill.repo ?? "", skill: skill.name, detail, detailError: null }}
              onClose={onClose}
              onChanged={onChanged}
            />
          )}
        </div>
      </Modal>
    );
  }

  const files = diff?.files ?? [];
  const audit = diff?.audit;
  return (
    <Modal
      onClose={onClose}
      title={
        to ? t("skills.update.title", { skill: skill.name }) : t("skills.update.changedTitle", { skill: skill.name })
      }
      label={t("skills.update.label", { name: skill.name })}
      className="skills-add-sheet w-full sm:w-[460px]"
    >
      <div className="kin-skill-sheet-body" data-kin-trusted="update-diff">
        {diff ? (
          <p className="kin-skill-commits">
            <code>{diff.shortFrom}</code>
            {diff.shortTo ? (
              <>
                <ArrowRightIcon size={12} aria-hidden="true" />
                <code>{diff.shortTo}</code>
              </>
            ) : (
              t("skills.update.toFolder")
            )}
            <span> · {t("skills.update.filesChanged", { count: files.length })}</span>
          </p>
        ) : (
          !problem && <Skeleton width={200} height={14} />
        )}
        {diff && (
          <pre className="kin-skill-diff" aria-label={t("skills.update.filesLabel")}>
            {files.length === 0
              ? t("skills.update.nothing")
              : files.map((file, index) => (
                  <span
                    key={file.path}
                    className="kin-skill-diff-line"
                    style={{ "--n": index } as React.CSSProperties}
                    data-change={file.change}
                  >
                    {MARK[file.change]} {file.path}
                    {"  "}
                    {file.change === "added"
                      ? t("skills.update.new")
                      : file.change === "removed"
                        ? t("skills.update.removed")
                        : `+${file.added} -${file.removed}`}
                  </span>
                ))}
          </pre>
        )}
        {diff?.notes.map((note) => (
          <Note key={note} tone="warn" icon={<ShieldAlertIcon size={14} />}>
            {note}
          </Note>
        ))}
        {audit && (
          <p className="kin-skill-quiet">{t("skills.update.audit", { verdict: verdictWords(audit.verdict) })}</p>
        )}
        {problem && (
          <Note tone="danger" icon={<ShieldAlertIcon size={14} />}>
            {problem}
          </Note>
        )}
        {install.problem && (
          <Note tone="danger" icon={<ShieldAlertIcon size={14} />}>
            {install.problem}
          </Note>
        )}
        <div className="kin-skill-sheet-actions">
          <Pill variant="soft" onClick={onClose}>
            {to ? t("skills.update.notNow") : t("skills.close")}
          </Pill>
          {to && (
            <Pill
              disabled={!detail || !diff || install.phase === "starting"}
              onClick={() =>
                detail &&
                skill.repo &&
                install.start({
                  repo: skill.repo,
                  skill: skill.name,
                  sha: detail.sha,
                  bots: [slug],
                  confirm:
                    (bot as { model?: { instanceId?: string } } | undefined)?.model?.instanceId?.includes("codex") ||
                    audit?.verdict === "medium" ||
                    audit?.verdict === "high",
                })
              }
            >
              {t("skills.update")}
            </Pill>
          )}
        </div>
      </div>
    </Modal>
  );
}
