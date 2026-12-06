// fork: `POST /api/bots` once per form. The page sends a `requestId` it made when the form opened and keeps across
// retries. A create whose answer was lost is retried under that key, and the gateway answers the bot it already made
// instead of making a second one. Keys live in memory for `ttlMs`; a key that is unknown, expired, whose create
// failed, or whose bot is gone is a normal create. A gateway restart forgets them.
const REQUEST_ID = /^[\w-]{1,100}$/;

type Made<B> = { at: number; bot: Promise<B> };

export function createBotOnce<B extends { slug: string }>({
  create,
  getBot,
  ttlMs = 10 * 60_000,
  now = Date.now,
}: {
  create: (input: Record<string, unknown>) => Promise<B>;
  getBot: (slug: string) => Promise<B | null>;
  ttlMs?: number;
  now?: () => number;
}) {
  const made = new Map<string, Made<B>>();

  const fresh = async (key: string, input: Record<string, unknown>) => {
    const entry: Made<B> = { at: now(), bot: create(input) };
    made.set(key, entry);
    try {
      return await entry.bot;
    } catch (error) {
      if (made.get(key) === entry) made.delete(key);
      throw error;
    }
  };

  return async (body: Record<string, unknown>): Promise<B> => {
    const { requestId, ...input } = body ?? {};
    if (requestId === undefined) return create(input);
    if (typeof requestId !== "string" || !REQUEST_ID.test(requestId)) {
      throw Object.assign(new Error("requestId must be a short id"), { status: 400 });
    }
    for (const [key, entry] of made) if (now() - entry.at > ttlMs) made.delete(key);
    const known = made.get(requestId);
    if (!known) return fresh(requestId, input);
    const first = await known.bot.catch(() => null);
    const bot = first && (await getBot(first.slug));
    if (bot) return bot;
    if (made.get(requestId) === known) made.delete(requestId);
    return fresh(requestId, input);
  };
}
