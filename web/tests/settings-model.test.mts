// The Settings page's data shape (delivery 8): the sections and their groups, where the modal's panes went, the
// search over the rows' words, and what a field shows while it saves (saving, saved, error and Try again, ordered writes).
import assert from "node:assert/strict";
import { test } from "node:test";
import { fieldSaver, failureText, type FieldState } from "../src/lib/kinbot/fieldSave.ts";
import {
  firstMatch,
  GROUPS,
  rowsOf,
  searchSettings,
  sectionForPane,
  sectionOf,
  sectionValue,
  SECTION_IDS,
  SECTIONS,
  type Env,
} from "../src/lib/kinbot/settingsModel.ts";

const EVERYTHING: Env = {
  fullscreen: true,
  "t3-transcription": true,
  "main-profile": true,
  "cloud-provider": true,
  "cloud-model": true,
  account: true,
};

test("twenty-four sections in the design's four groups and the closed Advanced one, in its order", () => {
  assert.deepEqual(
    GROUPS.map((group) => [group.label, SECTIONS.filter((section) => section.group === group.id).map((s) => s.label)]),
    [
      [
        "You",
        [
          "Your account",
          "Organization",
          "People",
          "Roles",
          "Team usage",
          "Log",
          "General",
          "Appearance",
          "Notifications",
          "Voice",
        ],
      ],
      ["Bots", ["Bots", "Permissions", "Models", "Usage and limits"]],
      ["Access", ["Connectors", "Vault", "Remote access", "Channels"]],
      ["System", ["Updates"]],
      ["Advanced", ["Room router", "Machines", "Computer", "Usage stats", "Beta"]],
    ],
  );
  assert.equal(SECTION_IDS.length, 24);
  assert.equal(new Set(SECTION_IDS).size, 24);
});

test("every section says what it is, and every row has a label and a helper and an id of its own", () => {
  const ids = new Set<string>();
  for (const section of SECTIONS) {
    assert.ok(section.subtitle.endsWith("."), `${section.id} has a one-line subtitle`);
    assert.ok(section.rows.length > 0, `${section.id} has rows`);
    for (const row of section.rows) {
      assert.equal(
        row.id.split(".")[0],
        section.id === "remote-access" ? "remote" : section.id,
        `${row.id} belongs to ${section.id}`,
      );
      assert.ok(row.label.length > 0 && row.helper.length > 0, `${row.id} has words`);
      assert.ok(!ids.has(row.id), `${row.id} is unique`);
      ids.add(row.id);
    }
  }
});

test("every pane of the modal has a section, and the old call sites' pane ids lead to it", () => {
  const legacy: Record<string, string | null> = {
    overview: null,
    general: "general",
    timezone: "general",
    bots: "bots",
    appearance: "appearance",
    computer: "computer",
    machines: "machines",
    mcp: "connectors",
    permissions: "permissions",
    notifications: "notifications",
    vault: "vault",
    access: "remote-access",
    updates: "updates",
    beta: "beta",
    "usage-stats": "usage-stats",
    models: "models",
  };
  for (const [pane, section] of Object.entries(legacy)) assert.equal(sectionForPane(pane), section, pane);
  for (const id of SECTION_IDS) assert.equal(sectionForPane(id), id, "a section id names itself");
  assert.equal(sectionForPane("nothing"), null);
  assert.equal(sectionForPane(null), null);
});

test("the account's rows are there once there is an account, and its invitation only until then (issue #240)", () => {
  const account = sectionOf("account")!;
  const before = rowsOf(account, { "no-account": true }).map((row) => row.id);
  assert.deepEqual(before, ["account.name", "account.invite", "account.keys"]);
  assert.deepEqual(
    rowsOf(account, { "no-account": true, "sign-out": true }).map((row) => row.id),
    ["account.name", "account.invite", "account.keys", "account.sign-out"],
    "an install with a password has a session to leave",
  );
  const after = rowsOf(account, { account: true, "sign-out": true }).map((row) => row.id);
  assert.deepEqual(after, [
    "account.name",
    "account.email",
    "account.password",
    "account.two-steps",
    "account.devices",
    "account.keys",
    "account.sign-out",
  ]);
  // The name and Sign out left General for it.
  const general = rowsOf(sectionOf("general")!, EVERYTHING).map((row) => row.id);
  assert.ok(!general.includes("general.name") && !general.includes("general.sign-out"));
  assert.equal(sectionForPane("account"), "account", "the old pane name opens it");
});

