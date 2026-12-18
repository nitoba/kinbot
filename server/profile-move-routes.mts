// "Move to an organization" for a profile (beta), as the owner's routes (profile-move.mts has what it does). Only the default
// profile answers, only for someone on this computer (the same check as managing profiles), and only while profiles are on.
//   GET  /api/profile-moves                every move on record that still holds (the profiles' list shows where each went)
//   GET  /api/profile-moves/<id>[?name=]   where the move is, or (none made yet) what it would do, with nothing changed
//   POST /api/profile-moves/<id>           { name? } start it: the answer is the first state, progress is read with GET
//   POST /api/profile-moves/<id>/resume    finish one that stopped, or bring the routines that waited
//   POST /api/profile-moves/<id>/undo      take it back: the copies go, the profile is restored
import type { IncomingMessage } from "node:http";
import { can, type Actor } from "./organizations.mts";
import { localizedError } from "./error-words.mts";
import { MoveError, type MoveView, type ProfileMove } from "./profile-move.mts";
import { OrganizationError } from "./organizations-store.mts";
import { createRouter, type SendFn } from "./routes/router.mts";

const ALL = /^\/api\/profile-moves$/u;
const ONE = /^\/api\/profile-moves\/([a-z][a-z0-9-]{0,31})$/u;
const ACTION = /^\/api\/profile-moves\/([a-z][a-z0-9-]{0,31})\/(resume|undo)$/u;
const NO_STORE = { "cache-control": "no-store" };

/** A move's reason for stopping, in the owner's language (the English kept apart as `errorDetail`). */
const spoken = (view: MoveView | null) => {
  if (!view?.error) return view;
  const said = localizedError(view.error);
  return { ...view, error: said.error, ...(said.detail ? { errorDetail: said.detail } : {}) };
};

export function createProfileMoveRoutes({
  move,
  send,
  readBody,
  requireJson,
  owner,
  allowed,
}: {
  move: ProfileMove;
  send: SendFn;
  readBody: (req: IncomingMessage, limit?: number) => Promise<Record<string, unknown>>;
  requireJson: (req: IncomingMessage) => void;
  /** The server's owner, as the organizations know them (null: the registry isn't open). */
  owner: () => Actor | null;
  /** Whether this request may manage profiles: the default profile, from this computer, from this page, with profiles on. */
  allowed: (req: IncomingMessage, writes: boolean) => Promise<string | null>;
}) {
  const router = createRouter();
  /** The refusal, or null when the owner may go on. */
  async function refusal(req: IncomingMessage, res: Parameters<SendFn>[0], writes: boolean) {
    const why = await allowed(req, writes);
    if (why) return (send(res, 403, { error: why }), true);
    const actor = owner();
    if (!actor) return (send(res, 503, { error: "The organizations can't be read right now." }), true);
    if (!can(actor, "profile.move", { kind: "server" }))
      return (send(res, 403, { error: "You can't do that here." }), true);
    return false;
  }
  const answer = async (res: Parameters<SendFn>[0], status: number, work: () => Promise<unknown>) => {
    try {
      return send(res, status, await work(), NO_STORE);
    } catch (error) {
      if (error instanceof MoveError || error instanceof OrganizationError)
        return send(res, error.status, { error: error.message });
      throw error;
    }
  };

  router.get(ALL, async ({ req, res }) => {
    if (await refusal(req, res, false)) return;
    return answer(res, 200, async () => ({ moves: (await move.list()).map(spoken) }));
  });
  router.get(ONE, async ({ req, res, url, match }) => {
    if (await refusal(req, res, false)) return;
    const id = match![1];
    return answer(res, 200, async () => {
      const found = await move.status(id);
      const name = url.searchParams.get("name");
      // The person typed another name for the organization: the preview says whether it will do.
      const shown = found.preview && name ? { ...found, preview: await move.preview(id, name) } : found;
      return { ...shown, move: spoken(shown.move) };
    });
  });
  router.post(ONE, async ({ req, res, match }) => {
    if (await refusal(req, res, true)) return;
    requireJson(req);
    const body = await readBody(req, 4096);
    return answer(res, 202, async () => ({ move: spoken(await move.start(match![1], { name: body.name })) }));
  });
  router.post(ACTION, async ({ req, res, match }) => {
    if (await refusal(req, res, true)) return;
    const [, id, action] = match!;
    return answer(res, 200, async () => ({
      move: spoken(await (action === "undo" ? move.undo(id) : move.resume(id))),
    }));
  });

  return { handle: router.handle };
}
