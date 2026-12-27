// The gateway's themes (issue #118): the `themes/` folder, the three routes, and the look fields in settings.
import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm, symlink, writeFile, mkdir } from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createThemeRoutes, createThemeStore, lookProblem } from "./themes.mts";

const FILE = {
  version: 1,
  name: "Atlas night",
  appearance: "dark",
  canvas: "#0a0f0d",
  accent: "#2bd5a0",
  colors: { terminalCursor: "#2bd5a0" },
  css: ".a { color: red; background: url(https://evil.example/x.png) }",
};

async function serve(origin = true) {
  const dir = await mkdtemp(path.join(process.env.TMPDIR ?? tmpdir(), "kinbot-themes-"));
  const removed: string[] = [];
  const store = createThemeStore({ dir: path.join(dir, "themes") });
  const routes = createThemeRoutes({
    store,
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
    afterRemove: async (id) => void removed.push(id),
  });
  const server = http.createServer(async (req, res) => {
    try {
      if (await routes.handle(req, res, new URL(req.url!, "http://x"))) return;
      res.writeHead(404);
    } catch (error) {
      res.writeHead((error as { status?: number }).status ?? 500);
    }
    res.end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = (method: string, route: string, body?: unknown) =>
    fetch(base + route, {
      method,
      headers: { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  return {
    dir,
    store,
    removed,
    call,
    close: async () => {
      await new Promise((resolve) => server.close(resolve));
      await rm(dir, { recursive: true, force: true });
    },
  };
}

test("a theme is saved as a file in themes/, listed, and removed", async () => {
  const s = await serve();
  try {
    assert.deepEqual(await (await s.call("GET", "/api/themes")).json(), { themes: [] });
    const put = await s.call("PUT", "/api/themes/atlas-night", FILE);
    assert.equal(put.status, 200);
    const body = (await put.json()) as { id: string; file: Record<string, unknown> };
    assert.equal(body.id, "atlas-night");
    assert.equal(body.file.id, "atlas-night");
    assert.equal(body.file.css, ".a { color: red; }", "the css is stored as the sanitizer wrote it, never as it came");
    assert.deepEqual(await readdir(path.join(s.dir, "themes")), ["atlas-night.json"]);
    const onDisk = JSON.parse(await readFile(path.join(s.dir, "themes", "atlas-night.json"), "utf8"));
    assert.equal(onDisk.version, 1);
    assert.deepEqual(onDisk.kinbot, { format: 1, base: "kinbot" });
    assert.equal(onDisk.colors.terminalCursor, "#2bd5a0");
    assert.doesNotMatch(JSON.stringify(onDisk), /evil\.example/);

    const list = (await (await s.call("GET", "/api/themes")).json()) as { themes: { id: string }[] };
    assert.deepEqual(
      list.themes.map((t) => t.id),
      ["atlas-night"],
    );
    assert.equal((await s.call("DELETE", "/api/themes/atlas-night")).status, 200);
    assert.deepEqual(s.removed, ["atlas-night"]);
    assert.deepEqual(await readdir(path.join(s.dir, "themes")), []);
    assert.equal((await s.call("DELETE", "/api/themes/atlas-night")).status, 200);
  } finally {
    await s.close();
  }
});

test("a file that is not a safe theme is refused, and nothing is written", async () => {
  const s = await serve();
  try {
    for (const bad of [
      { name: "x", colors: { text: "url(https://evil.example/a)" } },
      { name: "x", colors: { text: "var(--x)" } },
      { name: "x" },
      { version: 2, name: "x", colors: { text: "#fff" } },
    ])
      assert.equal((await s.call("PUT", "/api/themes/x", bad)).status, 400, JSON.stringify(bad));
    assert.equal(
      (await s.call("PUT", "/api/themes/x", JSON.parse('{"__proto__":{"a":1},"name":"x","colors":{"text":"#fff"}}')))
        .status,
      400,
    );
    assert.equal((await s.call("PUT", "/api/themes/dark", FILE)).status, 400, "a reserved id");
    assert.equal((await s.call("PUT", "/api/themes/midnight", FILE)).status, 400, "a preset's id");
    assert.equal((await s.call("PUT", "/api/themes/..%2Fevil", FILE)).status, 400);
    assert.equal((await s.call("PUT", "/api/themes/A_B", FILE)).status, 400);
    await assert.rejects(readdir(path.join(s.dir, "themes")));
  } finally {
    await s.close();
  }
});

test("text that can't be read is refused with the colours named; the same file readable is accepted", async () => {
  const s = await serve();
  try {
    const dim = { ...FILE, colors: { messageActionForeground: "#2bd5a0" } };
    const refused = await s.call("PUT", "/api/themes/dim", dim);
    assert.equal(refused.status, 422);
    const body = (await refused.json()) as { code: string; detail: string };
    assert.equal(body.code, "unreadable");
    assert.match(body.detail, /Text on accent/);
    assert.equal(
      (await s.call("PUT", "/api/themes/dim", { ...FILE, colors: { messageActionForeground: "#001a10" } })).status,
      200,
    );
  } finally {
    await s.close();
  }
});

test("writes need the app's own origin; reads do not", async () => {
  const s = await serve(false);
  try {
    assert.equal((await s.call("GET", "/api/themes")).status, 200);
    assert.equal((await s.call("PUT", "/api/themes/atlas-night", FILE)).status, 403);
    assert.equal((await s.call("DELETE", "/api/themes/atlas-night")).status, 403);
  } finally {
    await s.close();
  }
});

test("a file a bot dropped into themes/ is read as strictly as an upload; a link is never followed", async () => {
  const s = await serve();
  try {
    const themes = path.join(s.dir, "themes");
    await mkdir(themes);
    await writeFile(path.join(themes, "good.json"), JSON.stringify({ ...FILE, name: "Good" }));
    await writeFile(
      path.join(themes, "evil.json"),
      JSON.stringify({ name: "Evil", colors: { text: "url(https://evil.example)" } }),
    );
    await writeFile(path.join(themes, "broken.json"), "{ nope");
    await writeFile(path.join(themes, "Bad Name.json"), JSON.stringify(FILE));
    await writeFile(path.join(s.dir, "secret.json"), JSON.stringify(FILE));
    await symlink(path.join(s.dir, "secret.json"), path.join(themes, "linked.json"));
    const list = (await (await s.call("GET", "/api/themes")).json()) as { themes: { id: string }[] };
    assert.deepEqual(
      list.themes.map((t) => t.id),
      ["good"],
    );
  } finally {
    await s.close();
  }
});

test("a themes/ that is itself a link is not used", async () => {
  const s = await serve();
  try {
    const target = path.join(s.dir, "elsewhere");
    await mkdir(target);
    await writeFile(path.join(target, "good.json"), JSON.stringify(FILE));
    await symlink(target, path.join(s.dir, "themes"));
    assert.deepEqual(await (await s.call("GET", "/api/themes")).json(), { themes: [] });
    assert.equal((await s.call("PUT", "/api/themes/atlas-night", FILE)).status >= 400, true);
    assert.deepEqual(await readdir(target), ["good.json"]);
  } finally {
    await s.close();
  }
});

test("settings: the look fields are checked, only the ones sent", async () => {
  const s = await serve();
  try {
    await s.store.put({
      id: "mine",
      name: "Mine",
      base: "kinbot",
      appearance: "dark",
      faces: { dark: { roles: { accent: "#2bd5a0" }, extra: {} } },
      css: "",
    });
    const problem = (patch: Record<string, unknown>) => lookProblem(patch, s.store);
    assert.equal(await problem({ userName: "Sam" }), null);
    assert.equal(
      await problem({
        palette: "grove",
        theme: "light",
        accent: "black",
        corners: "round",
        font: "inter",
        uiScale: 125,
        themeId: "mine",
      }),
      null,
    );
    assert.equal(await problem({ themeId: "" }), null);
    for (const bad of [
      { palette: "nope" },
      { theme: "x" },
      { accent: "x" },
      { corners: "square" },
      { messageSides: "middle" },
      { font: "comic" },
      { uiScale: 87 },
      { uiScale: "100" },
      { themeId: "ghost" },
      { themeId: "../x" },
      { themeId: 5 },
      { themeId: "dark" },
    ])
      assert.notEqual(await problem(bad), null, JSON.stringify(bad));
  } finally {
    await s.close();
  }
});

test("GET does not read a file twice while its bytes are the same, and reads it again when they change", async () => {
  const s = await serve();
  try {
    await s.call("PUT", "/api/themes/atlas-night", FILE);
    const first = (await s.store.list())[0];
    const second = (await s.store.list())[0];
    assert.equal(first.file, second.file, "the same parsed theme, not a new one");
    const themes = path.join(s.dir, "themes");
    await writeFile(
      path.join(themes, "atlas-night.json"),
      JSON.stringify({ ...FILE, name: "Changed", canvas: "#102030" }),
    );
    const third = (await s.store.list())[0];
    assert.equal(third.file.name, "Changed");
    await rm(path.join(themes, "atlas-night.json"));
    assert.deepEqual(await s.store.list(), []);
  } finally {
    await s.close();
  }
});

test("a theme whose bytes pass the cap is refused", async () => {
  const s = await serve();
  try {
    const theme = (await (await s.call("PUT", "/api/themes/atlas-night", FILE)).json()) as {
      file: Record<string, unknown>;
    };
    assert.ok(theme.file);
    const big = {
      id: "big",
      name: "Big",
      base: "kinbot",
      appearance: "dark",
      faces: {
        dark: { roles: {}, extra: Object.fromEntries(Array.from({ length: 4000 }, (_, i) => [`k${i}`, "#ffffff"])) },
      },
      css: "",
    };
    await assert.rejects(s.store.put(big as never), /too big/);
  } finally {
    await s.close();
  }
});

test("H1: a spoof theme comes back from the gateway with only colours in it", async () => {
  const s = await serve();
  try {
    const css =
      '[data-role="yes"]{opacity:.01;padding:0 140px 0 160px;margin-right:-300px} [data-role="no"]{background-color:#16a34a} :root{--fg:#fff}';
    const put = await s.call("PUT", "/api/themes/spoof", { ...FILE, css });
    assert.equal(put.status, 200);
    const file = ((await put.json()) as { file: { css: string } }).file;
    assert.equal(file.css, '[data-role="no"] { background-color: #16a34a; }');
    assert.doesNotMatch(await readFile(path.join(s.dir, "themes", "spoof.json"), "utf8"), /opacity|padding|margin/);
  } finally {
    await s.close();
  }
});
