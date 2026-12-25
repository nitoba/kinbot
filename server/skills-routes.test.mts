// (#120) The store's HTTP routes: what they validate, the confirmations they enforce, and what they say for a bot on
// another machine.
import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { Unread } from "./skills-tree.mts";
import { test, type TestContext } from "node:test";
import type { Bot } from "./main-bot.mts";
import { createSkillsRoutes, driverOf } from "./skills-routes.mts";
import type { Job } from "./skills-bots.mts";

const SHA = "c".repeat(40);
const bot = (slug: string, extra: Record<string, unknown> = {}) =>
  ({
    slug,
    name: slug,
    workspaceRoot: `/bots/${slug}`,
    model: { instanceId: "claudeAgent" },
    ...extra,
  }) as unknown as Bot;

async function serve(
  t: TestContext,
  {
    audit = { verdict: "passed" } as unknown,
    bots = [bot("atlas"), bot("dev", { model: { instanceId: "codex" } }), bot("vps", { remote: true })],
    sameOrigin = true,
    power = { inline: false, hooks: false, allowedTools: null as string | null, unread: null as Unread | null },
    never = [] as string[],
    offered = true,
  } = {},
) {
  const started: unknown[] = [];
  const removed: string[] = [];
  const changed: string[] = [];
  const jobs = {
    start: (input: any) => {
      started.push(input);
      return {
        id: "job1",
        status: "running",
        steps: { fetched: "active", checked: "waiting", copying: "waiting", recording: "waiting", telling: "waiting" },
        bots: [],
        repo: input.repo,
        skill: input.skill,
        sha: input.sha,
        startedAt: 0,
        error: null,
        files: null,
      } as Job;
    },
    get: (id: string) =>
      id === "job1"
        ? ({
            id,
            status: "done",
            steps: { fetched: "done", checked: "done", copying: "done", recording: "done", telling: "done" },
            bots: [],
          } as unknown as Job)
        : null,
    cancel: (id: string) => id === "job1",
  };
  const routes = createSkillsRoutes({
    store: {
      detail: async (input: any) => ({ detail: input }),
      repoSkills: async (link: unknown) => ({ link }),
      where: async (_repo: string, _skill: string, _sha: string, list: { slug: string }[]) =>
        list.map((item) => ({
          slug: item.slug,
          has: item.slug === "atlas",
          commit: item.slug === "atlas" ? SHA : null,
          upToDate: item.slug === "atlas",
        })),
      installed: async (_slug: string, cwd: string) => {
        if (cwd.includes("boom")) throw new Error("spawn bun ENOENT /home/owner/secret");
        return [
          { name: "pdf", cwd, allowedTools: null },
          { name: "git", cwd, allowedTools: "Bash" },
        ];
      },
      updates: async () => [],
      diff: async (_slug: string, _cwd: string, name: string, to: string | null) => ({ name, to }),
      permissionsOf: async () => power,
      remove: async (_slug: string, cwd: string, name: string) => (removed.push(`${cwd}:${name}`), { removed: true }),
      stage: async () => "",
    } as never,
    catalog: {
      search: async (input: any) => ({ hits: [input], stale: null }),
      audit: async () => audit,
      wasOffered: async () => offered,
    } as never,
    hasNeverRule: async (slug) => never.includes(slug),
    jobs: jobs as never,
    getBot: async (slug) => bots.find((b) => b.slug === slug) ?? null,
    listBots: async () => bots,
    isRemote: async (b) => Boolean((b as { remote?: boolean }).remote),
    send: (res: ServerResponse, status: number, body: unknown, headers = {}) => {
      res.writeHead(status, { "content-type": "application/json", ...headers });
      res.end(JSON.stringify(body));
    },
    readBody: async (req: IncomingMessage) => {
      let text = "";
      for await (const chunk of req) text += chunk;
      return JSON.parse(text || "{}");
    },
    requireJson: () => {},
    checkOrigin: () => sameOrigin,
    changed: (slug) => changed.push(slug),
  });
  const server = createServer(async (req, res) => {
    if (await routes.handle(req, res, new URL(req.url!, "http://x"))) return;
    res.writeHead(404);
    res.end("{}");
  }).listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  t.after(() => void server.close());
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = async (method: string, path: string, body?: unknown) => {
    const response = await fetch(base + path, {
      method,
      headers: { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, body: (await response.json()) as any };
  };
  return { call, started, removed, changed };
}

test("search passes the tab, the words and the category along; detail and where validate their inputs", async (t) => {
  const s = await serve(t);
  assert.deepEqual((await s.call("GET", "/api/skills/search?q=pdf&tab=official&category=web")).body.hits, [
    { query: "pdf", tab: "official", category: "web" },
  ]);
  assert.equal((await s.call("GET", "/api/skills/search")).body.hits[0].tab, "popular");
  assert.equal((await s.call("GET", "/api/skills/where?repo=anthropics/skills&skill=..%2Fx")).status, 400);
  assert.equal((await s.call("GET", "/api/skills/where?repo=https://gitlab.com/a/b&skill=pdf")).status, 400);
  const where = await s.call("GET", `/api/skills/where?repo=anthropics/skills&skill=pdf&sha=${SHA}`);
  assert.deepEqual(
    where.body.bots.map((b: any) => [b.slug, b.has, b.remote, b.driver]),
    [
      ["atlas", true, false, "claude"],
      ["dev", false, false, "codex"],
      ["vps", false, true, "claude"],
    ],
  );
});

test("adding starts a job at the pinned commit for the bots named, and tells the others on another machine 'not yet'", async (t) => {
  const s = await serve(t);
  const done = await s.call("POST", "/api/skills/install", {
    repo: "anthropics/skills",
    skill: "pdf",
    sha: SHA,
    bots: ["atlas", "vps"],
  });
  assert.equal(done.status, 202);
  assert.equal(done.body.job.at, 1);
  assert.deepEqual(s.started[0], {
    repo: "anthropics/skills",
    skill: "pdf",
    sha: SHA,
    bots: [{ slug: "atlas", cwd: "/bots/atlas" }],
    skipped: [{ slug: "vps", message: "Skills for bots on another machine come later." }],
  });
  const onlyRemote = await s.call("POST", "/api/skills/install", {
    repo: "anthropics/skills",
    skill: "pdf",
    sha: SHA,
    bots: ["vps"],
  });
  assert.equal(onlyRemote.status, 409);
  assert.equal(onlyRemote.body.code, "remote");
  assert.equal(s.started.length, 1);
});

test("adding refuses a bad source, skill, commit or bot list before any job starts", async (t) => {
  const s = await serve(t);
  const good = { repo: "anthropics/skills", skill: "pdf", sha: SHA, bots: ["atlas"] };
  for (const bad of [
    { repo: "/etc" },
    { repo: "https://gitlab.com/a/b" },
    { skill: "Not Safe" },
    { skill: "../x" },
    { sha: "main" },
    { sha: SHA.slice(0, 7) },
    { bots: [] },
    { bots: "atlas" },
    { bots: [5] },
    { bots: ["nobody"] },
  ]) {
    const response = await s.call("POST", "/api/skills/install", { ...good, ...bad });
    assert.ok([400, 404].includes(response.status), JSON.stringify([bad, response]));
  }
  assert.equal(s.started.length, 0);
});

test("a Codex bot and a medium or high audit each need a yes, and the gateway asks even if the app didn't", async (t) => {
  const s = await serve(t, { audit: { verdict: "medium" } });
  const body = { repo: "anthropics/skills", skill: "pdf", sha: SHA, bots: ["atlas", "dev"] };
  const asked = await s.call("POST", "/api/skills/install", body);
  assert.equal(asked.status, 409);
  assert.equal(asked.body.code, "confirm");
  assert.deepEqual(asked.body.reasons, [
    { kind: "codex", slug: "dev" },
    { kind: "risk", verdict: "medium" },
  ]);
  assert.equal(s.started.length, 0);
  assert.equal(
    (await s.call("POST", "/api/skills/install", { ...body, confirm: "yes" })).status,
    409,
    "only a true confirms",
  );
  assert.equal((await s.call("POST", "/api/skills/install", { ...body, confirm: true })).status, 202);
  const quiet = await serve(t, { audit: { verdict: "passed" } });
  assert.equal((await quiet.call("POST", "/api/skills/install", { ...body, bots: ["atlas"] })).status, 202);
  const unknown = await serve(t, { audit: null });
  assert.equal(
    (await unknown.call("POST", "/api/skills/install", { ...body, bots: ["atlas"] })).status,
    202,
    "an audit that couldn't be asked is shown as such, not a block",
  );
});

test("a change from another site is refused", async (t) => {
  const s = await serve(t, { sameOrigin: false });
  assert.equal(
    (await s.call("POST", "/api/skills/install", { repo: "a/b", skill: "pdf", sha: SHA, bots: ["atlas"] })).status,
    403,
  );
  assert.equal((await s.call("DELETE", "/api/bots/atlas/skills/pdf")).status, 403);
  assert.equal((await s.call("POST", "/api/skills/jobs/job1/cancel")).status, 403);
  assert.equal((await s.call("GET", "/api/skills/search?q=pdf")).status, 200);
});

test("a job can be read and cancelled by its id; an unknown one is 404", async (t) => {
  const s = await serve(t);
  assert.equal((await s.call("GET", "/api/skills/jobs/job1")).body.job.at, 5);
  assert.equal((await s.call("GET", "/api/skills/jobs/nope")).status, 404);
  assert.deepEqual((await s.call("POST", "/api/skills/jobs/job1/cancel")).body, { cancelled: true });
  assert.deepEqual((await s.call("POST", "/api/skills/jobs/other/cancel")).body, { cancelled: false });
});

test("a bot's skills: listed, checked for updates, diffed, removed; another machine's bot says 'not yet' on all of it", async (t) => {
  const s = await serve(t);
  assert.deepEqual((await s.call("GET", "/api/bots/atlas/skills")).body.skills, [
    { name: "pdf", cwd: "/bots/atlas", allowedTools: null, bypassesNever: false },
    { name: "git", cwd: "/bots/atlas", allowedTools: "Bash", bypassesNever: false },
  ]);
  assert.deepEqual((await s.call("GET", "/api/bots/atlas/skills/updates")).body, { updates: [] });
  assert.deepEqual((await s.call("GET", `/api/bots/atlas/skills/pdf/diff?to=${SHA}`)).body, { name: "pdf", to: SHA });
  assert.equal((await s.call("GET", "/api/bots/atlas/skills/pdf/diff?to=main")).status, 400);
  assert.deepEqual((await s.call("DELETE", "/api/bots/atlas/skills/pdf")).body, { removed: true });
  assert.deepEqual(s.removed, ["/bots/atlas:pdf"]);
  assert.deepEqual(s.changed, ["atlas"]);
  // A Never rule made after the add: the skill that pre-approves tools is flagged, the other one isn't.
  const ruled = await serve(t, { never: ["atlas"] });
  assert.deepEqual(
    (await ruled.call("GET", "/api/bots/atlas/skills")).body.skills.map(
      (skill: { bypassesNever: boolean }) => skill.bypassesNever,
    ),
    [false, true],
  );
  for (const [method, path] of [
    ["GET", "/api/bots/vps/skills"],
    ["GET", "/api/bots/vps/skills/updates"],
    ["DELETE", "/api/bots/vps/skills/pdf"],
  ] as const) {
    const answer = await s.call(method, path);
    assert.equal(answer.status, 409, path);
    assert.equal(answer.body.code, "remote");
  }
  assert.equal((await s.call("GET", "/api/bots/ghost/skills")).status, 404);
});

test("a failure with no status of its own says something kind and keeps what the package said to itself", async (t) => {
  const s = await serve(t, { bots: [bot("atlas"), bot("boom")] });
  const failed = await s.call("GET", "/api/bots/boom/skills");
  assert.equal(failed.status, 502);
  assert.equal(failed.body.error, "The skills store couldn't do that. Try again.");
  assert.ok(!JSON.stringify(failed.body).includes("/home/owner"));
  assert.equal((await s.call("GET", "/api/skills/nope")).status, 404, "an unknown path isn't this route's");
});

test("a bot on Codex is told apart from Claude", () => {
  assert.equal(driverOf(bot("a", { model: { instanceId: "codex" } })), "codex");
  assert.equal(driverOf(bot("a", { model: { instanceId: "claudeAgent" } })), "claude");
  assert.equal(driverOf(bot("a", { model: undefined })), "claude");
  assert.equal(driverOf(bot("a", { model: { instanceId: "cursor" } })), "other");
});

test("a skill that declares hooks or pre-approves tools needs a yes, and a bot with a Never rule refuses allowed-tools outright", async (t) => {
  const body = { repo: "anthropics/skills", skill: "pdf", sha: SHA, bots: ["atlas"] };
  const tools = await serve(t, { power: { inline: false, hooks: false, allowedTools: "Bash, Read", unread: null } });
  const asked = await tools.call("POST", "/api/skills/install", body);
  assert.equal(asked.status, 409);
  assert.equal(asked.body.code, "confirm");
  assert.deepEqual(asked.body.reasons, [
    { kind: "permissions", inline: false, hooks: false, allowedTools: "Bash, Read" },
  ]);
  assert.equal((await tools.call("POST", "/api/skills/install", { ...body, confirm: true })).status, 202);
  const inline = await serve(t, { power: { inline: true, hooks: false, allowedTools: null, unread: null } });
  const commands = await inline.call("POST", "/api/skills/install", body);
  assert.deepEqual([commands.status, commands.body.code, commands.body.reasons[0].inline], [409, "confirm", true]);
  assert.equal(inline.started.length, 0, "commands that run as it is opened need a yes too");
  assert.equal((await inline.call("POST", "/api/skills/install", { ...body, confirm: true })).status, 202);
  // A command after the 400th file, or past the first megabyte of a text: nobody read it, so nobody can say it isn't there.
  const unread = { files: ["docs/long.md"], many: true };
  const half = await serve(t, { power: { inline: false, hooks: false, allowedTools: null, unread } });
  const partly = await half.call("POST", "/api/skills/install", body);
  assert.deepEqual([partly.status, partly.body.reasons], [409, [{ kind: "unread", unread }]]);
  assert.equal(half.started.length, 0, "one that wasn't read whole needs a yes, and what wasn't read is said");
  assert.equal((await half.call("POST", "/api/skills/install", { ...body, confirm: true })).status, 202);
  const hooks = await serve(t, { power: { inline: false, hooks: true, allowedTools: null, unread: null } });
  assert.equal((await hooks.call("POST", "/api/skills/install", body)).body.reasons[0].hooks, true);
  assert.equal(
    (await hooks.call("POST", "/api/skills/install", { ...body, confirm: true })).status,
    202,
    "hooks alone are a yes, not a refusal",
  );
  const never = await serve(t, {
    power: { inline: false, hooks: false, allowedTools: "Bash", unread: null },
    never: ["atlas"],
  });
  const refused = await never.call("POST", "/api/skills/install", { ...body, confirm: true });
  assert.equal(refused.status, 409);
  assert.equal(refused.body.code, "never-rules");
  assert.match(refused.body.error, /"Never" rule/);
  assert.equal(never.started.length, 0, "a yes doesn't get past a Never rule");
  const plainNever = await serve(t, { never: ["atlas"] });
  assert.equal(
    (await plainNever.call("POST", "/api/skills/install", body)).status,
    202,
    "a Never rule alone stops nothing that pre-approves nothing",
  );
});

test("a commit the store never showed is refused for adding and for opening", async (t) => {
  const s = await serve(t, { offered: false });
  const refused = await s.call("POST", "/api/skills/install", {
    repo: "anthropics/skills",
    skill: "pdf",
    sha: SHA,
    bots: ["atlas"],
  });
  assert.equal(refused.status, 409);
  assert.equal(refused.body.code, "stale-commit");
  assert.equal(s.started.length, 0);
  assert.equal(
    (await s.call("GET", `/api/skills/detail?repo=anthropics/skills&skill=pdf&sha=${SHA}`)).body.code,
    "stale-commit",
  );
  assert.equal(
    (await s.call("GET", "/api/skills/detail?repo=anthropics/skills&skill=pdf")).status,
    200,
    "the latest version needs no sha",
  );
});

test("a skill's name is checked after decoding, so ../ never reaches a folder", async (t) => {
  const s = await serve(t);
  for (const name of ["..%2F..%2Fetc", "a%2Fb", "Not%20Safe", "-x"]) {
    assert.equal((await s.call("GET", `/api/bots/atlas/skills/${name}/diff`)).status, 400, name);
    assert.equal((await s.call("DELETE", `/api/bots/atlas/skills/${name}`)).status, 400, name);
  }
  assert.deepEqual(s.removed, []);
});
