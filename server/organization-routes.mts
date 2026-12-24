// The owner's organizations (#306, stage 1): list them, make one, rename one, and choose the one the app shows. Nothing
// filters by organization yet, except that a new bot or room is made in the current one. Every answer goes through `can()`.
import { randomBytes } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import type { IncomingMessage } from "node:http";
import path from "node:path";
import { actorRef, logEvent } from "./action-log.mts";
import { askedByPerson, gatePrincipalOf } from "./gate.mts";
import { can, type Actor } from "./organizations.mts";
import {
  OrganizationError,
  ORGANIZATION_LOGO_KINDS,
  type OrganizationLogoKind,
  type OrganizationRow,
  type OrganizationsStore,
} from "./organizations-store.mts";
import { tr } from "./owner-language.mts";
import { plainName } from "./person-words.mts";
import { sanitizeSvg } from "./svg-logo.mts";
import { ROLE_LOOK, ROLE_LOOK_LOGO } from "./role-route-classes.mts";
import { createRouter, type RouteContext, type SendFn } from "./routes/router.mts";

const NO_STORE = { "cache-control": "no-store" };
const ONE = /^\/api\/organizations\/(org_[a-f0-9]{12})$/;
const LOGO_ROUTE = /^\/api\/organizations\/(org_[a-f0-9]{12})\/logo$/;
/** An organization's logo: PNG, JPG or SVG, at most 2 MB (the web says so before sending). */
export const MAX_LOGO_BYTES = 2 * 1024 * 1024;
const LOGO_TYPES: Record<OrganizationLogoKind, string> = { png: "image/png", jpg: "image/jpeg", svg: "image/svg+xml" };

/**
 * A logo as the gateway keeps it, told by its first bytes (never by the name or the type the browser said), or null. An
 * SVG is rewritten from an allowlist (svg-logo.mts): what it keeps draws and nothing else.
 */
export function readLogo(bytes: Buffer): { kind: OrganizationLogoKind; bytes: Buffer } | null {
  if (bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])))
    return { kind: "png", bytes };
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return { kind: "jpg", bytes };
  const svg = sanitizeSvg(bytes.toString("utf8"));
  return svg === null ? null : { kind: "svg", bytes: Buffer.from(svg) };
}
export const logoKind = (bytes: Buffer) => readLogo(bytes)?.kind ?? null;

/** The first organization is named in the owner's language until they rename it. */
export const organizationLabel = (organization: OrganizationRow) => organization.name ?? tr("organizations.personal");

/** The server's owner, who owns every organization (stage 1). */
export const serverOwner = (store: OrganizationsStore): Actor => ({
  kind: "server-owner",
  organizations: new Set(store.list().map((organization) => organization.id)),
});

const view = (organization: OrganizationRow, store?: OrganizationsStore) => {
  const look = store?.look(organization.id);
  return {
    id: organization.id,
    name: organizationLabel(organization),
    personal: organization.personal,
    renamed: organization.name !== null,
    createdAt: organization.createdAt,
    color: look?.color ?? "teal",
    logo: look?.logo ? `/api/organizations/${organization.id}/logo?v=${look.logo.version}` : null,
  };
};

/** What is in an install now: the bots and rooms that exist (a row of one that was deleted isn't counted). */
export type Contents = {
  bots: ReadonlyArray<{ slug: string }>;
  rooms: ReadonlyArray<{ id: string }>;
  /** The Vault items that exist: one left in an organization keeps it from being deleted. Undefined: the Vault can't be read. */
  vaultItems?: ReadonlyArray<{ id: string }>;
};

/** (stage 4) A change to an organization, in its action log: the server owner's, or of whoever's role changes how it looks. */
const note = (
  req: IncomingMessage,
  orgId: string,
  kind: "org.created" | "org.changed",
  field?: "name" | "color" | "logo",
) => {
  const who = gatePrincipalOf(req);
  const actor = who?.kind === "person" ? actorRef(who) : { personId: null, serverOwner: true };
  logEvent({ orgId, actor, kind, details: field ? { field } : {} });
};

