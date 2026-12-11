// (#120) The Store tab (boards "Skills store · Store" and the states sheet): a search, Popular and Official, the category
// chips, and a grid of cards. Loading is shimmer cards the size of real ones; no results says what was searched; with no
// internet it shows what the store saw last; with skills.sh down it offers "Add from a GitHub link". Results reflow with a
// soft cross-fade, and a new answer never empties the grid first.
import { ScrollStrip } from "./ScrollStrip";
import { clsx } from "clsx";
import { CheckIcon, CloudOffIcon, InfoIcon, Link2Icon, SearchXIcon, WifiOffIcon } from "../../icons";
import { useState } from "react";
import { t } from "../../lib/i18n";
import { clockOf, type Hit } from "../../lib/kinbot/skillsStore";
import { useSkillsSearch } from "../../lib/kinbot/useSkillsSearch";
import { Pill } from "../ui";
import { SearchField } from "./SkillsParts";
import { Segmented } from "./Segmented";
import { Skeleton } from "./Shimmer";
import { SkillCard } from "./SkillCard";
import { Tile } from "./finish";

/** The store's categories: the id skills.sh knows, and the person's word for it. */
export const categories = () =>
  [
    ["", t("skills.category.all")],
    ["documents", t("skills.category.documents")],
    ["spreadsheets", t("skills.category.spreadsheets")],
    ["email", t("skills.category.email")],
    ["web", t("skills.category.web")],
    ["code", t("skills.category.code")],
    ["design", t("skills.category.design")],
    ["finance", t("skills.category.finance")],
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
          label={t("skills.store.search")}
          placeholder={t("skills.store.searchPlaceholder")}
          value={query}
          onChange={setQuery}
        />
        <Segmented
          label={t("skills.store.which")}
          className="kin-skill-tabs"
          items={[
            { id: "popular", label: t("skills.store.popular") },
            { id: "official", label: t("skills.store.official") },
          ]}
          value={tab}
          onChange={setTab}
        />
      </div>
      <ScrollStrip className="kin-skill-chips" role="group" aria-label={t("skills.store.category")}>
        {categories().map(([id, label]) => (
          <button
            key={id}
            type="button"
            className="kin-skill-chip"
            aria-pressed={category === id}
            onClick={() => setCategory(id)}
          >
            {category === id && <CheckIcon size={14} aria-hidden="true" />}
            {label}
          </button>
        ))}
      </ScrollStrip>

      {offline && (
        <p className="kin-skill-banner" role="status">
          <WifiOffIcon size={14} aria-hidden="true" />
          {t("skills.store.offlineStale", { time: clockOf(search.stale!.at) })}
        </p>
      )}
      {/* With something to show, a line over it; with nothing, the state fills the place of the cards (state sheet 33). */}
      {down && search.status !== "failed" && (
        <div className="kin-skill-banner is-warn" role="alert">
          <CloudOffIcon size={14} aria-hidden="true" />
          <span>{t("skills.store.down")}</span>
          <span className="kin-skill-banner-actions">
            <Pill variant="soft" onClick={search.retry}>
              {t("skills.tryAgain")}
            </Pill>
            <Pill onClick={onLink}>{t("skills.store.addByLinkShort")}</Pill>
          </span>
        </div>
      )}
      {search.status === "failed" && (
        <div className="kin-skill-banner is-empty" role={down ? "alert" : "status"}>
          <Tile size={52} tint={down ? "warn" : undefined}>
            {down ? <CloudOffIcon size={24} /> : <WifiOffIcon size={24} />}
          </Tile>
          <strong>{down ? t("skills.store.downTitle") : t("skills.store.offlineTitle")}</strong>
          <span>{down ? t("skills.store.down") : t("skills.store.offlineEmpty")}</span>
          <span className="kin-skill-banner-actions">
            <Pill variant="soft" onClick={search.retry}>
              {t("skills.tryAgain")}
            </Pill>
            {down && <Pill onClick={onLink}>{t("skills.store.addByLinkShort")}</Pill>}
          </span>
        </div>
      )}

      {search.status === "loading" && (
        <div className="kin-skill-grid shimmer-container" aria-busy="true" aria-label={t("skills.store.loading")}>
          {[0, 1, 2, 3, 4, 5].map((card) => (
            <Skeleton key={card} width="100%" height={190} radius={20} />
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
          <Tile size={52}>
            <SearchXIcon size={24} />
          </Tile>
          <strong>
            {query.trim() ? t("skills.store.noneFor", { query: query.trim() }) : t("skills.store.noneYet")}
          </strong>
          <span>{t("skills.store.noneHint")}</span>
          <Pill variant="soft" onClick={onLink}>
            {t("skills.store.addByLink")}
          </Pill>
        </div>
      )}

      <div className="kin-skill-foot">
        <span className="kin-skill-foot-note">
          <InfoIcon size={14} aria-hidden="true" />
          {t("skills.store.note")}
        </span>
        <button type="button" className="kin-skill-link" onClick={onLink}>
          <Link2Icon size={16} aria-hidden="true" />
          {t("skills.store.addByLinkShort")}
        </button>
      </div>
      <span className="kin-skill-sr" aria-live="polite">
        {search.status === "ready" ? t("skills.store.count", { count: search.hits.length, name: botName }) : ""}
      </span>
    </div>
  );
}
