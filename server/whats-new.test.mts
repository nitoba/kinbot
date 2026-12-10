// What's new (issue #200): the file format and its reader (shared/whats-new.mts), the gateway's answer for the versions since
// the one seen (server/whats-new.mts), and the "seen" version's rules.
import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  compareVersions,
  hasFallback,
  parseGo,
  parseWhatsNewFile,
  pickText,
  plainText,
  readWhatsNewText,
  safeImageUrl,
  WHATS_NEW_KEEP,
  whatsNewProblems,
} from "../shared/whats-new.mts";
import { settlePalette } from "./palette.mts";
import { createUpdateChecker } from "./release.mts";
import {
  createWhatsNew,
  createWhatsNewRoutes,
  existingInstallSeen,
  settleWhatsNewSeen,
  startedBefore,
  whatsNewDir,
  whatsNewSeenPatch,
} from "./whats-new.mts";

const item = (title: string, extra: Record<string, unknown> = {}) => ({
  icon: "languages",
  title: { en: title, "pt-BR": `${title} (pt)` },
  text: { en: `${title} text`, "pt-BR": `${title} texto` },
  ...extra,
});
const file = (extra: Record<string, unknown> = {}) => ({ important: true, items: [item("One")], ...extra });

test("a file keeps plain text only: tags, control characters and direction overrides go", () => {
  const parsed = parseWhatsNewFile(
    file({
      items: [
        item("<img src=x onerror=alert(1)>Safe <b>title</b>", {
          text: { en: "Line\u0000 one‮\n  two <script>alert(1)</script>" },
        }),
      ],
    }),
  );
  assert.equal(parsed?.items[0].title.en, "Safe title");
  assert.equal(parsed?.items[0].text.en, "Line one two");
  assert.equal(plainText("a<b", 10), "a<b");
  assert.equal(plainText("x".repeat(30), 10).length, 10);
});

test("words with a < are words, and only real tags go", () => {
  for (const words of ["Faster when < 5 bots run", "Faster when <5 bots run > 3 hours", "Use Map<string> here"])
    assert.equal(plainText(words, 80), words);
  assert.equal(plainText('<b class="x">Bold</b> and <br/>a<!-- hidden -->b', 80), "Bold and ab");
});

test("an icon outside the list becomes sparkles; a file with nothing to show is null", () => {
  assert.equal(parseWhatsNewFile(file({ items: [item("A", { icon: "<svg>" })] }))?.items[0].icon, "sparkles");
  assert.equal(parseWhatsNewFile({ important: true, items: [] }), null);
  assert.equal(parseWhatsNewFile({ items: [{ title: { en: "no text" } }] }), null);
  assert.equal(parseWhatsNewFile([]), null);
  assert.equal(parseWhatsNewFile("text"), null);
  assert.equal(readWhatsNewText("not json"), null);
  assert.equal(readWhatsNewText(" ".repeat(70 * 1024)), null);
});

test("at most 7 highlights; a version of only fixes is never important", () => {
  const many = parseWhatsNewFile(file({ items: Array.from({ length: 12 }, (_, i) => item(`T${i}`)) }));
  assert.equal(many?.items.length, 7);
  const fixes = parseWhatsNewFile({ important: true, items: [], fixes: [{ en: "A fix" }, "Another"], moreFixes: 3 });
  assert.equal(fixes?.important, false);
  assert.equal(fixes?.fixes.length, 2);
  assert.equal(fixes?.moreFixes, 3);
  assert.equal(parseWhatsNewFile(file({ moreFixes: -4 }))?.moreFixes, 0);
});

test("a deep link is one of a closed set of places in the app", () => {
  assert.equal(JSON.stringify(parseGo("settings/general")), '{"kind":"settings","section":"general"}');
  assert.equal(JSON.stringify(parseGo("home")), '{"kind":"page","page":"home"}');
  for (const bad of [
    "javascript:alert(1)",
    "https://example.com",
    "/?page=x",
    "settings/../x",
    "settings/",
    "Settings/x",
    7,
  ])
    assert.equal(parseGo(bad), null, String(bad));
  const kept = parseWhatsNewFile(
    file({ items: [item("A", { try: { go: "settings/access", label: { en: "Look" } } })] }),
  );
  assert.equal(kept?.items[0].try?.go, "settings/access");
  const dropped = parseWhatsNewFile(file({ items: [item("A", { try: { go: "https://evil.test" } })] }));
  assert.equal(dropped?.items[0].try, undefined);
});

