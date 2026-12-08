// fork (#120): putting a staged skill into a bot's folders, and taking one out, without ever following a link a bot made.
// The `skills` package installs into a staging folder of Kinbot's own (`skills-cache/staging`), where no bot can reach and
// nothing can be swapped while a clone runs. Only then does the gateway copy the result into the bot, file by file, each write
// checking (lstat) the folders on the way down (`fork-safe-write.mts`): a link at the bot's `.claude`, `.claude/skills` or at
// the skill's own folder refuses the add instead of writing into the owner's files. Removing is the same: `rm` of a link removes
// the link, never what it points at.
import { randomUUID } from "node:crypto";
import { lstat, readdir, readFile, rename } from "node:fs/promises";
import path from "node:path";
import { folderInside, mkdirInside, removeInside, writeInside } from "./fork-safe-write.mts";
import { SKILL_FOLDERS } from "./fork-skills-source.mts";

const refuse = (message: string) => Object.assign(new Error(message), { status: 409, code: "unsafe-folder" });
const LINK_IN_THE_WAY = "A link is in the way in this bot's folder, so nothing was written.";

/** Every regular file under `dir`; a link or a special file in a staged skill is a refusal (the package already rejects links). */
async function files(dir: string, prefix = ""): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...(await files(path.join(dir, entry.name), relative)));
    else if (entry.isFile()) out.push(relative);
    else throw refuse("The staged skill holds something that isn't a plain file, so nothing was written.");
  }
  return out;
}

async function readJsonFile(file: string): Promise<Record<string, unknown>> {
  try {
    if (!(await lstat(file)).isFile()) return {};
    const parsed = JSON.parse(await readFile(file, "utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/** The bot's own `skills-lock.json` after `edit`: a copy for the `skills` CLI and for people. Never read back as a record. */
async function editBotLock(cwd: string, edit: (skills: Record<string, unknown>) => void) {
  const file = path.join(cwd, "skills-lock.json");
  const existing = await lstat(file).catch(() => null);
  if (existing && !existing.isFile())
    throw refuse("This bot's skills-lock.json isn't a plain file, so nothing was written.");
  const lock = await readJsonFile(file);
  const skills = lock.skills && typeof lock.skills === "object" ? { ...(lock.skills as Record<string, unknown>) } : {};
  edit(skills);
  await writeInside(cwd, file, `${JSON.stringify({ ...lock, version: lock.version ?? 2, skills }, null, 2)}\n`);
}

/**
 * Copies `<staged>/<folder>/<name>` into the bot's `<folder>/<name>` for both folders, replacing what was there, and merges the
 * staged lock entry into the bot's `skills-lock.json`. Returns the folders written and the entry the package recorded.
 */
export async function placeSkill(staged: string, cwd: string, name: string, signal?: AbortSignal) {
  const placed: string[] = [];
  for (const folder of SKILL_FOLDERS) {
    const from = path.join(staged, ...folder.split("/"), name);
    if (!(await lstat(from).catch(() => null))?.isDirectory())
      throw refuse("The staged skill is missing a folder, so nothing was written.");
    const parent = path.join(cwd, ...folder.split("/"));
    await mkdirInside(cwd, parent).catch((error: Error) => {
      throw refuse(error.message.includes("link") ? LINK_IN_THE_WAY : error.message);
    });
    const temp = path.join(parent, `.${name}.new-${randomUUID()}`);
    try {
      for (const file of await files(from)) {
        signal?.throwIfAborted();
        await writeInside(
          cwd,
          path.join(temp, ...file.split("/")),
          await readFile(path.join(from, ...file.split("/"))),
          0o644,
        );
      }
      // The same walk down again right before the swap: the folders are still the real ones.
      if (!(await folderInside(cwd, parent).catch(() => false))) throw refuse(LINK_IN_THE_WAY);
      await removeInside(cwd, path.join(parent, name), "tree");
      await rename(temp, path.join(parent, name));
    } catch (error) {
      await removeInside(cwd, temp, "tree").catch(() => {});
      throw error;
    }
    placed.push(`${folder}/${name}`);
  }
  const lock = await readJsonFile(path.join(staged, "skills-lock.json"));
  const entry = (lock.skills as Record<string, unknown> | undefined)?.[name];
  await editBotLock(cwd, (skills) => {
    if (entry && typeof entry === "object") skills[name] = entry;
  });
  return { folders: placed, entry: (entry ?? null) as Record<string, unknown> | null };
}

/** Takes a skill out of both folders and out of the bot's lock; a link where a folder should be is removed as a link, never followed. */
export async function removePlaced(cwd: string, name: string): Promise<boolean> {
  let removed = false;
  for (const folder of SKILL_FOLDERS) {
    const target = path.join(cwd, ...folder.split("/"), name);
    if (await lstat(target).catch(() => null)) removed = true;
    await removeInside(cwd, target, "tree").catch((error: Error) => {
      throw refuse(error.message.includes("link") ? LINK_IN_THE_WAY : error.message);
    });
  }
  await editBotLock(cwd, (skills) => void delete skills[name]).catch(() => {});
  return removed;
}
