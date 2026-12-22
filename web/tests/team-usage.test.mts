// Team usage and limits in the app (organizations stage 3, boards "46 · Configurações · Uso da equipe" and "46 · Aprovações, uso e ajustes
// · estados"): what a line looks like at each standing, the month of an organization with its limits in the unit the person counts
// in, an admin setting and raising a limit, what a member is shown of their own use, and the five-second Undo of a dismissal.
import assert from "node:assert/strict";
import { after, afterEach, test } from "node:test";
import { moduleEnv } from "./harness.mts";

type Store = { getState: () => Record<string, any>; setState: (patch: object) => void };
const env = await moduleEnv<{
  TeamUsageSection: unknown;
  OwnUsage: unknown;
  useOrganizations: Store;
  usePerson: Store;
  useApp: Store;
  roomsState: (rooms: object[]) => object;
  team: Record<string, any>;
  createUndoQueue: (options: Record<string, unknown>) => any;
  commitDismissal: (need: { id: string; at: string }, leaving?: boolean) => Promise<boolean>;
  setSpendDisplay: (display: object | null) => void;
}>(
  "team-usage",
  (path) => `export { TeamUsageSection, OwnUsage } from ${path("components/kinbot/people/TeamUsage.tsx")};
             export * as team from ${path("lib/kinbot/people/teamUsage.ts")};
             export { createUndoQueue } from ${path("lib/kinbot/people/undoQueue.ts")};
             export { commitDismissal } from ${path("lib/kinbot/people/needDismiss.ts")};
             export { setSpendDisplay } from ${path("lib/kinbot/spend.ts")};
             export { useApp } from ${path("store.ts")};
             export { roomsState } from ${path("store/context.ts")};
             export { useOrganizations } from ${path("lib/kinbot/organizations.ts")};
             export { usePerson } from ${path("lib/kinbot/people/personStore.ts")};`,
);
const { h, mod, window } = env;
after(() => env.close());

const ORG = "org_aaaaaaaaaaaa";
let calls: { method: string; url: string; body?: any }[] = [];
let answer: (method: string, url: string, body: any) => Response | undefined = () => undefined;
const routed = (async (url: string, init: RequestInit = {}) => {
  const method = init.method ?? "GET";
  const body = typeof init.body === "string" ? JSON.parse(init.body) : undefined;
  calls.push({ method, url, body });
  return answer(method, url, body) ?? Response.json({ error: "not found", code: "not-found" }, { status: 404 });
}) as typeof fetch;
globalThis.fetch = routed;

afterEach(async () => {
  await env.unmount();
  globalThis.fetch = routed;
  calls = [];
  answer = () => undefined;
  mod.setSpendDisplay(null);
  mod.useApp.setState({ ...mod.roomsState([]), dialog: null, toast: null });
  mod.useOrganizations.setState({ list: null, current: null, placement: { bots: {}, rooms: {} } });
  mod.usePerson.setState({ person: null, access: null });
  window.happyDOM.setURL("http://team-usage.test/");
});
const text = () => document.body.textContent ?? "";

