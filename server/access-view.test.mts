// (#67) Details › Access and Settings › Isolation's criteria. What the tab says is read off `isolationPlan`, so the tests build a
// plan, change it, and check the answer changes with it.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { HIDDEN_LABEL, type AccessView } from "../shared/access-view.mts";
import {
  evaluateCriteria,
  GAPS,
  MACOS_SANDBOX,
  MASKING_LIMITS,
  SOAK_DAYS,
  type CriteriaFacts,
} from "../shared/isolation-default.mts";
import { buildAccessView, homeRelative, type IsolationFacts } from "./access-view.mts";
import { createAccessViewRoutes } from "./access-view-routes.mts";
import { isolationPlan, type IsolationPaths } from "./isolation.mts";
import { createSecretRoutes, REVEAL_LIMIT } from "./secret-routes.mts";
import { needsSandboxHost } from "./test-platform.mts";
import path from "node:path";

const paths: IsolationPaths = {
  home: "/home/me",
  kinbotHome: "/home/me/.kinbot",
  botsRoot: "/home/me/.kinbot/bots",
  vaultFile: "/home/me/.kinbot/vault.enc",
  vaultKeyFile: "/home/me/.kinbot/.vault-key",
  t3TokenFile: "/home/me/.kinbot/t3-token",
  runtimeDir: "/run/user/1000",
};
const plan = () => isolationPlan(paths);
const ON: IsolationFacts = { supported: true, enabled: true, active: true, error: null };
const OFF: IsolationFacts = { supported: true, enabled: false, active: false, error: null };
const bot = { slug: "atlas", workspaceRoot: "/home/me/.kinbot/bots/atlas" };
const base = { vault: { logins: 3, tokens: 1 }, executor: true, platform: "linux" };

test("every path the plan hides lands in exactly one group of the Access tab", needsSandboxHost, () => {
  const p = plan();
  const everything = [
    ...p.hideFiles,
    ...p.hideDirs,
    ...p.hideChildFiles,
    ...p.botHideDirs,
    ...p.botCredentialDirs,
    ...p.botCredentialFiles,
    ...p.botAgentDirs,
    ...p.botHideFiles,
    ...p.botPrivateDirs,
    ...p.botDataFiles,
    ...p.botDataDirs,
    ...p.botEmptyDirs,
    p.botTranscripts,
  ];
  const grouped = p.hiddenGroups.flatMap((group) => group.paths);
  for (const hidden of everything) assert.equal(grouped.filter((file) => file === hidden).length, 1, hidden);
  assert.equal(new Set(grouped).size, grouped.length);
  assert.deepEqual(
    p.hiddenGroups.map((group) => group.id),
    [
      "kinbot-keys",
      "t3-data",
      "other-bots",
      "kinbot-data",
      "browsers",
      "credentials",
      "history",
      "owner-memory",
      "session",
      "desktop",
      "containers",
    ],
  );
  const byId = Object.fromEntries(p.hiddenGroups.map((group) => [group.id, group.paths]));
  assert.ok(
    byId["kinbot-keys"]!.includes("/home/me/.kinbot/.vault-key") &&
      byId["kinbot-keys"]!.includes("/home/me/.kinbot/vault.enc"),
  );
  assert.ok(byId["t3-data"]!.includes("/home/me/.t3/userdata"));
  for (const name of ["history.jsonl", "file-history", "todos", "shell-snapshots", "debug", "plans", "backups"])
    assert.ok(byId.history!.includes(`/home/me/.claude/${name}`), name);
  assert.ok(byId.history!.includes("/home/me/.claude.json"));
  assert.ok(byId.history!.includes("/home/me/.codex") && byId.history!.includes("/home/me/.claude/projects"));
  assert.ok(byId.browsers!.some((file) => file.endsWith("/google-chrome")));
  // #166: the GPG keys and the AWS sign-in, and not ~/.ssh, which the tab says a bot can read.
  assert.deepEqual(byId.credentials!.slice(0, 2), ["/home/me/.gnupg", "/home/me/.aws"]);
  assert.ok(!grouped.some((file) => file.startsWith("/home/me/.ssh")));
  // #169: the other bots' folders whole, and Kinbot's database and logs: what the wrapper empties in a bot's session.
  assert.deepEqual(byId["other-bots"], ["/home/me/.kinbot/bots/*"]);
  assert.ok(byId["kinbot-data"]!.includes("/home/me/.kinbot/bots/.botapp/kinbot.db"));
  assert.ok(byId["kinbot-data"]!.includes("/home/me/.kinbot/logs"));
  // #306: the rest of `.botapp`, and the import's backups of the old data folder.
  assert.ok(byId["kinbot-data"]!.includes("/home/me/.kinbot/bots/.botapp/*"));
  assert.ok(byId["kinbot-data"]!.includes("/home/me/kinbot-import-backup-*"));
});

