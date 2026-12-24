// What a bot asks to remember in a private chat (organizations stage 3, front 1; proposal's "Memória do bot": "é da organização.
// Algo de uma conversa a sós só entra se a pessoa confirmar"). The bot's `memory_remember` (memory-review.mts) asks here first: when the
// bot is answering a person in a private chat, the fact is NOT written to the bot's memory (or the organization's shared memory) and is
// NOT put in the memory ledger, where an admin reads the Memory tab. It waits in this file as a card in the person's own chat,
// "Guardar isto para a Empresa?". Yes: the memory is saved as if the bot had saved it, from a source that names the person and the
// chat's existence, never its words. No, or no answer: nothing is kept anywhere, and the proposal goes after `KEEP_MS`.
import { randomBytes } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { firstRead } from "./first-read.mts";
import { replaceFile } from "./safe-write.mts";
import type { Room } from "./rooms.mts";
import type { PendingMemoryView } from "../shared/private-chats.mts";

/** An undecided proposal is forgotten after this long. */
export const KEEP_MS = 7 * 24 * 3600_000;
/** What waits at once in one chat, and in all of them. */
export const MAX_PER_CHAT = 5;
const MAX_ALL = 500;
const TEXT_MAX = 300;

export type Proposed = {
  id: string;
  text: string;
  label?: string;
  value?: string;
  group?: string;
  everyBot: boolean;
  at: string;
};
type File = { version: 1; chats: Record<string, Proposed[]> };

const clip = (value: unknown, max: number) =>
  typeof value === "string"
    ? value
        .replace(/[\p{Cc}\p{Cf}]/gu, " ")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, max)
    : "";

/**
 * `held: true`: the call stops here (kept for the person's yes, or `refused` when Kinbot can't tell whose chat it came from).
 * `held: false`: no private chat of the bot is running, and the call goes on as before.
 */
export type HeldAnswer = { held: true; message: string; refused?: true } | { held: false };

/** What the bot is told when its call can't be tied to one chat: nothing was kept, nowhere. */
export const UNSURE_MESSAGE =
  "Couldn't keep this right now: you are answering more than one conversation at once. Nothing was saved. Tell the person, and try again later.";

