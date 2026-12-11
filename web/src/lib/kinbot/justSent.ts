// The message that was just sent lifts from the composer into the conversation. It reaches the conversation from T3, a moment
// later and as any other message would, so the composer notes the sending here and the first of the person's messages to
// appear in that conversation within a few seconds claims it.

const CLAIM_MS = 5000;
const sent = new Map<string, number>();

/** `where` is the conversation's thread, or `room:<id>`. */
export const noteSent = (where: string) => void sent.set(where, Date.now());

export function claimSent(where: string, now = Date.now()): boolean {
  const at = sent.get(where);
  if (at === undefined) return false;
  sent.delete(where);
  return now - at < CLAIM_MS;
}
