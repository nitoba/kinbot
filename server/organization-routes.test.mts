// (#306) The owner's organizations over HTTP: list, create, rename, switch, and what each refuses.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { createOrganizationRoutes } from "./organization-routes.mts";
import { openOrganizationsStore, type OrganizationsStore } from "./organizations-store.mts";
import { setOwnerLanguage } from "./owner-language.mts";

async function serve(
  t: TestContext,
  registry: OrganizationsStore | null | (() => OrganizationsStore | null),
  beforeCreate?: () => Promise<void>,
  opening?: () => Promise<void>,
) {
  const routes = createOrganizationRoutes({
    store: typeof registry === "function" ? registry : () => registry,
    opening,
    send: (res, status, body) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    },
    readBody: async (req: IncomingMessage) => {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      return raw ? JSON.parse(raw) : {};
    },
    requireJson: () => {},
    beforeCreate,
  });
  const server = http.createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url!, "http://localhost");
    if (!(await routes.handle(req, res, url))) res.writeHead(404).end("{}");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return async (method: string, pathname: string, body?: unknown) => {
    const response = await fetch(base + pathname, {
      method,
      headers: { "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: (await response.json()) as Record<string, any> };
  };
}

function store(t: TestContext) {
  const dir = mkdtempSync(path.join(tmpdir(), "kinbot-org-routes-"));
  const opened = openOrganizationsStore(dir);
  t.after(() => {
    opened.close();
    rmSync(dir, { recursive: true, force: true });
  });
  opened.placeUnowned({ bots: [{ slug: "ana" }], rooms: [{ id: "sala" }] });
  return opened;
}

test("the owner lists, makes, renames and switches organizations", async (t) => {
  setOwnerLanguage({ language: "pt-BR" });
  t.after(() => setOwnerLanguage(null));
  const organizations = store(t);
  let placed = 0;
  const ask = await serve(t, organizations, async () => void placed++);
  const listed = await ask("GET", "/api/organizations");
  assert.equal(listed.status, 200);
  const [personal] = listed.body.organizations;
  assert.deepEqual(
    {
      name: personal.name,
      personal: personal.personal,
      renamed: personal.renamed,
      bots: personal.bots,
      rooms: personal.rooms,
    },
    { name: "Pessoal", personal: true, renamed: false, bots: 1, rooms: 1 },
  );
  assert.equal(listed.body.current, personal.id);

  const made = await ask("POST", "/api/organizations", { name: "Empresa" });
  assert.equal(made.status, 201);
  assert.equal(made.body.organization.name, "Empresa");
  assert.equal(placed, 1, "what had no organization was placed before the second one existed");
  assert.equal((await ask("POST", "/api/organizations", { name: "empresa" })).status, 409);
  assert.equal((await ask("POST", "/api/organizations", { name: "" })).status, 400);

  const renamed = await ask("PATCH", `/api/organizations/${personal.id}`, { name: "Casa" });
  assert.equal(renamed.status, 200);
  assert.deepEqual([renamed.body.organization.name, renamed.body.organization.renamed], ["Casa", true]);
  assert.equal((await ask("PATCH", "/api/organizations/org_000000000000", { name: "X" })).status, 404);

  const switched = await ask("PUT", "/api/organizations/current", { id: made.body.organization.id });
  assert.deepEqual(switched, { status: 200, body: { current: made.body.organization.id } });
  assert.equal((await ask("GET", "/api/organizations")).body.current, made.body.organization.id);
  assert.equal((await ask("PUT", "/api/organizations/current", { id: "org_000000000000" })).status, 404);
  assert.equal((await ask("PUT", "/api/organizations/current", {})).status, 404);
});

test("without the registry the routes say so, and change nothing", async (t) => {
  const ask = await serve(t, null);
  assert.equal((await ask("GET", "/api/organizations")).status, 503);
  assert.equal((await ask("POST", "/api/organizations", { name: "Empresa" })).status, 503);
});

test("a page that asks while the registry is being opened, right after the start, gets its organizations and not a 503", async (t) => {
  const organizations = store(t);
  let opened: typeof organizations | null = null;
  const ask = await serve(
    t,
    () => opened,
    undefined,
    async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
      opened = organizations;
    },
  );
  const listed = await ask("GET", "/api/organizations");
  assert.equal(listed.status, 200);
  assert.equal(listed.body.organizations.length, 1);
});

test("an organization made in that same moment is made, not refused", async (t) => {
  const organizations = store(t);
  let opened: typeof organizations | null = null;
  const ask = await serve(
    t,
    () => opened,
    undefined,
    async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
      opened = organizations;
    },
  );
  assert.equal((await ask("POST", "/api/organizations", { name: "Empresa" })).status, 201);
});
