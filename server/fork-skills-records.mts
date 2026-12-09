// fork (#120): what Kinbot itself recorded when it added a skill to a bot: the repository, the commit and the hash of what was
// copied. It lives under THREEBOT_HOME (`skills-cache/records/<bot>.json`), which an isolated bot can't write, and it is what
// "from the store", "up to date" and "changed here" are judged by. The `skills-lock.json` in the bot's own folder is a copy for
// the `skills` CLI and for people; a bot can write it, so nothing here trusts it.
import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { replaceFile } from "./fork-safe-write.mts";
import { isCommitSha, isSkillName, repoIdOrNull } from "./fork-skills-source.mts";

export type SkillRecord = {
  name: string;
  /** `owner/repo`. */
  source: string;
  commit: string;
  computedHash: string;
  installedAt: string;
};

const SLUG = /^[a-z0-9][a-z0-9-]{0,62}$/;

/** A record read from disk, or null when it isn't one: a source that isn't `owner/repo`, a commit that isn't a full SHA. */
function valid(name: string, value: unknown): SkillRecord | null {
  const entry = value as Partial<SkillRecord> | null;
  if (!entry || typeof entry !== "object" || !isSkillName(name)) return null;
  const source = repoIdOrNull(entry.source);
  if (!source || !isCommitSha(entry.commit) || typeof entry.computedHash !== "string") return null;
  return {
    name,
    source,
    commit: entry.commit,
    computedHash: entry.computedHash,
    installedAt: String(entry.installedAt ?? ""),
  };
}

export function createSkillRecords(dir: string) {
  const queues = new Map<string, Promise<unknown>>();
  const fileOf = (slug: string) => {
    if (!SLUG.test(slug)) throw Object.assign(new Error("Not a bot."), { status: 400 });
    return path.join(dir, `${slug}.json`);
  };
  async function read(slug: string): Promise<Record<string, SkillRecord>> {
    try {
      const parsed = JSON.parse(await readFile(fileOf(slug), "utf8")) as { skills?: Record<string, unknown> };
      const out: Record<string, SkillRecord> = {};
      for (const [name, value] of Object.entries(parsed.skills ?? {})) {
        const record = valid(name, value);
        if (record) out[name] = record;
      }
      return out;
    } catch {
      return {};
    }
  }
  /** One writer at a time per bot. */
  function change(slug: string, edit: (skills: Record<string, SkillRecord>) => void): Promise<void> {
    const next = (queues.get(slug) ?? Promise.resolve()).then(async () => {
      const skills = await read(slug);
      edit(skills);
      await mkdir(dir, { recursive: true });
      await replaceFile(fileOf(slug), `${JSON.stringify({ version: 1, skills }, null, 2)}\n`);
    });
    queues.set(
      slug,
      next.catch(() => {}),
    );
    return next;
  }
  return {
    get: read,
    set: (slug: string, record: SkillRecord) => change(slug, (skills) => void (skills[record.name] = record)),
    remove: (slug: string, name: string) => change(slug, (skills) => void delete skills[name]),
  };
}

export type SkillRecords = ReturnType<typeof createSkillRecords>;
