// (#306) The organizations' registry: the first start on a new install and on one in use, a start after it, a second
// organization, and the owner's choice of which one the app shows.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import {
  ORGANIZATIONS_DB,
  OrganizationError,
  OrganizationsTooNew,
  openOrganizationsStore,
  organizationName,
} from "./organizations-store.mts";
import { later } from "./test-cleanup.mts";

function keysDir(t: TestContext) {
  const dir = mkdtempSync(path.join(tmpdir(), "kinbot-orgs-"));
  later(t, () => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function open(t: TestContext, dir = keysDir(t)) {
  let n = 0;
  let clock = Date.parse("2026-12-14T10:00:00Z");
  const store = openOrganizationsStore(dir, {
    newId: () => `org_${String(++n).padStart(12, "0")}`,
    now: () => new Date((clock += 1000)).toISOString(),
  });
  later(t, () => store.close());
  return { store, dir };
}

const today = {
  bots: [{ slug: "ana" }, { slug: "bia" }, { slug: "casa" }],
  // a discussion listed before its channel still goes where the channel is
  rooms: [{ id: "talk1", parentId: "chan1" }, { id: "chan1" }, { id: "chan2", parentId: null }],
};

test("a new install: the first start makes the first organization, the owner's current one", (t) => {
  const { store, dir } = open(t);
  const { organization, placed } = store.placeUnowned({ bots: [], rooms: [] });
  assert.equal(placed, true);
  assert.deepEqual(store.list(), [organization]);
  assert.equal(organization.personal, true);
  assert.equal(organization.name, null, "named in the owner's language until renamed");
  assert.equal(store.current()?.id, organization.id);
  if (process.platform !== "win32") assert.equal(statSync(path.join(dir, ORGANIZATIONS_DB)).mode & 0o777, 0o600);
});

test("an install in use: every bot and room goes in the first organization, routines with their bots", (t) => {
  const { store } = open(t);
  const { organization } = store.placeUnowned(today);
  for (const bot of today.bots) assert.equal(store.botOrganization(bot.slug), organization.id);
  for (const room of today.rooms) {
    assert.equal(store.roomPlaced(room.id), true, room.id);
    assert.equal(store.roomOrganization(room.id), organization.id);
  }
  assert.deepEqual(store.counts().get(organization.id), { bots: 3, rooms: 3 });
});

test("run again, the step changes nothing placed, makes no second organization, and places what is new", (t) => {
  const dir = keysDir(t);
  const first = open(t, dir).store;
  const { organization } = first.placeUnowned(today);
  first.close();
  const again = open(t, dir).store;
  const rerun = again.placeUnowned({ bots: [...today.bots, { slug: "nova" }], rooms: today.rooms });
  assert.equal(rerun.organization.id, organization.id);
  assert.equal(again.list().length, 1);
  assert.equal(again.botOrganization("nova"), organization.id);
  assert.deepEqual(again.counts().get(organization.id), { bots: 4, rooms: 3 });
});

test("with two organizations, a bot or room without a row belongs to none: only the server's owner reaches it", (t) => {
  const { store } = open(t);
  const { organization: personal } = store.placeUnowned(today);
  // With one organization, even a bot nobody placed yet is in it.
  assert.equal(store.botOrganization("unplaced"), personal.id);
  const work = store.create("Empresa");
  assert.equal(store.botOrganization("unplaced"), null);
  assert.equal(store.roomOrganization("unplaced-room"), null);
  // The step on a later start no longer guesses.
  assert.equal(store.placeUnowned({ bots: [{ slug: "unplaced" }], rooms: [] }).placed, false);
  assert.equal(store.botOrganization("unplaced"), null);
  // What was placed stays where it was.
  assert.equal(store.botOrganization("ana"), personal.id);
  // A new bot is placed once; placing it again elsewhere changes nothing (moving bots isn't allowed yet).
  store.placeBot("nova", work.id);
  store.placeBot("nova", personal.id);
  assert.equal(store.botOrganization("nova"), work.id);
  store.placeRoom("sala", work.id);
  assert.equal(store.roomOrganization("sala"), work.id);
  assert.throws(() => store.placeBot("x", "org_missing"), OrganizationError);
});

test("a removed bot leaves its organization, and a new bot in a free folder replaces a removed one's row", (t) => {
  const { store } = open(t);
  const { organization: personal } = store.placeUnowned(today);
  const work = store.create("Empresa");
  store.placeBot("nova", work.id);
  // Removed: a bot made later with its name isn't in Empresa.
  store.forgetBot("nova");
  assert.equal(store.botOrganization("nova"), null);
  // A row left behind (a removal whose forgetting failed) is replaced only for a bot made in a folder no bot had.
  store.placeBot("velha", work.id);
  store.placeBot("velha", personal.id);
  assert.equal(store.botOrganization("velha"), work.id, "without `fresh`, a bot keeps its row");
  store.placeBot("velha", personal.id, { fresh: true });
  assert.equal(store.botOrganization("velha"), personal.id);
});

test("with two organizations, a bot seen later is placed only when it was made after the first start", (t) => {
  const { store } = open(t);
  const { organization: personal } = store.placeUnowned(today); // the first start: 10:00:01
  const work = store.create("Empresa");
  store.switchTo(work.id);
  const after = "2026-12-14T11:00:00.000Z";
  store.placeUnowned({
    bots: [
      { slug: "antiga", createdAt: "2026-01-01T00:00:00Z" }, // missed by the first start: nobody chose for it
      { slug: "sem-data" },
      { slug: "nova", createdAt: after }, // made since, its placing failed: where a new bot goes
      { slug: "ajudante", createdAt: after, createdBy: "ana" }, // a helper goes with its maker
      { slug: "ajudante-de-antiga", createdAt: after, createdBy: "antiga" }, // its maker has none: neither has it
    ],
    rooms: [],
  });
  assert.equal(store.botOrganization("antiga"), null);
  assert.equal(store.botOrganization("sem-data"), null);
  assert.equal(store.botOrganization("nova"), work.id);
  assert.equal(store.botOrganization("ajudante"), personal.id);
  assert.equal(store.botOrganization("ajudante-de-antiga"), null);
  assert.equal(store.placedBotOrganization("ana"), personal.id);
  assert.equal(store.placedBotOrganization("antiga"), null);
});

test("while the first organization has no name, no other can take the name it is shown with", (t) => {
  const { store } = open(t);
  const { organization: personal } = store.placeUnowned({ bots: [], rooms: [] });
  for (const name of ["Personal", "pessoal", "PESSOAL"])
    assert.throws(
      () => store.create(name),
      (error: OrganizationError) => error.status === 409,
      name,
    );
  const work = store.create("Empresa");
  assert.throws(
    () => store.rename(work.id, "Pessoal"),
    (error: OrganizationError) => error.status === 409,
  );
  assert.equal(store.rename(personal.id, "Pessoal").name, "Pessoal", "the first one may take it");
  store.rename(personal.id, "Casa");
  assert.equal(store.create("Personal").name, "Personal", "once renamed, the name is free");
});

test("create, rename and switch, with names checked", (t) => {
  const { store } = open(t);
  assert.throws(
    () => store.create("Empresa"),
    (error: OrganizationError) => error.status === 409,
  ); // no first one yet
  const { organization: personal } = store.placeUnowned({ bots: [], rooms: [] });
  const work = store.create("  Empresa \n Nova ");
  assert.equal(work.name, "Empresa Nova");
  assert.equal(work.personal, false);
  assert.deepEqual(
    store.list().map((organization) => organization.id),
    [personal.id, work.id],
  );
  assert.throws(
    () => store.create("empresa nova"),
    (error: OrganizationError) => error.status === 409,
  );
  assert.throws(() => store.create("   "), OrganizationError);
  assert.throws(() => store.create("x".repeat(61)), OrganizationError);
  assert.throws(() => store.create(42), OrganizationError);
  assert.equal(store.rename(personal.id, "Casa").name, "Casa");
  assert.equal(store.rename(personal.id, "casa").name, "casa", "its own name, in other letters, is fine");
  assert.throws(
    () => store.rename(work.id, "CASA"),
    (error: OrganizationError) => error.status === 409,
  );
  assert.throws(
    () => store.rename("org_missing", "X"),
    (error: OrganizationError) => error.status === 404,
  );
  assert.equal(store.current()?.id, personal.id, "a new organization doesn't change what the app shows");
  assert.equal(store.switchTo(work.id).id, work.id);
  assert.equal(store.current()?.id, work.id);
  assert.throws(
    () => store.switchTo("org_missing"),
    (error: OrganizationError) => error.status === 404,
  );
  assert.equal(organizationName("é".repeat(60)), "é".repeat(60));
});

test("a file from a newer version is refused", (t) => {
  const dir = keysDir(t);
  open(t, dir).store.close();
  const raw = new DatabaseSync(path.join(dir, ORGANIZATIONS_DB));
  raw.exec("PRAGMA user_version = 99");
  raw.close();
  assert.throws(() => openOrganizationsStore(dir), OrganizationsTooNew);
});

test("every change checks the keys' folder first", (t) => {
  const dir = keysDir(t);
  let checks = 0;
  const store = openOrganizationsStore(dir, { beforeWrite: () => void checks++ });
  later(t, () => store.close());
  const opened = checks;
  store.placeUnowned({ bots: [], rooms: [] });
  store.create("Empresa");
  assert.equal(checks, opened + 2);
});
