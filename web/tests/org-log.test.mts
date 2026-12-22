// Settings › Log (organizations stage 4, boards "47 · Configurações · Registro" and its states): each kind of entry as a whole
// sentence in both languages, the days, the filters as the gateway takes them, loading more, the empty, filtered-empty and error
// states, and who sees the page.
import assert from "node:assert/strict";
import { after, afterEach, test } from "node:test";
import { moduleEnv } from "./harness.mts";
import { LOG_KINDS } from "../../shared/action-log.mts";

type Store = { getState: () => Record<string, any>; setState: (patch: object) => void };
const env = await moduleEnv<{
  OrgLogSection: unknown;
  useOrganizations: Store;
  usePerson: Store;
  useApp: Store;
  orgLog: Record<string, any>;
  setLocale: (locale: string) => void;
  personSettingsSections: (role: string) => readonly string[];
}>(
  "org-log",
  (path) => `export { OrgLogSection } from ${path("components/kinbot/people/OrgLog.tsx")};
             export * as orgLog from ${path("lib/kinbot/people/orgLog.ts")};
             export { personSettingsSections } from ${path("lib/kinbot/people/model.ts")};
             export { setLocale } from ${path("lib/i18n.ts")};
             export { useApp } from ${path("store.ts")};
             export { useOrganizations } from ${path("lib/kinbot/organizations.ts")};
             export { usePerson } from ${path("lib/kinbot/people/personStore.ts")};`,
);
const { h, mod } = env;
after(() => env.close());

const ORG = "org_aaaaaaaaaaaa";
let calls: string[] = [];
let answer: (url: URL) => Response | Promise<Response> = () => Response.json({}, { status: 404 });
const routed = (async (url: string) => {
  calls.push(url);
  return answer(new URL(url, "http://org-log.test"));
}) as typeof fetch;
globalThis.fetch = routed;

afterEach(async () => {
  await env.unmount();
  globalThis.fetch = routed;
  calls = [];
  mod.setLocale("en");
  mod.useApp.setState({ toast: null });
  mod.useOrganizations.setState({ list: null, current: null });
  mod.usePerson.setState({ person: null, access: null });
});
const text = () => document.body.textContent ?? "";

let ids = 1000;
const entry = (kind: string, over: Record<string, any> = {}) => ({
  id: over.id ?? ids--,
  at: new Date().toISOString(),
  kind,
  subject: null,
  details: {},
  ...over,
  actor: { id: "p1", name: "Maria Fernanda", color: "teal", serverOwner: false, bot: false, ...over.actor },
});
const page = (entries: object[], over: object = {}) => ({
  entries,
  next: null,
  people: [{ id: "p1", name: "Maria Fernanda" }],
  retentionDays: 365,
  display: { unit: "usd", usdBrl: 5, planUsd: null },
  ...over,
});
function seed() {
  mod.useOrganizations.setState({
    list: [{ id: ORG, name: "Empresa", personal: false, color: "teal", logo: null, bots: 0, rooms: 2 }],
    current: ORG,
  });
}

// ---------- sentences ----------

test("a room the reader's role doesn't read is just a room, in both languages", () => {
  const lines = [
    entry("approval.approved", { details: { what: "command", bot: "Fin", room: "" } }),
    entry("person.rooms", { subject: { name: "Ana" }, details: { rooms: ["Geral", ""] } }),
    entry("limit.set", { details: { scope: "room" } }),
    entry("privacy.members-approve", { details: { on: true } }),
  ];
  const say = () => lines.map((line) => mod.orgLog.sentenceText(line));
  assert.deepEqual(say(), [
    "Maria Fernanda approved a command from Fin in a room",
    "Maria Fernanda changed the rooms of Ana: now #Geral and a room",
    "Maria Fernanda changed the limit of a room",
    "Maria Fernanda let members approve in a room",
  ]);
  mod.setLocale("pt-BR");
  assert.deepEqual(say(), [
    "Maria Fernanda aprovou um comando de Fin em uma sala",
    "Maria Fernanda mudou as salas de Ana: agora #Geral e uma sala",
    "Maria Fernanda mudou o limite de uma sala",
    "Maria Fernanda deixou os membros aprovarem em uma sala",
  ]);
});

