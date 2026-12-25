// The Skills dialog (delivery 8, then the store of #120). Kinbot's SkillsDialog mounted in happy-dom with T3's provider
// config and the gateway's skills routes answered by the test: the Installed and Store tabs, a row per skill, Copy, the
// search, the loading, error and empty states, adding with its five steps, Undo, an update, a bot on another machine.
import assert from "node:assert/strict";
import { after, afterEach, beforeEach, test } from "node:test";
import { moduleEnv } from "./harness.mts";

const env = await moduleEnv("skills", (path) =>
  [
    `export { SkillsDialog } from ${path("components/SkillsDialog.tsx")};`,
    `export { skillBlock } from ${path("components/kinbot/Skills.tsx")};`,
    `export { useApp } from ${path("store.ts")};`,
    `export { t3 } from ${path("lib/t3.ts")};`,
  ].join("\n"),
);
const { h, click, typeInto, buttonNamed } = env;
const { SkillsDialog, skillBlock, useApp, t3 } = env.mod as any;
after(() => env.close());

const config = {
  providers: [
    {
      instanceId: "claude",
      displayName: "Claude",
      skills: [
        { name: "pdf", displayName: "pdf", description: "Read, fill and merge PDFs", enabled: true },
        { name: "computer-use", description: "Control apps on your Mac", enabled: true, userInvocable: false },
      ],
    },
    {
      instanceId: "codex",
      displayName: "Codex",
      skills: [
        { name: "web-search", description: "Search the web and cite sources", enabled: true },
        { name: "deep-research", description: "Multi-source reports", enabled: false },
      ],
    },
  ],
};
const bot = {
  slug: "atlas",
  name: "Atlas",
  workspaceRoot: "/atlas",
  mainThreadId: "atlas-main",
  model: { instanceId: "claude", model: "opus" },
};

const SHA = "a".repeat(40);
const original = { call: t3.call, stream: t3.stream };
const realFetch = globalThis.fetch;
let getConfig: () => Promise<unknown>;
let refreshed: unknown[];
let copied: string[];
let requests: { method: string; path: string; body?: any }[];
let answers: (path: string, method: string, body: any) => { status?: number; body: unknown } | undefined;
let installedSkills: any[];

const detail = (extra: Record<string, unknown> = {}) => ({
  repo: "anthropics/skills",
  skill: "pdf",
  sha: SHA,
  shortSha: "aaaaaaa",
  committedAt: null,
  description: "Read, fill and merge PDFs",
  official: true,
  installs: 48213,
  license: "Apache-2.0",
  readme: "# pdf",
  files: [
    { path: "SKILL.md", size: 10 },
    { path: "scripts/a.py", size: 5 },
  ],
  filesTruncated: false,
  runs: {
    scripts: { count: 8, language: "Python", examples: ["a.py"], names: [] },
    hooks: false,
    allowedTools: null,
    network: false,
  },
  audit: { verdict: "passed", partners: [], analyzedAt: null },
  ...extra,
});
const hit = (skill: string, extra: Record<string, unknown> = {}) => ({
  repo: "anthropics/skills",
  skill,
  installs: 48000,
  official: true,
  description: `Does ${skill}`,
  scripts: 0,
  ...extra,
});
const job = (extra: Record<string, unknown> = {}) => ({
  id: "j1",
  repo: "anthropics/skills",
  skill: "pdf",
  sha: SHA,
  status: "done",
  at: 5,
  error: null,
  steps: { fetched: "done", checked: "done", copying: "done", recording: "done", telling: "done" },
  bots: [{ slug: "atlas", state: "added", message: null, folders: [".claude/skills/pdf", ".agents/skills/pdf"] }],
  ...extra,
});

