// Custom roles in the app (organizations stage 4, section 47): the words and the editor's rules with no React, Settings › Roles
// (the list, a new role from a ready-made one, a save over someone else's, deleting one in use), the role menu in People, and
// "your role changed" for the person who has it. Never `assert.equal` on a DOM node.
import assert from "node:assert/strict";
import { after, afterEach, test } from "node:test";
import { moduleEnv } from "./harness.mts";
import {
  COMING_SOON,
  draftFrom,
  draftReady,
  mergeDraft,
  permissionChanges,
  phrases,
  setOrg,
  setScope,
  setSwitch,
  summaryOf,
} from "../src/lib/kinbot/people/roles.ts";
import { builtInPermissions, noPermissions, parsePermissions } from "../../shared/permissions.mts";

const names = { rooms: { fin: "Financeiro", fech: "Fechamento" }, bots: { contas: "Contas a pagar" } };
const mine = builtInPermissions("admin");

test("a role in words, one phrase per thing, with the rooms and bots by name", () => {
  const junior = noPermissions();
  junior.rooms = { read: { only: ["fin", "fech"] }, post: { only: ["fin", "fech"] }, approve: null };
  junior.bots.private = { only: ["contas"] };
  junior.org.usage = true;
  assert.deepEqual(phrases(junior, names), [
    "read and talk in Financeiro and Fechamento",
    "talk alone with Contas a pagar",
    "see the team's use",
  ]);
  assert.equal(
    summaryOf({ builtIn: null, permissions: junior }, names),
    "Read and talk in Financeiro and Fechamento · talk alone with Contas a pagar · see the team's use",
  );
  assert.equal(
    summaryOf({ builtIn: "member", permissions: junior }, names),
    "Talks in the rooms given and alone with their bots",
  );
  assert.equal(summaryOf({ builtIn: null, permissions: noPermissions() }, names), "Can do nothing yet");
});

test("the editor's switches keep talking inside reading, limits with usage, and never give what the editor lacks", () => {
  let permissions = setSwitch(noPermissions(), "post", true, mine);
  assert.deepEqual([permissions.rooms.read, permissions.rooms.post], [{ only: [] }, { only: [] }]);
  permissions = setScope(permissions, "read", { only: ["fin", "fech"] });
  assert.deepEqual(permissions.rooms.post, { only: ["fin", "fech"] }, "talking follows reading");
  permissions = setScope(permissions, "post", { only: ["fin"] });
  permissions = setScope(permissions, "read", { only: ["fech"] });
  assert.deepEqual(permissions.rooms.post, { only: [] }, "what isn't read isn't talked in");
  assert.equal(draftReady({ name: "X", color: "teal", permissions }), false, "a switch with nothing picked");
  permissions = setSwitch(permissions, "read", false, mine);
  assert.deepEqual([permissions.rooms.read, permissions.rooms.post], [null, null]);
  permissions = setOrg(permissions, "usageLimits", true);
  assert.equal(permissions.org.usage, true);
  assert.equal(setOrg(permissions, "usage", false).org.usageLimits, false);
  // Copying: a member's rooms are picked anew; nothing beyond the one making it.
  const copy = draftFrom({ builtIn: "member" } as never, mine, "");
  assert.deepEqual(copy.permissions.rooms.read, { only: [] });
  assert.deepEqual(copy.permissions.bots.private, { only: [] });
  const owner = draftFrom({ builtIn: "owner", permissions: builtInPermissions("owner") } as never, mine, "");
  assert.equal(owner.permissions.org.manageAdmins, false);
  assert.equal(owner.permissions.org.deleteOrg, false);
  const narrow = noPermissions();
  narrow.rooms.read = { only: ["fin"] };
  const within = draftFrom({ builtIn: "admin", permissions: builtInPermissions("admin") } as never, narrow, "");
  assert.deepEqual(within.permissions.rooms.read, { only: ["fin"] });
  assert.equal(within.permissions.org.vault, false);
  assert.ok(parsePermissions({ ...within.permissions }).ok);
});