const line = (over: object = {}) => ({
  usd: 0,
  tokens: 0,
  unpricedTokens: 0,
  limitUsd: null,
  ratio: null,
  state: "none",
  estimate: false,
  ...over,
});
const limited = (usd: number, limitUsd: number, over: object = {}) => {
  const ratio = usd / limitUsd;
  return line({
    usd,
    tokens: usd * 1000,
    limitUsd,
    ratio,
    state: ratio >= 1 ? "limit" : ratio >= 0.8 ? "warn" : "ok",
    ...over,
  });
};
const view = (over: object = {}) => ({
  orgId: ORG,
  month: "2026-12",
  months: ["2026-12", "2026-11"],
  current: true,
  zone: "UTC",
  resetsAt: "2027-01-01T00:00:00.000Z",
  warnAt: 0.8,
  display: { unit: "usd", usdBrl: 5, planUsd: null },
  limitsUnknown: false,
  org: limited(30, 100),
  other: { usd: 2, tokens: 2000, unpricedTokens: 0, estimate: false },
  rooms: [
    { roomId: "fin", name: "Financeiro", ...limited(20, 25) },
    { roomId: "ops", name: "Operações", ...line({ usd: 8, tokens: 8000, state: "ok" }) },
  ],
  people: [
    { personId: "p-ana", name: "Ana Beatriz", role: "member", removed: false, ...limited(12, 12) },
    { personId: "p-bia", name: "Bia", role: "admin", removed: false, ...line({ usd: 4, tokens: 4000, state: "ok" }) },
    { personId: "p-gone", name: "Caio", role: null, removed: true, ...line({ usd: 1, tokens: 1000, state: "ok" }) },
  ],
  ...over,
});
function seedOwner() {
  mod.useOrganizations.setState({
    list: [{ id: ORG, name: "Empresa", personal: false, color: "teal", logo: null, bots: 0, rooms: 2 }],
    current: ORG,
    placement: { bots: {}, rooms: { fin: ORG, ops: ORG } },
  });
}
const usageRoute =
  (body: () => object = () => view()) =>
  (method: string, url: string): Response | undefined =>
    method === "GET" && url.startsWith(`/api/organizations/${ORG}/usage`) ? Response.json(body()) : undefined;
const row = (id: string) => document.querySelector(`[data-testid="${id}"]`) as HTMLElement;

// ---------- the model ----------

test("a line's tone, its bar and its figures: amber near the limit, red at it, the share of the biggest line without one", () => {
  const { team } = mod;
  assert.deepEqual(
    ["none", "ok", "warn", "limit"].map((state) => team.toneOf(state)),
    ["neutral", "ok", "warn", "danger"],
  );
  assert.deepEqual(
    ["none", "ok", "warn", "limit"].map((state) => team.meterTone(state)),
    [undefined, undefined, "warn", "danger"],
  );
  assert.equal(team.barPercent({ usd: 20, ratio: 0.8 }, 100), 80);
  assert.equal(team.barPercent({ usd: 20, ratio: 3 }, 100), 100, "a long overrun still fills it, no more");
  assert.equal(team.barPercent({ usd: 5, ratio: null }, 20), 25, "without a limit, the share of the biggest line");
  assert.equal(team.barPercent({ usd: 0, ratio: null }, 0), 0);
  assert.equal(team.percentOf({ ratio: 0.804 }), 80);
  assert.equal(team.percentOf({ ratio: null }), null);
  assert.equal(team.peakOf([{ usd: 2 }, { usd: 9 }, { usd: 4 }]), 9);
});

test("Raise starts above the limit, and above what was spent", () => {
  const { team } = mod;
  assert.equal(team.raisedLimit(10, 10), 15);
  assert.equal(team.raisedLimit(40, 40), 60);
  assert.equal(team.raisedLimit(10, 40), 50, "never less than a quarter above what was spent");
  assert.equal(team.raisedLimit(500, 500), 750);
  assert.ok(team.raisedLimit(1, 1) > 1);
});

test("a limit is written in the unit the person counts in: dollars, reais at the quote, or a share of the plans", () => {
  const { team } = mod;
  mod.setSpendDisplay({ unit: "usd", usdBrl: 5, planUsd: null });
  assert.equal(team.limitText(50), "$50.00");
  assert.equal(team.limitField(50), "50");
  assert.equal(team.limitField(null), "");
  mod.setSpendDisplay({ unit: "brl", usdBrl: 5, planUsd: null });
  assert.match(team.limitText(50), /R\$\s?250\.00/);
  assert.equal(team.limitField(50), "250");
  assert.equal(team.unitHint(), "teamUsage.editor.brl");
  mod.setSpendDisplay({ unit: "percent", usdBrl: 5, planUsd: 200 });
  assert.equal(team.limitText(50), "25%");
  assert.equal(team.unitHint(), "teamUsage.editor.percent");
});

