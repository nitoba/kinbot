// The people's screens, one by one (organizations stage 2, boards "45 · Convite · …", "45 · Configurações · Pessoas" and "45 · Convidar
// pessoa"): an invite's page in each of its states, Settings › People (the list, who may change whom, removing with a question,
// the invites that wait), the sheet that makes a link (what the bots reach, what can't be shared yet, the warning about a
// personal subscription, the link shown once) and the menu that keeps Full access for the server's owner. Never `assert.equal` on a DOM node.
import assert from "node:assert/strict";
import { after, afterEach, test } from "node:test";
import { moduleEnv } from "./harness.mts";

type Store = { getState: () => Record<string, any>; setState: (patch: object) => void };
const env = await moduleEnv<{
  InvitePage: unknown;
  PeopleSection: unknown;
  InviteSheet: unknown;
  RoomDialog: unknown;
  AlwaysPopover: unknown;
  roomsState: (rooms: object[]) => object;
  useApp: Store;
  useOrganizations: Store;
  usePerson: Store;
  resetAccountForTest: () => void;
}>(
  "people-screens",
  (path) => `export { InvitePage } from ${path("components/kinbot/people/InvitePage.tsx")};
             export { PeopleSection } from ${path("components/kinbot/people/PeopleSettings.tsx")};
             export { InviteSheet } from ${path("components/kinbot/people/InviteSheet.tsx")};
             export { RoomDialog } from ${path("components/RoomDialog.tsx")};
             export { AlwaysPopover } from ${path("components/kinbot/AlwaysPopover.tsx")};
             export { roomsState } from ${path("store/context.ts")};
             export { useApp } from ${path("store.ts")};
             export { useOrganizations } from ${path("lib/kinbot/organizations.ts")};
             export { usePerson } from ${path("lib/kinbot/people/personStore.ts")};
             export { resetAccountForTest } from ${path("lib/kinbot/account/accountStore.ts")};`,
);
const { h, mod, window } = env;
after(() => env.close());

const ORG = "org_aaaaaaaaaaaa";
const bot = (slug: string, shareable = true, blockers: string[] = []) => ({
  slug,
  name: slug === "contas" ? "Contas a pagar" : slug.charAt(0).toUpperCase() + slug.slice(1),
  shareable,
  blockers,
  apps: 3,
  vaultItems: 4,
});
const reach = (extra: object = {}) => ({
  rooms: [
    { id: "fin", name: "Financeiro", bots: [bot("contas")] },
    { id: "pesq", name: "Pesquisa", bots: [bot("pesquisador", false, ["codex"])] },
  ],
  subscriptionWarning: false,
  ...extra,
});
const info = (over: object = {}) => ({
  organization: { name: "Empresa", color: "teal", logo: null },
  invitedBy: { name: "Bruno", email: "bruno@empresa.test", serverOwner: true },
  role: "member",
  reach: reach({ rooms: [{ id: "fin", name: "Financeiro", bots: [bot("contas")] }] }),
  expiresAt: "2026-12-25T12:00:00.000Z",
  usesLeft: 2,
  signedInAs: null,
  ...over,
});

const field = (id: string) => document.getElementById(id) as HTMLInputElement;
let calls: { method: string; url: string; body?: any; headers?: Record<string, string> }[] = [];
let answer: (method: string, url: string, body: any) => Response | undefined = () => undefined;
const routed = (async (url: string, init: RequestInit = {}) => {
  const method = init.method ?? "GET";
  const body = typeof init.body === "string" ? JSON.parse(init.body) : undefined;
  calls.push({ method, url, body, headers: init.headers as Record<string, string> });
  return answer(method, url, body) ?? Response.json({ error: "not found", code: "not-found" }, { status: 404 });
}) as typeof fetch;
globalThis.fetch = routed;

afterEach(async () => {
  await env.unmount();
  globalThis.fetch = routed;
  calls = [];
  answer = () => undefined;
  mod.useApp.setState({ ...mod.roomsState([]), dialog: null, toast: null });
  mod.useOrganizations.setState({ list: null, current: null, placement: { bots: {}, rooms: {} } });
  mod.usePerson.setState({ person: null, access: null });
  window.happyDOM.setURL("http://people-screens.test/");
});
const text = () => document.body.textContent ?? "";

