// fork (#165): the keys Kinbot replaced, so a bot that still holds one is told so instead of just getting "unauthorized".
// A running Claude session caches its tool server's key (the header from `.mcp.json`) until the session restarts, so after
// "Replace the keys a bot could have copied" it keeps sending the old one. Only a SHA-256 of each old key is kept (never the
// key), with the bot it belonged to, in the keys' folder. A bot's name is shown in Settings › Isolation until it restarts.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { replaceFile } from "./fork-safe-write.mts";

type Entry = { hash: string; slug: string | null; at: string };

const MAX_ENTRIES = 2000;
const hashOf = (token: string) => createHash("sha256").update(token).digest("hex");

export const retiredMessage = (at: string) =>
  `Kinbot replaced the keys bots use on ${at.slice(0, 10)}, and this bot still holds an old one. Restart this bot's chat thread in T3 Code: it picks up the new key when it starts.`;

export function createRetiredTokens({ file, beforeWrite }: { file: string; beforeWrite?: () => void }) {
  let entries: Entry[] = [];
  try {
    const saved = JSON.parse(readFileSync(file, "utf8")) as { entries?: Entry[] };
    if (Array.isArray(saved.entries)) entries = saved.entries.filter((entry) => typeof entry?.hash === "string");
  } catch {}
  const byHash = () => new Map(entries.map((entry) => [entry.hash, entry]));
  let index = byHash();
  /** The bots that presented an old key since Kinbot started, and when. A restarted bot stops appearing. */
  const seen = new Map<string, string>();

  return {
    /** Keeps what each of `tokens` hashes to, so a later request with one is known. */
    async remember(tokens: { token: string; slug: string | null }[], at = new Date().toISOString()) {
      const next = [
        ...entries,
        ...tokens.filter((each) => each.token).map(({ token, slug }) => ({ hash: hashOf(token), slug, at })),
      ].slice(-MAX_ENTRIES);
      beforeWrite?.();
      await replaceFile(file, JSON.stringify({ entries: next }) + "\n", 0o600);
      entries = next;
      index = byHash();
      seen.clear();
    },
    /** The old key `raw` is, or null when it never was one of ours. */
    lookup(raw: string): { slug: string | null; at: string } | null {
      const found = index.get(hashOf(raw));
      return found ? { slug: found.slug, at: found.at } : null;
    },
    /** What a request with `raw` is told: the sentence for an old key, null for anything else. Remembers which bot sent it. */
    explain(raw: string): string | null {
      const found = index.get(hashOf(raw));
      if (!found) return null;
      if (found.slug) seen.set(found.slug, new Date().toISOString());
      return retiredMessage(found.at);
    },
    /** A bot that sent an old key stops counting once it sends a new one (its session restarted). */
    forgive(slug: string) {
      seen.delete(slug);
    },
    stale: (): string[] => [...seen.keys()],
  };
}

export type RetiredTokens = ReturnType<typeof createRetiredTokens>;