test("a month reads as its name, and the day it starts over in the install's zone", () => {
  const { team } = mod;
  assert.equal(team.monthLabel("2026-12"), "December 2026");
  assert.equal(team.resetDay("2027-01-01T00:00:00.000Z", "UTC"), "January 1");
  // The install's zone, not the browser's: 03:00 UTC is still the 31st in Sao Paulo.
  assert.equal(team.resetDay("2027-01-01T01:00:00.000Z", "America/Sao_Paulo"), "December 31");
});

test("only a 429 spend-limit with a reason is a limit; and it holds until the month turns", () => {
  const { team } = mod;
  const refusal = Object.assign(new Error("x"), {
    code: "spend-limit",
    reason: "room-limit",
    resetsAt: "2027-01-01T00:00:00.000Z",
  });
  assert.deepEqual(team.limitHitOf(refusal), { reason: "room-limit", resetsAt: "2027-01-01T00:00:00.000Z" });
  assert.equal(team.limitHitOf(Object.assign(new Error("x"), { code: "spend-limit", reason: "galaxy" })), null);
  assert.equal(team.limitHitOf(Object.assign(new Error("x"), { code: "busy" })), null);
  assert.equal(team.limitHitOf(null), null);
  const hit = team.limitHitOf(refusal);
  assert.equal(team.hitHolds(hit, Date.parse("2026-12-20T00:00:00Z")), true);
  assert.equal(team.hitHolds(hit, Date.parse("2027-01-01T00:00:01Z")), false);
  assert.equal(team.isLimitReason("org-limit"), true);
  assert.equal(team.isLimitReason("codex"), false);
});

test("a person's own line says what stops them, in whose words, and warns before", () => {
  const { team } = mod;
  assert.deepEqual(team.ownNote({ blockedBy: "person-limit", state: "limit" }), {
    tone: "danger",
    key: "teamUsage.own.person",
  });
  assert.deepEqual(team.ownNote({ blockedBy: "org-limit", state: "ok" }), { tone: "danger", key: "teamUsage.own.org" });
  assert.deepEqual(team.ownNote({ blockedBy: null, state: "warn" }), { tone: "warn", key: "teamUsage.own.near" });
  assert.deepEqual(team.ownNote({ blockedBy: null, state: "ok" }), { tone: "ok", key: null });
});

// ---------- the five seconds ----------

test("a dismissal is sent when its time passes; Undo in that time sends nothing; leaving sends what waits", async () => {
  const timers: { run: () => void; ms: number; live: boolean }[] = [];
  const sent: string[] = [];
  const queue = mod.createUndoQueue({
    delayMs: 6000,
    commit: async (item: { id: string }) => (sent.push(item.id), true),
    after: (run: () => void, ms: number) => timers.push({ run, ms, live: true }) - 1,
    cancel: (handle: number) => void (timers[handle]!.live = false),
  });
  queue.start({ id: "a" });
  queue.start({ id: "b" });
  queue.start({ id: "a" }); // the same again changes nothing
  assert.deepEqual(
    queue.waiting().map((one: { id: string }) => one.id),
    ["a", "b"],
  );
  assert.equal(timers.length, 2);
  assert.equal(timers[0]!.ms, 6000);
  assert.equal(queue.undo("a"), true);
  assert.equal(queue.undo("a"), false, "already taken back");
  assert.equal(timers[0]!.live, false, "the clock of a was stopped");
  assert.deepEqual(sent, [], "Undo sent nothing");
  timers[1]!.run();
  await env.flush();
  assert.deepEqual(sent, ["b"]);
  assert.equal(queue.undo("b"), false, "sent already");
  queue.start({ id: "c" });
  await queue.flush();
  assert.deepEqual(sent, ["b", "c"], "closing the page doesn't lose it");
  assert.deepEqual(queue.waiting(), []);
});

