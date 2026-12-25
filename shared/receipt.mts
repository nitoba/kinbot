// The receipt of what a bot changed in connected apps without asking (DESIGN.md, 2026-12-24, section 53): what the page is told.
// It is made only from the calls the gateway saw go by and the answers it saw come back (docs/design/UNDO-RECEIPT.md). The words of
// an app (an event's title, a subject) are a stranger's: plain text, always drawn in quotes.

/** A day, or a moment of one, as the app wrote it. */
export type ReceiptWhen = { at: string; allDay: boolean };
/** One person's mail among those a call touched. */
export type ReceiptMail = { subject: string; from: string };

/** What a call did, as far as the gateway could read it. */
export type ReceiptWhat =
  | {
      kind: "event";
      did: "created" | "changed" | "deleted";
      title: string;
      start: ReceiptWhen | null;
      /** What it was before, when that was read. */
      before?: { title: string; start: ReceiptWhen | null };
    }
  | { kind: "mail-sent"; to: string[]; more: number; subject: string }
  | { kind: "mail-draft"; subject: string }
  | {
      kind: "mail-marked";
      did: "read" | "unread" | "archived" | "trashed" | "restored" | "labels";
      count: number;
      /** Who some of them are from. */
      from: string[];
    }
  | { kind: "sheet"; rows: number | null }
  /** Free-form code run in Executor: what it did inside isn't checked. */
  | { kind: "program"; code: string; cut: boolean }
  /** Any other tool, by its name. */
  | { kind: "tool" }
  /** Whoever is looking isn't told more than that something was done. */
  | { kind: "hidden"; of: "event" | "mail" | "program" | "tool" };

/** `waiting`: some of what was asked together waits for a yes in Executor, and the rest may be done. `sent`: still going on. `error`: the app or Executor answered with an error. `unanswered`: no answer came, so nobody knows. */
export type ReceiptOutcome = "sent" | "waiting" | "done" | "error" | "unanswered";

/** `undo`: Kinbot knows the way back. `ask`: the bot may try. `none`: sent, paid or posted. */
export type ReceiptWay = "undo" | "ask" | "none";

export type ReceiptLine = {
  id: string;
  bot: { slug: string; name: string };
  at: string;
  app: { id: string; name: string };
  what: ReceiptWhat;
  outcome: ReceiptOutcome;
  way: ReceiptWay;
  /** The conversation it was done from, for the server's owner; null when that couldn't be told. */
  threadId: string | null;
  roomId: string | null;
  /** Whether who is looking may undo it, or ask for that. */
  mayUndo: boolean;
};

export type ReceiptAnswer = {
  lines: ReceiptLine[];
  /** Bots whose older lines couldn't be read, and since when there are new ones. */
  lost: { slug: string; at: string }[];
  /** Bots that did more than is kept: some of what was before this time isn't here. */
  cut: { slug: string; at: string }[];
  /** Lines left out of this answer because there are too many, all of them older than this; never one that can't be undone. */
  more: { count: number; before: string } | null;
  /** What was done in other people's private chats, or may have been: how many by app, and nothing else. */
  elsewhere: { app: string; count: number }[];
};