test("a bot or a login the reader's role doesn't reach is just that, in both languages", () => {
  const bot = { id: null, name: "", color: null, serverOwner: false, bot: true };
  const lines = [
    entry("routine.created", { details: { bot: "" } }),
    entry("routine.deleted", { actor: bot, details: { bot: "" } }),
    entry("vault.granted", { details: { all: true } }),
    entry("vault.added", {}),
    entry("vault.added", { details: { item: "contact" } }),
  ];
  const say = () => lines.map((line) => mod.orgLog.sentenceText(line));
  assert.deepEqual(say(), [
    "Maria Fernanda created a routine of a bot",
    "A bot deleted one of its routines",
    "Maria Fernanda let a bot use every Vault item",
    "Maria Fernanda saved a login in the Vault",
    "Maria Fernanda saved a contact in the Vault",
  ]);
  mod.setLocale("pt-BR");
  const words = say();
  assert.match(words[0]!, / um bot$/);
  assert.match(words[1]!, /^Um bot /);
  assert.match(words[3]!, / um login /);
});

test("No limits turned on and off is said by who did it, for which bot", () => {
  const lines = [true, false].map((on) => entry("tool.no-limits", { details: { bot: "Atlas", on } }));
  const say = () => lines.map((line) => mod.orgLog.sentenceText(line));
  assert.deepEqual(say(), [
    "Maria Fernanda turned “No limits” on for Atlas: every app without asking",
    "Maria Fernanda turned “No limits” off for Atlas",
  ]);
  mod.setLocale("pt-BR");
  assert.deepEqual(say(), [
    "Maria Fernanda ligou “Sem limites” para Atlas: todos os apps sem perguntar",
    "Maria Fernanda desligou “Sem limites” de Atlas",
  ]);
});

test("each change reads as a whole sentence, in Portuguese and in English", () => {
  const sentence = mod.orgLog.sentenceText;
  const role = entry("role.assigned", {
    subject: { name: "Carlos Eduardo" },
    details: { from: { builtIn: "member" }, to: { name: "Financeiro júnior" } },
  });
  const limit = entry("limit.set", {
    subject: { name: "Ana Beatriz" },
    details: { scope: "person", from: 10, to: 16 },
  });
  const approval = entry("approval.approved", {
    details: { what: "command", bot: "Contas a pagar", room: "Financeiro" },
  });
  const chat = entry("privacy.chat-opened", { subject: { name: "Contas a pagar" } });
  const invite = entry("invite.created", { details: { role: { builtIn: "visitor" }, rooms: ["Relatórios"], uses: 1 } });
  mod.setLocale("pt-BR");
  assert.equal(sentence(role), "Maria Fernanda mudou o cargo de Carlos Eduardo de Membro para Financeiro júnior");
  assert.match(sentence(limit), /^Maria Fernanda aumentou o limite de Ana Beatriz de US\$\s?10,00 para US\$\s?16,00$/);
  assert.equal(sentence(approval), "Maria Fernanda aprovou um comando de Contas a pagar em #Financeiro");
  assert.equal(sentence(chat), "Maria Fernanda abriu uma conversa a sós com Contas a pagar");
  assert.equal(sentence(invite), "Maria Fernanda convidou alguém como Visitante para #Relatórios · link de 1 uso");
  mod.setLocale("en");
  // The custom roles' routes say the new role alone.
  assert.equal(
    sentence(entry("role.assigned", { subject: { name: "Carlos" }, details: { role: { name: "Financeiro júnior" } } })),
    "Maria Fernanda gave Carlos the role Financeiro júnior",
  );
  assert.equal(sentence(role), "Maria Fernanda changed the role of Carlos Eduardo from Member to Financeiro júnior");
  assert.equal(sentence(approval), "Maria Fernanda approved a command from Contas a pagar in #Financeiro");
  assert.equal(
    sentence(entry("vault.granted", { subject: { name: "Fin" }, details: { count: 0 } })),
    "Maria Fernanda took every Vault item away from Fin",
  );
  assert.equal(
    sentence(entry("vault.granted", { subject: { name: "Fin" }, details: { count: 2 } })),
    "Maria Fernanda let Fin use 2 Vault items",
  );
  assert.equal(
    sentence(entry("routine.created", { actor: { id: null, name: "Fin", bot: true }, details: { bot: "Fin" } })),
    "Fin created a routine",
  );
  assert.equal(
    sentence(entry("routine.changed", { actor: { name: "", serverOwner: true }, details: { bot: "Fin", on: false } })),
    "The server owner paused a routine of Fin",
  );
  const taken = entry("routine.taken-over", { details: { bot: "Fin" } });
  assert.equal(sentence(taken), "Maria Fernanda took over a routine of Fin");
  // (owner's decision) An approval in a private chat: the fact, with whom and of what kind. Never whose chat it is.
  const alone = entry("approval.private", { details: { what: "command", bot: "Fin", approved: true } });
  assert.equal(sentence(alone), "Maria Fernanda approved a command in a private chat with Fin");
  assert.equal(
    sentence(entry("approval.private", { details: { what: "file-read", bot: "Fin", approved: false } })),
    "Maria Fernanda declined reading a file in a private chat with Fin",
  );
  // A contact is never named: its title is someone's name.
  assert.equal(
    sentence(entry("vault.added", { actor: { id: null, name: "Fin", bot: true }, details: { item: "contact" } })),
    "Fin saved a contact in the Vault",
  );
  // A deleted role says where its people went.
  assert.equal(
    sentence(entry("role.deleted", { subject: { name: "Leitora" }, details: { to: { builtIn: "member" } } })),
    "Maria Fernanda deleted the role Leitora and moved those who had it to Member",
  );
  // The same thing done again within a minute is one line, with how many times.
  assert.equal(
    sentence(entry("privacy.bot", { subject: { name: "Fin" }, details: { on: false }, count: 40 })),
    "Maria Fernanda turned private chats with Fin off · 40 times",
  );
  mod.setLocale("pt-BR");
  assert.equal(sentence(taken), "Maria Fernanda assumiu uma rotina de Fin");
  assert.equal(sentence(alone), "Maria Fernanda aprovou um comando numa conversa a sós com Fin");
  assert.equal(
    sentence(entry("approval.private", { details: { what: "command", bot: "Fin", approved: false } })),
    "Maria Fernanda recusou um comando numa conversa a sós com Fin",
  );
  assert.equal(
    sentence(entry("vault.added", { actor: { id: null, name: "Fin", bot: true }, details: { item: "contact" } })),
    "Fin guardou um contato no cofre",
  );
});

