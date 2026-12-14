// (#306) Every path the gateway names is classified (route-classes.mts), and the table names nothing the code no longer has.
// The paths are read from the code itself, in every module of the server but the tests, the fixtures and the table: a
// quoted path under /api, /t3, /mcp, /oauth, /go or /welcome; any path a request's path is compared with; a regex anchored
// at one of those; a `new RegExp(`^/...`)`. A comment line doesn't count.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { REQUEST_REFINEMENTS, ROUTE_CLASSES, requestClass, routeClass, routeKey, t3Socket } from "./route-classes.mts";

const here = path.dirname(fileURLToPath(import.meta.url));
const PREFIX = "(?:api|t3|mcp|oauth|go|welcome)";
const STRING = new RegExp(`(["'\`])(\\/${PREFIX}(?:\\/[^"'\`\\s$]*)?)\\1`, "g");
const COMPARED = /\b(?:p|pathname|path)\s*[!=]==\s*(["'])(\/[^"'\s]*)\1/g;
const REGEX = new RegExp(String.raw`\/\^\\\/${PREFIX}(?:\\.|\[[^\]\n]*\]|[^/\\\n[])*\/[a-z]*`, "g");
const TEMPLATE = /new RegExp\(\s*(`\^\/[^`]*`)/g;

/** Each literal, and the files it is in. */
function literals(): Map<string, string[]> {
  const files = [
    ...readdirSync(here),
    ...readdirSync(path.join(here, "routes")).map((name) => `routes/${name}`),
  ].filter(
    (name) =>
      name.endsWith(".mts") &&
      !name.endsWith(".test.mts") &&
      !path.basename(name).startsWith("fake-") &&
      name !== "route-classes.mts",
  );
  const found = new Map<string, string[]>();
  for (const file of files)
    for (const line of readFileSync(path.join(here, file), "utf8").split("\n")) {
      if (/^\s*(\/\/|\*|\/\*)/.test(line)) continue;
      const matches = [
        ...[...line.matchAll(STRING)].map((one) => one[2]!),
        ...[...line.matchAll(COMPARED)].map((one) => one[2]!),
        ...(line.match(REGEX) ?? []),
        ...[...line.matchAll(TEMPLATE)].map((one) => one[1]!),
      ];
      for (const match of matches) found.set(match, [...new Set([...(found.get(match) ?? []), file])]);
    }
  return found;
}

test("every route literal in the server is classified", () => {
  const missing = [...literals()].filter(([literal]) => !routeClass(literal));
  assert.deepEqual(
    missing.map(([literal, files]) => `${literal}  (${files.join(", ")})`),
    [],
    "Classify each one in server/route-classes.mts: owner, org, public, bot or not-a-route",
  );
});

test("the table names only what the code has, each once", () => {
  const found = literals();
  const keys = ROUTE_CLASSES.map(([pattern]) => routeKey(pattern));
  assert.deepEqual(
    keys.filter((key) => !found.has(key)),
    [],
    "These rows name a route the code no longer has: remove them",
  );
  assert.deepEqual(
    keys.filter((key, index) => keys.indexOf(key) !== index),
    [],
  );
});

test("the extractor sees the shapes the gateway writes routes in", () => {
  const found = literals();
  for (const literal of [
    "/api/rooms", // a prefix a module matches the rest of
    "/api/organizations/current", // router.put("…")
    String(/^\/api\/bots\/([^/]+)$/), // router.get(/…/)
    String(/^\/api\/plan-usage$/), // const ROUTE = /…/
    "/mcp/bot",
    "`^/api/mcp/servers/${NAME}$`", // router.put(new RegExp(`…`))
    "/oauth/callback", // outside /api
    String(/^\/go\/([A-Za-z0-9_-]{16,64})$/u),
    "/", // a request's path compared with
  ])
    assert.ok(found.has(literal), literal);
});

test("the server's own things stay the owner's, and a bot's things are inside an organization", () => {
  for (const literal of ["/api/system/update", "/api/isolation", "/api/machines", "/t3/", "/api/organizations"])
    assert.equal(routeClass(literal), "owner", literal);
  for (const literal of ["/api/rooms", "/api/bots", "/api/vault", String(/^\/api\/bots\/([^/]+)$/)])
    assert.equal(routeClass(literal), "org", literal);
  assert.equal(routeClass("/api/health"), "public");
  assert.equal(routeClass("/mcp/bot"), "bot");
  assert.equal(routeClass("/api/not-a-thing"), null);
  // Both run code on the machine.
  assert.equal(routeClass("/api/bots/import"), "owner");
  assert.equal(requestClass("/api/skills/install"), "owner");
});

test("a request's path takes the most specific row, and what nobody classified is the owner's", () => {
  const cases: Array<[string, string]> = [
    ["/api/bots/import", "owner"], // its own row, though /api/bots/:slug matches it too
    ["/api/bots/adopt", "owner"],
    ["/api/bots/alpha", "org"],
    ["/api/bots/alpha/containers", "owner"],
    ["/api/bots/alpha/skills", "org"],
    ["/api/skills/search", "org"],
    ["/api/skills/install", "owner"], // a refinement of the skills route
    ["/api/skills/jobs/j1/cancel", "owner"],
    ["/api/mcp/servers/github", "owner"], // a template row
    ["/api/mcp/projects/p1/effective", "owner"],
    ["/api/vault/abc", "org"],
    ["/api/vault/export.csv", "org"],
    ["/api/routine-alerts/x", "org"], // a prefix row
    ["/api/account/whatever", "owner"],
    ["/api/organizations/org_0123456789ab", "owner"],
    ["/api/health", "public"],
    ["/api/webhooks/abc", "public"],
    ["/mcp/bot", "bot"],
    ["/mcp/t3/up/abc", "bot"],
    ["/oauth/callback", "public"],
    ["/go/abcdefghijklmnop", "public"],
    ["/welcome/", "public"],
    ["/", "public"],
    ["/assets/index-abc.js", "public"], // the web app's own files
    ["/settings/bots", "public"],
    ["/t3/ws", "owner"],
    ["/t3/environments/e1/api/orchestration", "owner"],
    // nobody classified these
    ["/api/not-a-thing", "owner"],
    ["/api/", "owner"], // a not-a-route row never answers a request
    ["/api/v1/search", "owner"],
    ["/mcp", "owner"],
    ["/mcp/unknown", "owner"],
    ["/oauth/elsewhere", "owner"],
    ["/go/short", "owner"],
    ["/t3", "owner"],
  ];
  assert.deepEqual(
    cases
      .filter(([pathname, expected]) => requestClass(pathname) !== expected)
      .map(([pathname]) => [pathname, requestClass(pathname)]),
    [],
  );
});

test("each refinement narrows a code row, never a path nobody has", () => {
  for (const [pathname] of [["/api/skills/install"], ["/api/skills/jobs/j1"], ["/api/skills/jobs/j1/cancel"]]) {
    assert.ok(
      REQUEST_REFINEMENTS.some(([pattern]) => pattern.test(pathname!)),
      pathname,
    );
    assert.ok(
      ROUTE_CLASSES.some(([pattern]) => pattern instanceof RegExp && pattern.test(pathname!)),
      `${pathname} falls under a code row`,
    );
  }
});

test("a WebSocket opens only for dictation or under /t3/, and each one is classified", () => {
  const gateway = readFileSync(path.join(here, "gateway.mts"), "utf8");
  const upgrade = gateway.slice(gateway.indexOf('server.on("upgrade"'));
  assert.match(upgrade, /if \(url\.pathname === "\/api\/voice\/cloud\/live"\) return liveDictationUpgrade/);
  assert.match(upgrade, /if \(!t3Socket\(url\.pathname\)\) \{\n\s+socket\.write\("HTTP\/1\.1 404/);
  assert.equal(requestClass("/api/voice/cloud/live"), "org");
  for (const pathname of [
    "/t3/ws",
    "/t3/environments/e1/ws",
    "/t3/api/preview-stream/ws",
    "/t3/api/preview-stream/control/ws",
  ]) {
    assert.ok(t3Socket(pathname), pathname);
    assert.equal(requestClass(pathname), "owner", pathname);
  }
  // T3's proxy reads the path after its first three characters: these used to reach it too.
  for (const pathname of ["/go/ws", "/xx/ws", "/ws", "/api/events", "/mcp/bot"])
    assert.ok(!t3Socket(pathname), pathname);
});