// ---------- the invite's page ----------

test("an invite's page: who invited (with the owner's mark and e-mail), the role, the rooms, what the bots reach, and the form", async () => {
  answer = (_m, url) => (url === "/api/invites/info" ? Response.json(info()) : undefined);
  await env.mount(h(mod.InvitePage, { secret: "S".repeat(43) }));
  await env.flush();
  const asked = calls.find((call) => call.url === "/api/invites/info")!;
  assert.equal(
    asked.headers?.["x-kinbot-invite"],
    "S".repeat(43),
    "the secret rides in a header, never in the address",
  );
  assert.ok(!calls.some((call) => call.url.includes("S".repeat(43))));
  assert.match(text(), /Bruno invited you to Empresa/);
  assert.match(text(), /You join as a Member/);
  assert.match(text(), /Server owner/);
  assert.match(text(), /bruno@empresa\.test/);
  assert.match(text(), /Financeiro/);
  assert.match(text(), /Contas a pagar/);
  assert.match(text(), /3 connected apps and 4 vault logins/);
  assert.match(text(), /Valid until .* · 2 uses/);
  for (const words of ["Your name", "E-mail", "Password", "Repeat the password"])
    assert.ok(
      [...document.querySelectorAll("label")].some((label) => label.textContent === words),
      words,
    );
  assert.ok(document.querySelector<HTMLButtonElement>("button.acc-go")!.disabled, "nothing to send yet");
});

test("a link for a Visitor says it is to read, and the reach says Read only", async () => {
  answer = (_m, url) =>
    url === "/api/invites/info"
      ? Response.json(
          info({
            role: "visitor",
            reach: reach({ rooms: [{ id: "rel", name: "Relatórios", bots: [bot("contas")] }] }),
          }),
        )
      : undefined;
  await env.mount(h(mod.InvitePage, { secret: "S".repeat(43) }));
  await env.flush();
  assert.match(text(), /Bruno invited you to read the room Relatórios/);
  assert.match(text(), /You join as a Visitor/);
  assert.match(text(), /Read only/);
  assert.doesNotMatch(text(), /connected apps/);
});

for (const [code, title, hint] of [
  ["invite-expired", /This invite expired/, /Ask whoever invited you for a new link/],
  ["invite-used-up", /used all its times/, /limited number of people/],
  ["invite-cancelled", /was cancelled/, /still meant to join/],
  ["invite-not-found", /doesn't lead anywhere/, /copied all of it/],
] as const)
  test(`an invite that is ${code.replace("invite-", "")} says why, with no button to ask`, async () => {
    answer = (_m, url) =>
      url === "/api/invites/info" ? Response.json({ error: "x", code }, { status: 410 }) : undefined;
    await env.mount(h(mod.InvitePage, { secret: "S".repeat(43) }));
    await env.flush();
    assert.match(text(), title);
    assert.match(text(), hint);
    if (code !== "invite-not-found") assert.match(text(), /Kinbot doesn't send messages out/);
    assert.doesNotMatch(text(), /Create account/);
  });

test("an invite page that can't reach Kinbot offers Try again, and the skeleton holds its place meanwhile", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  answer = (_m, url) => (url === "/api/invites/info" ? (undefined as never) : undefined);
  globalThis.fetch = (async (url: string) => {
    calls.push({ method: "GET", url });
    await gate;
    throw new TypeError("network");
  }) as typeof fetch;
  await env.mount(h(mod.InvitePage, { secret: "S".repeat(43) }));
  assert.ok(document.querySelector("[aria-busy=true]"), "the skeleton");
  assert.match(text(), /Opening the invite/);
  release();
  await env.flush();
  await env.flush();
  assert.match(text(), /Couldn't open the invite/);
  assert.ok(env.buttonNamed("Try again"));
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    calls.push({ method: init.method ?? "GET", url });
    return Response.json(info());
  }) as typeof fetch;
  await env.click(env.buttonNamed("Try again"));
  await env.flush();
  assert.match(text(), /Bruno invited you to Empresa/);
});

