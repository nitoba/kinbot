// (section 51) What stands between marking a skill of the computer and copying it: each one was read whole and set aside, and here is
// what it can run, which names the bot has already, and what couldn't be read. The yes copies exactly these; the originals are not
// touched. A name the bot has is never written over: the two are compared, and both can stay.
import { useEffect, useState, type ReactNode } from "react";
import type { ComputerReview, CopyOutcome, ReviewedSkill } from "../../../../shared/skills-computer.mts";
import {
  CheckIcon,
  CircleAlertIcon,
  CopyIcon,
  FileTextIcon,
  GlobeIcon,
  ShieldAlertIcon,
  TerminalIcon,
  UsersIcon,
  ZapIcon,
} from "../../icons";
import { t } from "../../lib/i18n";
import {
  bringPrograms,
  compareSkill,
  copySkills,
  reviewSkills,
  runsAnything,
  toCopy,
  type Choice,
  type FilesDiff,
} from "../../lib/kinbot/computerSkills";
import { unreadOf } from "../../lib/kinbot/skillsStore";
import type { Bot } from "../../lib/types";
import { Modal, Pill } from "../ui";
import { ErrorNote, Note as WideNote } from "./finish";
import { Skeleton } from "./Shimmer";
import { SkillIcon } from "./SkillIcon";
import { FileChanges, Note } from "./SkillsParts";

type BotName = Pick<Bot, "slug" | "name">;

/** What it can do on the computer, a line for each thing, the plainest first. */
export function RunsLines({ skill, bot }: { skill: Pick<ReviewedSkill, "runs">; bot: string }) {
  const { programs, inline, hooks, allowedTools, network } = skill.runs;
  const unread = unreadOf(skill.runs);
  const lines: { icon: ReactNode; text: string; tone?: "warn" | "danger" }[] = [
    ...(programs
      ? [
          {
            icon: <TerminalIcon size={14} />,
            text: t("comp.review.scripts", { count: programs }),
            tone: "warn" as const,
          },
        ]
      : []),
    ...(inline.length ? [{ icon: <ZapIcon size={14} />, text: t("comp.review.inline"), tone: "danger" as const }] : []),
    ...(network ? [{ icon: <GlobeIcon size={14} />, text: t("comp.review.network"), tone: "warn" as const }] : []),
    ...(hooks ? [{ icon: <ZapIcon size={14} />, text: t("comp.review.hooks"), tone: "danger" as const }] : []),
    ...(allowedTools
      ? [
          {
            icon: <ShieldAlertIcon size={14} />,
            text: t("comp.review.tools", { bot, tools: allowedTools }),
            tone: "danger" as const,
          },
        ]
      : []),
    ...(unread
      ? [
          {
            icon: <CircleAlertIcon size={14} />,
            text: t("comp.review.partial", { what: unread }),
            tone: "danger" as const,
          },
        ]
      : []),
  ];
  if (!lines.length)
    lines.push({
      icon: <FileTextIcon size={14} />,
      text: `${t("comp.review.text")}. ${t("comp.review.textMore")}`,
    });
  return (
    <ul className="kin-comp-runs">
      {lines.map((line) => (
        <li key={line.text} data-tone={line.tone}>
          <span aria-hidden="true">{line.icon}</span>
          <span>{line.text}</span>
        </li>
      ))}
    </ul>
  );
}

function Compared({ bot, skill }: { bot: BotName; skill: ReviewedSkill }) {
  const [diff, setDiff] = useState<FilesDiff | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    compareSkill(bot.slug, skill.as, skill.hash).then(
      (found) => live && setDiff(found),
      () => live && setFailed(true),
    );
    return () => {
      live = false;
    };
  }, [bot.slug, skill.as, skill.hash]);
  if (failed) return <p className="kin-skill-quiet">{t("comp.error")}</p>;
  if (!diff) return <Skeleton width="100%" height={48} radius={8} />;
  return (
    <>
      <p className="kin-skill-quiet">{t("comp.compare.lead", { bot: bot.name })}</p>
      <FileChanges files={diff.files} />
    </>
  );
}

