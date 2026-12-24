// (#120) The skills store against the real gateway, the fake T3, a mirror of GitHub on disk and a fake skills.sh: search,
// a skill's page, adding to a bot (the real `skills` package in its own process, in the gateway's sandbox), the lock, an update
// after the repository moves, Remove, a bot on another machine, and what the gateway says when skills.sh is down.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { createFixture, FIXTURE_ISOLATION } from "./fixture.mts";

type Json = any;
// Under Node's permission model the skills worker can't read what it needs; the Bun gateway (bubblewrap) is what ships.
const skip =
  FIXTURE_ISOLATION === "node-permissions"
    ? "the skills worker needs the Bun gateway's sandbox, not Node's --permission"
    : false;

async function finished(fixture: Awaited<ReturnType<typeof createFixture>>, id: string): Promise<Json> {
  for (let i = 0; i < 400; i++) {
    const { body } = await fixture.request(`/api/skills/jobs/${id}`);
    if (body.job.status !== "running") return body.job;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("the job never finished");
}

test(
  "search, a skill's page, adding, updating, removing and another machine's bot",
  { timeout: 180000, skip },
  async () => {
    const fixture = await createFixture({ scenario: "skills" });
    try {
      const popular = await fixture.request("/api/skills/search?tab=popular");
      assert.equal(popular.status, 200);
      assert.ok(popular.body.hits.some((hit: Json) => hit.skill === "pdf" && hit.official && hit.scripts === 8));
      const detail = await fixture.request("/api/skills/detail?repo=anthropics/skills&skill=pdf");
      assert.equal(detail.status, 200, JSON.stringify(detail.body));
      assert.equal(detail.body.runs.scripts.count, 8);
      assert.equal(detail.body.audit.verdict, "passed");
      const sha = detail.body.sha;

      // Commands in its text that run as it is opened, and a program with no extension: shown, and a yes first.
      const quiet = await fixture.request("/api/skills/detail?repo=vercel-labs/agent-skills&skill=daily-notes");
      assert.deepEqual([quiet.body.runs.inline, quiet.body.runs.scripts.names], [["docs/today.md"], ["bin/notes"]]);
      const wanted = { repo: "vercel-labs/agent-skills", skill: "daily-notes", sha: quiet.body.sha, bots: ["alpha"] };
      const unasked = await fixture.request("/api/skills/install", "POST", wanted);
      assert.deepEqual([unasked.status, unasked.body.code], [409, "confirm"]);

      // A commit the store never showed is not added (a commit of a fork, say).
      const forked = await fixture.request("/api/skills/install", "POST", {
        repo: "anthropics/skills",
        skill: "pdf",
        sha: "b".repeat(40),
        bots: ["alpha"],
        confirm: true,
      });
      assert.equal(forked.body.code, "stale-commit");
      // The gateway asks for a yes for a Codex bot, and starts nothing without it.
      const asked = await fixture.request("/api/skills/install", "POST", {
        repo: "anthropics/skills",
        skill: "pdf",
        sha,
        bots: ["dev"],
      });
      assert.equal(asked.status, 409);
      assert.equal(asked.body.code, "confirm");

      const started = await fixture.request("/api/skills/install", "POST", {
        repo: "anthropics/skills",
        skill: "pdf",
        sha,
        bots: ["alpha", "saude"],
      });
      assert.equal(started.status, 202, JSON.stringify(started.body));
      const job = await finished(fixture, started.body.job.id);
      assert.equal(job.status, "done", JSON.stringify(job));
      assert.deepEqual(
        job.bots.map((bot: Json) => [bot.slug, bot.state]),
        [
          ["alpha", "added"],
          ["saude", "skipped"],
        ],
      );
      const bot = path.join(fixture.root, "bots", "alpha");
      for (const folder of [".claude/skills/pdf", ".agents/skills/pdf"])
        assert.ok(existsSync(path.join(bot, folder, "SKILL.md")), folder);
      assert.equal(JSON.parse(readFileSync(path.join(bot, "skills-lock.json"), "utf8")).skills.pdf.commit, sha);
      assert.ok(
        !existsSync(path.join(fixture.root, "home", ".claude", "skills")) &&
          !existsSync(path.join(fixture.root, "home", ".agents", "skills")),
        "nothing in the owner's folders",
      );

      const listed = await fixture.request("/api/bots/alpha/skills");
      assert.deepEqual(
        listed.body.skills.map((skill: Json) => [skill.name, skill.origin, skill.modified]),
        [["pdf", "store", false]],
      );

      // The repository moves on: an update is offered, with the diff and its notes.
      const next = await fetch(`${fixture.skills!.origin}/fixture/advance?repo=anthropics/skills&skill=pdf`).then((r) =>
        r.text(),
      );
      const updates = await fixture.request("/api/bots/alpha/skills/updates");
      assert.deepEqual(
        updates.body.updates.map((u: Json) => [u.name, u.to]),
        [["pdf", next]],
      );
      const diff = await fixture.request(`/api/bots/alpha/skills/pdf/diff?to=${next}`);
      assert.ok(
        diff.body.files.some(
          (file: Json) => file.path === "scripts/pivot.py" && file.change === "added" && file.script,
        ),
      );
      assert.ok(diff.body.notes.some((note: string) => /one script now reaches for the network/.test(note)));

      // Another machine's bot: "not yet", never a failure.
      const remote = await fixture.request("/api/bots/saude/skills");
      assert.equal(remote.status, 409);
      assert.equal(remote.body.code, "remote");

      assert.deepEqual((await fixture.request("/api/bots/alpha/skills/pdf", "DELETE")).body, { removed: true });
      assert.ok(!existsSync(path.join(bot, ".claude/skills/pdf")));

      // skills.sh stops answering: the last search is shown, marked; the GitHub link still opens a skill.
      await fetch(`${fixture.skills!.origin}/fixture/mode?mode=down`);
      const old = await fixture.request("/api/skills/search?tab=popular");
      assert.equal(old.status, 200);
      assert.equal(old.body.stale?.why, "down");
      const viaLink = await fixture.request(
        `/api/skills/repo?link=${encodeURIComponent("https://github.com/anthropics/skills")}`,
      );
      assert.equal(viaLink.status, 200);
      assert.ok(viaLink.body.skills.some((skill: Json) => skill.name === "pdf"));
      assert.equal(
        (await fixture.request(`/api/skills/repo?link=${encodeURIComponent("https://gitlab.com/a/b")}`)).status,
        400,
      );
    } finally {
      await fixture.close();
    }
  },
);
