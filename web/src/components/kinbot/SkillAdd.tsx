// (#120) The sheet that adds a skill (boards "Skills store · states": Add · choose bots, Adding, Added, Couldn't add, Remote bot,
// Codex bot). One tick per bot, the bot it came from already ticked; a note when it brings scripts; a stronger one when a bot is
// Codex (it runs outside Kinbot's sandbox). Then the five steps, and where it landed. The same sheet updates a skill to a newer commit.
import { CircleXIcon, ShieldAlertIcon, TerminalIcon, TriangleAlertIcon } from "../../icons";
import { useEffect, useMemo, useState } from "react";
import { fmt, t } from "../../lib/i18n";
import {
  getWhere,
  reportUrl,
  type Confirmation,
  type Detail,
  type Job,
  type WhereBot,
} from "../../lib/kinbot/skillsStore";
import { useSkillInstall } from "../../lib/kinbot/useSkillInstall";
import { select, useApp } from "../../store";
import { Avatar } from "../Avatar";
import { Modal, Pill } from "../ui";
import { Checkbox } from "./Checkbox";
import { Skeleton } from "./Shimmer";
import { SkillAdded } from "./SkillAdded";
import { SkillProgress } from "./SkillProgress";
import { Note } from "./SkillsParts";

export type AddTarget = {
  repo: string;
  skill: string;
  /** Known once the skill has been opened; an add from a card waits for it. */ detail: Detail | null;
  detailError: string | null;
};

