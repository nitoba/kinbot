// (#306) An organization's colour and logo, deleting one, and what each refuses: a logo that isn't a PNG, JPG or SVG, one
// over 2 MB, an SVG that scripts, a non-empty organization, and the first one.
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import http, { type IncomingMessage, type OutgoingHttpHeaders, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { createOrganizationRoutes, logoKind, MAX_LOGO_BYTES, type Contents } from "./organization-routes.mts";
import { openOrganizationsStore } from "./organizations-store.mts";

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32)]);
const SVG =
  '<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><rect width="1" height="1"/></svg>';

async function serve(t: TestContext, contents: Contents = { bots: [], rooms: [] }) {
  const dir = mkdtempSync(path.join(tmpdir(), "kinbot-org-look-"));
  const store = openOrganizationsStore(dir);
  store.placeUnowned({ bots: [], rooms: [] });
  let changes = 0;
  const routes = createOrganizationRoutes({
    store: () => store,
    send: (res, status, body, headers: OutgoingHttpHeaders = {}) => {
      const raw = Buffer.isBuffer(body);
      res.writeHead(status, { "content-type": raw ? "application/octet-stream" : "application/json", ...headers });
      res.end(raw ? body : JSON.stringify(body));
    },
    readBody: async (req: IncomingMessage) => {
      let text = "";
      for await (const chunk of req) text += chunk;
      return text ? JSON.parse(text) : {};
    },
    requireJson: () => {},
    contents: async () => contents,
    logoDir: path.join(dir, "organization-logos"),
    onChange: () => changes++,
  });
  const server = http.createServer(async (req: IncomingMessage, res: ServerResponse) => {
    if (!(await routes.handle(req, res, new URL(req.url!, "http://localhost")))) res.writeHead(404).end("{}");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = async (method: string, pathname: string, body?: unknown, type = "application/json") => {
    const response = await fetch(base + pathname, {
      method,
      headers: { "content-type": type },
      ...(body === undefined
        ? {}
        : {
            body: Buffer.isBuffer(body) ? new Uint8Array(body) : typeof body === "string" ? body : JSON.stringify(body),
          }),
    });
    const isJson = response.headers.get("content-type")?.startsWith("application/json");
    return {
      status: response.status,
      headers: response.headers,
      body: (isJson ? await response.json() : null) as Record<string, any>,
    };
  };
  return { call, store, dir, changes: () => changes };
}

test("an organization is made with a colour, recoloured, and listed with where each bot and room is", async (t) => {
  const { call, store, changes } = await serve(t, { bots: [{ slug: "ana" }], rooms: [] });
  store.placeBot("ana", store.list()[0].id);
  const made = await call("POST", "/api/organizations", { name: "Empresa", color: "amber" });
  assert.equal(made.status, 201);
  assert.equal(made.body.organization.color, "amber");
  assert.equal(made.body.organization.logo, null);
  const recoloured = await call("PATCH", `/api/organizations/${made.body.organization.id}`, { color: "violet" });
  assert.equal(recoloured.body.organization.color, "violet");
  assert.equal(recoloured.body.organization.name, "Empresa");
  assert.equal(
    (await call("PATCH", `/api/organizations/${made.body.organization.id}`, { color: "beige" })).status,
    400,
  );
  const listed = await call("GET", "/api/organizations");
  assert.deepEqual(
    listed.body.organizations.map((one: { name: string; color: string; bots: number }) => [one.color, one.bots]),
    [
      ["teal", 1],
      ["violet", 0],
    ],
  );
  assert.equal(listed.body.placement.bots.ana, store.list()[0].id);
  assert.ok(changes() >= 2);
});

test("a logo is a PNG, JPG or SVG of at most 2 MB, told by its bytes, and is served so it runs nothing", async (t) => {
  const { call, dir } = await serve(t);
  const { body } = await call("POST", "/api/organizations", { name: "Empresa" });
  const id = body.organization.id;
  const logo = `/api/organizations/${id}/logo`;

  assert.equal((await call("PUT", logo, "just text", "text/plain")).status, 415, "a type that isn't an image");
  assert.equal((await call("PUT", logo, Buffer.from("GIF89a....."), "image/png")).status, 415, "bytes that aren't");
  assert.equal((await call("PUT", logo, "<html><svg></svg></html>", "image/svg+xml")).status, 415, "not an SVG");
  const big = Buffer.concat([PNG, Buffer.alloc(MAX_LOGO_BYTES)]);
  const tooBig = await call("PUT", logo, big, "image/png");
  assert.equal(tooBig.status, 413);
  assert.match(tooBig.body.error, /2 MB/);

  const saved = await call("PUT", logo, PNG, "image/png");
  assert.equal(saved.status, 200);
  assert.match(saved.body.organization.logo, new RegExp(`^${logo}\\?v=[a-f0-9]{8}$`));
  const read = await call("GET", logo);
  assert.equal(read.status, 200);
  assert.equal(read.headers.get("content-type"), "image/png");
  assert.match(read.headers.get("content-security-policy") ?? "", /default-src 'none'.*sandbox/);

  // An SVG replaces the PNG: one file per organization. What scripts is taken out before it is kept.
  const scripted = SVG.replace("<rect", '<script>alert(1)</script><rect onload="alert(1)"');
  assert.equal((await call("PUT", logo, scripted, "image/svg+xml")).status, 200);
  const svg = await call("GET", logo);
  assert.equal(svg.headers.get("content-type"), "image/svg+xml");
  assert.equal(svg.headers.get("x-content-type-options"), "nosniff");
  const kept = readFileSync(path.join(dir, "organization-logos", `${id}.svg`), "utf8");
  assert.doesNotMatch(kept, /script|onload|alert/);
  assert.match(kept, /<rect width="1" height="1"\/>/);
  assert.deepEqual(readdirSync(path.join(dir, "organization-logos")), [`${id}.svg`]);

  const removed = await call("DELETE", logo);
  assert.equal(removed.body.organization.logo, null);
  assert.equal((await call("GET", logo)).status, 404);
  assert.deepEqual(readdirSync(path.join(dir, "organization-logos")), []);
});

test("the logo kind is read from the bytes", () => {
  assert.equal(logoKind(PNG), "png");
  assert.equal(logoKind(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0])), "jpg");
  assert.equal(logoKind(Buffer.from(SVG)), "svg");
  assert.equal(logoKind(Buffer.from("<html><svg></svg></html>")), null);
});

