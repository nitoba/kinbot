// fork: checking an Executor token and the routes behind Settings › Connectors. A fake Executor answers over real HTTP;
// Executor Cloud's https address is mapped onto it, so nothing here can reach the real service.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { executorConfigurationWith, createSavedExecutorStore } from "./fork-executor-saved.mts";
import {
  CLOUD_API,
  CLOUD_TOKENS_URL,
  ExecutorSetupError,
  cleanAddress,
  cleanToken,
  createExecutorSetupRoutes,
  detectOrganization,
  organizationFrom,
  testExecutor,
} from "./fork-executor-connect.mts";

const GOOD = "exe_live_0123456789abcdefghij3f9a";
const EXPIRED = "exe_live_expired000000000000aaaa";
const PINNED = "exe_live_pinned0000000000000bbbb"; // made for another organization
const quiet = () => {};

type Fake = { origin: string; requests: { path: string; authorization?: string; org?: string }[]; context: unknown };

async function fakeExecutor(t: TestContext, { context }: { context?: unknown } = {}): Promise<Fake> {
  const state: Fake = {
    origin: "",
    requests: [],
    context: context === undefined ? { organization: { slug: "acme-home", id: "org_1" } } : context,
  };
  const server = http.createServer((req, res) => {
    state.requests.push({
      path: req.url!,
      authorization: req.headers.authorization,
      org: req.headers["x-executor-organization"] as string | undefined,
    });
    const json = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    const token = req.headers.authorization?.replace(/^Bearer /, "");
    if (token === EXPIRED) return json(401, { error: "Token expired" });
    if (token !== GOOD && token !== PINNED) return json(401, { error: "Unauthorized" });
    if (req.url === "/api/context") return state.context === null ? json(404, {}) : json(200, state.context);
    const match = /^\/api\/organizations\/([^/]+)\/apps$/.exec(req.url!);
    if (!match) return json(404, {});
    if (match[1] === "executor") return json(200, [{ id: "a0", slug: "executor", name: "Executor" }]);
    if (match[1] !== "acme-home") return json(404, {});
    if (token === PINNED) return json(403, {});
    return json(200, [
      { id: "a1", slug: "executor", name: "Executor" },
      { id: "a2", slug: "executor-admin", name: "Admin" },
      { id: "a3", slug: "gmail", name: "Gmail" },
      { id: "a4", slug: "github", name: "GitHub" },
    ]);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  state.origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return state;
}

/** Executor Cloud's real address goes to the fake, as does the fake's own; anything else is refused, so a test can't leave the machine. */
const toFake = (fake: Fake): typeof fetch =>
  ((input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith(fake.origin)) return fetch(url, init);
    if (!url.startsWith(CLOUD_API)) throw new Error(`a test reached ${url}`);
    return fetch(fake.origin + url.slice(CLOUD_API.length), init);
  }) as typeof fetch;

const failure = async (run: Promise<unknown>) => {
  try {
    await run;
  } catch (error) {
    assert.ok(error instanceof ExecutorSetupError, `unexpected ${String(error)}`);
    return error;
  }
  throw new Error("expected a failure");
};

test("Cloud: the organization comes from the token, then the apps are counted without Executor's own", async (t) => {
  const fake = await fakeExecutor(t);
  const result = await testExecutor({ backend: "cloud", token: GOOD }, { fetch: toFake(fake) });
  assert.deepEqual(
    [result.backend, result.organization, result.apps, result.apiUrl],
    ["cloud", "acme-home", 2, CLOUD_API],
  );
  assert.deepEqual(
    fake.requests.map((request) => request.path),
    ["/api/context", "/api/organizations/acme-home/apps"],
  );
  assert.ok(fake.requests.every((request) => request.authorization === `Bearer ${GOOD}`));
});

test("a typed organization is used and sent to /api/context for a token that covers the whole account", async (t) => {
  const fake = await fakeExecutor(t, { context: {} });
  const result = await testExecutor(
    { backend: "cloud", token: GOOD, organization: "acme-home" },
    { fetch: toFake(fake) },
  );
  assert.equal(result.organization, "acme-home");
  assert.deepEqual(
    fake.requests.map((request) => request.path),
    ["/api/organizations/acme-home/apps"],
  );
  assert.equal(
    await detectOrganization({ backend: "cloud", token: GOOD, organization: "acme-home" }, { fetch: toFake(fake) }),
    null,
  );
  assert.equal(fake.requests.at(-1)?.org, "acme-home");
});

test("a pasted Bearer prefix and surrounding blanks are dropped; a token with spaces inside is refused", () => {
  assert.equal(cleanToken(`  Bearer ${GOOD}\n`), GOOD);
  for (const bad of ["", "   ", "two words", "a\nb", 12, null]) {
    assert.throws(
      () => cleanToken(bad),
      (error: unknown) => error instanceof ExecutorSetupError && error.code === "bad-token",
    );
  }
});

test("a wrong or expired token is told in plain words, and the token is never in the words", async (t) => {
  const fake = await fakeExecutor(t);
  const wrong = await failure(
    testExecutor({ backend: "cloud", token: "exe_live_nope0000000000000000zzzz" }, { fetch: toFake(fake) }),
  );
  assert.equal(wrong.code, "invalid-token");
  assert.equal(wrong.title, "That token didn't work");
  assert.equal(wrong.message, "Executor said it's invalid or expired. Create a new one and paste it again.");
  assert.equal(wrong.status, 422);
  const expired = await failure(testExecutor({ backend: "cloud", token: EXPIRED }, { fetch: toFake(fake) }));
  assert.equal(expired.code, "expired");
  assert.equal(expired.title, "That token has expired");
  for (const error of [wrong, expired])
    assert.doesNotMatch(`${error.title} ${error.message}`, /exe_live|Token expired|Unauthorized/);
});

test("the wrong organization is told apart from the wrong token", async (t) => {
  const fake = await fakeExecutor(t);
  const unknown = await failure(
    testExecutor({ backend: "cloud", token: GOOD, organization: "nope" }, { fetch: toFake(fake) }),
  );
  assert.equal(unknown.code, "wrong-org");
  assert.match(unknown.message, /doesn't know an organization called “nope”/);
  const pinned = await failure(
    testExecutor({ backend: "cloud", token: PINNED, organization: "acme-home" }, { fetch: toFake(fake) }),
  );
  assert.equal(pinned.code, "wrong-org");
  assert.match(pinned.message, /doesn't give this token access to “acme-home”/);
});

test("Cloud asks for the organization when the token doesn't say; a self-hosted one uses its default", async (t) => {
  const fake = await fakeExecutor(t, { context: null });
  const ask = await failure(testExecutor({ backend: "cloud", token: GOOD }, { fetch: toFake(fake) }));
  assert.equal(ask.code, "needs-organization");
  assert.match(ask.message, /Type its name/);
  const self = await testExecutor({ backend: "self-hosted", url: `${fake.origin}/`, token: GOOD });
  assert.equal(self.organization, "", "the default organization is not written down");
  assert.equal(self.apps, 0, "only Executor's own app is there");
  assert.equal(self.apiUrl, fake.origin);
  assert.equal(fake.requests.at(-1)?.path, "/api/organizations/executor/apps");
});

test("an Executor that isn't answering says which address, for a self-hosted one", async () => {
  const closed = "http://127.0.0.1:1"; // nothing listens on port 1
  const down = await failure(testExecutor({ backend: "self-hosted", url: closed, token: GOOD }, { timeoutMs: 2000 }));
  assert.equal(down.code, "unreachable");
  assert.equal(down.title, "Executor isn't answering");
  assert.equal(down.message, `${closed} didn't respond. Check the address, or that it's running.`);
  const cloud = await failure(
    testExecutor(
      { backend: "cloud", token: GOOD },
      { fetch: (() => Promise.reject(new TypeError("fetch failed"))) as typeof fetch },
    ),
  );
  assert.equal(cloud.code, "unreachable");
  assert.doesNotMatch(cloud.message, /fetch failed/);
});

test("something that isn't Executor, and an address that can't be one, are told apart", async (t) => {
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { "content-type": "text/html" });
    res.end("<html>hello</html>");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(
    () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(resolve);
      }),
  );
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  assert.equal(
    (await failure(testExecutor({ backend: "self-hosted", url, token: GOOD, organization: "x" }))).code,
    "not-executor",
  );
  for (const bad of ["", "executor.home.lan", "ftp://x.lan", "https://user:pass@x.lan", "https://x.lan/?a=1"]) {
    assert.throws(
      () => cleanAddress(bad),
      (error: unknown) => error instanceof ExecutorSetupError && error.code === "bad-address",
      bad,
    );
  }
  assert.equal(cleanAddress(" https://Executor.Home.lan/ "), "https://executor.home.lan");
});

