// Signing in from the phone (issue #72): what each way a sign-in can end says, which steps are done, and how every chat's notice folds into
// ONE Needs you item. Pure: no page, no network.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  afterFlow,
  failureWords,
  nameList,
  noRemoteWords,
  providerName,
  stepsOf,
  timeOf,
  type Flow,
} from "../src/lib/kinbot/phoneSignIn.ts";
import { groupSignIns, needKey, noticesOf, signInDetail, signInTitle } from "../src/lib/kinbot/signInNeeds.ts";
import type { McpSignInNotice } from "../src/lib/mcp.ts";

const flow = (patch: Partial<Flow> = {}): Flow => ({
  id: "f1",
  server: "gmail",
  state: "waiting",
  expiresAt: "2026-12-09T12:00:00.000Z",
  authorizationUrl: "https://accounts.google.com/o/oauth2/v2/auth?x=1",
  returnAddress: { host: "kinbot.tail8c2e.ts.net", via: "tailscale", label: "Tailscale" },
  providerHost: "accounts.google.com",
  connectedAt: null,
  failure: null,
  ...patch,
});

test("each way a flow ends is a screen of its own", () => {
  assert.equal(afterFlow(flow(), false).kind, "waiting");
  assert.equal(afterFlow(flow({ state: "connected" }), true).kind, "connected");
  assert.equal(afterFlow(flow({ state: "elsewhere" }), true).kind, "elsewhere");
  assert.equal(afterFlow(flow({ state: "cancelled" }), true).kind, "cancelled");
  assert.equal(afterFlow(flow({ state: "expired" }), true).kind, "expired");
  const failed = afterFlow(
    flow({ state: "failed", failure: { reason: "wrong-address", sentTo: "localhost:3780" } }),
    true,
  );
  assert.equal(failed.kind, "failed");
  // A server Kinbot can't sign in itself isn't a failure to fix: T3's sign-in is offered.
  assert.deepEqual(afterFlow(flow({ state: "failed", failure: { reason: "unsupported" } }), false), {
    kind: "legacy",
    why: "unsupported",
  });
});

test("the steps: open it, wait for the way back, connected", () => {
  assert.deepEqual(stepsOf({ kind: "starting" }), ["current", "later", "later"]);
  assert.deepEqual(stepsOf({ kind: "waiting", flow: flow(), opened: false }), ["current", "later", "later"]);
  assert.deepEqual(stepsOf({ kind: "waiting", flow: flow(), opened: true }), ["done", "current", "later"]);
  assert.deepEqual(stepsOf({ kind: "connected", flow: flow() }), ["done", "done", "done"]);
});

test("the sign-in page's owner is named the way a person says it", () => {
  assert.equal(providerName("https://accounts.google.com/o/oauth2/v2/auth"), "Google");
  assert.equal(providerName("https://api.notion.com/v1/oauth/authorize"), "Notion");
  assert.equal(providerName("https://linear.app/oauth/authorize"), "Linear");
  assert.equal(providerName("https://auth.acme.dev/authorize"), "Acme");
  assert.equal(providerName("http://127.0.0.1:4000/authorize"), "127.0.0.1");
  assert.equal(providerName("accounts.google.com"), "Google");
  assert.equal(providerName(null), "The sign-in page");
  assert.equal(providerName("not a url"), "The sign-in page");
});

test("names read as a list", () => {
  assert.equal(nameList([]), "your bots");
  assert.equal(nameList(["Atlas"]), "Atlas");
  assert.equal(nameList(["Atlas", "Dev"]), "Atlas and Dev");
  assert.equal(nameList(["Atlas", "Dev", "Ops"]), "Atlas, Dev and Ops");
  assert.equal(nameList(["Atlas", "Dev", "Ops", "Pesquisa"]), "Atlas, Dev and 2 more");
});