function Item({
  skill,
  bot,
  choice,
  onChoice,
}: {
  skill: ReviewedSkill;
  bot: BotName;
  choice: Choice | undefined;
  onChoice: (choice: Choice | undefined) => void;
}) {
  const [open, setOpen] = useState<"files" | "compare" | null>(null);
  const { has } = skill;
  const conflict = has !== null && !has.same && !has.update;
  const left = choice === "leave";
  const big = skill.count > skill.files.length;
  const { scripts, programs, inline } = skill.runs;
  const running = [...inline, ...scripts];
  const files = running.length && !big ? running : skill.files.map((file) => file.path);
  const unshown = running.length && !big ? programs - scripts.length : skill.count - skill.files.length;
  const tone = left || has?.same ? undefined : big ? "danger" : conflict && !choice ? "warn" : undefined;
  return (
    <li className="kin-comp-item" data-tone={tone} data-left={left ? "" : undefined}>
      <div className="kin-comp-item-head">
        <SkillIcon name={skill.name} />
        <div>
          <strong>
            {conflict && !choice ? t("comp.review.has", { bot: bot.name, name: skill.name }) : skill.name}
          </strong>
          {left ? (
            <span>{t("comp.review.left")}</span>
          ) : has?.same ? (
            <span>{t("comp.review.same", { bot: bot.name })}</span>
          ) : has?.update ? (
            <span>{t("comp.review.update", { bot: bot.name })}</span>
          ) : conflict ? (
            <span>
              {choice === "both"
                ? t("comp.review.asBoth", { name: has.both })
                : t("comp.review.hasText", { origin: has.origin })}
            </span>
          ) : (
            big && <span>{t("comp.review.bigText", { name: skill.name, count: skill.count })}</span>
          )}
        </div>
      </div>
      {!left && !has?.same && <RunsLines skill={skill} bot={bot.name} />}
      {open === "compare" && !left && <Compared bot={bot} skill={skill} />}
      {open === "files" && !left && (
        <ul className="kin-comp-files scroll-thin">
          {files.map((file) => (
            <li key={file}>{file}</li>
          ))}
          {unshown > 0 && <li>… +{unshown}</li>}
        </ul>
      )}
      {!has?.same && (
        <div className="kin-comp-actions">
          {left ? (
            <Pill variant="soft" onClick={() => onChoice(undefined)}>
              {t("comp.review.back")}
            </Pill>
          ) : (
            <>
              {conflict && (
                <Pill variant="tonal" onClick={() => setOpen(open === "compare" ? null : "compare")}>
                  {t(open === "compare" ? "comp.review.hide" : "comp.review.compare")}
                </Pill>
              )}
              {conflict && choice !== "both" && (
                <Pill variant="soft" onClick={() => onChoice("both")}>
                  {t("comp.review.both")}
                </Pill>
              )}
              {(big || runsAnything(skill.runs)) && (
                <Pill variant={conflict ? "soft" : "tonal"} onClick={() => setOpen(open === "files" ? null : "files")}>
                  {t(open === "files" ? "comp.review.hide" : big ? "comp.review.seeFiles" : "comp.review.seeRuns")}
                </Pill>
              )}
              <Pill variant="soft" onClick={() => onChoice("leave")}>
                {t("comp.review.leave")}
              </Pill>
            </>
          )}
        </div>
      )}
    </li>
  );
}

/** Over the buttons, as in an offer to learn: on the screen whenever the yes is. */
export function MayHear({ bot }: { bot: string }) {
  return (
    <div className="kin-learn-heard">
      <WideNote tone="warn" icon={<UsersIcon size={16} />} data-heard="">
        {t("offer.heard", { bots: bot })}
      </WideNote>
    </div>
  );
}

type Miss = { key: string; name: string; why: string };
function Missed({ misses }: { misses: Miss[] }) {
  return (
    <ul className="kin-comp-missed">
      {misses.map((miss) => (
        <li key={miss.key}>
          <CircleAlertIcon size={16} aria-hidden="true" />
          <span>
            {miss.name && <strong>{miss.name}: </strong>}
            {miss.why}
          </span>
        </li>
      ))}
    </ul>
  );
}

