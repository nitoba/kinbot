import { useEffect, useMemo, useState } from "react";
import { ChevronLeftIcon, SearchIcon } from "../icons";
import { t } from "../lib/i18n";
import type { MessageKey } from "../../../shared/i18n/index.mts";

type EmojiGroup = { name: string; emojis: { emoji: string; name: string; slug: string }[] };

const GROUP_NAMES: Record<string, MessageKey> = {
  "Smileys & Emotion": "emoji.group.smileys",
  "People & Body": "emoji.group.people",
  "Animals & Nature": "emoji.group.animals",
  "Food & Drink": "emoji.group.food",
  "Travel & Places": "emoji.group.travel",
  Activities: "emoji.group.activities",
  Objects: "emoji.group.objects",
  Symbols: "emoji.group.symbols",
  Flags: "emoji.group.flags",
};
const groupName = (name: string) => (GROUP_NAMES[name] ? t(GROUP_NAMES[name]) : name);

// The catalog is large and rarely opened, so it stays out of the main bundle.
let catalog: Promise<EmojiGroup[]> | null = null;
function loadCatalog() {
  catalog ??= import("unicode-emoji-json/data-by-group.json").then((module) => module.default as EmojiGroup[]);
  return catalog;
}

export function EmojiPicker({ onBack, onPick }: { onBack: () => void; onPick: (emoji: string) => void }) {
  const [groups, setGroups] = useState<EmojiGroup[] | null>(null);
  const [query, setQuery] = useState("");
  useEffect(() => {
    let current = true;
    loadCatalog().then(
      (value) => {
        if (current) setGroups(value);
      },
      () => {
        catalog = null;
        if (current) setGroups([]);
      },
    );
    return () => {
      current = false;
    };
  }, []);
  const visible = useMemo(() => {
    const term = query.trim().toLowerCase();
    if (!groups || !term) return groups ?? [];
    return groups
      .map((group) => ({
        ...group,
        emojis: group.emojis.filter((item) => item.name.includes(term) || item.slug.includes(term)),
      }))
      .filter((group) => group.emojis.length);
  }, [groups, query]);
  return (
    <div className="emoji-picker" data-popover>
      <div className="emoji-picker-search">
        <button type="button" aria-label={t("emoji.back")} onClick={onBack}>
          <ChevronLeftIcon size={26} aria-hidden="true" />
        </button>
        <label>
          <SearchIcon size={18} aria-hidden="true" />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t("emoji.search")}
            aria-label={t("emoji.search")}
          />
        </label>
      </div>
      <div className="emoji-picker-scroll">
        {groups?.length === 0 && (
          <p role="alert">
            {navigator.onLine === false
              ? t("emoji.offline")
              : t("emoji.failed")}
          </p>
        )}
        {groups && groups.length > 0 && visible.length === 0 && <p>{t("emoji.none")}</p>}
        {visible.map((group) => (
          <section key={group.name} aria-label={groupName(group.name)}>
            <h3>{groupName(group.name)}</h3>
            <div>
              {group.emojis.map((item) => (
                <button
                  key={item.slug}
                  type="button"
                  aria-label={t("emoji.react", { name: item.name })}
                  onClick={() => onPick(item.emoji)}
                >
                  {item.emoji}
                </button>
              ))}
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}
