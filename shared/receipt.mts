// The receipt of what a bot changed in connected apps without asking (DESIGN.md, 2026-12-24, section 53): what the page is told.
// It is made only from the calls the gateway saw go by and the answers it saw come back (docs/design/UNDO-RECEIPT.md). The words of
// an app (an event's title, a subject) are a stranger's: plain text, always drawn in quotes.

/** A day, or a moment of one, as the app wrote it. */
export type ReceiptWhen = { at: string; allDay: boolean };
/** One person's mail among those a call touched. */
export type ReceiptMail = { subject: string; from: string };

/** One that didn't go back, and why: in the trash or changed since, not found in this account, or the app didn't take it. */
export type UndoLeft = ReceiptMail & { why: "deleted" | "changed" | "missing" | "failed" };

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

/**
 * Where an undo stands. `moved`: somebody changed the thing since, and nothing was undone. `gone`: the app says it was deleted since.
 * `missing`: it isn't in this account, which says nothing of what became of it. `wider`: it has guests now, or repeats, and undoing
 * would reach them. `failed`: nothing changed. `unknown`: Kinbot couldn't see whether it went back. `refused`: Executor doesn't take
 * what Kinbot asks of this app, and `approve`: it wants more yeses than the press; nothing changed, and only asking the bot is left.
 */
export type ReceiptUndo = {
  at: string;
  /** Who pressed; null when that isn't for whoever is looking. */
  by: string | null;
  mine: boolean;
} & (
  | { state: "doing" | "done" | "gone" | "missing" | "failed" | "unknown" | "refused" | "approve" }
  | { state: "wider"; why: "guests" | "repeats" }
  | { state: "partial"; back: number; total: number; left: UndoLeft[]; again: boolean }
  | {
      state: "moved";
      /** When it was changed, as the app says. */
      movedAt: string | null;
      now: { title: string; start: ReceiptWhen | null } | null;
      /** Sent back to undo it all the same. */
      seen: string;
      /** Whether undoing throws that change away. */
      overlap: boolean;
    }
);

/**
 * Why Undo can't be pressed now. `other-account`: the app is connected to another account than the change was made in.
 * `account-level`: the bot's level doesn't let Kinbot see which account that is.
 */
export type UndoRefusal =
  "gone" | "late" | "signed-out" | "other-account" | "account-level" | "app-level" | "cant" | "unreachable";

export type ReceiptLine = {
  id: string;
  bot: { slug: string; name: string };
  at: string;
  app: { id: string; name: string };
  what: ReceiptWhat;
  outcome: ReceiptOutcome;
  way: ReceiptWay;
  /** With `undo`: until when, on the server's clock; past it `late` is set and only asking the bot is left. */
  until: string | null;
  late: boolean;
  undo: ReceiptUndo | null;
  /** The bot was asked to undo it. What it did about that is in its own lines. */
  asked: { at: string; mine: boolean } | null;
  /** The conversation it was done from, for the server's owner; null when that couldn't be told. */
  threadId: string | null;
  roomId: string | null;
  /** Whether who is looking may undo it, or ask for that. */
  mayUndo: boolean;
};

export type ReceiptAnswer = {
  /** The server's clock. */
  now: string;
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
