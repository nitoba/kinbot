// fork (#75): the words of a chat's recent bot replies that a person is likely to say next (a branch, a file, a tool),
// remembered per chat so dictation in its composer can keep them as the bot spelled them. Written by the chat view as
// replies arrive, read when dictation starts.
import { contextTerms } from "../../../../shared/fork-voice.mts";

const known = new Map<string, string[]>();

/** The last few replies' words for a chat. A chat with no replies yet forgets nothing it never had. */
export function rememberReplies(threadId: string, replies: readonly string[]) {
  const terms = contextTerms(replies.slice(-3).join("\n"));
  if (terms.length) known.set(threadId, terms);
  else known.delete(threadId);
}

export const replyTerms = (threadId: string | null | undefined): readonly string[] =>
  threadId ? (known.get(threadId) ?? []) : [];
