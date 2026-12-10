// Who owns the composer's text (issue #227). A question can make the field an answer, so the words in it are, at each moment,
// either a message or the answer to step N of request X, and only the rules here clear them, put them aside or bring them
// back. `turn` is pure: the record and the field before, what happened, the record and the field after. The record is kept on
// this device, one per conversation or room, so a message put aside outlives a reload.

/** What the composer knows about the question the person has open. No record: the field is a message. */
export type FieldRecord = {
  threadId: string;
  requestId: string;
  step: number;
  /**
   * `answer`: the field answers this step, and `aside` is the message it took the place of.
   * `sent`: the answer is on its way. The field is empty (more can be typed), `aside` still waits and `sent` is what went.
   * `message`: the question is open but this step takes no text, so the field stays a message and nothing is aside.
   */
  owner: "answer" | "sent" | "message";
  aside: string;
  /** The words the machine itself put in the field (the question's own starting text): not something the person wrote. */
  given: string;
  sent: string;
};

/** A question's step as the composer sees it. */
export type FieldStep = {
  threadId: string;
  requestId: string;
  step: number;
  /** The step takes a written answer. */
  takesText: boolean;
  /** The answer typed so far for this step (a step gone back to, one started in Needs you, the question's own start). */
  answer: string;
  /** The question's own starting text, if it has one. */
  given: string;
};

export type FieldEvent =
  /** The question opens: by itself, or because the person tapped "See question". */
  | { type: "open"; at: FieldStep }
  /** Another step of the same question. `restarted`: the page reloaded, and the question went back to its first step. */
  | { type: "step"; at: FieldStep; restarted: boolean }
  | { type: "sending" }
  | { type: "failed"; at: FieldStep }
  /** The question is not the one on screen any more. `next` takes its place only if nothing was being written. */
  | { type: "over"; next: FieldStep | null };

export type Field = { record: FieldRecord | null; text: string };

/** The message put aside, with the words of an answer that was never sent after it. */
export function giveBack(aside: string, unsent: string) {
  if (!unsent.trim()) return aside || unsent;
  if (!aside.trim()) return unsent;
  return `${aside}\n\n${unsent}`;
}

const recordAt = (at: FieldStep, owner: FieldRecord["owner"], aside: string): FieldRecord => ({
  threadId: at.threadId,
  requestId: at.requestId,
  step: at.step,
  owner,
  aside,
  given: at.given,
  sent: "",
});

/** The field of a step, when `message` is the person's message. */
const begin = (at: FieldStep, message: string): Field =>
  at.takesText
    ? { record: recordAt(at, "answer", message), text: at.answer }
    : { record: recordAt(at, "message", ""), text: message };

export function turn({ record, text }: Field, event: FieldEvent): Field {
  const unsent = record && record.owner !== "message" && text === record.given ? "" : text;
  switch (event.type) {
    case "open":
      // Over a record: the same question again. What it put aside is never written over.
      if (record && record.owner !== "message") return { record, text };
      return begin(event.at, text);
    case "step": {
      const { at } = event;
      if (!record || record.owner === "message") return begin(at, text);
      // After a reload the words in the field have no step to be kept in, so they stay in the field.
      if (event.restarted && unsent)
        return at.takesText
          ? { record: recordAt(at, "answer", record.aside), text }
          : begin(at, giveBack(record.aside, text));
      return begin(at, record.aside);
    }
    case "sending":
      if (record?.owner !== "answer") return { record, text };
      return { record: { ...record, owner: "sent", sent: text }, text: "" };
    case "failed":
      if (record?.owner !== "sent") return { record, text };
      // What was typed while it was going out is a message: after the one put aside.
      return {
        record: {
          ...recordAt(event.at, "answer", giveBack(record.aside, text)),
          given: record.given,
        },
        text: record.sent,
      };
    case "over": {
      if (!record) return { record, text };
      if (record.owner === "message") return { record: null, text };
      if (event.next && !unsent.trim()) return begin(event.next, record.aside);
      return { record: null, text: giveBack(record.aside, unsent) };
    }
  }
}

// ---- Where the records are kept ----

const PREFIX = "bot.question.aside.";

function read(scope: string): FieldRecord | null {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(PREFIX + scope) ?? "null");
    if (!value || typeof value !== "object") return null;
    const { threadId, requestId, step, owner, aside, given, sent } = value as Record<string, unknown>;
    if (
      typeof threadId !== "string" ||
      typeof requestId !== "string" ||
      typeof step !== "number" ||
      (owner !== "answer" && owner !== "sent" && owner !== "message") ||
      typeof aside !== "string"
    )
      return null;
    return {
      threadId,
      requestId,
      step,
      owner,
      aside,
      given: typeof given === "string" ? given : "",
      sent: typeof sent === "string" ? sent : "",
    };
  } catch {
    return null; // storage may be unavailable or hold an older value
  }
}

const records = new Map<string, FieldRecord | null>();
const listeners = new Set<() => void>();

export function getRecord(scope: string): FieldRecord | null {
  if (!records.has(scope)) records.set(scope, read(scope));
  return records.get(scope) ?? null;
}

export function setRecord(scope: string, record: FieldRecord | null) {
  const before = getRecord(scope);
  records.set(scope, record);
  try {
    // A second tab opens the same question with nothing in its field: it must not write over the draft this one put aside.
    const saved = !before && record && !record.aside.trim() ? read(scope) : null;
    if (saved?.requestId === record?.requestId && saved?.aside.trim()) {
      // the other tab's record stays on the disk
    } else if (record) localStorage.setItem(PREFIX + scope, JSON.stringify(record));
    else localStorage.removeItem(PREFIX + scope);
  } catch {
    // the record still holds in memory for this visit
  }
  listeners.forEach((listener) => listener());
}

export const subscribeRecords = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

/** The scopes of the records: one per conversation, one per room (no bot's slug has a slash). */
export const chatScope = (slug: string, threadId: string | null) => `${slug}:${threadId ?? ""}`;
export const roomScope = (roomId: string) => `room/${roomId}`;

/** A conversation or a room was deleted: what it put aside goes with it. */
export function forgetAside(matches: (scope: string) => boolean) {
  const scopes = new Set(records.keys());
  try {
    for (let index = 0; index < localStorage.length; index++) {
      const key = localStorage.key(index);
      if (key?.startsWith(PREFIX)) scopes.add(key.slice(PREFIX.length));
    }
  } catch {
    // only what is in memory, then
  }
  for (const scope of scopes) if (matches(scope)) setRecord(scope, null);
}
export const forgetChatAside = (threadIds: readonly string[]) =>
  forgetAside((scope) => threadIds.some((id) => scope.endsWith(`:${id}`)));
export const forgetRoomAside = (roomId: string) => forgetAside((scope) => scope === roomScope(roomId));

/** Forget what is held in memory, so the next read goes to the disk (a test, a storage that changed under us). */
export const forgetRecords = () => records.clear();