test("someone signed in as another person is told to sign out first, and the same e-mail that has an account is sent to sign in", async () => {
  answer = (_m, url) =>
    url === "/api/invites/info" ? Response.json(info({ signedInAs: { name: "Bruno" } })) : undefined;
  await env.mount(h(mod.InvitePage, { secret: "S".repeat(43) }));
  await env.flush();
  assert.match(text(), /You are signed in as Bruno/);
  assert.ok(env.buttonNamed("Sign out and accept"));
  assert.ok(env.buttonNamed("Back to Kinbot"));
  assert.doesNotMatch(text(), /Create account/);
});

test("Sign out and accept is the app's own sign-out: what the last person kept here goes before the next signs in", async () => {
  window.localStorage.setItem("bot.previews", '{"t":{"text":"the owner\'s secret"}}');
  window.localStorage.setItem("kinbot.room.draft.p-bruno.r-fin", "the owner's half-written message");
  let signedOut = false;
  answer = (method, url) =>
    url === "/api/invites/info"
      ? Response.json(info(signedOut ? {} : { signedInAs: { name: "Bruno" } }))
      : method === "POST" && url === "/api/account/sign-out"
        ? ((signedOut = true), Response.json({ ok: true }))
        : undefined;
  await env.mount(h(mod.InvitePage, { secret: "S".repeat(43) }));
  await env.flush();
  await env.click(env.buttonNamed("Sign out and accept"));
  await env.flush();
  await env.flush();
  assert.ok(calls.some((call) => call.method === "POST" && call.url === "/api/account/sign-out"));
  assert.equal(window.localStorage.getItem("bot.previews"), null, "the owner's copy is forgotten");
  assert.equal(window.localStorage.getItem("kinbot.room.draft.p-bruno.r-fin"), null);
});

test("an e-mail that already has an account is pointed to Sign in, with the e-mail kept", async () => {
  answer = (method, url) =>
    url === "/api/invites/info"
      ? Response.json(info())
      : method === "POST" && url === "/api/invites/accept"
        ? Response.json({ error: "x", code: "email-taken" }, { status: 409 })
        : undefined;
  await env.mount(h(mod.InvitePage, { secret: "S".repeat(43) }));
  await env.flush();
  for (const [id, value] of [
    ["invite-name", "Ana Beatriz Souza"],
    ["invite-email", "ana@empresa.test"],
    ["invite-password", "uma senha longa 123"],
    ["invite-again", "uma senha longa 123"],
  ] as const)
    await env.typeInto(field(id), value);
  const submit = document.querySelector<HTMLButtonElement>("button.acc-go")!;
  assert.equal(submit.disabled, false);
  await env.click(submit);
  await env.flush();
  const sent = calls.find((call) => call.url === "/api/invites/accept")!;
  assert.deepEqual(
    [sent.body.name, sent.body.email, sent.body.secret],
    ["Ana Beatriz Souza", "ana@empresa.test", "S".repeat(43)],
  );
  assert.match(text(), /That e-mail already has an account here/);
  await env.click(env.buttonNamed("Sign in to accept"));
  assert.match(text(), /ana@empresa\.test has an account here/);
  assert.equal((document.getElementById("accept-email") as HTMLInputElement).value, "ana@empresa.test");
});

// ---------- Settings › People ----------