test("changes between two sets, and my unsaved changes kept over someone else's save", () => {
  const before = noPermissions();
  before.rooms.read = { only: ["fin", "fech"] };
  before.org.usage = true;
  const later = noPermissions();
  later.rooms.read = { only: ["fin"] };
  later.org.vault = true;
  assert.deepEqual(permissionChanges(before, later, names), {
    gained: ["use the vault"],
    lost: ["read Fechamento", "see the team's use"],
  });
  const base = { name: "A", color: "teal", permissions: before };
  const edited = { name: "A", color: "pink", permissions: setOrg(before, "log", true) };
  const theirs = { name: "B", color: "teal", permissions: later };
  const merged = mergeDraft(base, edited, theirs);
  assert.deepEqual([merged.name, merged.color], ["B", "pink"]);
  assert.deepEqual(merged.permissions.rooms.read, { only: ["fin"] });
  assert.deepEqual(
    [merged.permissions.org.log, merged.permissions.org.vault, merged.permissions.org.usage],
    [true, true, false],
  );
});

test("deleting bots is a switch of its own, inside managing them: on with the bots managed, and down with them", () => {
  let permissions = setSwitch(noPermissions(), "delete", true, mine);
  assert.deepEqual([permissions.bots.manage, permissions.bots.delete], [{ only: [] }, { only: [] }]);
  permissions = setScope(permissions, "manage", { only: ["contas", "notas"] });
  assert.deepEqual(permissions.bots.delete, { only: ["contas", "notas"] }, "the same as managed follows it");
  permissions = setScope(permissions, "delete", { only: ["contas"] });
  permissions = setScope(permissions, "manage", { only: ["notas"] });
  assert.deepEqual(permissions.bots.delete, { only: [] }, "what isn't managed isn't deleted");
  permissions = setScope(permissions, "delete", { only: ["contas"] });
  assert.deepEqual(permissions.bots.delete, { only: [] });
  permissions = setScope(setScope(permissions, "manage", { only: ["contas"] }), "delete", { only: ["contas"] });
  assert.deepEqual(phrases(permissions, names), ["manage Contas a pagar", "delete Contas a pagar"]);
  assert.ok(parsePermissions(permissions).ok);
  // Managing alone deletes nothing, and a ready-made Member gives no delete to copy.
  assert.equal(setSwitch(noPermissions(), "manage", true, mine).bots.delete, null);
  assert.equal(draftFrom({ builtIn: "member" } as never, mine, "").permissions.bots.delete, null);
});

type Store = { getState: () => Record<string, any>; setState: (patch: object) => void };
const env = await moduleEnv<{
  RolesSection: unknown;
  RoleChanged: unknown;
  Skipped: unknown;
  setLocale: (locale: string) => void;
  PeopleSection: unknown;
  roomsState: (rooms: object[]) => object;
  COMING_SOON: Set<string>;
  useApp: Store;
  useOrganizations: Store;
  usePerson: Store;
}>(
  "roles-screens",
  (path) => `export { RolesSection } from ${path("components/kinbot/people/RolesSettings.tsx")};
             export { RoleChanged } from ${path("components/kinbot/people/RoleChanged.tsx")};
             export { Skipped } from ${path("components/kinbot/people/PersonRoom.tsx")};
             export { setLocale } from ${path("lib/i18n.ts")};
             export { PeopleSection } from ${path("components/kinbot/people/PeopleSettings.tsx")};
             export { COMING_SOON } from ${path("lib/kinbot/people/roles.ts")};
             export { roomsState } from ${path("store/context.ts")};
             export { useApp } from ${path("store.ts")};
             export { useOrganizations } from ${path("lib/kinbot/organizations.ts")};
             export { usePerson } from ${path("lib/kinbot/people/personStore.ts")};`,
);
const { h, mod, window } = env;
after(() => env.close());

const ORG = "org_aaaaaaaaaaaa";
const JUNIOR = "0b0b0b0b-0000-4000-8000-000000000001";
const junior = noPermissions();
junior.rooms = { read: { only: ["fin"] }, post: { only: ["fin"] }, approve: null };

const role = (over: object) => ({
  orgId: ORG,
  color: "teal",
  people: 0,
  invites: 0,
  editable: false,
  assignable: true,
  version: 0,
  ...over,
});
const builtIn = (name: "visitor" | "member" | "admin" | "owner", over: object = {}) =>
  role({ id: name, name, builtIn: name, permissions: builtInPermissions(name), ...over });
