// (organizations stage 2.4, 2.8, 2.9, 2.11) The gateway's wiring of people in rooms, read from the code: where the author comes from,
// that the new routes are behind the gate, and that every push goes out with an audience or to the server owner alone.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const gateway = readFileSync(path.join(here, "gateway.mts"), "utf8");
const handler = gateway.slice(gateway.indexOf("const server = http.createServer("));

test("a room message's author is the session's, asked of the gate's principal, and only for posting a message", () => {
  const writing = handler.slice(handler.indexOf("writingTo === "), handler.indexOf("roomRoutes.handle(req, res, url,"));
  assert.match(writing, /authorFor\(req, writingIn!\)/);
  assert.match(gateway, /async function authorFor[\s\S]{0,400}gatePrincipalOf\(req\)/);
  assert.ok(!/author:\s*body|body\??\.author/.test(gateway), "the request's body is never the author");
});

test("the people-in-rooms routes answer after the gate, and the engine asks who may run for a person", () => {
  assert.ok(handler.indexOf("requestRoutes.handle(req, res, url)") > handler.indexOf("gate.check(req, url)"));
  assert.match(gateway, /createRoomEngine\(\{[\s\S]{0,300}guestBlockers: botGuestBlockers/);
  assert.match(gateway, /createRoomMcpTools\(\{[\s\S]{0,500}guestBlockers: botGuestBlockers/);
  assert.match(
    gateway,
    /shareBlockers\(shareFacts\(bot\), \{ platform: process\.platform, isolated: await botIsolated\(slug\) \}\)/,
  );
});

test("a room's push goes out with its audience, and a person's push devices are theirs", () => {
  assert.match(gateway, /pushStore\.send\([\s\S]{0,700}audience: roomRequests\.pushAudience\(/);
  for (const ask of [
    "pushStore.devices(pushAs)",
    "pushStore.has(endpoint, pushAs)",
    "pushStore.unsubscribe((await readBody(req))?.endpoint, pushAs)",
  ])
    assert.ok(gateway.includes(ask), ask);
  assert.match(gateway, /forgotten: \(personId\) =>[\s\S]{0,200}pushStore\.forgetPerson\(personId\)/);
});

test("the approvals a person can answer have no other route than the one that checks the role", () => {
  // The routes that approve or decline for a bot: all of them are the server owner's or an admin's, none a member's.
  assert.match(gateway, /"runtime-request\.respond", threadId, requestId, \.\.\.input/);
  const sends = gateway.split("runtime-request.respond").length - 1;
  assert.equal(sends, 2, "T3's answer is sent by the enforcer's rules and by the one route that checks the role");
});

test("(stage 3) the guard that holds a person's tools also holds the routines they start at a spend limit", () => {
  assert.match(gateway, /createGuestToolGuard\(\(\) => threadRooms\(\), teamSpend\)/);
});

test("(stage 2.11) every tool server a bot reaches asks the guest-turn guard", () => {
  assert.match(
    gateway,
    /createBotTools\(\{\s*guard: \(name, auth\) => guestToolGuard\(auth\.botSlug, guestToolNeed\(name\), name\)/,
  );
  assert.match(gateway, /createExecutorProxy\(\{[\s\S]{0,800}guard: \(slug\) => guestToolGuard\(slug, EXECUTOR_NEED\)/);
  assert.match(
    gateway,
    /createT3ToolsProxy\(\{[\s\S]{0,200}guard: \(slug, name\) => guestToolGuard\(slug, guestToolNeed\(name\), name\)/,
  );
});