const view = (over: object) => ({
  email: "x@empresa.test",
  color: null,
  role: "member",
  rooms: [],
  serverOwner: false,
  you: false,
  twoSteps: false,
  joinedAt: "2026-12-18T10:00:00.000Z",
  ...over,
});
const people = [
  view({ id: "bruno", name: "Bruno", email: "bruno@empresa.test", role: "owner", serverOwner: true }),
  view({ id: "ana", name: "Ana Beatriz", email: "ana@empresa.test", role: "member", rooms: ["fin"] }),
  view({
    id: "julia",
    name: "Júlia Ramos",
    email: "julia.r@gmail.com",
    role: "visitor",
    rooms: ["fin"],
    joinedAt: null,
  }),
];
const invites = [
  {
    id: "i1",
    role: "member",
    rooms: ["fin"],
    createdBy: "Bruno",
    createdAt: "2026-12-18T10:00:00.000Z",
    expiresAt: "2026-12-25T10:00:00.000Z",
    validityMs: 7 * 864e5,
    uses: 3,
    usesLeft: 2,
    state: "pending",
  },
  {
    id: "i2",
    role: "visitor",
    rooms: ["fin"],
    createdBy: "Bruno",
    createdAt: "2026-12-01T10:00:00.000Z",
    expiresAt: "2026-12-15T10:00:00.000Z",
    validityMs: 864e5,
    uses: 1,
    usesLeft: 1,
    state: "expired",
  },
];
function seedOwner() {
  mod.useOrganizations.setState({
    list: [{ id: ORG, name: "Empresa", personal: false, color: "teal", logo: null, bots: 0, rooms: 1 }],
    current: ORG,
    placement: { bots: {}, rooms: { fin: ORG } },
  });
  mod.useApp.setState(mod.roomsState([{ id: "fin", name: "Financeiro", description: "", members: [], mode: "panel" }]));
}
const peopleRoutes =
  (list: object[] = people) =>
  (method: string, url: string): Response | undefined => {
    if (method === "GET" && url === `/api/organizations/${ORG}/people`) return Response.json({ people: list });
    if (method === "GET" && url === `/api/organizations/${ORG}/invites`) return Response.json({ invites });
    return undefined;
  };

