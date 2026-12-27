// What the people's tests share (organizations stage 2): an install with the server's owner, two organizations with rooms,
// and the account, invite and people routes behind one small server, with a clock the test moves. The gateway around them is
// in people-gateway.test.mts.
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { type TestContext } from "node:test";
import { createAccount } from "./account.mts";
import { createActionLog, installActionLog } from "./action-log.mts";
import { ANA, browser } from "./account-testkit.mts";
import type { AiAccount } from "./invite-reach.mts";
import type { UsageEntry } from "./bot-usage.mts";
import type { SpendDisplay } from "../shared/spend.mts";
import { createOrgSpend } from "./org-spend.mts";
import { openOrganizationsStore } from "./organizations-store.mts";
import { organizationLabel } from "./organization-routes.mts";
import { roomAttributions, type AttributionSource } from "./room-author.mts";
import { createPeopleWire } from "./people-wire.mts";
import { createAccountRoutes } from "./routes/account.mts";
import { testDir } from "./testdirs.mts";

export const CHROME =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0 Safari/537.36";
export const BRUNO = { name: "Bruno", email: "bruno@example.com", password: "bruno has a password" };
export const CARLA = { name: "Carla", email: "carla@example.com", password: "carla has a password" };
export const DANI = { name: "Dani", email: "dani@example.com", password: "dani has a password" };
export const HOUR = 3600_000;
export const DAY = 24 * HOUR;

export type Kit = Awaited<ReturnType<typeof peopleSetup>>;

