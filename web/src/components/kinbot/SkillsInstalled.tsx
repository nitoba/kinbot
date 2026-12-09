// (#120) The Installed tab (board "Skills store · Installed"): what this bot knows, in three groups: from the store (with its
// commit; "Update available" with Update, "Changed here" with See changes, and Remove), added by hand (never touched; the
// folder to open) and from the AI provider (what T3 reports, with Copy). Remove slides the row out and leaves Undo in its
// place for five seconds; only when they are up is the skill really taken out.
import { clsx } from "clsx";
import { HandIcon, Link2Icon, RefreshCwIcon, ShieldAlertIcon, ShieldCheckIcon } from "../../icons";
import { useEffect, useRef, useState } from "react";
import { removeInstalled, type InstalledSkill, type SkillUpdate } from "../../lib/kinbot/skillsStore";
import type { ProviderSkill } from "../../lib/skillsApi";
import { copyText } from "../../lib/t3";
import { toast } from "../../store";
import { Pill } from "../ui";
import { SkillIcon } from "./SkillIcon";
import { SearchField } from "./SkillsParts";
import { SkillRow } from "./Skills";
import { Skeleton } from "./Shimmer";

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
  const text = query.trim().toLowerCase();
  const match = (name: string, description: string) => !text || `${name} ${description}`.toLowerCase().includes(text);
  const own = (installed ?? []).filter((skill) => match(skill.name, skill.description));
  const store = own.filter((skill) => skill.origin === "store");
  const hand = own.filter((skill) => skill.origin === "hand");
  const names = new Set((installed ?? []).map((skill) => skill.name));
  const fromProvider = (provider ?? []).filter(
    (skill) => !names.has(skill.name) && match(skill.title, `${skill.description} ${skill.provider}`),
  );

  const finish = (name: string) => {
    window.clearTimeout(timers.current.get(name));
    timers.current.delete(name);
    pending.current.delete(name);
    void removeInstalled(slug, name).then(onRemoved, () => toast(`Couldn't remove ${name}`));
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
          <span>Removed “{skill.name}”.</span>
          <Pill variant="soft" onClick={() => undo(skill.name)}>
            Undo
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
          <span className="kin-skill-mono kin-skill-sub">
            {skill.origin === "store"
              ? `${skill.repo ?? ""}${skill.commit ? ` · ${skill.commit.slice(0, 7)}` : ""}`
              : (skill.folders[0] ?? "")}
          </span>
        </div>
        {skill.origin === "hand" ? (
          <>
            <span className="kin-skill-badge">Added by hand</span>
            <Pill
              variant="soft"
              onClick={() =>
                void copyText(skill.folders[0] ?? "").then(
                  () => toast("Folder path copied"),
                  () => toast("Couldn't copy"),
                )
              }
            >
              Copy path
            </Pill>
          </>
        ) : (
          <>
            {skill.bypassesNever && (
              <span
                className="kin-skill-badge is-warn is-never"
                title={`It pre-approves ${skill.allowedTools}, which goes around this bot's "Never" rule. Remove it to keep the rule whole.`}
              >
                <ShieldAlertIcon size={12} aria-hidden="true" />
                Goes around a Never rule
              </span>
            )}
            {update && <span className="kin-skill-badge is-ok kin-skill-pulse">Update available</span>}
            {skill.modified && <span className="kin-skill-badge is-warn">Changed here</span>}
            {update && <Pill onClick={() => onUpdate(skill, update)}>Update</Pill>}
            {skill.modified && !update && (
              <Pill variant="soft" onClick={() => onChanges(skill)}>
                See changes
              </Pill>
            )}
            <button
              type="button"
              className="kin-skill-remove"
              onClick={() => remove(skill.name)}
              aria-label={`Remove ${skill.name}`}
            >
              Remove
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
          label="Find in skills"
          placeholder={`Find in ${botName}'s skills`}
          value={query}
          onChange={onQuery}
        />
      </div>
      <div className="kin-skill-strip">
        <span className="kin-skill-foot-note">
          <ShieldCheckIcon size={13} aria-hidden="true" />
          From skills.sh, pinned to a commit. Nothing runs when you add a skill.
        </span>
        {!remote && (
          <button type="button" className="kin-skill-link" onClick={onLink}>
            <Link2Icon size={13} aria-hidden="true" />
            Add from a GitHub link
          </button>
        )}
      </div>
      <div className="kin-skill-list">
        {error && (
          <p role="alert" className="kin-skill-error">
            <span>{error}</span>
            <Pill variant="soft" onClick={onRetry}>
              Retry
            </Pill>
          </p>
        )}
        {(installed === null || provider === null) && !error && (
          <div className="shimmer-container flex flex-col gap-2" aria-hidden="true">
            {[0, 1, 2, 3].map((n) => (
              <Skeleton key={n} width="100%" height={52} radius={8} />
            ))}
          </div>
        )}
        {store.length > 0 && <Group title="From the store">{store.map(row)}</Group>}
        {hand.length > 0 && <Group title="Added by hand">{hand.map(row)}</Group>}
        {fromProvider.length > 0 && (
          <Group title="From the AI provider">
            {fromProvider.map((skill) => (
              <SkillRow key={skill.key} skill={skill} />
            ))}
          </Group>
        )}
        {installed !== null &&
          provider !== null &&
          store.length + hand.length + fromProvider.length === 0 &&
          !error && (
            <p className="kin-skill-empty">No skills{query ? " match your search" : " reported for this workspace"}.</p>
          )}
      </div>
      {onRefresh && !remote && (
        <div className="kin-skill-foot">
          <span className="kin-skill-foot-note">Workspace skills appear when T3 has a snapshot for this bot.</span>
          <Pill
            variant="soft"
            className="kin-skill-refresh"
            disabled={refreshing}
            aria-busy={refreshing || undefined}
            onClick={onRefresh}
          >
            <RefreshCwIcon size={13} aria-hidden="true" />
            {refreshing ? "Refreshing workspace skills…" : "Refresh workspace skills"}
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
      {children}
    </section>
  );
}
