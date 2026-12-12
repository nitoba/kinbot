import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import {
  buildReleaseNotes,
  countContributors,
  formatFooter,
  footerFromWhatsNew,
  formatHeader,
  highlightsFromWhatsNew,
  main,
  previousTag,
  readChanges,
  readHighlights,
  WINDOWS_NOTE,
} from "./release-notes.mts";
import { parseWhatsNewFile } from "../shared/whats-new.mts";
import { parseReleaseNotes } from "../web/src/lib/releaseNotes.ts";

const pr = (n: number) => `https://github.com/nitoba/kinbot/pull/${n}`;
const GENERATED = `## What's Changed
* Show the GitHub star count by @alice in ${pr(1)}
* fix: keep the release pill current by @alice in ${pr(2)}
* Bump vite from 7.0.0 to 7.1.0 by @dependabot in ${pr(3)}
* Web Push notifications by @bob in ${pr(4)}
* Update lockfile by @renovate[bot] in ${pr(5)}
* Mac app in a native window by @carol in ${pr(6)}

## New Contributors
* @carol made their first contribution in ${pr(6)}

**Full Changelog**: https://github.com/nitoba/kinbot/compare/v0.1.6...v0.1.7`;

test("reads GitHub's What's Changed list and leaves New Contributors out", () => {
  const changes = readChanges(GENERATED);
  assert.equal(changes.length, 6);
  assert.deepEqual(changes[0], { title: "Show the GitHub star count", login: "alice", number: 1, url: pr(1) });
  assert.deepEqual(
    changes.map((c) => c.number),
    [1, 2, 3, 4, 5, 6],
  );
});

test("counts each person once and skips bots, by GitHub's answer or by name", () => {
  const changes = readChanges(GENERATED);
  assert.equal(countContributors(changes), 3, "dependabot and renovate[bot] are known bots");
  // GitHub says PR 4's author is an app, though its name looks like a person's.
  const authors = new Map([
    [4, { login: "bob", bot: true }],
    [1, { login: "Alice", bot: false }],
  ]);
  assert.equal(countContributors(changes, authors), 2);
  assert.equal(countContributors([]), 0);
});

test("formats the header like T3 Code's, singular and plural", () => {
  assert.equal(formatHeader("v0.1.7", 23, 4), "**v0.1.7** · 23 changes from 4 contributors");
  assert.equal(formatHeader("0.1.7", 1, 1), "**v0.1.7** · 1 change from 1 contributor");
});

test("reads highlights, drops PR references and refuses more than seven or a missing label", () => {
  const highlights = readHighlights(
    "# Highlights for 0.1.7\n\n- **Web Push.** Get a notification when a Bot needs you. (#4)\n- **Mac app** Run Kinbot in its own window (beta). (#6, #1)\nnot a bullet\n",
  );
  assert.deepEqual(highlights, [
    {
      label: "Web Push",
      detail: "Get a notification when a Bot needs you.",
      text: "**Web Push.** Get a notification when a Bot needs you.",
      prs: [4],
    },
    {
      label: "Mac app",
      detail: "Run Kinbot in its own window (beta).",
      text: "**Mac app** Run Kinbot in its own window (beta).",
      prs: [6, 1],
    },
  ]);
  assert.throws(
    () => readHighlights(Array.from({ length: 8 }, (_, i) => `- **H${i}.** Sentence.`).join("\n")),
    /Up to 7/,
  );
  assert.throws(() => readHighlights("- Just a sentence."), /bold label/);
});

test("a highlight's bold span stays as written, even when it ends in a comma or mid-sentence", () => {
  const written = [
    "**Choose which Bots get each server,** and copy servers from a linked machine.",
    "**Gemini Bots get the Vault and Executor tools** again.",
  ];
  const body = buildReleaseNotes({
    version: "v0.1.34",
    generated: GENERATED,
    highlights: readHighlights(written.map((line, i) => `- ${line} (#${i + 1})`).join("\n")),
  });
  for (const line of written) assert.ok(body.includes(`\n- ${line}\n`), `${line} came out as:\n${body}`);
  assert.doesNotMatch(body, /server,\.|tools\.\*\*/);
});