test("a path added to the plan shows on the tab with no change to the tab", needsSandboxHost, () => {
  const p = plan();
  p.hideDirs.push("/home/me/.kinbot/new-secrets");
  p.hiddenGroups.find((group) => group.id === "kinbot-keys")!.paths.push("/home/me/.kinbot/new-secrets");
  const view = buildAccessView({ plan: p, bot, isolation: ON, ...base });
  assert.ok(view.hidden.find((group) => group.id === "kinbot-keys")!.paths.includes("~/.kinbot/new-secrets"));
});

test(
  "isolation on: the bot's own folder, .botapp and T3's attachments, what is locked, and what is hidden",
  needsSandboxHost,
  () => {
    const view = buildAccessView({ plan: plan(), bot, isolation: ON, ...base }) as AccessView;
    assert.equal(view.isolation.state, "on");
    assert.equal(view.reach, "own-folders");
    assert.deepEqual(view.folders, [
      { path: "~/.kinbot/bots/atlas", mode: "write", kind: "bot" },
      { path: "~/.kinbot/bots/.botapp/shared-memory.md", mode: "read", kind: "shared" },
      { path: "~/.t3/userdata/attachments", mode: "read", kind: "attachments" },
    ]);
    assert.ok(
      view.locked.count > 5 && view.locked.paths.includes("~/.config") && view.locked.paths.includes("~/.bashrc"),
    );
    assert.equal(view.hidden.length, 11);
    for (const group of view.hidden) assert.equal(group.label, HIDDEN_LABEL[group.id]);
    assert.deepEqual(view.network, { mode: "open" });
    assert.equal(view.conversations, "own");
    assert.deepEqual(view.vault, { logins: 3, tokens: 1 });
    assert.equal(view.executor, true);
    // Nothing in the answer carries the user's login name.
    assert.ok(!JSON.stringify(view).includes("/home/me"));
  },
);

test("a bot reaches only its own conversations where the sandbox is around it, and the tab says every one anywhere else", () => {
  for (const [who, isolation] of [
    [bot, OFF],
    [bot, { ...ON, active: false }],
    [bot, { ...ON, active: null }],
    [{ ...bot, uncovered: "codex" }, ON],
  ] as const)
    assert.equal(buildAccessView({ plan: plan(), bot: who, isolation, ...base }).conversations, "all");
  // A bot made from a project: the guard keeps its T3 tools on the conversation it runs in, where its hardening is.
  const adopted = { ...bot, adopted: true };
  assert.equal(buildAccessView({ plan: plan(), bot: adopted, isolation: ON, ...base }).conversations, "thread");
  assert.equal(
    buildAccessView({ plan: plan(), bot: adopted, isolation: ON, ...base, hardened: false }).conversations,
    "all",
  );
});

test("a bot on a provider the wrapper isn't around is answered as not isolated, and only while isolation is on", () => {
  const codex = { ...bot, uncovered: "codex" };
  const view = buildAccessView({ plan: plan(), bot: codex, isolation: ON, ...base });
  assert.equal(view.isolation.state, "unavailable");
  assert.equal(view.isolation.provider, "Codex");
  assert.equal(view.reach, "as-you");
  assert.deepEqual([view.hidden, view.locked], [[], { count: 0, paths: [] }]);
  const off = buildAccessView({ plan: plan(), bot: codex, isolation: OFF, ...base });
  assert.equal(off.isolation.state, "off");
  assert.equal(off.isolation.provider, undefined);
});

