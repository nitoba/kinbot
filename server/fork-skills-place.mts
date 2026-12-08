// fork (#120): putting a reviewed skill into a bot's folders, and taking one out. The source is the copy the store showed
// (`skills-cache/trees`, where no bot can write). The copy goes file by file, each write checking (lstat) the folders on the way
// down (`fork-safe-write.mts`): a link at the bot's `.claude`, `.claude/skills` or at the skill's own folder refuses the add.
// Those checks alone leave a race (a bot swapping `.claude` for a link between the check and the write), so with bots isolated
// this file runs as a helper inside a sandbox of the bot's own (`fork-skills-placer.mts`), where a link reaches only what the
// bot already reaches. Removing is the same: `rm` of a link removes the link, never what it points at.
import { randomUUID } from "node:crypto";
import { lstat, readdir, readFile, rename } from "node:fs/promises";
import path from "node:path";
import { folderInside, mkdirInside, removeInside, writeInside } from "./fork-safe-write.mts";
import { SKILL_FOLDERS, isSkillName } from "./fork-skills-source.mts";
import { hashCovers } from "./fork-skills-tree.mts";

const refuse = (message: string) => Object.assign(new Error(message), { status: 409, code: "unsafe-folder" });
const LINK_IN_THE_WAY = "A link is in the way in this bot's folder, so nothing was written.";
export const NO_FOLDER = "This bot's folder isn't there, so nothing was written.";

/**
 * Every regular file under `dir` that the skill's hash covers (`hashCovers`): exactly what was checked against the package's
 * record is copied, never a `.git` or a `metadata.json` nobody checked. A link or a special file in a staged skill is a
 * refusal (the package already rejects links).
 */
async function files(dir: string, prefix = ""): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (!hashCovers(entry.name, entry.isDirectory())) continue;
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
 * Copies the reviewed skill folder `source` into the bot's `<folder>/<name>` for both folders, replacing what was there, and
 * puts `entry` (what the store recorded for that commit) into the bot's `skills-lock.json`. Returns the folders written.
 */
export async function placeSkill(
  source: string,
  cwd: string,
  name: string,
  entry: Record<string, unknown>,
  signal?: AbortSignal,
) {
  const placed: string[] = [];
  if (!(await lstat(source).catch(() => null))?.isDirectory())
    throw refuse("The reviewed skill is missing, so nothing was written.");
  // The bot's folder is there already, a real folder: inside the sandbox a path that isn't (a link in the owner's home, which
  // is an empty tmpfs there) would be made in the tmpfs, and the copy would vanish with the sandbox while saying it worked.
  if (!(await lstat(cwd).catch(() => null))?.isDirectory())
    throw Object.assign(new Error(NO_FOLDER), { status: 409, code: "no-folder" });
  const list = await files(source);
  for (const folder of SKILL_FOLDERS) {
    const parent = path.join(cwd, ...folder.split("/"));
    await mkdirInside(cwd, parent).catch((error: Error) => {
      throw refuse(error.message.includes("link") ? LINK_IN_THE_WAY : error.message);
    });
    const temp = path.join(parent, `.${name}.new-${randomUUID()}`);
    try {
      for (const file of list) {
        signal?.throwIfAborted();
        await writeInside(
          cwd,
          path.join(temp, ...file.split("/")),
          await readFile(path.join(source, ...file.split("/"))),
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
  await editBotLock(cwd, (skills) => void (skills[name] = entry));
  return { folders: placed };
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

export type PlaceRequest =
  | { op: "place"; source: string; cwd: string; name: string; entry: Record<string, unknown> }
  | { op: "remove"; cwd: string; name: string };

/** One request, for the helper process `fork-skills-placer.mts` starts inside the bot's sandbox. */
export async function runPlaceRequest(request: PlaceRequest): Promise<unknown> {
  if (!isSkillName(request.name)) throw refuse("That skill's name isn't one Kinbot can use.");
  if (!path.isAbsolute(request.cwd)) throw refuse("A bot's folder is an absolute path.");
  if (request.op === "place") return placeSkill(request.source, request.cwd, request.name, request.entry);
  if (request.op === "remove") return { removed: await removePlaced(request.cwd, request.name) };
  throw refuse("Unknown request.");
}

// The helper: one JSON request on stdin, one JSON line out (`{ ok, value }` or `{ ok: false, code, message }`).
if (process.argv[1] && path.basename(process.argv[1]) === "fork-skills-place.mts") {
  let input = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk: string) => (input += chunk));
  process.stdin.on("end", () => {
    let request: PlaceRequest;
    try {
      request = JSON.parse(input);
    } catch {
      process.stdout.write(`${JSON.stringify({ ok: false, code: "bad-request", message: "Unreadable request." })}\n`);
      return process.exit(1);
    }
    runPlaceRequest(request).then(
      (value) => {
        process.stdout.write(`${JSON.stringify({ ok: true, value })}\n`);
        process.exit(0);
      },
      (error: { code?: unknown; message?: unknown }) => {
        process.stdout.write(
          `${JSON.stringify({ ok: false, code: typeof error?.code === "string" ? error.code : "failed", message: String(error?.message ?? error) })}\n`,
        );
        process.exit(1);
      },
    );
  });
}