const custom = (over: object = {}) =>
  role({
    id: JUNIOR,
    name: "Financeiro júnior",
    builtIn: null,
    permissions: junior,
    people: 2,
    editable: true,
    version: 1,
    ...over,
  });
const rolesView = (
  list: object[] = [custom(), builtIn("visitor"), builtIn("member"), builtIn("admin"), builtIn("owner")],
) => ({
  roles: list,
  rooms: [{ id: "fin", name: "Financeiro" }],
  bots: [{ slug: "contas", name: "Contas a pagar" }],
  mine: builtInPermissions("owner"),
});
const person = (id: string, name: string, roleId: string) => ({
  id,
  name,
  email: `${id}@empresa.test`,
  color: null,
  role: "visitor",
  roleId,
  rooms: ["fin"],
  everyRoom: false,
  serverOwner: false,
  you: false,
  twoSteps: false,
  joinedAt: null,
});

let calls: { method: string; url: string; body?: any }[] = [];
let answer: (method: string, url: string, body: any) => Response | undefined = () => undefined;
globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
  const method = init.method ?? "GET";
  const body = typeof init.body === "string" ? JSON.parse(init.body) : undefined;
  calls.push({ method, url, body });
  return answer(method, url, body) ?? Response.json({ error: "not found", code: "not-found" }, { status: 404 });
}) as typeof fetch;
const routes = (extra: (method: string, url: string, body: any) => Response | undefined = () => undefined) => {
  answer = (method, url, body) =>
    extra(method, url, body) ??
    (method === "GET" && url === `/api/organizations/${ORG}/roles`
      ? Response.json(rolesView())
      : method === "GET" && url === `/api/organizations/${ORG}/people`
        ? Response.json({ people: [person("ana", "Ana Beatriz", JUNIOR), person("caio", "Caio", "member")] })
        : method === "GET" && url === `/api/organizations/${ORG}/invites`
          ? Response.json({ invites: [] })
          : undefined);
};
const seed = () => {
  mod.useOrganizations.setState({
    list: [{ id: ORG, name: "Empresa", personal: false, color: "teal", logo: null, bots: 0, rooms: 1 }],
    current: ORG,
    placement: { bots: {}, rooms: { fin: ORG } },
  });
  mod.useApp.setState(mod.roomsState([{ id: "fin", name: "Financeiro", description: "", members: [], mode: "panel" }]));
};
const text = () => document.body.textContent ?? "";
const switchOf = (label: string) =>
  document.querySelector<HTMLButtonElement>(`button[role=switch][aria-label="${label}"]`)!;
const settle = async () => {
  await env.flush();
  await env.flush();
};

afterEach(async () => {
  await env.unmount();
  calls = [];
  answer = () => undefined;
  window.localStorage.clear();
  mod.useApp.setState({ ...mod.roomsState([]), dialog: null, toast: null });
  mod.usePerson.setState({ person: null, access: null });
  mod.useOrganizations.setState({ list: null, current: null, placement: { bots: {}, rooms: {} } });
});

test("Roles: the organization's own and the ready-made ones in words, with how many have each; a new one from Member", async () => {
  seed();
  routes((method, url) =>
    method === "POST" && url === `/api/organizations/${ORG}/roles`
      ? Response.json({ role: custom() }, { status: 201 })
      : undefined,
  );
  await env.mount(h(mod.RolesSection));
  await settle();
  assert.match(text(), /Made by you/);
  assert.match(text(), /Financeiro júnior.*Read and talk in Financeiro.*2 people/);
  assert.match(text(), /Ready-made/);
  assert.match(text(), /No role gets full access/);
  await env.click(env.buttonNamed("New role"));
  assert.match(text(), /Start from which role\?/);
  await env.click(
    [...document.querySelectorAll<HTMLButtonElement>("[role=dialog] button.kf-row")].find((b) =>
      b.textContent!.startsWith("Member"),
    ),
  );
  await settle();
  const name = document.querySelector<HTMLInputElement>(".role-name-input")!;
  await env.typeInto(name, "Contador");
  assert.match(text(), /Pick the rooms or bots of each switch that is on/);
  assert.ok(env.buttonNamed("Save role").disabled);
  // Pick the room for reading: talking follows it.
  await env.click(
    [...document.querySelectorAll<HTMLButtonElement>("button.role-scope")].find((b) =>
      b.getAttribute("aria-label")!.includes("Read the rooms"),
    ),
  );
  await env.click(document.querySelector<HTMLInputElement>(".role-scope-list input")!);
  await env.click(document.querySelector<HTMLButtonElement>('button[role=switch][aria-label="Talk alone"]')!);
  assert.equal(env.buttonNamed("Save role").disabled, false);
  assert.match(text(), /Who has this role can:read and talk in Financeiro/);
  await env.click(env.buttonNamed("Save role"));
  await settle();
  const sent = calls.find((call) => call.method === "POST")!;
  assert.deepEqual(sent.body.permissions.rooms, { read: { only: ["fin"] }, post: { only: ["fin"] }, approve: null });
  assert.equal(sent.body.name, "Contador");
});

