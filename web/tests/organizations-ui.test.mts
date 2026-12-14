// Organizations, stage 1 (#306): the app shows only the current organization's bots and rooms; the switcher lists them
// with what waits in each; making one checks its name; the one in view deleted elsewhere is said once; Settings ›
// Organization refuses to delete the first or a non-empty one and asks for the name; a room's picker greys out the
// other organizations' bots; search says what it found elsewhere. Never `assert.equal` on a DOM node.
import assert from "node:assert/strict";
import { after, afterEach, test } from "node:test";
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
  OrgSwitcher: unknown;
  NewOrganizationDialog: unknown;
  OrgDeletedNotice: unknown;
  OrgFirstSteps: unknown;
  OrgWhere: unknown;
  OtherOrgBots: unknown;
  OrgSearchMore: unknown;
  OrganizationSection: unknown;
  logoProblem: (file: File) => string | null;
  useOrganizations: Store;
  readOrganizations: () => Promise<boolean>;
  botsState: (bots: object[]) => object;
  roomsState: (rooms: object[]) => object;
  rescope: () => void;
  useApp: Store;
}>(
  "organizations-ui",
  (path) => `export {
               OrgSwitcher, NewOrganizationDialog, OrgDeletedNotice, OrgFirstSteps, OrgWhere, OtherOrgBots, OrgSearchMore, logoProblem,
             } from ${path("components/kinbot/Organizations.tsx")};
             export { OrganizationSection } from ${path("components/kinbot/OrganizationSettings.tsx")};
             export { useOrganizations, readOrganizations } from ${path("lib/kinbot/organizations.ts")};
             export { botsState, roomsState, rescope } from ${path("store/context.ts")};
             export { useApp } from ${path("store.ts")};`,
);
const { h, mod, window } = env;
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
  rooms: 0,
};
const bot = (slug: string, name: string) => ({
  slug,
  name,
  label: "",
  shape: "blob",
  color: "teal",
  projectId: `project-${slug}`,
  mainThreadId: `main-${slug}`,
  workspaceRoot: `/bots/${slug}`,
});
const placement = { bots: { atlas: PERSONAL.id, invoices: COMPANY.id }, rooms: { infra: PERSONAL.id } };

let requests: { method: string; url: string; body: any }[] = [];
let answer: (method: string, url: string, body: any) => Response | undefined = () => undefined;
const listed = (orgs: Org[], current: string) => Response.json({ organizations: orgs, current, placement });
globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
  const method = init.method ?? "GET";
  const body = typeof init.body === "string" ? JSON.parse(init.body) : undefined;
  requests.push({ method, url, body });
  return answer(method, url, body) ?? Response.json({});
}) as typeof fetch;

/** Two organizations, the person looking at `current`; Atlas and the room infra are Personal's, Invoices the Company's. */
function seed(current: string, orgs: Org[] = [PERSONAL, COMPANY]) {
  mod.useOrganizations.setState({
    list: orgs,
    current,
    placement,
    switching: false,
    deletedNotice: null,
    creating: false,
  });
  mod.useApp.setState({
    ...mod.botsState([bot("atlas", "Atlas"), bot("invoices", "Invoices")]),
    ...mod.roomsState([{ id: "infra", name: "infra", description: "", members: [], mode: "panel" }]),
  });
}

afterEach(async () => {
  await env.unmount();
  requests = [];
  answer = () => undefined;
  mod.useOrganizations.setState({ list: null, current: null, placement: { bots: {}, rooms: {} }, deletedNotice: null });
  mod.useApp.setState({ ...mod.botsState([]), ...mod.roomsState([]), threads: {}, tasks: [], dialog: null });
});

const text = () => document.body.textContent ?? "";
const file = (size: number, type: string) =>
  new window.File([new Uint8Array(size)], "logo", { type }) as unknown as File;
/** The dialog's own Delete, not the row's behind it. */
const confirm = () =>
  [...document.querySelectorAll<HTMLButtonElement>("[role=dialog] button")].find((b) => b.textContent === "Delete");