export async function peopleSetup(
  t: TestContext,
  { implicitOwner = true, platform = "linux" }: { implicitOwner?: boolean; platform?: string } = {},
) {
  const keysDir = testDir("people-");
  const at = { offset: 0 };
  const now = () => Date.now() + at.offset;
  const ended: string[] = [];

  /** People who lost their last organization (the gateway forgets their push devices). */
  const forgotten: string[] = [];
  const facts = {
    /** Whoever asks is the server's owner of an install with no account (the open install). */
    open: false,
    isolated: true,
    aiAccounts: [] as AiAccount[],
    bots: {
      fin: { slug: "fin", name: "Fin", instanceId: "claudeAgent" },
      ops: { slug: "ops", name: "Ops", instanceId: "claudeAgent" },
      cdx: { slug: "cdx", name: "Cdx", instanceId: "codex" },
      emp: { slug: "emp", name: "Emp", instanceId: "claudeAgent" },
      adopted: { slug: "adopted", name: "Old", instanceId: "claudeAgent", adopted: true },
    } as Record<string, { slug: string; name: string; instanceId: string; adopted?: boolean }>,
  };

  const orgs = openOrganizationsStore(keysDir);
  t.after(() => orgs.close());
  const first = orgs.placeUnowned({
    bots: [{ slug: "fin" }, { slug: "ops" }],
    rooms: [{ id: "r-fin" }, { id: "r-ops" }],
  }).organization;
  const company = orgs.create("Empresa");
  orgs.placeRoom("r-emp1", company.id);
  orgs.placeRoom("r-emp2", company.id);
  orgs.placeBot("emp", company.id);
  const roomList: { id: string; name: string; members: { slug: string }[]; folder?: string }[] = [
    { id: "r-fin", name: "Financeiro", members: [{ slug: "fin" }, { slug: "cdx" }] },
    { id: "r-ops", name: "Operações", members: [{ slug: "ops" }] },
    { id: "r-emp1", name: "Geral", members: [{ slug: "emp" }, { slug: "adopted" }] },
    { id: "r-emp2", name: "Projetos", members: [{ slug: "emp" }] },
  ];

  // Team usage (stage 3): a ledger and the rooms' turns the test fills, and the real module over them.
  const ledger: UsageEntry[] = [];
  const roomTurns: Record<string, any[]> = {};
  /** Other places that know whose a turn was (the private chats'), asked before the rooms'. */
  const extraSources: AttributionSource[] = [];
  /** How the server owner counts money (Settings › Usage and limits); null: not read. */
  const spendDisplay: { value: SpendDisplay | null } = { value: null };
  const spend = createOrgSpend({
    file: `${keysDir}/org-spend.json`,
    entries: async () => ledger,
    // One million input tokens cost $1: a test says its dollars in tokens.
    prices: async () => ({ priced: { input: 1, output: 5, cacheRead: 0.1, cacheWrite: 1.25 } }),
    zone: async () => "UTC",
    sources: async () => [
      ...extraSources,
      roomAttributions(
        roomList.map((room) => ({
          ...room,
          members: room.members.map((member) => ({ threadId: `th-${room.id}-${member.slug}` })),
          formerMembers: [],
          turns: roomTurns[room.id] ?? [],
        })),
        (id) => orgs.roomOrganization(id),
      ),
    ],
    rooms: async (orgId) =>
      roomList.filter((room) => orgs.roomOrganization(room.id) === orgId).map(({ id, name }) => ({ id, name })),
    people: (orgId) =>
      wire.people.store
        .roster(orgId)
        .map(({ personId, role }) => ({ personId, role, name: wire.people.store.nameOf(personId) })),
    personName: (personId) => wire.people.store.nameOf(personId),
    display: async () => spendDisplay.value ?? Promise.reject(new Error("no display")),
    now,
  });

  const account = createAccount({
    keysDir,
    firstStart: true,
    now,
    onEnded: (list) => ended.push(...list.map((each) => each.id)),
  });
  // The action log (stage 4), installed as the gateway installs it: every route's change writes to it.
  const actionLog = createActionLog({
    keysDir,
    person: (id) => account.store.user(id),
    owner: () => ({ id: account.store.owner()?.id ?? null, name: account.store.owner()?.name ?? "" }),
    // As the gateway wires it: a custom role's name by its id (the wire is made just below).
    roleName: (orgId, id) => wire.people.store.roleNameOf(orgId, id),
    now,
  });
  installActionLog(actionLog);
  t.after(() => {
    installActionLog(null);
    actionLog.close();
  });
  /** The rooms whose switch "Members approve" is on. */
  const membersApprove = new Set<string>();
  const wire = createPeopleWire({
    membersApprove: (room) => membersApprove.has(room),
    actionLog,
    account,
    organizations: () => orgs,
    logoDir: `${keysDir}/organization-logos`,
    rooms: async () => roomList,
    bot: async (slug) => facts.bots[slug] ?? null,
    platform,
    isolated: async () => facts.isolated,
    forgotten: (personId) => forgotten.push(personId),
    usage: {
      spend,
      orgName: (orgId) => {
        const row = orgs.find(orgId);
        return row ? organizationLabel(row) : null;
      },
    },
    apps: async (slug) => (slug === "emp" ? 4 : 2),
    vaultItems: async (slug) => (slug === "emp" ? 7 : 1),
    aiAccounts: async () => facts.aiAccounts,
    owner: async (req) => (facts.open ? { id: "owner" } : account.who(req)),
    insecure: (req) => req.headers["x-test-insecure"] === "1",
    // Like the gateway: a link begins with an address this install knows (here, this machine), never a Host nobody configured.
    linkOrigin: (req) => (/^127\.0\.0\.1:\d+$/.test(req.headers.host ?? "") ? `http://${req.headers.host}` : null),
    botSlug: async (req) => (req.headers.authorization === "Bearer fin-key" ? "fin" : null),
    now,
    implicitOwner,
    readBody: async (req) => {
      let text = "";
      for await (const chunk of req) text += chunk;
      return text ? JSON.parse(text) : {};
    },
    requireJson: (req) => {
      if (!req.headers["content-type"]?.startsWith("application/json"))
        throw Object.assign(new Error("json"), { status: 415 });
    },
    send: (res, status, body, headers = {}) => {
      res.writeHead(status, { "content-type": "application/json", ...headers });
      res.end(JSON.stringify(body));
    },
  });
  const accountRoutes = createAccountRoutes({
    account,
    now,
    people: wire.people,
    signedInBefore: async () => true,
    appPasswordSet: async () => false,
    appPasswordMatches: async () => false,
    onCreated: async () => {},
    requireJson: (req) => {
      if (!req.headers["content-type"]?.startsWith("application/json"))
        throw Object.assign(new Error("json"), { status: 415 });
    },
    readBody: async (req) => {
      let text = "";
      for await (const chunk of req) text += chunk;
      return text ? JSON.parse(text) : {};
    },
    isHttps: (req) => req.headers["x-forwarded-proto"] === "https",
    send: (res, status, body, headers = {}) => {
      res.writeHead(status, { "content-type": "application/json", ...headers });
      res.end(JSON.stringify(body));
    },
  });
  const inviteRoutes = wire.inviteRoutes(accountRoutes.shared);

  const server = http.createServer((req, res) => {
    const url = new URL(req.url!, "http://x");
    // Test-only paths, named by their first segment: this file is not a route of the gateway.
    const [, segment] = url.pathname.split("/");
    if (segment === "stream") {
      account.hold(req, res);
      res.writeHead(200, { "content-type": "text/event-stream" });
      return void res.write("hello\n\n");
    }
    if (segment === "who") {
      return void wire.principal(req).then((principal) => {
        res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(principal));
      });
    }
    const routes =
      url.pathname === "/api/account/usage"
        ? wire.peopleRoutes
        : url.pathname.startsWith("/api/account")
          ? accountRoutes
          : segment === "api" && url.pathname.split("/")[2] === "invites"
            ? inviteRoutes
            : wire.peopleRoutes;
    routes.handle(req, res, url).then(
      (done) => done || res.writeHead(404).end(),
      (error) => res.writeHead(error.status ?? 500).end(String(error.stack)),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    account.stop();
  });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const visit = (headers: Record<string, string> = {}) => browser(base, { "user-agent": CHROME, ...headers });

  const kit = {
    account,
    wire,
    people: wire.people,
    store: wire.people.store,
    orgs,
    first,
    company,
    facts,
    keysDir,
    base,
    /** Team usage: the ledger the test fills, the turns its rooms have by room id, and the module that reads them. */
    ledger,
    roomTurns,
    extraSources,
    spendDisplay,
    membersApprove,
    roomList,
    spend,
    actionLog,
    /** A discussion opened from a channel of the first organization. */
    addDiscussion(id: string, parentId: string, name: string, slug = "fin") {
      orgs.placeRoom(id, first.id);
      roomList.push({ id, name, parentId, members: [{ slug }] } as never);
    },
    ended,
    forgotten,
    visit,
    later: (ms: number) => (at.offset += ms),
    /** The server's owner, signed in. */
    async owner() {
      const page = visit();
      const made = await page.post("/api/account", { ...ANA, token: account.store.mintLink("setup") });
      assert.equal(made.status, 201, JSON.stringify(made.body));
      return page;
    },
    /** A link to an organization, made by `page`. */
    async invite(
      page: ReturnType<typeof visit>,
      org: string,
      input: { role?: string; rooms?: string[]; validityMs?: number; uses?: number } = {},
    ) {
      const made = await page.post(`/api/organizations/${org}/invites`, {
        role: "member",
        rooms: org === company.id ? ["r-emp1"] : ["r-fin"],
        validityMs: DAY,
        uses: 1,
        ...input,
      });
      return {
        ...made,
        link: made.body.link as string,
        secret: String(made.body.link ?? "").split("#invite=")[1] ?? "",
        id: made.body.invite?.id as string,
      };
    },
    /** A person who came in by a link: their own browser, signed in. */
    async join(secret: string, who: { name: string; email: string; password: string }, page = visit()) {
      const made = await page.post("/api/invites/accept", { secret, ...who, password2: who.password });
      assert.equal(made.status, 201, JSON.stringify(made.body));
      return page;
    },
    /** Someone with a role, by the owner's link. */
    async person(
      owner: ReturnType<typeof visit>,
      org: string,
      who: { name: string; email: string; password: string },
      role: string,
      rooms?: string[],
    ) {
      const made = await kit.invite(owner, org, { role, ...(rooms ? { rooms } : {}) });
      assert.equal(made.status, 201, JSON.stringify(made.body));
      const page = await kit.join(made.secret, who);
      const me = (await page.get("/api/account/me")).body;
      return { page, id: me.person.id as string };
    },
  };
  return kit;
}
