// (custom roles) The pages a role opens, on the real gateway and the fake T3: who holds the switch gets in, everybody else (a member, a
// visitor, somebody of no role, an access key, a bot's key) finds nothing there, and it closes the moment the role loses it.
import assert from "node:assert/strict";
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
    } finally {
      await fixture.close();
    }
  },
);
