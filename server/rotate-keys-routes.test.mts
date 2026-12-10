// the routes, and a bot's tool server before and after the keys were replaced. Temp folders and made-up keys only.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { test } from "node:test";
import { bearerToken, tokenForBot, tokenMatches } from "./bot-token.mts";
import { createRetiredTokens } from "./retired-tokens.mts";
import { createKeyRotation } from "./rotate-keys.mts";
import {
  blockOf,
  createRotationRoutes,
  offerItems,
  refusal,
  type BlockedSession,
  type RotationFacts,
} from "./rotate-keys-routes.mts";
import { createRevealOnce } from "./reveal-once.mts";
import { testDir } from "./testdirs.mts";
import { encrypt, createVault } from "./vault.mts";
import { handleMcpHttp } from "./vault-mcp.mts";

const facts = (extra: Partial<RotationFacts> = {}): RotationFacts => ({
  vaultItems: 3,
  bots: 2,
  botKey: "set",
  webhook: "set",
  t3TokenFile: "/home/me/.kinbot/t3-token",
  passwordInEnv: false,
  peers: 0,
  sessions: [],
  ...extra,
});

test("the offer names each key, says what Kinbot can't replace, and says so for T3", () => {
  const items = offerItems(facts());
  assert.deepEqual(
    items.map((item) => [item.id, item.replace]),
    [
      ["vault", true],
      ["bots", true],
      ["webhook", true],
      ["t3", false],
      ["password", false],
    ],
  );
  assert.match(items[0].note, /3 saved logins and contacts/);
  assert.match(items[1].note, /2 bots get a new key/);
  assert.match(items[3].note, /Kinbot can't replace T3 Code's own token from here/);
  assert.match(items[3].note, /t3 auth session issue/);
  assert.match(items[3].note, /\/home\/me\/\.kinbot\/t3-token/);
  assert.match(items[4].note, /change it yourself/);
  assert.match(offerItems(facts({ passwordInEnv: true }))[4].note, /BOT_PASSWORD to a new one in the \.env file/);
  assert.match(offerItems(facts({ webhook: "none" }))[2].note, /nothing to replace/);
  assert.equal(offerItems(facts({ webhook: "outside" }))[2].replace, false);
  assert.equal(offerItems(facts({ botKey: "outside" }))[1].replace, false);
  assert.match(offerItems(facts({ vaultItems: 0 }))[0].note, /nothing saved yet/);
  assert.match(offerItems(facts({ bots: 1 }))[1].note, /1 bot gets a new key/);
});