test("the failure card says where Google sent the person and where Kinbot asked it to go", () => {
  const words = failureWords(
    { reason: "wrong-address", sentTo: "localhost:3780" },
    { app: "Gmail", provider: "Google", expected: "kinbot.tail8c2e.ts.net" },
  );
  assert.equal(words.title, "Couldn't finish signing in to Gmail");
  assert.equal(
    words.body,
    "Google sent you back to localhost:3780, which only opens on your computer. Kinbot asks Google to return to kinbot.tail8c2e.ts.net. Try again.",
  );
  assert.equal(words.again, true);
  assert.equal(
    failureWords(
      { reason: "redirect-rejected" },
      { app: "Gmail", provider: "Google", expected: "kinbot.tail8c2e.ts.net" },
    ).again,
    false,
  );
  assert.match(
    failureWords(
      { reason: "wrong-address", sentTo: null },
      { app: "Gmail", provider: "The sign-in page", expected: null },
    ).body,
    /^The sign-in page sent you back to an address/,
  );
  assert.match(
    failureWords({ reason: "network" }, { app: "Gmail", provider: "Google", expected: null }).body,
    /couldn't reach Google/,
  );
  assert.match(
    failureWords({ reason: "delivery" }, { app: "Gmail", provider: "Google", expected: null }).body,
    /Kinbot's engine didn't take it/,
  );
  assert.match(
    failureWords({ reason: "refused" }, { app: "Gmail", provider: "Google", expected: null }).body,
    /turned the sign-in down/,
  );
  // The server's address changed while the person signed in: said as such, not as a refusal.
  assert.match(
    failureWords({ reason: "changed" }, { app: "Gmail", provider: "Google", expected: null }).body,
    /address changed while you were signing in/,
  );
});

test("no remote access leads to Remote access; an unknown address does not", () => {
  assert.deepEqual(noRemoteWords("no-remote-access").setup, true);
  assert.match(noRemoteWords("no-remote-access").body, /Tailscale or Cloudflare/);
  assert.equal(noRemoteWords("unlisted-address").setup, false);
});

test("the time a sign-in finished is read in the viewer's zone, or 'just now'", () => {
  assert.equal(timeOf(null), "just now");
  assert.equal(timeOf("not a date"), "just now");
  assert.match(timeOf("2026-12-09T12:12:00.000Z"), /\d{1,2}:12/);
});

// ---- Needs you ----
const notice = (threadId: string, server: string, at: string): McpSignInNotice => ({
  threadId,
  providerThreadId: `p-${threadId}`,
  server,
  at,
  itemId: `i-${threadId}-${server}`,
});
const bots: Record<string, { name: string }> = {
  t1: { name: "Atlas" },
  t2: { name: "Dev" },
  t3: { name: "Dev" },
  t4: { name: "Dev" },
  t5: { name: "Dev" },
  t6: { name: "Pesquisa" },
};
const botOf = (threadId: string) => bots[threadId];

test("a notice in every chat becomes one row per app, with the bots and chats waiting", () => {
  const needs = groupSignIns({
    notices: [
      notice("t1", "gmail", "2026-12-09T09:00:00Z"),
      notice("t2", "gmail", "2026-12-09T09:05:00Z"),
      notice("t6", "notion", "2026-12-09T09:10:00Z"),
      notice("t2", "linear", "2026-12-09T09:11:00Z"),
      notice("t3", "linear", "2026-12-09T09:12:00Z"),
      notice("t4", "linear", "2026-12-09T09:13:00Z"),
      notice("t5", "linear", "2026-12-09T09:14:00Z"),
    ],
    botOf,
  });
  assert.deepEqual(
    needs.map((need) => need.server),
    ["linear", "gmail", "notion"],
  );
  assert.equal(signInTitle(needs.length), "3 apps need you to sign in");
  assert.equal(signInDetail(needs[0]!), "Dev · 4 chats waiting");
  assert.equal(signInDetail(needs[1]!), "Atlas, Dev · 2 chats waiting");
  assert.equal(signInDetail(needs[2]!), "Pesquisa");
  assert.equal(signInTitle(1), "1 app needs you to sign in");
});

