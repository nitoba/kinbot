// Settings › Connectors of somebody whose role manages connectors, through the whole app: the organization's apps, the owner's dialog
// with nothing of the owner's in it, and each state the page can be in.
import assert from "node:assert/strict";
import { test } from "node:test";
import { asked, button, changeRole, click, O, open, ORG, page, permits, text } from "./role-app.mts";

const face = { slug: "fin", name: "Fin", color: "teal", shape: "sphere", material: null, avatarImage: null };
const gmail = { id: "gmail", name: "Gmail", status: "connected", accounts: ["fin@empresa.test"], again: false };
const full = {
  id: "gmail",
  slug: "gmail",
  name: "Gmail",
  status: "connected",
  requirements: [
    {
      id: "google",
      scope: "app",
      name: "Google",
      cardinality: "one",
      accounts: [{ id: "a1", name: "fin@empresa.test", linked: true, signIn: "saved" }],
    },
  ],
};
let view: object;
let connections: object[] = [full];
function serve(state: object = {}) {
  view = { state: "ready", apps: [gmail], bots: [face], moreBots: 1, ...state };
  page.answer = ({ path, method }) => {
    if (path === `${O}/connectors`) return Response.json(view);
    if (path === "/api/executor")
      return Response.json({
        backend: "cloud",
        configured: true,
        url: null,
        organization: null,
        hasToken: true,
        backupAvailable: false,
        connections,
      });
    if (path.startsWith("/api/executor/catalog")) return Response.json({ entries: [] });
    if (path.startsWith("/api/executor/programs")) return Response.json({ bots: [], free: [] });
    if (path === "/api/executor/apps/gmail" && method === "GET") return Response.json({ app: full });
    return undefined;
  };
}
const HOLDER = permits(["connectors"]);

test("Settings has Connectors only for a role with them", async () => {
  page.permissions = permits(["vault"]);
  await open("?page=settings&section=connectors");
  assert.ok(document.querySelector("[data-testid=not-found]"));
  assert.deepEqual(asked(), []);
});

test("the apps, the accounts in use and who uses them; no address, token, tool server or T3", async () => {
  page.permissions = HOLDER;
  serve();
  await open("?page=settings&section=connectors");
  assert.match(text(), /Gmail/);
  assert.match(text(), /fin@empresa\.test/);
  assert.match(text(), /And 1 more bot your role doesn't reach/);
  for (const absent of ["T3", "token", "MCP", "Replace", "Manage"]) assert.ok(!text().includes(absent), absent);
  assert.deepEqual([...new Set(asked())], ["GET /connectors"]);
});

test("an app opens the owner's dialog, for this organization, with no choice of bots", async () => {
  page.permissions = HOLDER;
  serve();
  await open("?page=settings&section=connectors");
  await click(button(/Open Gmail/));
  assert.ok(document.querySelector("[role=dialog]"));
  assert.match(document.querySelector("[role=dialog]")!.textContent!, /fin@empresa\.test/);
  const executor = page.calls.filter(({ path }) => path.startsWith("/api/executor"));
  assert.ok(executor.length > 0);
  for (const { headers, path } of executor) assert.equal(headers.get("x-kinbot-organization"), ORG, path);
  assert.equal(button(/Choose/), undefined);
});

test("the server owner's own apps, nothing set up, no answer and no app each say what they are", async () => {
  page.permissions = HOLDER;
  for (const [state, words, connect] of [
    [{ state: "shared", apps: [], bots: [], moreBots: 0 }, /These apps are the server owner's/, false],
    [{ state: "off", apps: [], bots: [], moreBots: 0 }, /Nothing to connect apps with yet/, false],
    [{ state: "silent", apps: [], bots: [], moreBots: 0 }, /The apps didn't answer/, false],
    [{ apps: [] }, /No app connected yet/, true],
  ] as const) {
    serve(state);
    await open("?page=settings&section=connectors");
    // The same page, read again as the role changes.
    await changeRole(permits(["connectors", "usage"]));
    assert.match(text(), words);
    assert.equal(button(/Connect an app/) !== undefined, connect);
    page.permissions = HOLDER;
    await changeRole(HOLDER);
  }
});

test("Connectors taken from the role while the page is open", async () => {
  page.permissions = HOLDER;
  serve();
  await open("?page=settings&section=connectors");
  await changeRole(permits(["usage"]));
  assert.ok(document.querySelector("[data-testid=right-gone]"));
  assert.doesNotMatch(text(), /Gmail/);
});

test("an app that needs no sign-in counts as working in the dialog, with no way to connect it again", async () => {
  page.permissions = HOLDER;
  connections = [{ ...full, id: "notes", slug: "notes", name: "Notes", status: "ready", requirements: [] }];
  serve({
    apps: [
      { ...gmail, id: "notes", name: "Notes", status: "ready", accounts: [] },
      { ...gmail, id: "chat", name: "Chat", status: "needs-connection", accounts: [] },
    ],
  });
  await open("?page=settings&section=connectors");
  assert.match(text(), /Works with no sign-in.*No account yet/);
  assert.doesNotMatch(text(), /sign-ins stay in the app/i, "where they are is said once, in the dialog");
  await click(button(/Connect an app/));
  assert.match(document.querySelector(".connected-count")!.textContent!, /^1 connected$/);
  assert.match(text(), /If one asks you to sign in, you do it once/, "not every app does");
  assert.equal(document.querySelectorAll(".apps-row button:not(.apps-row-main)").length, 0);
  connections = [full];
});