test("what has no screen yet says Coming soon, is not turned on nor copied, and can still be turned off", async () => {
  const copy = draftFrom({ builtIn: "admin", permissions: builtInPermissions("admin") } as never, mine, "").permissions;
  assert.deepEqual([copy.bots.manage, copy.bots.delete], [null, null]);
  assert.deepEqual(
    [copy.org.vault, copy.org.connectors, copy.org.routines, copy.org.settings],
    [false, false, true, false],
  );
  assert.deepEqual([copy.org.people, copy.org.log, copy.org.usage], [true, true, true], "what has a screen is copied");
  assert.equal(COMING_SOON.size, 5);

  seed();
  const had = structuredClone(junior);
  had.org.vault = true;
  routes((method, url) =>
    method === "GET" && url.endsWith("/roles")
      ? Response.json(rolesView([custom({ permissions: had }), builtIn("admin")]))
      : undefined,
  );
  await env.mount(h(mod.RolesSection));
  await settle();
  await env.click(
    [...document.querySelectorAll<HTMLButtonElement>("button.kf-row")].find((b) => b.textContent!.includes("júnior"))!,
  );
  assert.equal(text().match(/Coming soon/g)?.length, 5);
  for (const label of ["Manage bots", "Delete bots", "Connectors and apps"])
    assert.equal(switchOf(label).disabled, true, label);
  assert.equal(switchOf("See the log").disabled, false);
  assert.equal(switchOf("Vault").disabled, false, "a role that has it can lose it");
  await env.click(switchOf("Vault"));
  assert.equal(switchOf("Vault").disabled, true);
});

test("the editor's Bots group has Delete bots, which starts as the bots managed and is sent with the role", async (t) => {
  // As it will be once managing bots has a screen in the person's app.
  const soon = [...mod.COMING_SOON];
  mod.COMING_SOON.clear();
  t.after(() => soon.forEach((key) => mod.COMING_SOON.add(key)));
  seed();
  routes((method) => (method === "PATCH" ? Response.json({ role: custom() }) : undefined));
  await env.mount(h(mod.RolesSection));
  await settle();
  await env.click(
    [...document.querySelectorAll<HTMLButtonElement>("button.kf-row")].find((b) => b.textContent!.includes("júnior"))!,
  );
  const toggle = (label: string) =>
    env.click(document.querySelector<HTMLButtonElement>(`button[role=switch][aria-label="${label}"]`)!);
  assert.equal(document.querySelector('button[role=switch][aria-label="Delete bots"]') !== null, true);
  assert.match(text(), /What a bot remembers can show up for whoever talks to it\./);
  await toggle("Manage bots");
  await env.click(
    [...document.querySelectorAll<HTMLButtonElement>("button.role-scope")].find((b) =>
      b.getAttribute("aria-label")!.includes("Manage bots"),
    ),
  );
  await env.click(document.querySelector<HTMLInputElement>(".role-scope-list input")!);
  await toggle("Delete bots");
  const scope = [...document.querySelectorAll<HTMLButtonElement>("button.role-scope")].find((b) =>
    b.getAttribute("aria-label")!.includes("Delete bots"),
  )!;
  assert.match(scope.textContent!, /Same as managed/);
  assert.match(text(), /manage Contas a pagar · delete Contas a pagar/);
  await env.click(env.buttonNamed("Save role"));
  await settle();
  const sent = calls.find((call) => call.method === "PATCH")!;
  assert.deepEqual(sent.body.permissions.bots, {
    private: null,
    manage: { only: ["contas"] },
    delete: { only: ["contas"] },
  });
});

