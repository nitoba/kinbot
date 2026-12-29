// Kinbot's visual foundations: shimmer instead of spinners, bot colour tokens, local fonts.
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { fileURLToPath } from "node:url";
import { after, test } from "node:test";
import { buildOnce, entryChunk } from "./support.mts";

const src = fileURLToPath(new URL("../src/", import.meta.url));
// The real components and helpers, bundled the way the other web tests load .tsx.
const bundle = await buildOnce({
  configFile: false,
  logLevel: "silent",
  plugins: [
    {
      name: "foundations-test-entry",
      resolveId: (id) => (id.endsWith("virtual:foundations-test") ? "\0foundations-test" : undefined),
      load: (id) =>
        id === "\0foundations-test"
          ? [
              `export { createElement as h } from "react";`,
              `export { renderToStaticMarkup } from "react-dom/server";`,
              `export { Skeleton, ShimmerText, Spinner } from ${JSON.stringify(`${src}components/kinbot/Shimmer.tsx`)};`,
              `export { Spinner as UiSpinner } from ${JSON.stringify(`${src}components/ui.tsx`)};`,
              `export { botTokens } from ${JSON.stringify(`${src}lib/kinbot/botTokens.ts`)};`,
              `export { botColor } from ${JSON.stringify(`${src}lib/character.ts`)};`,
            ].join("\n")
          : undefined,
    },
  ],
  ssr: { noExternal: true },
  define: { "process.env.NODE_ENV": '"production"' },
  build: { ssr: "virtual:foundations-test", write: false },
});
const entry = entryChunk(bundle);
assert.ok(entry, "test bundle has an entry point");
// React needs a real file to resolve its require() calls, so the bundle is written to a temp folder.
const directory = mkdtempSync(join(tmpdir(), "kinbot-foundations-"));
const filename = join(directory, "foundations.mjs");
writeFileSync(filename, entry.code);
after(() => rmSync(directory, { recursive: true, force: true }));
const { h, renderToStaticMarkup, Skeleton, ShimmerText, Spinner, UiSpinner, botTokens, botColor } = await import(
  pathToFileURL(filename).href
);
const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

