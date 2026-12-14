// Organizations (#306): the current organization is this tab's. A reload, a deep link or another tab choosing one never
// moves the page; a switch the gateway refuses goes back and says so; a bot or room is made in this tab's organization;
// a deleted room stays deleted whichever organization is in view; the name typed in Settings › Organization is sent when
// the page is left, and only the last answer counts. Never `assert.equal` on a DOM node.
import assert from "node:assert/strict";
import { after, afterEach, before, test } from "node:test";
import { moduleEnv } from "./harness.mts";

type Store = { getState: () => Record<string, any>; setState: (patch: object) => void };
type Org = {
  id: string;
  name: string;
  personal: boolean;
  color: string;
  logo: string | null;
  bots: number;
  rooms: number;
};
const env = await moduleEnv<{
  OrganizationSection: unknown;
  useOrganizations: Store;
  loadOrganizations: () => Promise<void>;
  switchOrganization: (id: string) => Promise<boolean>;
  claimTabOrganization: () => Promise<void>;
  removeRoom: (id: string) => Promise<unknown>;
  botsState: (bots: object[]) => object;
  roomsState: (rooms: object[]) => object;
  rescope: () => void;
  useApp: Store;
}>(
  "organizations-tab",
  (path) => `export { OrganizationSection } from ${path("components/kinbot/OrganizationSettings.tsx")};
             export { useOrganizations, claimTabOrganization } from ${path("lib/kinbot/organizations.ts")};
             export { loadOrganizations, switchOrganization } from ${path("store/organizationsSlice.ts")};
             export { removeRoom } from ${path("store/roomsSlice.ts")};
             export { botsState, roomsState, rescope } from ${path("store/context.ts")};
             export { useApp } from ${path("store.ts")};`,
);
const { h, mod, window } = env;
before(() => Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: window.sessionStorage }));
after(() => env.close());

const PERSONAL: Org = {
  id: "org_000000000001",
  name: "Personal",
  personal: true,
  color: "teal",
  logo: null,
  bots: 1,
  rooms: 1,
};
const COMPANY: Org = {
  id: "org_000000000002",
  name: "Company",
  personal: false,
  color: "amber",
  logo: null,
  bots: 1,
  rooms: 1,
};
const placement = { bots: {}, rooms: { infra: PERSONAL.id, sales: COMPANY.id } };
const field = () => document.querySelector<HTMLInputElement>("input.org-input")!;
const room = (id: string) => ({ id, name: id, description: "", members: [], mode: "panel" });

let requests: { method: string; url: string; body: any }[] = [];
let answer: (method: string, url: string, body: any) => Response | Promise<Response> | undefined = () => undefined;
let server = { orgs: [PERSONAL, COMPANY], current: PERSONAL.id };
globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
  const method = init.method ?? "GET";
  const body = typeof init.body === "string" ? JSON.parse(init.body) : undefined;
  requests.push({ method, url, body });
  const answered = await answer(method, url, body);
  if (answered) return answered;
  if (url === "/api/organizations")
    return Response.json({ organizations: server.orgs, current: server.current, placement });
  if (method === "PUT" && url === "/api/organizations/current") return Response.json({ current: body.id });
  return Response.json({});
}) as typeof fetch;

afterEach(async () => {
  await env.unmount();
  requests = [];
  answer = () => undefined;
  server = { orgs: [PERSONAL, COMPANY], current: PERSONAL.id };
  window.sessionStorage.clear();
  mod.useOrganizations.setState({
    list: null,
    current: null,
    placement: { bots: {}, rooms: {} },
    deletedNotice: null,
    switching: false,
  });
  mod.useApp.setState({ ...mod.botsState([]), ...mod.roomsState([]), page: null, dialog: null, toast: null });
});

test("a reload in Settings stays in Settings, in the organization this tab was in", async () => {
  mod.useApp.setState({ page: "settings", dialog: "shortcuts" });
  await mod.loadOrganizations();
  assert.equal(mod.useApp.getState().page, "settings", "the first read doesn't go Home");
  assert.equal(mod.useApp.getState().dialog, "shortcuts", "nor closes a dialog");
  assert.equal(mod.useOrganizations.getState().current, PERSONAL.id, "a new tab starts in the gateway's");

  // The same tab reloaded while in Company: it comes back in Company, wherever the gateway is.
  window.sessionStorage.setItem("kinbot.organization", COMPANY.id);
  mod.useOrganizations.setState({ list: null, current: null });
  await mod.loadOrganizations();
  assert.equal(mod.useOrganizations.getState().current, COMPANY.id);
  assert.equal(mod.useApp.getState().page, "settings");
});

