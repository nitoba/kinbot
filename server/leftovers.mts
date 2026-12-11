// (#175) A hidden folder or file renamed before isolation went on (`mv .botapp .botapp.old`) keeps what it held, and
// the wrapper hides only the names it knows: the copy stays readable to a bot. Health lists such copies, so the person can
// delete them. Only in the folders a bot can read (KINBOT_HOME and the bots' folder); nothing is deleted here.
import { readdirSync } from "node:fs";
import path from "node:path";
import type { IsolationPlan } from "./isolation.mts";

/** A name is a copy of `name` when it starts with it and goes on after a separator: `.botapp.old`, `machines~`, `.env bak`. */
const copyOf = (entry: string, name: string) =>
  entry.length > name.length && entry.startsWith(name) && /^[.~_\- (]/.test(entry.slice(name.length));

const within = (root: string, file: string) => {
  const relative = path.relative(root, file);
  return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
};

/** The copies, by full path, of what `plan` hides inside the folders a bot can read. */
export function findLeftovers(
  plan: Pick<IsolationPlan, "hideDirs" | "hideFiles" | "appDir" | "botsRoot" | "noSwappableLinks">,
) {
  const roots = [plan.noSwappableLinks[0]!, plan.botsRoot].map((root) => path.resolve(root)); // KINBOT_HOME comes first
  const hidden = [...plan.hideDirs, ...plan.hideFiles, plan.appDir]
    .map((file) => path.resolve(file))
    .filter((file) => roots.some((root) => within(root, file)));
  const known = new Set(hidden);
  const byFolder = new Map<string, Set<string>>();
  for (const file of hidden) {
    const names = byFolder.get(path.dirname(file)) ?? new Set<string>();
    names.add(path.basename(file));
    byFolder.set(path.dirname(file), names);
  }
  const found: string[] = [];
  for (const [dir, names] of byFolder) {
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry);
      if (!known.has(full) && [...names].some((name) => copyOf(entry, name))) found.push(full);
    }
  }
  return found.toSorted();
}
