// (#168) Which bots may use the owner's Podman and Docker. With bots isolated their sockets are hidden, because a container asked for
// through one runs outside the sandbox and reaches anything of the owner's; the owner can allow one bot, in its Access tab. The choice is
// kept in the keys' folder, which no bot reads or writes, and the folders it stands for in a file the wrapper reads when a session
// starts (`writeContainerBots`). So it counts from the bot's next session.
//   PUT /api/bots/:slug/containers { allowed, confirmed? } -> { allowed }; allowing without `confirmed: true` is refused (409,
//   code "confirm-containers").
import { promises as fs } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { replaceFile } from "./safe-write.mts";

export function createContainerAccess({
  file,
  beforeWrite = () => {},
  bots,
  publish,
  log = () => {},
}: {
  file: string;
  /** Run before every write: it throws when the folder is no longer the real, closed one (`assertAppKeys`). */
  beforeWrite?: () => void;
  /** The bots on this machine and their folders, from the gateway's own records. */
  bots: () => Promise<readonly { slug: string; workspaceRoot: string }[]>;
  /** Writes the folders of the allowed bots where the wrapper reads them. */
  publish: (folders: string[]) => Promise<unknown>;
  log?: (line: string) => void;
}) {
  let pending: Promise<unknown> = Promise.resolve();
  function exclusive<T>(operation: () => Promise<T>): Promise<T> {
    const result = pending.then(operation);
    pending = result.catch(() => {});
    return result;
  }
  /** A file that can't be read allows no bot: the safe answer is the default. */
  async function read(): Promise<Set<string>> {
    try {
      const parsed: unknown = JSON.parse(await fs.readFile(file, "utf8"));
      if (Array.isArray(parsed)) return new Set(parsed.filter((slug): slug is string => typeof slug === "string"));
      log(`[containers] ${file} isn't a list, so no bot may use Podman or Docker.`);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT")
        log(`[containers] Couldn't read ${file}, so no bot may use Podman or Docker: ${(error as Error).message}`);
    }
    return new Set();
  }
  async function save(slugs: ReadonlySet<string>) {
    beforeWrite();
    await replaceFile(file, JSON.stringify([...slugs].toSorted(), null, 2) + "\n", 0o600);
  }
  async function tell(slugs: ReadonlySet<string>) {
    const known = slugs.size ? await bots() : [];
    await publish(known.filter((bot) => slugs.has(bot.slug)).map((bot) => bot.workspaceRoot));
  }
  async function set(slug: string, allowed: boolean) {
    const before = await read();
    if (before.has(slug) === allowed && !allowed) return;
    const after = new Set(before);
    if (allowed) after.add(slug);
    else after.delete(slug);
    // Taking it away is told to the wrapper first, giving it is saved first: a failure in between never leaves a bot with more.
    if (!allowed) await tell(after);
    await save(after);
    if (allowed) await tell(after);
  }
  return {
    // Not in the queue: a bot's settings are written in the bots' own queue, which a change waiting here may be waiting for.
    allowed: async (slug: string) => (await read()).has(slug),
    set: (slug: string, allowed: boolean) => exclusive(() => set(slug, allowed)),
    /** A bot that goes takes its permission with it, or one made later with its name would have it. */
    forget: (slug: string) => exclusive(() => set(slug, false)),
    /** At startup, and when the projects bots were made from change: the wrapper's list says what is saved. */
    sync: () => exclusive(async () => tell(await read())),
  };
}
export type ContainerAccess = ReturnType<typeof createContainerAccess>;

export function createContainerAccessRoutes({
  access,
  send,
  readBody,
  requireJson,
  checkOrigin,
  getBot,
  isRemote,
  apply,
  audit = () => {},
}: {
  access: ContainerAccess;
  send: (res: ServerResponse, status: number, body: unknown, headers?: Record<string, string | string[]>) => void;
  readBody: (req: IncomingMessage, limit?: number) => Promise<any>;
  requireJson: (req: IncomingMessage) => void;
  checkOrigin: (req: IncomingMessage) => boolean;
  getBot: (slug: string) => Promise<{ slug: string } | null>;
  isRemote: (bot: { slug: string }) => Promise<boolean>;
  /** Brings the bot's own Claude settings in line with the choice. */
  apply: (slug: string) => Promise<unknown>;
  audit?: (slug: string, allowed: boolean) => void;
}) {
  return {
    async handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
      const slug = /^\/api\/bots\/([a-z0-9][a-z0-9-]{0,62})\/containers$/u.exec(url.pathname)?.[1];
      if (!slug) return false;
      if (req.method !== "PUT") return (send(res, 405, { error: "Method not allowed" }), true);
      if (!checkOrigin(req)) return (send(res, 403, { error: "forbidden origin" }), true);
      requireJson(req);
      const body = await readBody(req);
      if (!body || typeof body !== "object" || typeof body.allowed !== "boolean")
        return (send(res, 400, { error: "allowed must be true or false" }), true);
      const bot = await getBot(slug);
      if (!bot) return (send(res, 404, { error: "Bot not found" }), true);
      if (await isRemote(bot))
        return (send(res, 409, { error: "This bot runs on another computer. Change it there." }), true);
      if (body.allowed && body.confirmed !== true)
        return (
          send(res, 409, {
            error:
              "A bot that uses Podman or Docker can leave the sandbox, so this needs your confirmation. Send confirmed: true once you have confirmed it.",
            code: "confirm-containers",
          }),
          true
        );
      await access.set(slug, body.allowed);
      audit(slug, body.allowed);
      await apply(slug);
      return (send(res, 200, { allowed: body.allowed }, { "cache-control": "no-store" }), true);
    },
  };
}
