// (custom roles) What a bot reads for a person, on the real gateway and the fake T3: the bot's project holds the owner's chat, a room and
// somebody's private chat, and T3's tools serve them all. A custom role, a built-in admin and an organization's owner each get only what
// they may read at that moment; the server's owner gets everything, as before.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { ANA, browser, organizationsOf } from "../server/account-testkit.mts";
import { createFixture } from "./fixture.mts";

const cli = fileURLToPath(new URL("../server/cli.mts", import.meta.url));
const until = async (check: () => Promise<boolean>, label: string) => {
  for (let waited = 0; waited < 20_000; waited += 100) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.fail(`timed out waiting for ${label}`);
};
const post = (at: string, bearer: string, body: unknown) =>
  fetch(at, {
    method: "POST",
    headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });

/** Alpha's threads in the fake T3, and what each one is here. Dev is another bot. */
const OWNERS = "thread-alpha";
const SHARED = "thread-routine-digest";
const CALLER = "thread-routine-sweep";
const OTHER_BOT = "thread-dev";
/** When what is read was said, after the room's oldest message. */
const SAID = "2026-12-02T00:00:00Z";
const words = (threadId: string) => `SENTINEL of ${threadId}`;

test("a bot reads for a person only what that person may read", { timeout: 240_000 }, async () => {
  process.env.FIXTURE_ACCOUNT = "setup";
  const fixture = await createFixture({ scenario: "routines" });
  delete process.env.FIXTURE_ACCOUNT;
  const reached: string[] = [];
  const tools = http.createServer(async (req, res) => {
    let text = "";
    for await (const chunk of req) text += chunk;
    const { id, params } = JSON.parse(text);
    reached.push(params.name);
    const threads = [OWNERS, SHARED, CALLER].map((threadId) => ({ threadId, projectId: "project-alpha" }));
    const answers: Record<string, unknown> = {
      t3_thread_read: {
        thread: { threadId: params.arguments.threadId },
        items: [
          { type: "assistant_message", text: words(params.arguments.threadId), updatedAt: SAID },
          { type: "assistant_message", text: "BEFORE THE START OVER", updatedAt: "2020-01-01T00:00:00Z" },
        ],
      },
      t3_thread_list: {
        projectId: "project-alpha",
        threads: threads.map((one) => ({ ...one, title: words(one.threadId) })),
        nextCursor: 10,
        total: 41,
      },
      t3_thread_search: {
        matches: threads.map((one) => ({ ...one, snippet: words(one.threadId), messageCreatedAt: SAID })),
      },
      list_scheduled_tasks: {
        tasks: threads.map(({ threadId, projectId }) => ({
          scheduledTaskId: `task-${threadId}`,
          boundThreadId: threadId,
          projectId,
          prompt: words(threadId),
        })),
      },
    };
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ jsonrpc: "2.0", id, result: { structuredContent: answers[params.name] } }));
  });
  await new Promise<void>((resolve) => tools.listen(0, "127.0.0.1", resolve));
  try {
    const appDir = path.join(fixture.root, "bots", ".botapp");
    const home = path.join(fixture.root, "home");
    const link = spawnSync(process.execPath, [cli, "setup-link"], {
      env: {
        PATH: process.env.PATH!,
        HOME: home,
        USERPROFILE: home, // os.homedir() on Windows
        BOTS_ROOT: path.join(fixture.root, "bots"),
        PORT: new URL(fixture.url).port,
        TMPDIR: process.env.TMPDIR ?? "/var/tmp",
      },
      encoding: "utf8",
    });
    assert.equal(link.status, 0, link.stderr);
    const owner = browser(fixture.url);
    const token = new URL(link.stdout.trim().split("\n")[0]!).hash.split("=")[1];
    assert.equal((await owner.post("/api/account", { ...ANA, token })).status, 201);
    const org = (await organizationsOf(owner))[0]!.id;
    const roles = `/api/organizations/${org}/roles`;
    await until(async () => (await owner.get(roles)).status === 200, "the organizations");
    const made = await owner.post("/api/rooms", { name: "cofre", members: ["alpha", "dev"] });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    const room = made.body.room.id as string;
    const role = await owner.post(roles, {
      name: "Rotinas",
      color: "teal",
      permissions: { org: { routines: true } },
    });
    assert.equal(role.status, 201, JSON.stringify(role.body));
    const join = async (name: string, asked: object) => {
      const invite = await owner.post(`/api/organizations/${org}/invites`, {
        ...asked,
        validityMs: 3_600_000,
        uses: 1,
      });
      assert.equal(invite.status, 201, JSON.stringify(invite.body));
      const password = `${name} has a password`;
      const joined = await browser(fixture.url).post("/api/invites/accept", {
        secret: (invite.body.link as string).split("#invite=")[1]!,
        name,
        email: `${name.toLowerCase()}@example.com`,
        password,
        password2: password,
      });
      assert.equal(joined.status, 201, JSON.stringify(joined.body));
      const { people } = (await owner.get(`/api/organizations/${org}/people`)).body;
      return people.find((one: { name: string }) => one.name === name).id as string;
    };
    const rita = await join("Rita", { roleId: role.body.role.id });
    const ada = await join("Ada", { role: "admin" });
    const olga = await join("Olga", { role: "admin" });
    const raised = await owner.patch(`/api/organizations/${org}/people/${olga}`, { role: "owner" });
    assert.equal(raised.status, 200, JSON.stringify(raised.body));

    let url = "";
    const session = {
      token: "c".repeat(64),
      cwd: path.join(fixture.root, "bots", "alpha"),
      threadId: CALLER,
      endpoint: `http://127.0.0.1:${(tools.address() as AddressInfo).port}/mcp`,
      authorization: "Bearer T3",
      up: [],
    };
    /** The gateway again, with the shared thread as `as` and the run going on in T3 this person's (null: the server owner's). */
    const world = async (as: "room" | { privateOf: string }, personId: string | null) => {
      await fixture.stop(); // a running one holds the database, and may save its own over what is written here
      const db = new DatabaseSync(path.join(appDir, "kinbot.db"));
      const { data } = db.prepare("SELECT data FROM rooms WHERE id = ?").get(room) as { data: string };
      const kept = JSON.parse(data);
      kept.members[0].threadId = as === "room" ? SHARED : null;
      const turn = {
        id: "t-1",
        at: "2026-12-01T00:00:00Z",
        text: "hi",
        mentions: [],
        replyTo: null,
        status: "done",
        runs: [],
      };
      kept.turns = [turn];
      db.prepare("UPDATE rooms SET data = ? WHERE id = ?").run(JSON.stringify(kept), room);
      db.close();
      const chat = as !== "room" && {
        ...kept,
        id: "dm_0123456789",
        members: [{ ...kept.members[0], threadId: SHARED }],
        privateChat: { orgId: org, personId: as.privateOf, personName: "x", slug: "alpha" },
      };
      writeFileSync(path.join(appDir, "private-chats.json"), JSON.stringify({ version: 1, rooms: chat ? [chat] : [] }));
      const author = { personId, name: "x", orgId: org, bot: "alpha" };
      writeFileSync(
        path.join(appDir, "routine-authors.json"),
        JSON.stringify({
          version: 1,
          tasks: personId ? { "routine-sweep": { author, at: 1 } } : {},
          pending: {},
          starts: {},
        }),
      );
      await fixture.restart();
      const file = readdirSync(home, { recursive: true, encoding: "utf8" }).find((one) =>
        one.endsWith("t3-tools.json"),
      );
      const relay = JSON.parse(readFileSync(path.join(home, file!), "utf8")) as { url: string; secret: string };
      url = relay.url;
      await until(async () => (await post(`${url}/session`, relay.secret, session)).status === 200, "the session");
      await until(async () => (await owner.get(roles)).status === 200, "the organizations again");
    };
    const call = async (name: string, args: object = {}) =>
      JSON.stringify(
        (
          await (
            await post(url, session.token, {
              jsonrpc: "2.0",
              id: 1,
              method: "tools/call",
              params: { name, arguments: args },
            })
          ).json()
        ).result,
      );
    /** The conversations whose words come back, by any of the tools; every tool has to agree. */
    const sees = async (label: string) => {
      const read: string[] = [];
      const all = [OWNERS, SHARED, CALLER];
      for (const threadId of [...all, OTHER_BOT])
        if ((await call("t3_thread_read", { threadId })).includes(words(threadId))) read.push(threadId);
      for (const [name, args] of [
        ["t3_thread_list", {}],
        ["t3_thread_search", { query: "SENTINEL" }],
        ["list_scheduled_tasks", {}],
      ] as const) {
        const said = await call(name, args);
        assert.deepEqual(
          all.filter((threadId) => said.includes(threadId)),
          read,
          `${label}: ${name} shows what can be read`,
        );
        if (read.length < all.length)
          assert.doesNotMatch(said, /41|nextCursor/, `${label}: ${name} counts nothing hidden`);
      }
      return read;
    };

    for (const [who, personId] of [
      ["a custom role", rita],
      ["a built-in admin", ada],
      ["an organization's owner", olga],
    ] as const) {
      await world({ privateOf: "somebody-else" }, personId);
      assert.deepEqual(await sees(who), [CALLER], `${who}: not the owner's chat, nor somebody's private one`);
    }
    await world({ privateOf: olga }, olga);
    assert.deepEqual(await sees("her own chat"), [SHARED, CALLER]);

    await world("room", ada);
    assert.deepEqual(await sees("an admin, a room"), [SHARED, CALLER], "an admin reads every room");
    await world("room", rita);
    assert.deepEqual(await sees("a room she isn't given"), [CALLER]);
    const wider = await owner.patch(`${roles}/${role.body.role.id}`, {
      permissions: { org: { routines: true }, rooms: { read: { only: [room] } } },
      version: 1,
    });
    assert.equal(wider.status, 200, JSON.stringify(wider.body));
    assert.deepEqual(await sees("the same room, given"), [SHARED, CALLER], "as her role is now");
    assert.doesNotMatch(await call("t3_thread_read", { threadId: SHARED }), /BEFORE THE START OVER/);
    reached.length = 0;
    assert.match(await call("t3_thread_read", { threadId: SHARED, view: "activity" }), /only the messages/);
    assert.deepEqual(reached, [], "T3 never got it");
    await call("run_scheduled_task_now", { taskId: "routine-sweep" });
    assert.deepEqual(reached, ["run_scheduled_task_now"], "a routine of a conversation she may read");

    await world({ privateOf: "somebody-else" }, null);
    assert.deepEqual(await sees("the server's owner"), [OWNERS, SHARED, CALLER]);
  } finally {
    tools.closeAllConnections();
    tools.close();
    await fixture.close();
  }
});