test("rows that need something are there only when the device or server has it", () => {
  const general = sectionOf("general")!;
  const without = rowsOf(general, {}).map((row) => row.id);
  assert.ok(!without.includes("general.cloud-key"));
  assert.ok(without.includes("general.language"));
  // "On this computer" (T3's local speech models) is a way of Voice only where T3 can transcribe.
  const voice = sectionOf("voice")!;
  assert.ok(!rowsOf(voice, {}).some((row) => row.id === "voice.local"));
  assert.ok(rowsOf(voice, EVERYTHING).some((row) => row.id === "voice.local"));
  assert.ok(!rowsOf(sectionOf("appearance")!, {}).some((row) => row.id === "appearance.fullscreen"));
  assert.ok(!rowsOf(sectionOf("beta")!, { "main-profile": false }).some((row) => row.id === "beta.profiles"));
});

test("search keeps the sections with a matching row or name, and says which rows match", () => {
  const none = searchSettings("", EVERYTHING);
  assert.equal(none.sections.length, 24);
  assert.equal(none.rows.size, 0);

  const theme = searchSettings("theme", EVERYTHING);
  assert.deepEqual(
    theme.sections.map((section) => section.id),
    ["appearance"],
  );
  assert.deepEqual([...theme.rows.get("appearance")!], ["appearance.theme", "appearance.themes"]);

  // The helper counts, not only the label: "after a tap" is in no label, only in Full screen's helper.
  assert.deepEqual([...searchSettings("after a tap", EVERYTHING).rows.get("appearance")!], ["appearance.fullscreen"]);
  assert.deepEqual(searchSettings("after a tap", { fullscreen: false }).sections, []);
});

test("search ignores case and accents, takes every word, and finds a section by its name alone", () => {
  assert.deepEqual(
    searchSettings("TIME ZONE", EVERYTHING).sections.map((s) => s.id),
    ["general"],
  );
  assert.deepEqual(searchSettings("fuso", EVERYTHING).sections, []);
  assert.deepEqual(
    searchSettings("tíme zône", EVERYTHING).sections.map((s) => s.id),
    ["general"],
  );
  const remote = searchSettings("remote access", EVERYTHING);
  assert.deepEqual(
    remote.sections.map((section) => section.id),
    ["remote-access"],
  );
  // Found by its name alone: no row of it matches, so nothing narrows it and the page shows every row.
  assert.ok(!remote.rows.has("remote-access"));
  // A section found by its name and by a row keeps both: the row is lit up.
  const vault = searchSettings("vault", EVERYTHING);
  assert.ok(vault.sections.some((section) => section.id === "vault") && vault.rows.get("vault")?.has("vault.items"));
  assert.ok(vault.rows.get("beta")?.has("beta.profiles"), "a row of another section that says Vault is a hit there");
});

test("the design's empty search: nothing matches “dark mode”", () => {
  const result = searchSettings("dark mode", EVERYTHING);
  assert.deepEqual(result.sections, []);
  assert.equal(result.rows.size, 0);
  assert.deepEqual(
    searchSettings("theme", EVERYTHING).sections.map((s) => s.id),
    ["appearance"],
    "Try “theme”",
  );
});

test("the first match is what the page scrolls to", () => {
  const result = searchSettings("api key", EVERYTHING);
  assert.equal(firstMatch(result, "general", EVERYTHING), "general.cloud-key");
  assert.equal(firstMatch(result, "beta", EVERYTHING), null);
});

test("the phone's list shows a value where the app has one", () => {
  assert.deepEqual(sectionValue("permissions", { fullAccessBots: 1 }), { text: "1 full access", tone: "warn" });
  assert.equal(sectionValue("permissions", { fullAccessBots: 0 }), null);
  assert.deepEqual(sectionValue("remote-access", { fullAccessBots: 0, remoteWay: "Tailscale" }), { text: "Tailscale" });
  assert.equal(sectionValue("remote-access", { fullAccessBots: 0, remoteWay: null }), null);
  assert.equal(sectionValue("appearance", { fullAccessBots: 0 }), null, "the board shows no value on Appearance");
  assert.equal(sectionValue("vault", { fullAccessBots: 3 }), null);
});

// ---------- what a field shows while it saves ----------

function watch(savedMs = 2_500) {
  const seen: FieldState[] = [];
  const saver = fieldSaver((state) => seen.push(state), savedMs);
  return { saver, seen, kinds: () => seen.map((state) => state.kind) };
}