export function createOrganizationRoutes({
  store,
  opening = async () => {},
  send,
  readBody,
  requireJson,
  beforeCreate,
  contents,
  logoDir,
  onChange,
  onDelete,
  mayLook = () => true,
}: {
  store: () => OrganizationsStore | null;
  /** Settles when the store that is being opened now (the gateway just started) is there, or won't be for a while. */
  opening?: () => Promise<void>;
  send: SendFn;
  readBody: (req: IncomingMessage, limit?: number) => Promise<Record<string, unknown>>;
  requireJson: (req: IncomingMessage) => void;
  /** Places what has no organization yet in the first one, while it is still the only one (organizations-store.mts). */
  beforeCreate?: () => Promise<void>;
  /** The bots and rooms that exist, to count what each organization holds and refuse to delete one that isn't empty.
   * Without it, the rows count (a row of a deleted bot too). */
  contents?: () => Promise<Contents>;
  /** Where the logos are kept: a folder bots can't write (the keys' folder). */
  logoDir?: string;
  /** Something about the organizations changed: other tabs and devices read them again. */
  onChange?: () => void;
  /**
   * (custom roles) Whether the one asking may still change how this organization looks: asked right before each change, as the body took
   * a moment to arrive. The gatekeeper asked it first.
   */
  mayLook?: (req: IncomingMessage, id: string) => boolean;
  /** An organization was deleted: what is kept about it elsewhere (its connections, its Executor's file) goes too. */
  onDelete?: (id: string) => Promise<void>;
}) {
  const router = createRouter();
  const refuse = (res: Parameters<SendFn>[0], error: unknown) => {
    if (error instanceof OrganizationError) return send(res, error.status, { error: error.message });
    throw error;
  };
  /**
   * The store, or a 503 when it couldn't be opened (the gateway runs without it then). Right after the start a page asks before the bots
   * and rooms are placed: a 503 would leave it without its organizations, so whatever is asked waits for that.
   */
  const open = async (res: Parameters<SendFn>[0]) => {
    await opening();
    const opened = store();
    if (!opened) send(res, 503, { error: "The organizations can't be read right now." });
    return opened;
  };
  const forbidden = (res: Parameters<SendFn>[0]) => send(res, 403, { error: "You can't do that here." });

  router.get("/api/organizations", async ({ res }) => {
    const organizations = await open(res);
    if (!organizations) return;
    if (!can(serverOwner(organizations), "organization.list", { kind: "server" })) return forbidden(res);
    const counts = contents ? held(organizations, await contents()) : organizations.counts();
    const placement = organizations.placements();
    return send(
      res,
      200,
      {
        organizations: organizations.list().map((organization) => ({
          ...view(organization, organizations),
          bots: counts.get(organization.id)?.bots ?? 0,
          rooms: counts.get(organization.id)?.rooms ?? 0,
        })),
        current: organizations.current()?.id ?? null,
        // Where each bot and room is: the web shows only the current organization's (a bot without a row is in the first).
        placement,
      },
      NO_STORE,
    );
  });

  router.post("/api/organizations", async ({ req, res }) => {
    requireJson(req);
    const body = await readBody(req, 4096);
    const organizations = await open(res);
    if (!organizations) return;
    if (!can(serverOwner(organizations), "organization.create", { kind: "server" })) return forbidden(res);
    try {
      // Before a second one exists, whatever has no row goes in the first: after, it would belong to none.
      await beforeCreate?.();
      const made = organizations.create(body.name);
      if (body.color !== undefined) organizations.setColor(made.id, body.color);
      note(req, made.id, "org.created");
      onChange?.();
      return send(res, 201, { organization: view(made, organizations) }, NO_STORE);
    } catch (error) {
      return refuse(res, error);
    }
  });

  /** What a change answers: the organization, or, to somebody whose role changed it, that it was done (their session says the rest). */
  const changed = (req: IncomingMessage, res: Parameters<SendFn>[0], organizations: OrganizationsStore, id: string) =>
    send(
      res,
      200,
      askedByPerson(req) ? { ok: true } : { organization: view(organizations.find(id)!, organizations) },
      NO_STORE,
    );
  const restyle = async ({ req, res, match }: RouteContext) => {
    requireJson(req);
    const body = await readBody(req, 4096);
    const organizations = await open(res);
    if (!organizations) return;
    const id = match![1];
    // An organization the asker doesn't reach is "not found", never "not yours".
    if (!can(serverOwner(organizations), "organization.rename", { kind: "organization", org: id }) || !mayLook(req, id))
      return send(res, 404, { error: "Organization not found." });
    if (askedByPerson(req) && body.name !== undefined && !plainName(body.name))
      return send(res, 400, { error: "A name takes letters, numbers and simple punctuation.", code: "plain-name" });
    try {
      if (body.name === undefined && body.color === undefined)
        throw new OrganizationError("Give the organization a name.");
      const before = { color: organizations.look(id).color, name: organizations.find(id)?.name };
      if (body.color !== undefined) organizations.setColor(id, body.color);
      const renamed = body.name === undefined ? organizations.find(id) : organizations.rename(id, body.name);
      if (!renamed) throw new OrganizationError("Organization not found.", 404);
      if (organizations.look(id).color !== before.color) note(req, id, "org.changed", "color");
      if (renamed.name !== before.name) note(req, id, "org.changed", "name");
      onChange?.();
      return changed(req, res, organizations, id);
    } catch (error) {
      // Taken by which organization is not a person's to know, nor that there is another.
      if (error instanceof OrganizationError && askedByPerson(req) && error.status === 409)
        return send(res, 409, { error: "That name can't be used.", code: "name-unavailable" });
      return refuse(res, error);
    }
  };
  router.patch(ONE, restyle);
  router.patch(ROLE_LOOK, restyle);

  router.put("/api/organizations/current", async ({ req, res }) => {
    requireJson(req);
    const body = await readBody(req, 4096);
    const organizations = await open(res);
    if (!organizations) return;
    const id = typeof body.id === "string" ? body.id : "";
    if (!can(serverOwner(organizations), "organization.switch", { kind: "organization", org: id }))
      return send(res, 404, { error: "Organization not found." });
    try {
      const current = organizations.switchTo(id);
      onChange?.();
      return send(res, 200, { current: current.id }, NO_STORE);
    } catch (error) {
      return refuse(res, error);
    }
  });

  router.delete(ONE, async ({ res, match }) => {
    const organizations = await open(res);
    if (!organizations) return;
    const id = match![1];
    if (!can(serverOwner(organizations), "organization.delete", { kind: "organization", org: id }))
      return send(res, 404, { error: "Organization not found." });
    try {
      const left = (contents ? held(organizations, await contents()) : organizations.counts()).get(id) ?? {
        bots: 0,
        rooms: 0,
      };
      organizations.remove(id, left);
      if (logoDir) await dropLogos(logoDir, id);
      await onDelete?.(id);
      onChange?.();
      return send(res, 200, { deleted: id, current: organizations.current()?.id ?? null }, NO_STORE);
    } catch (error) {
      return refuse(res, error);
    }
  });

  router.get(LOGO_ROUTE, async ({ res, match }) => {
    const organizations = await open(res);
    if (!organizations) return;
    const id = match![1];
    const logo = organizations.find(id) && organizations.look(id).logo;
    if (!logoDir || !logo) return send(res, 404, { error: "not found" });
    const bytes = await readFile(logoFile(logoDir, id, logo.kind)).catch(() => null);
    if (!bytes) return send(res, 404, { error: "not found" });
    return send(res, 200, bytes, {
      "content-type": LOGO_TYPES[logo.kind],
      // An SVG opened on its own runs nothing and loads nothing.
      "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
      "x-content-type-options": "nosniff",
      "cache-control": "private, max-age=86400",
    });
  });

  const putLogo = async ({ req, res, match }: RouteContext) => {
    // Only an image type: a cross-site form can't send one, and the bytes are checked again below.
    if (!/^image\/(png|jpeg|svg\+xml)\b/i.test(String(req.headers["content-type"] ?? "")))
      return send(res, 415, { error: "The logo must be a PNG, JPG or SVG image." });
    const organizations = await open(res);
    if (!organizations || !logoDir) return organizations && send(res, 503, { error: "not available" });
    const id = match![1];
    if (!can(serverOwner(organizations), "organization.rename", { kind: "organization", org: id }))
      return send(res, 404, { error: "Organization not found." });
    const bytes = await readLimited(req, MAX_LOGO_BYTES);
    if (!bytes) return send(res, 413, { error: "The logo can be at most 2 MB." });
    const logo = readLogo(bytes);
    if (!logo) return send(res, 415, { error: "The logo must be a PNG, JPG or SVG image." });
    const { kind } = logo;
    try {
      if (!mayLook(req, id)) return send(res, 404, { error: "Organization not found." });
      if (!organizations.find(id)) throw new OrganizationError("Organization not found.", 404);
      await mkdir(logoDir, { recursive: true, mode: 0o700 });
      const target = logoFile(logoDir, id, kind);
      const temporary = `${target}.${randomBytes(4).toString("hex")}.part`;
      await writeFile(temporary, logo.bytes, { mode: 0o600 });
      await rename(temporary, target);
      await dropLogos(logoDir, id, kind);
      organizations.setLogo(id, { kind, version: randomBytes(4).toString("hex") });
      note(req, id, "org.changed", "logo");
      onChange?.();
      return changed(req, res, organizations, id);
    } catch (error) {
      return refuse(res, error);
    }
  };
  router.put(LOGO_ROUTE, putLogo);
  router.put(ROLE_LOOK_LOGO, putLogo);

  const dropLogo = async ({ req, res, match }: RouteContext) => {
    const organizations = await open(res);
    if (!organizations) return;
    const id = match![1];
    if (!can(serverOwner(organizations), "organization.rename", { kind: "organization", org: id }) || !mayLook(req, id))
      return send(res, 404, { error: "Organization not found." });
    try {
      organizations.setLogo(id, null);
      if (logoDir) await dropLogos(logoDir, id);
      note(req, id, "org.changed", "logo");
      onChange?.();
      return changed(req, res, organizations, id);
    } catch (error) {
      return refuse(res, error);
    }
  };
  router.delete(LOGO_ROUTE, dropLogo);
  router.delete(ROLE_LOOK_LOGO, dropLogo);

  return router;
}