test("the organization is read from every shape of /api/context Executor may use", () => {
  assert.equal(organizationFrom({ organization: { slug: "a", id: "org_1" } }), "a");
  assert.equal(organizationFrom({ organization: { id: "org_1" } }), "org_1");
  assert.equal(organizationFrom({ org: "b" }), "b");
  assert.equal(organizationFrom({ organizations: [{ slug: "only" }] }), "only");
  assert.equal(
    organizationFrom({ organizations: [{ slug: "one" }, { slug: "two" }] }),
    null,
    "several: the person picks",
  );
  assert.equal(organizationFrom({ user: { email: "x" } }), null);
  assert.equal(organizationFrom(null), null);
  assert.equal(organizationFrom("text"), null);
});

// ---------- the routes ----------

async function serve(
  t: TestContext,
  { origin = true, fake, delay = 0 }: { origin?: boolean; fake: Fake; delay?: number },
) {
  const dir = await mkdtemp(path.join(tmpdir(), "executor-routes-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, "executor.json");
  const store = createSavedExecutorStore(file);
  let configuration = executorConfigurationWith(store.read(), {}, quiet);
  let changes = 0;
  const routes = createExecutorSetupRoutes({
    store,
    configuration: () => configuration,
    changed: () => {
      configuration = executorConfigurationWith(store.read(), {}, quiet);
      changes++;
    },
    send: (res, status, body, headers) => {
      res.writeHead(status, { "content-type": "application/json", ...headers });
      res.end(JSON.stringify(body));
    },
    readBody: async (req) => {
      let text = "";
      for await (const chunk of req) text += chunk;
      return JSON.parse(text || "{}");
    },
    requireJson: () => {},
    checkOrigin: () => origin,
    // `delay` keeps Executor busy long enough for a second click to arrive while the first is being checked.
    options: {
      fetch: (async (input, init) => {
        if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
        return toFake(fake)(input, init);
      }) as typeof fetch,
      timeoutMs: 3000,
    },
  });
  const server = http.createServer(async (req, res) => {
    try {
      if (!(await routes.handle(req, res, new URL(req.url!, "http://x")))) {
        res.writeHead(404);
        res.end();
      }
    } catch (error) {
      res.writeHead((error as { status?: number }).status ?? 500, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: (error as Error).message }));
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(
    () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(resolve);
      }),
  );
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = async (method: string, route: string, body?: unknown) => {
    const response = await fetch(base + route, {
      method,
      headers: { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    return { status: response.status, text, body: JSON.parse(text) as Record<string, any> };
  };
  return { call, file, store, changes: () => changes };
}

test("Test & save: a good token is verified, saved privately, and never comes back", async (t) => {
  const fake = await fakeExecutor(t);
  const s = await serve(t, { fake });
  const before = await s.call("GET", "/api/executor/settings");
  assert.equal(before.body.source, "none");
  assert.equal(before.body.tokensUrl, CLOUD_TOKENS_URL);
  const saved = await s.call("PUT", "/api/executor/settings", { backend: "cloud", token: GOOD });
  assert.equal(saved.status, 200);
  assert.deepEqual(
    {
      source: saved.body.source,
      backend: saved.body.backend,
      organization: saved.body.organization,
      apps: saved.body.apps,
      hasToken: saved.body.hasToken,
      tokenHint: saved.body.tokenHint,
    },
    { source: "app", backend: "cloud", organization: "acme-home", apps: 2, hasToken: true, tokenHint: "••••3f9a" },
  );
  assert.equal(s.changes(), 1, "the gateway was told to rebuild its configuration and the bots' tool config");
  // The token is on disk in a private file, and in no response at all.
  assert.equal(JSON.parse(await readFile(s.file, "utf8")).token, GOOD);
  if (process.platform !== "win32") assert.equal((await stat(s.file)).mode & 0o077, 0);
  for (const text of [saved.text, (await s.call("GET", "/api/executor/settings")).text])
    assert.doesNotMatch(text, /exe_live_0123/);
  assert.equal((await s.call("GET", "/api/executor/settings")).body.tokenHint, "••••3f9a");
});

test("a token Executor refuses is not saved, and the answer is the plain-words error", async (t) => {
  const fake = await fakeExecutor(t);
  const s = await serve(t, { fake });
  const refused = await s.call("PUT", "/api/executor/settings", { backend: "cloud", token: EXPIRED });
  assert.equal(refused.status, 422);
  assert.equal(refused.body.code, "expired");
  assert.equal(s.store.read(), null);
  assert.equal(s.changes(), 0);
  await assert.rejects(readFile(s.file), { code: "ENOENT" });
  const needs = await serve(t, { fake: await fakeExecutor(t, { context: null }) });
  const ask = await needs.call("PUT", "/api/executor/settings", { backend: "cloud", token: GOOD });
  assert.equal(ask.body.code, "needs-organization");
  const typed = await needs.call("PUT", "/api/executor/settings", {
    backend: "cloud",
    token: GOOD,
    organization: "acme-home",
  });
  assert.equal(typed.status, 200);
});

test("detect fills the organization in, and says so when the token is refused", async (t) => {
  const fake = await fakeExecutor(t);
  const s = await serve(t, { fake });
  assert.deepEqual((await s.call("POST", "/api/executor/settings/detect", { backend: "cloud", token: GOOD })).body, {
    organization: "acme-home",
  });
  const refused = await s.call("POST", "/api/executor/settings/detect", { backend: "cloud", token: EXPIRED });
  assert.equal(refused.status, 422);
  assert.equal(s.store.read(), null, "detecting saves nothing");
});

test("Disconnect removes the saved token", async (t) => {
  const fake = await fakeExecutor(t);
  const s = await serve(t, { fake });
  await s.call("PUT", "/api/executor/settings", {
    backend: "self-hosted",
    url: fake.origin,
    token: GOOD,
    organization: "acme-home",
  });
  assert.equal(s.store.read()?.url, fake.origin);
  const gone = await s.call("DELETE", "/api/executor/settings");
  assert.equal(gone.status, 200);
  assert.deepEqual(
    { source: gone.body.source, hasToken: gone.body.hasToken, tokenHint: gone.body.tokenHint },
    { source: "none", hasToken: false, tokenHint: null },
  );
  assert.equal(s.store.read(), null);
  await assert.rejects(readFile(s.file), { code: "ENOENT" });
  assert.equal(s.changes(), 2);
});

test("a request from another origin changes nothing", async (t) => {
  const fake = await fakeExecutor(t);
  const s = await serve(t, { fake, origin: false });
  assert.equal((await s.call("PUT", "/api/executor/settings", { backend: "cloud", token: GOOD })).status, 403);
  assert.equal((await s.call("DELETE", "/api/executor/settings")).status, 403);
  assert.equal((await s.call("POST", "/api/executor/settings/detect", { backend: "cloud", token: GOOD })).status, 403);
  assert.equal(fake.requests.length, 0, "Executor was never asked");
  assert.equal((await s.call("GET", "/api/executor/settings")).status, 200, "reading what is set up needs no origin");
});

test("a second Test & save while the first is being checked is refused, not raced", async (t) => {
  const fake = await fakeExecutor(t);
  const s = await serve(t, { fake, delay: 150 });
  const [one, two] = await Promise.all([
    s.call("PUT", "/api/executor/settings", { backend: "cloud", token: GOOD }),
    s.call("PUT", "/api/executor/settings", { backend: "cloud", token: GOOD }),
  ]);
  assert.deepEqual([one.status, two.status].toSorted(), [200, 409]);
  assert.equal(s.changes(), 1);
});

test("a body that isn't a backend is a 400, and nothing is asked of Executor", async (t) => {
  const fake = await fakeExecutor(t);
  const s = await serve(t, { fake });
  assert.equal((await s.call("PUT", "/api/executor/settings", { backend: "elsewhere", token: GOOD })).status, 400);
  assert.equal(
    (await s.call("PUT", "/api/executor/settings", { backend: "cloud", token: "two words" })).body.code,
    "bad-token",
  );
  assert.equal(fake.requests.length, 0);
});

test("Cloud's address is EXECUTOR_CLOUD_API_URL when that is a plain https address, and Cloud's own otherwise", async () => {
  const asked: string[] = [];
  const capture = (async (input: string | URL | Request) => {
    asked.push(String(input));
    return Response.json([{ slug: "gmail" }]);
  }) as typeof fetch;
  const input = { backend: "cloud", token: GOOD, organization: "acme-home" } as const;
  const result = await testExecutor(input, { fetch: capture, cloudApi: "https://executor.proxy.test/" });
  assert.deepEqual(asked, ["https://executor.proxy.test/api/organizations/acme-home/apps"]);
  assert.equal(result.apiUrl, "https://executor.proxy.test");
  for (const unsafe of ["http://executor.proxy.test", "https://user:pw@executor.proxy.test", "not an address", ""]) {
    const before = asked.length;
    await testExecutor(input, { fetch: capture, cloudApi: unsafe });
    assert.equal(asked[before], `${CLOUD_API}/api/organizations/acme-home/apps`, unsafe);
  }
});

test("an organization Executor names that isn't a slug or an id is refused in plain words, and never echoed", async (t) => {
  for (const hostile of ["../../etc/passwd", "<script>alert(1)</script>", "a b", "x".repeat(300), "evil\nname"]) {
    const fake = await fakeExecutor(t, { context: { organization: hostile } });
    const detect = await failure(detectOrganization({ backend: "cloud", token: GOOD }, { fetch: toFake(fake) }));
    assert.equal(detect.code, "needs-organization");
    const tested = await failure(testExecutor({ backend: "cloud", token: GOOD }, { fetch: toFake(fake) }));
    assert.equal(tested.code, "needs-organization");
    assert.doesNotMatch(`${detect.title} ${detect.message} ${tested.message}`, /script|passwd|evil|xxxx/);
    assert.deepEqual(
      fake.requests.map((request) => request.path).filter((route) => route.startsWith("/api/organizations")),
      [],
      "no request carries the hostile name",
    );
  }
  const fine = await fakeExecutor(t, { context: { organization: { slug: "acme_home.2" } } });
  assert.equal(await detectOrganization({ backend: "cloud", token: GOOD }, { fetch: toFake(fine) }), "acme_home.2");
});

test("a redirect from a self-hosted Executor fails the request and the token never goes to the other host", async (t) => {
  const other = await fakeExecutor(t);
  const redirecting = http.createServer((_req, res) => {
    res.writeHead(307, { location: `${other.origin}/api/organizations/acme-home/apps` });
    res.end();
  });
  await new Promise<void>((resolve) => redirecting.listen(0, "127.0.0.1", resolve));
  t.after(
    () =>
      new Promise((resolve) => {
        redirecting.closeAllConnections();
        redirecting.close(resolve);
      }),
  );
  const url = `http://127.0.0.1:${(redirecting.address() as AddressInfo).port}`;
  for (const run of [
    () => testExecutor({ backend: "self-hosted", url, token: GOOD, organization: "acme-home" }),
    () => detectOrganization({ backend: "self-hosted", url, token: GOOD }),
  ]) {
    const refused = await failure(run());
    assert.equal(refused.code, "unreachable");
  }
  assert.equal(other.requests.length, 0, "the other host was never asked, so it never saw an Authorization header");
});
