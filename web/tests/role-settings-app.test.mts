// Settings › Organization of somebody whose role has Settings, through the whole app: how it looks, the names of the rooms in reach and
// the switches of private chats, without anything that is the server owner's.
import assert from "node:assert/strict";
import { test } from "node:test";
import { button, changeRole, O, open, ORG, page, permits, text, type, click } from "./role-app.mts";

const SETTINGS = permits(["settings"]);
const sent: { method: string; path: string; body: any }[] = [];
let rooms: { id: string; name: string }[] = [];
const summary = (room: { id: string; name: string }) => ({
  ...room,
  description: "",
  section: null,
  pinned: false,
  mode: "all",
  members: [],
  lastTurnAt: null,
  lastActivityAt: null,
  lastAttentionAt: null,
  lastText: "",
  queued: 0,
  running: false,
});
/** The gateway: `extra` answers a change in its place. */
function serve(
  more: number,
  extra: (call: { method: string; path: string; body: any }) => Response | undefined = () => undefined,
) {
  sent.length = 0;
  page.permissions = SETTINGS;
  page.answer = (call) => {
    if (call.method !== "GET") {
      sent.push(call);
      const own = extra(call);
      if (own) return own;
    }
    if (call.path === `${O}/private-chats`)
      return Response.json({ rules: { bots: {}, rooms: {}, membersApprove: [] }, bots: [], rooms, more });
    if (call.path === "/api/rooms") return Response.json({ rooms: rooms.map(summary) });
    if (call.path === `${O}/look`) return Response.json({ ok: true });
    if (call.path.startsWith("/api/rooms/") && call.method === "PATCH") {
      rooms = rooms.map((room) => (call.path.endsWith(room.id) ? { ...room, ...call.body } : room));
      const now = rooms.find((room) => call.path.endsWith(room.id))!;
      return Response.json({
        room: { ...summary(now), settings: { mode: "all", lead: null }, formerMembers: [], turns: [] },
      });
    }
    return undefined;
  };
}
const field = (label: string) => document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
const submit = (input: HTMLInputElement | null) =>
  page.app.act(async () => {
    input!.form!.requestSubmit();
    for (let n = 0; n < 6; n++) await new Promise((resolve) => setTimeout(resolve, 5));
  });

test("the page has the look, the rooms in reach and the switches, and nothing of the server owner's", async () => {
  rooms = [{ id: "r-fin", name: "Financeiro" }];
  serve(3);
  await open("?page=settings&section=organization");
  assert.ok(field("Name of the room Financeiro"));
  assert.ok(document.querySelector('[role=switch][aria-label^="Financeiro: Private conversations"]'));
  const FIN = { only: ["r-fin"] };
  const letApprove = '[role=switch][aria-label^="Financeiro: Members"]';
  assert.equal(document.querySelector(letApprove), null, "who doesn't approve there can't let others");
  await changeRole(permits(["settings"], { rooms: { read: FIN, post: FIN, approve: FIN } }));
  assert.ok(document.querySelector(letApprove));
  assert.match(text(), /There are 3 more rooms and bots your role doesn't reach/);
  for (const absent of ["AI account", "Delete organization", "New organization", "Coming soon"])
    assert.ok(!text().includes(absent), absent);
  assert.deepEqual(sent, []);
});

test("a colour goes to the role's own route, never the owner's", async () => {
  rooms = [];
  serve(0);
  await open("?page=settings&section=organization");
  const pink = document.querySelector<HTMLElement>('[data-org-color=pink] , [aria-label="Pink"]');
  await click(pink);
  assert.deepEqual(
    sent.map(({ method, path, body }) => [method, path, body]),
    [["PATCH", `/api/organizations/${ORG}/look`, { color: "pink" }]],
  );
});

test("a room is renamed; a name that can't be used is said beside it", async () => {
  rooms = [{ id: "r-fin", name: "Financeiro" }];
  serve(0, ({ body }) =>
    body.name === "Ops" ? Response.json({ error: "a room with that name" }, { status: 409 }) : undefined,
  );
  await open("?page=settings&section=organization");
  await type(field("Name of the room Financeiro"), "Ops");
  await submit(field("Name of the room Financeiro"));
  assert.match(document.querySelector('[data-room="r-fin"] [role=alert]')!.textContent!, /That name can't be used/);
  await type(field("Name of the room Financeiro"), "Contas");
  await submit(field("Name of the room Financeiro"));
  assert.ok(field("Name of the room Contas"));
  assert.match(document.querySelector('[data-room="r-fin"]')!.textContent!, /Saved/);
});

test("who reaches no room or bot is told so, with no empty list", async () => {
  rooms = [];
  serve(4);
  await open("?page=settings&section=organization");
  assert.match(text(), /Your role reaches no room or bot/);
  assert.equal(document.querySelector(".private-rules-list"), null);
});

test("the right taken away while the page is open closes it and says so", async () => {
  rooms = [{ id: "r-fin", name: "Financeiro" }];
  serve(0);
  await open("?page=settings&section=organization");
  await changeRole(permits(["usage"]));
  assert.equal(field("Name of the room Financeiro"), null);
  assert.ok(document.querySelector("[data-testid=right-gone]"), text().slice(0, 300));
  assert.equal(button("Organization"), undefined);
});