export function SkillAdd({
  target,
  currentSlug,
  onClose,
  onChanged,
  updateTo,
}: {
  target: AddTarget;
  currentSlug: string;
  onClose: () => void;
  /** Told after skills landed or were undone, so the lists read the bots again. */
  onChanged: () => void;
  /** Present when this adds a newer commit of what the bot has: the title says "Update". */
  updateTo?: { from: string };
}) {
  const bots = useApp((s) => s.bots);
  const [where, setWhere] = useState<WhereBot[] | null>(null);
  const [picked, setPicked] = useState<Set<string>>(() => new Set([currentSlug]));
  const install = useSkillInstall(() => onChanged());
  const { detail } = target;
  useEffect(() => {
    let live = true;
    getWhere(target.repo, target.skill, detail?.sha ?? "").then(
      (rows) => live && setWhere(rows),
      () => live && setWhere([]),
    );
    return () => {
      live = false;
    };
  }, [target.repo, target.skill, detail?.sha]);

  const rows = useMemo(() => (where ?? []).filter((row) => bots[row.slug]), [where, bots]);
  const blocked = (row: WhereBot) => row.remote || (row.has && !updateTo);
  const chosen = rows.filter((row) => picked.has(row.slug) && !blocked(row));
  const codex = chosen.filter((row) => row.driver === "codex");
  const risk =
    detail?.audit && (detail.audit.verdict === "medium" || detail.audit.verdict === "high")
      ? detail.audit.verdict
      : null;
  const scripts = detail?.runs.scripts.count ?? 0;
  const power = detail
    ? [
        detail.runs.hooks ? t("skills.add.power.hooks") : null,
        detail.runs.allowedTools ? t("skills.add.power.tools", { tools: detail.runs.allowedTools }) : null,
      ].filter((word): word is string => word !== null)
    : [];
  const strong = codex.length > 0 || risk !== null || power.length > 0;
  const first = bots[chosen[0]?.slug ?? currentSlug];

  const toggle = (slug: string) =>
    setPicked((current) => {
      const next = new Set(current);
      if (!next.delete(slug)) next.add(slug);
      return next;
    });
  const go = () => {
    if (!detail || chosen.length === 0) return;
    install.start({
      repo: target.repo,
      skill: target.skill,
      sha: detail.sha,
      bots: chosen.map((row) => row.slug),
      confirm: strong,
    });
  };

  const title = updateTo
    ? t("skills.update.title", { skill: target.skill })
    : t("skills.add.title", { skill: target.skill });
  const running = install.phase === "starting" || install.phase === "running";

  // The gateway wanted a yes that the sheet didn't ask for (it knows something the page doesn't): say it, once.
  const extra: Confirmation[] = install.confirm ?? [];

  // A check that fails (a link in the skill, a repository that isn't there) stops before anything is written, and says why.
  if (target.detailError && !install.job) {
    return (
      <Modal
        onClose={onClose}
        bare
        label={t("skills.add.label", { skill: target.skill })}
        className="skills-add-sheet w-full sm:w-[460px]"
      >
        <div className="kin-skill-sheet-body">
          <Failed
            skill={target.skill}
            repo={target.repo}
            sha={detail?.sha ?? ""}
            bot={bots[currentSlug]?.name}
            reason={target.detailError}
            onClose={onClose}
          />
        </div>
      </Modal>
    );
  }
  return (
    <Modal
      onClose={onClose}
      title={install.job ? undefined : title}
      label={t("skills.add.label", { skill: target.skill })}
      className="skills-add-sheet w-full sm:w-[460px]"
      bare={Boolean(install.job)}
    >
      {install.job && detail ? (
        <div className="kin-skill-sheet-body">
          {running || install.job.status === "running" ? (
            <>
              <h3 className="kin-skill-sheet-title">
                {chosen.length > 1
                  ? t(updateTo ? "skills.add.updatingMany" : "skills.add.addingMany", {
                      skill: target.skill,
                      count: chosen.length,
                    })
                  : t(updateTo ? "skills.add.updatingOne" : "skills.add.addingOne", {
                      skill: target.skill,
                      bot: first?.name ?? "",
                    })}
              </h3>
              <SkillProgress
                job={install.job}
                bot={first!}
                botCount={chosen.length}
                view={{ repo: target.repo, shortSha: detail.shortSha, files: detail.files.length }}
              />
              <div className="kin-skill-sheet-actions">
                <Pill variant="soft" onClick={install.cancel}>
                  {t("skills.cancel")}
                </Pill>
              </div>
            </>
          ) : (
            <Outcome job={install.job} detail={detail} target={target} onClose={onClose} onChanged={onChanged} />
          )}
        </div>
      ) : (
        <div className="kin-skill-sheet-body" data-kin-trusted="install-confirm">
          <ul className="kin-skill-pick" aria-label={t("skills.add.bots")}>
            {where === null && (
              <li className="shimmer-container">
                <Skeleton width="100%" height={40} radius={10} />
              </li>
            )}
            {rows.map((row) => {
              const bot = bots[row.slug];
              const off = blocked(row);
              return (
                <li key={row.slug} className={off ? "is-off" : undefined}>
                  <label>
                    <Checkbox
                      checked={picked.has(row.slug) && !off}
                      disabled={off}
                      onChange={() => toggle(row.slug)}
                      aria-label={bot.name}
                    />
                    <Avatar
                      shape={bot.shape}
                      color={bot.color}
                      material={bot.material}
                      picture={bot.avatarImage}
                      size={22}
                    />
                    <span className="kin-skill-pick-name">
                      {bot.name}
                      {row.driver === "codex" ? <small> · Codex</small> : null}
                    </span>
                    {row.remote ? (
                      <small className="kin-skill-pick-state">{t("skills.add.remote")}</small>
                    ) : row.has && !updateTo ? (
                      <small className="kin-skill-pick-state is-ok">{t("skills.add.has")}</small>
                    ) : null}
                  </label>
                </li>
              );
            })}
          </ul>
          {rows.some((row) => row.remote) && <p className="kin-skill-quiet">{t("skills.shell.remote.text")}</p>}
          {codex.map((row) => (
            <Note key={row.slug} tone="danger" icon={<TriangleAlertIcon size={14} />}>
              {t("skills.add.codex", { name: bots[row.slug].name })}
            </Note>
          ))}
          {risk && (
            <Note tone="danger" icon={<ShieldAlertIcon size={14} />}>
              {risk === "high" ? t("skills.add.risk.high") : t("skills.add.risk.medium")}
            </Note>
          )}
          {power.length > 0 && (
            <Note tone="danger" icon={<ShieldAlertIcon size={14} />}>
              {t("skills.add.power", { what: fmt.list(power) })}
            </Note>
          )}
          {scripts > 0 && !strong && (
            <Note tone="warn" icon={<TerminalIcon size={14} />}>
              {t("skills.add.scripts", { count: scripts })}
            </Note>
          )}
          {detail?.runs.partial && (
            <Note tone="warn" icon={<ShieldAlertIcon size={14} />}>
              {t("skills.add.partial")}
            </Note>
          )}
          {extra.length > 0 && (
            <Note tone="danger" icon={<ShieldAlertIcon size={14} />}>
              {t("skills.add.confirm")}
            </Note>
          )}
          {install.problem && (
            <Note tone="danger" icon={<CircleXIcon size={14} />}>
              {install.problem}
            </Note>
          )}
          <div className="kin-skill-sheet-actions">
            <Pill variant="soft" onClick={onClose}>
              {t("skills.cancel")}
            </Pill>
            <Pill
              variant={strong || extra.length > 0 ? "soft" : "primary"}
              disabled={!detail || chosen.length === 0 || running}
              loading={!detail && !target.detailError}
              onClick={go}
            >
              {strong || extra.length > 0
                ? t("skills.add.anyway")
                : updateTo
                  ? t("skills.update")
                  : t("skills.add.toBots", { count: chosen.length || 1 })}
            </Pill>
          </div>
        </div>
      )}
    </Modal>
  );
}