export function createPrivateMemory({
  file,
  chats,
  othersRunning,
  remember,
  mayShare = () => true,
  now = () => Date.now(),
  onChange = () => {},
}: {
  file: string;
  /** Every private chat (private-chats.mts); a bot answering one of them is what makes a memory wait here. */
  chats: () => Promise<readonly Room[]>;
  /**
   * Whether the bot is doing anything else right now than answering this one chat: a room's turn, its main thread, a routine, another
   * conversation (T3's active runs). A call is only ever tied to a chat when that chat is the one thing the bot is doing.
   */
  othersRunning: (slug: string, chat: Room) => Promise<boolean>;
  /** Saves a confirmed memory the way the bot's own call would have, from a source that is only the person's yes. */
  remember: (
    slug: string,
    args: Record<string, unknown>,
    by: { personId: string; name: string },
  ) => Promise<{ result: string; message: string }>;
  /**
   * (stage 4) Whether the chat's person may put a fact in the memory every bot reads: a custom role only when it manages them
   * all. When they may not, what they confirm is this bot's alone.
   */
  mayShare?: (chat: Room) => boolean;
  now?: () => number;
  /** A card appeared, or was decided: the person's channel looks now. */
  onChange?: (chatId: string) => void;
}) {
  let state: File | null = null;
  let queue: Promise<unknown> = Promise.resolve();

  const read = firstRead(() => state, readStore);
  async function readStore(): Promise<File> {
    const fresh: File = { version: 1, chats: {} };
    try {
      const raw = JSON.parse(await fs.readFile(file, "utf8")) as Partial<File>;
      for (const [id, list] of Object.entries(raw.chats ?? {}))
        if (Array.isArray(list))
          fresh.chats[id] = list.filter(
            (one): one is Proposed => !!one && typeof one.id === "string" && typeof one.text === "string",
          );
    } catch {
      /* none yet */
    }
    return (state = fresh);
  }
  function write<T>(change: (draft: File) => T): Promise<T> {
    const run = queue.then(async () => {
      const draft: File = JSON.parse(JSON.stringify(await read()));
      const out = change(draft);
      for (const [id, list] of Object.entries(draft.chats)) {
        draft.chats[id] = list.filter((one) => now() - Date.parse(one.at) < KEEP_MS);
        if (draft.chats[id]!.length === 0) delete draft.chats[id];
      }
      await fs.mkdir(path.dirname(file), { recursive: true });
      await replaceFile(file, `${JSON.stringify(draft, null, 2)}\n`, 0o600);
      state = draft;
      return out;
    });
    queue = run.catch(() => {});
    return run;
  }

  /**
   * The chat a `memory_remember` call of this bot came from. The tool server isn't told which thread called, so a call is tied to a
   * chat only when that chat is the one thing the bot is doing: exactly one private chat of it running, and no other turn of it
   * anywhere. Null: no private chat of the bot runs. "unsure": one does, but so does something else; the call can't be placed.
   */
  async function chatAnswering(slug: string): Promise<Room | "unsure" | null> {
    const running = (await chats()).filter(
      (chat) => chat.privateChat?.slug === slug && chat.turns.some((turn) => turn.status === "running"),
    );
    if (running.length === 0) return null;
    if (running.length > 1) return "unsure";
    const busy = await othersRunning(slug, running[0]!).catch(() => true); // what can't be checked is not trusted
    return busy ? "unsure" : running[0]!;
  }

  return {
    /**
     * The bot `slug` called `memory_remember` with `args`. When it is answering a private chat, the fact is kept here for the person's
     * yes and the bot is told so; when it may be, but can't be told apart from another turn, the call is refused and nothing is kept;
     * otherwise `{ held: false }` and the call goes on as before.
     */
    async hold(slug: string, args: Record<string, unknown>): Promise<HeldAnswer> {
      const chat = await chatAnswering(slug);
      if (!chat) return { held: false };
      if (chat === "unsure") return { held: true, refused: true, message: UNSURE_MESSAGE };
      const text = clip(args.text, TEXT_MAX);
      if (!text)
        return { held: true, message: "text is required: one short fact, in your own words. Nothing was kept." };
      const held = (await read()).chats[chat.id] ?? [];
      if (held.some((one) => one.text.toLowerCase() === text.toLowerCase()))
        return { held: true, message: "Already waiting for the person's yes in this chat." };
      if (held.length >= MAX_PER_CHAT || Object.values((await read()).chats).flat().length >= MAX_ALL)
        return {
          held: true,
          message: "Too many memories are waiting for the person's yes. Wait for them to answer before proposing more.",
        };
      const label = clip(args.label, 60);
      const value = clip(args.value, 120);
      const group = typeof args.group === "string" && ["you", "work", "people"].includes(args.group) ? args.group : "";
      const proposal: Proposed = {
        id: randomBytes(6).toString("hex"),
        text,
        ...(label ? { label } : {}),
        ...(label && value ? { value } : {}),
        ...(group ? { group } : {}),
        everyBot: args.everyBot === true && mayShare(chat),
        at: new Date(now()).toISOString(),
      };
      await write((draft) => {
        draft.chats[chat.id] = [...(draft.chats[chat.id] ?? []), proposal];
      });
      onChange(chat.id);
      return {
        held: true,
        message:
          "This is a private chat, so it waits for the person's yes before it is saved. Tell them it is waiting; if they don't confirm, nothing is kept. Don't save it again.",
      };
    },

    /** What waits in a chat, as the person's card shows it. */
    async list(chatId: string): Promise<PendingMemoryView[]> {
      return ((await read()).chats[chatId] ?? [])
        .filter((one) => now() - Date.parse(one.at) < KEEP_MS)
        .map((one) => ({ id: one.id, text: one.text, everyBot: one.everyBot, at: one.at }));
    },

    /** The person's yes or no. Null: it isn't waiting (already decided, or gone). */
    async decide(
      chat: Room,
      id: string,
      yes: boolean,
      by: { personId: string; name: string },
    ): Promise<{ result: string; message: string } | null> {
      const proposal = ((await read()).chats[chat.id] ?? []).find((one) => one.id === id);
      if (!proposal) return null;
      const taken = await write((draft) => {
        const list = draft.chats[chat.id] ?? [];
        const found = list.some((one) => one.id === id);
        draft.chats[chat.id] = list.filter((one) => one.id !== id);
        return found;
      });
      if (!taken) return null;
      onChange(chat.id);
      if (!yes) return { result: "declined", message: "Not kept." };
      const { text, label, value, group } = proposal;
      const everyBot = proposal.everyBot && mayShare(chat); // asked again: the role may have changed since
      return remember(
        chat.privateChat!.slug,
        { text, ...(label ? { label } : {}), ...(value ? { value } : {}), ...(group ? { group } : {}), everyBot },
        by,
      );
    },

    /** A chat that was deleted takes its waiting proposals with it. */
    forget(chatId: string): Promise<void> {
      return read().then((current) =>
        current.chats[chatId]
          ? write((draft) => {
              delete draft.chats[chatId];
            })
          : undefined,
      );
    },
  };
}
export type PrivateMemory = ReturnType<typeof createPrivateMemory>;
