// fork (#67): "Show" on a masked secret. The page asks for one mark's value (`POST /api/secrets/reveal`), the gateway answers with it and
// the page hides it again after REVEAL_MS. It goes through the same door as every other call of the owner's (the session, the origin
// check), is limited, and leaves a row in the audit with the id only, never the value.
import type { IncomingMessage, ServerResponse } from "node:http";
import { REVEAL_MS, SECRET_ID } from "../shared/fork-secret-mark.mts";

type Send = (res: ServerResponse, status: number, body: unknown, headers?: Record<string, string | string[]>) => void;

export const REVEAL_LIMIT = { perMinute: 30 };

export function createSecretRoutes({
  reveal,
  send,
  readBody,
  requireJson,
  checkOrigin,
  audit,
  now = Date.now,
}: {
  reveal: (id: string) => string | null;
  send: Send;
  readBody: (req: IncomingMessage, limit?: number) => Promise<any>;
  requireJson: (req: IncomingMessage) => void;
  checkOrigin: (req: IncomingMessage) => boolean;
  audit: (id: string) => void;
  now?: () => number;
}) {
  const noStore = { "cache-control": "no-store" };
  let asked: number[] = [];
  return {
    async handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
      if (url.pathname !== "/api/secrets/reveal") return false;
      if (req.method !== "POST") return (send(res, 405, { error: "Method not allowed" }), true);
      if (!checkOrigin(req)) return (send(res, 403, { error: "forbidden origin" }), true);
      requireJson(req);
      const body = await readBody(req, 1024);
      const id = typeof body?.id === "string" ? body.id : "";
      if (!SECRET_ID.test(id)) return (send(res, 400, { error: "That isn't a secret mark." }), true);
      const at = now();
      asked = asked.filter((time) => at - time < 60_000);
      if (asked.length >= REVEAL_LIMIT.perMinute)
        return (send(res, 429, { error: "Too many requests to show a secret. Wait a minute." }), true);
      asked.push(at);
      const value = reveal(id);
      if (value === null)
        return (send(res, 404, { error: "Kinbot can't show this one any more.", code: "gone" }, noStore), true);
      audit(id);
      return (send(res, 200, { value, ttlMs: REVEAL_MS }, noStore), true);
    },
  };
}