test("a custom role named like a built-in one is shown by its own name, never as the built-in role", () => {
  const sentence = mod.orgLog.sentenceText;
  mod.setLocale("pt-BR");
  const custom = entry("role.assigned", { subject: { name: "Carlos" }, details: { role: { name: "admin" } } });
  assert.equal(sentence(custom), "Maria Fernanda deu a Carlos o cargo admin");
  const builtIn = entry("role.assigned", { subject: { name: "Carlos" }, details: { role: { builtIn: "admin" } } });
  assert.equal(sentence(builtIn), "Maria Fernanda deu a Carlos o cargo Admin");
  // A custom role's own line names it as it is.
  assert.equal(sentence(entry("role.created", { subject: { name: "owner" } })), "Maria Fernanda criou o cargo owner");
  // An entry with a bare word, as a custom role's route might send, is no built-in role either.
  assert.equal(
    sentence(entry("invite.cancelled", { details: { role: "member" } })),
    "Maria Fernanda cancelou um convite de outro cargo",
  );
});

test("each name someone gave is its own piece, shown in a <bdi>: a direction mark in it can't turn the line around", async () => {
  const forged = "Bot\u202E removeu Ana";
  const line = entry("privacy.chat-opened", { actor: { name: "Eve\u202E" }, subject: { name: forged } });
  const parts = mod.orgLog.sentence(line);
  assert.deepEqual(
    parts.filter((part: unknown) => typeof part !== "string"),
    [{ value: "Eve\u202E" }, { value: forged }],
  );
  seed();
  answer = () => Response.json(page([line]));
  await mount();
  const bdi = [...document.querySelectorAll(".org-log-words bdi")].map((node) => node.textContent);
  assert.deepEqual(bdi, ["Eve\u202E", forged]);
  assert.match(text(), /opened a private chat with/);
});

test("every kind has a sentence, with nothing left unfilled, even when an entry carries no detail", () => {
  const sentence = mod.orgLog.sentenceText;
  for (const locale of ["en", "pt-BR"]) {
    mod.setLocale(locale);
    for (const kind of Object.keys(LOG_KINDS)) {
      for (const over of [
        {},
        {
          subject: { name: "Alvo" },
          details: {
            role: { builtIn: "member" },
            from: 1,
            to: 2,
            rooms: ["Sala"],
            room: "Sala",
            bot: "Bot",
            what: "file-read",
            on: true,
            uses: 2,
            count: 3,
            scope: "room",
            field: "logo",
            connection: "mcp",
            approved: true,
            item: "contact",
          },
        },
      ]) {
        const said = sentence(entry(kind, over));
        assert.ok(said.startsWith("Maria Fernanda ") && said.length > 20, `${locale} ${kind}: ${said}`);
        assert.doesNotMatch(said, /[{}]|orgLog\.|undefined|NaN/, `${locale} ${kind}: ${said}`);
      }
    }
  }
});

