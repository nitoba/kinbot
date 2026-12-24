// (#74) The WhatsApp channel's setup: `whatsapp.json` in the keys' folder, which the isolation wrapper hides whole, so no
// bot can read the session or make itself the owner. The linked device's session (the library's keys) and how to fetch
// the files the owner sent are sealed with the Vault's key in `sealed` (the key replacement re-seals it, `at: "sealed"`);
// beside the seal sit only what the owner is shown: who linked, when, the switches, and why the link dropped.
//
// The session changes often (WhatsApp's keys turn over as messages come) and grows to megabytes on a busy number, so a
// change only marks it: its text is made and sealed at most once every 15 s, at once only when the account's own
// credentials change, and always before a stop and before the key replacement looks at the file. Nothing in it is pruned
// here: the keys of chats Kinbot ignores still decrypt what reaches this device, and without them the library would ask
// the senders' phones to send again (noise WhatsApp sees).
import { promises as fs } from "node:fs";
import path from "node:path";
import { readPrivate } from "./executor-saved.mts";
import { replaceFile } from "./safe-write.mts";
import { decrypt, encrypt, loadOrCreateKey, type VaultEnvelope } from "./vault.mts";
import type { WaDropReason, WaMediaRef } from "./channel-whatsapp.mts";
import type { ChannelOwner } from "./channel-config.mts";

/** How long a received file can still be fetched for the bot (the hub tries a few times, then says it failed). */
const MEDIA_KEEP_MS = 7 * 86_400_000;
const WRITE_EVERY_MS = 15_000;
/** Kinbot's own last messages kept (sealed) across a restart: the phone may ask for one again. */
const SENT_KEEP = 50;

type Stored = {
  version: 1;
  owner: ChannelOwner | null;
  /** When the number was linked: what WhatsApp hands over from before is history, never a request. */
  linkedAt: string | null;
  /** When the owner read the ban risk and chose to connect. */
  riskAcceptedAt: string | null;
  /** The link ended on WhatsApp's side (unlinked on the phone, refused, replaced): the card says so until a new QR. */
  dropped: { reason: WaDropReason; at: string } | null;
  needsYou: boolean;
  voice: boolean;
  answers: string | null;
  sealed: VaultEnvelope | null;
  /**
   * A link was let go without reaching WhatsApp (it wasn't connected), so the phone may still list Kinbot under Linked
   * devices: the card asks the owner to remove it there. Cleared by the next link.
   */
  unlinkOnPhone?: true;
};
const EMPTY: Stored = {
  version: 1,
  owner: null,
  linkedAt: null,
  riskAcceptedAt: null,
  dropped: null,
  needsYou: false,
  voice: true,
  answers: null,
  sealed: null,
};

type Secret = {
  session: string | null;
  media: Record<string, { ref: WaMediaRef; at: string }>;
  sent: [string, string][];
};
const NO_SECRET: Secret = { session: null, media: {}, sent: [] };

export type WhatsAppSaved = {
  /** A session is saved (a number is linked, or a QR is being scanned). */
  session: boolean;
  owner: { name: string; number: string; pairedAt: string } | null;
  linkedAt: string | null;
  dropped: { reason: WaDropReason; at: string } | null;
  needsYou: boolean;
  voice: boolean;
  answers: string | null;
  /** The seal is there but won't open (Kinbot moved to another computer without its vault key). */
  unreadable?: true;
  /** The phone may still list Kinbot under Linked devices: remove it there. */
  unlinkOnPhone?: true;
};

const str = (value: unknown) => (typeof value === "string" ? value : null);
const REASONS = new Set<WaDropReason>(["logged-out", "refused", "replaced", "expired", "bad-session"]);
/** `5511987654321@s.whatsapp.net` → `+55 11 98765-4321`-ish: the number the owner knows, never the id's other parts. */
export const numberOf = (jid: string) => {
  const digits = jid.split("@")[0]!.split(":")[0]!.replace(/\D/gu, "");
  return digits ? `+${digits}` : "";
};

