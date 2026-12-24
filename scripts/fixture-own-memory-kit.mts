// What the tests of a bot's memory in two parts do with a fixture (server/own-memory.mts): the owner's account, a bot that can serve people in
// a room, what it remembers, and the people who come in.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ANA, browser } from "../server/account-testkit.mts";
import type { createFixture } from "./fixture.mts";

const cli = fileURLToPath(new URL("../server/cli.mts", import.meta.url));
export const until = async (check: () => Promise<boolean> | boolean, label: string, ms = 45_000) => {
  for (let waited = 0; waited < ms; waited += 100) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.fail(`timed out waiting for ${label}`);
};
export const OWNERS = "thread-alpha";
const entry = (id: string, text: string, threadId: string | null) => ({
  id,
  text,
  label: null,
  group: null,
  status: "active",
  author: "bot",
  source: { kind: "chat", label: "x", threadId },
  createdAt: "2026-12-01T00:00:00Z",
  updatedAt: "2026-12-01T00:00:00Z",
  runId: null,
});

/** Alpha, as a bot that people can talk to, with the owner signed in and a room of theirs. */
export async function servingAlpha(fixture: Awaited<ReturnType<typeof createFixture>>) {
  const home = path.join(fixture.root, "home");
  const bots = path.join(fixture.root, "bots");
  const bin = path.join(home, ".kinbot", "bin");
  const alpha = path.join(bots, "alpha");
  const link = spawnSync(process.execPath, [cli, "setup-link"], {
    env: {
      PATH: process.env.PATH!,
      HOME: home,
      USERPROFILE: home, // os.homedir() on Windows
      BOTS_ROOT: bots,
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
  const made = await owner.post("/api/rooms", { name: "obra", members: ["alpha", "beta"] });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const room = made.body.room.id as string;

  mkdirSync(bin, { recursive: true });
  const wrapper = path.join(bin, "kinbot-claude");
  writeFileSync(wrapper, "#!/bin/sh\nBWRAP='/usr/bin/bwrap'\nSETUP='0123456789abcdef'\n");
  writeFileSync(
    path.join(bin, "isolation-state.json"),
    JSON.stringify({
      enabled: true,
      previous: { claudeAgent: null, fixture: null },
      // The fixture's bots run on an account of its own, which here is one of Claude's that Kinbot starts.
      wrappers: { claudeAgent: { wrapper, claude: "/opt/claude" }, fixture: { wrapper, claude: "/opt/claude" } },
    }),
  );
  const keys = path.dirname(
    path.join(
      home,
      readdirSync(home, { recursive: true, encoding: "utf8" }).find((one) => one.endsWith("t3-tools.json"))!,
    ),
  );
  const settings = path.join(keys, "bot-settings.json");
  const saved = JSON.parse(readFileSync(settings, "utf8"));
  writeFileSync(settings, JSON.stringify({ ...saved, alpha: { model: { instanceId: "claudeAgent", model: "opus" } } }));
  process.env.FIXTURE_CLAUDE_BINARY = wrapper;

  const commands = async () =>
    (
      (await (await fetch(`http://127.0.0.1:${fixture.t3Port}/fixture/commands`)).json()) as {
        commands: {
          type: string;
          threadId?: string;
          freshContext?: boolean;
          text?: string;
          instructions?: string | null;
        }[];
      }
    ).commands;
  /** The message T3 was given for Alpha, for one more of the owner's in the room. */
  const talk = async (text: string) => {
    const before = (await commands()).length;
    const sent = await owner.post(`/api/rooms/${room}/messages`, { text: `@Alpha ${text}` });
    assert.equal(sent.status, 202, JSON.stringify(sent.body));
    const now = async () => (await owner.get(`/api/rooms/${room}`)).body.room;
    await until(async () => (await now()).turns.at(-1)?.status === "done", "the turn");
    const thread = (await now()).members[0].threadId as string;
    const given = (await commands()).slice(before).filter((one) => one.type === "message.dispatch");
    return { thread, given: given.find((one) => one.threadId === thread)! };
  };

  /** What Alpha remembers: each line by its id, with the conversation the ledger says it came from. */
  const remembers = (lines: readonly (readonly [string, string, string | null])[]) => {
    mkdirSync(path.join(keys, "memory-ledger"), { recursive: true });
    writeFileSync(
      path.join(keys, "memory-ledger", "alpha.json"),
      JSON.stringify({
        version: 1,
        revision: 1,
        entries: lines.map(([id, text, from]) => entry(id, text, from)),
        blocks: ["heading:# Alpha memory"],
        notes: [],
        threads: {},
      }),
    );
    mkdirSync(path.join(alpha, "memory", "notes"), { recursive: true });
    writeFileSync(path.join(alpha, "memory", "log.md"), "# Work log\n\n- sold the PELICAN\n");
    writeFileSync(path.join(alpha, "memory", "notes", "deal.md"), "# Deal\n\n- PELICAN price: 5\n");
    writeFileSync(
      path.join(alpha, "memory", "MEMORY.md"),
      `# Alpha memory\n\n${lines.map(([, text]) => `- ${text}`).join("\n")}\n`,
    );
  };
  const join = async (name: string, asked: object) => {
    const terms = { ...asked, validityMs: 3_600_000, uses: 1 };
    const invite = await owner.post(`/api/organizations/${org}/invites`, terms);
    assert.equal(invite.status, 201, JSON.stringify(invite.body));
    const password = `${name} has a password`;
    const page = browser(fixture.url);
    const joined = await page.post("/api/invites/accept", {
      secret: (invite.body.link as string).split("#invite=")[1]!,
      name,
      email: `${name.toLowerCase()}@example.com`,
      password,
      password2: password,
    });
    assert.equal(joined.status, 201, JSON.stringify(joined.body));
    return page;
  };
  const agents = () => readFileSync(path.join(alpha, "AGENTS.md"), "utf8");
  const review = async (page = owner) => (await page.get("/api/bots/alpha/memory/review")).body;
  /** Again, after the two computers came to share the secret their sessions are signed with. */
  const signIn = async () =>
    assert.equal((await owner.post("/api/account/sign-in", { email: ANA.email, password: ANA.password })).status, 200);
  return { signIn, owner, org, room, talk, remembers, join, agents, review, keys, alpha, bin, bots };
}
