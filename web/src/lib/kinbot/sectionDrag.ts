// (#89) Dragging a bot from one sidebar section to another. This is the part that needs no page: which sections a bot can be
import { t } from "../i18n.ts";
// dropped into, where the keyboard's next step goes, and what a drop saves. It saves what "Move to" saves, so the two
// can't disagree; "Move to" stays the way that needs no drag (and the one on a phone).

/** The group the sidebar makes of the bots no section holds. A section can't be called this (it is the sidebar's own word). */
export const UNASSIGNED = "Unassigned";

type Group = { name: string };

/** The sections a bot can go to, in the order the sidebar shows them, and Unassigned last. None while there is no section to go to. */
export function dropTargets(groups: readonly Group[]): string[] {
  const named = groups.map((group) => group.name).filter((name) => name && name !== UNASSIGNED);
  return named.length ? [...named, UNASSIGNED] : [];
}

/**
 * Whether a section's heading is in the sidebar: it has a bot, or "Show everything in the sidebar" is on, or a bot is being dragged
 * (an empty section is still a place to drop it). The group with no name has no heading and is not asked.
 */
export const sectionShows = (group: { bots: readonly unknown[] }, showAll: boolean, dragging: boolean) =>
  group.bots.length > 0 || showAll || dragging;

/** Whether dragging means anything: there is a section to go to. */
export const dragEnabled = (groups: readonly Group[]) => dropTargets(groups).length > 0;

/**
 * The group a bot is shown in: its section's name, Unassigned for a bot no section holds, and null for a pinned bot (shown above
 * every section). "" is the sidebar's own name for the only group when no section exists at all.
 */
export function groupOf(
  groups: readonly (Group & { bots: readonly { slug: string }[] })[],
  slug: string,
): string | null {
  const found = groups.find((group) => group.bots.some((bot) => bot.slug === slug));
  if (!found) return null;
  return found.name || UNASSIGNED;
}

/** Where Alt+ArrowDown (1) and Alt+ArrowUp (-1) send a bot from the group it is in: the next or previous target, or null at the end. */
export function stepTarget(from: string | null, targets: readonly string[], step: 1 | -1): string | null {
  const at = from === null ? -1 : targets.indexOf(from);
  if (step === 1) return targets[at + 1] ?? null;
  return at > 0 ? targets[at - 1] : null;
}

/** What `updateBot` saves for a drop: the section (null for Unassigned), and a pinned bot isn't pinned any more, as in "Move to". */
export const sectionPatch = (target: string): { section: string | null; pinned: false } => ({
  section: target === UNASSIGNED ? null : target,
  pinned: false,
});

/** What a screen reader hears after a move (the live region next to the list). */
export const movedLine = (name: string, target: string) => t("sm.moved", { name, target });
/** ...and when the keys can't take it further. */
export const edgeLine = (name: string, step: 1 | -1) => t(step === 1 ? "sm.edgeLast" : "sm.edgeFirst", { name });

/** How far the pointer goes before a press is a drag and not a click. */
export const DRAG_THRESHOLD = 6;
/** The distance from the list's top or bottom edge where it scrolls on its own while a bot is dragged. */
export const EDGE_SCROLL_ZONE = 36;

/** How many pixels the list scrolls this frame: up (negative) or down near an edge, none elsewhere, faster closer to it. */
export function edgeScroll(pointerY: number, top: number, bottom: number, zone = EDGE_SCROLL_ZONE, max = 14): number {
  if (pointerY < top + zone) return -Math.ceil((max * Math.min(zone, top + zone - pointerY)) / zone);
  if (pointerY > bottom - zone) return Math.ceil((max * Math.min(zone, pointerY - (bottom - zone))) / zone);
  return 0;
}