export function createWhatsAppConfig({
  file,
  keyFile,
  beforeWrite,
  now = () => new Date(),
  warn = console.warn,
  writeEveryMs = WRITE_EVERY_MS,
}: {
  file: string;
  keyFile: string;
  beforeWrite?: () => void;
  now?: () => Date;
  warn?: (message: string) => void;
  writeEveryMs?: number;
}) {
  let cache: Stored | undefined;
  /** The sealed part, open in memory; it is what the next write seals. */
  let secret: Secret | undefined;
  let unreadable = false;
  let dirty = false;
  /** Makes the session's text: called only when the sealed part is written. */
  let pendingSession: (() => string) | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let queue: Promise<unknown> = Promise.resolve();
  const serial = <T,>(task: () => Promise<T>) => {
    const next = queue.then(task, task);
    queue = next.catch(() => {});
    return next;
  };

  function read(): Stored {
    if (cache) return cache;
    try {
      const body = readPrivate(file);
      if (body === null) return (cache = structuredClone(EMPTY));
      const raw = JSON.parse(body) as Partial<Stored>;
      const owner =
        raw.owner && str(raw.owner.id) && str(raw.owner.pairedAt)
          ? { id: raw.owner.id, name: str(raw.owner.name) ?? "", pairedAt: raw.owner.pairedAt }
          : null;
      const dropped =
        raw.dropped && REASONS.has(raw.dropped.reason) && str(raw.dropped.at)
          ? { reason: raw.dropped.reason, at: raw.dropped.at }
          : null;
      cache = {
        version: 1,
        owner,
        linkedAt: str(raw.linkedAt),
        riskAcceptedAt: str(raw.riskAcceptedAt),
        dropped,
        needsYou: raw.needsYou === true,
        voice: raw.voice !== false,
        answers: str(raw.answers),
        sealed: raw.sealed ?? null,
        ...(raw.unlinkOnPhone === true ? { unlinkOnPhone: true as const } : {}),
      };
    } catch {
      warn("WhatsApp: the saved setup couldn't be read, so it is ignored.");
      cache = structuredClone(EMPTY);
    }
    return cache;
  }

  /** The sealed part, opened once; a seal that won't open is left on disk untouched and reads as empty. */
  async function open(): Promise<Secret> {
    if (secret) return secret;
    const stored = read();
    unreadable = false;
    if (!stored.sealed) return (secret = structuredClone(NO_SECRET));
    try {
      const opened = decrypt(await loadOrCreateKey(keyFile, { create: false }), stored.sealed) as unknown as Secret;
      if (secret) return secret; // a new link made while the key was read: what this read found is the old one (#387)
      secret = {
        session: typeof opened.session === "string" ? opened.session : null,
        media: opened.media && typeof opened.media === "object" ? opened.media : {},
        sent: Array.isArray(opened.sent)
          ? opened.sent.filter(
              (one): one is [string, string] =>
                Array.isArray(one) && typeof one[0] === "string" && typeof one[1] === "string",
            )
          : [],
      };
    } catch {
      if (secret) return secret;
      unreadable = true;
      secret = structuredClone(NO_SECRET);
    }
    return secret;
  }

  /** The session's text, made now from what the library holds. */
  function settle() {
    if (!pendingSession || !secret) return;
    secret.session = pendingSession();
    pendingSession = null;
  }

  async function write(next: Stored, sealed: Secret | null) {
    beforeWrite?.();
    const cutoff = now().getTime() - MEDIA_KEEP_MS;
    if (sealed) {
      if (sealed === secret) settle();
      for (const [id, entry] of Object.entries(sealed.media))
        if (Date.parse(entry.at) < cutoff) delete sealed.media[id];
      if (sealed.sent.length > SENT_KEEP) sealed.sent.splice(0, sealed.sent.length - SENT_KEEP);
    }
    const envelope =
      sealed && (sealed.session || Object.keys(sealed.media).length || sealed.sent.length)
        ? encrypt(await loadOrCreateKey(keyFile), sealed)
        : sealed
          ? null
          : next.sealed;
    const body = { ...next, sealed: envelope };
    await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    await replaceFile(file, JSON.stringify(body, null, 2) + "\n", 0o600);
    cache = body;
  }

  /** Writes what changed in the sealed part, at most once every `writeEveryMs` (`soon`: at the next turn). */
  function later(soon = false) {
    dirty = true;
    if (timer && !soon) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(
      () => {
        timer = null;
        void flush().catch((error) => warn(`WhatsApp: the session couldn't be saved (${(error as Error).message}).`));
      },
      soon ? 0 : writeEveryMs,
    );
    timer.unref?.();
  }
  const dropPending = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    dirty = false;
    pendingSession = null;
  };

  /** Every pending write, done now. */
  function flush() {
    if (timer) clearTimeout(timer);
    timer = null;
    return serial(async () => {
      if (!dirty || !secret || unreadable) return;
      dirty = false;
      await write(read(), secret);
    });
  }

  const update = (change: (stored: Stored) => Stored) =>
    serial(async () => {
      await write(change(read()), dirty && secret && !unreadable ? ((dirty = false), secret) : null);
    });

  return {
    /** Opens the sealed part; call once before the adapter starts (its reads below are synchronous). */
    load: () => queue.then(open, open),
    async view(): Promise<WhatsAppSaved> {
      const stored = read();
      const opened = await open();
      return {
        session: !!opened.session,
        owner: stored.owner
          ? { name: stored.owner.name, number: numberOf(stored.owner.id), pairedAt: stored.owner.pairedAt }
          : null,
        linkedAt: stored.linkedAt,
        dropped: stored.dropped,
        needsYou: stored.needsYou,
        voice: stored.voice,
        answers: stored.answers,
        ...(unreadable ? { unreadable: true as const } : {}),
        ...(stored.unlinkOnPhone ? { unlinkOnPhone: true as const } : {}),
      };
    },
    owner: (): ChannelOwner | null => read().owner,
    needsYou: () => read().needsYou,
    voice: () => read().voice,
    answers: () => read().answers,
    dropped: () => read().dropped,
    linkedAt: () => read().linkedAt,
    hasSession: () => !!secret?.session || !!pendingSession,
    /** The adapter's vault (synchronous: `load` opened it first). */
    vault: {
      session: () => (settle(), secret?.session ?? null),
      saveSession(session: () => string, options?: { now?: boolean }) {
        if (unreadable) return;
        secret ??= structuredClone(NO_SECRET);
        pendingSession = session;
        later(options?.now === true);
      },
      sent: () => [...(secret?.sent ?? [])],
      saveSent(id: string, text: string) {
        if (unreadable) return;
        secret ??= structuredClone(NO_SECRET);
        secret.sent.push([id, text]);
        if (secret.sent.length > SENT_KEEP * 2) secret.sent.splice(0, secret.sent.length - SENT_KEEP);
        later();
      },
      media: (id: string) => secret?.media[id]?.ref ?? null,
      saveMedia(id: string, ref: WaMediaRef) {
        if (unreadable) return;
        secret ??= structuredClone(NO_SECRET);
        secret.media[id] = { ref, at: now().toISOString() };
        later();
      },
      linkedAt: () => read().linkedAt,
    },
    flush,
    /** A new link: the owner read the risk; any old session, owner and drop are gone. */
    startLinking: ({ unlinkOnPhone = false }: { unlinkOnPhone?: boolean } = {}) =>
      serial(async () => {
        dropPending();
        unreadable = false;
        secret = structuredClone(NO_SECRET);
        const { unlinkOnPhone: before, ...stored } = read();
        await write(
          {
            ...stored,
            owner: null,
            linkedAt: null,
            dropped: null,
            riskAcceptedAt: now().toISOString(),
            ...(unlinkOnPhone || before ? { unlinkOnPhone: true as const } : {}),
          },
          secret,
        );
      }),
    /** The number that scanned the QR is the owner from now on. */
    bindOwner: (id: string, name: string) =>
      update(({ unlinkOnPhone: _seen, ...stored }) => ({
        ...stored,
        owner: { id, name, pairedAt: stored.owner?.id === id ? stored.owner.pairedAt : now().toISOString() },
        linkedAt: stored.linkedAt ?? now().toISOString(),
        dropped: null,
      })),
    /** WhatsApp ended the link: the session can't be used again, so it goes; the card says why. */
    drop: (reason: WaDropReason) =>
      serial(async () => {
        dropPending();
        secret = structuredClone(NO_SECRET);
        const stored = read();
        // A broken session (500, 411) or one another program took over leaves the device listed on the phone.
        await write(
          {
            ...stored,
            dropped: { reason, at: now().toISOString() },
            ...(reason === "bad-session" || reason === "replaced" ? { unlinkOnPhone: true as const } : {}),
          },
          secret,
        );
      }),
    setNeedsYou: (on: boolean) => update((stored) => ({ ...stored, needsYou: on })),
    setVoice: (on: boolean) => update((stored) => ({ ...stored, voice: on })),
    setAnswers: (slug: string | null) => update((stored) => ({ ...stored, answers: slug })),
    /** Forgets everything; `unlinkOnPhone`: the phone wasn't reached, so only that note stays, for the card. */
    disconnect: ({ unlinkOnPhone = false }: { unlinkOnPhone?: boolean } = {}) =>
      serial(async () => {
        dropPending();
        beforeWrite?.();
        const note = unlinkOnPhone || read().unlinkOnPhone === true;
        await fs.rm(file, { force: true });
        cache = structuredClone(EMPTY);
        secret = structuredClone(NO_SECRET);
        unreadable = false;
        if (note) await write({ ...structuredClone(EMPTY), unlinkOnPhone: true }, null);
      }),
    /**
     * As the Telegram setup's: the key replacement runs `work` between writes. What is pending is written first, so the
     * file it re-seals is current; after it, the file is read again, and the open part in memory (the same words, now
     * under the new key) is what the next write seals.
     */
    exclusive<T>(work: () => Promise<T>): Promise<T> {
      if (timer) clearTimeout(timer);
      timer = null;
      return serial(async () => {
        if ((dirty || pendingSession) && secret && !unreadable) {
          dirty = false;
          await write(read(), secret);
        }
        try {
          return await work();
        } finally {
          cache = undefined;
          if (unreadable) secret = undefined;
        }
      });
    },
    /** Forgets what was read: the file may have changed under it (a restore). */
    reload() {
      cache = undefined;
      secret = undefined;
      pendingSession = null;
    },
  };
}

export type WhatsAppConfig = ReturnType<typeof createWhatsAppConfig>;
