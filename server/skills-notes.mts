// (#120) What is said over a change's list of files. Apart from skills-tree.mts, which the bots' sandbox runs too: the words aren't there.
import { tr } from "./owner-language.mts";
import { usesNetwork } from "./skills-source.mts";
import { hiddenPrograms, readText, type FileChange } from "./skills-tree.mts";

/** Plain-words notes, in the owner's language, on a change that matter more than the line counts: what now runs by itself, new scripts, and ones that now reach for the network. */
export async function changeNotes(before: string, after: string, changes: readonly FileChange[]): Promise<string[]> {
  const notes: string[] = [];
  const now = changes
    .filter((change) => change.change !== "removed")
    .map(({ path: file }) => ({ path: file, size: 0 }));
  const [found, had] = await Promise.all([hiddenPrograms(after, now), hiddenPrograms(before, now)]);
  // It runs with nobody asked, so it comes first; one that did already isn't news.
  if (found.inline.some((file) => !had.inline.includes(file))) notes.push(tr("skills.note.inline"));
  const programs = new Set([
    ...changes.filter((change) => change.script).map((change) => change.path),
    ...found.programs,
  ]);
  const added = changes.filter(
    ({ path: file, change }) =>
      programs.has(file) && (change === "added" || (found.programs.includes(file) && !had.programs.includes(file))),
  );
  if (added.length) notes.push(tr("skills.note.programs", { count: added.length }));
  let newNetwork = 0;
  for (const change of changes.filter((c) => programs.has(c.path) && c.change !== "removed")) {
    const text = await readText(after, change.path, 60_000);
    const was = change.change === "added" ? null : await readText(before, change.path, 60_000);
    if (text !== null && usesNetwork(text) && !(was !== null && usesNetwork(was))) newNetwork++;
  }
  if (newNetwork) notes.push(tr("skills.note.network", { count: newNetwork }));
  return notes;
}
