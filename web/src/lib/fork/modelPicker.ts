// fork: what the Model picker lists (delivery 8, frame "07 · Modal · Model picker"). Threebot's picker had a tab per
// provider and a Favorites tab; the frame adds "All" and puts the provider chips under the search. The list, its
// search ranking and the favorites key are Threebot's; only the "All" scope is new.
import { applyModelPreferences, rankModelPickerSearch } from "../modelPicker";
import type { Provider, ProviderModel, ProviderModelPreferences } from "../types";

/** Where T3's picker (and so Threebot's) keeps the starred models; the same key keeps every star already set. */
export const FAVORITES_KEY = "threebot:favorite-models";

export type ListedItem = {
  model: ProviderModel;
  instanceId: string;
  driver: string;
  displayName: string;
};

/** "all" and "favorites" mix providers; any other tab is a provider instance's id. */
export type ModelTab = string;

export function readFavoriteKeys(): Set<string> {
  try {
    const raw = localStorage.getItem(FAVORITES_KEY);
    if (!raw) return new Set();
    const parsed: unknown = JSON.parse(raw);
    return new Set(Array.isArray(parsed) ? parsed.filter((key): key is string => typeof key === "string") : []);
  } catch {
    return new Set();
  }
}

export function writeFavoriteKeys(keys: Set<string>) {
  try {
    localStorage.setItem(FAVORITES_KEY, JSON.stringify(Array.from(keys)));
  } catch {
    // Private mode or a full disk: the stars last for this session only.
  }
}

export const favoriteKey = (instanceId: string, slug: string) => `${instanceId}:${slug}`;

/** The tab the picker opens on: the provider of the model in use, else the first one, else Favorites. */
export function initialTab(providers: Provider[], currentInstanceId: string | undefined): ModelTab {
  return currentInstanceId ?? providers[0]?.instanceId ?? "favorites";
}

/** Models T3 hides stay hidden in every scope; the query is ranked the way T3's picker ranks it. */
export function listModels({
  providers,
  preferences,
  tab,
  query,
  favorites,
}: {
  providers: Provider[];
  preferences: ProviderModelPreferences;
  tab: ModelTab;
  query: string;
  favorites: ReadonlySet<string>;
}): ListedItem[] {
  const mixed = tab === "all" || tab === "favorites";
  const scope = mixed ? providers : [providers.find((p) => p.instanceId === tab) ?? providers[0]].filter((p) => !!p);
  const items: ListedItem[] = scope.flatMap((p) =>
    applyModelPreferences(p.models, preferences[p.instanceId])
      .filter((model) => tab !== "favorites" || favorites.has(favoriteKey(p.instanceId, model.slug)))
      .map((model) => ({ model, instanceId: p.instanceId, driver: p.driver, displayName: p.displayName })),
  );
  if (!query.trim()) return items;
  return rankModelPickerSearch(items, query, (item) => ({
    driver: item.driver,
    providerDisplayName: item.displayName,
    name: item.model.name,
    shortName: item.model.shortName,
    subProvider: item.model.subProvider,
    isFavorite: favorites.has(favoriteKey(item.instanceId, item.model.slug)),
  }));
}
