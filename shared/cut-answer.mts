// An answer that was cut half way (section 54), told by the gateway and drawn by the app. Only a cause T3 wrote down counts: one that
// can't be told from another shows nothing.

/** What the app's own Stop says of itself, so it isn't taken for one of the gateway's (a limit, a model that isn't allowed). */
export const STOPPED_BY_PERSON = "Stopped by you in Kinbot";

export type CutWhy = "you" | "restart" | "connection" | "too-long";
/** What the person answered about the one call nobody knows the end of. */
export type CutSaid = "went" | "not" | null;

export type CutAnswer = {
  runId: string;
  why: CutWhy;
  /** When it stopped. */
  at: string | null;
  /** The calls to apps nobody knows the end of, by name. */
  unsure: string[];
  /** The one there is, when a person can go and look: whether it went through is asked. */
  open?: { tool: string; to?: string };
};

const APPS: [RegExp, string, string][] = [
  [/gmail/iu, "Gmail", "https://mail.google.com/mail/u/0/#sent"],
  [/google.?calendar|gcal/iu, "Google Agenda", "https://calendar.google.com/"],
  [/outlook/iu, "Outlook", "https://outlook.live.com/mail/0/sentitems"],
  [/slack/iu, "Slack", "https://app.slack.com/client"],
  [/notion/iu, "Notion", "https://www.notion.so/"],
];
/** Where a person looks whether a call went through. */
export function appOf(tool: string): { name: string; url: string } | null {
  const found = APPS.find(([is]) => is.test(tool));
  return found ? { name: found[1], url: found[2] } : null;
}
/** Whether a call sends an e-mail. */
export const sendsMail = (tool: string) => /(gmail|outlook|e?mail)/iu.test(tool) && /send|reply|forward/iu.test(tool);
