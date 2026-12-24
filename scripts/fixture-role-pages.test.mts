// (custom roles) The pages a role opens, on the real gateway and the fake T3: who holds the switch gets in, everybody else (a member, a
// visitor, somebody of no role, an access key, a bot's key) finds nothing there, and it closes the moment the role loses it.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { browser } from "../server/account-testkit.mts";
import { noPermissions, type Permissions } from "../shared/permissions.mts";
import { createFixture } from "./fixture.mts";
import { PEOPLE, seedPeople } from "./fixture-people.mts";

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
      const hers = /Ana Beatriz, a person of the organization, describes what you do as "Contas a pagar"/;
      assert.equal((await ana.put("/api/bots/alpha", { label: "outra", color: "not a colour" })).status, 400);
      await fixture.restart();
      for (let n = 0; n < 100 && (await ana.get(`${O}/bots`)).status !== 200; n++)
        await new Promise((resolve) => setTimeout(resolve, 100));
      await owner.put("/api/bots/alpha", { color: "red" }); // its instructions are written again
      assert.match(await said("alpha"), hers);
      const asOwner = {
        cookie: owner.cookie(),
        "x-kinbot-key": owner.key() ?? "",
        origin: new URL(fixture.url).origin,
      };
      const zip = await fetch(`${fixture.url}/api/bots/alpha/export`, { headers: asOwner });
      assert.equal(zip.status, 200);
      const back = await fetch(`${fixture.url}/api/bots/import`, {
        method: "POST",
        headers: { ...asOwner, "content-type": "application/zip" },
        body: await zip.arrayBuffer(),
      });
      const copy = await back.json();
      assert.ok(back.ok, JSON.stringify(copy));
      const slug = copy.slug ?? copy.bot?.slug;
      assert.match(await said(slug), hers);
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
    } finally {
      await fixture.close();
    }
  },
);
