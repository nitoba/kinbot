// fork: the product name people see is Kinbot everywhere the app shows a name.
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { parseAst, type ResolvedConfig, type ViteDevServer } from "vite";
import { CLI_NAME, PRODUCT_NAME } from "../../shared/brand.mts";
import { forkBrand } from "../plugins/fork-brand.ts";
import { brandEdits, brandedParts, brandSource, brandText, type Parse } from "../../shared/brand-rewrite.mts";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

test("the app, the PWA and the service worker are named Kinbot", () => {
  assert.equal(PRODUCT_NAME, "Kinbot");
  assert.equal(CLI_NAME, "kinbot");
  const manifest = JSON.parse(read("../public/manifest.webmanifest"));
  assert.equal(manifest.name, PRODUCT_NAME);
  assert.equal(manifest.short_name, PRODUCT_NAME);
  const html = read("../index.html");
  assert.match(html, /<title>Kinbot<\/title>/);
  assert.match(html, /apple-mobile-web-app-title" content="Kinbot"/);
  // The worker has no imports, so it carries the name as a literal: keep it equal.
  assert.match(read("../src/sw.ts"), /payload\.title : "Kinbot";/);
});

// ---- Visible "Threebot" says Kinbot, and nothing internal is renamed (FORK.md, "Branding") ----
const repo = fileURLToPath(new URL("../../", import.meta.url));
const parse = parseAst as unknown as Parse;

function sourcesUnder(folder: string, files: string[] = []) {
  for (const entry of readdirSync(join(repo, folder), { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "dist") continue;
    const path = `${folder}/${entry.name}`;
    if (entry.isDirectory()) sourcesUnder(path, files);
    else if (/\.(tsx?|mts|mjs)$/.test(entry.name) && !entry.name.endsWith(".test.mts")) files.push(path);
  }
  return files;
}
const count = (text: string, word: RegExp) => text.match(word)?.length ?? 0;
const lineOf = (code: string, index: number) => code.slice(0, index).split("\n").length;

test("prose says Kinbot; names, keys, paths, URLs and variables stay Threebot's", () => {
  const said: [string, string][] = [
    ["Threebot restarts and this page reloads.", "Kinbot restarts and this page reloads."],
    ["Get Threebot for mobile", "Get Kinbot for mobile"],
    ["From Threebot: Mac is back", "From Kinbot: Mac is back"],
    ["Threebot's runner script", "Kinbot's runner script"],
    ["Run `threebot update` on the server", "Run `kinbot update` on the server"],
    ["Usage: threebot profile list", "Usage: kinbot profile list"],
    ["threebot: needs Node.js 22.18", "kinbot: needs Node.js 22.18"],
    ["Threebot", "Kinbot"],
    ["Threebot\\nThreebot", "Kinbot\\nKinbot"],
  ];
  for (const [before, after] of said) assert.equal(brandText(before), after);
  const kept = [
    "THREEBOT_HOME",
    "THREEBOT_TELEMETRY=0",
    "~/.threebot/logs/update.log",
    ".threebot.json",
    "threebot-bot-v1",
    "threebot.profile-picker-on-startup",
    "threebot:favorite-models",
    "x-threebot-fallback",
    "threebotVersion",
    "https://github.com/swk-tools/threebot/releases",
    "git clone https://github.com/swk-tools/threebot",
    "threebot.localhost",
    "threebot-mcp-bridge.mts",
    "Threebot.exe",
    "ThreebotMac",
    "src/threebot.css",
    "# threebot:slug:start",
    "threebot",
    "mailto:threebot@localhost",
    "@Threebot",
    "#Threebot",
  ];
  for (const text of kept) assert.equal(brandText(text), text);
});

test("the release assets keep the names the release workflow gives them; the prose around them says Kinbot", () => {
  // The names the Windows job uploads, read from the workflow: a page that renamed them points at nothing.
  const workflow = readFileSync(join(repo, ".github/workflows/release.yml"), "utf8");
  const assets = [...workflow.matchAll(/\\(Threebot-[^"\\]+)"/g)].map((match) => match[1] ?? "");
  assert.deepEqual(assets, ["Threebot-$version-win64.zip", "Threebot-Setup-$version.exe"]);
  for (const version of ["<version>", "&lt;version&gt;", "1.4.0", "$version", "${version}"]) {
    for (const asset of assets) {
      const name = asset.replace("$version", version);
      assert.equal(brandText(`Threebot: download ${name} for Threebot.`), `Kinbot: download ${name} for Kinbot.`);
    }
  }
  const docs = brandText(read("../public/welcome/docs/index.html"));
  assert.ok(docs.includes("<code>Threebot-Setup-&lt;version&gt;.exe</code>"), "the installer's name in the docs");
  assert.ok(docs.includes("<code>Threebot-&lt;version&gt;-win64.zip</code>"), "the portable bundle's name in the docs");
});

test("only text people read is rewritten: imports, keys, comparisons and lookups are not", () => {
  const code = [
    'import css from "./Threebot.css";',
    'const key = { "Threebot": 1, label: "Threebot" };',
    'if (name === "Threebot" || kind !== "Threebot Bot") {}',
    'switch (x) { case "Threebot": break; }',
    'list.includes("Threebot"); map.get("Threebot"); el.getAttribute("Threebot");',
    'const t: "Threebot" = "Threebot";',
    "const html = `<b>Threebot</b> ${Threebot}`;",
    'const row = <Row title="Threebot" className="Threebot" data-id="Threebot">Threebot is here</Row>;',
  ].join("\n");
  const out = brandSource(code, "x.tsx", parse);
  assert.deepEqual(
    out.code.split("\n").map((line) => /Kinbot/.test(line)),
    [false, true, false, false, false, true, true, true],
  );
  assert.match(out.code, /label: "Kinbot"/);
  assert.match(out.code, /<b>Kinbot<\/b> \$\{Threebot\}/);
  assert.match(out.code, /title="Kinbot" className="Threebot" data-id="Threebot">Kinbot is here/);
});

test("the web build says Kinbot in every source and leaves every internal name alone", () => {
  const rewritten: { file: string; line: number; text: string }[] = [];
  for (const file of sourcesUnder("web/src")) {
    const code = readFileSync(join(repo, file), "utf8");
    const out = brandSource(code, file, parse);
    // The same result twice: a build and a rebuild of the output agree, and nothing visible is left behind.
    assert.equal(
      brandSource(out.code, file, parse).changed,
      false,
      `${file} still says Threebot after the build's rewrite`,
    );
    // Only names and commands changed: every other mention (identifiers, keys, paths, URLs) is byte for byte.
    const names = out.brands.flatMap((brand) => brand.edits).filter((edit) => edit.to === PRODUCT_NAME).length;
    const commands = out.brands.flatMap((brand) => brand.edits).filter((edit) => edit.to === CLI_NAME).length;
    assert.equal(count(code, /Threebot/g) - count(out.code, /Threebot/g), names, file);
    assert.equal(count(code, /threebot/g) - count(out.code, /threebot/g), commands, file);
    assert.equal(count(code, /THREEBOT/g), count(out.code, /THREEBOT/g), file);
    for (const brand of out.brands) rewritten.push({ file, line: brand.line, text: brand.text.trim() });
  }
  assert.ok(rewritten.length >= 30, `expected Threebot's visible strings in web/src, found ${rewritten.length}`);
  // A string that is only the name is a label (a default name, a row title). Anything else on its own that a
  // sync brings in could be a value the gateway compares: look at it before adding it here.
  const bare = rewritten.filter((part) => /^["'`]?Threebot["'`]?$/.test(part.text)).map((part) => part.file);
  assert.deepEqual(bare.toSorted(), ["web/src/components/NewBotDialog.tsx", "web/src/components/RemoteAccess.tsx"]);
});

// What the gateway, its scripts and its shared code say is not built, so it says Kinbot in the source
// (PRODUCT_NAME and CLI_NAME from shared/brand.mts). A sync that brings a new visible "Threebot" lands here.
const LEFT_ALONE: { file: string; text: string; why: string }[] = [
  { file: "server/bot-template.mts", text: "the one Threebot runs on", why: "instructions only the Bot reads" },
  { file: "server/bot-template.mts", text: "manages in Threebot (Settings", why: "instructions only the Bot reads" },
  {
    file: "server/chat-permissions.mts",
    text: "managed by Threebot",
    why: "the block in a Bot's memory file; the gateway matches it to replace it",
  },
  { file: "server/chat-permissions.mts", text: "Threebot Bots (a thread", why: "instructions only the Bot reads" },
  {
    file: "server/projects-mcp.mts",
    text: "Ship Threebot projects page",
    why: "a tool's parameter description, read by the Bot",
  },
  {
    file: "server/gateway.mts",
    text: "Threebot Vault and Projects tools.",
    why: "the Bot tools' description in its harness config",
  },
  {
    file: "server/service.mts",
    text: "Threebot Gateway.lnk",
    why: "a file name: renaming it orphans the shortcut older installs made",
  },
  {
    file: "server/site-icons.mts",
    text: "Threebot (site icon)",
    why: "a user agent sent to other sites, not shown to a person",
  },
  {
    file: "scripts/fixture-scenarios.mts",
    text: "Threebot",
    why: "fixture data: sample release notes copied from upstream, shown only in test scenarios",
  },
  { file: "scripts/fixture-t3.mts", text: "'Threebot'", why: "fixture data: the fake T3 server's client label" },
  { file: "shared/brand-rewrite.mts", text: "Threebot", why: "the rule that rewrites the name" },
];

test("the gateway, scripts and shared code say Kinbot wherever a person reads them", () => {
  const found: { file: string; line: number; text: string }[] = [];
  for (const file of ["server", "shared", "scripts", "telemetry/src", "web/plugins"].flatMap((folder) =>
    sourcesUnder(folder),
  )) {
    const code = readFileSync(join(repo, file), "utf8");
    for (const part of brandedParts(code, file, parse))
      found.push({ file, line: lineOf(code, part.start), text: part.raw });
  }
  const used = new Set<(typeof LEFT_ALONE)[number]>();
  const unexpected = found.filter((part) => {
    const entry = LEFT_ALONE.find((left) => left.file === part.file && part.text.includes(left.text));
    if (entry) used.add(entry);
    return !entry;
  });
  assert.deepEqual(
    unexpected.map((part) => `${part.file}:${part.line} ${part.text.replace(/\s+/g, " ").slice(0, 90)}`),
    [],
    "visible Threebot: use PRODUCT_NAME or CLI_NAME from shared/brand.mts (with // fork), or add it to LEFT_ALONE with the reason",
  );
  assert.deepEqual(
    LEFT_ALONE.filter((entry) => !used.has(entry)).map((entry) => `${entry.file}: ${entry.text}`),
    [],
    "stale LEFT_ALONE entries",
  );
});

test("the built app and its landing pages carry no visible Threebot", () => {
  const dist = join(repo, "web/dist");
  assert.ok(existsSync(join(dist, "index.html")), "no web build: run `bun run --cwd web build` first");
  const files = (folder: string): string[] =>
    readdirSync(folder, { withFileTypes: true }).flatMap((entry) =>
      entry.isDirectory()
        ? files(join(folder, entry.name))
        : /\.(js|html|css|txt|xml|webmanifest)$/.test(entry.name)
          ? [join(folder, entry.name)]
          : [],
    );
  const seen: string[] = [];
  for (const file of files(dist)) {
    // The landing pages are the same plain text, so one rule reads them; the bundle's strings are read the same way.
    const text = readFileSync(file, "utf8");
    for (const edit of brandEdits(text))
      seen.push(
        `${file.slice(dist.length + 1)} ${text.slice(Math.max(0, edit.start - 40), edit.end + 30).replace(/\s+/g, " ")}`,
      );
  }
  assert.deepEqual(seen.slice(0, 10), []);
  const sw = readFileSync(join(dist, "sw.js"), "utf8");
  assert.ok(sw.includes("Kinbot"), "the service worker names Kinbot");
});

test("a visible Threebot planted in a source is found, in the web and in the gateway", () => {
  const planted = 'export const hello = "Welcome to Threebot";';
  assert.equal(brandedParts(planted, "server/planted.mts", parse).length, 1);
  assert.equal(brandSource(planted, "web/src/planted.ts", parse).code, 'export const hello = "Welcome to Kinbot";');
  assert.equal(brandedParts('export const key = "threebot.rooms.seen";', "server/planted.mts", parse).length, 0);
});

test("`vite` serves the landing pages with the same text `vite build` writes", async () => {
  const publicDir = join(repo, "web/public");
  const root = mkdtempSync(join(tmpdir(), "fork-brand-"));
  try {
    const config = { root, base: "/", publicDir, build: { outDir: "dist" } } as unknown as ResolvedConfig;
    const plugin = forkBrand();
    const hooks = plugin as unknown as Record<
      "configResolved" | "configureServer" | "writeBundle",
      (...args: unknown[]) => unknown
    >;
    hooks.configResolved(config);
    // Build: the landing is copied from public/ as it is, then the plugin rewrites it.
    cpSync(join(publicDir, "welcome"), join(root, "dist/welcome"), { recursive: true });
    await hooks.writeBundle();
    // Serve: the middleware the plugin puts in front of Vite's own public files.
    type Middleware = (req: { url: string }, res: object, next: () => void) => Promise<void>;
    let middleware: Middleware | undefined;
    hooks.configureServer({
      middlewares: { use: (fn: Middleware) => (middleware = fn) },
    } as unknown as ViteDevServer);
    const serve = async (url: string) => {
      let body: string | undefined;
      let type = "";
      let passed = false;
      const res = { setHeader: (_: string, value: string) => (type = value), end: (text: string) => (body = text) };
      await middleware?.({ url }, res, () => (passed = true));
      return { body, type, passed };
    };
    const page = await serve("/welcome/");
    assert.equal(page.type, "text/html; charset=utf-8");
    assert.match(page.body ?? "", /Kinbot/);
    assert.equal(page.body, readFileSync(join(root, "dist/welcome/index.html"), "utf8"));
    const docs = await serve("/welcome/docs/index.html?v=1");
    assert.match(docs.body ?? "", /kinbot up/);
    assert.doesNotMatch(docs.body ?? "", /threebot up/);
    assert.equal(docs.body, readFileSync(join(root, "dist/welcome/docs/index.html"), "utf8"));
    assert.equal((await serve("/welcome/llms.txt")).body, readFileSync(join(root, "dist/welcome/llms.txt"), "utf8"));
    // Everything else is Vite's: the app, the landing's images, and a path that climbs out of the landing.
    for (const url of [
      "/",
      "/src/main.tsx",
      "/welcome/img/missing.png",
      "/welcome/../index.html",
      "/welcome/%2e%2e/manifest.webmanifest",
      "/welcome/..%2findex.html",
      "/welcome/%E0%A4%A.html",
    ])
      assert.equal((await serve(url)).passed, true, url);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