test("a save over someone else's says who saved first, shows what changed and keeps my changes", async () => {
  seed();
  const theirs = custom({ version: 2, permissions: { ...junior, org: { ...junior.org, vault: true } } });
  let saves = 0;
  routes((method) =>
    method === "PATCH"
      ? ++saves === 1
        ? Response.json({ error: "x", code: "role-changed", by: "Maria Fernanda", role: theirs }, { status: 409 })
        : Response.json({ role: theirs })
      : undefined,
  );
  await env.mount(h(mod.RolesSection));
  await settle();
  await env.click(
    [...document.querySelectorAll<HTMLButtonElement>("button.kf-row")].find((b) => b.textContent!.includes("júnior"))!,
  );
  await env.click(document.querySelector<HTMLButtonElement>('button[role=switch][aria-label="See the log"]')!);
  await env.click(env.buttonNamed("Save role"));
  await settle();
  assert.match(text(), /Maria Fernanda changed this role just now/);
  assert.ok(env.buttonNamed("Save role").disabled, "not before looking");
  await env.click(env.buttonNamed("See changes"));
  assert.match(text(), /Now it also allows: use the vault/);
  await env.click(env.buttonNamed("Save role"));
  await settle();
  const again = calls.filter((call) => call.method === "PATCH")[1]!;
  assert.equal(again.body.version, 2);
  assert.deepEqual([again.body.permissions.org.vault, again.body.permissions.org.log], [true, true]);
});

test("deleting a role in use names who has it and sends the role they get", async () => {
  seed();
  routes((method) => (method === "DELETE" ? Response.json({ ok: true, moved: 1, invites: 0 }) : undefined));
  await env.mount(h(mod.RolesSection));
  await settle();
  await env.click(
    [...document.querySelectorAll<HTMLButtonElement>("button.kf-row")].find((b) => b.textContent!.includes("júnior"))!,
  );
  await env.click(env.buttonNamed("Delete role"));
  await settle();
  assert.match(text(), /2 people have this role: Ana Beatriz/);
  await env.click(env.buttonNamed("Delete and move 2 people"));
  await settle();
  assert.deepEqual(calls.find((call) => call.method === "DELETE")!.body, { replacement: "member" });
});

test("People: the role menu lists the custom ones first, then the ready-made ones, and sends the role's id", async () => {
  seed();
  routes((method) => (method === "PATCH" ? Response.json({ person: person("caio", "Caio", JUNIOR) }) : undefined));
  await env.mount(h(mod.PeopleSection));
  await settle();
  const row = [...document.querySelectorAll(".people-row")].find((each) => each.textContent!.includes("Caio"))!;
  await env.click(row.querySelector<HTMLButtonElement>("[role=combobox]")!);
  const options = [...document.querySelectorAll("[role=listbox] > *")].map((each) => each.textContent!);
  assert.equal(options[0], "Made by you");
  assert.match(options[1]!, /^Financeiro júnior/);
  assert.equal(options[2], "Ready-made");
  assert.match(options[3]!, /^Visitor/);
  await env.click(document.querySelector<HTMLElement>(`[role=option][data-value="${JUNIOR}"]`)!);
  await settle();
  assert.deepEqual(calls.find((call) => call.method === "PATCH")!.body, { roleId: JUNIOR });
});

/** A pending link to Financeiro, as the list says it. */
const link = (id: string, manageable: boolean) => ({
  id,
  role: "member",
  roleId: "member",
  rooms: ["fin"],
  everyRoom: false,
  createdBy: "Ana",
  createdAt: "2026-12-01T00:00:00.000Z",
  expiresAt: "2099-12-01T00:00:00.000Z",
  validityMs: 86_400_000,
  uses: 1,
  usesLeft: 1,
  state: "pending",
  manageable,
});
const personRow = (name: string) =>
  [...document.querySelectorAll(".people-row")].find((each) => each.textContent!.includes(name))!;

