// (#120) The Installed tab (board "Skills store · Installed"): what this bot knows, in three groups: from the store (with its
// commit; "Update available" with Update, "Changed here" with See changes, and Remove), added by hand (never touched; the
// folder to open) and from the AI provider (what T3 reports, with Copy). Remove slides the row out and leaves Undo in its
// place for five seconds; only when they are up is the skill really taken out.
import { clsx } from "clsx";
import { HandIcon, InfoIcon, Link2Icon, RefreshCwIcon, ShieldAlertIcon } from "../../icons";
import { useEffect, useRef, useState } from "react";
import { t } from "../../lib/i18n";
import { removeInstalled, type InstalledSkill, type SkillUpdate } from "../../lib/kinbot/skillsStore";
import type { ProviderSkill } from "../../lib/skillsApi";
import { copyText } from "../../lib/t3";
import { toast } from "../../store";
import { Pill } from "../ui";
import { SkillOfferSettings } from "./SkillOfferSettings";
import { OriginalChanges } from "./SkillsOriginal";
import { SkillIcon } from "./SkillIcon";
import { SearchField } from "./SkillsParts";
import { SkillRow } from "./Skills";
import { Skeleton } from "./Shimmer";
import { foldIncludes } from "../../../../shared/fold.mts";

export const UNDO_MS = 5000;
export const SLIDE_MS = 200;