/** "Couldn't add": what went wrong in plain words, with Close, and Report it (a prefilled issue, sent only if the person sends it). */
function Failed({
  skill,
  repo,
  sha,
  bot,
  reason,
  onClose,
}: {
  skill: string;
  repo: string;
  sha: string;
  bot: string | undefined;
  reason: string;
  onClose: () => void;
}) {
  return (
    <>
      <h3 className="kin-skill-sheet-title">
        {bot ? t("skills.add.failedTo", { skill, bot }) : t("skills.add.failed", { skill })}
      </h3>
      <Note tone="danger" icon={<CircleXIcon size={14} />}>
        {reason}
      </Note>
      <div className="kin-skill-sheet-actions">
        <Pill variant="soft" onClick={onClose}>
          {t("skills.close")}
        </Pill>
        <a className="kin-skill-report" href={reportUrl(skill, repo, sha, reason)} target="_blank" rel="noreferrer">
          {t("skills.add.report")}
        </a>
      </div>
    </>
  );
}

/** Where it ended: added, or the plain-words reason it wasn't, with Undo and "Open a chat", or Close and Report it. */
export function Outcome({
  job,
  detail,
  target,
  onClose,
  onChanged,
}: {
  job: Job;
  detail: Detail;
  target: AddTarget;
  onClose: () => void;
  onChanged: () => void;
}) {
  const bots = useApp((s) => s.bots);
  const added = job.bots.filter((bot) => bot.state === "added");
  if (added.length === 0) {
    const reason = job.error ?? job.bots.find((bot) => bot.message)?.message ?? t("skills.add.couldnt");
    return (
      <Failed
        skill={target.skill}
        repo={target.repo}
        sha={detail.sha}
        bot={job.bots[0] ? bots[job.bots[0].slug]?.name : undefined}
        reason={reason}
        onClose={onClose}
      />
    );
  }
  return (
    <SkillAdded
      job={job}
      skill={target.skill}
      onClose={onClose}
      onChanged={onChanged}
      open={(slug) => (select(slug), onClose())}
    />
  );
}