const deferred = () => {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
};

test("a write shows Saving…, then Saved, then nothing", async () => {
  const { saver, kinds } = watch(5);
  const write = deferred();
  const run = saver.run(() => write.promise);
  assert.deepEqual(kinds(), ["saving"]);
  write.resolve();
  assert.equal(await run, true);
  assert.deepEqual(kinds(), ["saving", "saved"]);
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.deepEqual(kinds(), ["saving", "saved", "idle"]);
});

test("a failed write says why, and Try again repeats the same write", async () => {
  const { saver, seen, kinds } = watch(5);
  let calls = 0;
  const write = async () => {
    calls++;
    if (calls === 1) throw new Error("Kinbot's engine didn't answer");
  };
  assert.equal(await saver.run(write), false);
  assert.deepEqual(seen.at(-1), { kind: "error", message: "Kinbot's engine didn't answer" });
  assert.equal(await saver.retry(), true);
  assert.equal(calls, 2);
  assert.deepEqual(kinds().slice(-2), ["saving", "saved"]);
  saver.dispose();
});

test("a failure without words still says something", () => {
  assert.equal(failureText(new Error("  ")), "Kinbot's engine didn't answer");
  assert.equal(failureText("boom"), "Kinbot's engine didn't answer");
  assert.equal(failureText(new Error("Disk full")), "Disk full");
});

test("an older write that finishes late never turns a newer Saving… into Saved or an error", async () => {
  const { saver, kinds, seen } = watch(5);
  const first = deferred();
  const second = deferred();
  const a = saver.run(() => first.promise);
  const b = saver.run(() => second.promise);
  first.reject(new Error("old failure"));
  assert.equal(await a, false);
  assert.deepEqual(kinds(), ["saving", "saving"], "the older failure is not shown while a newer write runs");
  second.resolve();
  assert.equal(await b, true);
  assert.equal(seen.at(-1)?.kind, "saved");
  saver.dispose();
});

test("Try again repeats the newest write, not an older one", async () => {
  const { saver } = watch(5);
  const values: string[] = [];
  const save = (value: string, fail: boolean) => async () => {
    values.push(value);
    if (fail) throw new Error("no");
  };
  await saver.run(save("one", false));
  await saver.run(save("two", true));
  await saver.retry();
  assert.deepEqual(values, ["one", "two", "two"]);
  saver.dispose();
});

test("Connectors has the apps and the MCP servers, and Computer keeps a link to where the servers went", () => {
  assert.deepEqual(
    sectionOf("connectors")!.rows.map((entry) => entry.id),
    ["connectors.apps", "connectors.mcp"],
  );
  const computer = sectionOf("computer")!.rows.map((entry) => entry.id);
  assert.ok(computer.includes("computer.connectors"), "the link stays");
  assert.ok(!computer.includes("computer.mcp"), "the list itself moved");
  assert.equal(
    sectionOf("computer")!.rows.find((entry) => entry.id === "computer.connectors")!.label,
    "MCP servers moved to Connectors",
  );
  // Searching for the servers finds them where they are now, and the link where they were.
  const found = searchSettings("mcp servers", EVERYTHING);
  assert.deepEqual(
    found.sections.map((section) => section.id),
    ["connectors", "computer"],
  );
  assert.deepEqual([...found.rows.get("connectors")!], ["connectors.mcp"]);
  assert.deepEqual([...found.rows.get("computer")!], ["computer.connectors"]);
});

const ids = (query: string) => searchSettings(query, EVERYTHING).sections.map((section) => section.id);

test("a group's name finds its sections, and a password is found in the Vault", () => {
  for (const id of ["room-router", "machines", "computer", "usage-stats", "beta"] as const)
    assert.ok(ids("advanced").includes(id) && ids("Adv").includes(id), id);
  assert.ok(ids("password").includes("vault"));
});

const usageRows = (query: string, env: Env) => [...(searchSettings(query, env).rows.get("usage") ?? [])];
test("(#423) a search finds the reserve model before anyone uses it, and its rows only once somebody does", () => {
  assert.deepEqual(usageRows("reserve model", EVERYTHING), ["usage.reservePlans"]);
  assert.deepEqual(usageRows("switch when the plan", EVERYTHING), []);
  assert.deepEqual(usageRows("switch when the plan", { ...EVERYTHING, reserve: true }), ["usage.reserveAt"]);
});
