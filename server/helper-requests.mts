// a bot's request for a helper bot while the owner's setting is "Ask me first". The request waits in `.botapp/helper-requests.json`
// (the gateway writes it; a bot's session reads `.botapp` and writes none of it) until the owner approves or declines in Needs you. Approving
// makes the bot through the same code as the owner's New bot; either answer is told to the bot that asked, in its own conversation. Only
// pending requests are kept: the audit keeps what was decided.
import { promises as fs } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { HELPER_BOTS_COPY, type HelperBotsRequestSummary } from "../shared/helper-bots.mts";
import { replaceFile } from "./safe-write.mts";
import type { HelperBotInput, HelperBotOrigin } from "./helper-bot-mcp.mts";
import { creatorLabel } from "./helper-bot-mcp.mts";

export type HelperRequest = {
  id: string;
  creator: { slug: string; name: string };
  input: HelperBotInput;
  brief: string | null;
  createdAt: string;
};

type Audit = (entry: {
  botSlug: string;
  action: "bot_create" | "bot_create_asked" | "bot_create_declined";
  target: string | null;
  status: "ok" | "denied";
  details: Record<string, unknown>;
}) => void;

const failure = (message: string, status: number) => Object.assign(new Error(message), { status });

/** The page's view of a request: the bot's own words stay words (the page draws them as plain text). */
export const summarize = (request: HelperRequest): HelperBotsRequestSummary => ({
  id: request.id,
  creator: request.creator,
  name: request.input.name,
  label: request.input.label ?? null,
  brief: request.brief,
  instructions: request.input.instructions ?? null,
  createdAt: request.createdAt,
});

export function createHelperRequests({
  file,
  getBot,
  create,
  audit = () => {},
  notify,
  onChange = () => {},
  now = () => new Date(),
  newId = randomUUID,
  log = () => {},
}: {
  file: string;
  /** The bot that asked, as the gateway's registry has it now (null: gone). */
  getBot: (slug: string) => Promise<{ slug: string; name: string } | null>;
  /** The owner's New bot path: `createBotUnlocked` under the creation lock. */
  create: (input: HelperBotInput, origin: HelperBotOrigin) => Promise<{ slug: string; name: string }>;
  audit?: Audit;
  /** Tells the bot that asked, in its own conversation. A bot with no conversation yet is only logged. */
  notify: (creatorSlug: string, text: string) => Promise<void>;
  onChange?: () => void;
  now?: () => Date;
  newId?: () => string;
  log?: (line: string) => void;
}) {
  let queue: Promise<unknown> = Promise.resolve();
  const exclusive = <T,>(job: () => Promise<T>): Promise<T> => {
    const result = queue.then(job, job);
    queue = result.catch(() => {});
    return result;
  };

  async function read(): Promise<HelperRequest[]> {
    let parsed: unknown;
    try {
      parsed = JSON.parse(await fs.readFile(file, "utf8"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      // A file that can't be read is the owner's to look at: asking for nothing from it would hide what bots asked for.
      throw new Error(`Kinbot couldn't read ${file}. Fix or remove that file, then try again.`, { cause: error });
    }
    const list = (parsed as { requests?: unknown })?.requests;
    return Array.isArray(list) ? (list as HelperRequest[]).filter(valid) : [];
  }
  const valid = (entry: HelperRequest | null): entry is HelperRequest =>
    Boolean(
      entry &&
      typeof entry.id === "string" &&
      typeof entry.creator?.slug === "string" &&
      typeof entry.input?.name === "string" &&
      typeof entry.createdAt === "string",
    );
  async function write(requests: HelperRequest[]) {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await replaceFile(file, JSON.stringify({ version: 1, requests }, null, 2) + "\n");
  }
  async function take(id: string): Promise<{ request: HelperRequest; rest: HelperRequest[] }> {
    const all = await read();
    const request = all.find((entry) => entry.id === id);
    if (!request) throw failure(HELPER_BOTS_COPY.card.gone, 404);
    return { request, rest: all.filter((entry) => entry !== request) };
  }
  const tell = (slug: string, text: string) =>
    notify(slug, text).catch((error) => log(`helper bots: couldn't tell ${slug}: ${(error as Error).message}`));

  return {
    /** The requests waiting on the owner, oldest first. */
    pending: () => exclusive(read),
    /**
     * How many helper bots a bot has made (`made`, read here) plus the ones waiting on the owner, counted in one go: an approval runs in the
     * same queue, so it can't finish between the two counts and leave one of its bots in neither (the cap would be one over).
     */
    used: (slug: string, made: () => number) =>
      exclusive(async () => made() + (await read()).filter((entry) => entry.creator.slug === slug).length),
    /** A bot asks. The caller has already checked the setting and the cap. */
    ask: (creator: { slug: string; name: string }, input: HelperBotInput, brief?: string) =>
      exclusive(async () => {
        const request: HelperRequest = {
          id: newId(),
          creator: { slug: creator.slug, name: creator.name },
          input,
          brief: brief ?? null,
          createdAt: now().toISOString(),
        };
        await write([...(await read()), request]);
        audit({
          botSlug: creator.slug,
          action: "bot_create_asked",
          target: input.name,
          status: "ok",
          details: { id: request.id },
        });
        onChange();
        return request;
      }),
    /** The owner approves: the bot is made, the request is gone, the bot is told. A bot that can't be made is told why, and the owner sees the error. */
    approve: (id: string) =>
      exclusive(async () => {
        const { request, rest } = await take(id);
        const creator = await getBot(request.creator.slug);
        if (!creator) {
          await write(rest);
          onChange();
          throw failure("The bot that asked is gone, so there is nobody to make this helper for.", 409);
        }
        let made: { slug: string; name: string };
        try {
          made = await create(request.input, {
            createdBy: creatorLabel({ name: creator.name, slug: creator.slug }),
            ...(request.brief ? { brief: request.brief } : {}),
          });
        } catch (error) {
          const why = (error as Error).message;
          await write(rest);
          audit({
            botSlug: creator.slug,
            action: "bot_create",
            target: request.input.name,
            status: "denied",
            details: { reason: "error", id },
          });
          onChange();
          await tell(creator.slug, HELPER_BOTS_COPY.toBot.failed(request.input.name, why));
          throw error;
        }
        await write(rest);
        audit({
          botSlug: creator.slug,
          action: "bot_create",
          target: made.slug,
          status: "ok",
          details: { id, approved: true, name: made.name },
        });
        onChange();
        await tell(creator.slug, HELPER_BOTS_COPY.toBot.approved(made.name, made.slug));
        return made;
      }),
    decline: (id: string) =>
      exclusive(async () => {
        const { request, rest } = await take(id);
        await write(rest);
        audit({
          botSlug: request.creator.slug,
          action: "bot_create_declined",
          target: request.input.name,
          status: "denied",
          details: { id },
        });
        onChange();
        await tell(request.creator.slug, HELPER_BOTS_COPY.toBot.declined(request.input.name));
      }),
  };
}
export type HelperRequests = ReturnType<typeof createHelperRequests>;