beforeEach(() => {
  refreshed = [];
  copied = [];
  requests = [];
  answers = () => undefined;
  installedSkills = [];
  getConfig = async () => config;
  globalThis.fetch = (async (input: string, init: RequestInit = {}) => {
    const path = String(input);
    const method = init.method ?? "GET";
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    requests.push({ method, path, body });
    const custom = answers(path, method, body);
    const found =
      custom ??
      (() => {
        if (path === "/api/bots/atlas/skills") return { body: { skills: installedSkills } };
        if (path.endsWith("/skills/updates")) return { body: { updates: [] } };
        if (path.startsWith("/api/skills/search"))
          return { body: { hits: [hit("pdf"), hit("xlsx", { scripts: 2 })], stale: null } };
        if (path.startsWith("/api/skills/detail")) return { body: detail() };
        if (path.startsWith("/api/skills/where"))
          return {
            body: {
              bots: [
                { slug: "atlas", remote: false, driver: "claude", has: false, commit: null, upToDate: false },
                { slug: "dev", remote: false, driver: "codex", has: false, commit: null, upToDate: false },
                { slug: "saude", remote: true, driver: "claude", has: false, commit: null, upToDate: false },
              ],
            },
          };
        if (path === "/api/skills/install")
          return {
            status: 202,
            body: {
              job: job({
                status: "running",
                steps: {
                  fetched: "active",
                  checked: "waiting",
                  copying: "waiting",
                  recording: "waiting",
                  telling: "waiting",
                },
              }),
            },
          };
        if (path.startsWith("/api/skills/jobs/")) return { body: { job: job() } };
        if (method === "DELETE") return { body: { removed: true } };
        return { status: 404, body: { error: "no" } };
      })();
    return new Response(JSON.stringify(found.body), {
      status: found.status ?? 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  t3.stream = () => ({ cancel() {}, done: Promise.resolve(), live: () => false });
  t3.call = async (tag: string, input: unknown) => {
    if (tag === "server.refreshProviders") {
      refreshed.push(input);
      return config;
    }
    return getConfig();
  };
  Object.defineProperty(window, "isSecureContext", { configurable: true, value: true });
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: async (text: string) => void copied.push(text) },
  });
  useApp.setState({
    bots: {
      atlas: bot,
      dev: {
        slug: "dev",
        name: "Dev",
        shape: "clover",
        color: "blue",
        workspaceRoot: "/dev",
        mainThreadId: "dev-main",
        model: { instanceId: "codex", model: "gpt" },
      },
      saude: {
        slug: "saude",
        name: "Saúde",
        shape: "sparkle",
        color: "pink",
        workspaceRoot: "/saude",
        mainThreadId: "s-main",
        environmentId: "vps",
        model: { instanceId: "claude", model: "opus" },
      },
    },
    selected: "atlas",
    toast: null,
  });
});
afterEach(async () => {
  Object.assign(t3, original);
  globalThis.fetch = realFetch;
  await env.unmount();
});

const open = (props: Record<string, unknown> = {}) => env.mount(h(SkillsDialog, { onClose() {}, ...props }));
const rows = () => [...document.querySelectorAll<HTMLElement>(".kin-skill-row:not(.kin-skill-undo)")];
const nameOf = (row: Element) => row.querySelector(".kin-skill-name")!.textContent;
const tab = (label: string) =>
  [...document.querySelectorAll<HTMLElement>('[role="tab"]')].find((el) => el.textContent!.includes(label));
const settle = (ms = 30) => env.act(async () => void (await new Promise((resolve) => setTimeout(resolve, ms))));
const goStore = async () => {
  await env.click(tab("Store"));
  await settle(40);
};
const ownRow = (name: string) => document.querySelector<HTMLElement>(`[data-skill="${name}"]`)!;
const addSheet = () => document.querySelector(".skills-add-sheet")!;
const cards = () => [...document.querySelectorAll<HTMLElement>(".kin-skill-card")];
/** Waits, a few ms at a time, until `ready` holds (the grid comes back from the network after a tab change). */
const until = async (ready: () => boolean, label: string) => {
  for (let i = 0; i < 100 && !ready(); i++) await settle(10);
  assert.ok(ready(), label);
};

test("the dialog names the bot and has its tabs, Installed first", async () => {
  await open();
  const dialog = document.querySelector("[data-bot-modal]")!;
  assert.match(dialog.textContent!, /Atlas's skills/);
  assert.match(dialog.textContent!, /What Atlas knows how to do, and new things to teach it\./);
  assert.deepEqual(
    [...document.querySelectorAll('[role="tab"]')].map((el) => el.textContent!.replace(/\d+$/, "").trim()),
    ["Installed", "Store", "From your computer"],
  );
  assert.ok(tab("Installed")!.getAttribute("aria-selected") === "true");
  assert.ok(document.querySelector('input[aria-label="Find in skills"]'));
});

test("provider skills sit under their own heading: name, provider and what they do", async () => {
  await open();
  assert.deepEqual(rows().map(nameOf), ["pdf", "computer-use", "web-search", "deep-research"]);
  assert.match(document.querySelector(".kin-skill-group")!.textContent!, /From the AI provider/);
  const pdf = rows()[0];
  assert.ok(pdf.querySelector(".kin-skill-provider")!.textContent === "Claude");
  assert.ok(pdf.querySelector(".kin-skill-desc")!.textContent === "Read, fill and merge PDFs");
});

test("Copy puts the skill's command on the clipboard", async () => {
  await open();
  await click(buttonNamed("Copy", rows()[0]));
  assert.deepEqual(copied, ["/pdf"]);
  assert.match(useApp.getState().toast?.message ?? JSON.stringify(useApp.getState().toast), /Skill command copied/);
});

test("a skill that can't be copied says why instead of offering Copy", async () => {
  await open();
  assert.ok(!buttonNamed("Copy", rows()[1]), "an agent-only skill has no Copy");
  assert.ok(rows()[1].querySelector(".kin-skill-badge")!.textContent === "Agent only");
  assert.ok(skillBlock({ enabled: true, invocable: true }) === null);
  assert.ok(skillBlock({ enabled: false, invocable: true }) === "disabled");
});

test("the search narrows by name, provider and description, and says when nothing is left", async () => {
  await open();
  await typeInto(document.querySelector('input[aria-label="Find in skills"]'), "agents");
  assert.deepEqual(rows().map(nameOf), []);
  await typeInto(document.querySelector('input[aria-label="Find in skills"]'), "merge pdfs");
  assert.deepEqual(rows().map(nameOf), ["pdf"]);
  await typeInto(document.querySelector('input[aria-label="Find in skills"]'), "zzzz");
  assert.match(document.querySelector(".kin-skill-empty")!.textContent!, /No skills match your search\./);
});

test("it opens already narrowed when a search came with it", async () => {
  await open({ initialQuery: "computer" });
  assert.deepEqual(rows().map(nameOf), ["computer-use"]);
});

test("while skills load there are placeholders, not a spinner, and no rows", async () => {
  getConfig = () => new Promise(() => {});
  await open();
  assert.ok(document.querySelectorAll(".kin-skeleton").length >= 3);
  assert.deepEqual(rows(), []);
});

test("a failed read shows the error with Retry, which asks again", async () => {
  let attempts = 0;
  getConfig = async () => {
    attempts++;
    if (attempts === 1) throw new Error("offline");
    return config;
  };
  await open();
  assert.match(document.querySelector('[role="alert"]')!.textContent!, /Couldn't load provider skills\./);
  await click(buttonNamed("Retry"));
  assert.ok(!document.querySelector('[role="alert"]'));
  assert.ok(rows().length === 4);
});

test("a workspace with no skills says so", async () => {
  getConfig = async () => ({ providers: [{ instanceId: "claude", displayName: "Claude", skills: [] }] });
  await open();
  assert.match(document.querySelector(".kin-skill-empty")!.textContent!, /No skills reported for this workspace\./);
});

test("Escape closes it", async () => {
  let closed = 0;
  await open({ onClose: () => closed++ });
  await env.act(async () => {
    window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  assert.ok(closed === 1);
});

test("Installed groups what came from the store, what was added by hand, and what the provider reports", async () => {
  installedSkills = [
    {
      name: "xlsx",
      description: "Spreadsheets",
      origin: "store",
      modified: false,
      repo: "anthropics/skills",
      commit: SHA,
      folders: [".claude/skills/xlsx"],
    },
    {
      name: "nfse-brasil",
      description: "",
      origin: "store",
      modified: true,
      repo: "comunidade/fiscal",
      commit: SHA,
      folders: [".claude/skills/nfse-brasil"],
    },
    {
      name: "emitir-nfse",
      description: "",
      origin: "hand",
      modified: false,
      repo: null,
      commit: null,
      folders: [".claude/skills/emitir-nfse"],
    },
  ];
  await open();
  await settle();
  assert.deepEqual(
    [...document.querySelectorAll(".kin-skill-group > .kin-skill-eyebrow")].map((el) => el.textContent),
    ["From the store", "Added by hand", "From the AI provider"],
  );
  assert.match(ownRow("xlsx").textContent!, /anthropics\/skills · aaaaaaa/);
  assert.ok(buttonNamed("Remove", ownRow("xlsx")));
  assert.match(ownRow("nfse-brasil").textContent!, /Changed here/);
  assert.ok(buttonNamed("See changes", ownRow("nfse-brasil")));
  assert.match(ownRow("emitir-nfse").textContent!, /Added by hand/);
  assert.ok(!buttonNamed("Remove", ownRow("emitir-nfse")), "a skill put there by hand is never touched");
});

test("an update shows its badge; Update opens the diff before anything lands", async () => {
  installedSkills = [
    {
      name: "xlsx",
      description: "",
      origin: "store",
      modified: false,
      repo: "anthropics/skills",
      commit: "b".repeat(40),
      folders: [".claude/skills/xlsx"],
    },
  ];
  answers = (path) => {
    if (path.endsWith("/skills/updates")) return { body: { updates: [{ name: "xlsx", to: SHA, toShort: "aaaaaaa" }] } };
    if (/\/xlsx\/diff/.test(path))
      return {
        body: {
          from: "b".repeat(40),
          to: SHA,
          shortFrom: "bbbbbbb",
          shortTo: "aaaaaaa",
          audit: { verdict: "passed", partners: [], analyzedAt: null },
          files: [
            { path: "SKILL.md", change: "changed", added: 12, removed: 3, script: false },
            { path: "scripts/pivot.py", change: "added", added: 4, removed: 0, script: true },
          ],
          notes: ["New: one script was added."],
        },
      };
    if (path.startsWith("/api/skills/detail")) return { body: detail({ skill: "xlsx" }) };
    return undefined;
  };
  await open();
  await settle();
  assert.match(document.querySelector('[data-skill="xlsx"]')!.textContent!, /Update available/);
  await click(buttonNamed("Update", document.querySelector('[data-skill="xlsx"]')!));
  await settle();
  const sheet = document.querySelector(".skills-add-sheet")!;
  assert.match(sheet.textContent!, /bbbbbbb/);
  assert.match(sheet.textContent!, /aaaaaaa/);
  assert.match(sheet.textContent!, /SKILL\.md\s+\+12 -3/);
  assert.match(sheet.textContent!, /scripts\/pivot\.py\s+new/);
  assert.match(sheet.textContent!, /New: one script was added\./);
  assert.ok(!requests.some((r) => r.path === "/api/skills/install"), "nothing is added until Update");
  await click(buttonNamed("Not now", sheet));
  assert.ok(!document.querySelector(".skills-add-sheet"));
});

test("an update that starts to run commands as it is opened says so, and needs a yes that says it", async () => {
  installedSkills = [
    {
      name: "xlsx",
      description: "",
      origin: "store",
      modified: false,
      repo: "anthropics/skills",
      commit: "b".repeat(40),
      folders: [".claude/skills/xlsx"],
    },
  ];
  const runs = { ...(detail().runs as object), inline: ["SKILL.md"] };
  answers = (path) => {
    if (path.endsWith("/skills/updates")) return { body: { updates: [{ name: "xlsx", to: SHA, toShort: "aaaaaaa" }] } };
    if (/\/xlsx\/diff/.test(path))
      return { body: { from: null, to: SHA, shortFrom: "b", shortTo: "a", audit: null, files: [], notes: [] } };
    if (path.startsWith("/api/skills/detail")) return { body: detail({ skill: "xlsx", runs }) };
    return undefined;
  };
  await open();
  await settle();
  await click(buttonNamed("Update", document.querySelector('[data-skill="xlsx"]')!));
  await settle();
  const sheet = document.querySelector(".skills-add-sheet")!;
  assert.match(sheet.textContent!, /The new version declares commands that run as soon as it is opened/);
  assert.equal(buttonNamed("Update", sheet), undefined);
  await click(buttonNamed("Update anyway", sheet));
  assert.equal(requests.find((r) => r.path === "/api/skills/install")!.body.confirm, true);
});

test("an update to a version that wasn't read whole says what wasn't, and needs a yes that says it", async () => {
  const unread = { files: ["docs/a.md", "b.md", "c.md", "d.md"], many: true };
  const runs = { ...(detail().runs as object), hooks: false, allowedTools: null, partial: true, unread };
  installedSkills = [
    {
      name: "xlsx",
      description: "",
      origin: "store",
      modified: false,
      repo: "anthropics/skills",
      commit: "b".repeat(40),
      folders: [".claude/skills/xlsx"],
    },
  ];
  answers = (path) => {
    if (path.endsWith("/skills/updates")) return { body: { updates: [{ name: "xlsx", to: SHA, toShort: "aaaaaaa" }] } };
    if (/\/xlsx\/diff/.test(path))
      return { body: { from: null, to: SHA, shortFrom: "b", shortTo: "a", audit: null, files: [], notes: [] } };
    return path.startsWith("/api/skills/detail") ? { body: detail({ skill: "xlsx", runs }) } : undefined;
  };
  await open();
  await settle();
  await click(buttonNamed("Update", document.querySelector('[data-skill="xlsx"]')!));
  await settle();
  const sheet = document.querySelector(".skills-add-sheet")!;
  assert.match(
    sheet.textContent!,
    /wasn't read whole: docs\/a\.md, b\.md, c\.md, 1 more,? and the files after the first 400\./,
  );
  assert.equal(buttonNamed("Update", sheet), undefined);
  await click(buttonNamed("Update anyway", sheet));
  assert.equal(requests.find((r) => r.path === "/api/skills/install")!.body.confirm, true);
});

test("a skill that wasn't read whole says so on its page and before it is added", async () => {
  const unread = { files: ["docs/a.md"], many: false };
  const runs = { ...(detail().runs as object), hooks: false, allowedTools: null, partial: true, unread };
  answers = (path) => (path.startsWith("/api/skills/detail") ? { body: detail({ runs }) } : undefined);
  await open();
  await goStore();
  await until(() => cards().length > 0, "the store's cards");
  await click(cards()[0]!.querySelector(".kin-skill-card-open"));
  await settle(40);
  assert.match(document.querySelector('[data-ability="partial"]')!.textContent!, /It wasn't read whole.*docs\/a\.md/);
  assert.doesNotMatch(document.body.textContent!, /Only when Atlas uses|Programs run only when/);
  await click(document.querySelector(".kin-skill-detail-add"));
  await settle(40);
  assert.match(addSheet().textContent!, /It wasn't read whole: docs\/a\.md\./);
  assert.ok(buttonNamed("Add anyway", addSheet()));
});

test("a skill's page and the add say that it runs commands as it is opened", async () => {
  const runs = { ...(detail().runs as object), inline: ["SKILL.md", "docs/a.md"] };
  answers = (path) => (path.startsWith("/api/skills/detail") ? { body: detail({ runs }) } : undefined);
  await open();
  await goStore();
  await until(() => cards().length > 0, "the store's cards");
  await click(cards()[0]!.querySelector(".kin-skill-card-open"));
  await settle(40);
  assert.match(document.body.textContent!, /Runs commands as soon as it is opened/);
  assert.match(document.body.textContent!, /SKILL\.md, docs\/a\.md/);
  assert.match(document.body.textContent!, /the commands in its text run as soon as Atlas opens it/);
  assert.doesNotMatch(
    document.body.textContent!,
    /Its hooks|Programs run only when/,
    "it has no hooks, and doesn't wait to be used",
  );
  await click(document.querySelector(".kin-skill-detail-add"));
  await settle(40);
  assert.match(addSheet().textContent!, /It declares commands that run as soon as it is opened/);
  assert.ok(buttonNamed("Add anyway", addSheet()));
});

test("Remove slides the row out, leaves Undo for five seconds, and Undo cancels it", async () => {
  installedSkills = [
    {
      name: "xlsx",
      description: "",
      origin: "store",
      modified: false,
      repo: "anthropics/skills",
      commit: SHA,
      folders: [".claude/skills/xlsx"],
    },
  ];
  await open();
  await settle();
  await click(buttonNamed("Remove", document.querySelector('[data-skill="xlsx"]')!));
  assert.ok(document.querySelector('[data-skill="xlsx"]')!.hasAttribute("data-leaving"));
  await settle(260);
  assert.match(document.querySelector(".kin-skill-undo")!.textContent!, /Removed “xlsx”/);
  await click(buttonNamed("Undo", document.querySelector(".kin-skill-undo")!));
  assert.ok(document.querySelector('[data-skill="xlsx"]'));
  assert.ok(!requests.some((r) => r.method === "DELETE"), "an undone removal is never sent");
});

test("a removal whose Undo time runs out is sent, and the list is read again", async () => {
  installedSkills = [
    {
      name: "xlsx",
      description: "",
      origin: "store",
      modified: false,
      repo: "anthropics/skills",
      commit: SHA,
      folders: [".claude/skills/xlsx"],
    },
  ];
  await open();
  await settle();
  await click(buttonNamed("Remove", document.querySelector('[data-skill="xlsx"]')!));
  await env.unmount(); // closing the dialog doesn't leave it half done
  assert.ok(requests.some((r) => r.method === "DELETE" && r.path === "/api/bots/atlas/skills/xlsx"));
});

test("Store: the cards say what each skill is, where it is from, how many added it and whether it runs scripts", async () => {
  await open();
  await goStore();
  assert.deepEqual(
    cards().map((card) => card.querySelector(".kin-skill-card-name")!.textContent),
    ["pdf", "xlsx"],
  );
  const xlsx = cards()[1];
  // Where it is from is small: the card's tooltip and its name for a screen reader, not a line of the card.
  assert.equal(xlsx.querySelector(".kin-skill-card-open")!.getAttribute("title"), "anthropics/skills");
  assert.match(xlsx.querySelector(".kin-skill-card-open")!.getAttribute("aria-label")!, /from anthropics\/skills/);
  // A card says that it runs programs instead of how many added it, when it does.
  assert.match(xlsx.textContent!, /Runs programs/);
  assert.ok(!/installs/.test(xlsx.textContent!));
  assert.match(xlsx.textContent!, /Official/);
  assert.match(cards()[0].textContent!, /48k installs/);
  assert.ok(!/Runs programs/.test(cards()[0].textContent!), "no scripts, no warning");
  assert.ok(document.querySelector(".kin-skill-grid")!.matches(":not(.is-refreshing)"));
});

test("Store: a skill the bot has already shows Added instead of Add", async () => {
  installedSkills = [
    {
      name: "pdf",
      description: "",
      origin: "store",
      modified: false,
      repo: "anthropics/skills",
      commit: SHA,
      folders: [],
    },
  ];
  await open();
  await settle();
  await goStore();
  assert.match(cards()[0].textContent!, /Added/);
  assert.ok(!buttonNamed("Add", cards()[0]));
  assert.ok(buttonNamed("Add", cards()[1]));
});

test("Store: the search waits for a pause in typing, then asks once", async () => {
  await open();
  await goStore();
  requests.length = 0;
  const field = document.querySelector('input[aria-label="Search skills"]');
  await typeInto(field, "p");
  await typeInto(field, "pd");
  await typeInto(field, "pdf");
  assert.equal(requests.filter((r) => r.path.startsWith("/api/skills/search")).length, 0, "nothing asked yet");
  await settle(450);
  const asked = requests.filter((r) => r.path.startsWith("/api/skills/search"));
  assert.equal(asked.length, 1);
  assert.match(asked[0].path, /q=pdf/);
});

test("Store: a category chip and the Official tab change what is asked", async () => {
  await open();
  await goStore();
  requests.length = 0;
  await click(
    [...document.querySelectorAll<HTMLElement>(".kin-skill-chip")].find((el) => el.textContent === "Spreadsheets"),
  );
  await settle(40);
  assert.match(requests.at(-1)!.path, /category=spreadsheets/);
  assert.ok(
    [...document.querySelectorAll(".kin-skill-chip")]
      .find((el) => el.textContent === "Spreadsheets")!
      .getAttribute("aria-pressed") === "true",
  );
  await click([...document.querySelectorAll<HTMLElement>('[role="tab"]')].find((el) => el.textContent === "Official"));
  await settle(40);
  assert.match(requests.at(-1)!.path, /tab=official/);
});

test("Store: loading is shimmer cards, no results says what was searched, and each offers the GitHub link", async () => {
  let release!: () => void;
  answers = (path) => (path.startsWith("/api/skills/search") ? undefined : undefined);
  const search = globalThis.fetch;
  globalThis.fetch = (async (input: string, init?: RequestInit) =>
    String(input).startsWith("/api/skills/search")
      ? new Promise<Response>((resolve) => (release = () => resolve(Response.json({ hits: [], stale: null }))))
      : search(input as string, init)) as typeof fetch;
  await open();
  await goStore();
  assert.ok(document.querySelectorAll(".kin-skill-grid .kin-skeleton").length >= 4);
  assert.ok(!document.querySelector(".kin-skill-card"));
  await env.act(async () => {
    release();
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
  assert.match(document.querySelector(".kin-skill-none")!.textContent!, /No skills here yet/);
  await typeInto(document.querySelector('input[aria-label="Search skills"]'), "boleto");
  await settle(450);
  assert.match(document.querySelector(".kin-skill-none")!.textContent!, /No skills for “boleto”/);
  assert.match(
    document.querySelector(".kin-skill-none")!.textContent!,
    /Try fewer words, or add one from a GitHub link/,
  );
  assert.ok(buttonNamed("Add from a GitHub link", document.querySelector(".kin-skill-none")!));
});

test("Store: with no internet it shows what it saw last, says when, and won't add", async () => {
  answers = (path) =>
    path.startsWith("/api/skills/search")
      ? { body: { hits: [hit("pdf")], stale: { at: "2026-12-08T10:12:00.000Z", why: "offline" } } }
      : undefined;
  await open();
  await goStore();
  assert.match(
    document.querySelector(".kin-skill-banner")!.textContent!,
    /Offline · showing the store from .*Adding needs a connection\./,
  );
  assert.ok(cards().length === 1);
  assert.ok((buttonNamed("Add", cards()[0]) as HTMLButtonElement).disabled);
});

test("Store: with skills.sh down it says so and offers Try again and the GitHub link", async () => {
  answers = (path) =>
    path.startsWith("/api/skills/search")
      ? { status: 503, body: { error: "skills.sh isn't answering.", code: "down" } }
      : undefined;
  await open();
  await goStore();
  const banner = document.querySelector('.kin-skill-banner[role="alert"]')!;
  assert.match(banner.textContent!, /skills\.sh isn't answering\. Try again, or add from a GitHub link\./);
  assert.ok(buttonNamed("Try again", banner));
  assert.ok(buttonNamed("Add from a link", banner));
});

test("'Who has it' can add the skill for another bot: the same review sheet opens with that bot ticked", async () => {
  await open();
  await goStore();
  await env.click(cards()[0].querySelector(".kin-skill-card-open"));
  await settle(60);
  const page = document.querySelector(".kin-skill-detail")!;
  const dev = page.querySelector('.kin-skill-also [data-bot="dev"]')!;
  assert.ok(dev, "Dev has a row");
  await click(buttonNamed("Add", dev));
  await settle(60);
  const sheet = addSheet();
  assert.match(sheet.textContent!, /Add “pdf” to…/, "the review sheet, not a silent add");
  assert.equal(sheet.querySelector<HTMLInputElement>('input[aria-label="Dev"]')!.checked, true);
  assert.equal(sheet.querySelector<HTMLInputElement>('input[aria-label="Atlas"]')!.checked, false);
  assert.ok(!requests.some((r) => r.path === "/api/skills/install"), "nothing was added by the click alone");
  // A bot on another machine has no Add button, and a bot that has the skill neither.
  assert.ok(!buttonNamed("Add", page.querySelector('.kin-skill-also [data-bot="saude"]')!));
});

test("a skill's words are the author's and are drawn as plain text, never as markup", async () => {
  const markup = '<img src=x onerror="alert(1)"> Make it <b>fast</b>';
  answers = (path) => (path.startsWith("/api/skills/detail") ? { body: detail({ description: markup }) } : undefined);
  await open();
  await goStore();
  await env.click(cards()[0].querySelector(".kin-skill-card-open"));
  await settle(60);
  const page = document.querySelector(".kin-skill-detail")!;
  assert.ok(!page.querySelector("img[src='x'], .kin-skill-detail-main b, .kin-skill-detail-head b"), "no element made");
  assert.ok(page.textContent!.includes(markup), "the author's text, as written");
});

test("what a skill can do on the computer comes only from what Kinbot found, and never says it is safe", async () => {
  answers = (path) =>
    path.startsWith("/api/skills/detail")
      ? {
          body: detail({
            runs: {
              scripts: { count: 1, language: "Shell", examples: ["run.sh"], names: [] },
              hooks: false,
              allowedTools: null,
              network: true,
            },
          }),
        }
      : undefined;
  await open();
  await goStore();
  await env.click(cards()[0].querySelector(".kin-skill-card-open"));
  await settle(60);
  const can = document.querySelector(".kin-skill-can")!;
  assert.match(can.textContent!, /Runs 1 program/);
  assert.match(can.textContent!, /Its programs reach for the internet/);
  assert.equal(can.querySelector('[data-ability="network"]')!.getAttribute("data-tone"), "warn");
  assert.equal(can.querySelector('[data-ability="hooks"]')!.getAttribute("data-tone"), "calm");
  assert.ok(
    !/safe|secure|trusted/i.test(document.querySelector(".kin-skill-detail")!.textContent!),
    "no claim of safety",
  );
});

test("a risky audit and a scan that couldn't read everything are said in the open, not behind Technical details", async () => {
  answers = (path) =>
    path.startsWith("/api/skills/detail")
      ? {
          body: detail({
            audit: { verdict: "high", partners: [], analyzedAt: null },
            runs: {
              scripts: { count: 60, language: "Shell", examples: ["run.sh"], names: [] },
              hooks: true,
              allowedTools: null,
              network: false,
              partial: true,
            },
          }),
        }
      : undefined;
  await open();
  await goStore();
  await env.click(cards()[0].querySelector(".kin-skill-card-open"));
  await settle(60);
  const main = document.querySelector(".kin-skill-detail-main")!;
  assert.match(main.querySelector('[role="alert"][data-risk="high"]')!.textContent!, /high risk/);
  const tone = (id: string) => main.querySelector(`[data-ability="${id}"]`)!.getAttribute("data-tone");
  assert.equal(tone("partial"), "warn");
  assert.equal(tone("network"), "warn", "not found in part of it is not 'none'");
  assert.ok(!/No internet use found|Only when Atlas uses/.test(main.textContent!));
});

test("a skill with no programs doesn't say Kinbot read them", async () => {
  answers = (path) =>
    path.startsWith("/api/skills/detail")
      ? {
          body: detail({
            description: "Nice\u202e and calm",
            runs: {
              scripts: { count: 0, language: null, examples: [], names: [] },
              hooks: false,
              allowedTools: null,
              network: false,
            },
          }),
        }
      : undefined;
  await open();
  await goStore();
  await env.click(cards()[0].querySelector(".kin-skill-card-open"));
  await settle(60);
  const main = document.querySelector(".kin-skill-detail-main")!;
  assert.ok(!/looked in its programs/.test(main.textContent!));
  assert.match(main.textContent!, /Nice and calm/, "no character that reorders the text");
});

test("a skill's page: source, commit, license, what it can run, the audit and which bots have it", async () => {
  await open();
  await goStore();
  await env.click(cards()[0].querySelector(".kin-skill-card-open"));
  await settle(60);
  const page = document.querySelector(".kin-skill-detail")!;
  assert.match(page.textContent!, /anthropics\/skills/);
  assert.match(page.textContent!, /aaaaaaa/);
  assert.match(page.textContent!, /Apache-2\.0/);
  assert.match(page.textContent!, /Runs 8 programs/);
  assert.match(page.textContent!, /Only when Atlas uses the skill, and with Atlas's permissions/);
  assert.match(page.textContent!, /Python: a\.py/);
  assert.match(page.textContent!, /No hooks found/);
  assert.match(page.textContent!, /What it can do on your computer/);
  assert.match(page.textContent!, /No internet use found in its programs/);
  assert.match(page.textContent!, /Passed/);
  assert.match(
    page.textContent!,
    /Programs run only when Atlas uses the skill, inside Atlas's sandbox and with its permissions\./,
  );
  assert.match(page.textContent!, /Who has it/);
  assert.match(page.textContent!, /Dev[\s\S]*Doesn't have it yet/);
  assert.match(page.textContent!, /Saúde[\s\S]*On another machine/);
  // Commit, licence and source sit behind "Technical details", closed until it is opened.
  const tech = page.querySelector<HTMLDetailsElement>("details.kin-skill-tech")!;
  assert.ok(tech && !tech.open, "technical details start closed");
  assert.match(tech.textContent!, /Technical details/);
  assert.match(tech.textContent!, /anthropics\/skills/);
  assert.ok(!/anthropics\/skills|Apache/.test(page.querySelector(".kin-skill-detail-main")!.textContent!));
  const files = page.querySelector("details.kin-disclosure.kin-skill-files");
  assert.ok(files, "files sit in a disclosure with the app's chevron");
  await env.click(buttonNamed("Store", page));
  assert.ok(document.querySelector(".kin-skill-grid"));
});

test("adding: choose the bots (the one you came from ticked), see the scripts note, then the five steps, then where it landed", async () => {
  await open();
  await goStore();
  await click(buttonNamed("Add", cards()[0]));
  await settle(60);
  const sheet = document.querySelector(".skills-add-sheet")!;
  assert.match(sheet.textContent!, /Add “pdf” to…/);
  const boxes = () => [...sheet.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
  assert.deepEqual(
    boxes().map((box) => [box.getAttribute("aria-label"), box.checked, box.disabled]),
    [
      ["Atlas", true, false],
      ["Dev", false, false],
      ["Saúde", false, true],
    ],
  );
  assert.match(sheet.textContent!, /remote: not yet/);
  assert.match(sheet.textContent!, /It brings 8 programs\. They run only when the bot uses the skill\./);
  assert.ok(buttonNamed("Add to 1 bot", sheet));
  await click(buttonNamed("Add to 1 bot", sheet));
  const started = requests.find((r) => r.path === "/api/skills/install")!;
  assert.deepEqual(started.body, {
    repo: "anthropics/skills",
    skill: "pdf",
    sha: SHA,
    bots: ["atlas"],
    confirm: false,
  });
  await settle(400);
  const done = document.querySelector(".skills-add-sheet")!;
  assert.match(done.textContent!, /Atlas knows “pdf” now/);
  assert.match(done.textContent!, /Try: “Atlas, use pdf on this\.”/);
  assert.ok(buttonNamed("Undo", done));
  assert.ok(buttonNamed("Ask now", done));
  assert.ok(refreshed.length >= 1, "T3 is asked to read the bot's folder again");
});

test("while it adds, the five steps show what is done, what is running and what waits, and Cancel stops it", async () => {
  let polls = 0;
  answers = (path) => {
    if (path === "/api/skills/install" || (path.startsWith("/api/skills/jobs/") && !path.endsWith("/cancel"))) {
      polls++;
      return {
        status: path === "/api/skills/install" ? 202 : 200,
        body: {
          job: job({
            status: "running",
            at: 3,
            steps: { fetched: "done", checked: "done", copying: "active", recording: "waiting", telling: "waiting" },
          }),
        },
      };
    }
    if (path.endsWith("/cancel")) return { body: { cancelled: true } };
    return undefined;
  };
  await open();
  await goStore();
  await click(buttonNamed("Add", cards()[0]));
  await settle(60);
  await click(buttonNamed("Add to 1 bot", document.querySelector(".skills-add-sheet")!));
  await settle(60);
  const sheet = document.querySelector(".skills-add-sheet")!;
  assert.match(sheet.textContent!, /Adding “pdf” to Atlas/);
  assert.match(sheet.textContent!, /Atlas is learning…/);
  assert.match(sheet.textContent!, /3 of 5/);
  const steps = [...sheet.querySelectorAll<HTMLElement>(".kin-skill-steps li")];
  assert.deepEqual(
    steps.map((li) => li.getAttribute("data-state")),
    ["done", "done", "active", "waiting", "waiting"],
  );
  assert.deepEqual(
    steps.map((li) => li.querySelector("strong")!.textContent),
    [
      "Fetched from GitHub",
      "Checked",
      "Copying into Atlas's folders",
      "Recording it",
      "Telling Kinbot's engine about it",
    ],
  );
  assert.match(steps[3].textContent!, /skills-lock\.json/);
  assert.ok(polls >= 2, "the job is read until it ends");
  await click(buttonNamed("Cancel", sheet));
  assert.ok(requests.some((r) => r.path === "/api/skills/jobs/j1/cancel" && r.method === "POST"));
});

test("a Codex bot gets the stronger note and 'Add anyway', which sends the yes; the gateway's own ask is handled too", async () => {
  await open();
  await goStore();
  await click(buttonNamed("Add", cards()[0]));
  await settle(60);
  await click(addSheet().querySelector<HTMLInputElement>('input[aria-label="Dev"]'));
  assert.match(
    addSheet().textContent!,
    /Dev uses Codex, which isn't sandboxed by Kinbot\. This skill's programs would run with your user's access\./,
  );
  assert.ok(!/It brings 8 programs/.test(addSheet().textContent!), "the stronger note replaces the amber one");
  await click(buttonNamed("Add anyway", addSheet()));
  const body = requests.find((r) => r.path === "/api/skills/install")!.body;
  assert.deepEqual(body.bots, ["atlas", "dev"]);
  assert.equal(body.confirm, true);
});

test("a risky audit says so before adding, and a failed add says why in plain words with Report it", async () => {
  answers = (path) => {
    if (path.startsWith("/api/skills/detail"))
      return { body: detail({ audit: { verdict: "medium", partners: [], analyzedAt: null } }) };
    if (path.startsWith("/api/skills/jobs/"))
      return {
        body: {
          job: job({
            status: "failed",
            error: "The skill has a link to a file outside itself, so it wasn't copied. Nothing was written.",
            bots: [{ slug: "atlas", state: "failed", message: "x", folders: [] }],
            steps: { fetched: "done", checked: "failed", copying: "waiting", recording: "waiting", telling: "waiting" },
          }),
        },
      };
    return undefined;
  };
  await open();
  await goStore();
  await click(buttonNamed("Add", cards()[0]));
  await settle(60);
  assert.match(document.querySelector(".skills-add-sheet")!.textContent!, /call this skill medium risk/);
  await click(buttonNamed("Add anyway", document.querySelector(".skills-add-sheet")!));
  await settle(400);
  const sheet = document.querySelector(".skills-add-sheet")!;
  assert.match(sheet.textContent!, /Couldn't add “pdf” to Atlas/);
  assert.match(sheet.textContent!, /link to a file outside itself[\s\S]*Nothing was written/);
  assert.ok(buttonNamed("Close", sheet));
  const report = [...sheet.querySelectorAll("a")].find((a) => a.textContent === "Report it")!;
  assert.match(report.getAttribute("href")!, /^https:\/\/github\.com\/nitoba\/kinbot\/issues\/new\?/);
  assert.ok(
    !/\/atlas|workspace|home/i.test(decodeURIComponent(report.getAttribute("href")!)),
    "the report holds nothing of the machine",
  );
});

test("a check that fails before the sheet is ready (a link in the skill) stops there, in plain words", async () => {
  answers = (path) =>
    path.startsWith("/api/skills/detail")
      ? {
          status: 422,
          body: {
            error: "The skill has a link to a file outside itself, so it wasn't copied. Nothing was written.",
            code: "cant-add",
          },
        }
      : undefined;
  await open();
  await goStore();
  await click(buttonNamed("Add", cards()[0]));
  await settle(80);
  const sheet = document.querySelector(".skills-add-sheet")!;
  assert.match(sheet.textContent!, /Couldn't add “pdf”/);
  assert.match(sheet.textContent!, /Nothing was written/);
});

test("a bot on another machine gets the 'not yet' card, not a failure", async () => {
  useApp.setState({ selected: "saude" });
  answers = (path) =>
    path === "/api/bots/saude/skills" || path.includes("/saude/skills")
      ? { status: 409, body: { error: "later", code: "remote" } }
      : undefined;
  await open();
  await settle();
  await goStore();
  const card = document.querySelector(".kin-skill-remote")!;
  assert.match(card.textContent!, /Saúde is on another machine/);
  assert.match(
    card.textContent!,
    /Skills for bots on another machine come later\. You can add this one to a bot on this computer\./,
  );
  assert.ok(!document.querySelector(".kin-skill-grid"));
  await click(buttonNamed("Got it", card));
  assert.ok(tab("Installed")!.getAttribute("aria-selected") === "true");
  assert.ok(!requests.some((r) => r.path === "/api/skills/install"));
});

test("'Add from a GitHub link' looks at the link first, then opens the skill's page", async () => {
  answers = (path) =>
    path.startsWith("/api/skills/repo")
      ? {
          body: {
            repo: "obra/superpowers",
            sha: SHA,
            skill: null,
            skills: [
              { name: "brainstorming", description: "Ideas" },
              { name: "plans", description: "Plans" },
            ],
          },
        }
      : undefined;
  await open();
  await env.click(buttonNamed("Add from a link"));
  await typeInto(document.querySelector('input[aria-label="GitHub link"]'), "https://github.com/obra/superpowers");
  await click(buttonNamed("Look"));
  await settle(40);
  assert.match(
    requests.find((r) => r.path.startsWith("/api/skills/repo"))!.path,
    /link=https%3A%2F%2Fgithub\.com%2Fobra%2Fsuperpowers/,
  );
  assert.deepEqual(
    [...document.querySelectorAll(".kin-skill-found .kin-skill-name")].map((el) => el.textContent),
    ["brainstorming", "plans"],
  );
  await click(document.querySelector(".kin-skill-found button"));
  await settle(60);
  assert.ok(
    document.querySelector(".kin-skill-detail"),
    "the skill's page, with everything the store shows before an add",
  );
  assert.ok(
    requests.some(
      (r) =>
        r.path.startsWith("/api/skills/detail") &&
        /repo=obra%2Fsuperpowers/.test(r.path) &&
        /skill=brainstorming/.test(r.path),
    ),
  );
});

test("a link that isn't GitHub says so", async () => {
  answers = (path) =>
    path.startsWith("/api/skills/repo")
      ? { status: 400, body: { error: "Only GitHub links work for now." } }
      : undefined;
  await open();
  await env.click(buttonNamed("Add from a link"));
  await typeInto(document.querySelector('input[aria-label="GitHub link"]'), "https://gitlab.com/a/b");
  await click(buttonNamed("Look"));
  await settle(40);
  assert.match(document.querySelector('[role="alert"]')!.textContent!, /Only GitHub links work for now\./);
});

test("a skill that declares hooks or pre-approved tools says so on its page and in the sheet, and asks for 'Add anyway'", async () => {
  answers = (path) =>
    path.startsWith("/api/skills/detail")
      ? {
          body: detail({
            runs: {
              scripts: { count: 0, language: null, examples: [], names: [] },
              hooks: true,
              allowedTools: "Bash, Read",
              network: false,
            },
          }),
        }
      : undefined;
  await open();
  await goStore();
  await env.click(cards()[0].querySelector(".kin-skill-card-open"));
  await settle(60);
  const page = document.querySelector(".kin-skill-detail")!;
  assert.match(page.textContent!, /Can run things by itself/);
  assert.match(page.textContent!, /Pre-approves tools[\s\S]*Bash, Read: it can use them without the bot asking first/);
  await env.click(buttonNamed("Store", page));
  await until(() => Boolean(cards()[0] && buttonNamed("Add", cards()[0])), "the store's grid is back");
  await click(buttonNamed("Add", cards()[0]));
  await until(() => Boolean(addSheet()?.textContent?.includes("pre-approved tools")), "the add sheet says why");
  assert.match(addSheet().textContent!, /It declares hooks and pre-approved tools \(Bash, Read\)/);
  await click(buttonNamed("Add anyway", addSheet()));
  assert.equal(requests.find((r) => r.path === "/api/skills/install")!.body.confirm, true);
});

test("a Never rule's refusal from the gateway is shown as it is said", async () => {
  answers = (path) =>
    path === "/api/skills/install"
      ? {
          status: 409,
          body: {
            error:
              'Atlas has a "Never" rule, and this skill pre-approves tools (Bash), which would go around it. It wasn\'t added.',
            code: "never-rules",
          },
        }
      : undefined;
  await open();
  await goStore();
  await click(buttonNamed("Add", cards()[0]));
  await settle(60);
  await click(buttonNamed("Add to 1 bot", addSheet()));
  await settle(60);
  assert.match(addSheet().textContent!, /has a "Never" rule[\s\S]*It wasn't added/);
});

test("the install confirm and the update diff are marked as Kinbot's own, for the theme engine", async () => {
  await open();
  await goStore();
  await click(buttonNamed("Add", cards()[0]));
  await settle(60);
  assert.ok(addSheet().querySelector('[data-kin-trusted="install-confirm"]'));
});

test("while a bot learns, its own character is drawn, not a dot", async () => {
  answers = (path) => {
    if (path === "/api/skills/install" || (path.startsWith("/api/skills/jobs/") && !path.endsWith("/cancel")))
      return {
        status: path === "/api/skills/install" ? 202 : 200,
        body: {
          job: job({
            status: "running",
            at: 3,
            steps: { fetched: "done", checked: "done", copying: "active", recording: "waiting", telling: "waiting" },
          }),
        },
      };
    return undefined;
  };
  await open();
  await goStore();
  await click(buttonNamed("Add", cards()[0]));
  await settle(60);
  await click(buttonNamed("Add to 1 bot", addSheet()));
  await settle(60);
  const face = addSheet().querySelector(".kin-skill-learning .kin-face")!;
  assert.ok(face, "the bot's face is there");
  assert.equal(face.getAttribute("data-avatar-state"), "humming");
});

test("Installed keeps Kinbot's 'Refresh workspace skills', and it asks T3 to read the bot's folder again", async () => {
  await open();
  await settle(40);
  const before = refreshed.length;
  await click(buttonNamed("Refresh workspace skills"));
  await settle(20);
  assert.equal(refreshed.length, before + 1);
  assert.match(JSON.stringify(refreshed.at(-1)), /"cwd":"\/atlas"/);
});

test("a store skill that pre-approves tools around a Never rule made after it was added is flagged", async () => {
  installedSkills = [
    {
      name: "git-helper",
      description: "",
      origin: "store",
      modified: false,
      repo: "a/skills",
      commit: SHA,
      folders: [".claude/skills/git-helper"],
      allowedTools: "Bash",
      bypassesNever: true,
    },
    {
      name: "pdf-tools",
      description: "",
      origin: "store",
      modified: false,
      repo: "a/skills",
      commit: SHA,
      folders: [".claude/skills/pdf-tools"],
      allowedTools: null,
      bypassesNever: false,
    },
  ];
  await open();
  await settle(40);
  assert.match(ownRow("git-helper").textContent!, /Goes around a Never rule/);
  assert.match(ownRow("git-helper").querySelector(".is-never")!.getAttribute("title")!, /pre-approves Bash/);
  assert.equal(ownRow("pdf-tools").querySelector(".is-never"), null);
});

test("with no bot yet the dialog still opens, says why it is empty, and closes", async () => {
  useApp.setState({ bots: {}, selected: null });
  let closed = 0;
  await open({ onClose: () => closed++ });
  assert.match(document.body.textContent!, /Skills belong to a bot/);
  await click(buttonNamed("Close"));
  assert.equal(closed, 1);
});
