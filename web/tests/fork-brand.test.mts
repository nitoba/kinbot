// fork: the product name people see is Kinbot everywhere the app shows a name.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { CLI_NAME, PRODUCT_NAME } from "../../shared/brand.mts";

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