test("Plus N more counts what the highlights don't cover", () => {
  const changes = readChanges(GENERATED);
  assert.equal(
    formatFooter(changes, readHighlights("- **Push.** A sentence. (#4)\n- **Mac.** A sentence. (#6, #1)")),
    "### Plus 3 more changes.",
  );
  // Without PR references each highlight covers one change.
  assert.equal(formatFooter(changes, readHighlights("- **Push.** A sentence.")), "### Plus 5 more changes.");
  assert.equal(formatFooter(changes, []), "**6 changes.**");
  const fixes = readChanges(
    `* fix: one by @a in ${pr(1)}\n* fix(web): two by @a in ${pr(2)}\n* perf: three by @a in ${pr(3)}\n* Big feature by @a in ${pr(4)}`,
  );
  assert.equal(
    formatFooter(fixes, readHighlights("- **Big.** Feature. (#4)")),
    "### Plus 3 more bug fixes and performance improvements.",
  );
  assert.equal(
    formatFooter(fixes.slice(0, 2), readHighlights("- **Big.** Feature. (#4)")),
    "### Plus 2 more bug fixes.",
  );
  assert.equal(
    formatFooter(fixes.slice(2), readHighlights("- **Big.** Feature. (#4)")),
    "### Plus 1 more performance improvement.",
  );
  assert.equal(formatFooter(fixes.slice(3), readHighlights("- **Big.** Feature. (#4)")), null);
});

test("builds the whole body: header, highlights, Plus N more, GitHub's list folded", () => {
  const body = buildReleaseNotes({
    version: "v0.1.7",
    generated: GENERATED + "\n",
    highlights: readHighlights("- **Web Push.** Get a notification when a Bot needs you. (#4)"),
  });
  assert.equal(
    body,
    `**v0.1.7** · 6 changes from 3 contributors

- **Web Push.** Get a notification when a Bot needs you.

### Plus 5 more changes.

${WINDOWS_NOTE}

<details>
<summary>Full changelog</summary>

${GENERATED}

</details>
`,
  );
  assert.match(
    buildReleaseNotes({ version: "0.1.7", generated: GENERATED }),
    /^\*\*v0\.1\.7\*\* · 6 changes from 3 contributors\n\n\*\*6 changes\.\*\*\n\n\*\*Windows:\*\*[^\n]+\n\n<details>/,
  );
});

