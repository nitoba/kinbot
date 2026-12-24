// (section 51) A copy whose original on the owner's computer is different now: said once in the bot's Skills window, with what changed
// and the choice to copy it again or keep the copy as it is. Nothing is updated by itself.
import { useEffect, useState } from "react";
import type { OriginalChange } from "../../../../shared/skills-computer.mts";
import { RefreshCwIcon, ShieldAlertIcon } from "../../icons";
import { fmt, t } from "../../lib/i18n";
import {
  copySkills,
  keepCopy,
  originalChange,
  originalChanges,
  runsAnything,
  type OriginalDiff,
} from "../../lib/kinbot/computerSkills";
import { toast } from "../../store";
import { Modal, Pill } from "../ui";
import { ErrorNote, Tile } from "./finish";
import { Skeleton } from "./Shimmer";
import { MayHear, RunsLines } from "./SkillsComputerReview";
import { FileChanges, Note } from "./SkillsParts";

type BotName = { slug: string; name: string };

export function OriginalChanges({
  bot,
  copies,
  onChanged,
}: {
  bot: BotName;
  /** The copies the list shows, so it is asked again when one comes or goes. */
  copies: string;
  onChanged: () => void;
}) {
  const [changes, setChanges] = useState<OriginalChange[]>([]);
  const [open, setOpen] = useState<OriginalChange | null>(null);
  const { slug } = bot;
  useEffect(() => {
    if (!copies) return;
    let live = true;
    originalChanges(slug).then(
      (found) => live && setChanges(found),
      () => {}, // Can't tell right now: no notice, and the copies go on working
    );
    return () => {
      live = false;
    };
  }, [slug, copies]);
  const keep = (name: string) =>
    keepCopy(slug, name).then(
      (left) => {
        setChanges(left);
        setOpen(null);
      },
      () => toast(t("comp.error")),
    );
  return (
    <>
      {(copies ? changes : []).map((change) => {
        const gone = change.state === "gone";
        return (
          <section key={change.name} className="kin-learn-set-row kin-comp-original">
            <Tile>
              <RefreshCwIcon size={18} />
            </Tile>
            <div>
              <strong>{t(gone ? "comp.original.gone" : "comp.original.title")}</strong>
              <span>
                {gone
                  ? t("comp.original.goneText", { name: change.name, bot: bot.name })
                  : t("comp.original.text", {
                      name: change.name,
                      bot: bot.name,
                      date: fmt.date(new Date(change.copiedAt), "date"),
                    })}
              </span>
            </div>
            <div className="kin-comp-actions">
              {!gone && (
                <Pill variant="tonal" onClick={() => setOpen(change)}>
                  {t("comp.original.see")}
                </Pill>
              )}
              <Pill variant="soft" onClick={() => void keep(change.name)}>
                {t(gone ? "comp.original.ok" : "comp.original.keep")}
              </Pill>
            </div>
          </section>
        );
      })}
      {open && (
        <OriginalSheet
          bot={bot}
          name={open.name}
          onKeep={() => void keep(open.name)}
          onClose={() => setOpen(null)}
          onCopied={() => {
            setOpen(null);
            setChanges((now) => now.filter((one) => one.name !== open.name));
            onChanged();
          }}
        />
      )}
    </>
  );
}

function OriginalSheet({
  bot,
  name,
  onKeep,
  onClose,
  onCopied,
}: {
  bot: BotName;
  name: string;
  onKeep: () => void;
  onClose: () => void;
  onCopied: () => void;
}) {
  const [diff, setDiff] = useState<OriginalDiff | null>(null);
  const [failed, setFailed] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    originalChange(bot.slug, name).then(
      (found) => live && setDiff(found),
      () => live && setFailed(true),
    );
    return () => {
      live = false;
    };
  }, [bot.slug, name]);
  const copy = () => {
    if (!diff) return;
    setBusy(true);
    copySkills(bot.slug, [{ id: diff.id, hash: diff.hash, as: name, name }])
      .then(
        ({ failed: missed }) =>
          missed[0] ? setProblem(t(`comp.problem.${missed[0].problem}`, { bot: bot.name })) : onCopied(),
        () => setProblem(t("comp.error")),
      )
      .finally(() => setBusy(false));
  };
  return (
    <Modal
      onClose={onClose}
      title={t("comp.original.sheet", { name })}
      label={t("comp.original.sheet", { name })}
      className="skills-add-sheet w-full sm:w-[500px]"
    >
      <div className="kin-skill-sheet-body" data-kin-trusted="update-diff">
        {failed ? (
          <ErrorNote>{t("comp.error")}</ErrorNote>
        ) : !diff ? (
          <Skeleton width="100%" height={90} radius={10} />
        ) : (
          <>
            <p className="kin-skill-quiet">{t("comp.original.files", { count: diff.files.length })}</p>
            <FileChanges files={diff.files} />
            <RunsLines skill={diff} bot={bot.name} />
          </>
        )}
        {problem && (
          <Note tone="danger" icon={<ShieldAlertIcon size={14} />}>
            {problem}
          </Note>
        )}
        {diff?.heard && <MayHear bot={bot.name} />}
        <div className="kin-skill-sheet-actions">
          <Pill variant="soft" onClick={onKeep}>
            {t("comp.original.keep")}
          </Pill>
          <Pill disabled={!diff} loading={busy} onClick={copy}>
            {t(diff && runsAnything(diff.runs) ? "comp.review.anyway" : "comp.original.again")}
          </Pill>
        </div>
      </div>
    </Modal>
  );
}