/** The gateway's pieces that matter here, over real HTTP: the routes, and the bot tool server with its key rules. */
async function gateway({
  isolated = true,
  peers = 0,
  sessions = [] as BlockedSession[],
  recovered = null as { at: string; webhookToken?: string } | null,
} = {}) {
  let on = isolated;
  const root = testDir("rotate-routes-");
  const home = path.join(root, ".kinbot");
  const keys = path.join(root, "keys");
  mkdirSync(home, { recursive: true });
  mkdirSync(keys, { recursive: true, mode: 0o700 });
  const keyFile = path.join(home, ".vault-key");
  const vaultFile = path.join(home, "vault.enc");
  const vault = createVault({ file: vaultFile, keyFile });
  await vault.create({
    type: "login",
    website: "https://example.invalid",
    username: "me",
    password: "not-a-real-password",
  });
  const router = path.join(keys, "router.json");
  writeFileSync(router, JSON.stringify(encrypt(readFileSync(keyFile), { apiKey: "sk-not-real" })));
  const botTokenFile = path.join(home, ".bot-mcp-token");
  let botMcpToken = randomBytes(32).toString("hex");
  writeFileSync(botTokenFile, `${botMcpToken}\n`, { mode: 0o600 });
  const retired = createRetiredTokens({ file: path.join(keys, "retired-keys.json") });
  const rotation = createKeyRotation({
    dir: path.join(keys, "rotation"),
    keyFile,
    sealed: [
      { id: "vault", label: "The vault", file: vaultFile },
      { id: "router", label: "The router", file: router },
    ],
    files: [botTokenFile],
    tokens: () => [{ id: "bot-token", label: "Bot keys", where: { file: botTokenFile } }],
    hold: (work) => vault.exclusive(work),
  });
  const slug = "writer";
  const tokenOf = () => tokenForBot(botMcpToken, slug);
  const held = tokenOf();
  const rotate = async () => {
    // As the gateway does it, inside the switch's queue: isolation still on, no peers, no session outside the sandbox.
    if (!on) throw Object.assign(new Error("Turn on isolation first."), { status: 409, code: "needs-isolation" });
    const block = blockOf({ peers, sessions });
    if (block) throw refusal(block);
    const { outcome, fresh } = await rotation.run();
    if (outcome.result === "done") {
      await retired.remember([
        { token: botMcpToken, slug: null },
        { token: tokenOf(), slug },
      ]);
      botMcpToken = fresh["bot-token"];
    }
    return { outcome };
  };
  const routes = createRotationRoutes({
    enabled: () => on,
    facts: async () => facts({ peers, sessions }),
    rotate,
    last: rotation.last,
    pending: rotation.pending,
    staleBots: retired.stale,
    takeRecovered: async () => {
      const found = recovered;
      recovered = null;
      return found;
    },
    passwordSet: async () => true,
    send: (res, status, body, headers = {}) => {
      res.writeHead(status, { "content-type": "application/json", ...headers });
      res.end(JSON.stringify(body));
    },
    requireJson: () => {},
    checkOrigin: () => true,
  });
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url!, "http://x");
    if (await routes.handle(req, res, url)) return;
    if (url.pathname === "/mcp/bot")
      return handleMcpHttp(req, res, {
        tools: {
          handleRpc: async (message: unknown) => ({
            jsonrpc: "2.0",
            id: (message as { id?: number }).id ?? null,
            result: { ok: true },
          }),
        } as never,
        resolveAuth: async (raw) =>
          tokenMatches(raw, tokenOf())
            ? { botSlug: slug, legacy: false }
            : tokenMatches(raw, botMcpToken)
              ? { botSlug: null, legacy: true }
              : null,
        readBody: async () => ({ jsonrpc: "2.0", id: 1, method: "ping" }),
        retired: (raw) => retired.explain(raw),
      });
    res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    base,
    held,
    tokenOf,
    stop: () => server.close(),
    call: (token: string) =>
      fetch(`${base}/mcp/bot`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: "{}",
      }),
    vault,
    keyFile,
    turnOff: () => void (on = false),
    retired,
    botTokenFile,
    get botMcpToken() {
      return botMcpToken;
    },
  };
}

test("over HTTP: the key a running bot holds is refused with a sentence that says what to do, and the new one is accepted", async (t) => {
  const g = await gateway();
  t.after(g.stop);
  const before = await g.call(g.held);
  assert.equal(before.status, 200);
  assert.equal((await g.call(g.botMcpToken)).status, 200, "the shared key worked");

  const run = await fetch(`${g.base}/api/isolation/rotation`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{}",
  });
  assert.equal(run.status, 200);
  const body = await run.json();
  assert.equal(body.outcome.result, "done");
  assert.deepEqual(
    body.outcome.steps.map((step: { id: string; state: string }) => [step.id, step.state]),
    [
      ["check", "done"],
      ["swap", "done"],
      ["bots", "done"],
      ["webhook", "skipped"],
      ["t3", "skipped"],
    ],
  );
  assert.match(
    body.outcome.steps.find((step: { id: string }) => step.id === "t3").detail,
    /Kinbot can't replace T3 Code's own token/,
  );

  const refused = await g.call(g.held);
  assert.equal(refused.status, 401);
  const said = (await refused.json()).error as string;
  assert.match(said, /Kinbot replaced the keys bots use on \d{4}-\d{2}-\d{2}/);
  assert.match(said, /Restart this bot's chat thread in T3 Code/);
  assert.ok(!said.includes(g.held), "the answer never repeats the key");
  assert.equal(
    (await g.call(`${g.botMcpToken.slice(0, -1)}${g.botMcpToken.endsWith("0") ? "1" : "0"}`)).status,
    401,
    "a key that was never ours says only unauthorized",
  );
  assert.equal((await (await g.call(randomBytes(32).toString("hex"))).json()).error, "unauthorized");
  assert.equal((await g.call(g.tokenOf())).status, 200, "the new key works");
  assert.equal((await g.call(g.botMcpToken)).status, 200, "and the new shared one");
  assert.equal(bearerToken(`Bearer ${g.held}`), g.held);
  // The bot that presented the old key is named until it sends the new one.
  const state = await (await fetch(`${g.base}/api/isolation/rotation`)).json();
  assert.deepEqual(state.staleBots, ["writer"]);
  assert.equal(state.last.result, "done");
  assert.ok(!JSON.stringify(state).includes(g.botMcpToken), "no key is in what the page reads");
  // The vault opens with the new key through the same object.
  assert.equal((await g.vault.list()).length, 1);
});