test("a sign-in that happened after the notice answers it, on every device", () => {
  const notices = [notice("t1", "gmail", "2026-12-09T09:00:00Z"), notice("t6", "notion", "2026-12-09T09:10:00Z")];
  const left = groupSignIns({ notices, botOf, signedIn: [{ server: "gmail", at: "2026-12-09T09:30:00Z" }] });
  assert.deepEqual(
    left.map((need) => need.server),
    ["notion"],
  );
  // A notice raised after that sign-in (the token stopped working) needs one again.
  const again = groupSignIns({
    notices: [notice("t1", "gmail", "2026-12-09T10:00:00Z")],
    botOf,
    signedIn: [{ server: "gmail", at: "2026-12-09T09:30:00Z" }],
  });
  assert.deepEqual(
    again.map((need) => need.server),
    ["gmail"],
  );
  // The last app signed in leaves nothing: the card goes.
  assert.deepEqual(
    groupSignIns({
      notices: [notice("t1", "gmail", "2026-12-09T09:00:00Z")],
      botOf,
      signedIn: [{ server: "gmail", at: "2026-12-09T09:30:00Z" }],
    }),
    [],
  );
});

test("an app whose token Kinbot can't renew, or T3's gateway lists as signed out, is a row with no chat waiting", () => {
  const needs = groupSignIns({ notices: [], botOf, refused: ["gmail"], signedOut: ["gmail", "notion"] });
  assert.deepEqual(
    needs.map((need) => need.server),
    ["gmail", "notion"],
  );
  assert.equal(signInDetail(needs[0]!), "Needs you to sign in");
});

test("an app Kinbot signed in leaves the list even though T3's own gateway never saw that sign-in", () => {
  const needs = groupSignIns({
    notices: [],
    botOf,
    signedOut: ["gmail", "notion"],
    signedIn: [{ server: "gmail", at: "2026-12-09T09:30:00Z" }],
  });
  assert.deepEqual(
    needs.map((need) => need.server),
    ["notion"],
  );
});

const items = (server: string, id: string) => ({
  items: {
    [id]: {
      id,
      threadId: id.split(":")[0]!,
      type: "system_notice",
      mcpSignIn: { server },
      providerThreadId: "p",
      startedAt: "2026-12-09T09:00:00Z",
    },
  },
});

test("notices are read from every loaded chat", () => {
  const found = noticesOf({ a: items("gmail", "a:1"), b: items("gmail", "b:1"), c: { items: {} }, d: undefined });
  assert.deepEqual(found.map((entry) => `${entry.threadId}:${entry.server}`).toSorted(), ["a:gmail", "b:gmail"]);
});

test("L3: the same app on another machine is a need of its own, and a local sign-in doesn't answer it", () => {
  const local = notice("t1", "notion", "2026-12-09T09:00:00Z");
  const remote = { ...notice("t6", "notion", "2026-12-09T09:05:00Z"), environmentId: "mac-mini" };
  const both = groupSignIns({
    notices: [local, remote],
    botOf,
    machineOf: (id) => (id === "mac-mini" ? "Mac mini" : undefined),
  });
  assert.deepEqual(
    both.map((need) => [need.server, need.environmentId]),
    [
      ["notion", "mac-mini"],
      ["notion", null],
    ],
  );
  assert.equal(signInDetail(both[0]!), "On Mac mini · Pesquisa");
  assert.equal(signInDetail(both[1]!), "Atlas");
  assert.notEqual(needKey(both[0]!), needKey(both[1]!));
  // Signed in here: this machine's notion is answered; the other machine's still waits.
  const left = groupSignIns({
    notices: [local, remote],
    botOf,
    signedIn: [{ server: "notion", at: "2026-12-09T10:00:00Z" }],
  });
  assert.deepEqual(
    left.map((need) => need.environmentId),
    ["mac-mini"],
  );
  // Nor do this machine's refused or signed-out servers hide the other machine's.
  const only = groupSignIns({ notices: [remote], botOf, signedOut: ["notion"] });
  assert.deepEqual(only.map((need) => need.environmentId).toSorted(), [null, "mac-mini"].toSorted());
});

test("L3: a loaded chat's notice carries the machine its key says", () => {
  const found = noticesOf({ a: items("gmail", "a:1"), "environment:mac-mini:b": items("gmail", "b:1") }, (key) =>
    key.startsWith("environment:mac-mini:") ? "mac-mini" : null,
  );
  assert.deepEqual(found.map((entry) => `${entry.threadId}:${entry.environmentId}`).toSorted(), [
    "a:null",
    "b:mac-mini",
  ]);
});
