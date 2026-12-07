// fork: where a dialog puts focus when it opens. Threebot focused the first control, which is the × in the header (or "Got it"),
// so every dialog opened with a blue focus ring on a button nobody had pressed. The boards show none. A dialog opens on its
// first text field (the person is about to type there, and the caret says so), or on the panel itself when it has none: Tab then
// walks the controls in order, and Esc still closes it.
const FIELD =
  'input:not([type="checkbox"]):not([type="radio"]):not([type="button"]):not([type="submit"]):not([type="file"]), textarea, select, [contenteditable="true"]';

/** The element a dialog should focus when it opens, from its focusable elements in order; null means the panel. */
export function openingFocus(elements: readonly HTMLElement[]): HTMLElement | null {
  return elements.find((element) => element.matches(FIELD)) ?? null;
}
