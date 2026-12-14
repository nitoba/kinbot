// (#306) Every path the gateway names is classified (route-classes.mts), and the table names nothing the code no longer has.
// The paths are read from the code itself: a string or a regex that starts with /api, /t3 or /mcp, in every module of the
// server but the tests. A comment line doesn't count.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { ROUTE_CLASSES, routeClass, routeKey } from "./route-classes.mts";

const here = path.dirname(fileURLToPath(import.meta.url));
const STRING = /"(\/(?:api|t3|mcp)(?:\/[^"\s]*)?)"/g;
const REGEX = /\/\^\\\/(?:api|t3|mcp)(?:\\.|\[[^\]\n]*\]|[^/\\\n[])*\/[a-z]*/g;

/** Each literal, and the files it is in. */
function literals(): Map<string, string[]> {
  const files = [
    ...readdirSync(here),
    ...readdirSync(path.join(here, "routes")).map((name) => `routes/${name}`),
  ].filter((name) => name.endsWith(".mts") && !name.endsWith(".test.mts"));
  const found = new Map<string, string[]>();
  for (const file of files)
    for (const line of readFileSync(path.join(here, file), "utf8").split("\n")) {
      if (/^\s*(\/\/|\*|\/\*)/.test(line)) continue;
      for (const match of [...line.matchAll(STRING)].map((one) => one[1]).concat(line.match(REGEX) ?? []))
        found.set(match, [...new Set([...(found.get(match) ?? []), file])]);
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
});
