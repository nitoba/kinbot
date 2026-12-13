// (#74) What the chat channels keep so nothing is lost while Kinbot, T3 or the network is away: every message a channel
// received (the inbox) and every message Kinbot means to send (the outbox), in Kinbot's own SQLite database. A message is
// written here before the channel is told it was received (Telegram's `offset`), so a stop in between gets it again and
// the unique key drops the copy. Also: which bot each chat talks to, which bot wrote each message sent (a reply to it
// continues that bot's chat), the buttons sent and the one-time links. Tokens are kept only as hashes.
//
// The database is in `.botapp`, which an isolated bot reads as empty (docs/design/ISOLATION.md). Nothing secret is here:
// the channel's token and who the owner is live in the keys' folder (`channel-config.mts`).
import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

export type ChannelId = "telegram" | "whatsapp";

export type InboxState = "new" | "dispatched" | "done" | "ignored" | "failed";
export type InboxRow = {
  id: number;
  channel: ChannelId;
  externalId: string;
  chatId: string;
  senderId: string;
  receivedAt: string;
  sentAt: string;
  data: string;
  state: InboxState;
  attempts: number;
  nextAt: string;
  botSlug: string | null;
  threadId: string | null;
  messageId: string | null;
  dispatchedAt: string | null;
  /** What was already said about this message (a request announced, a late or stuck note), so nothing is said twice. */
  notes: string[];
};

export type OutboxRow = {
  id: number;
  channel: ChannelId;
  chatId: string;
  data: string;
  state: "pending" | "sent" | "failed";
  attempts: number;
  nextAt: string;
  createdAt: string;
  botSlug: string | null;
};

export const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

const inboxRow = (row: Record<string, unknown> | undefined): InboxRow | null =>
  row
    ? {
        id: Number(row.id),
        channel: row.channel as ChannelId,
        externalId: String(row.external_id),
        chatId: String(row.chat_id),
        senderId: String(row.sender_id),
        receivedAt: String(row.received_at),
        sentAt: String(row.sent_at),
        data: String(row.data),
        state: row.state as InboxState,
        attempts: Number(row.attempts),
        nextAt: String(row.next_at),
        botSlug: (row.bot_slug as string | null) ?? null,
        threadId: (row.thread_id as string | null) ?? null,
        messageId: (row.message_id as string | null) ?? null,
        dispatchedAt: (row.dispatched_at as string | null) ?? null,
        notes: (() => {
          try {
            const value = JSON.parse(String(row.notes ?? "[]"));
            return Array.isArray(value) ? value.map(String) : [];
          } catch {
            return [];
          }
        })(),
      }
    : null;
const outboxRow = (row: Record<string, unknown>): OutboxRow => ({
  id: Number(row.id),
  channel: row.channel as ChannelId,
  chatId: String(row.chat_id),
  data: String(row.data),
  state: row.state as OutboxRow["state"],
  attempts: Number(row.attempts),
  nextAt: String(row.next_at),
  createdAt: String(row.created_at),
  botSlug: (row.bot_slug as string | null) ?? null,
});

/** (#316) A Needs you notice held back by the quiet hours. */
export type HeldRow = {
  channel: ChannelId;
  tag: string;
  botSlug: string | null;
  title: string;
  body: string;
  url: string;
  expiresAt: number | null;
  heldAt: string;
};