export function SkillsInstalled({
  slug,
  botName,
  installed,
  updates,
  provider,
  remote,
  error,
  onRetry,
  onUpdate,
  onChanges,
  onLink,
  onRemoved,
  onRefresh,
  refreshing,
  query,
  onQuery,
}: {
  slug: string;
  botName: string;
  /** null while it loads. */
  installed: InstalledSkill[] | null;
  updates: SkillUpdate[];
  provider: ProviderSkill[] | null;
  remote: boolean;
  error: string;
  onRetry: () => void;
  onUpdate: (skill: InstalledSkill, to: SkillUpdate) => void;
  onChanges: (skill: InstalledSkill) => void;
  onLink: () => void;
  onRemoved: () => void;
  /** Asks T3 to read the bot's folder again (Kinbot's "Refresh workspace skills"); null when the bot has no model to ask with. */
  onRefresh: (() => void) | null;
  refreshing: boolean;
  query: string;
  onQuery: (value: string) => void;
}) {
  const [leaving, setLeaving] = useState<Record<string, "out" | "undo">>({});
  const timers = useRef(new Map<string, number>());
  const pending = useRef(new Set<string>());
  const text = query.trim();
  const match = (name: string, description: string) => foldIncludes(`${name} ${description}`, text);
  const own = (installed ?? []).filter((skill) => match(skill.name, skill.description));
  const store = own.filter((skill) => skill.origin === "store");
  const hand = own.filter((skill) => skill.origin === "hand");
  const copied = own.filter((skill) => skill.origin === "computer");
  const names = new Set((installed ?? []).map((skill) => skill.name));
  const fromProvider = (provider ?? []).filter(
    (skill) => !names.has(skill.name) && match(skill.title, `${skill.description} ${skill.provider}`),
  );

  const finish = (name: string) => {
    window.clearTimeout(timers.current.get(name));
    timers.current.delete(name);
    pending.current.delete(name);
    void removeInstalled(slug, name).then(onRemoved, () => toast(t("skills.installed.removeFailed", { name })));
  };
  // Closing the dialog doesn't leave a removal half done: what was waiting for its five seconds is taken out now.
  const flush = useRef(finish);
  useEffect(() => {
    flush.current = finish;
  });
  useEffect(
    () => () => {
      for (const name of pending.current) flush.current(name);
    },
    [],
  );
  const remove = (name: string) => {
    // The row slides out to the left (200 ms), then Undo stands where it was.
    setLeaving((current) => ({ ...current, [name]: "out" }));
    window.setTimeout(
      () => setLeaving((current) => (name in current ? { ...current, [name]: "undo" } : current)),
      SLIDE_MS,
    );
    pending.current.add(name);
    timers.current.set(
      name,
      window.setTimeout(() => finish(name), UNDO_MS),
    );
  };
  const undo = (name: string) => {
    window.clearTimeout(timers.current.get(name));
    timers.current.delete(name);
    pending.current.delete(name);
    setLeaving((current) => {
      const { [name]: _gone, ...rest } = current;
      return rest;
    });
  };

  const row = (skill: InstalledSkill) => {
    const update = updates.find((candidate) => candidate.name === skill.name);
    if (leaving[skill.name] === "undo") {
      return (
        <div key={skill.name} className="kin-skill-row kin-skill-undo" role="status">
          <span>{t("skills.installed.removed", { name: skill.name })}</span>
          <Pill variant="soft" onClick={() => undo(skill.name)}>
            {t("skills.undo")}
          </Pill>
        </div>
      );
    }
    return (
      <div
        key={skill.name}
        className={clsx("kin-skill-row kin-skill-own", update && "has-update")}
        data-skill={skill.name}
        data-leaving={leaving[skill.name] === "out" ? "" : undefined}
      >
        {skill.origin === "hand" ? (
          <span className="kin-skill-mark" aria-hidden="true">
            <HandIcon size={17} />
          </span>
        ) : (
          <SkillIcon name={skill.name} />
        )}
        <div className="kin-skill-text">
          <span className="kin-skill-name">{skill.name}</span>
          {skill.description && (
            <span className="kin-skill-desc" dir="auto">
              {skill.description}
            </span>
          )}
          {/* Its third line: that a new version is there (in green, as the state sheet says it), or where it is from. */}
          {update ? (
            <span className="kin-skill-sub is-new">{t("skills.installed.updateAvailable")}</span>
          ) : (
            <span className="kin-skill-mono kin-skill-sub">
              {skill.origin === "computer" ? (
                <span className="kin-skill-sub-word">{t("comp.copied")}</span>
              ) : skill.origin === "store" ? (
                `${skill.repo ?? ""}${skill.commit ? ` · ${skill.commit.slice(0, 7)}` : ""}`
              ) : (
                <>
                  <span className="kin-skill-sub-word">{t("skills.installed.byHand")}</span> · {skill.folders[0] ?? ""}
                </>
              )}
            </span>
          )}
        </div>
        {skill.origin === "hand" ? (
          <>
            <Pill
              variant="soft"
              onClick={() =>
                void copyText(skill.folders[0] ?? "").then(
                  () => toast(t("skills.installed.pathCopied")),
                  () => toast(t("skills.installed.copyFailed")),
                )
              }
            >
              {t("skills.installed.copyPath")}
            </Pill>
          </>
        ) : (
          <>
            {skill.bypassesNever && (
              <span
                className="kin-skill-badge is-warn is-never"
                title={t("skills.installed.neverTitle", { tools: skill.allowedTools ?? "" })}
              >
                <ShieldAlertIcon size={12} aria-hidden="true" />
                {t("skills.installed.never")}
              </span>
            )}
            {skill.modified && <span className="kin-skill-badge is-warn">{t("skills.installed.changedHere")}</span>}
            {update && (
              <Pill variant="soft" onClick={() => onUpdate(skill, update)}>
                {t("skills.update")}
              </Pill>
            )}
            {skill.modified && !update && skill.origin === "store" && (
              <Pill variant="soft" onClick={() => onChanges(skill)}>
                {t("skills.installed.seeChanges")}
              </Pill>
            )}
            <button
              type="button"
              className="kin-skill-remove"
              onClick={() => remove(skill.name)}
              aria-label={t("skills.installed.removeNamed", { name: skill.name })}
            >
              {t("skills.installed.remove")}
            </button>
          </>
        )}
      </div>
    );
  };

  return (
    <div className="kin-skill-installed">
      <div className="kin-skill-bar">
        <SearchField
          label={t("skills.installed.find")}
          placeholder={t("skills.installed.findIn", { name: botName })}
          value={query}
          onChange={onQuery}
        />
      </div>
      <div className="kin-skill-strip">
        <span className="kin-skill-foot-note">
          <InfoIcon size={14} aria-hidden="true" />
          {t("skills.store.note")}
        </span>
        {!remote && (
          <button type="button" className="kin-skill-link" onClick={onLink}>
            <Link2Icon size={16} aria-hidden="true" />
            {t("skills.store.addByLinkShort")}
          </button>
        )}
      </div>
      <div className="kin-skill-list">
        {error && (
          <p role="alert" className="kin-skill-error">
            <span>{error}</span>
            <Pill variant="soft" onClick={onRetry}>
              {t("skills.retry")}
            </Pill>
          </p>
        )}
        {!remote && !text && (
          <OriginalChanges
            bot={{ slug, name: botName }}
            copies={copied.map((skill) => skill.name).join("\n")}
            onChanged={onRemoved}
          />
        )}
        {!remote && !text && <SkillOfferSettings slug={slug} botName={botName} />}
        {(installed === null || provider === null) && !error && (
          <div className="shimmer-container flex flex-col gap-2" aria-hidden="true">
            {[0, 1, 2, 3].map((n) => (
              <Skeleton key={n} width="100%" height={52} radius={8} />
            ))}
          </div>
        )}
        {store.length > 0 && <Group title={t("skills.installed.fromStore")}>{store.map(row)}</Group>}
        {copied.length > 0 && <Group title={t("comp.group")}>{copied.map(row)}</Group>}
        {hand.length > 0 && <Group title={t("skills.installed.byHandGroup")}>{hand.map(row)}</Group>}
        {fromProvider.length > 0 && (
          <Group title={t("skills.installed.fromProvider")}>
            {fromProvider.map((skill) => (
              <SkillRow key={skill.key} skill={skill} />
            ))}
          </Group>
        )}
        {installed !== null &&
          provider !== null &&
          store.length + copied.length + hand.length + fromProvider.length === 0 &&
          !error && (
            <p className="kin-skill-empty">{query ? t("skills.installed.noMatch") : t("skills.installed.empty")}</p>
          )}
      </div>
      {onRefresh && !remote && (
        <div className="kin-skill-foot">
          <span className="kin-skill-foot-note">{t("skills.installed.snapshotNote")}</span>
          <Pill
            variant="soft"
            className="kin-skill-refresh"
            disabled={refreshing}
            aria-busy={refreshing || undefined}
            onClick={onRefresh}
          >
            <RefreshCwIcon size={13} aria-hidden="true" />
            {refreshing ? t("skills.installed.refreshing") : t("skills.installed.refresh")}
          </Pill>
        </div>
      )}
    </div>
  );
}

function Group({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="kin-skill-group">
      <h4 className="kin-skill-eyebrow">{title}</h4>
      <div className="kin-skill-group-card">{children}</div>
    </section>
  );
}