test("an image is an asset of one of Kinbot's releases, never anything else", () => {
  const ok = "https://github.com/nitoba/kinbot/releases/download/v0.2.2/shot.png";
  assert.equal(safeImageUrl(ok), ok);
  for (const bad of [
    "https://objects.githubusercontent.com/x/shot.png",
    "https://github.com/someone/else/releases/download/v1/shot.png",
    "https://github.com/nitoba/kinbot/releases/download/../../../../someone/else/raw/a.png",
    "https://github.com/nitoba/kinbot/releases/download/%2e%2e/%2e%2e/a.png",
    "http://github.com/a.png",
    "https://evil.test/a.png",
    "https://github.com.evil.test/a.png",
    "https://user:pw@github.com/a.png",
    "javascript:alert(1)",
    "data:image/png;base64,AAAA",
    "//github.com/a.png",
    "",
    42,
  ])
    assert.equal(safeImageUrl(bad), null, String(bad));
  assert.equal(
    parseWhatsNewFile(file({ items: [item("A", { image: { url: "http://github.com/a.png" } })] }))?.items[0].image,
    undefined,
  );
  assert.equal(
    parseWhatsNewFile(file({ items: [item("A", { image: { url: ok, alt: { en: "A screen" } } })] }))?.items[0].image
      ?.url,
    ok,
  );
});

test("the person's language, English with a flag when there is no translation", () => {
  assert.deepEqual(pickText({ en: "Hi", "pt-BR": "Oi" }, "pt-BR"), { text: "Oi", fallback: false });
  assert.deepEqual(pickText({ en: "Hi" }, "pt-BR"), { text: "Hi", fallback: true });
  assert.deepEqual(pickText({ en: "Hi", "pt-BR": "Oi" }, "en"), { text: "Hi", fallback: false });
  const parsed = parseWhatsNewFile({
    important: true,
    items: [{ icon: "bot", title: { en: "A" }, text: { en: "B" } }],
  })!;
  assert.equal(hasFallback(parsed, "pt-BR"), true);
  assert.equal(hasFallback(parsed, "en"), false);
  assert.equal(hasFallback(parseWhatsNewFile(file())!, "pt-BR"), false);
  const half = parseWhatsNewFile(file({ items: [item("A"), { icon: "bot", title: { en: "B" }, text: { en: "C" } }] }))!;
  assert.equal(hasFallback(half, "pt-BR"), true); // one untranslated row is enough to say so
});

test("versions compare as versions", () => {
  assert.ok(compareVersions("0.2.10", "0.2.9") > 0);
  assert.ok(compareVersions("0.2.3-preview.1", "0.2.3") < 0);
  assert.equal(compareVersions("1.0.0", "1.0.0"), 0);
});