test("a bot made from a project: the project's folder is the one it works in", needsSandboxHost, () => {
  const view = buildAccessView({
    plan: plan(),
    bot: { slug: "pj", workspaceRoot: "/home/me/Documents/financeiro-pj", adopted: true },
    isolation: ON,
    ...base,
  });
  assert.equal(view.folders[0]!.path, "~/Documents/financeiro-pj");
  assert.equal(view.folders[0]!.kind, "project");
  // The wrapper can't tell its session from yours in the project, so it doesn't empty the bots' folder there, and the tab doesn't claim it.
  const ids = view.hidden.map((group) => group.id);
  assert.ok(!ids.includes("other-bots") && ids.includes("kinbot-data") && ids.includes("credentials"));
  // ...and of `.botapp` only the shared memory, read-only (#306), as in a bot's own session.
  assert.deepEqual(
    view.folders.find((folder) => folder.kind === "shared"),
    { path: "~/.kinbot/bots/.botapp/shared-memory.md", mode: "read", kind: "shared" },
  );
  assert.ok(view.hidden.find((group) => group.id === "kinbot-data")!.paths.includes("~/.kinbot/bots/.botapp/*"));
});

test("isolation off: the bot runs as you, and nothing is listed as hidden or locked", () => {
  const view = buildAccessView({ plan: plan(), bot, isolation: OFF, ...base });
  assert.equal(view.isolation.state, "off");
  assert.equal(view.reach, "as-you");
  assert.deepEqual(view.hidden, []);
  assert.deepEqual(view.locked, { count: 0, paths: [] });
  assert.deepEqual(
    view.folders.map((folder) => folder.kind),
    ["bot"],
  );
});

test("a computer that can't isolate says why (macOS)", () => {
  const view = buildAccessView({
    plan: plan(),
    bot,
    isolation: {
      supported: false,
      reason: "/usr/bin/sandbox-exec cannot start a sandbox here.",
      enabled: false,
      active: false,
      error: null,
    },
    ...base,
    platform: "darwin",
  });
  assert.equal(view.isolation.state, "unavailable");
  assert.equal(view.isolation.reason, "/usr/bin/sandbox-exec cannot start a sandbox here.");
  assert.equal(view.platform, "darwin");
  assert.equal(view.reach, "as-you");
});

test("homeRelative shortens the home folder and leaves other paths", () => {
  assert.equal(homeRelative("/home/me", "/home/me"), "~");
  assert.equal(homeRelative(path.join("/home/me", "x", "y"), path.join("/home/me")), path.join("~", "x", "y"));
  assert.equal(homeRelative("/home/meow/x", "/home/me"), "/home/meow/x");
  assert.equal(homeRelative("/run/user/1000/bus", "/home/me"), "/run/user/1000/bus");
});

// ---- the routes ----

const listen = (server: http.Server) =>
  new Promise<number>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port)),
  );
const send = (
  res: http.ServerResponse,
  status: number,
  body: unknown,
  headers: Record<string, string | string[]> = {},
) => {
  res.writeHead(status, { "content-type": "application/json", ...headers });
  res.end(JSON.stringify(body));
};

