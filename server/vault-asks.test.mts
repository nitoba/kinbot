// A Vault login that asks before each use ("Acesso fino"): driven through the bot's own Vault tools, with the real Vault and the
// real approvals. What matters is what gets typed into a page or written to a file, and what never does.
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { createCallApprovals } from "./call-approvals.mts";
import { carryAsks, createVaultAskRoutes, createVaultAskStore, createVaultUseGate } from "./vault-asks.mts";
import { createBotTools } from "./vault-mcp.mts";
import { createVault } from "./vault.mts";

async function setup(t: TestContext, { holdMs = 30_000, ttlMs = 60_000 } = {}) {
  const dir = await fs.mkdtemp(path.join(tmpdir(), "kinbot-vault-ask-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true, maxRetries: 10 }));
  const vault = createVault({ file: path.join(dir, "vault.enc"), keyFile: path.join(dir, "vault-key") });
  const bank = await vault.create({
    type: "login",
    title: "Banco · conta PJ",
    website: "https://bank.example",
    username: "empresa",
    password: "s3nha-do-banco",
  });
  const token = await vault.create({
    type: "login",
    title: "Stripe",
    website: "https://api.stripe.example",
    password: "tok-secreto",
    botCanRead: true,
  });
  const file = path.join(dir, "vault-ask.json");
  const store = createVaultAskStore({ file });
  const approvals = createCallApprovals({ file: path.join(dir, "call-approvals.json"), ttlMs });
  const gate = createVaultUseGate({ store, approvals, botName: async (slug) => slug, holdMs });
  const typed: string[] = [];
  const tab = { tabId: "1", url: "https://bank.example/login" };
  const tools = createBotTools({
    vault,
    access: { itemsFor: async () => "all", add: async () => {} },
    findBotByThread: async () => ({ slug: "contas" }),
    listTabs: async () => [{ ...tab }],
    typeIntoTab: async ({ text }) => void typed.push(text),
    tokenDir: path.join(dir, "tokens"),
    askUse: gate.use,
  });
  await tools.ready;
  const run = async (name: string, loginId: string) => {
    const result = await tools.callTool(name, { loginId, threadId: "t" }, { botSlug: "contas" });
    return { said: result.content[0]!.text, error: result.isError === true };
  };
  async function asksFor() {
    const until = Date.now() + 20_000;
    for (;;) {
      const [found] = (await approvals.recent()).filter((request) => request.state === "pending");
      if (found) return found;
      assert.ok(Date.now() < until, "no approval was asked");
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  }
  return { dir, file, vault, bank, token, store, approvals, tools, typed, tab, run, asksFor };
}

test("a login that doesn't ask is used as before", async (t) => {
  const { bank, run, typed, approvals } = await setup(t);
  assert.equal((await run("vault_fill_password", bank.id)).error, false);
  assert.deepEqual(typed, ["s3nha-do-banco"]);
  assert.equal((await approvals.recent()).length, 0);
});

test("one approval is one sign-in on that site: the username and the password, once each", async (t) => {
  const { bank, store, run, typed, approvals, asksFor } = await setup(t);
  await store.set(bank.id, true);
  const first = run("vault_fill_username", bank.id);
  const request = await asksFor();
  assert.deepEqual(request.subject, {
    kind: "vault",
    itemId: bank.id,
    title: "Banco · conta PJ",
    site: "bank.example",
    use: "sign-in",
  });
  assert.deepEqual(typed, [], "nothing is typed while it waits");
  await approvals.decide(request.id, "approve", "Bruno");
  assert.equal((await first).error, false);
  assert.equal((await run("vault_fill_password", bank.id)).error, false);
  assert.deepEqual(typed, ["empresa", "s3nha-do-banco"]);
  const again = run("vault_fill_password", bank.id);
  const second = await asksFor();
  assert.notEqual(second.id, request.id, "the same field again is another use");
  await approvals.decide(second.id, "deny", "Bruno");
  assert.match((await again).said, /refused/);
  assert.equal(typed.length, 2);
  const last = (await store.view()).items[bank.id]!.last!;
  assert.deepEqual([last.by, last.bot], ["Bruno", "contas"]);
});

test("an approval for one site doesn't type on another, and a page that moved while it waited gets nothing", async (t) => {
  const { bank, store, run, typed, tab, approvals, asksFor } = await setup(t);
  await store.set(bank.id, true);
  const first = run("vault_fill_password", bank.id);
  const request = await asksFor();
  tab.url = "https://evil.example/login";
  await approvals.decide(request.id, "approve", "Bruno");
  assert.match((await first).said, /page changed/);
  tab.url = "https://sub.bank.example/login";
  const other = run("vault_fill_password", bank.id);
  const next = await asksFor();
  assert.ok(next.subject.kind === "vault");
  assert.equal(next.subject.site, "sub.bank.example");
  await approvals.decide(next.id, "deny", "Bruno");
  await other;
  assert.deepEqual(typed, []);
});

test("an approval not used yet is for its own login, not for another of the same site", async (t) => {
  const { vault, bank, store, run, typed, approvals, asksFor } = await setup(t, { holdMs: 20 });
  const other = await vault.create({
    type: "login",
    title: "Banco · conta pessoal",
    website: "https://bank.example",
    username: "pessoal",
    password: "outra-s3nha",
  });
  for (const { id } of [bank, other]) await store.set(id, true);
  await run("vault_fill_password", bank.id);
  await approvals.decide((await asksFor()).id, "approve", "Bruno");
  assert.match((await run("vault_fill_password", other.id)).said, /asks a person/);
  assert.deepEqual(typed, []);
  const request = await asksFor();
  assert.equal(request.subject.kind === "vault" && request.subject.itemId, other.id);
  assert.equal((await run("vault_fill_password", bank.id)).error, false);
  assert.deepEqual(typed, ["s3nha-do-banco"]);
});

test("an approval not used yet is for its own site only", async (t) => {
  const { bank, store, run, typed, tab, approvals, asksFor } = await setup(t, { holdMs: 20 });
  await store.set(bank.id, true);
  assert.match((await run("vault_fill_password", bank.id)).said, /asks a person/);
  await approvals.decide((await asksFor()).id, "approve", "Bruno");
  tab.url = "https://sub.bank.example/login";
  assert.match((await run("vault_fill_password", bank.id)).said, /asks a person/);
  assert.deepEqual(typed, []);
  tab.url = "https://bank.example/login";
  assert.equal((await run("vault_fill_password", bank.id)).error, false);
  assert.equal(typed.length, 1);
});

test("a password changed while the person decided is the one used, never the old one", async (t) => {
  const { bank, token, vault, store, run, typed, approvals, asksFor, dir } = await setup(t);
  for (const id of [bank.id, token.id]) await store.set(id, true);
  const first = run("vault_fill_password", bank.id);
  const request = await asksFor();
  await vault.update(bank.id, { password: "n0va" });
  await approvals.decide(request.id, "approve", "Bruno");
  assert.equal((await first).error, false);
  assert.deepEqual(typed, ["n0va"]);
  const key = run("vault_secret_file", token.id);
  const second = await asksFor();
  await vault.update(token.id, { password: "tok-novo" });
  await approvals.decide(second.id, "approve", "Bruno");
  const { file } = JSON.parse((await key).said);
  assert.equal(await fs.readFile(file, "utf8"), "tok-novo");
  assert.equal((await fs.readdir(path.join(dir, "tokens"))).length, 1);
});

test("the key files already given of one login can be taken away, and only its own", async (t) => {
  const { token, vault, tools, run, dir } = await setup(t);
  const other = await vault.create({
    type: "login",
    title: "Outra",
    website: "https://api.other.example",
    password: "tok-outro",
    botCanRead: true,
  });
  for (const id of [token.id, token.id, other.id]) assert.equal((await run("vault_secret_file", id)).error, false);
  await tools.dropTokens(token.id);
  const left = await fs.readdir(path.join(dir, "tokens"));
  assert.equal(left.length, 1);
  assert.equal(await fs.readFile(path.join(dir, "tokens", left[0]!), "utf8"), "tok-outro");
});

test("a list of logins that ask that is gone makes every login ask, and says so; a first run asks for none", async (t) => {
  const { dir, bank } = await setup(t);
  const file = path.join(dir, "keys", "vault-ask.json");
  const store = createVaultAskStore({ file, markFile: path.join(dir, "data", "vault-ask-made") });
  assert.equal(await store.asks(bank.id), false);
  await store.set("another", false);
  await fs.rm(file);
  assert.equal(await store.asks(bank.id), false, "nothing was asked for, so nothing was lost");
  await store.set("another", true);
  await fs.rm(file);
  assert.equal(await store.asks(bank.id), true);
  const { unreadable, missing } = await store.view();
  assert.deepEqual([unreadable, missing], [true, true]);
  await store.reset([bank.id]);
  assert.deepEqual([await store.asks(bank.id), await store.asks("another")], [true, false]);
});

test("nobody answers: refused, nothing typed", async (t) => {
  const { bank, store, run, typed } = await setup(t, { ttlMs: 150 });
  await store.set(bank.id, true);
  assert.match((await run("vault_fill_password", bank.id)).said, /Nobody answered in time/);
  assert.deepEqual(typed, []);
});

test("a token file asks too", async (t) => {
  const { token, store, run, approvals, asksFor, dir } = await setup(t);
  await store.set(token.id, true);
  const asked = run("vault_secret_file", token.id);
  const request = await asksFor();
  assert.ok(request.subject.kind === "vault");
  assert.equal(request.subject.use, "secret-file");
  assert.deepEqual(await fs.readdir(path.join(dir, "tokens")), []);
  await approvals.decide(request.id, "approve", "Bruno");
  assert.equal((await asked).error, false);
  assert.equal((await fs.readdir(path.join(dir, "tokens"))).length, 1);
  const again = run("vault_secret_file", token.id);
  await approvals.decide((await asksFor()).id, "deny", "Bruno");
  await again;
  assert.equal((await fs.readdir(path.join(dir, "tokens"))).length, 1);
});

test("a file that can't be read makes every login ask, until the owner starts over", async (t) => {
  const { bank, token, store, file, run, typed } = await setup(t, { holdMs: 10 });
  await fs.writeFile(file, "{ broken");
  assert.equal((await store.view()).unreadable, true);
  assert.match((await run("vault_fill_password", bank.id)).said, /asks a person/);
  assert.deepEqual(typed, []);
  await assert.rejects(store.set(bank.id, false), { status: 409 });
  await store.reset([bank.id, token.id]);
  assert.deepEqual(
    Object.values((await store.view()).items).map((item) => item.ask),
    [true, true],
  );
});

test("someone invited turns the switch on, never off; a moved profile brings its switches", async (t) => {
  const { bank, token, store, dir } = await setup(t);
  let person = true;
  const body = { ask: true };
  const routes = createVaultAskRoutes({
    store,
    send: (res, status, out) => {
      res.writeHead(status);
      res.end(JSON.stringify(out));
    },
    readBody: async () => body,
    requireJson: () => {},
    checkOrigin: () => true,
    loginIds: async () => [bank.id, token.id],
    visible: () => (id) => !person || id === bank.id,
    isPerson: () => person,
  });
  const server = http.createServer((req, res) => void routes.handle(req, res, new URL(req.url!, "http://x")));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const put = (id: string) => fetch(`${base}/api/vault/${id}/ask`, { method: "PUT" }).then((r) => r.status);
  assert.equal(await put(bank.id), 200);
  assert.equal(await put(token.id), 404, "another organization's item");
  body.ask = false;
  assert.equal(await put(bank.id), 403);
  assert.equal(await store.asks(bank.id), true);
  person = false;
  assert.equal(await put(bank.id), 200);
  assert.equal(await store.asks(bank.id), false);

  const profile = createVaultAskStore({ file: path.join(dir, "profile-vault-ask.json") });
  await profile.set(token.id, true);
  await carryAsks(profile, store, [bank.id, token.id]);
  assert.equal(await store.asks(bank.id), false);
  assert.equal(await store.asks(token.id), true);
});
