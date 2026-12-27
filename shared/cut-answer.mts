// An answer that was cut half way (section 54), told by the gateway and drawn by the app. Only a cause T3 wrote down counts: one that
// can't be told from another shows nothing.

/** What the app's own Stop says of itself, so it isn't taken for one of the gateway's (a limit, a model that isn't allowed). */
export const STOPPED_BY_PERSON = "Stopped by you in Kinbot";

export type CutWhy = "you" | "restart" | "connection" | "too-long";
/** What the person answered about the one call nobody knows the end of. */
export type CutSaid = "went" | "not" | null;

/** Something the answer had begun that nobody knows the end of, as the card says it (server/cut-calls.mts). */
export type CutCall = {
  /** "gmail", when an app is named. */
  app?: string;
  /** "send_email"; the command, for one on the computer. */
  action: string;
  kind: "mail" | "tool" | "program" | "command";
  /** Who an e-mail goes to, copies too: the first few, and how many more. */
  to?: string[];
  more?: number;
  /** A helper of the bot's had begun it. */
  helper?: true;
};

export type CutAnswer = {
  runId: string;
  why: CutWhy;
  /** When it stopped. */
  at: string | null;
  /** The only thing left open, when it is one a person can go and see about: whether it went through is asked. */
  open?: CutCall;
  /** The person had already asked for `open` to be made again, and the answer stopped once more. */
  again?: true;
  /** Else, all that was left open: going on repeats none of it. */
  calls: CutCall[];
  /** There may be more that isn't listed. */
  gap?: true;
  /** The person already answered, and the bot is paused: it goes on by itself, with what they said, when the bot is back. */
  kept?: { said: CutSaid };
};
/** The code of a "Go on" that was taken and waits for a paused bot. */
export const CUT_KEPT = "kept-for-pause";

const APPS: [RegExp, string, string][] = [
  [/gmail/iu, "Gmail", "https://mail.google.com/mail/u/0/#sent"],
  [/google.?calendar|gcal/iu, "Google Agenda", "https://calendar.google.com/"],
  [/outlook/iu, "Outlook", "https://outlook.live.com/mail/0/sentitems"],
];
/** Where a person looks whether a call went through. */
export function appOf({ app, action = "" }: Partial<CutCall> = {}): { name: string; url: string } | null {
  if (app && /outlook/iu.test(app) && /event/iu.test(action))
    return { name: "Outlook", url: "https://outlook.live.com/calendar/" };
  const found = app ? APPS.find(([is]) => is.test(app)) : undefined;
  return found ? { name: found[1], url: found[2] } : null;
}
