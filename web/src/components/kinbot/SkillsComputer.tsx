// (section 51) The "From your computer" tab of a bot's Skills window: the owner's own skills of Claude Code and Codex, one line for
// one that is in both. They mark which ones, and for which bot; "Check and copy" opens what each can run before anything is copied.
import { clsx } from "clsx";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { ComputerSkill } from "../../../../shared/skills-computer.mts";
import { ChevronDownIcon, FolderOpenIcon, TerminalIcon, TriangleAlertIcon } from "../../icons";
import { t } from "../../lib/i18n";
import { listComputerSkills, matching, type AppFilter } from "../../lib/kinbot/computerSkills";
import { isRemoteBot } from "../../lib/kinbot/remoteBot";
import { useNarrow } from "../../lib/kinbot/useNarrow";
import { useApp } from "../../store";
import { Avatar } from "../Avatar";
import { Pill } from "../ui";
import { Checkbox } from "./Checkbox";
import { ErrorNote, Tile } from "./finish";
import { Segmented } from "./Segmented";
import { Select } from "./Select";
import { Skeleton } from "./Shimmer";
import { SkillIcon } from "./SkillIcon";
import { SkillsComputerReview } from "./SkillsComputerReview";
import { SearchField } from "./SkillsParts";

const appsText = (apps: ComputerSkill["apps"]) => t(apps.length > 1 ? "comp.both" : `comp.${apps[0]!}`);

function Row({ skill, on, onToggle }: { skill: ComputerSkill; on: boolean; onToggle: () => void }) {
  const off = skill.problem !== null;
  return (
    <li>
      <label className="kin-comp-row" data-on={on ? "" : undefined} data-off={off ? "" : undefined}>
        <Checkbox checked={on} disabled={off} onChange={onToggle} aria-label={t("comp.pick", { name: skill.name })} />
        <SkillIcon name={skill.name} />
        <span className="kin-comp-copy">
          <strong>{skill.name}</strong>
          {skill.description && <span dir="auto">{skill.description}</span>}
        </span>
        <span className="kin-comp-facts">
          {skill.problem ? (
            <span className="kin-comp-warn">
              <TriangleAlertIcon size={14} aria-hidden="true" />
              {t(`comp.problem.${skill.problem}`)}
            </span>
          ) : skill.big ? (
            <span className="kin-comp-warn">
              <TriangleAlertIcon size={14} aria-hidden="true" />
              {t("comp.files", { count: skill.files })}
            </span>
          ) : (
            skill.runs && (
              <span className="kin-comp-warn">
                <TerminalIcon size={14} aria-hidden="true" />
                {t("comp.runs")}
              </span>
            )
          )}
          <span className="kin-comp-app">{appsText(skill.apps)}</span>
        </span>
      </label>
    </li>
  );
}

