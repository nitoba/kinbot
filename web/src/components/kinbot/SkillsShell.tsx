// (#120) The Skills dialog of a bot (boards "Skills store · Installed / Store / Detail", and the phone boards): the bot's face
// and name, two tabs (Installed and Store), and the screens under them: the grid, one skill's page, the GitHub link, and the sheets
// that add, update or look at a change. A bot on another machine gets the "not yet" card in place of the Store. On a phone the dialog is
// a whole page: the back arrow, the tabs across, one column of cards, and "Add to <bot>" pinned at the bottom of a skill's page.
import { XIcon } from "../../icons";
import { useCallback, useEffect, useMemo, useState } from "react";
import { t } from "../../lib/i18n";
import { botTokens } from "../../lib/kinbot/botTokens";
import {
  getDetail,
  getInstalled,
  getUpdates,
  type Detail,
  type Hit,
  type InstalledSkill,
  type SkillUpdate,
} from "../../lib/kinbot/skillsStore";
import { useNarrow } from "../../lib/kinbot/useNarrow";
import type { ProviderSkill } from "../../lib/skillsApi";
import type { Bot } from "../../lib/types";
import { Avatar } from "../Avatar";
import { IconButton, Modal, Pill } from "../ui";
import { Segmented } from "./Segmented";
import { SkillAdd, type AddTarget } from "./SkillAdd";
import { SkillDetail } from "./SkillDetail";
import { SkillLink } from "./SkillLink";
import { SkillsComputer } from "./SkillsComputer";
import { SkillsInstalled } from "./SkillsInstalled";
import { SkillsStore } from "./SkillsStore";
import { SkillUpdate as UpdateSheet } from "./SkillUpdate";

type Screen =
  | { kind: "grid" }
  | { kind: "detail"; hit: Pick<Hit, "repo" | "skill" | "official" | "installs" | "description"> }
  | { kind: "link" };
type Sheet =
  | { kind: "add"; target: AddTarget; slug: string }
  | { kind: "update"; skill: InstalledSkill; to: string | null }
  | null;

