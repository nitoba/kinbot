// The bots a role manages, for the Bots page of a person's app (docs/internals.md, "The pages a role opens"):
//   GET /api/organizations/<org>/bots -> RoleBotsView
// Changing one goes through the routes the owner's page uses (`/api/bots/<slug>`, `/access`, `/tool-access`, `/approval-rules`),
// which the gatekeeper holds to the bots the role manages (or deletes) and which take freedom away and never give more.
import type { IncomingMessage, ServerResponse } from "node:http";
import { gatePrincipalOf } from "./gate.mts";
import { can } from "./permission-check.mts";
import { inRoom, type RoleReach } from "./role-reach.mts";
import { ROLE_BOTS } from "./role-route-classes.mts";
import { roleBot } from "./role-routines.mts";
import type { AccessLevel } from "../shared/access-level.mts";
import type { RoleBotsView } from "../shared/role-bots.mts";

export type RoleBotsDeps = {
  reach: RoleReach;
  /** A bot's own level (null: none) and whether it is the Main Bot. */
  facts: (slug: string) => Promise<{
    label: string;
    accessLevel: AccessLevel | null;
    /** The one the server's owner set (`person-marks.mts`). */
    ownersLevel: AccessLevel | null;
    primary: boolean;
  } | null>;
  defaultLevel: () => Promise<AccessLevel>;
  mask: <T>(value: T) => T;
  send: (res: ServerResponse, status: number, body: unknown, headers?: Record<string, string>) => void;
};

export function createRoleBots(deps: RoleBotsDeps) {
  async function list(personId: string, orgId: string): Promise<RoleBotsView | null> {
    const defaultLevel = await deps.defaultLevel();
    const reach = await deps.reach(personId, orgId);
    if (!reach || !can(reach.held, "bots.manage")) return null;
    const { held, orgBots, rooms } = reach;
    const mine = orgBots.filter((bot) => can(held, "bots.manage", bot.slug));
    const bots = await Promise.all(
      mine.map(async (bot) => {
        const facts = await deps.facts(bot.slug);
        return {
          ...roleBot(bot),
          label: facts?.label ?? "",
          accessLevel: facts?.accessLevel ?? null,
          ownersLevel: facts?.ownersLevel ?? defaultLevel,
          primary: facts?.primary ?? false,
          mayDelete: !facts?.primary && can(held, "bots.delete", bot.slug),
          rooms: rooms
            .filter(
              (room) => !room.parentId && room.members.some(({ slug }) => slug === bot.slug) && inRoom(held, room),
            )
            .map(({ name }) => name),
        };
      }),
    );
    return deps.mask({ bots, defaultLevel, hidden: orgBots.length - mine.length });
  }
  return {
    async handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
      const match = ROLE_BOTS.exec(url.pathname);
      if (!match) return false;
      const reply = (status: number, body: unknown) => (
        deps.send(res, status, body, { "cache-control": "no-store" }),
        true
      );
      const principal = gatePrincipalOf(req);
      const view = principal?.kind === "person" ? await list(principal.personId, match[1]!) : null;
      if (!view) return reply(404, { error: "not found" });
      return req.method === "GET" ? reply(200, view) : reply(405, { error: "Use GET" });
    },
  };
}