test("the app holds every bot and room, and shows the current organization's", () => {
  seed(PERSONAL.id);
  assert.deepEqual(Object.keys(mod.useApp.getState().bots), ["atlas"]);
  assert.deepEqual(Object.keys(mod.useApp.getState().allBots), ["atlas", "invoices"]);
  assert.deepEqual(Object.keys(mod.useApp.getState().rooms), ["infra"]);

  mod.useOrganizations.setState({ current: COMPANY.id });
  mod.rescope();
  assert.deepEqual(Object.keys(mod.useApp.getState().bots), ["invoices"]);
  assert.deepEqual(Object.keys(mod.useApp.getState().rooms), []);

  // A bot the list doesn't place yet was just made, in the organization in view.
  mod.useApp.setState(mod.botsState([bot("invoices", "Invoices"), bot("new-one", "New one")]));
  assert.deepEqual(Object.keys(mod.useApp.getState().bots), ["invoices", "new-one"]);

  // With one organization nothing is filtered.
  seed(PERSONAL.id, [PERSONAL]);
  assert.deepEqual(Object.keys(mod.useApp.getState().bots), ["atlas", "invoices"]);
});

test("the switcher names the organization, lists the others with what waits there, and switches", async () => {
  seed(PERSONAL.id);
  // Invoices (Company) asks for an approval.
  mod.useApp.setState({
    threads: { t1: { id: "t1", projectId: "project-invoices", pendingRuntimeRequest: { id: "r1" }, archivedAt: null } },
  });
  answer = (method, url) =>
    method === "PUT" && url === "/api/organizations/current"
      ? Response.json({ current: COMPANY.id })
      : url === "/api/organizations"
        ? listed([PERSONAL, COMPANY], COMPANY.id)
        : undefined;
  await env.mount(h(mod.OrgSwitcher));
  const trigger = document.querySelector(".org-trigger");
  assert.match(trigger?.getAttribute("aria-label") ?? "", /Personal/);
  assert.ok(document.querySelector(".org-trigger .org-dot"), "another organization has something waiting");
  await env.click(trigger);
  const items = [...document.querySelectorAll("[role=menuitemradio]")];
  assert.deepEqual(
    items.map((item) => [item.getAttribute("aria-checked"), item.querySelector(".org-item-copy")?.textContent]),
    [
      ["true", "Personal1 bot · 1 room"],
      ["false", "Company1 request waits for you"],
    ],
  );
  assert.ok(env.buttonNamed("New organization"));
  assert.ok(env.buttonNamed("Set up this organization"));
  await env.click(items[1]);
  assert.ok(
    requests.some((r) => r.method === "PUT" && r.url === "/api/organizations/current" && r.body?.id === COMPANY.id),
  );
  assert.equal(mod.useOrganizations.getState().current, COMPANY.id);
  assert.deepEqual(Object.keys(mod.useApp.getState().bots), ["invoices"]);
  assert.equal(document.querySelector("[role=menu]"), null, "the list closes");
});

test("with one organization the list holds it and the way to make the next", async () => {
  seed(PERSONAL.id, [PERSONAL]);
  await env.mount(h(mod.OrgSwitcher));
  await env.click(document.querySelector(".org-trigger"));
  assert.equal(document.querySelectorAll("[role=menuitemradio]").length, 1);
  assert.ok(env.buttonNamed("New organization"));
  assert.ok(!env.buttonNamed("Set up this organization"));
});

