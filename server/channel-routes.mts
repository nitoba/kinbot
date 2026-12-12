// (#74) The routes the chat channels' Settings screen will use (it comes with the design round; the CLI uses the same
// service today). Behind the app's sign-in like every /api route; writes need JSON from this page's origin.
//   GET    /api/channels                     { telegram }: the bot, the owner paired, the link's state, what waits
//   POST   /api/channels/telegram            { token } -> { link, code, telegram }: checks the token with Telegram, saves it sealed
//   POST   /api/channels/telegram/pair       -> { link, code, telegram }: a new one-time pairing link
//   POST   /api/channels/telegram/test       -> { telegram }: a hello in the owner's chat, from the bot that answers there
//   PATCH  /api/channels/telegram            { needsYou?, voice?, answers? } Needs you items are sent to Telegram too;
//                                            voice notes are written down; the bot the owner's chat talks to (null: Main)
//   DELETE /api/channels/telegram            forgets the token, the owner and the channel's messages
//   POST   /api/channels/whatsapp            { risk: true } -> { whatsapp }: a new link by QR (the view carries the QR)
//   POST   /api/channels/whatsapp/test       -> { whatsapp }: a hello in the owner's own chat
//   PATCH  /api/channels/whatsapp            { needsYou?, voice?, answers? } as Telegram's
//   DELETE /api/channels/whatsapp            unlinks the device, forgets the session, the owner and the messages
// And the one-time link a chat app gets instead of an answer it must not give there (an approval with money, a password):
//   GET    /go/<token>                       once, within 30 minutes: to that conversation in Kinbot (its sign-in still asks)
import type { IncomingMessage, ServerResponse } from "node:http";
import type { TelegramService } from "./channel-service.mts";
import type { WhatsAppService } from "./channel-whatsapp-service.mts";

