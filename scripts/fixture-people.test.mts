// The `people` scenario (organizations stage 2): the owner, a member, a visitor and an admin through the real gateway over the fake T3,
// each opening what their role opens and nothing else, so the screens can be tried locally (`node scripts/fixture.mts --scenario people`).
import assert from "node:assert/strict";
import { test } from "node:test";
import { browser } from "../server/account-testkit.mts";
import { createFixture } from "./fixture.mts";
import { PEOPLE, seedPeople } from "./fixture-people.mts";

type Json = any;

test(
  "the people scenario: each role opens what it should and the owner's routes stay shut to everyone invited",
  { timeout: 120_000 },
  async () => {
    const fixture = await createFixture({ scenario: "people" });
    try {
      const seeded = await seedPeople(fixture);
      const signIn = async (who: { email: string; password: string }) => {
        const page = browser(fixture.url);
        assert.equal((await page.post("/api/account/sign-in", who)).status, 200);
        return page;
      };
      const [ana, julia, maria] = await Promise.all([
        signIn(PEOPLE.member),
        signIn(PEOPLE.visitor),
        signIn(PEOPLE.admin),
      ]);

      // The session says who and where: each organization, the role, the rooms.
      const mine = async (page: typeof ana) => (await page.get("/api/session")).body.person.memberships[0] as Json;
      const [a, j, m] = [await mine(ana), await mine(julia), await mine(maria)];
      assert.deepEqual([a.role, a.name, a.owner.name], ["member", "Empresa", "Bruno"]);
      assert.deepEqual([a.roomIds.length, j.roomIds.length, m.roomIds.length], [2, 1, 3]);
      assert.deepEqual([j.role, m.role], ["visitor", "admin"]);

      // Rooms: their own only, and a visitor reads without writing.
      const roomsOf = async (page: typeof ana) =>
        ((await page.get("/api/rooms")).body.rooms as Json[]).map((room) => room.name).toSorted();
      assert.deepEqual(await roomsOf(ana), ["Fechamento mensal", "Financeiro"]);
      assert.deepEqual(await roomsOf(julia), ["Relatórios"]);
      assert.equal(
        (await ana.post(`/api/rooms/${seeded.rooms.financeiro}/messages`, { text: "oi", mentions: [] })).status,
        202,
      );
      assert.equal(
        (await julia.post(`/api/rooms/${seeded.rooms.relatorios}/messages`, { text: "oi", mentions: [] })).status,
        404,
      );
      assert.equal(
        (await julia.get(`/api/rooms/${seeded.rooms.financeiro}`)).status,
        404,
        "a room they weren't given is not there",
      );

      // What is the owner's is not there for them: the bots, the settings, T3 itself.
      for (const page of [ana, julia, maria])
        for (const route of [
          "/api/bots",
          "/api/settings",
          "/api/config",
          "/api/organizations",
          "/t3/.well-known/t3/environment",
        ])
          assert.equal((await page.get(route)).status, 404, route);

      // The people's page is for admins (and the owner): a member's address for it is "Not found".
      const people = `/api/organizations/${seeded.org}/people`;
      assert.equal((await ana.get(people)).status, 404);
      const listed = (await maria.get(people)).body.people as Json[];
      assert.deepEqual(
        listed.map((person) => person.email).toSorted(),
        [PEOPLE.owner.email, PEOPLE.member.email, PEOPLE.visitor.email, PEOPLE.admin.email].toSorted(),
      );
      assert.equal(listed.find((person) => person.email === PEOPLE.owner.email).serverOwner, true);
      assert.equal(((await maria.get(`/api/organizations/${seeded.org}/invites`)).body.invites as Json[]).length, 1);

      // The unused link opens its page without any sign-in.
      const info = await browser(fixture.url).get("/api/invites/info", {
        "x-kinbot-invite": seeded.inviteLink.split("#invite=")[1]!,
      });
      assert.equal(info.status, 200);
      assert.deepEqual(
        [info.body.role, info.body.invitedBy.name, info.body.invitedBy.serverOwner, info.body.usesLeft],
        ["member", "Bruno", true, 3],
      );

      // Taking the member out ends their access at once, and the owner's session is untouched.
      const listedAna = listed.find((person) => person.email === PEOPLE.member.email);
      assert.equal((await seeded.ownerPage.delete(`${people}/${listedAna.id}`)).status, 200);
      assert.equal((await ana.get("/api/rooms")).status, 401);
      assert.equal((await seeded.ownerPage.get("/api/bots")).status, 200);
    } finally {
      await fixture.close();
    }
  },
);
