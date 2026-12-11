// The welcome and docs pages every Kinbot serves at /welcome tell people to install Kinbot, never Threebot.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { STAR_URL } from "../src/lib/starReminder.ts";

const welcome = fileURLToPath(new URL("../public/welcome/", import.meta.url));
const textFiles = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const file = path.join(dir, name);
    if (statSync(file).isDirectory()) return textFiles(file);
    return /\.(html|txt|xml|md|json)$/.test(name) ? [file] : [];
  });

test("no page under /welcome sends anyone to Threebot's repository, installer or domain", () => {
  const files = textFiles(welcome);
  assert.ok(files.length >= 3);
  for (const file of files) {
    const text = readFileSync(file, "utf8");
    assert.doesNotMatch(text, /swk-tools|threebot\.dev|swk\.tools/i, path.relative(welcome, file));
  }
});

test("the install commands and release links name Kinbot's repository", () => {
  const index = readFileSync(path.join(welcome, "index.html"), "utf8");
  const docs = readFileSync(path.join(welcome, "docs", "index.html"), "utf8");
  for (const page of [index, docs]) {
    assert.match(page, /curl -fsSL https:\/\/raw\.githubusercontent\.com\/nitoba\/kinbot\/main\/install\.sh \| sh/);
    assert.match(page, /https:\/\/github\.com\/nitoba\/kinbot\/releases\/latest/);
  }
  assert.match(docs, /git clone https:\/\/github\.com\/nitoba\/kinbot\.git\r?\ncd kinbot/); // a Windows checkout has CRLF here
  assert.equal(STAR_URL, "https://github.com/nitoba/kinbot");
});
