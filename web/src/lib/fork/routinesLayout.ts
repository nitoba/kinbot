// fork (#148): how the Routines page fits its width. The editor docks beside the list only when the list keeps enough
// room for a routine's name; otherwise it overlays the list as a sheet. A row lays its last runs, state and next run out
// in columns only when they leave the name its minimum; otherwise they go on a line under the name, as on a phone.
// The row's fixed parts are here so the arithmetic and the drawing use the same numbers.

/** The docked editor's width. */
export const EDITOR_PX = 440;

/** A row's parts that don't grow, in px: its padding and border, the face and its gap, the switch and its gap. */
export const ROW_FRAME = { padding: 28 + 2, face: 32 + 14, toggle: 36 + 12 } as const;

/** The columns of a wide row: last runs, state, next run (which may shrink to `nextMin` and wrap), and their gaps. */
export const ROW_COLUMNS = { health: 104, status: 120, next: 150, nextMin: 96, gap: 14 } as const;

/** A routine's name never gets less than this. */
export const TITLE_MIN_PX = 200;

/** The list's own side padding (px-5). */
export const LIST_PADDING_PX = 40;

/** The narrowest list that still reads well with the meta line under the name. */
export const LIST_MIN_PX = 520;

export type RoutinesLayout = { editor: "docked" | "overlay"; rows: "columns" | "stacked" };

/** Room the name gets in a row of `rowWidth` px laid out as `rows`. */
export function titleRoom(rowWidth: number, rows: RoutinesLayout["rows"]): number {
  const frame = ROW_FRAME.padding + ROW_FRAME.face + ROW_FRAME.toggle;
  const columns =
    rows === "columns" ? ROW_COLUMNS.health + ROW_COLUMNS.status + ROW_COLUMNS.nextMin + 3 * ROW_COLUMNS.gap : 0;
  return Math.max(0, rowWidth - frame - columns);
}

/** How rows of a list `listWidth` px wide (padding included) are laid out. */
export function rowsFor(listWidth: number): RoutinesLayout["rows"] {
  return titleRoom(listWidth - LIST_PADDING_PX, "columns") >= TITLE_MIN_PX ? "columns" : "stacked";
}

/** The page's layout at `pageWidth` px. A phone has its own (list and editor take turns), so this is for wider screens. */
export function routinesLayout(pageWidth: number): RoutinesLayout {
  const editor = pageWidth - EDITOR_PX >= LIST_MIN_PX ? "docked" : "overlay";
  return { editor, rows: rowsFor(editor === "docked" ? pageWidth - EDITOR_PX : pageWidth) };
}
