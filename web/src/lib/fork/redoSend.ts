// fork: "Redo" (issue #64): the person's note and the turn it is about go out as a new message in the same chat. The
// message's id is made from the turn it redoes plus a token for this press, so a double click is one message (T3 keeps a
// command's id), and a second Redo later, after a second thought, is a second message. The text is redo.ts's.
import { sendMessage } from "../../store";
import type { Bot } from "../types";
import { redoMessage, type RedoInput } from "./redo";

const sent = new Map<string, string>();

/** Sends the redo. Returns the message's id, which the caller watches in the runtime queue. */
export async function sendRedo(
  bot: Pick<Bot, "slug">,
  threadId: string,
  input: RedoInput,
  press: string,
): Promise<string> {
  const key = `${threadId}:${input.ref.runId}:${press}`;
  const id = sent.get(key) ?? crypto.randomUUID();
  sent.set(key, id);
  try {
    await sendMessage(bot.slug, redoMessage(input), [], threadId, id);
  } catch (error) {
    sent.delete(key); // nothing went: the next press is a fresh try
    throw error;
  }
  return id;
}
