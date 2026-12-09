// (#120) The Store tab (boards "Skills store · Store" and the states sheet): a search, Popular and Official, the category
// chips, and a grid of cards. Loading is shimmer cards the size of real ones; no results says what was searched; with no
// internet it shows what the store saw last; with skills.sh down it offers "Add from a GitHub link". Results reflow with a
// soft cross-fade, and a new answer never empties the grid first.
import { clsx } from "clsx";
import { CloudOffIcon, Link2Icon, SearchXIcon, ShieldCheckIcon, WifiOffIcon } from "../../icons";
import { useState } from "react";
import { clockOf, type Hit } from "../../lib/kinbot/skillsStore";
import { useSkillsSearch } from "../../lib/kinbot/useSkillsSearch";
import { Pill } from "../ui";
import { SearchField } from "./SkillsParts";
import { Segmented } from "./Segmented";
import { Skeleton } from "./Shimmer";
import { SkillCard } from "./SkillCard";

export const CATEGORIES = [
  ["", "All"],
  ["documents", "Documents"],
  ["spreadsheets", "Spreadsheets"],
  ["email", "Email"],
  ["web", "Web"],
  ["code", "Code"],
  ["design", "Design"],
  ["finance", "Finance"],
] as const;

export function SkillsStore({
  botName,
  has,
  onOpen,
  onAdd,
  onLink,
}: {
  botName: string;
  /** Whether this bot has the skill already, by repository and name. */
  has: (hit: Hit) => boolean;
  onOpen: (hit: Hit) => void;
  onAdd: (hit: Hit) => void;
  onLink: () => void;
}) {
  const [query, setQuery] = useState("");
  const [tab, setTab] = useState<"popular" | "official">("popular");
  const [category, setCategory] = useState("");
  const search = useSkillsSearch(query, tab, category);
  const offline = search.stale?.why === "offline";
  const down = (search.status === "failed" && search.failure !== "offline") || search.stale?.why === "down";

  return (
    <div className="kin-skill-store">
      <div className="kin-skill-bar">
        <SearchField
          label="Search skills"
          placeholder="Search skills: pdf, invoices, spreadsheets…"
          value={query}
          onChange={setQuery}
        />
        <Segmented
          label="Which skills"
          className="kin-skill-tabs"
          items={[
            { id: "popular", label: "Popular" },
            { id: "official", label: "Official" },
          ]}
          value={tab}
          onChange={setTab}
        />
      </div>
      <div className="kin-skill-chips" role="group" aria-label="Category">
        {CATEGORIES.map(([id, label]) => (
          <button
            key={id}
            type="button"
            className="kin-skill-chip"
            aria-pressed={category === id}
            onClick={() => setCategory(id)}
          >
            {label}
          </button>
        ))}
      </div>

      {offline && (
        <p className="kin-skill-banner" role="status">
          <WifiOffIcon size={14} aria-hidden="true" />
          Offline · showing the store from {clockOf(search.stale!.at)}. Adding needs a connection.
        </p>
      )}
      {down && (
        <div className="kin-skill-banner is-warn" role="alert">
          <CloudOffIcon size={14} aria-hidden="true" />
          <span>skills.sh isn't answering. Try again, or add from a GitHub link.</span>
          <span className="kin-skill-banner-actions">
            <Pill variant="soft" onClick={search.retry}>
              Try again
            </Pill>
            <Pill onClick={onLink}>Add from a link</Pill>
          </span>
        </div>
      )}
      {search.status === "failed" && search.failure === "offline" && (
        <p className="kin-skill-banner" role="status">
          <WifiOffIcon size={14} aria-hidden="true" />
          Offline, and the store has nothing saved yet. Installed skills keep working.
        </p>
      )}

      {search.status === "loading" && (
        <div className="kin-skill-grid shimmer-container" aria-busy="true" aria-label="Loading skills">
          {[0, 1, 2, 3, 4, 5].map((card) => (
            <Skeleton key={card} width="100%" height={150} radius={12} />
          ))}
        </div>
      )}
      {search.status === "ready" && search.hits.length > 0 && (
        <div className={clsx("kin-skill-grid", search.refreshing && "is-refreshing")}>
          {search.hits.map((hit, index) => (
            <SkillCard
              key={`${hit.repo}@${hit.skill}`}
              hit={hit}
              index={index}
              added={has(hit)}
              canAdd={!offline && !down}
              onOpen={() => onOpen(hit)}
              onAdd={() => onAdd(hit)}
            />
          ))}
        </div>
      )}
      {search.status === "ready" && search.hits.length === 0 && (
        <div className="kin-skill-none" role="status">
          <SearchXIcon size={20} aria-hidden="true" />
          <strong>{query.trim() ? `No skills for “${query.trim()}”` : "No skills here yet"}</strong>
          <span>Try fewer words, or add one from a GitHub link.</span>
          <Pill variant="soft" onClick={onLink}>
            Add from a GitHub link
          </Pill>
        </div>
      )}

      <div className="kin-skill-foot">
        <span className="kin-skill-foot-note">
          <ShieldCheckIcon size={13} aria-hidden="true" />
          From skills.sh, pinned to a commit. Nothing runs when you add a skill.
        </span>
        <button type="button" className="kin-skill-link" onClick={onLink}>
          <Link2Icon size={13} aria-hidden="true" />
          Add from a GitHub link
        </button>
      </div>
      <span className="kin-skill-sr" aria-live="polite">
        {search.status === "ready" ? `${search.hits.length} skills for ${botName}` : ""}
      </span>
    </div>
  );
}