test("the organization in view deleted in another window is said once, and the app is back in the first", async () => {
  seed(COMPANY.id);
  answer = (_method, url) => (url === "/api/organizations" ? listed([PERSONAL], PERSONAL.id) : undefined);
  assert.equal(await mod.readOrganizations(), true);
  await env.mount(h(mod.OrgDeletedNotice));
  assert.match(text(), /The organization Company was deleted/);
  assert.match(text(), /You're back in Personal/);
  await env.click(env.buttonNamed("OK"));
  assert.doesNotMatch(text(), /was deleted/);
});

test("making an organization: the name is checked in place, a failure keeps it and offers Try again", async () => {
  seed(PERSONAL.id, [PERSONAL]);
  mod.useOrganizations.setState({ creating: true });
  await env.mount(h(mod.NewOrganizationDialog));
  const form = document.querySelector("form")!;
  const submit = () =>
    env.act(async () => {
      form.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  await submit();
  assert.match(text(), /Give the organization a name/);
  const name = document.querySelector<HTMLInputElement>(".org-form input.kf-input")!;
  await env.typeInto(name, "personal");
  await submit();
  assert.match(text(), /already an organization with this name/);
  assert.equal(name.getAttribute("aria-invalid"), "true");

  answer = (method) => (method === "POST" ? new Response("{}", { status: 503 }) : undefined);
  await env.typeInto(name, "Company");
  await env.click(document.querySelector("[role=radio][aria-label=Violet], input[aria-label=Violet]"));
  await submit();
  assert.match(text(), /Couldn't create the organization/);
  assert.ok(env.buttonNamed("Try again"));
  assert.deepEqual(requests.find((r) => r.method === "POST")?.body, { name: "Company", color: "violet" });
});

test("a logo is a PNG, JPG or SVG of at most 2 MB, said before it is sent", () => {
  assert.equal(mod.logoProblem(file(1024, "image/png")), null);
  assert.equal(mod.logoProblem(file(6 * 1024 * 1024, "image/png")), "The image is 6 MB. The maximum is 2 MB.");
  assert.equal(mod.logoProblem(file(1024, "image/gif")), "Use a PNG, JPG or SVG image.");
});

test("an empty new organization's Home is its first steps; bots and rooms say where they go", async () => {
  seed(COMPANY.id);
  mod.useApp.setState(mod.botsState([bot("atlas", "Atlas")]));
  await env.mount(h("div", null, h(mod.OrgFirstSteps), h(mod.OrgWhere)));
  assert.match(text(), /Company is ready/);
  assert.match(text(), /Connect this organization's AI account/);
  assert.ok(env.buttonNamed(/Create bot/)?.disabled, "the first bot waits for an AI account");
  assert.match(text(), /Nothing from Personal shows here/);
  assert.match(text(), /Goes in: Company/);
  assert.match(text(), /Can't be moved later/);
});

test("Settings › Organization: the first can't be deleted, a non-empty one says what is left, an empty one asks for its name", async () => {
  seed(PERSONAL.id);
  await env.mount(h(mod.OrganizationSection));
  await env.render(h(mod.OrganizationSection));
  assert.match(text(), /Personal is your main organization and can't be deleted/);
  assert.ok(env.buttonNamed("Delete")?.disabled);
  await env.unmount();

  seed(COMPANY.id);
  await env.mount(h(mod.OrganizationSection));
  assert.match(text(), /It still has 1 bot and no rooms\. Delete them first/);
  assert.ok(env.buttonNamed("Delete")?.disabled);
  await env.unmount();

  seed(COMPANY.id);
  mod.useApp.setState(mod.botsState([bot("atlas", "Atlas")])); // Company has nothing now
  answer = (method, url) =>
    method === "DELETE" && url === `/api/organizations/${COMPANY.id}`
      ? Response.json({ deleted: COMPANY.id, current: PERSONAL.id })
      : url === "/api/organizations"
        ? listed([PERSONAL], PERSONAL.id)
        : undefined;
  await env.mount(h(mod.OrganizationSection));
  assert.match(text(), /It's empty/);
  await env.click(env.buttonNamed("Delete"));
  assert.match(text(), /Delete the organization Company\?/);
  assert.ok(confirm()?.disabled, "nothing happens before the name is typed");
  await env.typeInto(document.querySelector("[role=dialog] input"), "Company");
  assert.ok(!confirm()?.disabled);
  await env.act(async () => {
    document
      .querySelector("[role=dialog] form")!
      .dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
    await new Promise((resolve) => setTimeout(resolve, 10));
  });
  assert.ok(requests.some((r) => r.method === "DELETE" && r.url === `/api/organizations/${COMPANY.id}`));
  assert.equal(mod.useOrganizations.getState().current, PERSONAL.id);
  assert.ok(!mod.useOrganizations.getState().deletedNotice, "this window deleted it: no notice");
});

test("a room's picker greys out the other organization's bots, and says why", async () => {
  seed(COMPANY.id);
  await env.mount(h("div", null, h(mod.OtherOrgBots)));
  const locked = document.querySelector(".org-bot-locked");
  assert.match(locked?.textContent ?? "", /Atlas/);
  assert.match(locked?.textContent ?? "", /Belongs to Personal\. This room only takes bots from Company/);
  assert.equal(locked?.getAttribute("aria-disabled"), "true");
});

test("search says how much it found in another organization, and All shows it", async () => {
  seed(COMPANY.id);
  let all = false;
  await env.mount(h(mod.OrgSearchMore, { needle: "atl", onAll: () => (all = true) }));
  assert.match(text(), /1 more result in Personal\. Choose All to see\./);
  await env.click(document.querySelector(".org-more"));
  assert.ok(all);
});