test("Kinbot's Spinner is the shimmer bar, with the same size prop", () => {
  assert.equal(UiSpinner, Spinner);
  const html = renderToStaticMarkup(h(Spinner, { size: 20 }));
  assert.match(html, /class="[^"]*\bshimmer\b[^"]*\bshimmer-bg\b/);
  assert.match(html, /aria-hidden="true"/);
  assert.match(html, /width:36px;height:8px/);
  assert.doesNotMatch(html, /animate-spin|<svg/);
});

test("ShimmerText and Skeleton use tw-shimmer's utilities", () => {
  assert.match(
    renderToStaticMarkup(h(ShimmerText, null, "Reading nginx logs…")),
    /<span class="kin-shimmer-text shimmer">Reading nginx logs…<\/span>/,
  );
  const block = renderToStaticMarkup(h(Skeleton, { width: 120, height: 12, radius: 6 }));
  assert.match(block, /kin-skeleton shimmer shimmer-bg/);
  assert.match(block, /width:120px;height:12px;border-radius:6px/);
});

test("no component spins anymore", () => {
  const offenders: string[] = [];
  const walk = (dir: string) => {
    for (const file of readdirSync(dir, { withFileTypes: true })) {
      const path = `${dir}/${file.name}`;
      if (file.isDirectory()) walk(path);
      else if (/\.tsx?$/.test(file.name) && /animate-spin|LoaderCircle/.test(readFileSync(path, "utf8")))
        offenders.push(path.slice(src.length));
    }
  };
  walk(src.replace(/\/$/, ""));
  assert.deepEqual(offenders, []);
});

test("a bot surface gets its colour and a readable ink from the avatar palette", () => {
  const style = botTokens("green");
  assert.equal(style["--bot-fill"], botColor("green"));
  assert.match(style["--bot-ink"], /^(#[0-9a-f]{6}|light-dark\(.+\))$/i);
  // Unknown colours fall back like the avatar does, so a surface never loses its tokens.
  assert.equal(botTokens("not-a-colour")["--bot-fill"], botColor("teal"));
});

test("foundations.css loads after Kinbot's styles and defines the role tokens", () => {
  const main = read("../src/main.tsx");
  assert.ok(
    main.indexOf('import "./foundations.css"') > main.indexOf('import "./kinbot.css"'),
    "foundations.css must come last",
  );
  const css = read("../src/foundations.css");
  for (const token of [
    "--surface-raised",
    "--fill-1",
    "--fill-2",
    "--text-subtle",
    "--text-placeholder",
    "--warn",
    "--warn-bg",
    "--warn-text",
    "--on-warn",
    "--bot",
    "--bot-bg",
    "--bot-text",
    "--bot-ring",
    "--on-bot",
    "--shimmer-base",
    "--shimmer-hl",
  ]) {
    assert.match(css, new RegExp(`\\r?\\n\\s*${token}:`), `${token} is defined`);
  }
  assert.match(css, /--font-sans: "Geist Variable"/);
  assert.match(css, /--font-mono: "Geist Mono Variable"/);
  assert.match(read("../src/theme.css"), /--font-display: "Bricolage Grotesque Variable"/);
  // Tailwind only builds utilities imported beside "tailwindcss", so tw-shimmer is imported there.
  assert.match(
    read("../src/index.css"),
    /^@layer theme, base, components, rows, utilities;[^\n]*\n@import "tailwindcss";\r?\n@import "tw-shimmer";/,
  );
});

test("the built CSS uses Kinbot's fonts and ships the shimmer utilities", async () => {
  // Built here with the app's own config, in memory: never a web/dist left by an earlier build, or none at all.
  const { build } = await import("vite");
  const built = await build({
    root: fileURLToPath(new URL("..", import.meta.url)),
    logLevel: "silent",
    build: { write: false },
  });
  const outputs = (Array.isArray(built) ? built : [built]).flatMap((result) =>
    "output" in result ? result.output : [],
  );
  const asset = outputs.find((chunk) => chunk.type === "asset" && /(^|\/)index-.*\.css$/.test(chunk.fileName));
  assert.ok(asset && asset.type === "asset", "the app's build has its stylesheet");
  const css = String(asset.source);
  assert.match(css, /--font-sans:"Geist Variable"/);
  assert.match(css, /--font-mono:"Geist Mono Variable"/);
  assert.match(css, /\.shimmer\{/);
  assert.match(css, /\.shimmer-bg\{/);
  for (const family of ["Geist Variable", "Geist Mono Variable", "Bricolage Grotesque Variable"])
    assert.match(css, new RegExp(`font-face\\{font-family:${family}`));
});

test("Kinbot doesn't ask to share usage stats when there's no collector to send them to", () => {
  const source = read("../src/components/UsageStats.tsx");
  assert.match(source, /!s\.asked && !s\.blockedBy && s\.endpoint\) setOpen\(true\)/);
});

test("the sidebar animates open and closed, and the collapsed faces get a hover card", () => {
  const css = read("../src/foundations.css");
  assert.match(
    css,
    /--ease-kin: cubic-bezier\(0\.2, 0\.8, 0\.2, 1\);/,
    "the easing is a real variable, not only @theme",
  );
  // The rail's width animation (72 ↔ 264 px) is tested in motion.test.mts.
  const sidebar = read("../src/components/Sidebar.tsx");
  // The rail's faces (and their hover card) moved to kinbot/SidebarBots.tsx; Sidebar.tsx renders them.
  assert.match(sidebar, /<RailBots /);
  assert.match(read("../src/components/kinbot/SidebarBots.tsx"), /<BotPeek key=\{bot\.slug\} bot=\{bot\}>/);
  assert.match(sidebar, /"compact-sidebar flex h-full shrink-0 flex-col bg-sidebar", motion\.className/);
  assert.match(sidebar, /"bot-sidebar flex h-full shrink-0 flex-col bg-sidebar"/);
});