test("People: someone the one looking can't manage, and a link above them, offer no menu and no action", async () => {
  seed();
  routes((method, url) =>
    method === "GET" && url === `/api/organizations/${ORG}/people`
      ? Response.json({
          people: [
            { ...person("ana", "Ana Beatriz", "member"), manageable: false },
            { ...person("caio", "Caio", "member"), manageable: true },
          ],
        })
      : method === "GET" && url === `/api/organizations/${ORG}/invites`
        ? Response.json({ invites: [link("i-above", false), link("i-mine", true)] })
        : undefined,
  );
  await env.mount(h(mod.PeopleSection));
  await settle();
  assert.equal(personRow("Ana Beatriz").querySelector("[role=combobox]") === null, true, "no role menu");
  assert.equal(personRow("Ana Beatriz").querySelector(".people-more-btn") === null, true, "no remove or password link");
  assert.equal(personRow("Caio").querySelector("[role=combobox]") !== null, true);
  const invites = [...document.querySelectorAll(".people-invite-row")];
  assert.deepEqual(
    invites.map((each) => each.querySelector(".people-row-actions") !== null),
    [false, true],
  );
});

test("a role that reaches rooms the one looking doesn't is read-only and says some of it isn't shown", async () => {
  seed();
  routes((method, url) =>
    method === "GET" && url === `/api/organizations/${ORG}/roles`
      ? Response.json(rolesView([custom({ editable: false, partial: true }), builtIn("member")]))
      : undefined,
  );
  await env.mount(h(mod.RolesSection));
  await settle();
  await env.click(
    [...document.querySelectorAll<HTMLButtonElement>("button.kf-row")].find((b) => b.textContent!.includes("júnior"))!,
  );
  assert.match(text(), /only someone with more can change it\. It also reaches rooms or bots you don't/);
  assert.equal(document.querySelector(".role-name-input") === null, true, "nothing to save over it");
});

/** A person with the custom role, as the session says them. */
const personSession = (over: object) => ({
  person: {
    id: "p1",
    name: "Bia",
    email: "b@x",
    color: null,
    role: "person",
    memberships: [
      {
        orgId: ORG,
        name: "Empresa",
        color: "teal",
        logo: null,
        role: "visitor",
        roleId: JUNIOR,
        roleName: "Financeiro júnior",
        permissions: junior,
        roomIds: ["fin"],
        owner: null,
        invitedBy: null,
        ...over,
      },
    ],
  },
  access: null,
});
test("a person is told once what changed in their role, and not of a room given to a ready-made member", async () => {
  seed();
  mod.usePerson.setState(personSession({}));
  await env.mount(h(mod.RoleChanged));
  await settle();
  assert.doesNotMatch(text(), /Your role changed/, "the first look only remembers");
  const lost = noPermissions();
  lost.org.usage = true;
  await env.act(async () => mod.usePerson.setState(personSession({ permissions: lost, roomIds: [] })));
  await settle();
  assert.match(text(), /Your role changed: Financeiro júnior/);
  assert.match(text(), /Now you can: see the team's use\./);
  assert.match(text(), /You can no longer: read and talk in Financeiro\./);
  await env.click(env.buttonNamed("Got it"));
  assert.doesNotMatch(text(), /Your role changed/);
  // A built-in member given another room is not a change of role.
  const member = (roomIds: string[]) =>
    personSession({
      role: "member",
      roleId: "member",
      roleName: undefined,
      permissions: builtInPermissions("member", roomIds),
      roomIds,
    });
  await env.act(async () => mod.usePerson.setState(member(["fin"])));
  await settle();
  await env.click(env.buttonNamed("Got it"));
  await env.act(async () => mod.usePerson.setState(member(["fin", "rel"])));
  await settle();
  assert.doesNotMatch(text(), /Your role changed/);
});

const skippedLines = () => [...document.querySelectorAll('[data-testid="skipped"] li')].map((line) => line.textContent);
test("a message whose writer lost the room while it waited says so, and no other reason reads that way", async () => {
  const bots = [
    { name: "Fin", reasons: ["no-access"] },
    { name: "Cdx", reasons: ["codex"] },
  ];
  await env.mount(h(mod.Skipped as never, { bots }));
  assert.deepEqual(skippedLines(), [
    "Fin didn't get this message: whoever wrote it can't write in this room any more",
    "Cdx doesn't answer guests: it runs on Codex",
  ]);
  mod.setLocale("pt-BR");
  try {
    await env.render(h(mod.Skipped as never, { bots: [...bots] }));
    assert.equal(skippedLines()[0], "Fin não recebeu esta mensagem: quem a escreveu não pode mais escrever nesta sala");
  } finally {
    mod.setLocale("en");
  }
});