test("another tab choosing an organization refreshes the list here and moves nothing", async () => {
  mod.useApp.setState({ page: "room", ...mod.roomsState([room("infra"), room("sales")]) });
  await mod.loadOrganizations();
  assert.deepEqual(Object.keys(mod.useApp.getState().rooms), ["infra"]);

  server = { orgs: [PERSONAL, { ...COMPANY, name: "Company Inc" }], current: COMPANY.id };
  await mod.loadOrganizations(); // the `organizations` event
  assert.equal(mod.useOrganizations.getState().current, PERSONAL.id);
  assert.equal(mod.useApp.getState().page, "room");
  assert.deepEqual(Object.keys(mod.useApp.getState().rooms), ["infra"]);
  assert.equal(mod.useOrganizations.getState().list[1].name, "Company Inc", "the list is read again");

  // Only this tab's organization deleted elsewhere moves it: to the first one's Home, said once.
  window.sessionStorage.setItem("kinbot.organization", COMPANY.id);
  mod.useOrganizations.setState({ current: COMPANY.id });
  server = { orgs: [PERSONAL], current: PERSONAL.id };
  await mod.loadOrganizations();
  assert.equal(mod.useOrganizations.getState().current, PERSONAL.id);
  assert.equal(mod.useApp.getState().page, "home");
  assert.equal(mod.useOrganizations.getState().deletedNotice, "Company Inc");
  assert.equal(window.sessionStorage.getItem("kinbot.organization"), PERSONAL.id);
});

test("a switch the gateway refuses goes back to where the tab was, and says so", async () => {
  await mod.loadOrganizations();
  answer = (method, url) =>
    method === "PUT" && url === "/api/organizations/current"
      ? Response.json({ error: "gone" }, { status: 404 })
      : undefined;
  assert.equal(await mod.switchOrganization(COMPANY.id), false);
  assert.equal(mod.useOrganizations.getState().current, PERSONAL.id);
  assert.equal(mod.useOrganizations.getState().switching, false);
  assert.match(mod.useApp.getState().toast ?? "", /Couldn't open that organization/);
  assert.equal(window.sessionStorage.getItem("kinbot.organization"), PERSONAL.id);

  answer = () => undefined;
  assert.equal(await mod.switchOrganization(COMPANY.id), true);
  assert.equal(mod.useOrganizations.getState().current, COMPANY.id);
  assert.equal(window.sessionStorage.getItem("kinbot.organization"), COMPANY.id);
});

test("a bot or room is made in this tab's organization; with one organization nothing is said", async () => {
  await mod.loadOrganizations();
  mod.useOrganizations.setState({ current: COMPANY.id });
  await mod.claimTabOrganization();
  assert.deepEqual(
    requests.filter((r) => r.method === "PUT").map((r) => r.body),
    [{ id: COMPANY.id }],
  );
  requests = [];
  mod.useOrganizations.setState({ list: [PERSONAL], current: PERSONAL.id });
  await mod.claimTabOrganization();
  assert.deepEqual(requests, []);
});

test("a deleted room stays deleted when another organization comes into view", async () => {
  await mod.loadOrganizations();
  mod.useApp.setState(mod.roomsState([room("infra"), room("sales")]));
  mod.useOrganizations.setState({ current: COMPANY.id });
  mod.rescope();
  await mod.removeRoom("sales");
  assert.deepEqual(Object.keys(mod.useApp.getState().allRooms), ["infra"]);
  mod.useOrganizations.setState({ current: PERSONAL.id });
  mod.rescope();
  mod.useOrganizations.setState({ current: COMPANY.id });
  mod.rescope();
  assert.deepEqual(Object.keys(mod.useApp.getState().rooms), [], "rescope doesn't bring it back");
});

test("Settings › Organization sends the typed name when the page is left, and only the last answer counts", async () => {
  await mod.loadOrganizations();
  mod.useOrganizations.setState({ current: COMPANY.id });
  const patches = () => requests.filter((r) => r.method === "PATCH");
  await env.mount(h(mod.OrganizationSection));
  await env.typeInto(field(), "Company One");
  await env.unmount();
  assert.deepEqual(
    patches().map((r) => r.body),
    [{ name: "Company One" }],
    "leaving before the pause still saves",
  );

  // Two saves: the first answers last, and changes nothing.
  requests = [];
  let first: ((response: Response) => void) | undefined;
  answer = (method, _url, body) =>
    method !== "PATCH"
      ? undefined
      : body.name === "Slow"
        ? new Promise<Response>((resolve) => (first = resolve))
        : Response.json({ organization: { ...COMPANY, name: body.name } });
  await env.mount(h(mod.OrganizationSection));
  await env.typeInto(field(), "Slow");
  await env.act(async () => {
    field().dispatchEvent(new window.FocusEvent("focusout", { bubbles: true }));
    await env.flush();
  });
  await env.typeInto(field(), "Fast");
  await env.act(async () => {
    field().dispatchEvent(new window.FocusEvent("focusout", { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 10));
  });
  assert.equal(mod.useOrganizations.getState().list.find((org: Org) => org.id === COMPANY.id).name, "Fast");
  await env.act(async () => {
    first?.(Response.json({ organization: { ...COMPANY, name: "Slow" } }));
    await new Promise((resolve) => setTimeout(resolve, 10));
  });
  assert.deepEqual(
    patches().map((r) => r.body.name),
    ["Slow", "Fast"],
  );
  assert.equal(mod.useOrganizations.getState().list.find((org: Org) => org.id === COMPANY.id).name, "Fast");
});
