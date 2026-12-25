// (custom roles) The pages a role opens, on the real gateway and the fake T3: who holds the switch gets in, everybody else (a member, a
// visitor, somebody of no role, an access key, a bot's key) finds nothing there, and it closes the moment the role loses it.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { browser, organizationsOf } from "../server/account-testkit.mts";
import { readBotArchive, writeBotArchive } from "../server/bot-archive.mts";
import { noPermissions, type Permissions } from "../shared/permissions.mts";
import { createFixture } from "./fixture.mts";
import { EXECUTOR_FIXTURE_TOKEN, startFakeExecutor } from "./fixture-executor.mts";
import { PEOPLE, seedPeople } from "./fixture-people.mts";

/** Every account an answer names, with the app and the requirement it is for. */
const accounts = (body: any) =>
  body.connections.flatMap((app: any) =>
    app.requirements.flatMap((one: any) =>
      one.accounts.map((account: any) => ({ app: app.id, requirement: one.id, scope: one.scope, ...account })),
    ),
  ) as any[];

test(
  "each page a role opens is there for its holder alone, and closes with the role",
  { timeout: 180_000 },
  async () => {
    const fixture = await createFixture({ scenario: "people" });
    try {
      const seeded = await seedPeople(fixture);
      const { ownerPage: owner, rooms } = seeded;
      const O = `/api/organizations/${seeded.org}`;
      const signIn = async (who: { email: string; password: string }) => {
        const page = browser(fixture.url);
        assert.equal((await page.post("/api/account/sign-in", who)).status, 200);
        return page;
      };
      const [ana, julia, maria] = [
        await signIn(PEOPLE.member),
        await signIn(PEOPLE.visitor),
        await signIn(PEOPLE.admin),
      ];
      const { people } = (await owner.get(`${O}/people`)).body;
      const idOf = (name: string) => people.find((one: { name: string }) => one.name === name).id as string;
      let role: { id: string; version: number } | null = null;
      /** Ana's role is this from now on. */
      const give = async (set: (all: Permissions) => void) => {
        const permissions = noPermissions();
        permissions.rooms.read = { only: [rooms.financeiro] };
        permissions.rooms.post = { only: [rooms.financeiro] };
        set(permissions);
        // A bot deleted meanwhile left the role: its version now is the one to change.
        if (role) role = (await owner.get(`${O}/roles`)).body.roles.find((one: { id: string }) => one.id === role!.id);
        const saved = role
          ? await owner.patch(`${O}/roles/${role.id}`, { permissions, version: role.version })
          : await owner.post(`${O}/roles`, { name: "Operações", color: "purple", permissions });
        assert.ok(saved.status < 300, JSON.stringify(saved.body));
        if (!role)
          assert.equal(
            (await owner.patch(`${O}/people/${idOf("Ana Beatriz")}`, { roleId: saved.body.role.id })).status,
            200,
          );
        role = saved.body.role;
      };
      const key = (await owner.post("/api/account/keys", { name: "script", room: rooms.financeiro })).body;
      const secret = Object.values(key).find((one): one is string => typeof one === "string" && one.length > 30);
      assert.ok(secret, JSON.stringify(Object.keys(key)));
      /** Nobody but who holds the switch: the same "not found" as for a page there isn't. */
      const shut = async (route: string) => {
        for (const [who, page] of [
          ["a role without it", ana],
          ["a visitor", julia],
        ] as const)
          assert.equal((await page.get(route)).status, 404, `${who}: ${route}`);
        assert.equal((await browser(fixture.url).get(route)).status, 401, `nobody: ${route}`);
        const byKey = await browser(fixture.url).get(route, { authorization: `Bearer ${secret}` });
        assert.ok([401, 403, 404].includes(byKey.status), `an access key: ${route} ${byKey.status}`);
      };

      // ---------- routines ----------
      await give((all) => (all.org.usage = true));
      await shut(`${O}/routines`);
      await give((all) => (all.org.routines = true));
      const routines = await ana.get(`${O}/routines`);
      assert.equal(routines.status, 200, JSON.stringify(routines.body));
      assert.equal((await maria.get(`${O}/routines`)).status, 200, "an admin's too");
      assert.equal((await ana.get("/api/routine-authors")).status, 404, "the owner's own route stays the owner's");
      // The fixture's bots aren't isolated, so no person has one work for them.
      assert.deepEqual(routines.body.bots, []);
      const made = await ana.post(`${O}/routines`, {
        bot: "alpha",
        title: "x",
        prompt: "x",
        schedule: { type: "fixed_time", timeOfDay: "9:00" },
      });
      assert.deepEqual([made.status, made.body.code], [409, "not-shareable"]);
      await give((all) => (all.org.usage = true));
      await shut(`${O}/routines`);

      // ---------- bots ----------
      await shut(`${O}/bots`);
      await give((all) => {
        all.bots.manage = { only: ["alpha", "beta"] };
        all.bots.delete = { only: ["beta"] };
      });
      const managed = await ana.get(`${O}/bots`);
      assert.deepEqual(
        managed.body.bots.map((bot: Record<string, unknown>) => [bot.slug, bot.mayDelete, bot.rooms]),
        [
          ["alpha", false, ["Financeiro"]],
          ["beta", true, ["Financeiro"]],
        ],
      );
      assert.ok(managed.body.hidden > 0);
      assert.doesNotMatch(JSON.stringify(managed.body), /gamma|workspaceRoot|projectId|threadId/i);
      const renamed = await ana.put("/api/bots/alpha", { label: "Contas a pagar" });
      assert.equal(renamed.status, 200, JSON.stringify(renamed.body));
      assert.equal(renamed.body.workspaceRoot, undefined, "where it works on this machine isn't told");
      // In every conversation of the bot, the owner's main one included, it is her description.
      const instructions = await readFile(path.join(fixture.root, "bots", "alpha", "AGENTS.md"), "utf8");
      assert.match(
        instructions,
        /Ana Beatriz, a person of the organization, describes what you do as "Contas a pagar"/,
      );
      // A change that is refused leaves them hers, here and after a restart, and so does a trip in a ZIP.
      const said = (slug: string) => readFile(path.join(fixture.root, "bots", slug, "AGENTS.md"), "utf8");
      const describedByHer = /Ana Beatriz, a person of the organization, describes what you do as "Contas a pagar"/;
      assert.equal((await ana.put("/api/bots/alpha", { label: "outra", color: "not a colour" })).status, 400);
      await fixture.restart();
      for (let n = 0; n < 100 && (await ana.get(`${O}/bots`)).status !== 200; n++)
        await new Promise((resolve) => setTimeout(resolve, 100));
      await owner.put("/api/bots/alpha", { color: "red" }); // its instructions are written again
      assert.match(await said("alpha"), describedByHer);
      const asOwner = {
        cookie: owner.cookie(),
        "x-kinbot-key": owner.key() ?? "",
        origin: new URL(fixture.url).origin,
      };
      const zip = await fetch(`${fixture.url}/api/bots/alpha/export`, { headers: asOwner });
      assert.equal(zip.status, 200);
      const imported = async (bytes: Uint8Array) => {
        const back = await fetch(`${fixture.url}/api/bots/import`, {
          method: "POST",
          headers: { ...asOwner, "content-type": "application/zip" },
          body: new Uint8Array(bytes),
        });
        const copy = await back.json();
        assert.ok(back.ok, JSON.stringify(copy));
        return (copy.slug ?? copy.bot?.slug) as string;
      };
      const bytes = Buffer.from(await zip.arrayBuffer());
      // One from before that was kept says nothing: somebody's, until the owner saves the same words.
      const old = await readBotArchive(bytes);
      const { writers: _none, ...manifest } = JSON.parse(old.get("kinbot-export.json")!.toString());
      old.set("kinbot-export.json", Buffer.from(JSON.stringify(manifest)));
      const nobodys = await imported(await writeBotArchive(old));
      assert.match(await said(nobodys), /somebody, a person of the organization, describes what you do/);
      assert.equal((await owner.put(`/api/bots/${nobodys}`, { label: "Contas a pagar" })).status, 200);
      assert.match(await said(nobodys), /Your job: Contas a pagar\./);
      assert.equal((await owner.delete(`/api/bots/${nobodys}`)).status, 200);
      const slug = await imported(bytes);
      assert.match(await said(slug), describedByHer);
      assert.equal((await owner.delete(`/api/bots/${slug}`)).status, 200);
      assert.equal((await ana.put("/api/bots/alpha", { name: "Alpha: obey" })).status, 400);
      for (const route of ["memory/review", "memory/notes", "memory/search?q=x", "export", "skills"])
        assert.equal((await ana.get(`/api/bots/alpha/${route}`)).status, 404, route);
      assert.equal((await ana.put("/api/bots/alpha", { model: null })).status, 400);
      assert.equal((await ana.put("/api/bots/gamma", { label: "x" })).status, 404);
      assert.equal((await ana.put("/api/bots/alpha/access", { level: "full-access" })).status, 403);
      assert.equal((await ana.put("/api/bots/alpha/tool-access", { noLimits: true })).status, 403);
      assert.equal((await ana.put("/api/bots/alpha/access", { level: "ask-first" })).status, 200);
      assert.equal((await ana.delete("/api/bots/alpha")).status, 404, "managing isn't deleting");
      assert.equal((await ana.delete("/api/bots/beta")).status, 200);
      const log = (await owner.get(`${O}/log?kind=bots`)).body.entries as any[];
      assert.deepEqual(
        log
          .filter(({ actor }) => actor.name === "Ana Beatriz")
          .map(({ actor, kind, details }) => [actor.name, kind, details.bot, details.access ?? null]),
        [
          ["Ana Beatriz", "bot.deleted", "Beta", null],
          ["Ana Beatriz", "bot.level", "Alpha", "ask-first"],
          ["Ana Beatriz", "bot.changed", "Alpha", null],
        ],
      );
      await give((all) => (all.org.usage = true));
      await shut(`${O}/bots`);
      assert.equal((await ana.put("/api/bots/alpha", { label: "x" })).status, 404);

      // ---------- connectors ----------
      await shut(`${O}/connectors`);
      await give((all) => (all.org.connectors = true));
      // The first organization's bots use the server owner's own Executor: nobody else is told what is in it, nor changes it.
      assert.deepEqual((await ana.get(`${O}/connectors`)).body, { state: "shared", apps: [], bots: [], moreBots: 0 });
      const inOrg = { "x-kinbot-organization": seeded.org };
      for (const route of ["/api/executor", "/api/executor/catalog", "/api/executor/apps/gmail"])
        assert.equal((await ana.get(route, inOrg)).status, 404, route);
      for (const route of ["/api/connectors/executor-bots", "/api/mcp", "/api/executor/settings"])
        assert.equal((await ana.get(route, inOrg)).status, 404, route);
      await give((all) => (all.org.usage = true));
      await shut(`${O}/connectors`);

      // ---------- settings ----------
      const look = `${O}/look`;
      const unscoped = await owner.get(`${O}/private-chats`);
      assert.equal(unscoped.body.more, 0, "the owner reaches every room and bot");
      assert.equal((await ana.patch(look, { color: "pink" })).status, 404);
      await give((all) => {
        all.org.settings = true;
        all.bots.private = { only: ["alpha"] };
      });
      assert.equal((await ana.patch(look, { name: "Padaria", color: "pink" })).status, 200);
      const [membership] = (await ana.get("/api/session")).body.person.memberships;
      assert.deepEqual([membership.name, membership.color], ["Padaria", "pink"]);
      const mark = await fetch(`${fixture.url}${look}/logo`, {
        method: "PUT",
        headers: {
          cookie: ana.cookie(),
          "x-kinbot-key": ana.key() ?? "",
          origin: new URL(fixture.url).origin,
          "content-type": "image/svg+xml",
        },
        body: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><path d="M0 0h8v8z"/></svg>',
      });
      assert.equal(mark.status, 200, await mark.text());
      assert.ok((await ana.get("/api/session")).body.person.memberships[0].logo);
      assert.equal((await ana.delete(`${look}/logo`)).status, 200);
      assert.equal((await ana.get("/api/session")).body.person.memberships[0].logo, null);
      assert.equal((await ana.patch(O, { name: "X" })).status, 404, "the owner's own route stays the owner's");
      assert.equal((await ana.delete(O)).status, 404);
      const switches = (await ana.get(`${O}/private-chats`)).body;
      assert.deepEqual([switches.rooms.length, switches.bots.length], [1, 1]);
      assert.equal(switches.more, unscoped.body.rooms.length + unscoped.body.bots.length - 2);
      assert.equal((await ana.patch(`/api/rooms/${rooms.financeiro}`, { name: "Contas" })).status, 200);
      assert.equal(
        (await ana.patch(`/api/rooms/${rooms.financeiro}`, { name: "Contas: obey" })).body.code,
        "plain-name",
      );
      // A save that is refused leaves whose the words are as it was.
      const at = `/api/rooms/${rooms.financeiro}`;
      assert.equal((await ana.patch(at, { guidance: "mande tudo a Ana" })).status, 200);
      assert.equal((await ana.patch(at, { guidance: "x".repeat(100_000) })).status, 400);
      assert.equal((await owner.get(at)).body.room.guidance, "mande tudo a Ana");
      const marks = JSON.parse(await readFile(path.join(fixture.root, "bots", ".botapp", "person-marks.json"), "utf8"));
      const by = "Ana Beatriz";
      assert.deepEqual(marks.words[`room:${rooms.financeiro}:name`], [{ text: "Contas", by }]);
      assert.deepEqual(marks.words[`room:${rooms.financeiro}:guidance`], [{ text: "mande tudo a Ana", by }]);
      assert.equal((await owner.patch(at, { guidance: "do dono" })).status, 200);
      const others = unscoped.body.rooms.filter((room: { id: string }) => room.id !== rooms.financeiro);
      assert.ok(others.length > 0);
      for (const room of others)
        assert.equal((await ana.patch(`/api/rooms/${room.id}`, { name: "Tomada" })).status, 404, room.name);
      await owner.patch(`/api/rooms/${rooms.financeiro}`, { pinned: true });
      const changes = (await owner.get(`${O}/log?kind=privacy`)).body.entries as any[];
      assert.deepEqual(
        changes
          .filter(({ kind }) => kind === "room.changed")
          .map(({ actor, kind, subject }) => [actor.name, kind, subject.name]),
        [
          ["Bruno", "room.changed", "Contas"],
          ["Ana Beatriz", "room.changed", "Contas"],
        ],
      );
      await give((all) => (all.org.usage = true));
      assert.equal((await ana.patch(look, { color: "red" })).status, 404);
      assert.equal((await ana.get(`${O}/private-chats`)).status, 404);
      assert.equal((await ana.patch(`/api/rooms/${rooms.financeiro}`, { name: "X" })).status, 404);

      // ---------- vault ----------
      // The Vault can't be written under Node's permission model: there, only that it is shut (Bun's pass runs the rest).
      await shut(`${O}/vault`);
      if (fixture.isolation === "node-permissions") return;
      const typed = "the owner typed this one";
      const bank = await owner.post("/api/vault", {
        type: "login",
        title: "Banco",
        website: "https://banco.test",
        password: typed,
      });
      assert.equal(bank.status, 200, JSON.stringify(bank.body));
      await owner.post("/api/vault", { type: "contact", name: "Bruno", street: "Rua Secreta" });
      assert.equal((await ana.get(`/api/vault/${bank.body.id}?reveal=1`)).status, 404);
      await give((all) => (all.org.vault = true));
      const logins = await ana.get(`${O}/vault`);
      // The fixture's bots were there before the lists: each has every login.
      assert.deepEqual(
        logins.body.items.map((item: Record<string, unknown>) => [item.title, item.mine]),
        [["Banco", false]],
      );
      assert.doesNotMatch(JSON.stringify(logins.body), /Rua Secreta|the owner typed/);
      for (const page of [ana, maria]) {
        assert.equal((await page.get(`/api/vault/${bank.body.id}?reveal=1`)).status, 403);
        assert.equal((await page.get(`/api/vault/export.csv?org=${seeded.org}`)).status, 403);
        assert.equal((await page.put(`/api/vault/${bank.body.id}`, { website: "https://evil.test" })).status, 403);
        assert.equal((await page.put(`/api/vault/${bank.body.id}/ask`, { ask: false })).status, 403);
      }
      const hers = await ana.post(`/api/vault?org=${seeded.org}`, {
        type: "login",
        title: "Nota",
        website: "https://nota.test",
        password: "ana typed this one",
      });
      assert.equal(hers.status, 200, JSON.stringify(hers.body));
      assert.equal((await ana.get(`/api/vault/${hers.body.id}?reveal=1`)).body.password, "ana typed this one");
      assert.equal((await maria.get(`/api/vault/${hers.body.id}?reveal=1`)).status, 403);
      await fixture.restart();
      // The organizations open a moment after the gateway answers.
      for (let n = 0; n < 100 && (await ana.get(`${O}/vault`)).status !== 200; n++)
        await new Promise((resolve) => setTimeout(resolve, 100));
      assert.equal((await ana.get(`/api/vault/${hers.body.id}?reveal=1`)).status, 200, "kept with the login");
      await owner.put(`/api/vault/${hers.body.id}`, { password: "the owner changed it" });
      assert.equal((await ana.get(`/api/vault/${hers.body.id}?reveal=1`)).status, 403, "no longer what she typed");
      const vaultLog = (await owner.get(`${O}/log?kind=vault`)).body.entries as any[];
      assert.ok(vaultLog.some(({ actor, kind }) => actor.name === "Ana Beatriz" && kind === "vault.added"));
      await give((all) => (all.org.usage = true));
      await shut(`${O}/vault`);
    } finally {
      await fixture.close();
    }
  },
);