test(
  "GET /api/bots/:slug/access answers from the plan, says 'remote' for a bot on another computer, and 404s an unknown one",
  needsSandboxHost,
  async () => {
    const routes = createAccessViewRoutes({
      send,
      plan,
      isolation: async () => ON,
      getBot: async (slug) =>
        slug === "atlas" || slug === "far" ? { slug, workspaceRoot: `/home/me/.kinbot/bots/${slug}` } : null,
      isRemote: async (b) => b.slug === "far",
      vault: async () => ({ logins: 2, tokens: 0 }),
      executorFor: () => false,
      since: () => null,
      masking: () => ({ running: true, known: 2 }),
    });
    const server = http.createServer(
      (req, res) =>
        void routes.handle(req, res, new URL(req.url!, "http://x")).then((done) => done || send(res, 404, {})),
    );
    const port = await listen(server);
    try {
      const get = async (p: string) => {
        const r = await fetch(`http://127.0.0.1:${port}${p}`);
        return { status: r.status, body: (await r.json()) as any, cache: r.headers.get("cache-control") };
      };
      const local = await get("/api/bots/atlas/access");
      assert.equal(local.status, 200);
      assert.equal(local.body.isolation.state, "on");
      assert.equal(local.body.folders[0].path, "~/.kinbot/bots/atlas");
      assert.equal(local.body.executor, false);
      assert.equal(local.cache, "no-store");
      assert.deepEqual((await get("/api/bots/far/access")).body, { remote: true, slug: "far" });
      assert.equal((await get("/api/bots/nobody/access")).status, 404);
      const criteria = await get("/api/isolation/criteria");
      assert.equal(criteria.body.total, 5);
      assert.equal(criteria.body.defaultOn, false);
      assert.equal((await fetch(`http://127.0.0.1:${port}/api/bots/atlas/access`, { method: "POST" })).status, 405);
    } finally {
      server.close();
      server.closeAllConnections();
    }
  },
);

// ---- the criteria ----

const facts = (over: Partial<CriteriaFacts> = {}): CriteriaFacts => ({
  platform: "linux",
  supported: true,
  enabled: false,
  active: false,
  error: null,
  since: null,
  now: Date.parse("2026-12-20T00:00:00Z"),
  masking: { running: true, known: 4 },
  ...over,
});
const since = (days: number) => new Date(Date.parse("2026-12-20T00:00:00Z") - days * 86_400_000).toISOString();
const detail = (over: Partial<CriteriaFacts>) =>
  evaluateCriteria(facts(over)).criteria.find((c) => c.id === "two-weeks")!;
const states = (over: Partial<CriteriaFacts> = {}) =>
  Object.fromEntries(evaluateCriteria(facts(over)).criteria.map((c) => [c.id, c.state]));

test("the five criteria on a Linux machine with isolation off: four met, two weeks waiting, new installs still off", () => {
  const answer = evaluateCriteria(facts());
  assert.deepEqual(states(), {
    gaps: "met",
    "git-sandbox": "met",
    masking: "met",
    "two-weeks": "pending",
    macos: "met",
  });
  assert.equal(answer.met, 4);
  assert.equal(answer.summary, "4 of 5 · new installs still start with isolation off");
  // (#78) macOS has its own sandbox (`server/isolation-macos.mts`).
  assert.equal(MACOS_SANDBOX, true);
  assert.equal(
    evaluateCriteria(facts({ platform: "darwin" })).criteria[1]!.detail,
    "Ready: git runs in the sandbox once isolation is on",
  );
  assert.equal(
    evaluateCriteria(facts({ platform: "darwin", supported: false })).criteria[1]!.detail,
    "Needs sandbox-exec on this Mac",
  );
});

test("two weeks counts the days it has been on, and stops for an error or a sandbox T3 isn't launching", () => {
  assert.equal(detail({ enabled: true, active: true, since: since(3) }).detail, "On for 3 days of 14");
  assert.equal(detail({ enabled: true, active: true, since: since(SOAK_DAYS) }).state, "met");
  assert.equal(detail({ enabled: true, active: true, since: since(20), error: "T3 said no" }).state, "pending");
  assert.equal(detail({ enabled: true, active: false, since: since(20) }).state, "pending");
  assert.equal(detail({ platform: "darwin", enabled: true, active: true, since: since(20) }).state, "pending");
});

test("the git criterion needs bubblewrap, and masking needs the mask running", () => {
  assert.equal(states({ supported: false })["git-sandbox"], "pending");
  assert.equal(states({ masking: { running: false, known: 0 } }).masking, "pending");
});

test("every gap is closed or has an issue, and a gap with neither fails the first criterion", () => {
  for (const gap of GAPS) assert.ok(gap.status === "closed" ? Boolean(gap.note) : gap.issues.length > 0, gap.id);
  const broken = [...GAPS, { id: "x", sources: [], title: "x", status: "tracked" as const, issues: [] }];
  assert.equal(evaluateCriteria(facts(), broken).criteria[0]!.state, "pending");
});

// ---- ISOLATION.md and the register ----