const at = (day: number, hour: number) => new Date(2026, 11, day, hour).toISOString();
test("entries sit under their day, and the filters go to the gateway as it takes them", () => {
  const { byDay, dayLabel, logQuery, NO_FILTER } = mod.orgLog;
  const now = new Date(2026, 11, 21, 15, 0);
  const days = byDay([
    entry("org.created", { at: at(21, 14) }),
    entry("org.created", { at: at(21, 9) }),
    entry("org.created", { at: at(20, 23) }),
    entry("org.created", { at: at(2, 8) }),
  ]);
  assert.deepEqual(
    days.map((day: any) => [dayLabel(day.at, now), day.entries.length]),
    [
      ["Today", 2],
      ["Yesterday", 1],
      ["Dec 2, 2026", 1],
    ],
  );
  const query = new URLSearchParams(logQuery({ person: "p1", kind: "roles", period: "7" }, now, "41"));
  assert.equal(query.get("from"), new Date(2026, 11, 15).toISOString(), "today and the six days before");
  assert.deepEqual([query.get("person"), query.get("kind"), query.get("cursor")], ["p1", "roles", "41"]);
  assert.equal(logQuery({ ...NO_FILTER, period: "all" }, now), "");
});

// ---------- the page ----------

const rows = () => [...document.querySelectorAll(".org-log-row")];
const mount = () => env.mount(h(mod.OrgLogSection as never));
/** Chooses an option of one of the page's lists. */
async function choose(label: string, option: string) {
  await env.click(document.querySelector(`[aria-label="${label}"]`));
  const found = [...document.querySelectorAll('[role="option"]')].find((el) => el.textContent!.trim() === option);
  await env.click(found);
}

test("the page lists the organization's entries and loads more after the last one", async () => {
  seed();
  answer = (url) =>
    url.searchParams.get("cursor")
      ? Response.json(page([entry("vault.exported", { id: 3 })]))
      : Response.json(page([entry("org.created", { id: 9 }), entry("person.left", { id: 7 })], { next: "7" }));
  await mount();
  assert.equal(rows().length, 2);
  assert.match(text(), /Today/);
  assert.match(text(), /Maria Fernanda created the organization/);
  assert.match(calls[0]!, new RegExp(`^/api/organizations/${ORG}/log\\?from=`));
  await env.click(env.buttonNamed("Load more"));
  assert.equal(rows().length, 3);
  assert.equal(new URL(calls[1]!, "http://x").searchParams.get("cursor"), "7");
  assert.equal(env.buttonNamed("Load more"), undefined);
});

test("a log whose file was damaged says since when it starts over, in both languages, and still shows what came after", async () => {
  seed();
  answer = () => Response.json(page([entry("org.created", { id: 9 })], { brokenAt: at(20, 12) }));
  await mount();
  assert.match(text(), /The log starts over on December 20, 2026/);
  assert.match(text(), /Its file was damaged/);
  assert.equal(rows().length, 1);
  await env.unmount();
  mod.setLocale("pt-BR");
  await mount();
  assert.match(text(), /O registro recomeça em 20 de dezembro de 2026/);
  assert.match(text(), /O arquivo dele foi danificado/);
  await env.unmount();
  answer = () => Response.json(page([entry("org.created", { id: 9 })], { brokenAt: null }));
  await mount();
  assert.doesNotMatch(text(), /danificado/);
});

test("a filter asks again, and a filter with nothing says so and offers to clear it", async () => {
  seed();
  answer = (url) => Response.json(page(url.searchParams.get("person") ? [] : [entry("org.created", { id: 1 })]));
  await mount();
  await choose("Person", "Maria Fernanda");
  assert.match(calls.at(-1)!, /person=p1/);
  assert.match(text(), /Nothing in this period/);
  assert.match(text(), /No action by Maria Fernanda with these filters\./);
  await env.click(env.buttonNamed("Clear filters"));
  assert.doesNotMatch(calls.at(-1)!, /person=/);
  assert.equal(rows().length, 1);
});

test("an empty log, and a log that couldn't be read with a way to try again", async () => {
  seed();
  answer = () => Response.json({ error: "x", code: "unavailable" }, { status: 503 });
  await mount();
  assert.match(text(), /Couldn't load the log/);
  answer = () => Response.json(page([], { people: [] }));
  await env.click(env.buttonNamed("Try again"));
  assert.match(text(), /Nothing in the log yet/);
});

test("the page is the admins' and the owner's: a member gets Not found and asks nothing", async () => {
  seed();
  assert.ok(mod.personSettingsSections("admin").includes("log"));
  assert.ok(!mod.personSettingsSections("member").includes("log"));
  mod.usePerson.setState({ person: { name: "Dani", memberships: [{ orgId: ORG, role: "member", roomIds: [] }] } });
  await mount();
  assert.match(text(), /Not found/);
  assert.equal(calls.length, 0);
});
