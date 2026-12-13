// (#298) A voice message, in the one text T3 keeps for a message. Like a reply's quote (lib/reply.ts) it is a leading block:
// the bot reads what was said, and knows it was said aloud and written down by a machine; the transcript draws the block as
// the audio with its words under it. The audio is the message's attachment.
//
//   <voice-note seconds="14" from="recorded" via="local">
//   Me manda umas opções de pousada em Paraty…
//   </voice-note>
//
//   (what else the person wrote, if anything)

/** `recorded`: said into Kinbot's microphone; `shared`: an audio another app (the phone's) shared. */
export type VoiceFrom = "recorded" | "shared";
/** Who wrote it down: T3's model on this computer, the person's own service, or a hosted model. */
export type VoiceVia = "local" | "service" | "cloud";
export type VoiceNote = { seconds: number | null; from: VoiceFrom; via: VoiceVia; transcript: string };

const BLOCK = /^<voice-note((?:\s+[a-z]+="[^"]*")*)\s*>\n?([\s\S]*?)\n?<\/voice-note>\s*/;
const ATTRIBUTE = /([a-z]+)="([^"]*)"/g;
/** Longer than any transcript of T3's five minutes. */
const MAX_TRANSCRIPT = 20_000;

export function withVoiceNote(note: VoiceNote, text = ""): string {
  const transcript = note.transcript
    .replace(/<\/?voice-note[^>]*>/g, "")
    .trim()
    .slice(0, MAX_TRANSCRIPT);
  const seconds =
    note.seconds !== null && Number.isFinite(note.seconds) ? ` seconds="${Math.round(note.seconds)}"` : "";
  const block = `<voice-note${seconds} from="${note.from}" via="${note.via}">\n${transcript}\n</voice-note>`;
  return text.trim() ? `${block}\n\n${text.trim()}` : block;
}

export function parseVoiceNote(text: string): { voice: VoiceNote | null; text: string } {
  const match = BLOCK.exec(text);
  if (!match) return { voice: null, text };
  const attributes = new Map<string, string>();
  for (const [, name, value] of match[1]!.matchAll(ATTRIBUTE)) attributes.set(name!, value!);
  const seconds = Number(attributes.get("seconds"));
  const via = attributes.get("via");
  return {
    voice: {
      seconds: attributes.has("seconds") && Number.isFinite(seconds) && seconds >= 0 ? seconds : null,
      from: attributes.get("from") === "shared" ? "shared" : "recorded",
      via: via === "service" || via === "cloud" ? via : "local",
      transcript: match[2]!.trim(),
    },
    text: text.slice(match[0].length),
  };
}

/** A message's words for a preview: a voice message's transcript stands where its block was. */
export function spokenText(text: string): string {
  const { voice, text: rest } = parseVoiceNote(text);
  return voice ? [voice.transcript, rest.trim()].filter(Boolean).join("\n\n") : text;
}

/** An audio a voice message carries: by its type, or by its name when the type is missing. */
export function isAudioFile(name: string, mimeType: string | null | undefined): boolean {
  const type = (mimeType ?? "").split(";", 1)[0]!.trim().toLowerCase();
  if (type.startsWith("audio/") || type === "application/ogg") return true;
  return (!type || type === "application/octet-stream") && /\.(ogg|opus|oga|mp3|m4a|aac|wav|flac|webm)$/i.test(name);
}
