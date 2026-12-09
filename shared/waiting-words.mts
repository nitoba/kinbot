// fork: what a bot is waiting for, in the words of the approval card ("wants to run a command"). The gateway's push
// and the page's own notification both say it, so both read this one table (in the owner's language, #68).
import { translate, type Locale } from "./i18n/index.mts";

const KINDS = ["command", "file-change", "file-read", "permission", "mcp-elicitation", "user_input"] as const;
type Kind = (typeof KINDS)[number];
const isKind = (value: unknown): value is Kind => KINDS.includes(value as Kind);

/** The body of a "waiting" notice for T3's pending request; a kind with no words says only that the bot waits. */
export function waitingBody(request: unknown, locale: Locale = "en"): string {
  const kind = request && typeof request === "object" ? (request as { kind?: unknown }).kind : undefined;
  return translate(locale, isKind(kind) ? `push.waiting.${kind}` : "push.waiting.other");
}