export function SkillsShell({
  bot,
  remote: listedRemote,
  provider,
  providerError,
  onRetry,
  onRefresh,
  refreshing,
  initialQuery,
  onClose,
}: {
  bot: Bot;
  remote: boolean;
  /** What T3 reports for this bot; null while it loads. */
  provider: ProviderSkill[] | null;
  providerError: string;
  onRetry: () => void;
  /** Asks T3 to read the bot's folder again; null when the bot has no model to ask with. */
  onRefresh: (() => void) | null;
  refreshing: boolean;
  initialQuery: string;
  onClose: () => void;
}) {
  const [tab, setTab] = useState<"installed" | "store" | "computer">("installed");
  const [screen, setScreen] = useState<Screen>({ kind: "grid" });
  const [sheet, setSheet] = useState<Sheet>(null);
  const [loadedSkills, setInstalled] = useState<InstalledSkill[] | null>(null);
  const [updates, setUpdates] = useState<SkillUpdate[]>([]);
  const [installedError, setInstalledError] = useState("");
  const [version, setVersion] = useState(0);
  const [query, setQuery] = useState(initialQuery);
  // The gateway has the last word on where a bot lives: its 409 "remote" turns the store into the "not yet" card.
  const [answeredRemote, setAnsweredRemote] = useState(false);
  const remote = listedRemote || answeredRemote;
  // A bot on another machine has nothing of the store's to list.
  const installed = useMemo(() => (remote ? [] : loadedSkills), [remote, loadedSkills]);

  const load = useCallback(() => {
    if (listedRemote) return;
    getInstalled(bot.slug).then(
      (skills) => {
        setInstalled(skills);
        setInstalledError("");
        getUpdates(bot.slug).then(setUpdates, () => setUpdates([]));
      },
      (error: { code?: string | null }) => {
        if (error?.code === "remote") return setAnsweredRemote(true);
        setInstalledError(t("skills.shell.readFailed"));
      },
    );
  }, [bot.slug, listedRemote]);
  useEffect(load, [load, version]);
  const changed = useCallback(() => {
    setVersion((n) => n + 1);
    onRefresh?.();
  }, [onRefresh]);

  const has = useMemo(() => {
    const names = new Set(
      (installed ?? [])
        .filter((skill) => skill.origin === "store")
        .map((skill) => `${skill.repo}@${skill.name}`.toLowerCase()),
    );
    return (hit: Hit) => names.has(`${hit.repo}@${hit.skill}`.toLowerCase());
  }, [installed]);

  /** `forSlug` is the bot the sheet starts with ticked: this one, or another one from a skill's "Who has it". */
  const openAdd = (repo: string, skill: string, known?: Detail, forSlug: string = bot.slug) => {
    setSheet({ kind: "add", target: { repo, skill, detail: known ?? null, detailError: null }, slug: forSlug });
    if (known) return;
    getDetail(repo, skill).then(
      (detail) =>
        setSheet((current) =>
          current?.kind === "add" && current.target.repo === repo && current.target.skill === skill
            ? { kind: "add", target: { repo, skill, detail, detailError: null }, slug: current.slug }
            : current,
        ),
      (error: Error) =>
        setSheet((current) =>
          current?.kind === "add" && current.target.repo === repo && current.target.skill === skill
            ? { kind: "add", target: { repo, skill, detail: null, detailError: error.message }, slug: current.slug }
            : current,
        ),
    );
  };

  const count =
    (installed?.length ?? 0) +
    (provider?.filter((skill) => !(installed ?? []).some((own) => own.name === skill.name)).length ?? 0);
  const narrow = useNarrow();
  const title = t("skills.shell.title", { name: bot.name });

  return (
    <Modal onClose={onClose} bare label={title} className="skills-sheet skills-page kin-skills w-full sm:w-[960px]">
      <header className="kin-skill-header" style={botTokens(bot.color)}>
        <Avatar shape={bot.shape} color={bot.color} material={bot.material} picture={bot.avatarImage} size={40} />
        <div className="kin-skill-header-text">
          <h2 className="kin-skill-title">{title}</h2>
          <p>{t("skills.shell.subtitle", { name: bot.name })}</p>
        </div>
        <Segmented
          label={t("skills.shell.tabs")}
          className="kin-skill-seg"
          items={[
            { id: "installed", label: t("skills.shell.installed"), count },
            { id: "store", label: t("skills.shell.store") },
            { id: "computer", label: t(narrow ? "comp.tabShort" : "comp.tab") },
          ]}
          value={tab}
          onChange={(next) => {
            setTab(next);
            setScreen({ kind: "grid" });
          }}
        />
        <IconButton className="kin-skill-close" onClick={onClose} aria-label={t("skills.close")}>
          <XIcon size={16} />
        </IconButton>
      </header>

      <div className="kin-skill-body" key={tab + screen.kind}>
        {tab === "installed" &&
          (screen.kind === "link" ? (
            <SkillLink
              onBack={() => setScreen({ kind: "grid" })}
              onPick={(repo, skill) => (
                setTab("store"),
                setScreen({ kind: "detail", hit: { repo, skill, official: false, installs: 0, description: null } })
              )}
            />
          ) : (
            <SkillsInstalled
              slug={bot.slug}
              botName={bot.name}
              installed={installed}
              updates={updates}
              provider={provider}
              remote={remote}
              error={installedError || providerError}
              onRetry={() => (providerError ? onRetry() : load())}
              onUpdate={(skill, to) => setSheet({ kind: "update", skill, to: to.to })}
              onChanges={(skill) => setSheet({ kind: "update", skill, to: null })}
              onLink={() => setScreen({ kind: "link" })}
              onRemoved={changed}
              onRefresh={onRefresh}
              refreshing={refreshing}
              query={query}
              onQuery={setQuery}
            />
          ))}
        {tab === "computer" && !remote && (
          <SkillsComputer slug={bot.slug} onStore={() => setTab("store")} onChanged={changed} />
        )}
        {tab !== "installed" && remote && (
          <div className="kin-skill-remote" role="status">
            <h3 className="kin-skill-sheet-title">{t("skills.shell.remote.title", { name: bot.name })}</h3>
            <p>{t("skills.shell.remote.text")}</p>
            <Pill onClick={() => setTab("installed")}>{t("skills.shell.remote.ok")}</Pill>
          </div>
        )}
        {tab === "store" && !remote && screen.kind === "grid" && (
          <SkillsStore
            botName={bot.name}
            has={has}
            onOpen={(hit) => setScreen({ kind: "detail", hit })}
            onAdd={(hit) => openAdd(hit.repo, hit.skill)}
            onLink={() => setScreen({ kind: "link" })}
          />
        )}
        {tab === "store" && !remote && screen.kind === "detail" && (
          <SkillDetail
            hit={screen.hit}
            botName={bot.name}
            botColor={bot.color}
            version={version}
            canAdd
            onBack={() => setScreen({ kind: "grid" })}
            onAdd={(detail, forSlug) => openAdd(screen.hit.repo, screen.hit.skill, detail, forSlug)}
          />
        )}
        {tab === "store" && !remote && screen.kind === "link" && (
          <SkillLink
            onBack={() => setScreen({ kind: "grid" })}
            onPick={(repo, skill) =>
              setScreen({ kind: "detail", hit: { repo, skill, official: false, installs: 0, description: null } })
            }
          />
        )}
      </div>

      {sheet?.kind === "add" && (
        <SkillAdd target={sheet.target} currentSlug={sheet.slug} onClose={() => setSheet(null)} onChanged={changed} />
      )}
      {sheet?.kind === "update" && (
        <UpdateSheet
          slug={bot.slug}
          skill={sheet.skill}
          to={sheet.to}
          onClose={() => setSheet(null)}
          onChanged={changed}
        />
      )}
    </Modal>
  );
}

/** The Skills dialog when there is no bot yet: skills belong to a bot, so there is nothing to list or add to. */
export function SkillsNoBot({ onClose }: { onClose: () => void }) {
  return (
    <Modal
      onClose={onClose}
      bare
      label={t("skills.noBot.title")}
      className="skills-sheet kin-skills w-full sm:w-[480px]"
    >
      <header className="kin-skill-header">
        <div className="kin-skill-header-text">
          <h2 className="kin-skill-title">{t("skills.noBot.title")}</h2>
          <p>{t("skills.noBot.text")}</p>
        </div>
        <IconButton className="kin-skill-close" onClick={onClose} aria-label={t("skills.close")}>
          <XIcon size={16} />
        </IconButton>
      </header>
      <div className="kin-skill-foot">
        <span className="kin-skill-foot-note">{t("skills.noBot.none")}</span>
        <Pill onClick={onClose}>{t("skills.close")}</Pill>
      </div>
    </Modal>
  );
}