const doc = readFileSync(new URL("../docs/design/ISOLATION.md", import.meta.url), "utf8");

/** The bullets of the three sections that list what isn't covered, as text with the markdown marks left out. */
function gapBullets(text: string): string[] {
  const out: string[] = [];
  let section = "";
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith("## ")) section = line;
    const match = /^(?:- |\d+\. )(.*)$/u.exec(line);
    if (match && /^## (Status|O que não está coberto|Próximas fatias)/u.test(section))
      out.push(match[1]!.replaceAll("**", ""));
  }
  return out;
}

test("every bullet of ISOLATION.md that lists a gap is in the register, and every register source is a bullet", () => {
  const bullets = gapBullets(doc);
  assert.ok(bullets.length >= 40, `${bullets.length} bullets read`);
  const sources = GAPS.flatMap((gap) => gap.sources);
  for (const bullet of bullets)
    assert.ok(
      sources.some((source) => bullet.startsWith(source)),
      `not in the register: ${bullet.slice(0, 60)}`,
    );
  for (const source of sources)
    assert.ok(
      bullets.some((bullet) => bullet.startsWith(source)),
      `no such bullet: ${source}`,
    );
});

test("ISOLATION.md names every issue the register holds, and closed gaps say why", () => {
  const section = doc.slice(doc.indexOf("## Registro das lacunas"));
  assert.ok(section.length > 100, "the register section is there");
  for (const gap of GAPS) {
    assert.ok(section.includes(`\`${gap.id}\``), `the doc lists ${gap.id}`);
    for (const issue of gap.issues) assert.ok(section.includes(`#${issue}`), `${gap.id} names #${issue}`);
  }
  for (const limit of MASKING_LIMITS) assert.ok(section.includes(`#${limit.issue}`), limit.id);
});

// ---- Show ----

test("POST /api/secrets/reveal gives the value to a same-origin owner, leaves an audit row without it, limits the asks, and refuses a bad id", async () => {
  const audited: string[] = [];
  let clock = 1_000_000;
  const routes = createSecretRoutes({
    reveal: (id) => (id === "aaaaaaaaaaaa" ? "hunter2-secret" : null),
    send,
    readBody: async (req) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      return JSON.parse(Buffer.concat(chunks).toString() || "{}");
    },
    requireJson: () => {},
    checkOrigin: (req) => req.headers.origin !== "https://evil.example",
    audit: (id) => audited.push(id),
    now: () => clock,
  });
  const server = http.createServer(
    (req, res) =>
      void routes.handle(req, res, new URL(req.url!, "http://x")).then((done) => done || send(res, 404, {})),
  );
  const port = await listen(server);
  const post = async (body: unknown, headers: Record<string, string> = {}) => {
    const r = await fetch(`http://127.0.0.1:${port}/api/secrets/reveal`, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    });
    return { status: r.status, body: (await r.json()) as any, cache: r.headers.get("cache-control") };
  };
  try {
    const shown = await post({ id: "aaaaaaaaaaaa" });
    assert.equal(shown.status, 200);
    assert.deepEqual(shown.body, { value: "hunter2-secret", ttlMs: 10_000 });
    assert.equal(shown.cache, "no-store");
    assert.deepEqual(audited, ["aaaaaaaaaaaa"]);
    assert.equal((await post({ id: "bbbbbbbbbbbb" })).status, 404);
    assert.equal((await post({ id: "not-an-id" })).status, 400);
    assert.equal((await post({ id: "aaaaaaaaaaaa" }, { origin: "https://evil.example" })).status, 403);
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/secrets/reveal`)).status, 405);
    assert.ok(!JSON.stringify(audited).includes("hunter2"), "the audit never gets the value");
    for (let i = 0; i < REVEAL_LIMIT.perMinute; i++) await post({ id: "aaaaaaaaaaaa" });
    assert.equal((await post({ id: "aaaaaaaaaaaa" })).status, 429);
    clock += 61_000;
    assert.equal((await post({ id: "aaaaaaaaaaaa" })).status, 200, "a minute later it answers again");
  } finally {
    server.close();
    server.closeAllConnections();
  }
});
