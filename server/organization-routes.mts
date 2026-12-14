// The owner's organizations (#306, stage 1): list them, make one, rename one, and choose the one the app shows. Nothing
// filters by organization yet, except that a new bot or room is made in the current one. Every answer goes through `can()`.
import type { IncomingMessage } from "node:http";
import { can, type Actor } from "./organizations.mts";
import { OrganizationError, type OrganizationRow, type OrganizationsStore } from "./organizations-store.mts";
import { tr } from "./owner-language.mts";
import { createRouter, type SendFn } from "./routes/router.mts";

const NO_STORE = { "cache-control": "no-store" };
const ONE = /^\/api\/organizations\/(org_[a-f0-9]{12})$/;

/** The first organization is named in the owner's language until they rename it. */
export const organizationLabel = (organization: OrganizationRow) => organization.name ?? tr("organizations.personal");

/** The server's owner, who owns every organization (stage 1). */
export const serverOwner = (store: OrganizationsStore): Actor => ({
  kind: "server-owner",
  organizations: new Set(store.list().map((organization) => organization.id)),
});

const view = (organization: OrganizationRow) => ({
  id: organization.id,
  name: organizationLabel(organization),
  personal: organization.personal,
  renamed: organization.name !== null,
  createdAt: organization.createdAt,
});

export function createOrganizationRoutes({
  store,
  send,
  readBody,
  requireJson,
  beforeCreate,
}: {
  store: () => OrganizationsStore | null;
  send: SendFn;
  readBody: (req: IncomingMessage, limit?: number) => Promise<Record<string, unknown>>;
  requireJson: (req: IncomingMessage) => void;
  /** Places what has no organization yet in the first one, while it is still the only one (organizations-store.mts). */
  beforeCreate?: () => Promise<void>;
}) {
  const router = createRouter();
  const refuse = (res: Parameters<SendFn>[0], error: unknown) => {
    if (error instanceof OrganizationError) return send(res, error.status, { error: error.message });
    throw error;
  };
  /** The store, or a 503 when it couldn't be opened (the gateway runs without it then). */
  const open = (res: Parameters<SendFn>[0]) => {
    const opened = store();
    if (!opened) send(res, 503, { error: "The organizations can't be read right now." });
    return opened;
  };
  const forbidden = (res: Parameters<SendFn>[0]) => send(res, 403, { error: "You can't do that here." });

  router.get("/api/organizations", ({ res }) => {
    const organizations = open(res);
    if (!organizations) return;
    if (!can(serverOwner(organizations), "organization.list", { kind: "server" })) return forbidden(res);
    const counts = organizations.counts();
    return send(
      res,
      200,
      {
        organizations: organizations.list().map((organization) => ({
          ...view(organization),
          bots: counts.get(organization.id)?.bots ?? 0,
          rooms: counts.get(organization.id)?.rooms ?? 0,
        })),
        current: organizations.current()?.id ?? null,
      },
      NO_STORE,
    );
  });

  router.post("/api/organizations", async ({ req, res }) => {
    requireJson(req);
    const body = await readBody(req, 4096);
    const organizations = open(res);
    if (!organizations) return;
    if (!can(serverOwner(organizations), "organization.create", { kind: "server" })) return forbidden(res);
    try {
      // Before a second one exists, whatever has no row goes in the first: after, it would belong to none.
      await beforeCreate?.();
      const made = organizations.create(body.name);
      return send(res, 201, { organization: view(made) }, NO_STORE);
    } catch (error) {
      return refuse(res, error);
    }
  });

  router.patch(ONE, async ({ req, res, match }) => {
    requireJson(req);
    const body = await readBody(req, 4096);
    const organizations = open(res);
    if (!organizations) return;
    const id = match![1];
    // An organization the asker doesn't reach is "not found", never "not yours".
    if (!can(serverOwner(organizations), "organization.rename", { kind: "organization", org: id }))
      return send(res, 404, { error: "Organization not found." });
    try {
      const renamed = organizations.rename(id, body.name);
      return send(res, 200, { organization: view(renamed) }, NO_STORE);
    } catch (error) {
      return refuse(res, error);
    }
  });

  router.put("/api/organizations/current", async ({ req, res }) => {
    requireJson(req);
    const body = await readBody(req, 4096);
    const organizations = open(res);
    if (!organizations) return;
    const id = typeof body.id === "string" ? body.id : "";
    if (!can(serverOwner(organizations), "organization.switch", { kind: "organization", org: id }))
      return send(res, 404, { error: "Organization not found." });
    try {
      const current = organizations.switchTo(id);
      return send(res, 200, { current: current.id }, NO_STORE);
    } catch (error) {
      return refuse(res, error);
    }
  });

  return router;
}