test("the retired keys are kept as hashes, and survive a restart", async (t) => {
  const g = await gateway();
  t.after(g.stop);
  await fetch(`${g.base}/api/isolation/rotation`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{}",
  });
  const text = readFileSync(path.join(path.dirname(g.botTokenFile), "..", "keys", "retired-keys.json"), "utf8");
  assert.ok(!text.includes(g.held), "the old key itself isn't kept");
  const again = createRetiredTokens({
    file: path.join(path.dirname(g.botTokenFile), "..", "keys", "retired-keys.json"),
  });
  assert.equal(again.lookup(g.held)?.slug, "writer");
  assert.equal(again.lookup(g.tokenOf()), null, "the new one is not among them");
});

test("without isolation the step is refused, and the page says to turn it on", async (t) => {
  const g = await gateway({ isolated: false });
  t.after(g.stop);
  const state = await (await fetch(`${g.base}/api/isolation/rotation`)).json();
  assert.equal(state.available, false);
  assert.match(state.reason, /Turn on "Isolate bots from Kinbot's secrets" first/);
  const run = await fetch(`${g.base}/api/isolation/rotation`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{}",
  });
  assert.equal(run.status, 409);
  assert.equal((await run.json()).code, "needs-isolation");
  assert.equal((await g.call(g.held)).status, 200, "nothing was replaced");
});

test("a run that starts while another is going is refused", async (t) => {
  const g = await gateway();
  t.after(g.stop);
  const post = () =>
    fetch(`${g.base}/api/isolation/rotation`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
  const [one, two] = await Promise.all([post(), post()]);
  assert.deepEqual([one.status, two.status].toSorted(), [200, 409]);
});

test("in a cluster the step is refused, says so, and changes nothing", async (t) => {
  const g = await gateway({ peers: 2 });
  t.after(g.stop);
  const before = readFileSync(g.keyFile);
  const state = await (await fetch(`${g.base}/api/isolation/rotation`)).json();
  assert.equal(state.blocked.kind, "peers");
  assert.equal(state.blocked.peers, 2);
  assert.match(state.blocked.message, /^Replace the keys on a single computer: this one syncs with 2 others\./);
  const run = await fetch(`${g.base}/api/isolation/rotation`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{}",
  });
  assert.equal(run.status, 409);
  const body = await run.json();
  assert.equal(body.code, "has-peers");
  assert.match(body.error, /syncs with 2 others/);
  assert.deepEqual(readFileSync(g.keyFile), before, "the vault key is as it was");
  assert.equal((await g.call(g.held)).status, 200, "no bot key was replaced");
  assert.equal((await g.vault.list()).length, 1);
  assert.match(blockOf(facts({ peers: 1 }))!.message, /syncs with 1 other\./);
});

test("a bot session outside the sandbox stops it, names the bots, and says Kinbot stops nothing", async (t) => {
  const g = await gateway({
    sessions: [
      { slug: "writer", name: "Writer", program: "claude", cwd: "/bots/writer", own: false },
      { slug: "coder", name: "Coder", program: "codex", cwd: "/bots/coder", own: false },
    ],
  });
  t.after(g.stop);
  const state = await (await fetch(`${g.base}/api/isolation/rotation`)).json();
  assert.equal(state.blocked.kind, "sessions");
  assert.deepEqual(
    state.blocked.bots.map((bot: { name: string }) => bot.name),
    ["Writer", "Coder"],
  );
  assert.match(
    state.blocked.message,
    /Writer and Coder have an agent session \(Claude Code and Codex\) that started before isolation and still runs without the sandbox/,
  );
  assert.match(state.blocked.message, /Restart their chat threads in T3 Code/);
  assert.match(state.blocked.message, /finishes its turn first: Kinbot never stops one/);
  const run = await fetch(`${g.base}/api/isolation/rotation`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{}",
  });
  assert.equal(run.status, 409);
  assert.equal((await run.json()).code, "running-sessions");
  assert.equal((await g.call(g.held)).status, 200, "no bot key was replaced");
  assert.match(
    blockOf(facts({ sessions: [{ slug: "a", name: "Atlas", program: "opencode", cwd: "/bots/a", own: false }] }))!
      .message,
    /^Atlas has an agent session \(OpenCode\)/,
  );
  assert.equal(blockOf(facts()), null);
});

