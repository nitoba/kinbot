// (#304) Which voice reads the replies: the one chosen for all bots, and one per bot. A voice is one of T3 Code's local
// speech models and a voice in it ({ model, voice }), or "browser" (the browser's own). The gateway keeps the choice in
// its settings, so every device of the owner hears a bot with the same voice; the voices themselves live with T3.
//   voice: null      no choice yet: the first local voice that speaks the reply's language, else the browser's
//   bots[slug]       that bot's own; a bot without one follows `voice`

export type VoiceRef = { model: string; voice: string } | "browser";
export type ReplyVoices = { voice: VoiceRef | null; bots: Record<string, VoiceRef> };

export const NO_REPLY_VOICES: ReplyVoices = { voice: null, bots: {} };

/** T3's own limit for a model or voice id. */
const ID = /^[\w.-]{1,160}$/;
const SLUG = /^[\w.-]{1,120}$/;
const MAX_BOTS = 500;

export function isVoiceRef(value: unknown): value is VoiceRef {
  if (value === "browser") return true;
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const { model, voice } = value as Record<string, unknown>;
  return typeof model === "string" && ID.test(model) && typeof voice === "string" && ID.test(voice);
}

const copy = (ref: VoiceRef): VoiceRef => (ref === "browser" ? ref : { model: ref.model, voice: ref.voice });

/** What the settings hold, whatever was saved: anything unreadable is left out. */
export function readReplyVoices(saved: unknown): ReplyVoices {
  if (!saved || typeof saved !== "object" || Array.isArray(saved)) return { voice: null, bots: {} };
  const { voice, bots } = saved as Record<string, unknown>;
  const out: ReplyVoices = { voice: isVoiceRef(voice) ? copy(voice) : null, bots: {} };
  if (bots && typeof bots === "object" && !Array.isArray(bots))
    for (const [slug, ref] of Object.entries(bots).slice(0, MAX_BOTS))
      if (SLUG.test(slug) && isVoiceRef(ref)) out.bots[slug] = copy(ref);
  return out;
}

/** A save from the page: the whole choice, checked. */
export function replyVoicesPatch(patch: unknown): { value: ReplyVoices } | { error: string } {
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) return { error: "replyVoices must be an object" };
  const { voice, bots } = patch as Record<string, unknown>;
  if (voice !== null && voice !== undefined && !isVoiceRef(voice))
    return { error: 'replyVoices.voice must be null, "browser" or { model, voice }' };
  if (bots !== undefined && (!bots || typeof bots !== "object" || Array.isArray(bots)))
    return { error: "replyVoices.bots must be an object" };
  const entries = Object.entries((bots ?? {}) as Record<string, unknown>);
  if (entries.length > MAX_BOTS) return { error: `replyVoices.bots holds at most ${MAX_BOTS} bots` };
  for (const [slug, ref] of entries) {
    if (!SLUG.test(slug)) return { error: `replyVoices.bots.${slug} is not a bot` };
    if (!isVoiceRef(ref)) return { error: `replyVoices.bots.${slug} must be "browser" or { model, voice }` };
  }
  return { value: readReplyVoices(patch) };
}

export const sameVoice = (a: VoiceRef | null | undefined, b: VoiceRef | null | undefined) =>
  a === b || (!!a && !!b && a !== "browser" && b !== "browser" && a.model === b.model && a.voice === b.voice);

/** The voice a bot reads with, as chosen: its own, else the one for all, else null (no choice: automatic). */
export const chosenVoice = (voices: ReplyVoices, bot: string | null | undefined): VoiceRef | null =>
  (bot ? voices.bots[bot] : undefined) ?? voices.voice;