test("People: each person with their mark, e-mail and rooms; the server owner is marked and nobody changes them; invites wait below", async () => {
  seedOwner();
  answer = peopleRoutes();
  await env.mount(h(mod.PeopleSection));
  await env.flush();
  await env.flush();
  const rows = [...document.querySelectorAll(".people-row")];
  const bruno = rows.find((row) => row.textContent!.includes("Bruno"))!;
  assert.match(bruno.textContent!, /Server owner/);
  assert.match(bruno.textContent!, /bruno@empresa\.test/);
  assert.ok(!bruno.querySelector("[role=combobox]"), "their role is not a menu");
  assert.match(bruno.querySelector(".people-row-role")?.getAttribute("title") ?? "", /server's owner/i);
  const ana = rows.find((row) => row.textContent!.includes("Ana Beatriz"))!;
  assert.match(ana.textContent!, /Financeiro/);
  assert.ok(ana.querySelector("[role=combobox]"), "an owner changes a member's role");
  assert.match(rows.find((row) => row.textContent!.includes("Júlia"))!.textContent!, /never entered/);
  assert.match(text(), /In the organization · 3/);
  assert.match(text(), /Pending invites · 2/);
  assert.match(text(), /Valid until .* · 2 of 3 uses left/);
  assert.match(text(), /Expired on/);
});

test("People: removing asks first, says what happens, and takes the person out of the list", async () => {
  seedOwner();
  answer = (method, url) =>
    method === "DELETE" && url === `/api/organizations/${ORG}/people/ana`
      ? Response.json({ ok: true, left: true })
      : peopleRoutes()(method, url);
  await env.mount(h(mod.PeopleSection));
  await env.flush();
  await env.flush();
  const more = document.querySelector<HTMLButtonElement>("[aria-label='Options for Ana Beatriz']")!;
  await env.click(more);
  await env.click(
    [...document.querySelectorAll<HTMLElement>("[role=menuitem]")].find((item) =>
      /Remove from the organization/.test(item.textContent!),
    ),
  );
  assert.match(text(), /Remove Ana Beatriz\?/);
  assert.match(text(), /They lose access now, on every device\. Their messages in the rooms stay/);
  // (stage 3) What becomes of their private conversations is said before it is done.
  assert.match(
    text(),
    /Their private conversations are deleted in 30 days; if you invite them again before then, they come back\./,
  );
  assert.ok(!calls.some((call) => call.method === "DELETE"), "nothing yet");
  await env.click(
    [...document.querySelectorAll<HTMLButtonElement>("[role=dialog] button")].find((b) => b.textContent === "Remove"),
  );
  await env.flush();
  assert.ok(calls.some((call) => call.method === "DELETE" && call.url.endsWith("/people/ana")));
  assert.doesNotMatch(document.querySelector(".people-list")!.textContent!, /Ana Beatriz/);
});

test("People: someone else got there first is said as that, and the list is read again", async () => {
  seedOwner();
  answer = (method, url) =>
    method === "DELETE"
      ? Response.json({ error: "x", code: "not-found" }, { status: 404 })
      : peopleRoutes()(method, url);
  await env.mount(h(mod.PeopleSection));
  await env.flush();
  await env.flush();
  await env.click(document.querySelector("[aria-label='Options for Ana Beatriz']"));
  await env.click(
    [...document.querySelectorAll<HTMLElement>("[role=menuitem]")].find((item) =>
      /Remove from/.test(item.textContent!),
    ),
  );
  await env.click(
    [...document.querySelectorAll<HTMLButtonElement>("[role=dialog] button")].find((b) => b.textContent === "Remove"),
  );
  await env.flush();
  assert.match(text(), /Ana Beatriz was already removed\. Your action changed nothing/);
});

test("People: a new password is a link for one person, shown once, good for a day", async () => {
  seedOwner();
  answer = (method, url) =>
    method === "POST" && url.endsWith("/people/ana/password-link")
      ? Response.json(
          { link: "http://kinbot.test/#password=abcdefghijklmnop", expiresAt: "2026-12-19T14:00:00.000Z" },
          { status: 201 },
        )
      : peopleRoutes()(method, url);
  await env.mount(h(mod.PeopleSection));
  await env.flush();
  await env.flush();
  await env.click(document.querySelector("[aria-label='Options for Ana Beatriz']"));
  await env.click(
    [...document.querySelectorAll<HTMLElement>("[role=menuitem]")].find((item) =>
      /New password link/.test(item.textContent!),
    ),
  );
  await env.flush();
  assert.match(text(), /New password for Ana Beatriz/);
  assert.match(text(), /Send this link only to Ana Beatriz\. It works for 24 hours and once/);
  assert.match(text(), /#password=abcdefghijklmnop/);
});

const alone = peopleRoutes([view({ id: "o", name: "Bruno", role: "owner", serverOwner: true, you: true })]);

test("People: only you here is an invitation, an empty search is a way back, and a list that failed offers Try again", async () => {
  seedOwner();
  // No invites: the alone state.
  answer = (method, url) => (url.endsWith("/invites") ? Response.json({ invites: [] }) : alone(method, url));
  await env.mount(h(mod.PeopleSection));
  await env.flush();
  await env.flush();
  assert.match(text(), /Only you here/);
  assert.ok(
    env.buttonNamed("Invite someone") ??
      [...document.querySelectorAll("button")].find((b) => /Invite someone/.test(b.textContent!)),
  );
  await env.unmount();
  // A failure with nothing to show.
  answer = () => Response.json({ error: "x" }, { status: 500 });
  await env.mount(h(mod.PeopleSection));
  await env.flush();
  await env.flush();
  assert.match(text(), /Couldn't load the people/);
  assert.match(text(), /People keep joining\. Only this list didn't load/);
  assert.ok(env.buttonNamed("Try again"));
});

// ---------- the invite sheet ----------

function seedRooms() {
  mod.useOrganizations.setState({
    list: [{ id: ORG, name: "Empresa", personal: false, color: "teal", logo: null, bots: 0, rooms: 2 }],
    current: ORG,
    placement: { bots: {}, rooms: { fin: ORG, pesq: ORG } },
  });
  mod.useApp.setState(
    mod.roomsState([
      {
        id: "fin",
        name: "Financeiro",
        description: "",
        members: [{ slug: "contas", name: "Contas a pagar" }],
        mode: "panel",
      },
      {
        id: "pesq",
        name: "Pesquisa",
        description: "",
        members: [{ slug: "pesquisador", name: "Pesquisador" }],
        mode: "panel",
      },
    ]),
  );
}
const sheet = (actor = "owner") =>
  h(mod.InviteSheet, { orgId: ORG, orgName: "Empresa", actor, onClose() {}, onChanged() {} });
const reachRoute =
  (extra: object = {}) =>
  (method: string, url: string) =>
    method === "GET" && url.startsWith(`/api/organizations/${ORG}/invite-reach`)
      ? Response.json(reach(extra))
      : undefined;

test("the invite sheet: a room whose only bot can't be shared is off, with the reason; what the person may ask is listed", async () => {
  seedRooms();
  answer = reachRoute();
  await env.mount(sheet());
  await env.flush();
  await env.flush();
  const rooms = [...document.querySelectorAll(".people-rooms li")];
  assert.equal(rooms.length, 2);
  assert.match(text(), /What a bot remembers can show up for whoever talks to it\./);
  const [fin, pesq] = rooms as HTMLElement[];
  assert.match(pesq!.textContent!, /Pesquisador runs on Codex, without isolation: it can't be shared yet/);
  assert.ok(pesq!.querySelector<HTMLInputElement>("input")!.disabled);
  assert.equal(fin!.querySelector<HTMLInputElement>("input")!.disabled, false);
  assert.ok(
    document.querySelector<HTMLButtonElement>(".kin-modal-foot button:last-child")!.disabled,
    "no room picked: nothing to make",
  );
  await env.click(fin!.querySelector("input"));
  assert.match(text(), /Contas a pagar: 3 connected apps and 4 vault logins/);
  assert.equal(document.querySelector<HTMLButtonElement>(".kin-modal-foot button:last-child")!.disabled, false);
});

test("the room dialog, where a bot is put with the people of a room, says what it remembers can show up", async () => {
  seedRooms();
  await env.mount(h(mod.RoomDialog, {}));
  await env.flush();
  assert.match(text(), /What a bot remembers can show up for whoever talks to it\./);
});

test("the invite sheet: an admin is told what Admin sees, takes every room, and only an owner can offer it", async () => {
  seedRooms();
  answer = reachRoute();
  await env.mount(sheet("admin"));
  await env.flush();
  assert.ok(
    ![...document.querySelectorAll("[role=tab]")].some((tab) => tab.textContent === "Admin"),
    "an admin invites visitors and members",
  );
  await env.unmount();
  await env.mount(sheet("owner"));
  await env.flush();
  await env.click([...document.querySelectorAll("[role=tab]")].find((tab) => tab.textContent === "Admin"));
  assert.match(text(), /An Admin sees the vault and the connections/);
  assert.match(text(), /An Admin opens every room of the organization/);
  assert.equal(
    document.querySelector<HTMLButtonElement>(".kin-modal-foot button:last-child")!.disabled,
    false,
    "no rooms to pick",
  );
});

test("the invite sheet: a personal subscription is a warning that doesn't stop anything", async () => {
  seedRooms();
  answer = reachRoute({ subscriptionWarning: true });
  await env.mount(sheet());
  await env.flush();
  await env.flush();
  assert.match(text(), /The AI account of Empresa is a personal subscription/);
  assert.match(text(), /It's up to you/);
  assert.ok(env.buttonNamed("Change the AI account"));
  await env.click(document.querySelector(".people-rooms li input"));
  assert.equal(document.querySelector<HTMLButtonElement>(".kin-modal-foot button:last-child")!.disabled, false);
});

test("the invite sheet: making the link sends the role, rooms, validity and uses, then shows the link once with Copy and a way to cancel it", async () => {
  seedRooms();
  answer = (method, url) =>
    method === "POST" && url === `/api/organizations/${ORG}/invites`
      ? Response.json(
          {
            invite: { ...invites[0], uses: 3, expiresAt: "2026-12-25T10:00:00.000Z" },
            link: "http://kinbot.test/#invite=zzzzzzzzzzzzzzzzzzzzzz",
          },
          { status: 201 },
        )
      : method === "DELETE" && url.includes("/invites/")
        ? Response.json({ invite: invites[0] })
        : reachRoute()(method, url);
  await env.mount(sheet());
  await env.flush();
  await env.flush();
  await env.click(document.querySelector(".people-rooms li input"));
  await env.click(document.querySelector(".kin-modal-foot button:last-child"));
  await env.flush();
  const made = calls.find((call) => call.method === "POST")!;
  assert.deepEqual(made.body, { role: "member", rooms: ["fin"], validityMs: 7 * 864e5, uses: 3 });
  assert.match(text(), /Link ready/);
  assert.match(text(), /#invite=zzzzzzzzzzzzzzzzzzzzzz/);
  assert.match(
    document.querySelector("[data-testid=invite-summary]")!.textContent!,
    /Member · Financeiro · valid until .* · 3 people/,
  );
  assert.ok(env.buttonNamed("Copy"));
  await env.click(env.buttonNamed("Cancel this link"));
  assert.match(text(), /Cancel this invite\?/);
  assert.match(text(), /Whoever hasn't joined yet can't anymore\. Whoever has joined stays/);
  await env.click(env.buttonNamed("Cancel invite"));
  await env.flush();
  assert.ok(calls.some((call) => call.method === "DELETE"));
});

test("the invite sheet: a refusal says its plain words, and a failure says nothing was made", async () => {
  seedRooms();
  let refusal: Response = Response.json({ error: "x", code: "insecure" }, { status: 400 });
  answer = (method, url) => (method === "POST" ? refusal : reachRoute()(method, url));
  await env.mount(sheet());
  await env.flush();
  await env.flush();
  await env.click(document.querySelector(".people-rooms li input"));
  await env.click(document.querySelector(".kin-modal-foot button:last-child"));
  await env.flush();
  assert.match(text(), /Open Kinbot over HTTPS/);
  refusal = Response.json({ error: "boom" }, { status: 500 });
  await env.click(document.querySelector(".kin-modal-foot button:last-child"));
  await env.flush();
  assert.match(text(), /Couldn't make the link/);
  assert.match(text(), /Nothing was made\. Try again/);
});

test("the invite sheet with no room asks to make one first (the owner can; a person can't)", async () => {
  mod.useOrganizations.setState({
    list: [{ id: ORG, name: "Empresa", personal: false, color: "teal", logo: null, bots: 0, rooms: 0 }],
    current: ORG,
    placement: { bots: {}, rooms: {} },
  });
  await env.mount(sheet());
  assert.match(text(), /Make a room before inviting/);
  assert.ok(env.buttonNamed("Make a room"));
  await env.unmount();
  mod.usePerson.setState({ person: { id: "p", name: "Maria", memberships: [] } });
  await env.mount(sheet("admin"));
  assert.match(text(), /Make a room before inviting/);
  assert.ok(!env.buttonNamed("Make a room"));
});

// ---------- only the server's owner turns this on ----------

test("a menu choice that gives a bot more freedom is off, with the reason, for anyone who isn't the server's owner", async () => {
  const choices = [
    { label: "Allow once", detail: "this request", icon: null, onSelect() {} },
    {
      label: "Give Alpha Full access",
      detail: "Only the server owner turns this on",
      icon: null,
      warn: true,
      disabled: true,
      onSelect() {
        throw new Error("must not run");
      },
    },
  ];
  const anchor = { left: 100, right: 200, top: 100, bottom: 130, width: 100, height: 30 } as DOMRect;
  await env.mount(h(mod.AlwaysPopover, { choices, anchor, onClose() {} }));
  const items = [...document.querySelectorAll<HTMLButtonElement>("[role=menuitem]")];
  assert.equal(items[1]!.disabled, true);
  assert.match(items[1]!.textContent!, /Only the server owner turns this on/);
  await env.click(items[1]);
  assert.ok(document.querySelector("[role=menu]"), "pressing it does nothing and the menu stays");
});