test("isolation turned off while the step waits in the queue is seen inside it: nothing is replaced", async (t) => {
  const g = await gateway();
  t.after(g.stop);
  g.turnOff(); // the turn-off was queued first and ran; the page's own check had already passed
  const run = await fetch(`${g.base}/api/isolation/rotation`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{}",
  });
  assert.equal(run.status, 409);
  assert.equal((await run.json()).code, "needs-isolation");
  assert.equal((await g.call(g.held)).status, 200);
});

const step = (id: "webhook" | "bots") => [{ id, label: "x", state: "skipped" as const }];

test("a skipped webhook step says why, by what is true: none set up, set outside, or set but not found", async () => {
  const { describeSteps } = await import("./rotate-keys-routes.mts");
  assert.match(describeSteps(step("webhook"), facts({ webhook: "none" }))[0].detail!, /No webhook key is set up/);
  assert.match(
    describeSteps(step("webhook"), facts({ webhook: "outside" }))[0].detail!,
    /set outside Kinbot's settings file/,
  );
  assert.match(
    describeSteps(step("webhook"), facts({ webhook: "set" }))[0].detail!,
    /couldn't find it in the \.env file/,
  );
  assert.ok(!/No webhook key is set up/.test(describeSteps(step("webhook"), facts({ webhook: "set" }))[0].detail!));
  assert.match(describeSteps(step("bots"), facts({ botKey: "outside" }))[0].detail!, /BOT_MCP_TOKEN/);
});

test("a session you started yourself is worded as yours to close, not as a bot's thread to restart", () => {
  const block = blockOf(
    facts({
      sessions: [
        { slug: "writer", name: "Writer", program: "claude", cwd: "/home/me/projects/writer-site", own: true },
        { slug: "coder", name: "Coder", program: "codex", cwd: "/bots/coder", own: false },
      ],
    }),
  )!;
  assert.match(block.message, /Coder has an agent session \(Codex\) that started before isolation/);
  assert.match(block.message, /Restart its chat thread in T3 Code/);
  assert.match(
    block.message,
    /A session you started yourself \(Claude Code\) in \/home\/me\/projects\/writer-site, in Writer's folder, is running without the sandbox: close it, then try again\./,
  );
  const ownOnly = blockOf(
    facts({ sessions: [{ slug: "w", name: "Writer", program: "claude", cwd: "/x", own: true }] }),
  )!;
  assert.ok(!/Restart/.test(ownOnly.message), "nothing says to restart a thread that isn't a bot's");
  assert.ok(!/Claude Code session/.test(block.message), "the wording isn't tied to one program");
});

test("a replacement a restart finished is shown on the page once, with its new webhook key, and not again", async (t) => {
  const g = await gateway({ recovered: { at: "2026-12-09T10:00:00.000Z", webhookToken: "wh-new-from-recovery" } });
  t.after(g.stop);
  const first = await fetch(`${g.base}/api/isolation/rotation`);
  assert.equal(first.headers.get("cache-control"), "no-store");
  assert.deepEqual((await first.json()).recovered, {
    at: "2026-12-09T10:00:00.000Z",
    webhookToken: "wh-new-from-recovery",
  });
  assert.equal((await (await fetch(`${g.base}/api/isolation/rotation`)).json()).recovered, null);
});

test("the one-time value is kept in a private file until it is taken, and then it is gone", async () => {
  const dir = testDir("reveal-once-");
  const file = path.join(dir, "reveal-once.json");
  const once = createRevealOnce({ file });
  assert.equal(await once.take(), null);
  await once.put({ at: "2026-12-09T10:00:00.000Z", webhookToken: "wh-secret" });
  assert.equal(statSync(file).mode & 0o777, 0o600);
  // A restart in between: another instance on the same file.
  assert.deepEqual(await createRevealOnce({ file }).take(), {
    at: "2026-12-09T10:00:00.000Z",
    webhookToken: "wh-secret",
  });
  assert.equal(existsSync(file), false);
  assert.equal(await once.take(), null);
  writeFileSync(file, "not json");
  assert.equal(await once.take(), null);
});