export function SkillsComputerReview({
  bot,
  skills,
  onClose,
}: {
  bot: BotName;
  /** What was marked: the names are for one that is gone by the time it is read. */
  skills: { id: string; name: string }[];
  /** `copied`: something landed in the bot, so its list is read again. */
  onClose: (copied: boolean) => void;
}) {
  const [review, setReview] = useState<ComputerReview | null>(null);
  const [failed, setFailed] = useState(false);
  const [choices, setChoices] = useState<Record<string, Choice | undefined>>({});
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<CopyOutcome | null>(null);
  const [landed, setLanded] = useState(false);
  const { slug, name } = bot;
  // What was marked when it opened, or what is tried again: a list drawn again behind it must not start over.
  const [asked, setAsked] = useState(() => skills.map((skill) => skill.id));
  useEffect(() => {
    let live = true;
    reviewSkills(slug, asked).then(
      (found) => live && setReview(found),
      () => live && setFailed(true),
    );
    return () => {
      live = false;
    };
  }, [slug, asked]);
  const look = (wanted: string[]) => {
    setReview(null);
    setOutcome(null);
    setFailed(false);
    setChoices({});
    setAsked([...wanted]);
  };

  const copy = toCopy(review?.ready ?? [], choices);
  const bring = bringPrograms(copy.map(({ skill }) => skill.runs));
  const strong = copy.some(({ skill }) => runsAnything(skill.runs)) || review?.bot.codex === true;
  const go = () => {
    setBusy(true);
    copySkills(
      slug,
      copy.map(({ skill: _skill, ...item }) => item),
    )
      .then(
        (done) => {
          setOutcome(done);
          if (done.copied.length) setLanded(true);
        },
        () => setFailed(true),
      )
      .finally(() => setBusy(false));
  };
  const readMisses: Miss[] = (review?.failed ?? []).map((one) => ({
    key: one.id,
    name: one.name || (skills.find((skill) => skill.id === one.id)?.name ?? ""),
    why: t(`comp.problem.${one.problem}`),
  }));
  const close = () => onClose(landed);

  let body: ReactNode;
  if (failed) body = <ErrorNote onRetry={() => look(asked)}>{t("comp.error")}</ErrorNote>;
  else if (!review)
    body = (
      <div className="shimmer-container flex flex-col gap-2" role="status" aria-label={t("comp.review.loading")}>
        <p className="kin-skill-quiet">{t("comp.review.loading")}</p>
        {asked.slice(0, 4).map((id) => (
          <Skeleton key={id} width="100%" height={84} radius={16} />
        ))}
      </div>
    );
  else if (outcome) {
    const misses = [
      ...outcome.failed.map((one) => ({
        key: one.hash,
        name: one.name,
        why: t(`comp.problem.${one.problem}`, { bot: name }),
      })),
      ...readMisses,
    ];
    const again = [
      ...outcome.failed.flatMap((one) => review.ready.find((skill) => skill.hash === one.hash)?.id ?? []),
      ...review.failed.map((one) => one.id),
    ];
    body = (
      <>
        <div className="kin-comp-done" data-tone={misses.length ? "danger" : "success"} role="status">
          <span aria-hidden="true">{misses.length ? <CircleAlertIcon size={20} /> : <CheckIcon size={20} />}</span>
          <div>
            <h3>
              {misses.length
                ? t("comp.done.some", { copied: outcome.copied.length, failed: misses.length })
                : t("comp.done.all", { count: outcome.copied.length })}
            </h3>
            {outcome.copied.length > 0 && <p>{t("comp.done.text", { bot: name, count: outcome.copied.length })}</p>}
          </div>
        </div>
        {misses.length > 0 && <Missed misses={misses} />}
        <div className="kin-skill-sheet-actions">
          {again.length > 0 && (
            <Pill variant="tonal" onClick={() => look(again)}>
              {t("comp.done.retry")}
            </Pill>
          )}
          <Pill variant={misses.length ? "soft" : "primary"} onClick={close}>
            {t(misses.length ? "comp.review.leave" : "comp.done.ok")}
          </Pill>
        </div>
      </>
    );
  } else
    body = (
      <>
        <p className="kin-skill-quiet">{t("comp.review.to", { bot: name })}</p>
        {bring.count > 0 && (
          <Note tone="warn" icon={<TerminalIcon size={16} />}>
            <strong>{t("comp.review.someRun", { count: bring.count })}</strong>
            {bring.whenUsed && ` ${t("comp.review.someRunText", { bot: name })}`}
          </Note>
        )}
        {review.bot.codex && (
          <Note tone="danger" icon={<ShieldAlertIcon size={16} />}>
            {t("skills.add.codex", { name })}
          </Note>
        )}
        <ul className="kin-comp-items">
          {review.ready.map((skill) => (
            <Item
              key={skill.id}
              skill={skill}
              bot={bot}
              choice={choices[skill.id]}
              onChoice={(choice) => setChoices((now) => ({ ...now, [skill.id]: choice }))}
            />
          ))}
        </ul>
        {readMisses.length > 0 && <Missed misses={readMisses} />}
      </>
    );

  return (
    <Modal
      onClose={close}
      title={outcome ? undefined : t("comp.review.title")}
      label={t("comp.review.title")}
      bare={outcome !== null}
      className="kin-modal skills-add-sheet kin-comp-review w-full sm:w-[560px]"
    >
      <div className="kin-skill-sheet-body kin-comp-body scroll-thin" data-kin-trusted="install-confirm">
        {body}
      </div>
      {review?.bot.heard && !outcome && !failed && copy.length > 0 && <MayHear bot={name} />}
      {review && !outcome && !failed && (
        <div className="kin-comp-review-foot">
          <Pill variant="soft" onClick={close}>
            {t("skills.cancel")}
          </Pill>
          <Pill disabled={copy.length === 0} loading={busy} onClick={go}>
            <CopyIcon size={15} aria-hidden="true" />
            {busy
              ? t("comp.review.copying")
              : copy.length === 0
                ? t("comp.review.nothing")
                : strong
                  ? t("comp.review.anyway")
                  : t("comp.review.copy", { count: copy.length })}
          </Pill>
        </div>
      )}
    </Modal>
  );
}