async function withDir<T>(run: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(path.join(process.env.TMPDIR || tmpdir(), "whats-new-"));
  try {
    return await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
const put = (dir: string, version: string, body: unknown) =>
  writeFile(path.join(dir, `${version}.json`), JSON.stringify(body));
const release = (version: string, notes = "", extra: Record<string, unknown> = {}) => ({
  version,
  url: `https://github.com/nitoba/kinbot/releases/tag/v${version}`,
  notes,
  publishedAt: `2026-12-0${(Number(version.split(".")[2]) % 9) + 1}T10:00:00Z`,
  prerelease: false,
  ...extra,
});

test("the versions after the one seen, newest first, each with its file or its release notes", async () => {
  await withDir(async (dir) => {
    await put(dir, "0.2.2", file({ date: "2026-12-05" }));
    await put(dir, "0.2.3", { important: false, items: [], fixes: [{ en: "A fix" }] });
    const whatsNew = createWhatsNew({
      dir,
      version: "0.2.3",
      releases: () => [
        release("0.2.1", "old"),
        release("0.2.2", "ignored: there is a file"),
        release("0.2.3"),
        release("0.2.4"),
      ],
    });
    const answer = await whatsNew.answer("0.2.0");
    assert.deepEqual(
      answer.versions.map((v) => v.version),
      ["0.2.3", "0.2.2", "0.2.1"],
    );
    assert.deepEqual(
      answer.versions.map((v) => [v.important, v.file !== null, v.notes]),
      [
        [false, true, null],
        [true, true, null],
        [false, false, "old"],
      ],
    );
    assert.equal(answer.versions[1].date, "2026-12-05");
    assert.equal(answer.versions[0].url, "https://github.com/nitoba/kinbot/releases/tag/v0.2.3");
    assert.equal(answer.current, "0.2.3");
    assert.equal(answer.more, false);
  });
});

test("without a version seen, only the running one; a version with neither file nor release still answers", async () => {
  await withDir(async (dir) => {
    await put(dir, "0.2.2", file());
    const whatsNew = createWhatsNew({ dir, version: "0.2.3", releases: () => [] });
    const alone = await whatsNew.answer(null);
    assert.deepEqual(
      alone.versions.map((v) => [v.version, v.file, v.notes, v.date, v.url]),
      [["0.2.3", null, null, null, null]],
    );
    assert.equal((await whatsNew.answer("not a version")).versions.length, 1);
    assert.equal((await whatsNew.answer("0.2.3")).versions.length, 1); // nothing after it but the one running, shown again from the icon
  });
});

test("at most the last 10 versions; the rest are 'more'", async () => {
  await withDir(async (dir) => {
    for (let patch = 1; patch <= 14; patch++) await put(dir, `0.3.${patch}`, file());
    const whatsNew = createWhatsNew({ dir, version: "0.3.14" });
    const answer = await whatsNew.answer("0.3.0");
    assert.equal(answer.versions.length, WHATS_NEW_KEEP);
    assert.equal(answer.versions[0].version, "0.3.14");
    assert.equal(answer.versions.at(-1)?.version, "0.3.5");
    assert.equal(answer.more, true);
  });
});

test("previews are left out on the stable channel; a file that is a link or junk is ignored", async () => {
  await withDir(async (dir) => {
    await put(dir, "0.2.2", file());
    await put(dir, "0.2.3-preview.1", file());
    await writeFile(path.join(dir, "0.2.4.json"), "{ nope");
    await writeFile(path.join(dir, "notes.json"), "{}");
    await writeFile(path.join(dir, "outside.json"), JSON.stringify(file()));
    await symlink(path.join(dir, "outside.json"), path.join(dir, "0.2.5.json"));
    const stable = createWhatsNew({
      dir,
      version: "0.2.5",
      releases: () => [release("0.2.4-rc.1", "", { prerelease: true })],
    });
    const answer = await stable.answer("0.2.0");
    assert.deepEqual(
      answer.versions.map((v) => [v.version, v.file !== null]),
      [
        ["0.2.5", false],
        ["0.2.4", false],
        ["0.2.2", true],
      ],
    );
    const preview = createWhatsNew({ dir, version: "0.2.3-preview.1" });
    assert.ok((await preview.answer("0.2.0")).versions.some((v) => v.version === "0.2.3-preview.1" && v.file));
  });
});

test("a missing folder answers with the running version alone", async () => {
  const whatsNew = createWhatsNew({ dir: path.join(tmpdir(), "no-such-whats-new-dir"), version: "0.2.3" });
  assert.equal((await whatsNew.answer("0.1.0")).versions.length, 1);
});

/** What the gateway does as it starts: what it read says whether it was here before, then the palette settles, then this. */
const start = (saved: Record<string, unknown> | undefined, version: string) => {
  const palette = settlePalette(saved);
  return settleWhatsNewSeen(palette ?? saved, { version, existing: startedBefore(saved) });
};

test("a fresh install takes the running version as the baseline and shows nothing", () => {
  assert.equal(start(undefined, "0.2.2")?.whatsNewSeen, "0.2.2");
  assert.equal(start({ userName: "A" }, "0.2.2")?.userName, "A", "what was saved stays");
  const again = start(undefined, "0.2.2")!;
  assert.equal(start(again, "0.2.3"), null, "it is set once: the next update shows what came since");
});

test("an install that was here before What's new starts from 0.2.1, so the first version with it shows its notes", () => {
  const fromV021 = { ...settlePalette(undefined)!, userName: "Sam" };
  assert.equal(start(fromV021, "0.2.2")?.whatsNewSeen, "0.2.1");
  assert.equal(start(fromV021, "0.3.0")?.whatsNewSeen, "0.2.1", "however many versions it skipped");
  assert.equal(start({ ...fromV021, whatsNewSeen: "junk" }, "0.2.2")?.whatsNewSeen, "0.2.1");
  // The update was undone (0.2.2 set the baseline, 0.2.1 runs again) and tried again: everything since is still news.
  const undone = start(fromV021, "0.2.2")!;
  assert.equal(start(undone, "0.2.1"), null);
  assert.equal(start(undone, "0.2.3"), null);
  assert.equal(undone.whatsNewSeen, "0.2.1");
  // A Kinbot older than the first version with notes has none of them to show.
  assert.equal(existingInstallSeen("0.2.0"), "0.2.0");
});

test("a version GitHub couldn't be asked about says so; one it has nothing on does not", async () => {
  await withDir(async (dir) => {
    const at = (reached: boolean, releases = [] as ReturnType<typeof release>[]) =>
      createWhatsNew({ dir, version: "0.2.3", reached: () => reached, releases: () => releases }).answer(null);
    assert.equal((await at(false)).versions[0].unreached, true);
    assert.equal((await at(true)).versions[0].unreached, undefined);
    assert.equal(
      (await at(false, [release("0.2.3", "notes")])).versions[0].unreached,
      undefined,
      "a kept answer is one",
    );
    await put(dir, "0.2.3", file());
    assert.equal((await at(false)).versions[0].unreached, undefined, "its file is here");
  });
  let ok = false;
  const check = createUpdateChecker({
    env: {},
    version: "0.2.3",
    ttlMs: 0,
    fetchImpl: async () => (ok ? { ok: true, status: 200, json: async () => [] } : { ok: false, status: 503 }),
  });
  assert.equal(check.reached(), false, "not asked yet");
  await check({ force: true });
  assert.equal(check.reached(), false);
  ok = true;
  await check({ force: true });
  assert.equal(check.reached(), true);
});

// ---------- the files people write ----------

test("every file in shared/whats-new is shown whole: named for a version, nothing dropped, each text in both languages", async () => {
  const dir = whatsNewDir({});
  for (const name of await readdir(dir)) {
    if (name === "README.md") continue;
    assert.match(name, /^\d+\.\d+\.\d+\.json$/, `${name}: not a version's file`);
    assert.deepEqual(whatsNewProblems(await readFile(path.join(dir, name), "utf8")), [], name);
  }
});

test("the slips that check catches", () => {
  const problems = (body: unknown) => whatsNewProblems(typeof body === "string" ? body : JSON.stringify(body));
  const image = { url: "https://github.com/nitoba/kinbot/releases/download/v0.2.2/a.png" };
  assert.deepEqual(problems(file({ items: [item("A", { try: { go: "home" }, image })], moreFixes: 3 })), []);
  for (const [body, expected] of [
    ['{"important": true,}', /not JSON/],
    [{ important: true, items: [] }, /nothing to show/],
    [file({ items: [item("A"), { icon: "bot", title: { en: "B" } }] }), /items\[1\]\.text: no en/],
    [file({ items: [{ ...item("A"), text: { en: "Only English" } }] }), /items\[0\]\.text: no pt-BR/],
    [file({ items: Array.from({ length: 8 }, (_, i) => item(`T${i}`)) }), /items: 8, and 7 are shown/],
    [file({ items: [item("A", { icon: "rocket" })] }), /icon: not one of the list/],
    [file({ items: [item("A", { try: { go: "nowhere" } })] }), /try\.go: not a place/],
    [file({ items: [item("A", { image: { url: "https://github.com/a/b.png" } })] }), /image\.url: not an asset/],
    [file({ items: [item("x".repeat(81))] }), /title\.en: shown differently/],
    [file({ items: [item("<b>A</b>")] }), /title\.en: shown differently/],
    [file({ important: "yes" }), /important: must be/],
    [file({ date: "9/12/2026" }), /date: must be/],
    [file({ moreFixs: 2 }), /unknown field "moreFixs"/],
    [{ important: true, items: [], fixes: [{ en: "a", "pt-BR": "b" }] }, /never opens by itself/],
  ] as const)
    assert.match(problems(body).join("\n"), expected);
});

test("seen is a version no newer than the one running and never goes back", () => {
  const rules = { saved: "0.2.1", running: "0.2.3" };
  assert.deepEqual(whatsNewSeenPatch("0.2.3", rules), { value: "0.2.3" });
  assert.deepEqual(whatsNewSeenPatch("0.2.0", rules), { value: "0.2.1" });
  assert.deepEqual(whatsNewSeenPatch("0.2.2", { saved: null, running: "0.2.3" }), { value: "0.2.2" });
  for (const bad of ["0.2.4", "x", "", null, 3, "0.2"])
    assert.ok("error" in whatsNewSeenPatch(bad, rules), String(bad));
});

test("GET /api/whats-new answers the versions since ?since, and only that route", async () => {
  await withDir(async (dir) => {
    await put(dir, "0.2.2", file());
    const sent: unknown[] = [];
    const routes = createWhatsNewRoutes({
      whatsNew: createWhatsNew({ dir, version: "0.2.2" }),
      send: (_res, status, body, headers) =>
        sent.push([status, headers?.["cache-control"], (body as { versions: unknown[] }).versions.length]),
    });
    const handle = (method: string, target: string) =>
      routes.handle({ method } as never, {} as never, new URL(target, "http://x"));
    assert.equal(await handle("GET", "/api/whats-new?since=0.2.0"), true);
    assert.deepEqual(sent, [[200, "no-store", 1]]);
    assert.equal(await handle("POST", "/api/whats-new"), false);
    assert.equal(await handle("GET", "/api/whats-new-not"), false);
  });
});
