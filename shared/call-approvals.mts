// An approval the gateway itself holds (DESIGN.md, 2026-12-21 "Acesso fino"): one exact call of a connected app, or one use of
// a Vault login. What the page is told about it; the call's arguments stay in the gateway, only their hash is kept.
import type { ToolMark } from "./tool-access.mts";

export type CallState = "pending" | "approved" | "denied" | "expired" | "used" | "replaced";

/** What a value of the call is, so the page can name and write it. Anything else is under "details". */
/**
 * "subject", "text" and "formatted" are a message's own words, "version" another one some programs show in their place, "invite" to
 * a calendar, "file" one it carries.
 */
export type FieldKind =
  "to" | "amount" | "when" | "from" | "code" | "subject" | "text" | "formatted" | "version" | "invite" | "file";
/** `value` is the text as it is in the call; `amount`/`currency` or `date` (YYYY-MM-DD) when it could be read as one. */
export type CallValue = {
  value: string;
  amount?: number;
  currency?: string;
  date?: string;
  /** The end of it doesn't fit on a card. */
  cut?: true;
};
export type CallField = CallValue & { kind: FieldKind; path: string };
/** A value that is not what was asked before. A side that wasn't there is null. */
export type CallChange = {
  kind: FieldKind | "other";
  path: string;
  before: CallValue | null;
  after: CallValue | null;
  /** It changed where the card can't show it: past what fits, or behind a mask. */
  unseen?: boolean;
};

/** What isn't plain to see in a call and must be said on its card, highlighted. */
export type CallWarning = {
  kind:
    | "recipients-raw" // a piece of a recipient list that isn't exactly one address: shown as it was written
    | "recipients-differ" // two values name who it goes to, and not the same
    | "currencies" // `values`: the currencies it says, more than one
    | "unknown" // `values`: the names of values Kinbot doesn't recognise
    | "lookalike" // `values`: recipients whose letters may be drawn like others
    | "invisible" // characters nobody can see
    | "more-values" // values that don't fit
    | "coded" // a subject or a sender written in code, which some programs read as something else
    | "cut" // the end of a value is on the card nowhere
    | "mail-version" // the e-mail has another version some programs show in place of the text
    | "mail-invite" // the e-mail has an invitation to a calendar
    | "mail-beyond-text" // the formatted version has pictures, styles, fields or the like
    | "mail-formatted" // an e-mail with only a formatted version
    | "mail-two-versions"; // the formatted version says other words than the plain one
  count?: number;
  values?: string[];
};

/** What "Always" would allow, or does: this tool, this recipient, up to this much. */
export type CallLimit = { recipient: string; others: number; max: { amount: number; currency?: string } | null };

export type CallSubject =
  | {
      kind: "tool";
      appId: string;
      appName: string;
      tool: string;
      toolTitle: string;
      marks: ToolMark[];
      /** How many times the bot asked for this same call at once, when it is more than one. */
      times?: number;
      fields: CallField[];
      /** Every argument, secrets masked, as text. */
      details: {
        path: string;
        value: string;
        cut?: true;
        /** Only its start: the whole of it is in `fields`. */
        above?: true;
      }[];
      /** The code of the whole e-mails in it, whose words are in `fields`: only for who wants to see it. */
      code?: { path: string; value: string }[];
      /** What must be said before anyone answers. */
      warnings?: CallWarning[];
      changed: CallChange[];
      /** Changes left out of `changed`, when there are too many. */
      changedMore?: number;
      /** Whether what is different from was already approved (and not used), or only asked. */
      before: "approved" | "asked" | null;
      /** Offered only when the call can be limited. */
      limit: CallLimit | null;
    }
  | {
      kind: "vault";
      itemId: string;
      title: string;
      site: string;
      use: "sign-in" | "secret-file";
    };

export type CallApprovalView = {
  id: string;
  bot: { slug: string; name: string };
  state: CallState;
  createdAt: string;
  expiresAt: string;
  decidedAt: string | null;
  decidedBy: string | null;
  subject: CallSubject;
  /** The conversations it may have been asked from, for showing it only there; empty when that isn't known. */
  from: { threadId: string; roomId: string | null }[];
  /** Whether who is looking may answer it, and may make it "always". */
  mayAnswer: boolean;
  mayAlways: boolean;
};

/** A call that was refused because the bot has no access to that tool: who manages the bot gets a way to open it. */
export type BlockedCall = {
  bot: { slug: string; name: string };
  appId: string;
  appName: string;
  tool: string;
  toolTitle: string;
  at: string;
};

export type CallApprovalsAnswer = { requests: CallApprovalView[]; blocked: BlockedCall[] };