export function createChannelStore(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS channel_inbox (
      id INTEGER PRIMARY KEY,
      channel TEXT NOT NULL,
      external_id TEXT NOT NULL,
      chat_id TEXT NOT NULL,
      sender_id TEXT NOT NULL,
      received_at TEXT NOT NULL,
      sent_at TEXT NOT NULL,
      data TEXT NOT NULL,
      state TEXT NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      next_at TEXT NOT NULL,
      bot_slug TEXT,
      thread_id TEXT,
      message_id TEXT,
      dispatched_at TEXT,
      notes TEXT NOT NULL DEFAULT '[]',
      UNIQUE (channel, external_id)
    );
    CREATE INDEX IF NOT EXISTS idx_channel_inbox_state ON channel_inbox (state, next_at);
    CREATE TABLE IF NOT EXISTS channel_outbox (
      id INTEGER PRIMARY KEY,
      channel TEXT NOT NULL,
      chat_id TEXT NOT NULL,
      data TEXT NOT NULL,
      state TEXT NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      next_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      bot_slug TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_channel_outbox_state ON channel_outbox (state, next_at);
    CREATE TABLE IF NOT EXISTS channel_held (
      channel TEXT NOT NULL,
      tag TEXT NOT NULL,
      bot_slug TEXT,
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      url TEXT NOT NULL,
      expires_at INTEGER,
      held_at TEXT NOT NULL,
      PRIMARY KEY (channel, tag)
    );
    CREATE TABLE IF NOT EXISTS channel_chats (
      channel TEXT NOT NULL,
      chat_id TEXT NOT NULL,
      bot_slug TEXT NOT NULL,
      PRIMARY KEY (channel, chat_id)
    );
    CREATE TABLE IF NOT EXISTS channel_sent (
      channel TEXT NOT NULL,
      chat_id TEXT NOT NULL,
      external_id TEXT NOT NULL,
      bot_slug TEXT NOT NULL,
      at TEXT NOT NULL,
      PRIMARY KEY (channel, chat_id, external_id)
    );
    CREATE TABLE IF NOT EXISTS channel_buttons (
      token TEXT PRIMARY KEY,
      channel TEXT NOT NULL,
      chat_id TEXT NOT NULL,
      data TEXT NOT NULL,
      created_at TEXT NOT NULL,
      used_at TEXT
    );
    CREATE TABLE IF NOT EXISTS channel_links (
      token_hash TEXT PRIMARY KEY,
      target TEXT NOT NULL,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      used_at TEXT
    );
    CREATE TABLE IF NOT EXISTS channel_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
  `);

  const insertInbox = db.prepare(
    `INSERT OR IGNORE INTO channel_inbox (channel, external_id, chat_id, sender_id, received_at, sent_at, data, state, next_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'new', ?)`,
  );

  return {
    /** Keeps a received message. False when it was already kept (the channel sent it again after a restart). */
    receive(input: {
      channel: ChannelId;
      externalId: string;
      chatId: string;
      senderId: string;
      sentAt: string;
      data: string;
      now: string;
    }): boolean {
      const result = insertInbox.run(
        input.channel,
        input.externalId,
        input.chatId,
        input.senderId,
        input.now,
        input.sentAt,
        input.data,
        input.now,
      );
      return Number(result.changes) > 0;
    },
    /** The oldest message of each chat that is due: one at a time per chat, so a chat's messages keep their order. */
    dueInbox(now: string, limit = 20): InboxRow[] {
      const rows = db
        .prepare(
          `SELECT * FROM channel_inbox i WHERE state = 'new' AND id = (
             SELECT MIN(id) FROM channel_inbox j WHERE j.state = 'new' AND j.channel = i.channel AND j.chat_id = i.chat_id
           ) AND next_at <= ? ORDER BY id LIMIT ?`,
        )
        .all(now, limit) as Record<string, unknown>[];
      return rows.map((row) => inboxRow(row)!);
    },
    dispatched(): InboxRow[] {
      return (
        db.prepare(`SELECT * FROM channel_inbox WHERE state = 'dispatched' ORDER BY id`).all() as Record<
          string,
          unknown
        >[]
      ).map((row) => inboxRow(row)!);
    },
    inbox(id: number): InboxRow | null {
      return inboxRow(db.prepare(`SELECT * FROM channel_inbox WHERE id = ?`).get(id) as Record<string, unknown>);
    },
    markInbox(
      id: number,
      patch: Partial<
        Pick<
          InboxRow,
          "state" | "attempts" | "nextAt" | "botSlug" | "threadId" | "messageId" | "dispatchedAt" | "notes" | "data"
        >
      >,
    ) {
      const columns: Record<string, string> = {
        data: "data",
        state: "state",
        attempts: "attempts",
        nextAt: "next_at",
        botSlug: "bot_slug",
        threadId: "thread_id",
        messageId: "message_id",
        dispatchedAt: "dispatched_at",
        notes: "notes",
      };
      const keys = Object.keys(patch).filter((key) => key in columns) as (keyof typeof patch)[];
      if (!keys.length) return;
      const values = keys.map((key) => (key === "notes" ? JSON.stringify(patch.notes) : (patch[key] as never)));
      db.prepare(`UPDATE channel_inbox SET ${keys.map((key) => `${columns[key]} = ?`).join(", ")} WHERE id = ?`).run(
        ...values,
        id,
      );
    },
    counts(channel: ChannelId) {
      const rows = db
        .prepare(`SELECT state, COUNT(*) AS n FROM channel_inbox WHERE channel = ? GROUP BY state`)
        .all(channel) as { state: string; n: number }[];
      const out = db
        .prepare(`SELECT COUNT(*) AS n FROM channel_outbox WHERE channel = ? AND state = 'pending'`)
        .get(channel) as { n: number };
      return {
        waiting: rows.find((row) => row.state === "new")?.n ?? 0,
        working: rows.find((row) => row.state === "dispatched")?.n ?? 0,
        toSend: out.n,
      };
    },

    queue(input: { channel: ChannelId; chatId: string; data: string; botSlug?: string | null; now: string }) {
      db.prepare(
        `INSERT INTO channel_outbox (channel, chat_id, data, state, next_at, created_at, bot_slug) VALUES (?, ?, ?, 'pending', ?, ?, ?)`,
      ).run(input.channel, input.chatId, input.data, input.now, input.now, input.botSlug ?? null);
    },
    /** The oldest pending message of each chat that is due, in order. */
    dueOutbox(now: string, limit = 20): OutboxRow[] {
      return (
        db
          .prepare(
            `SELECT * FROM channel_outbox o WHERE state = 'pending' AND id = (
               SELECT MIN(id) FROM channel_outbox p WHERE p.state = 'pending' AND p.channel = o.channel AND p.chat_id = o.chat_id
             ) AND next_at <= ? ORDER BY id LIMIT ?`,
          )
          .all(now, limit) as Record<string, unknown>[]
      ).map(outboxRow);
    },
    /** A pending message's text replaced (the next piece of it, or the same cut again), due at `nextAt`. */
    rewriteOutbox(id: number, data: string, nextAt: string) {
      db.prepare(`UPDATE channel_outbox SET data = ?, state = 'pending', next_at = ? WHERE id = ?`).run(
        data,
        nextAt,
        id,
      );
    },
    markOutbox(id: number, state: OutboxRow["state"], attempts: number, nextAt: string) {
      db.prepare(`UPDATE channel_outbox SET state = ?, attempts = ?, next_at = ? WHERE id = ?`).run(
        state,
        attempts,
        nextAt,
        id,
      );
    },

    chatBot(channel: ChannelId, chatId: string): string | null {
      const row = db
        .prepare(`SELECT bot_slug FROM channel_chats WHERE channel = ? AND chat_id = ?`)
        .get(channel, chatId) as { bot_slug: string } | undefined;
      return row?.bot_slug ?? null;
    },
    setChatBot(channel: ChannelId, chatId: string, slug: string) {
      db.prepare(
        `INSERT INTO channel_chats (channel, chat_id, bot_slug) VALUES (?, ?, ?)
         ON CONFLICT (channel, chat_id) DO UPDATE SET bot_slug = excluded.bot_slug`,
      ).run(channel, chatId, slug);
    },
    sent(channel: ChannelId, chatId: string, externalId: string, slug: string, now: string) {
      db.prepare(
        `INSERT OR REPLACE INTO channel_sent (channel, chat_id, external_id, bot_slug, at) VALUES (?, ?, ?, ?, ?)`,
      ).run(channel, chatId, externalId, slug, now);
    },
    sentBy(channel: ChannelId, chatId: string, externalId: string): string | null {
      const row = db
        .prepare(`SELECT bot_slug FROM channel_sent WHERE channel = ? AND chat_id = ? AND external_id = ?`)
        .get(channel, chatId, externalId) as { bot_slug: string } | undefined;
      return row?.bot_slug ?? null;
    },

    addButton(token: string, channel: ChannelId, chatId: string, data: string, now: string) {
      db.prepare(`INSERT INTO channel_buttons (token, channel, chat_id, data, created_at) VALUES (?, ?, ?, ?, ?)`).run(
        token,
        channel,
        chatId,
        data,
        now,
      );
    },
    /** A button's action, once: a second press of the same button finds it used. */
    useButton(token: string, channel: ChannelId, chatId: string, now: string): string | null {
      const row = db
        .prepare(`SELECT data FROM channel_buttons WHERE token = ? AND channel = ? AND chat_id = ? AND used_at IS NULL`)
        .get(token, channel, chatId) as { data: string } | undefined;
      if (!row) return null;
      db.prepare(`UPDATE channel_buttons SET used_at = ? WHERE token = ?`).run(now, token);
      return row.data;
    },
    /** The newest unused buttons in a chat, for a channel that takes the answer as a number (no buttons of its own). */
    lastButtons(channel: ChannelId, chatId: string): { token: string; data: string }[] {
      const newest = db
        .prepare(
          `SELECT created_at FROM channel_buttons WHERE channel = ? AND chat_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1`,
        )
        .get(channel, chatId) as { created_at: string } | undefined;
      if (!newest) return [];
      return db
        .prepare(
          `SELECT token, data FROM channel_buttons WHERE channel = ? AND chat_id = ? AND created_at = ? AND used_at IS NULL ORDER BY rowid`,
        )
        .all(channel, chatId, newest.created_at) as { token: string; data: string }[];
    },

    addLink(token: string, target: string, now: string, expiresAt: string) {
      db.prepare(`INSERT INTO channel_links (token_hash, target, created_at, expires_at) VALUES (?, ?, ?, ?)`).run(
        hashToken(token),
        target,
        now,
        expiresAt,
      );
    },
    /** Where a one-time link goes, once and before it expires; null after. */
    useLink(token: string, now: string): string | null {
      const hash = hashToken(token);
      const row = db
        .prepare(`SELECT target, expires_at FROM channel_links WHERE token_hash = ? AND used_at IS NULL`)
        .get(hash) as { target: string; expires_at: string } | undefined;
      if (!row || row.expires_at <= now) return null;
      const taken = db
        .prepare(`UPDATE channel_links SET used_at = ? WHERE token_hash = ? AND used_at IS NULL`)
        .run(now, hash);
      return Number(taken.changes) > 0 ? row.target : null;
    },

    meta(key: string): string | null {
      const row = db.prepare(`SELECT value FROM channel_meta WHERE key = ?`).get(key) as { value: string } | undefined;
      return row?.value ?? null;
    },
    setMeta(key: string, value: string) {
      db.prepare(
        `INSERT INTO channel_meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
      ).run(key, value);
    },

    /** (#316) A Needs you notice kept for the end of the quiet hours; the same request again replaces it. */
    hold(input: {
      channel: ChannelId;
      tag: string;
      botSlug?: string | null;
      title: string;
      body: string;
      url: string;
      expiresAt?: number | null;
      now: string;
    }) {
      db.prepare(
        `INSERT OR REPLACE INTO channel_held (channel, tag, bot_slug, title, body, url, expires_at, held_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        input.channel,
        input.tag,
        input.botSlug ?? null,
        input.title,
        input.body,
        input.url,
        input.expiresAt ?? null,
        input.now,
      );
    },
    held(): HeldRow[] {
      return (db.prepare(`SELECT * FROM channel_held ORDER BY held_at, tag`).all() as Record<string, unknown>[]).map(
        (row) => ({
          channel: row.channel as ChannelId,
          tag: String(row.tag),
          botSlug: (row.bot_slug as string | null) ?? null,
          title: String(row.title),
          body: String(row.body),
          url: String(row.url),
          expiresAt: row.expires_at === null ? null : Number(row.expires_at),
          heldAt: String(row.held_at),
        }),
      );
    },
    /** A held notice goes (it went out in a summary, or the request was answered): one channel's, or every channel's. */
    unhold(tag: string, channel?: ChannelId) {
      if (channel) db.prepare(`DELETE FROM channel_held WHERE tag = ? AND channel = ?`).run(tag, channel);
      else db.prepare(`DELETE FROM channel_held WHERE tag = ?`).run(tag);
    },

    /** Drops what is old: handled messages after a week, used buttons and links after a day. */
    tidy(now: Date) {
      const week = new Date(now.getTime() - 7 * 86_400_000).toISOString();
      const day = new Date(now.getTime() - 86_400_000).toISOString();
      db.prepare(`DELETE FROM channel_inbox WHERE state IN ('done', 'ignored', 'failed') AND received_at < ?`).run(
        week,
      );
      db.prepare(`DELETE FROM channel_outbox WHERE state IN ('sent', 'failed') AND created_at < ?`).run(week);
      db.prepare(`DELETE FROM channel_sent WHERE at < ?`).run(new Date(now.getTime() - 30 * 86_400_000).toISOString());
      db.prepare(`DELETE FROM channel_buttons WHERE created_at < ?`).run(week);
      db.prepare(`DELETE FROM channel_links WHERE expires_at < ?`).run(day);
    },
    /** Forgets one channel's chats and messages (the owner disconnected it). */
    forget(channel: ChannelId) {
      for (const table of [
        "channel_inbox",
        "channel_outbox",
        "channel_chats",
        "channel_sent",
        "channel_buttons",
        "channel_held",
      ])
        db.prepare(`DELETE FROM ${table} WHERE channel = ?`).run(channel);
      db.prepare(`DELETE FROM channel_meta WHERE key LIKE ?`).run(`${channel}:%`);
    },
  };
}

export type ChannelStore = ReturnType<typeof createChannelStore>;
