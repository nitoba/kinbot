// (#306) The gateway's link to the organizations (organizations-live.mts): nothing is checked until the first placing went
// through (and it is tried again when it fails), nor while there is one organization; a new room is placed where it was
// checked; a new bot replaces a removed one's row; a helper of a bot with no organization gets none.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { linkOrganizations } from "./organizations-live.mts";
import { openOrganizationsStore, type OrganizationsStore, type Unplaced } from "./organizations-store.mts";
import { later } from "./test-cleanup.mts";

const MIXED = [{ slug: "ana" }, { slug: "fin" }];

function setup(t: TestContext, { failures = 0, retryMs = 60_000 } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), "kinbot-orgs-live-"));
  later(t, () => rmSync(dir, { recursive: true, force: true }));
  let left = failures;
  let opened = 0;
  const today: Unplaced = { bots: [{ slug: "ana" }, { slug: "bia" }], rooms: [{ id: "sala" }] };
  const logged: string[] = [];
  const link = linkOrganizations({
    open: () => {
      opened++;
      const store = openOrganizationsStore(dir);
      // The first placings fail as a busy or full disk would make them.
      return {
        ...store,
        placeUnowned: (unplaced: Unplaced) => {
          if (left > 0) {
            left--;
            throw new Error("database is locked");
          }
          return store.placeUnowned(unplaced);
        },
      } as OrganizationsStore;
    },
    unplaced: async () => today,
    retryMs,
    log: (message) => logged.push(message),
  });
  later(t, () => link.close());
  return { link, today, logged, opens: () => opened };
}

test("a page that asks during the first placing waits for it, no longer than its limit; opening is said once", async (t) => {
  const held: (() => void)[] = [];
  const go = () => held.shift()!();
  let opens = 0;
  const dir = mkdtempSync(path.join(tmpdir(), "kinbot-orgs-live-"));
  later(t, () => rmSync(dir, { recursive: true, force: true }));
  const link = linkOrganizations({
    open: () => openOrganizationsStore(dir),
    unplaced: () => new Promise((resolve) => held.push(() => resolve({ bots: [], rooms: [] }))),
    onOpen: () => void opens++,
  });
  later(t, () => link.close());
  void link.place();
  await link.opening(20);
  assert.equal(link.store(), null, "it doesn't wait for ever");
  const answered = link.opening().then(() => link.store()?.count());
  go();
  assert.equal(await answered, 1);
  const again = link.place();
  go();
  await again;
  assert.equal(opens, 1);
});

test("until the first placing goes through there is no store and nothing is checked; it is tried again later", async (t) => {
  const { link, logged, opens } = setup(t, { failures: 1, retryMs: 20 });
  assert.equal(await link.place(), false);
  assert.equal(link.store(), null);
  assert.match(logged[0]!, /database is locked/);
  // A room with anyone in it is fine meanwhile: before, every room got "This room isn't in an organization".
  assert.equal(link.roomProblem({ id: "sala" }, MIXED), null);
  link.placeNewBot("nova"); // and a new bot waits for the placing
  // The retry a moment later places everything.
  for (let waited = 0; !link.store(); waited += 10) {
    assert.ok(waited < 5_000, "the retry placed them");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal(opens(), 2, "the failed store was closed and opened again");
  const store = link.store()!;
  assert.equal(store.list().length, 1);
  assert.equal(store.placedBotOrganization("ana"), store.list()[0]!.id);
});

test("with one organization nothing is checked; with two a new room is placed where it was checked", async (t) => {
  const { link } = setup(t);
  assert.equal(await link.place(), true);
  const store = link.store()!;
  const personal = store.list()[0]!;
  assert.equal(link.roomProblem({ id: "nova-sala" }, MIXED), null, "one organization: never a 409");
  assert.equal(store.roomPlaced("nova-sala"), false, "and nothing is written for it");
  assert.equal(link.roomHome({ id: "nova-sala" }), null, "every name is in the same place");

  const work = store.create("Empresa");
  store.placeBot("fin", work.id);
  store.switchTo(work.id);
  assert.match(link.roomProblem({ id: "mista" }, MIXED)!, /room's organization/);
  assert.equal(store.roomPlaced("mista"), false, "a refused room gets no row");
  assert.equal(link.roomProblem({ id: "trabalho" }, [{ slug: "fin" }]), null);
  assert.equal(store.roomOrganization("trabalho"), work.id, "registered in the same step as the check");
  assert.equal(link.roomHome({ id: "trabalho" }), work.id);
  assert.equal(link.roomHome({ id: "outra-conversa", parentId: "trabalho" }), work.id);
  // Switching back doesn't move it: it is checked against Empresa from now on.
  store.switchTo(personal.id);
  assert.equal(link.roomProblem({ id: "trabalho" }, [{ slug: "fin" }]), null);
  assert.match(link.roomProblem({ id: "trabalho" }, [{ slug: "ana" }])!, /room's organization/);
  // A discussion goes where its channel is, whatever the current one.
  assert.equal(link.roomProblem({ id: "conversa", parentId: "trabalho" }, [{ slug: "fin" }]), null);
  assert.equal(store.roomOrganization("conversa"), work.id);
});

test("a new bot replaces a removed one's row; a helper of a bot with no organization gets none", async (t) => {
  const { link } = setup(t);
  await link.place();
  const store = link.store()!;
  const personal = store.list()[0]!;
  const work = store.create("Empresa");
  store.switchTo(work.id);

  // A bot of Empresa removed while its row couldn't be forgotten, then a bot made in Pessoal with the same name.
  store.placeBot("ajudante", work.id);
  store.switchTo(personal.id);
  link.placeNewBot("ajudante");
  assert.equal(store.botOrganization("ajudante"), personal.id);
  // Removed the normal way: no row is left.
  link.forgetBot("ajudante");
  assert.equal(store.placedBotOrganization("ajudante"), null);

  // A helper goes with its maker; a maker with no row (only the owner reaches it) makes a helper with none.
  link.placeNewBot("filha", "ana");
  assert.equal(store.botOrganization("filha"), personal.id);
  link.placeNewBot("orfa", "sem-organizacao");
  assert.equal(store.placedBotOrganization("orfa"), null);
});
