// (custom roles) A person's routine on the real gateway and the fake T3: while it runs, the bot's tools do what that person may; what
// the bot makes for them is theirs; it is paused when they lose Routines, and the server's owner takes it over.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { ANA, browser } from "../server/account-testkit.mts";
import { createFixture } from "./fixture.mts";

const cli = fileURLToPath(new URL("../server/cli.mts", import.meta.url));
const BRUNO = { name: "Bruno", email: "bruno@example.com", password: "bruno has a password" };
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

test(
  "a person's routine runs as them, is paused with their access, and is taken over",
  { timeout: 120_000 },
  async () => {
    process.env.FIXTURE_ACCOUNT = "setup";
    const fixture = await createFixture({ scenario: "routines" });
    delete process.env.FIXTURE_ACCOUNT;
    // T3's own tools, behind the gateway's.
    const reached: string[] = [];
    const tools = http.createServer(async (req, res) => {
      let text = "";
      for await (const chunk of req) text += chunk;
      const { id, params } = JSON.parse(text);
      reached.push(params.name);
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ jsonrpc: "2.0", id, result: { structuredContent: { task: { id: "routine-made" } } } }));
    });
    await new Promise<void>((resolve) => tools.listen(0, "127.0.0.1", resolve));
    try {
      const link = spawnSync(process.execPath, [cli, "setup-link"], {
        env: {
          PATH: process.env.PATH!,
          HOME: path.join(fixture.root, "home"),
          USERPROFILE: path.join(fixture.root, "home"), // os.homedir() on Windows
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
      const org = (await owner.get("/api/organizations")).body.organizations[0].id as string;
      const roles = `/api/organizations/${org}/roles`;
      await until(async () => (await owner.get(roles)).status === 200, "the organizations");
      const role = await owner.post(roles, {
        name: "Rotinas",
        color: "teal",
        permissions: { org: { routines: true } },
      });
      assert.equal(role.status, 201, JSON.stringify(role.body));
      const invite = await owner.post(`/api/organizations/${org}/invites`, {
        roleId: role.body.role.id,
        validityMs: 3_600_000,
        uses: 1,
      });
      const bruno = browser(fixture.url);
      const secret = (invite.body.link as string).split("#invite=")[1]!;
      const joined = await bruno.post("/api/invites/accept", { secret, ...BRUNO, password2: BRUNO.password });
      assert.equal(joined.status, 201, JSON.stringify(joined.body));
      const { people } = (await owner.get(`/api/organizations/${org}/people`)).body;
      const personId = people.find((one: { name: string }) => one.name === "Bruno").id as string;

      // The sweep, which is running in T3, is Bruno's.
      const author = { personId, name: "Bruno", orgId: org, bot: "alpha" };
      writeFileSync(
        path.join(fixture.root, "bots", ".botapp", "routine-authors.json"),
        JSON.stringify({ version: 1, tasks: { "routine-sweep": { author, at: 1 } }, pending: {}, starts: {} }),
      );
      await fixture.restart();
      const authors = async () => (await owner.get("/api/routine-authors")).body.tasks;
      await until(async () => Boolean((await authors())?.["routine-sweep"]?.paused === null), "whose the routine is");
      assert.equal((await bruno.get("/api/routine-authors")).status, 404, "the page is the server owner's");

      // The bot's tools, as T3's relay opens them for its session.
      const home = path.join(fixture.root, "home");
      const info = readdirSync(home, { recursive: true, encoding: "utf8" }).find((one) =>
        one.endsWith("t3-tools.json"),
      );
      const relay = JSON.parse(readFileSync(path.join(home, info!), "utf8")) as { url: string; secret: string };
      const session = {
        token: "c".repeat(64),
        cwd: path.join(fixture.root, "bots", "alpha"),
        threadId: "thread-routine-sweep",
        endpoint: `http://127.0.0.1:${(tools.address() as AddressInfo).port}/mcp`,
        authorization: "Bearer T3",
        up: [],
      };
      const owners = { ...session, token: "d".repeat(64), threadId: "thread-alpha" };
      for (const one of [session, owners])
        assert.equal((await post(`${relay.url}/session`, relay.secret, one)).status, 200);
      const call = async (name: string, args: object, as = session) =>
        (
          await (
            await post(relay.url, as.token, {
              jsonrpc: "2.0",
              id: 1,
              method: "tools/call",
              params: { name, arguments: args },
            })
          ).json()
        ).result as { isError?: boolean; content?: { text: string }[] };
      const refused = await call("watch_pull_request", { number: 1 });
      assert.match(refused.content?.[0]?.text ?? "", /only an admin of the organization/, "what Bruno may not start");
      assert.deepEqual(reached, []);
      const beside = await call("watch_pull_request", { number: 1 }, owners);
      assert.ok(!beside.isError, `the owner's own conversation at the same moment: ${JSON.stringify(beside)}`);
      reached.length = 0;
      const saved = await call("schedule_task", {
        prompt: "Every hour",
        schedule: { type: "interval", everyMs: 3_600_000 },
      });
      assert.ok(!saved.isError, JSON.stringify(saved));
      assert.deepEqual((await authors())["routine-made"], { name: "Bruno", paused: null }, "and what it makes is his");

      // He loses Routines: off in T3 at once, with the reason, and it stays his until someone takes it.
      const sweep = async () => {
        const seen = (await (await fetch(`http://127.0.0.1:${fixture.t3Port}/fixture/interactions`)).json()) as any;
        return seen.tasks.find((task: { id: string }) => task.id === "routine-sweep").enabled as boolean;
      };
      assert.equal(await sweep(), true);
      const changed = await owner.patch(`${roles}/${role.body.role.id}`, { permissions: { org: {} }, version: 1 });
      assert.equal(changed.status, 200, JSON.stringify(changed.body));
      await until(async () => !(await sweep()), "the routine paused in T3");
      assert.deepEqual((await authors())["routine-sweep"], { name: "Bruno", paused: "no-permission" });

      const hook = await owner.post("/api/webhooks/routine-sweep", {});
      assert.equal(hook.status, 409);
      assert.match(hook.body.error, /the person it runs for left the organization or may no longer have routines/);

      const taken = await owner.post("/api/routine-authors/routine-sweep/take-over", {});
      assert.equal(taken.status, 200, JSON.stringify(taken.body));
      assert.equal(taken.body.tasks["routine-sweep"], undefined);
      assert.equal(await sweep(), true);
      const logged = async () =>
        ((await owner.get(`/api/organizations/${org}/log?kind=routines`)).body.entries as any[])
          .toReversed()
          .map(({ actor, kind, details }) => [actor.name, kind, details.bot]);
      await until(async () => (await logged()).length > 1, "the routines in the log");
      assert.deepEqual(
        await logged(),
        [
          ["Atlas", "routine.created", "Atlas"], // The first thing done since a restart: the bot by its name, not its id
          [ANA.name, "routine.taken-over", "Atlas"],
        ],
        "one entry each",
      );
      // The run T3 still has going was fired while it was Bruno's: taking the routine over doesn't make that run the owner's.
      reached.length = 0;
      const after = async () => (await call("watch_pull_request", { number: 1 })).content?.[0]?.text ?? "";
      assert.match(await after(), /only an admin of the organization/, "his run, after the routine is the owner's");
      await fixture.restart();
      const again = JSON.parse(readFileSync(path.join(home, info!), "utf8")) as { url: string; secret: string };
      relay.url = again.url;
      for (const one of [session, owners])
        await until(async () => (await post(`${again.url}/session`, again.secret, one)).status === 200, "the session");
      await until(async () => (await owner.get(roles)).status === 200, "the organizations again");
      assert.match(await after(), /only an admin of the organization/, "and after a restart");
      assert.deepEqual(reached, []);
      assert.ok(
        !(await call("watch_pull_request", { number: 1 }, owners)).isError,
        "the owner's conversation: as before",
      );
    } finally {
      tools.closeAllConnections();
      tools.close();
      await fixture.close();
    }
  },
);
