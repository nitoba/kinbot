// Text for comparing, not for showing: lowercase and without accents, so "anuncio" finds "anúncio" and "ACAO" finds "ação".
// The searches of the app (the web page and the gateway) use this one function; a search that shows where it matched
// (the marks in chat results) uses `fold` in web/src/lib/kinbot/chatSearch.ts, which also keeps where each letter came from.

/** The text with accents taken off (NFD, then marks dropped) and lowercased. Not for display. */
export const fold = (text: string): string => text.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase();

/** Whether `text` holds `query`, ignoring case and accents. An empty query matches everything. */
export const foldIncludes = (text: string | null | undefined, query: string): boolean => {
  const needle = fold(query.trim());
  return !needle || (!!text && fold(text).includes(needle));
};