test("the Windows line is a plain paragraph: the app's reader skips it and keeps the highlights", () => {
  const body = buildReleaseNotes({
    version: "v0.1.7",
    generated: GENERATED,
    highlights: readHighlights("- **Web Push.** Get a notification when a Bot needs you. (#4)"),
  });
  assert.match(body, /\(#171\)/, "says why: no isolation on Windows");
  const notes = parseReleaseNotes(body);
  assert.deepEqual(notes.highlights, [{ label: "Web Push.", text: "Get a notification when a Bot needs you." }]);
  assert.equal(notes.footer, "Plus 5 more changes.");
  assert.equal(notes.totalChanges, 6);
});

test("the command asks gh for the notes and the authors, then writes the body", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "release-notes-"));
  try {
    await writeFile(path.join(dir, "highlights.md"), "- **Web Push.** Get a notification when a Bot needs you. (#4)\n");
    const calls: string[][] = [];
    const run = (args: string[]) => {
      calls.push(args);
      if (args[1] === "graphql")
        return JSON.stringify({
          data: {
            repository: {
              pr1: { author: { __typename: "User", login: "alice" } },
              pr4: { author: { __typename: "Bot", login: "bob" } },
            },
          },
        });
      return GENERATED + "\n";
    };
    const out = path.join(dir, "notes.md");
    main(["v0.1.6", "v0.1.7", "--highlights", path.join(dir, "highlights.md"), "--out", out], run);
    assert.deepEqual(calls[0], [
      "api",
      "repos/nitoba/kinbot/releases/generate-notes",
      "-f",
      "tag_name=v0.1.7",
      "-f",
      "previous_tag_name=v0.1.6",
      "--jq",
      ".body",
    ]);
    assert.equal(calls[1][1], "graphql");
    assert.match(calls[1].join(" "), /pr1: pullRequest\(number: 1\).*pr6: pullRequest\(number: 6\)/);
    const body = await readFile(out, "utf8");
    // bob is a Bot by GitHub's answer; dependabot and renovate[bot] by name.
    assert.match(body, /^\*\*v0\.1\.7\*\* · 6 changes from 2 contributors\n/);
    assert.match(body, /### Plus 5 more changes\./);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

const WHATS_NEW = parseWhatsNewFile({
  important: true,
  items: [
    {
      icon: "languages",
      title: { en: "Kinbot in Portuguese.", "pt-BR": "Kinbot em português" },
      text: { en: "Pick the language in Settings." },
    },
    {
      icon: "folder-lock",
      title: { en: "Each bot in its own folder" },
      text: { en: "With isolation on, a bot only writes to its own folder." },
    },
  ],
  moreFixes: 12,
})!;

test("the release body is written from the version's What's new file, and the app reads it back as the same highlights", () => {
  const highlights = highlightsFromWhatsNew(WHATS_NEW);
  assert.deepEqual(
    highlights.map((h) => h.text),
    [
      "**Kinbot in Portuguese.** Pick the language in Settings.",
      "**Each bot in its own folder.** With isolation on, a bot only writes to its own folder.",
    ],
  );
  assert.equal(footerFromWhatsNew(WHATS_NEW), "### Plus 12 more fixes and improvements.");
  const body = buildReleaseNotes({
    version: "0.2.2",
    generated: GENERATED,
    highlights,
    footer: footerFromWhatsNew(WHATS_NEW),
  });
  const notes = parseReleaseNotes(body);
  assert.deepEqual(
    notes.highlights.map((h) => [h.label, h.text]),
    [
      ["Kinbot in Portuguese.", "Pick the language in Settings."],
      ["Each bot in its own folder.", "With isolation on, a bot only writes to its own folder."],
    ],
  );
  assert.equal(notes.footer, "Plus 12 more fixes and improvements.");
});

test("a version of only fixes writes its fixes as plain bullets; markdown in a file can't break the bold label", () => {
  const fixes = parseWhatsNewFile({
    important: false,
    items: [],
    fixes: [{ en: "A long link no longer **overflows**." }],
  })!;
  assert.deepEqual(
    highlightsFromWhatsNew(fixes).map((h) => h.text),
    ["A long link no longer &#42;&#42;overflows&#42;&#42;."],
  );
  assert.equal(footerFromWhatsNew(fixes), null);
});

test("a file's words reach GitHub and the app as written: names keep their underscores and an @name notifies nobody", () => {
  const file = parseWhatsNewFile({
    important: true,
    items: [
      { title: { en: "Set KINBOT_WHATS_NEW_DIR" }, text: { en: "Thanks @nitoba, see [docs](x) for `code` & _more_." } },
    ],
  })!;
  const highlights = highlightsFromWhatsNew(file);
  assert.equal(
    highlights[0].text,
    "**Set KINBOT_WHATS_NEW_DIR.** Thanks @<!-- -->nitoba, see &#91;docs&#93;(x) for &#96;code&#96; &#38; &#95;more&#95;.",
  );
  const read = parseReleaseNotes(buildReleaseNotes({ version: "0.2.2", generated: GENERATED, highlights }));
  assert.equal(read.highlights[0].label, "Set KINBOT_WHATS_NEW_DIR.");
  assert.match(read.highlights[0].text, /^Thanks @nitoba, see \[docs\]\(x\) for code & more\.$/);
});

test("the tag a release compares with is the newest one before it, not the newest there is", () => {
  const tags = ["v0.1.9", "v0.1.30", "v0.1.31", "v0.2.0", "v0.2.1", "v0.3.0-preview.1", "nightly", ""];
  assert.equal(previousTag(tags, "v0.2.1"), "v0.2.0");
  assert.equal(previousTag(tags, "v0.1.31"), "v0.1.30", "a fix to an old version");
  assert.equal(previousTag(tags, "v0.3.0"), "v0.2.1", "previews are left out");
  assert.equal(previousTag(["v0.2.0"], "v0.2.0"), null);
  // As release.yml asks for it.
  const script = fileURLToPath(new URL("./release-notes.mts", import.meta.url));
  const asked = execFileSync(process.execPath, [script, "--previous-of", "v0.1.31"], { input: tags.join("\n") });
  assert.equal(String(asked), "v0.1.30");
});

test("--whats-new takes the highlights from the file and refuses --highlights beside it or a file with nothing in it", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "release-notes-"));
  try {
    await writeFile(
      path.join(dir, "0.2.2.json"),
      JSON.stringify({
        important: true,
        items: [{ title: { en: "Web Push" }, text: { en: "A notification when a Bot needs you." } }],
        moreFixes: 2,
      }),
    );
    await writeFile(path.join(dir, "empty.json"), "{}");
    const run = (args: string[]) =>
      args[1] === "graphql" ? JSON.stringify({ data: { repository: {} } }) : GENERATED + "\n";
    const out = path.join(dir, "notes.md");
    main(["v0.2.1", "v0.2.2", "--whats-new", path.join(dir, "0.2.2.json"), "--out", out], run);
    const body = await readFile(out, "utf8");
    assert.match(body, /\n- \*\*Web Push\.\*\* A notification when a Bot needs you\.\n/);
    assert.match(body, /### Plus 2 more fixes and improvements\./);
    const exit = process.exit;
    const errors: unknown[] = [];
    const error = console.error;
    console.error = (...args: unknown[]) => void errors.push(args.join(" "));
    process.exit = ((code?: number) => {
      throw new Error(`exit ${code}`);
    }) as typeof process.exit;
    try {
      assert.throws(() => main(["a", "b", "--whats-new", path.join(dir, "empty.json")], run), /exit 2/);
      assert.throws(
        () =>
          main(["a", "b", "--whats-new", path.join(dir, "0.2.2.json"), "--highlights", path.join(dir, "x.md")], run),
        /exit 2/,
      );
    } finally {
      process.exit = exit;
      console.error = error;
    }
    assert.equal(errors.length, 4); // each refusal says why, then shows the usage
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