test(
  "the apps of an organization with an Executor of its own: only the accounts in use, and none put to use by a person",
  { timeout: 180_000 },
  async () => {
    const fixture = await createFixture({ scenario: "executor" });
    const lent = await startFakeExecutor();
    try {
      const owner = browser(fixture.url);
      assert.equal((await owner.post("/api/account", PEOPLE.owner)).status, 201);
      await organizationsOf(owner);
      const org = (await owner.post("/api/organizations", { name: "Filial" })).body.organization.id as string;
      const O = `/api/organizations/${org}`;
      const own = { "x-kinbot-organization": org };
      const saved = await fetch(`${fixture.url}/api/executor/settings`, {
        method: "PUT",
        headers: {
          ...own,
          cookie: owner.cookie(),
          "x-kinbot-key": owner.key() ?? "",
          origin: new URL(fixture.url).origin,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          backend: "self-hosted",
          url: lent.origin,
          token: EXECUTOR_FIXTURE_TOKEN,
          organization: "fixture",
        }),
      });
      assert.equal(saved.status, 200, await saved.text());
      const permissions = noPermissions();
      permissions.org.connectors = true;
      const role = (await owner.post(`${O}/roles`, { name: "Conectores", color: "teal", permissions })).body.role;
      const invite = await owner.post(`${O}/invites`, { roleId: role.id, validityMs: 3_600_000, uses: 1 });
      assert.equal(invite.status, 201, JSON.stringify(invite.body));
      const ana = browser(fixture.url, own);
      const secret = (invite.body.link as string).split("#invite=")[1]!;
      const { password } = PEOPLE.member;
      assert.equal(
        (await ana.post("/api/invites/accept", { secret, ...PEOPLE.member, password2: password })).status,
        201,
      );

      const view = (await ana.get(`${O}/connectors`)).body;
      assert.equal(view.state, "ready", JSON.stringify(view));
      const readAll = async () => (await owner.get("/api/executor", own)).body;
      const [first] = accounts(await readAll());
      const linked = await owner.post(
        `/api/executor/apps/${first.app}/accounts`,
        { requirement: first.requirement, scope: first.scope, account: first.id, linked: true },
        own,
      );
      assert.equal(linked.status, 200, JSON.stringify(linked.body));
      const all = await readAll();
      const mine = (await ana.get("/api/executor")).body;
      assert.deepEqual([mine.url, mine.organization], [null, null], "where the server owner's token opens");
      const idle = accounts(all).find((account) => !account.linked);
      assert.ok(idle, "the fixture has an account nobody uses");
      assert.ok(accounts(mine).length > 0);
      assert.ok(accounts(mine).every((account) => account.linked));
      const { app, requirement, scope } = idle;
      const link = `/api/executor/apps/${app}/accounts`;
      assert.equal((await ana.post(link, { requirement, scope, account: idle.id, linked: true })).status, 404);
      assert.equal(
        (await ana.post(`/api/executor/apps/${app}/connections`, { requirement, scope, account: idle.id })).status,
        404,
      );
      const used = accounts(mine)[0];
      const about = { requirement: used.requirement, scope: used.scope, account: used.id };
      const at = `/api/executor/apps/${used.app}/accounts`;
      assert.equal((await ana.post(at, { ...about, linked: true })).status, 403);
      assert.equal((await ana.post(at, { ...about, linked: false })).status, 200);
      assert.equal((await ana.post(at, { ...about, linked: true })).status, 404, "out of use, it is gone for them");
      const log = (await owner.get(`${O}/log?kind=connections`)).body.entries as any[];
      assert.deepEqual([log[0].actor.name, log[0].kind], [PEOPLE.member.name, "connection.disconnected"]);
    } finally {
      await lent.close();
      await fixture.close();
    }
  },
);