test("a dismissal the gateway doesn't take is told, so the failure can come back", async () => {
  const failed: string[] = [];
  const timers: (() => void)[] = [];
  const queue = mod.createUndoQueue({
    commit: async () => false,
    after: (run: () => void) => timers.push(run) - 1,
    cancel: () => {},
  });
  queue.failed((item: { id: string }) => failed.push(item.id));
  queue.start({ id: "x" });
  timers[0]!();
  await env.flush();
  assert.deepEqual(failed, ["x"]);
});

// ---------- Settings › Team usage ----------

test("the month of the organization: the whole of it, each room and each person, bars and amounts, the limits and what is at them", async () => {
  seedOwner();
  answer = usageRoute();
  await env.mount(h(mod.TeamUsageSection));
  await env.flush();
  assert.ok(calls.some((call) => call.url === `/api/organizations/${ORG}/usage`));
  const card = row("org-card");
  assert.match(card.textContent!, /Empresa/);
  assert.match(card.textContent!, /\$30\.00/);
  assert.match(card.textContent!, /of \$100\.00/);
  assert.match(card.textContent!, /30% of the limit/);
  assert.equal(card.getAttribute("data-tone"), "ok");
  assert.match(text(), /December 2026/);
  assert.match(text(), /Starts over on January 1/);
  // Each room and each person has a fixed-width bar, an amount and a chip.
  for (const id of ["room-fin", "room-ops", "person-p-ana", "person-p-bia", "person-p-gone"]) {
    const one = row(id);
    assert.ok(one.querySelector("[role=meter]"), `${id} has a bar`);
    assert.ok(one.querySelector(".team-row-amount"), `${id} has an amount`);
  }
  assert.equal(row("room-fin").getAttribute("data-tone"), "warn", "20 of 25 is amber");
  assert.equal(row("person-p-ana").getAttribute("data-tone"), "danger", "12 of 12 is red");
  assert.match(row("person-p-ana").textContent!, /Limit \$12\.00/);
  assert.match(row("room-ops").textContent!, /Set a limit/);
  assert.match(row("person-p-ana").textContent!, /Member/);
  assert.match(row("person-p-gone").textContent!, /left the organization/);
  assert.match(row("other").textContent!, /\$2\.00 from the server owner's own messages and from routines/);
  // Only the red and the amber line offer to raise it.
  const raising = (id: string) => [...row(id).querySelectorAll("button")].some((b) => b.textContent === "Raise");
  assert.equal(raising("person-p-ana"), true);
  assert.equal(raising("room-fin"), true);
  assert.equal(raising("room-ops"), false);
  assert.equal(raising("person-p-bia"), false);
  // What was said is nowhere: only money and names of rooms and people.
  assert.doesNotMatch(text(), /thread-|run-/i);
});

test("a role that reads some rooms: the rest as one line with no name or limit, and limits only where it reaches", async () => {
  seedOwner();
  answer = usageRoute(() =>
    view({
      rooms: [{ roomId: "fin", name: "Financeiro", ...limited(20, 25) }],
      otherRooms: { usd: 8, tokens: 8000, unpricedTokens: 0, estimate: false },
      limitable: { org: false, rooms: ["fin"], people: ["p-ana"] },
    }),
  );
  await env.mount(h(mod.TeamUsageSection));
  await env.flush();
  assert.match(row("room-other").textContent!, /Other rooms.*\$8\.00/);
  assert.equal(text().includes("Operações"), false);
  const buttons = (id: string) => row(id).querySelectorAll("button").length;
  assert.deepEqual(
    ["org-card", "room-fin", "room-other", "person-p-ana", "person-p-bia"].map((id) => buttons(id) > 0),
    [false, true, false, true, false],
  );
});

test("near the limit and at it, the whole organization says so, with the day it turns and who was told", async () => {
  seedOwner();
  answer = usageRoute(() => view({ org: limited(85, 100) }));
  await env.mount(h(mod.TeamUsageSection));
  await env.flush();
  assert.equal(row("org-card").getAttribute("data-tone"), "warn");
  assert.match(row("org-banner").textContent!, /Close to the limit/);
  assert.match(row("org-banner").textContent!, /The organization used 85% of its limit\. The admins were told\./);
  await env.unmount();
  answer = usageRoute(() => view({ org: limited(100, 100) }));
  await env.mount(h(mod.TeamUsageSection));
  await env.flush();
  assert.equal(row("org-card").getAttribute("data-tone"), "danger");
  assert.match(row("org-banner").textContent!, /At the limit/);
  assert.match(row("org-banner").textContent!, /The bots stop answering until January 1, or until someone raises it/);
  assert.ok([...row("org-card").querySelectorAll("button")].some((b) => b.textContent === "Raise"));
});

test("limits that couldn't be read say so, and how to set them again; never on a past month", async () => {
  seedOwner();
  answer = usageRoute(() => view());
  await env.mount(h(mod.TeamUsageSection));
  await env.flush();
  assert.ok(!row("limits-unknown"));
  await env.unmount();
  answer = usageRoute(() => view({ limitsUnknown: true }));
  await env.mount(h(mod.TeamUsageSection));
  await env.flush();
  assert.match(row("limits-unknown").textContent!, /The limits couldn't be read/);
  assert.match(row("limits-unknown").textContent!, /Set a limit below/);
  await env.unmount();
  answer = usageRoute(() => view({ limitsUnknown: true, current: false, month: "2026-11" }));
  await env.mount(h(mod.TeamUsageSection));
  await env.flush();
  assert.ok(!row("limits-unknown"));
  await env.unmount();
});

test("no use this month yet says so, with no list of zeros", async () => {
  seedOwner();
  answer = usageRoute(() =>
    view({
      org: line(),
      other: { usd: 0, tokens: 0, unpricedTokens: 0, estimate: false },
      rooms: [{ roomId: "fin", name: "Financeiro", ...line() }],
      people: [{ personId: "p-ana", name: "Ana Beatriz", role: "member", removed: false, ...line() }],
    }),
  );
  await env.mount(h(mod.TeamUsageSection));
  await env.flush();
  assert.match(text(), /No use this month yet/);
  assert.ok(!row("room-fin"), "no row for a room that used nothing");
});

test("while it is read the skeleton holds the place, and a failure says so with Try again", async () => {
  seedOwner();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  globalThis.fetch = (async () => {
    await gate;
    throw new TypeError("network");
  }) as typeof fetch;
  await env.mount(h(mod.TeamUsageSection));
  assert.ok(document.querySelector("[aria-busy=true]"), "the skeleton");
  release();
  await env.flush();
  await env.flush();
  assert.match(text(), /Couldn't read the usage/);
  assert.ok(env.buttonNamed("Try again"));
  globalThis.fetch = routed;
  answer = usageRoute();
  await env.click(env.buttonNamed("Try again"));
  await env.flush();
  assert.match(text(), /December 2026/);
});

test("a subscription's amounts say they are an estimate, and what had no price is said", async () => {
  seedOwner();
  answer = usageRoute(() => view({ org: { ...limited(30, 100), estimate: true, unpricedTokens: 1500 } }));
  await env.mount(h(mod.TeamUsageSection));
  await env.flush();
  assert.match(row("estimate").textContent!, /estimate/);
  assert.match(row("estimate").textContent!, /1,500 tokens have no price/);
});

test("a limit is typed in the unit the person counts in and kept in dollars: reais at the quote", async () => {
  seedOwner();
  let saved: any = null;
  answer = (method, url, body) => {
    if (method === "PUT" && url === `/api/organizations/${ORG}/usage/limits`) {
      saved = body;
      return Response.json(
        view({
          display: { unit: "brl", usdBrl: 5, planUsd: null },
          rooms: [{ roomId: "ops", name: "Operações", ...limited(8, 10) }],
        }),
      );
    }
    return usageRoute(() => view({ display: { unit: "brl", usdBrl: 5, planUsd: null } }))(method, url);
  };
  await env.mount(h(mod.TeamUsageSection));
  await env.flush();
  await env.click([...row("room-ops").querySelectorAll("button")].find((b) => /Set a limit/.test(b.textContent!)));
  const editor = row("limit-editor");
  assert.match(editor.textContent!, /In reais, at today's rate/);
  const field = editor.querySelector("input") as HTMLInputElement;
  assert.equal(field.value, "");
  await env.typeInto(field, "50");
  await env.click(env.buttonNamed("Save limit", editor));
  await env.flush();
  assert.deepEqual(saved, { scope: "room", id: "ops", limitUsd: 10 }, "R$ 50 at 5 is $10");
  assert.ok(!row("limit-editor"), "the editor closed");
  assert.match(row("room-ops").textContent!, /Limit R\$\s?50\.00/);
  assert.equal(mod.useApp.getState().toast, "Limit saved for Operações");
});

test("Raise opens on a higher number and Save sends it; Remove limit sends none; a bad number is not sent", async () => {
  seedOwner();
  const bodies: any[] = [];
  answer = (method, url, body) => {
    if (method === "PUT") {
      bodies.push(body);
      return Response.json(view());
    }
    return usageRoute()(method, url);
  };
  await env.mount(h(mod.TeamUsageSection));
  await env.flush();
  await env.click([...row("person-p-ana").querySelectorAll("button")].find((b) => b.textContent === "Raise"));
  const editor = row("limit-editor");
  const field = editor.querySelector("input") as HTMLInputElement;
  assert.equal(field.value, "20", "12 raised: half as much again, rounded up to a number a person writes");
  assert.match(editor.textContent!, /Suggested: \$20\.00/);
  await env.typeInto(field, "twenty");
  assert.match(editor.textContent!, /Write an amount above zero/);
  assert.ok(env.buttonNamed("Save limit", editor)!.disabled);
  await env.typeInto(field, "20");
  await env.click(env.buttonNamed("Save limit", editor));
  await env.flush();
  assert.deepEqual(bodies, [{ scope: "person", id: "p-ana", limitUsd: 20 }]);
  await env.click([...row("person-p-ana").querySelectorAll("button")].find((b) => /Limit/.test(b.textContent!)));
  await env.click(env.buttonNamed("Remove limit", row("limit-editor")));
  await env.flush();
  assert.deepEqual(bodies.at(-1), { scope: "person", id: "p-ana", limitUsd: null });
});

test("a refusal of the gateway is told in the editor, which stays open", async () => {
  seedOwner();
  answer = (method, url) =>
    method === "PUT" ? Response.json({ error: "x", code: "forbidden" }, { status: 403 }) : usageRoute()(method, url);
  await env.mount(h(mod.TeamUsageSection));
  await env.flush();
  await env.click([...row("room-ops").querySelectorAll("button")].find((b) => /Set a limit/.test(b.textContent!)));
  await env.typeInto(row("limit-editor").querySelector("input"), "5");
  await env.click(env.buttonNamed("Save limit", row("limit-editor")));
  await env.flush();
  assert.match(row("limit-editor").textContent!, /You can't do that here/);
});

test("a past month shows what was used and no limits to change", async () => {
  seedOwner();
  answer = (method, url) =>
    method === "GET" && url === `/api/organizations/${ORG}/usage?month=2026-11`
      ? Response.json(view({ month: "2026-11", current: false, org: line({ usd: 40, tokens: 40000, state: "ok" }) }))
      : usageRoute()(method, url);
  window.happyDOM.setURL("http://team-usage.test/");
  await env.mount(h(mod.TeamUsageSection));
  await env.flush();
  // Choosing another month asks for that month.
  const trigger = document.querySelector<HTMLButtonElement>("#team-usage-month")!;
  await env.click(trigger);
  const option = [...document.querySelectorAll<HTMLElement>("[role=option]")].find((el) =>
    /November 2026/.test(el.textContent!),
  );
  await env.click(option);
  await env.flush();
  assert.ok(calls.some((call) => call.url === `/api/organizations/${ORG}/usage?month=2026-11`));
  assert.match(text(), /A past month shows what was used/);
  assert.ok(![...document.querySelectorAll("button")].some((b) => /Limit|Set a limit|Raise/.test(b.textContent!)));
});

test("review: a limit saved while another month is on its way keeps the month it saved, and the selector with it", async () => {
  seedOwner();
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  let limit = 100;
  answer = (method, url) => {
    if (method === "PUT") limit = 200;
    if (method === "PUT") return Response.json(view({ org: limited(30, limit) }));
    return usageRoute(() => view({ org: limited(30, limit) }))(method, url);
  };
  const plain = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    if (String(url).endsWith("?month=2026-11")) {
      await held;
      return Response.json(
        view({ month: "2026-11", current: false, org: line({ usd: 40, tokens: 40000, state: "ok" }) }),
      );
    }
    return plain(url, init);
  }) as typeof fetch;
  await env.mount(h(mod.TeamUsageSection));
  await env.flush();
  // November is asked for, and while it is on its way the admin saves the organization's limit of this month.
  await env.click(document.querySelector<HTMLButtonElement>("#team-usage-month")!);
  await env.click(
    [...document.querySelectorAll<HTMLElement>("[role=option]")].find((el) => /November 2026/.test(el.textContent!)),
  );
  await env.click([...row("org-card").querySelectorAll("button")].find((b) => /Limit|Raise/.test(b.textContent!)));
  await env.typeInto(row("limit-editor").querySelector("input"), "200");
  await env.click(env.buttonNamed("Save limit", row("limit-editor")));
  await env.flush();
  release();
  await env.flush();
  await env.flush();
  assert.doesNotMatch(text(), /A past month shows what was used/, "the saved month stays");
  assert.match(row("org-card").textContent!, /\$200\.00/);
  assert.match(document.querySelector("#team-usage-month")!.textContent!, /December 2026/);
});

test("review: a 429 says the zone the month turns in, and a limit that couldn't be checked is a refusal of its own", () => {
  const { team } = mod;
  const hit = team.limitHitOf(
    Object.assign(new Error("x"), {
      code: "spend-limit",
      reason: "person-limit",
      resetsAt: "2027-01-01T03:00:00.000Z",
      zone: "America/Sao_Paulo",
    }),
  );
  assert.equal(hit.zone, "America/Sao_Paulo");
  // In the install's zone the month turns on January 1, whatever the browser's zone says of 03:00 UTC.
  assert.equal(team.resetDay(hit.resetsAt, hit.zone), "January 1");
  const unchecked = team.limitHitOf(
    Object.assign(new Error("x"), { code: "spend-limit", reason: "not-checked", resetsAt: "" }),
  );
  assert.deepEqual(unchecked, { reason: "not-checked", resetsAt: "" });
  assert.equal(team.HIT_WORDS["not-checked"].title, "teamUsage.room.unchecked.title");
});

test("review: leaving the page sends what waits with keepalive, so closing the tab doesn't cancel it", async () => {
  const sent: { id: string; leaving: boolean | undefined }[] = [];
  const queue = mod.createUndoQueue({
    commit: async (item: { id: string }, leaving?: boolean) => (sent.push({ id: item.id, leaving }), true),
    after: () => 0,
    cancel: () => {},
  });
  queue.start({ id: "a" });
  await queue.flush({ leaving: true });
  assert.deepEqual(sent, [{ id: "a", leaving: true }]);
  const requests: RequestInit[] = [];
  globalThis.fetch = (async (_url: string, init: RequestInit = {}) => (
    requests.push(init),
    Response.json({ ok: true })
  )) as typeof fetch;
  assert.equal(await mod.commitDismissal({ id: "n1", at: "2026-12-20T10:00:00Z" }, true), true);
  assert.equal(requests[0]!.keepalive, true);
});

test("a member has no Team usage: it is Not found, and nothing was asked", async () => {
  seedOwner();
  mod.usePerson.setState({
    person: {
      id: "p-ana",
      name: "Ana",
      email: "ana@x.test",
      color: "teal",
      role: "person",
      memberships: [
        {
          orgId: ORG,
          name: "Empresa",
          color: "teal",
          logo: null,
          role: "member",
          roomIds: ["fin"],
          owner: null,
          invitedBy: null,
        },
      ],
    },
  });
  await env.mount(h(mod.TeamUsageSection));
  await env.flush();
  assert.match(text(), /Not found/);
  assert.deepEqual(calls, []);
});

// ---------- a person's own use ----------

const own = (over: object = {}) => ({
  month: "2026-12",
  zone: "UTC",
  resetsAt: "2027-01-01T00:00:00.000Z",
  warnAt: 0.8,
  display: { unit: "usd", usdBrl: 5, planUsd: null },
  orgs: [
    {
      orgId: ORG,
      name: "Empresa",
      usd: 6,
      tokens: 6000,
      unpricedTokens: 0,
      limitUsd: 10,
      ratio: 0.6,
      state: "ok",
      estimate: false,
      blockedBy: null,
    },
  ],
  ...over,
});
const ownRoute = (body: () => object) => (method: string, url: string) =>
  method === "GET" && url === "/api/account/usage" ? Response.json(body()) : undefined;

test("a person's own use: what they used, their limit, and nothing of anyone else's", async () => {
  answer = ownRoute(() => own());
  await env.mount(h(mod.OwnUsage));
  await env.flush();
  const block = row("own-usage");
  assert.match(block.textContent!, /Your use/);
  const mine = row(`own-${ORG}`);
  assert.match(mine.textContent!, /Empresa/);
  assert.match(mine.textContent!, /\$6\.00/);
  assert.match(mine.textContent!, /Your limit is \$10\.00/);
  assert.ok(mine.querySelector("[role=meter]"));
  assert.doesNotMatch(mine.textContent!, /You reached|used \d+% of your/);
});

const orgOf = (over: object) => ({ ...own().orgs[0], ...over });

test("near their limit a person is told so; at it, and by whose limit, with the day it starts over", async () => {
  answer = ownRoute(() => own({ orgs: [orgOf({ usd: 9, ratio: 0.9, state: "warn" })] }));
  await env.mount(h(mod.OwnUsage));
  await env.flush();
  assert.match(row(`own-${ORG}`).textContent!, /You used 90% of your limit\. An admin can raise it/);
  assert.equal(row(`own-${ORG}`).getAttribute("data-tone"), "warn");
  await env.unmount();
  for (const [blockedBy, words] of [
    ["person-limit", /You reached your limit\. Your messages are answered again on January 1/],
    ["room-limit", /A room you use reached its limit/],
    ["org-limit", /The organization reached its limit/],
  ] as const) {
    answer = ownRoute(() => own({ orgs: [orgOf({ usd: 10, ratio: 1, state: "limit", blockedBy })] }));
    await env.mount(h(mod.OwnUsage));
    await env.flush();
    assert.match(row(`own-${ORG}`).textContent!, words, blockedBy);
    assert.equal(row(`own-${ORG}`).getAttribute("data-tone"), "danger");
    await env.unmount();
  }
});

test("a person who has used nothing is told so; one with no organization sees nothing; a failure says so", async () => {
  answer = ownRoute(() =>
    own({ orgs: [{ ...own().orgs[0], usd: 0, tokens: 0, ratio: 0, state: "none", limitUsd: null }] }),
  );
  await env.mount(h(mod.OwnUsage));
  await env.flush();
  assert.match(row(`own-${ORG}`).textContent!, /You haven't used the bots this month/);
  assert.match(row(`own-${ORG}`).textContent!, /Nobody set a limit for you/);
  await env.unmount();
  answer = ownRoute(() => own({ orgs: [] }));
  await env.mount(h(mod.OwnUsage));
  await env.flush();
  assert.ok(!row("own-usage"));
  await env.unmount();
  answer = () => Response.json({ error: "x" }, { status: 500 });
  await env.mount(h(mod.OwnUsage));
  await env.flush();
  assert.match(text(), /Couldn't read your use right now/);
});