/** How many existing bots, rooms and Vault items each organization holds. */
function held(organizations: OrganizationsStore, { bots, rooms, vaultItems }: Contents) {
  const counts = new Map(
    organizations
      .list()
      .map((organization) => [
        organization.id,
        { bots: 0, rooms: 0, vaultItems: vaultItems ? 0 : (undefined as number | undefined) },
      ]),
  );
  for (const bot of bots) {
    const home = organizations.botOrganization(bot.slug);
    if (home) counts.get(home)!.bots++;
  }
  for (const room of rooms) {
    const home = organizations.roomOrganization(room.id);
    if (home) counts.get(home)!.rooms++;
  }
  // Unknown when the Vault can't be read: the store then counts its own rows.
  for (const item of vaultItems ?? []) {
    const home = counts.get(organizations.vaultItemOrganization(item.id) ?? "");
    if (home) home.vaultItems = (home.vaultItems ?? 0) + 1;
  }
  return counts;
}

const logoFile = (dir: string, id: string, kind: OrganizationLogoKind) => path.join(dir, `${id}.${kind}`);

/** Removes an organization's logo files, except the one of `keep`. */
async function dropLogos(dir: string, id: string, keep?: OrganizationLogoKind) {
  for (const kind of ORGANIZATION_LOGO_KINDS) if (kind !== keep) await rm(logoFile(dir, id, kind), { force: true });
}

/** A request's bytes, or null past `limit` (the rest is not read). */
async function readLimited(req: IncomingMessage, limit: number): Promise<Buffer | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > limit) {
      req.resume();
      return null;
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
