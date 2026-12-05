// fork: the sync script picks Threebot's newest stable tag by version, not by text order.
import assert from "node:assert/strict";
import { test } from "node:test";
import { mergeKeepingVersion, newestTag } from "./sync-upstream.mts";

test("newestTag orders by version and skips prereleases", () => {
  assert.equal(newestTag(["v0.1.9", "v0.1.29", "v0.1.10", "v0.2.0-rc.1"]), "v0.1.29");
  assert.equal(newestTag(["v1.0.0", "v0.9.99"]), "v1.0.0");
  assert.equal(newestTag([]), undefined);
});

const pkg = (version: string, scripts: Record<string, string>, deps: Record<string, string>) =>
  `${JSON.stringify({ name: "bot-web", version, scripts, dependencies: deps }, null, 2)}\n`;

test("mergeKeepingVersion keeps Kinbot's version and changes while taking Threebot's", () => {
  const base = pkg("0.1.29", { setup: "npm ci" }, { dompurify: "^3.4.17", clsx: "^2.1.1" });
  const ours = pkg("0.2.0-dev.0", { setup: "bun install" }, { dompurify: "^3.4.17", clsx: "^2.1.1" });
  const theirs = pkg("0.1.34", { setup: "npm ci" }, { dompurify: "^3.5.1", clsx: "^2.1.1" });
  const merged = mergeKeepingVersion(ours, base, theirs);
  assert.equal(merged.clean, true);
  assert.equal(merged.text, pkg("0.2.0-dev.0", { setup: "bun install" }, { dompurify: "^3.5.1", clsx: "^2.1.1" }));
});

test("mergeKeepingVersion leaves a real conflict marked", () => {
  const base = pkg("0.1.29", { setup: "npm ci" }, {});
  const merged = mergeKeepingVersion(
    pkg("0.2.0", { setup: "bun install" }, {}),
    base,
    pkg("0.1.34", { setup: "pnpm i" }, {}),
  );
  assert.equal(merged.clean, false);
  assert.match(merged.text, /<<<<<<< Kinbot[\s\S]*bun install[\s\S]*pnpm i[\s\S]*>>>>>>> Threebot/);
});