export function createChannelRoutes({
  telegram,
  whatsapp = null,
  useLink,
  send,
  readBody,
  requireJson,
  checkOrigin,
}: {
  telegram: TelegramService;
  whatsapp?: WhatsAppService | null;
  useLink: (token: string) => string | null;
  send: (res: ServerResponse, status: number, body: unknown, headers?: Record<string, string>) => void;
  readBody: (req: IncomingMessage, limit?: number) => Promise<any>;
  requireJson: (req: IncomingMessage) => void;
  checkOrigin: (req: IncomingMessage) => boolean;
}) {
  const noStore = { "cache-control": "no-store" };
  return {
    /** The one-time link; it needs no sign-in to be spent, and leads only to a page that asks for it. */
    openLink(req: IncomingMessage, res: ServerResponse, url: URL): boolean {
      const found = /^\/go\/([A-Za-z0-9_-]{16,64})$/u.exec(url.pathname);
      if (!found || (req.method !== "GET" && req.method !== "HEAD")) return false;
      const target = useLink(found[1]!);
      // A used or old link goes Home, where Needs you shows what still waits.
      const location = target && target.startsWith("/?") ? target : "/?link=used";
      res.writeHead(302, { location, "cache-control": "no-store", "referrer-policy": "no-referrer" });
      res.end();
      return true;
    },
    async handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
      const path = url.pathname;
      if (path !== "/api/channels" && !path.startsWith("/api/channels/")) return false;
      const method = req.method ?? "GET";
      if (method === "GET" && path === "/api/channels")
        return (
          send(
            res,
            200,
            { telegram: await telegram.view(), ...(whatsapp ? { whatsapp: await whatsapp.view() } : {}) },
            noStore,
          ),
          true
        );
      if (whatsapp && (path === "/api/channels/whatsapp" || path === "/api/channels/whatsapp/test"))
        return handleWhatsApp(req, res, path, method, whatsapp);
      if (
        path !== "/api/channels/telegram" &&
        path !== "/api/channels/telegram/pair" &&
        path !== "/api/channels/telegram/test"
      )
        return (send(res, 404, { error: "not found" }), true);
      if (!checkOrigin(req)) return (send(res, 403, { error: "forbidden origin" }), true);
      try {
        if (method === "POST" && path === "/api/channels/telegram") {
          requireJson(req);
          const made = await telegram.connect(((await readBody(req, 4096)) ?? {}).token);
          return (send(res, 200, { link: made.link, code: made.code, telegram: made.view }, noStore), true);
        }
        if (method === "POST" && path === "/api/channels/telegram/pair") {
          requireJson(req);
          const made = await telegram.pair();
          return (send(res, 200, { link: made.link, code: made.code, telegram: made.view }, noStore), true);
        }
        if (method === "POST" && path === "/api/channels/telegram/test") {
          requireJson(req);
          return (send(res, 200, { telegram: await telegram.test() }, noStore), true);
        }
        if (method === "PATCH" && path === "/api/channels/telegram") {
          requireJson(req);
          const body = ((await readBody(req, 1024)) ?? {}) as Record<string, unknown>;
          const fields = ["needsYou", "voice", "answers"].filter((name) => name in body);
          if (fields.length !== 1)
            return (send(res, 400, { error: "Send one of needsYou, voice or answers." }, noStore), true);
          const view =
            fields[0] === "needsYou"
              ? await telegram.setNeedsYou(body.needsYou)
              : fields[0] === "voice"
                ? await telegram.setVoice(body.voice)
                : await telegram.setAnswers(body.answers);
          return (send(res, 200, { telegram: view }, noStore), true);
        }
        if (method === "DELETE" && path === "/api/channels/telegram")
          return (send(res, 200, { telegram: await telegram.disconnect() }, noStore), true);
      } catch (error) {
        const status = (error as { status?: number }).status;
        if (typeof status === "number" && status >= 400 && status < 600)
          return (send(res, status, { error: (error as Error).message }, noStore), true);
        throw error;
      }
      return (send(res, 405, { error: "method not allowed" }), true);
    },
  };

  async function handleWhatsApp(
    req: IncomingMessage,
    res: ServerResponse,
    path: string,
    method: string,
    whatsapp: WhatsAppService,
  ): Promise<boolean> {
    const noStore = { "cache-control": "no-store" };
    if (!checkOrigin(req)) return (send(res, 403, { error: "forbidden origin" }), true);
    try {
      if (method === "POST" && path === "/api/channels/whatsapp") {
        requireJson(req);
        const body = ((await readBody(req, 1024)) ?? {}) as Record<string, unknown>;
        return (send(res, 200, { whatsapp: await whatsapp.connect(body.risk) }, noStore), true);
      }
      if (method === "POST" && path === "/api/channels/whatsapp/test") {
        requireJson(req);
        return (send(res, 200, { whatsapp: await whatsapp.test() }, noStore), true);
      }
      if (method === "PATCH" && path === "/api/channels/whatsapp") {
        requireJson(req);
        const body = ((await readBody(req, 1024)) ?? {}) as Record<string, unknown>;
        const fields = ["needsYou", "voice", "answers"].filter((name) => name in body);
        if (fields.length !== 1)
          return (send(res, 400, { error: "Send one of needsYou, voice or answers." }, noStore), true);
        const view =
          fields[0] === "needsYou"
            ? await whatsapp.setNeedsYou(body.needsYou)
            : fields[0] === "voice"
              ? await whatsapp.setVoice(body.voice)
              : await whatsapp.setAnswers(body.answers);
        return (send(res, 200, { whatsapp: view }, noStore), true);
      }
      if (method === "DELETE" && path === "/api/channels/whatsapp")
        return (send(res, 200, { whatsapp: await whatsapp.disconnect() }, noStore), true);
    } catch (error) {
      const status = (error as { status?: number }).status;
      if (typeof status === "number" && status >= 400 && status < 600)
        return (send(res, status, { error: (error as Error).message }, noStore), true);
      throw error;
    }
    return (send(res, 405, { error: "method not allowed" }), true);
  }
}