export function SkillsComputer({
  slug,
  onStore,
  onChanged,
}: {
  slug: string;
  onStore: () => void;
  onChanged: () => void;
}) {
  const bots = useApp((state) => state.bots);
  const narrow = useNarrow();
  const [skills, setSkills] = useState<ComputerSkill[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [query, setQuery] = useState("");
  const [app, setApp] = useState<AppFilter>("all");
  const [all, setAll] = useState(false);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [to, setTo] = useState(slug);
  const [checking, setChecking] = useState(false);
  const read = useCallback(() => listComputerSkills().then(setSkills, () => setFailed(true)), []);
  useEffect(() => void read(), [read]);
  const load = () => {
    setFailed(false);
    setSkills(null);
    void read();
  };

  const here = useMemo(() => Object.values(bots).filter((bot) => !isRemoteBot(bot) && !bot.hidden), [bots]);
  const found = matching(skills ?? [], app, query);
  const first = narrow ? 5 : 6;
  // What is marked stays in sight, however far down the list it is.
  const shown = all || query ? found : found.filter((skill, index) => index < first || picked.has(skill.id));
  const count = picked.size;
  const target = bots[to] ?? bots[slug];
  const toggle = (id: string) =>
    setPicked((now) => {
      const next = new Set(now);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  if (failed)
    return (
      <div className="kin-comp-state">
        <ErrorNote onRetry={load}>{t("comp.failed")}</ErrorNote>
      </div>
    );
  if (skills?.length === 0)
    return (
      <div className="kin-skill-none">
        <Tile size={44}>
          <FolderOpenIcon size={22} />
        </Tile>
        <strong>{t("comp.none")}</strong>
        <span>{t("comp.noneText")}</span>
        <span className="kin-comp-actions">
          <Pill variant="tonal" onClick={onStore}>
            {t("comp.openStore")}
          </Pill>
          <Pill variant="soft" onClick={load}>
            {t("comp.again")}
          </Pill>
        </span>
      </div>
    );
  const of = (name: AppFilter) => matching(skills ?? [], name, "").length;
  return (
    <div className="kin-comp">
      <div className="kin-skill-bar">
        <SearchField
          label={t("comp.find")}
          placeholder={skills ? t("comp.findIn", { count: skills.length }) : t("comp.find")}
          value={query}
          onChange={setQuery}
        />
        <Segmented
          label={t("comp.which")}
          className="kin-skill-tabs kin-comp-apps"
          items={[
            { id: "all", label: t("comp.all"), count: of("all") },
            { id: "claude", label: t("comp.claude"), count: of("claude") },
            { id: "codex", label: t("comp.codex"), count: of("codex") },
          ]}
          value={app}
          onChange={setApp}
        />
      </div>
      <div className="kin-comp-scroll scroll-thin">
        {!skills && (
          <div className="shimmer-container flex flex-col gap-2" role="status" aria-label={t("comp.loading")}>
            {[0, 1, 2, 3, 4].map((n) => (
              <Skeleton key={n} width="100%" height={64} radius={16} />
            ))}
          </div>
        )}
        {skills && (
          <ul className="kin-comp-list">
            {shown.map((skill) => (
              <Row key={skill.id} skill={skill} on={picked.has(skill.id)} onToggle={() => toggle(skill.id)} />
            ))}
          </ul>
        )}
        {skills && found.length === 0 && <p className="kin-skill-empty">{t("comp.noMatch")}</p>}
        {found.length > shown.length && (
          <button type="button" className="kin-comp-more" onClick={() => setAll(true)}>
            {t("comp.more", { count: found.length - shown.length })}
            <ChevronDownIcon size={14} aria-hidden="true" />
          </button>
        )}
      </div>
      <footer className="kin-comp-foot">
        <div className="kin-comp-said" aria-live="polite">
          <strong>{t("comp.picked", { count })}</strong>
          <span>{t("comp.note")}</span>
        </div>
        {here.length > 1 && (
          <Select
            value={to}
            onChange={setTo}
            aria-label={t("comp.toBot")}
            className="kin-comp-to"
            options={here.map((bot) => ({
              value: bot.slug,
              typed: bot.name,
              label: (
                <span className="kin-comp-bot">
                  <small>{t("comp.to")}</small>
                  <Avatar
                    shape={bot.shape}
                    color={bot.color}
                    material={bot.material}
                    picture={bot.avatarImage}
                    size={24}
                  />
                  {bot.name}
                </span>
              ),
            }))}
          />
        )}
        <Pill className={clsx("kin-comp-go")} disabled={count === 0 || !target} onClick={() => setChecking(true)}>
          {narrow ? t("comp.checkTo", { count, bot: target?.name ?? "" }) : t("comp.check")}
        </Pill>
      </footer>
      {checking && target && (
        <SkillsComputerReview
          bot={target}
          skills={(skills ?? []).filter((skill) => picked.has(skill.id))}
          onClose={(copied) => {
            setChecking(false);
            if (copied) {
              setPicked(new Set());
              onChanged();
            }
          }}
        />
      )}
    </div>
  );
}