test("only an empty organization is deleted, never the first, and whoever looked at it moves to the first", async (t) => {
  const contents: { bots: { slug: string }[]; rooms: { id: string }[] } = { bots: [], rooms: [] };
  const { call, store } = await serve(t, contents);
  const first = store.list()[0].id;
  const made = (await call("POST", "/api/organizations", { name: "Estúdio" })).body.organization.id;
  await call("PUT", "/api/organizations/current", { id: made });

  const personal = await call("DELETE", `/api/organizations/${first}`);
  assert.equal(personal.status, 409);
  assert.match(personal.body.error, /first organization/);

  store.placeBot("dev", made);
  contents.bots.push({ slug: "dev" });
  const full = await call("DELETE", `/api/organizations/${made}`);
  assert.equal(full.status, 409);
  assert.match(full.body.error, /bots and rooms first/);
  assert.ok(store.find(made));

  // The bot was deleted: its row is left over, but nothing is in the organization any more.
  contents.bots.length = 0;
  const deleted = await call("DELETE", `/api/organizations/${made}`);
  assert.equal(deleted.status, 200);
  assert.equal(deleted.body.current, first);
  assert.equal(store.find(made), null);
  assert.equal(store.placements().bots.dev, undefined);
  assert.equal((await call("DELETE", `/api/organizations/${made}`)).status, 404);
});
