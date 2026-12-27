// A bot calls the person in a room with "@user" (server/room-preamble.mts), "@you" or their name. On the page it is their name, marked.
import { t } from "../i18n";

/** The slug of a mention that is a person, not a bot: what to show, after an "@" no bot's slug has. */
const PERSON = "@";
type Named = { slug: string; name: string };
type Turn = {
  runs: readonly { runId?: string | null }[];
  author?: { name: string; serverOwner: boolean } | null;
};

/** What `RichMarkdown` reads as the person a reply speaks to: whoever wrote the message it answers, else the owner. */
export function personNames(turns: readonly Turn[], runId: string | null | undefined, owner: string): Named[] {
  const author = runId ? turns.find((turn) => turn.runs.some((run) => run.runId === runId))?.author : null;
  const name = (author && !author.serverOwner ? author.name : owner).trim();
  const first = name.split(/\s+/u)[0]!;
  const slug = PERSON + (first || t("words.you"));
  return ["user", "you", ...(name ? [name, first] : [])].map((one) => ({ slug, name: one }));
}

/** The name in a mention's slug when it is a person's, else null. */
export const personIn = (slug: string): string | null => (slug.startsWith(PERSON) ? slug.slice(PERSON.length) : null);

/** The slug a `bot:` address holds; null for any other address, or one a bot wrote by hand that can't be read. */
export function mentionSlug(href: string | undefined): string | null {
  if (!href?.startsWith("bot:")) return null;
  try {
    return decodeURIComponent(href.slice(4));
  } catch {
    return null;
  }
}
