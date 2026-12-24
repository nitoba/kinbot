// Web Push for the installed PWA: VAPID keys and browser subscriptions live in one JSON file,
// and the gateway watches T3's thread shell for finished or waiting Bots. A push only says which
// Bot and a short preview; the actual conversation stays in T3.
import { createHash, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { generateVAPIDKeys, sendNotification, WebPushError } from "web-push";
import type { Bot } from "./main-bot.mts";
import type { T3Client } from "./t3rpc.mts";
import { botIdentity } from "./bot-icons.mts";
import { markerOf } from "../shared/routine-run-state.mts"; // T3's own words for a slot it passed over
import { createMissedNotice } from "./routine-missed-notice.mts"; // a routine's missed run (#58)
import { effectiveAlerts, routineOwner, routinePlace, routineTag, type RoutineRecord } from "./routine-alerts.mts";
import { firstRead, readJson } from "./first-read.mts";
import { replaceFile } from "./safe-write.mts"; // Never through a link a bot put at a fixed name
import { isTaggedBotChat } from "../shared/bot-chat.mts"; // a bot's own chats notify like its main conversation
import { t3LinkNotice } from "./notices.mts"; // T3 lost and back
import { waitingBody } from "../shared/waiting-words.mts";
import { ownerLocale, tr } from "./owner-language.mts"; // the owner's language
import {
  silentBody,
  createBotNotices,
  failedTag,
  failureOver,
  finishedWithoutReply,
  justEnded,
} from "./never-silent.mts"; // Failed, silent and stuck turns (#57)
import {
  classifyPushError,
  createActivity,
  isDeviceKind,
  parseClientReport,
  type DeviceKind,
  type PushFailure,
} from "./push-quiet.mts"; // Quiet while a desktop is active, and why a send failed
import type { NotifyTopic, NotifyVerdict } from "../shared/notify-rules.mts"; // #289
import { parseExpiry } from "../shared/approval-expiry.mts";
import { limitedRun, limitOf, limitPushLine, limitTitle, providerName } from "../shared/limit-alert.mts"; // (#291) the plan's limit

/** The server owner's devices, as before people. */
const MAX_SUBSCRIPTIONS = 20;
/** (stage 2.8) A person's own devices, and all people's together: no person fills the owner's room, nor every person's. */
const PERSON_SUBSCRIPTIONS = 5;
const PEOPLE_SUBSCRIPTIONS = 100;
/**
 * (stage 2.8) The push services a person's device may name. The gateway posts to a device's endpoint, so a person who could name
 * any https URL could make the server knock on any host it reaches (a blind request forgery). The owner's devices are as before.
 */
const PUSH_SERVICES = [
  /^fcm\.googleapis\.com$/u, // Chrome, Edge on Android, Opera, Samsung Internet
  /^android\.googleapis\.com$/u,
  /^(?:[a-z0-9-]+\.)*push\.services\.mozilla\.com$/u, // Firefox (autopush)
  /^(?:[a-z0-9-]+\.)*push\.apple\.com$/u, // Safari
  /^(?:[a-z0-9-]+\.)*notify\.windows\.com$/u, // Edge on Windows (WNS)
];
/** Whether an endpoint is one of the push services a person's device may use: https, the default port, a known host. */
export function knownPushService(endpoint: string): boolean {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  return (
    url.protocol === "https:" &&
    url.port === "" &&
    !url.username &&
    PUSH_SERVICES.some((host) => host.test(url.hostname))
  );
}
/** What a device's test tells whoever asked: a person gets the reason in words, never the push service's status code. */
export function testResultFor<T extends { failures?: PushFailure[] }>(
  result: T,
  as: PushWho,
): T | (Omit<T, "failures"> & { failures: Pick<PushFailure, "reason">[] }) {
  if (as === null || !result.failures) return result;
  return { ...result, failures: result.failures.map(({ reason }) => ({ reason })) };
}
/** The subscriptions that fit: the owner's first `MAX_SUBSCRIPTIONS`, each person's first few, all people's first hundred. */
function withinLimits(list: PushSubscriptionRecord[]): PushSubscriptionRecord[] {
  const perPerson = new Map<string, number>();
  let owner = 0;
  let people = 0;
  return list.filter((item) => {
    if (item.personId === undefined) return ++owner <= MAX_SUBSCRIPTIONS;
    const mine = (perPerson.get(item.personId) ?? 0) + 1;
    perPerson.set(item.personId, mine);
    return mine <= PERSON_SUBSCRIPTIONS && ++people <= PEOPLE_SUBSCRIPTIONS && knownPushService(item.endpoint);
  });
}
const MAX_ENDPOINT = 2_048;
// A device that is looking at a Bot says so every few seconds; the claim lapses on its own if the
// page goes away without saying goodbye.
const WATCHING_MS = 30_000;
// An https address on a real domain, not mailto:kinbot@localhost: Apple answers 403 BadJwtToken to a localhost contact,
// and a Kinbot on http://127.0.0.1 has no other (the Safari push on a Mac).
const FALLBACK_SUBJECT = "https://github.com/nitoba/kinbot";
// a push held back for an active desktop is never dropped. It goes out when no desktop is active any more, or after this long
// whatever the desktop is doing: the person may be sitting at a screen that is not showing it. Only a "resolved" cancels it.
const HOLD_MAX_MS = 10 * 60_000;
// More held pushes than this and the oldest is sent at once rather than lost.
const MAX_HELD = 100;
// After a restart the heartbeats have not arrived yet: wait this long before deciding that no desktop is active.
const RESTART_GRACE_MS = 20_000;

export type PushSubscriptionRecord = {
  endpoint: string;
  keys: { p256dh: string; auth: string };
  createdAt: string;
  /** What the page said it is (phone or desktop), kept so a restart does not forget which device is which. */
  kind?: DeviceKind;
  /**
   * (organizations stage 2.8) The person this device belongs to: the account that was signed in when it subscribed, set by the
   * gateway and never by the page. Absent: the server's owner (as every subscription was before people).
   */
  personId?: string;
};

/**
 * Who a push is for (stage 2.8): these people, and the server's owner unless `owner` is false. A push with no audience is the
 * server owner's alone: nothing a sender forgot to scope ever reaches a person.
 */
export type PushAudience = { people: ReadonlySet<string>; owner: boolean };
/** Who a registration or a question about one comes from: a person's id, or null for the server's owner. */
export type PushWho = string | null;
const ownerOf = (subscription: Pick<PushSubscriptionRecord, "personId">): PushWho => subscription.personId ?? null;
/** Whether a subscription's person hears a push for `audience`. */
export function hears(subscription: Pick<PushSubscriptionRecord, "personId">, audience?: PushAudience): boolean {
  if (subscription.personId === undefined) return audience?.owner ?? true;
  return audience?.people.has(subscription.personId) === true;
}

/** a push held for an active desktop, as it is written to disk so a restart still sends it. */
type HeldRecord = { payload: PushPayload; endpoints: string[]; until: number };

type PushState = {
  vapid: { publicKey: string; privateKey: string };
  subscriptions: PushSubscriptionRecord[];
  /** The app's own address, learned from the browser that subscribed. Signs pushes when nothing is configured. */
  origin?: string;
  /** What is held back for an active desktop and still waits for the person. */
  held?: HeldRecord[];
};

export type PushPayload = {
  title: string;
  body: string;
  tag: string;
  url: string;
  /** The Bot this push is about. A room push leaves it out and sets `room` instead. */
  bot?: string;
  /** The room this push is about. A room push is held back on the device looking at that room. */
  room?: string;
  /** The conversation this push is about, when it is not the Bot's chat. Presence is compared per thread. */
  thread?: string;
  /** The Bot's picture or drawn avatar, served by the gateway. */
  icon?: string;
  /** Android's monochrome status-bar icon: the Bot's silhouette, or Kinbot's for a photo. */
  badge?: string;
  /** Small data: copies of icon and badge, shown when the device can't fetch them (offline, signed out). */
  iconData?: string;
  badgeData?: string;
  /** When the event happened, for clients that show it. */
  timestamp?: number;
  /** "resolved" closes the notification with this tag instead of showing one (see quietClose). */
  kind?: "finished" | "waiting" | "failed" | "resolved";
  /** a notice about Kinbot itself (no Bot or room). A device that has the app in focus is not sent it: the app shows it. */
  unlessWatching?: true;
  /** (#289) What the notice is about, for the owner's choices; `topicOf` works it out when a sender leaves it out. */
  topic?: NotifyTopic;
  /** (#289) When the request it carries expires (epoch ms): one that expires before the quiet window ends still rings. */
  expiresAt?: number;
  /** (#289) Shown without sound (the owner's "Quiet" for this kind). Set by the store, never by a sender. */
  silent?: true;
};

/** (#289) A notice's topic: what the sender said, else what its kind means. */
export function topicOf(payload: Pick<PushPayload, "topic" | "kind">): NotifyTopic {
  if (payload.topic) return payload.topic;
  if (payload.kind === "waiting") return "request";
  if (payload.kind === "finished") return "finished";
  return "problem";
}

// What a presence report may name: a Bot reference as the page keeps it (a slug, or
// `archived:<thread id>`), a room id and a conversation. Anything else is a malformed report.
const BOT_VIEW = /^[A-Za-z0-9][A-Za-z0-9:_-]{0,199}$/;
const ROOM_VIEW = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const THREAD_VIEW = /^[A-Za-z0-9][A-Za-z0-9:_.%-]{0,299}$/;

/**
 * What a device says it is looking at, as one key: a room, a conversation, or the Bot's chat. null
 * means nothing (looked away); undefined means the report is malformed. All of it arrives from the
 * page, so it is untrusted text and is compared, never used as a path. A room wins over a thread,
 * and a thread over the Bot's chat: a notice about another conversation must still arrive while the
 * user reads the Bot's main one.
 */
function viewKey(bot: unknown, room: unknown, thread: unknown): string | null | undefined {
  const absent = (value: unknown) => value === undefined || value === null || value === "";
  if (!absent(room) && !(typeof room === "string" && ROOM_VIEW.test(room))) return undefined;
  if (!absent(bot) && !(typeof bot === "string" && BOT_VIEW.test(bot))) return undefined;
  if (!absent(thread) && !(typeof thread === "string" && THREAD_VIEW.test(thread))) return undefined;
  if (typeof room === "string" && room) return `room:${room}`;
  if (typeof thread === "string" && thread) return `thread:${thread}`;
  return typeof bot === "string" && bot ? `bot:${bot}` : null;
}

type VapidDetails = { subject: string; publicKey: string; privateKey: string };
type Sender = (
  subscription: PushSubscription,
  payload: string,
  options?: { TTL?: number; urgency?: string; vapidDetails?: VapidDetails; topic?: string },
) => Promise<unknown>;

function record(value: unknown): PushSubscriptionRecord | null {
  if (!value || typeof value !== "object") return null;
  const candidate = value as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } };
  if (typeof candidate.endpoint !== "string" || candidate.endpoint.length > MAX_ENDPOINT) return null;
  let url: URL;
  try {
    url = new URL(candidate.endpoint);
  } catch {
    return null;
  }
  // Web Push endpoints are HTTPS. Allow the localhost form only for a browser test server.
  if (url.protocol !== "https:" && !(url.protocol === "http:" && ["127.0.0.1", "localhost"].includes(url.hostname)))
    return null;
  if (typeof candidate.keys?.p256dh !== "string" || typeof candidate.keys?.auth !== "string") return null;
  if (
    candidate.keys.p256dh.length < 16 ||
    candidate.keys.p256dh.length > 512 ||
    candidate.keys.auth.length < 8 ||
    candidate.keys.auth.length > 256
  )
    return null;
  const kind = (value as { kind?: unknown }).kind;
  const personId = (value as { personId?: unknown }).personId;
  return {
    endpoint: candidate.endpoint,
    keys: { p256dh: candidate.keys.p256dh, auth: candidate.keys.auth },
    createdAt: "",
    ...(isDeviceKind(kind) ? { kind } : {}),
    ...(typeof personId === "string" && personId && personId.length <= 100 ? { personId } : {}),
  };
}

/**
 * A contact a push service will accept: a mailto: or https: address on a real domain. Apple answers
 * 403 BadJwtToken to localhost, .local and bare host names, so those are not usable.
 */
export function usableSubject(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim()) return null;
  const text = value.trim();
  let host: string;
  if (/^mailto:/iu.test(text)) {
    const address = text.slice("mailto:".length);
    if (/[\s<>]/u.test(address) || address.split("@").length !== 2) return null;
    host = address.split("@")[1]!.toLowerCase();
  } else {
    let url: URL;
    try {
      url = new URL(text);
    } catch {
      return null;
    }
    if (url.protocol !== "https:") return null;
    host = url.hostname.toLowerCase();
  }
  if (
    !host.includes(".") ||
    host === "localhost" ||
    host.endsWith(".local") ||
    host.endsWith(".localhost") ||
    /^[\d.]+$/u.test(host) ||
    host.includes(":")
  )
    return null;
  return /^mailto:/iu.test(text) ? text : new URL(text).origin;
}

/**
 * RFC 8030 Topic: while a device is offline, its push service keeps only the latest message with
 * this topic, so it wakes up with one notice instead of a burst. The notification tag is the same
 * identifier; a value that does not fit the 32-character base64url limit is hashed.
 */
// Push services take about 4 KB of payload; encryption adds about 100 bytes. The small embedded
// images go first when a message would not fit (the full-size URLs remain).
const MAX_PAYLOAD = 3_500;
const clipText = (text: string, length: number) =>
  [...text].length > length ? [...text].slice(0, length - 1).join("") + "…" : text;
export function fitPayload(payload: PushPayload): PushPayload {
  const fits = (candidate: PushPayload) => Buffer.byteLength(JSON.stringify(candidate)) <= MAX_PAYLOAD;
  // Text gives way first, so the Bot's face stays; then the embedded images; then the text again.
  let fitted = fits(payload)
    ? payload
    : { ...payload, title: clipText(payload.title, 80), body: clipText(payload.body, 80) };
  for (const field of ["iconData", "badgeData"] as const) {
    if (fits(fitted)) return fitted;
    const { [field]: _dropped, ...rest } = fitted;
    fitted = rest;
  }
  return fits(fitted) ? fitted : { ...fitted, title: clipText(fitted.title, 24), body: clipText(fitted.body, 24) };
}

export function pushTopic(tag: string): string {
  return /^[A-Za-z0-9_-]{1,32}$/.test(tag) ? tag : createHash("sha256").update(tag).digest("base64url").slice(0, 32);
}

/**
 * Whether this push service may get a "resolved" push. Safari revokes a subscription after a few
 * pushes that show nothing and ignores tags (a replacement would stack), so a Safari device keeps the
 * stale notice until the app opens and clears it.
 */
export function quietClose(endpoint: string): boolean {
  try {
    return !/(^|\.)push\.apple\.com$/u.test(new URL(endpoint).hostname);
  } catch {
    return false;
  }
}

/** Firefox spends a quota on a push that shows nothing, so there a resolution always leaves a quiet notice. */
function mustShow(endpoint: string): boolean {
  try {
    return /(^|\.)push\.services\.mozilla\.com$/u.test(new URL(endpoint).hostname);
  } catch {
    return false;
  }
}

/** VAPID keys and push subscriptions. The private key never leaves this file or the server. */
export function createPushStore({
  file,
  subject = process.env.VAPID_SUBJECT,
  appUrl = process.env.APP_URL,
  sender = sendNotification as unknown as Sender,
  generateKeys = generateVAPIDKeys,
  now = () => new Date(),
  beforeWrite,
  mask = (text) => text,
  policy,
}: {
  file: string;
  /**
   * (#289) The owner's quiet hours and choices per kind and per bot: whether a notice goes out, and with sound. A test, a
   * "resolved" and a held notice going out late are never asked. Without it everything rings, as before.
   */
  policy?: (payload: PushPayload) => NotifyVerdict | Promise<NotifyVerdict>;
  /** (#180) A notification's title and body leave the gateway masked (`createMasker().mask`), before they are cut to fit. */
  mask?: (text: string) => string;
  /** Runs before each write; the gateway refuses there to write into a keys' folder a bot swapped for a link. */
  beforeWrite?: () => void;
  /** VAPID_SUBJECT. Used as given when set; otherwise the app's own address signs the push. */
  subject?: string;
  appUrl?: string;
  sender?: Sender;
  generateKeys?: () => { publicKey: string; privateKey: string };
  now?: () => Date;
}) {
  let state: PushState | null = null;
  let writes = Promise.resolve();
  const watching = new Map<string, { view: string; until: number }>();
  // Who is active right now, and what was held back for them that still waits for the person.
  const activity = createActivity({ now: () => now().getTime() });
  const deferred = new Map<string, { payload: PushPayload; endpoints: Set<string>; until: number }>();
  /** Who got a push with this tag, so a "resolved" is not sent to a device that never had the notice it would close. Memory only: after a restart every device is sent it. */
  const delivered = new Map<string, Set<string>>();
  let flushTimer: ReturnType<typeof setTimeout> | null = null;
  let flushing: Promise<void> = Promise.resolve();
  /** After a restart no heartbeat has arrived yet, so nothing is released before this time except what has waited too long. */
  let settlingUntil = 0;

  const load = firstRead(() => state, readStore);
  async function readStore(): Promise<PushState> {
    const parsed = (await readJson(file)) as Partial<PushState> | null;
    const keys =
      parsed?.vapid && typeof parsed.vapid.publicKey === "string" && typeof parsed.vapid.privateKey === "string"
        ? parsed.vapid
        : generateKeys();
    const subscriptions = Array.isArray(parsed?.subscriptions)
      ? parsed.subscriptions
          .map(record)
          .filter((item): item is PushSubscriptionRecord => item !== null)
          .map((item) => ({ ...item, createdAt: item.createdAt || now().toISOString() }))
      : [];
    subscriptions.splice(0, subscriptions.length, ...withinLimits(subscriptions));
    const origin = usableSubject(parsed?.origin);
    for (const item of subscriptions) if (item.kind) activity.learn(item.endpoint, item.kind);
    // What was held when the gateway stopped is still waiting for the person.
    const known = new Set(subscriptions.map((item) => item.endpoint));
    for (const entry of Array.isArray(parsed?.held) ? parsed.held : []) {
      const payload = entry?.payload;
      if (
        !payload ||
        typeof payload.tag !== "string" ||
        typeof entry.until !== "number" ||
        !Array.isArray(entry.endpoints)
      )
        continue;
      const endpoints = entry.endpoints.filter(
        (endpoint): endpoint is string => typeof endpoint === "string" && known.has(endpoint),
      );
      if (endpoints.length) deferred.set(payload.tag, { payload, endpoints: new Set(endpoints), until: entry.until });
    }
    if (deferred.size > 0) settlingUntil = now().getTime() + RESTART_GRACE_MS;
    state = { vapid: keys, subscriptions, ...(origin ? { origin } : {}) };
    await save();
    return state;
  }

  function save(): Promise<void> {
    writes = writes
      .catch(() => {})
      .then(async () => {
        await fs.mkdir(path.dirname(file), { recursive: true });
        beforeWrite?.();
        if (state)
          state.held = [...deferred.values()].map((entry) => ({
            payload: entry.payload,
            endpoints: [...entry.endpoints],
            until: entry.until,
          }));
        await replaceFile(file, `${JSON.stringify(state, null, 2)}\n`, 0o600);
      });
    return writes;
  }

  const store = {
    async publicKey(): Promise<string> {
      return (await load()).vapid.publicKey;
    },

    /** How many browsers/devices have a subscription: all of them, or (`as` given) those of that person (null: the server's owner). */
    async devices(as?: PushWho): Promise<number> {
      return (await load()).subscriptions.filter((item) => as === undefined || ownerOf(item) === as).length;
    },

    /** (#288) The server owner's subscriptions whose page said it is a phone: the first run's phone step tests these. */
    async phoneEndpoints(): Promise<string[]> {
      return (await load()).subscriptions
        .filter((item) => ownerOf(item) === null && (item.kind ?? activity.kindOf(item.endpoint)) === "phone")
        .map((item) => item.endpoint);
    },

    /** Whether this exact endpoint is subscribed here (a refused registration is not), as `as` when that is given. */
    async has(endpoint: unknown, as?: PushWho): Promise<boolean> {
      return (
        typeof endpoint === "string" &&
        (await load()).subscriptions.some(
          (subscription) => subscription.endpoint === endpoint && (as === undefined || ownerOf(subscription) === as),
        )
      );
    },

    /**
     * `replaces`: the worker renewing a rotated subscription. The check and the swap happen in one
     * step: if that endpoint is gone (the device turned push off), the renewal is refused.
     */
    async subscribe(
      value: unknown,
      origin?: unknown,
      replaces?: string,
      device?: unknown,
      /** (stage 2.8) Whose device this is, from the session: a person's id, or null for the server's owner. Never from the page. */
      as: PushWho = null,
    ): Promise<{ ok: true; subscriptions: number } | { ok: false; message: string; off?: true }> {
      const parsed = record(value);
      if (!parsed) return { ok: false, message: tr("push.err.subscription") };
      const { personId: _fromPage, ...bare } = parsed; // what the page said it is, never whose it is
      const item: PushSubscriptionRecord = { ...bare, ...(as !== null ? { personId: as } : {}) };
      // A person's device is one a known push service gave: the gateway never posts anywhere else for them.
      if (as !== null && !knownPushService(item.endpoint)) return { ok: false, message: tr("push.err.service") };
      const current = await load();
      // A device that is somebody else's stays theirs: naming its endpoint never moves it (and its pushes) to you.
      if (
        current.subscriptions.some(
          (subscription) => subscription.endpoint === item.endpoint && ownerOf(subscription) !== as,
        )
      )
        return { ok: false, message: tr("push.err.taken") };
      // The one a worker renews is the person's own: nobody turns off, or takes over, another person's device by naming it.
      if (
        replaces !== undefined &&
        !current.subscriptions.some(
          (subscription) => subscription.endpoint === replaces && ownerOf(subscription) === as,
        )
      ) {
        return { ok: false, message: tr("push.err.off"), off: true };
      }
      const from = usableSubject(origin);
      if (from) current.origin = from;
      const others = current.subscriptions.filter(
        (subscription) => subscription.endpoint !== item.endpoint && subscription.endpoint !== replaces,
      );
      const mine = others.filter((subscription) => ownerOf(subscription) === as).length;
      if (as === null ? mine >= MAX_SUBSCRIPTIONS : mine >= PERSON_SUBSCRIPTIONS)
        return {
          ok: false,
          message: tr(as === null ? "push.err.max" : "push.err.maxMine", { max: PERSON_SUBSCRIPTIONS }),
        };
      if (
        as !== null &&
        others.filter((subscription) => subscription.personId !== undefined).length >= PEOPLE_SUBSCRIPTIONS
      )
        return { ok: false, message: tr("push.err.max") };
      if (replaces !== undefined && replaces !== item.endpoint) {
        watching.delete(replaces);
        activity.forget(replaces);
      }
      if (isDeviceKind(device)) activity.learn(item.endpoint, device); // What kind of device this subscription is
      current.subscriptions = [
        ...others,
        {
          ...item,
          createdAt: now().toISOString(),
          ...(isDeviceKind(device)
            ? { kind: device }
            : activity.kindOf(item.endpoint)
              ? { kind: activity.kindOf(item.endpoint)! }
              : {}),
        },
      ];
      await save();
      return { ok: true, subscriptions: current.subscriptions.length };
    },

    /** `as` given: only that person's (null: the server owner's) device goes; the gateway's own cleanup gives none. */
    async unsubscribe(endpoint: unknown, as?: PushWho): Promise<{ ok: true; subscriptions: number }> {
      const current = await load();
      if (typeof endpoint === "string") {
        const mine = (subscription: PushSubscriptionRecord) => as === undefined || ownerOf(subscription) === as;
        if (!current.subscriptions.some((subscription) => subscription.endpoint === endpoint && mine(subscription)))
          return { ok: true, subscriptions: current.subscriptions.length };
        current.subscriptions = current.subscriptions.filter((subscription) => subscription.endpoint !== endpoint);
        watching.delete(endpoint);
        activity.forget(endpoint);
        for (const entry of deferred.values()) entry.endpoints.delete(endpoint);
        for (const got of delivered.values()) got.delete(endpoint);
      }
      await save();
      return { ok: true, subscriptions: current.subscriptions.length };
    },

    /** (stage 2.8) A person who lost their last organization (or was removed): every device of theirs stops hearing. */
    async forgetPerson(personId: string): Promise<number> {
      const current = await load();
      const gone = current.subscriptions.filter((subscription) => subscription.personId === personId);
      for (const { endpoint } of gone) await store.unsubscribe(endpoint);
      return gone.length;
    },

    /**
     * A device says which room, conversation or Bot's chat it has open and in focus, or nothing
     * when it looks away. A push about that same thing is not sent to that device: the browser
     * must show every push it receives (Safari drops a subscription after three it didn't show),
     * so what is already on screen isn't sent. A room wins over a thread, and a thread over the Bot.
     */
    async presence(
      endpoint: unknown,
      bot: unknown,
      room: unknown = null,
      thread: unknown = null,
      client?: unknown,
      /** (stage 2.8) Whose page this is. A device is known only to its own person. */
      as?: PushWho,
    ): Promise<{ ok: true; watching: boolean } | { ok: false; message: string }> {
      const view = viewKey(bot, room, thread);
      if (view === undefined) return { ok: false, message: tr("push.err.view") };
      // The heartbeat of a page that may have no subscription at all: a desktop with push off is still the one the person is using.
      const report = parseClientReport(client);
      if (report === null)
        return {
          ok: false,
          message: tr("push.err.client", { shape: '{ id, device: "phone" | "desktop", active: boolean }' }),
        };
      const current = await load();
      const known =
        typeof endpoint === "string" &&
        current.subscriptions.some(
          (subscription) => subscription.endpoint === endpoint && (as === undefined || ownerOf(subscription) === as),
        );
      if (report) {
        activity.report(report, known ? endpoint : undefined, view || null, as ?? null);
        if (known) {
          const own = current.subscriptions.find((subscription) => subscription.endpoint === endpoint)!;
          if (own.kind !== report.device) {
            own.kind = report.device;
            void save();
          } // the kind survives a restart
        }
        if (!activity.desktopActive(as ?? null)) void store.flush(); // the desktop went idle or looked away: what waited for it goes out
      }
      if (!known) return { ok: true, watching: false };
      if (!view) {
        watching.delete(endpoint);
        return { ok: true, watching: false };
      }
      watching.set(endpoint, { view, until: now().getTime() + WATCHING_MS });
      return { ok: true, watching: true };
    },

    async send(
      message: PushPayload,
      options?: {
        endpoint?: string;
        /** (stage 2.8) Who hears it. Without one, only the server's owner's devices do. A test or a held push names its device. */
        audience?: PushAudience;
      },
    ): Promise<{
      sent: number;
      removed: number;
      watching: number;
      quiet?: number;
      failures?: PushFailure[];
      dropped?: true;
    }> {
      const fitted = fitPayload({ ...message, title: mask(message.title), body: mask(message.body) });
      const current = await load();
      if (!current.subscriptions.length) return { sent: 0, removed: 0, watching: 0 };
      // (#289) The owner's choices. A dropped notice reaches no device, so a later "resolved" has nothing to close; the
      // request itself still waits in Needs you, which reads the conversations, not the pushes.
      const asked = options?.endpoint || fitted.kind === "resolved" || !policy ? "sound" : await policy(fitted);
      if (asked === "drop") {
        delivered.set(fitted.tag, new Set());
        if (delivered.size > 200) delivered.delete(delivered.keys().next().value!);
        return { sent: 0, removed: 0, watching: 0, dropped: true };
      }
      const payload: PushPayload = asked === "quiet" ? { ...fitted, silent: true } : fitted;
      // a request that was answered no longer needs the push that was held for it.
      if (payload.kind === "resolved" && deferred.delete(payload.tag)) void save();
      // While a desktop is active the person is looking at the app; a push to another device would only buzz. A test, and a
      // "resolved" (which only closes a notice), are never held back.
      const mute = !options?.endpoint && payload.kind !== "resolved";
      let quiet = 0;
      const heldBack: PushSubscriptionRecord[] = [];
      const desktopGot = new Set<PushWho>(); // whose desktops got it
      const failures: PushFailure[] = [];
      // The app's own address when nothing is configured: Apple refuses a localhost contact.
      const vapidDetails = {
        subject: subject?.trim() || usableSubject(appUrl) || current.origin || FALLBACK_SUBJECT,
        publicKey: current.vapid.publicKey,
        privateKey: current.vapid.privateKey,
      };
      let sent = 0;
      let skipped = 0;
      // Sends await the network: the live list may change meanwhile (an unsubscribe, a new device),
      // so iterate a copy, skip what was removed, and prune only the endpoints that are gone.
      const gone = new Set<PushSubscriptionRecord>();
      const time = now().getTime();
      // A push is about one thing: a room, a conversation, or a Bot. With none there is nothing to hold back.
      const target = payload.room
        ? `room:${payload.room}`
        : payload.thread
          ? `thread:${payload.thread}`
          : payload.bot
            ? `bot:${payload.bot}`
            : null;
      for (const { endpoint } of [...current.subscriptions]) {
        // The record as it is now: removed meanwhile (skip it), or replaced by a fresh registration.
        const subscription = current.subscriptions.find((record) => record.endpoint === endpoint);
        if (!subscription) continue;
        // The Settings test names the device that asked; every other subscription stays untouched.
        if (options?.endpoint && subscription.endpoint !== options.endpoint) continue;
        // (stage 2.8) Nobody hears what isn't theirs: a person's device only gets what names that person.
        if (!options?.endpoint && !hears(subscription, options?.audience)) continue;
        if (payload.kind === "resolved" && !quietClose(subscription.endpoint)) continue;
        // a notice that was never shown here has nothing to close; a bare "Answered" would only confuse (Firefox must show it).
        if (payload.kind === "resolved") {
          const got = delivered.get(payload.tag);
          if (got && !got.has(subscription.endpoint)) continue;
        }
        const seen = watching.get(subscription.endpoint);
        if (seen && seen.until <= time) watching.delete(subscription.endpoint);
        // A resolution is not held back: a device that just looked away may still show the notice.
        else if (target && seen?.view === target && payload.kind !== "resolved") {
          skipped += 1;
          continue;
        }
        // a notice about Kinbot itself is held back from a device that is looking at any of it.
        if (payload.unlessWatching && watching.get(subscription.endpoint)) {
          skipped += 1;
          continue;
        }
        // Held for an active desktop.
        if (mute && activity.holds(subscription.endpoint, ownerOf(subscription))) {
          heldBack.push(subscription);
          continue;
        }
        try {
          // The same topic as the "waiting" push it answers: a device that was offline gets only this one.
          await sender(
            subscription as unknown as PushSubscription,
            JSON.stringify(
              payload.kind === "resolved" && mustShow(subscription.endpoint) ? { ...payload, show: true } : payload,
            ),
            {
              TTL: 3_600,
              urgency: payload.kind === "resolved" ? "normal" : "high",
              vapidDetails,
              topic: pushTopic(payload.tag),
            },
          );
          sent += 1;
          if (payload.kind !== "resolved") {
            const got = delivered.get(payload.tag) ?? new Set<string>();
            got.add(subscription.endpoint);
            delivered.set(payload.tag, got);
            if (delivered.size > 200) delivered.delete(delivered.keys().next().value!);
          }
          if (activity.kindOf(subscription.endpoint) === "desktop") desktopGot.add(ownerOf(subscription));
        } catch (error) {
          const status = error instanceof WebPushError ? error.statusCode : 0;
          failures.push(classifyPushError(error));
          if (status === 404 || status === 410) {
            gone.add(subscription);
          } else {
            console.error("push: send failed", status || (error as Error).message);
          }
        }
      }
      if (gone.size > 0) {
        // Only the records that failed: a registration made since then is a new, working one.
        current.subscriptions = current.subscriptions.filter((subscription) => !gone.has(subscription));
        // Presence goes with the endpoint, unless the device registered it again meanwhile.
        for (const { endpoint } of gone)
          if (!current.subscriptions.some((record) => record.endpoint === endpoint)) watching.delete(endpoint);
        await save();
      }
      // Known to have reached nobody yet (all held): a "resolved" has nothing to close anywhere.
      if (payload.kind !== "resolved" && !delivered.has(payload.tag)) delivered.set(payload.tag, new Set());
      if (payload.kind === "resolved") delivered.delete(payload.tag);
      // The person saw it when an active desktop got the push itself, or has exactly this open: then it is not held, only left
      // out. Anything else is held for them, never dropped: it goes out when no desktop is active, or after HOLD_MAX_MS.
      // Each person's own: their desktop got it, or they have it open.
      if (heldBack.length > 0) {
        quiet += heldBack.length;
        const keep: string[] = [];
        for (const subscription of heldBack) {
          const who = ownerOf(subscription);
          const seenOnDesktop =
            payload.kind === "finished" && (desktopGot.has(who) || activity.desktopViewing(target, who));
          if (!seenOnDesktop) keep.push(subscription.endpoint);
        }
        if (keep.length > 0) await store.hold(payload, keep);
      }
      // What the Settings test reads; absent when there is nothing to say, so the shape callers already know is unchanged.
      return {
        sent,
        removed: gone.size,
        watching: skipped,
        ...(quiet ? { quiet } : {}),
        ...(failures.length ? { failures } : {}),
      };
    },

    /** Keeps a push for the person while a desktop is active. One entry per tag: a newer push with the same tag replaces the older. */
    async hold(payload: PushPayload, endpoints: string[]): Promise<void> {
      const kept = deferred.get(payload.tag);
      deferred.set(payload.tag, {
        payload,
        endpoints: new Set([...(kept?.endpoints ?? []), ...endpoints]),
        until: kept?.until ?? now().getTime() + HOLD_MAX_MS,
      });
      // Too many: the oldest goes out now. Nothing is dropped, and a request that waits for the person is never the one lost.
      const overflow = deferred.size > MAX_HELD ? [...deferred.entries()][0] : undefined;
      if (overflow) deferred.delete(overflow[0]);
      await save();
      if (overflow) await store.release(overflow[1]);
      store.schedule();
    },

    /** Sends one held entry to the devices it was held from. */
    async release(entry: { payload: PushPayload; endpoints: Set<string> }): Promise<void> {
      for (const endpoint of entry.endpoints) await store.send(entry.payload, { endpoint }).catch(() => {});
    },

    /**
     * Sends what was held for an active desktop once none is active, and what has waited past HOLD_MAX_MS whatever the desktop
     * is doing. Safe to call often.
     */
    flush(): Promise<void> {
      // One at a time: a report that releases what was held and the caller that asks right after must not both send it.
      flushing = flushing.catch(() => {}).then(() => store.flushNow());
      return flushing;
    },

    async flushNow(): Promise<void> {
      const time = now().getTime();
      const current = await load();
      // (stage 2.8) Held for a person's own desktop: it goes out to them when their desktop is away, whatever another's does.
      const whoOf = (endpoint: string) => {
        const found = current.subscriptions.find((subscription) => subscription.endpoint === endpoint);
        return found ? ownerOf(found) : null;
      };
      const away = (endpoint: string) => time >= settlingUntil && !activity.desktopActive(whoOf(endpoint));
      const due: { payload: PushPayload; endpoints: Set<string> }[] = [];
      for (const [tag, entry] of [...deferred]) {
        const out = [...entry.endpoints].filter((endpoint) => entry.until <= time || away(endpoint));
        if (out.length === 0) continue;
        const rest = [...entry.endpoints].filter((endpoint) => !out.includes(endpoint));
        if (rest.length > 0) entry.endpoints = new Set(rest);
        else deferred.delete(tag);
        due.push({ payload: entry.payload, endpoints: new Set(out) });
      }
      if (due.length > 0) await save();
      for (const entry of due) await store.release(entry);
      store.schedule();
    },

    /** Look again at the first moment something may be due: the heartbeat lapsing, the restart grace ending, or a hold running out. */
    schedule(): void {
      if (flushTimer) clearTimeout(flushTimer);
      flushTimer = null;
      if (deferred.size === 0) return;
      const time = now().getTime();
      const moments = [
        ...[...deferred.values()].map((entry) => entry.until),
        ...(settlingUntil > time ? [settlingUntil] : []),
        ...(activity.lapsesAt() === null ? [] : [activity.lapsesAt()!]),
      ];
      const wait = Math.max(500, Math.min(...moments) - time + 250);
      flushTimer = setTimeout(() => {
        flushTimer = null;
        void store.flush();
      }, wait);
      flushTimer.unref?.();
    },

    /** Starts the clock on what a stopped gateway left held. Called once at boot. */
    async start(): Promise<void> {
      await load();
      store.schedule();
    },

    /** Threads T3 says no longer wait for the person (a request answered while the gateway was away): what was held for them is stale. */
    async answered(threadIds: Iterable<string>): Promise<void> {
      await load();
      const gone = new Set(threadIds);
      let changed = false;
      for (const [tag] of [...deferred]) {
        const match = /^waiting:[a-z0-9-]+:(.+)$/u.exec(tag);
        if (match && gone.has(match[1]!)) {
          deferred.delete(tag);
          changed = true;
        }
      }
      if (changed) await save();
    },
  };
  return store;
}

/** a thread as T3's shell stream describes it; the gateway's watchdog hands the notifier the same shape. */
export type PushThread = ShellThread;
/** How much of a reply a notice carries: about three lines of a lock screen. */
export const NOTICE_BODY_MAX = 140;
/**
 * The start of a result for a notice (#292): the words as they read, cut after a whole word with an ellipsis, so the lock
 * screen shows the start of what the routine found and not a word sawn in half.
 */
export function startOfResult(text: string, max = NOTICE_BODY_MAX): string {
  const flat = text.trim();
  if (flat.length <= max) return flat;
  const cut = flat.slice(0, max - 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).replace(/[\s,;:.\-–—]+$/u, "")}…`;
}

type ShellThread = {
  id: string;
  projectId?: string | null;
  status: string;
  activityRunStatus?: string | null;
  pendingRuntimeRequest?: unknown;
  /** T3's thread tags; Kinbot marks its chats with "kinbot:chat". */
  tags?: string[] | null;
  archivedAt?: string | null;
  snoozedUntil?: string | null;
  lineage?: {
    rootThreadId?: string | null;
    parentThreadId?: string | null;
    relationshipToParent?: string | null;
    sideChat?: boolean;
    workflowStep?: boolean;
  } | null;
  latestRunStartedAt?: string | null;
  latestRunRequestedAt?: string | null;
  latestUserMessageAt?: string | null;
  /** (#57) When the latest run ended, and when the chat was last opened (on any device). */
  latestRunCompletedAt?: string | null;
  lastVisitedAt?: string | null;
  updatedAt?: string | null;
  /** (#291) T3's mark on a conversation its provider stopped for the plan's limit: `{ resetAt, ... }`. */
  limitRecovery?: unknown;
  latestRunId?: string | null;
  modelSelection?: { instanceId?: string | null } | null;
};

/** The newest visible item of a thread, as the app's own preview reports it. */
export type PushPreview = {
  role: string;
  text: string;
  at: string | null;
  /** What the preview is (text, attachment, question, sent). */ kind?: string;
  /** (#57) The newest run: whose message it answered, and whether the bot did anything. */ turn?: {
    fromPerson: boolean;
    worked: boolean;
  };
  routine?: { taskId: string; runId: string };
  pass?: true;
};

/** What the gateway's task subscription says about a routine, as far as alerts read it. */
type RoutineTask = {
  id: string;
  title: string;
  projectId?: string | null;
  threadId?: string | null;
  threadMode?: string | null;
  lastRunAt?: string | null;
  lastRunStatus?: string | null;
  lastRunError?: string | null;
};
type RoutineMatch = {
  task: RoutineTask;
  bot: Bot;
  place: "chat" | "own" | "new";
  alerts: ReturnType<typeof effectiveAlerts>;
};
type TaskEvent = { tasks?: RoutineTask[] };

type ShellEvent = {
  kind: string;
  resolvedRepositoryIdentityRoots?: unknown;
  snapshot?: { threads?: ShellThread[] };
  thread?: ShellThread;
  threadId?: string;
  location?: string;
};

const ACTIVE = new Set(["preparing", "queued", "starting", "running", "waiting"]);

/**
 * A notification that needs the user belongs to one conversation. A completion stays one per Bot:
 * three finished runs leave one updated notification, not three.
 */
export function waitingTag(slug: string, threadId: string): string {
  return `waiting:${slug}:${threadId}`;
}

/** (#289) When the request a thread waits on expires, so the quiet window can let it through. Empty when T3 gave no time. */
function requestDeadline(thread: ShellThread): { expiresAt?: number } {
  const at = parseExpiry((thread.pendingRuntimeRequest as { expiresAt?: unknown } | null | undefined)?.expiresAt);
  return at === null ? {} : { expiresAt: at };
}

/**
 * Watch T3's shell stream and turn transitions into pushes. The first snapshot only seeds state.
 * The rules are the page's own (notifyIfNeeded in web/src/store.ts), so a phone hears what the open
 * app would have said: a Bot's main conversation finishing or asking for the user, a side chat
 * asking for the user, and a routine when its per-routine alert says so. Subagents and snoozed
 * threads stay quiet. With `routines`, a second subscription carries T3's tasks (the only
 * scheduler) so a run can be attributed to its routine without polling or reading every thread.
 */
export function createPushNotifier({
  connect,
  bots,
  send,
  preview,
  routines,
  onShell,
  answered,
  retryMs = 5_000,
  lostAfterMs = 30_000, // How long T3 may stay away before it is news
  log = (line: string) => console.log(line),
  now = () => new Date(),
  timeZone = async () => undefined,
  handled = async () => false,
}: {
  /** (#291) The owner's time zone, for "back at 18h40". Undefined: the machine's. */
  timeZone?: () => Promise<string | undefined>;
  /** (#423) Whether an answer the plan stopped goes on in the reserve model or waits there: then its end is no news. */
  handled?: (threadId: string, runId: string) => Promise<boolean>;
  connect: () => Promise<T3Client>;
  bots: () => Promise<Bot[]>;
  send: (payload: PushPayload) => Promise<unknown>;
  preview?: (threadId: string, stamp: string | null) => Promise<PushPreview | null>;
  /** Routine records from the gateway's store. Without it, routines stay on the old Bot-only path. */
  routines?: { alerts: (taskId: string) => Promise<RoutineRecord | null> };
  onShell?: (event: ShellEvent) => void; // Every shell event, also to the access reconciler (a mode changed in T3 Code is put back)
  /** After a snapshot, the threads that are there and no longer wait for the person, so a push held for one before a restart is not sent stale. */
  answered?: (threadIds: string[]) => void;
  retryMs?: number;
  lostAfterMs?: number;
  log?: (line: string) => void;
  now?: () => Date;
}) {
  const previous = new Map<string, ShellThread>();
  /** T3 has handed over its roster on this connection; a thread not in `previous` after that was created later (#57). */
  let seeded = false;
  /** Tasks from T3's own subscription; empty until it answers, so no routine is invented. */
  let routineTasks: RoutineTask[] = [];
  /** The last routine notice per conversation, so an answer can close it after the wait is gone. */
  const routineThreads = new Map<string, { bot: string; title: string }>();
  /** The last task dispatch state; a failed dispatch is only news when it changes here. */
  const taskStates = new Map<string, string>();
  let stopped = false;
  let stream: ReturnType<T3Client["stream"]> | null = null;
  let taskStream: ReturnType<T3Client["stream"]> | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let started: Promise<void> | null = null;
  // The link to T3. Away for `lostAfterMs` is one notice; its return is the next, never one per retry.
  let linkAway = false;
  let linkLost = false;
  let linkTimer: ReturnType<typeof setTimeout> | null = null;
  let linkSeen = false; // T3 never answered yet (a boot before T3 is up) is not a lost link
  function linkDown() {
    if (!linkSeen || linkAway || stopped) return;
    linkAway = true;
    linkTimer = setTimeout(() => {
      linkTimer = null;
      if (!linkAway || stopped) return;
      linkLost = true;
      void send(t3LinkNotice("lost"))
        .then(() => log("push: t3 lost"))
        .catch((error) => log(`push: ${(error as Error).message}`));
    }, lostAfterMs);
    linkTimer.unref?.();
  }
  function linkUp() {
    linkSeen = true;
    if (!linkAway) return;
    linkAway = false;
    if (linkTimer) clearTimeout(linkTimer);
    linkTimer = null;
    if (!linkLost) return;
    linkLost = false;
    void send(t3LinkNotice("back"))
      .then(() => log("push: t3 back"))
      .catch((error) => log(`push: ${(error as Error).message}`));
  }

  const sideChat = (thread: ShellThread) => thread.lineage?.sideChat === true;
  const childThread = (thread: ShellThread) =>
    sideChat(thread) ||
    !!thread.lineage?.parentThreadId ||
    thread.lineage?.relationshipToParent === "subagent" ||
    thread.lineage?.workflowStep === true;
  const taskMode = (task: RoutineTask) => task.threadMode ?? (task.threadId === null ? "new_thread" : "continue");

  /**
   * The Bot a thread notifies for: the owner of its main conversation, or of a chat it keeps
   * in its project. A side chat belongs to the conversation it was opened from.
   * `any`: also a hidden or muted Bot, whose earlier notice still needs clearing.
   */
  async function ownerFor(thread: ShellThread, any = false): Promise<Bot | null> {
    const parentId = sideChat(thread) ? thread.lineage?.parentThreadId : thread.id;
    if (!parentId) return null;
    const all = (await bots()).filter((bot) => any || (!bot.hidden && bot.notifications !== false));
    const main = all.find((bot) => bot.mainThreadId === parentId);
    if (main) return main;
    const chat = parentId === thread.id ? thread : previous.get(parentId);
    return chat ? (all.find((bot) => isTaggedBotChat(bot, chat)) ?? null) : null;
  }

  // What a bot's problems say (failed, finished empty, stuck) lives in never-silent.mts (#57)
  const notices = createBotNotices<ShellThread>({
    send: (payload) => send(payload as PushPayload),
    ownerFor,
    identity: (owner) => botIdentity(owner as Bot),
    log,
  });

  /** Tasks T3 bound to this exact conversation. A new-thread task has no thread until it runs. */
  const boundTasks = (thread: ShellThread) =>
    routineTasks.filter((task) => task.threadId === thread.id && taskMode(task) !== "new_thread");

  /** Whether any routine could own this thread: bound to it, or a new thread in its project. */
  const routineCandidate = (thread: ShellThread) =>
    boundTasks(thread).length > 0 ||
    routineTasks.some((task) => taskMode(task) === "new_thread" && task.projectId === thread.projectId);

  /**
   * Whether a waiting request needs a projection read to know if a routine owns it. Only an
   * explicit preference can change what this feature does, so an untouched install pays nothing.
   */
  async function needsWaitingEvidence(thread: ShellThread): Promise<boolean> {
    if (!routines) return false;
    for (const task of boundTasks(thread)) {
      const record = await routines.alerts(task.id).catch(() => null);
      if (record?.alerts && typeof record.alerts.waiting === "boolean") return true;
    }
    for (const task of routineTasks.filter(
      (task) => taskMode(task) === "new_thread" && task.projectId === thread.projectId,
    )) {
      const record = await routines.alerts(task.id).catch(() => null);
      if (record?.alerts?.waiting === true) return true;
    }
    return false;
  }

  /**
   * The routine that owns a run, or null. An explicit link wins; a single bound task is proof;
   * a new-thread run must carry T3's own `scheduledTaskId` evidence. Subagents never qualify.
   */
  async function routineFor(
    thread: ShellThread,
    evidence: PushPreview["routine"] | null,
    any = false,
  ): Promise<RoutineMatch | null> {
    if (!routines || childThread(thread)) return null;
    const evidenceTask = evidence ? (routineTasks.find((entry) => entry.id === evidence.taskId) ?? null) : null;
    // Only T3's scheduledTaskId evidence ties the run to a routine. A task bound to the thread is
    // not proof: the user can chat in that conversation themselves, and that turn is not a result.
    if (!evidenceTask) return null;
    // A task from another project is not evidence for this conversation, whatever the projection says.
    if (evidenceTask.projectId && thread.projectId && evidenceTask.projectId !== thread.projectId) return null;
    const record = await routines.alerts(evidenceTask.id).catch(() => null);
    const owner = routineOwner(evidenceTask, await bots(), record);
    if (!owner || owner === "ambiguous") return null;
    if (owner.hidden && !any) return null;
    const place = routinePlace(evidenceTask, owner);
    return { task: evidenceTask, bot: owner, place, alerts: effectiveAlerts(record, place) };
  }

  function completionBody(thread: ShellThread, value: PushPreview | null): string | null {
    if (!value?.role || value.role !== "assistant" || !value.text.trim() || !value.at) return null;
    const runStarted = thread.latestRunStartedAt ?? thread.latestRunRequestedAt ?? thread.latestUserMessageAt;
    return !runStarted || value.at >= runStarted ? startOfResult(value.text) : null;
  }

  async function sendRoutine(
    routine: RoutineMatch,
    thread: ShellThread,
    kind: "finished" | "waiting" | "failed",
    value?: PushPreview | null,
  ): Promise<void> {
    if (routine.bot.notifications === false) return;
    const waiting = kind === "waiting";
    const body = waiting
      ? tr("push.needsAttention")
      : kind === "failed"
        ? tr("push.runFailed")
        : (completionBody(thread, value ?? null) ?? tr("push.finished"));
    routineThreads.set(thread.id, { bot: routine.bot.slug, title: routine.task.title });
    if (routineThreads.size > 200) routineThreads.delete(routineThreads.keys().next().value!);
    // Presence names a conversation. A run in the Bot's chat is the Bot's own view, not a thread key.
    const threadView = thread.id === routine.bot.mainThreadId ? undefined : thread.id;
    await send({
      // The Bot and the routine, so a lock-screen notice says which one needs the user.
      title: `${routine.bot.name} · ${routine.task.title}`,
      body,
      tag: waiting ? waitingTag(routine.bot.slug, thread.id) : routineTag(routine.task.id),
      url: `/?bot=${encodeURIComponent(routine.bot.slug)}&thread=${encodeURIComponent(thread.id)}`,
      bot: routine.bot.slug,
      ...(threadView ? { thread: threadView } : {}),
      ...(await botIdentity(routine.bot)),
      timestamp: Date.parse(thread.updatedAt ?? "") || Date.now(),
      kind,
      ...(waiting ? requestDeadline(thread) : { topic: "routine" as const }),
    });
    log(`push: ${kind} ${routine.bot.slug} ${routine.task.id}`);
  }

  // One conversation's pushes go out in order: a "resolved" must reach the push service after the
  // "waiting" it answers, since both share a Topic and the later one replaces the earlier.
  const queues = new Map<string, Promise<void>>();
  function inOrder(threadId: string, work: () => Promise<void>) {
    const run = (queues.get(threadId) ?? Promise.resolve())
      .then(work)
      .catch((error) => log(`push: ${(error as Error).message}`));
    queues.set(threadId, run);
    void run.finally(() => {
      if (queues.get(threadId) === run) queues.delete(threadId);
    });
  }

  /**
   * Whether a finished run needs a projection read: for the reply body of a Bot completion, to
   * attribute a chat routine, or to read an own/new-thread routine whose finished alert is on.
   * A normal thread in a project that merely has routines pays nothing.
   */
  async function finishedPreviewWanted(thread: ShellThread, owner: Bot | null): Promise<boolean> {
    if (!routines) return !!owner;
    const bound = boundTasks(thread);
    if (owner && bound.some((task) => task.threadId === owner.mainThreadId)) return true;
    for (const task of bound) {
      const record = await routines.alerts(task.id).catch(() => null);
      if (effectiveAlerts(record, "own").finished) return true;
    }
    for (const task of routineTasks.filter(
      (task) => taskMode(task) === "new_thread" && task.projectId === thread.projectId,
    )) {
      const record = await routines.alerts(task.id).catch(() => null);
      if (effectiveAlerts(record, "new").finished) return true;
    }
    return !!owner;
  }

  /** A task update that says the dispatch itself failed; only an explicit per-routine opt-in speaks. */
  async function notifyDispatchFailed(task: RoutineTask) {
    if (!routines || task.lastRunStatus !== "failed") return;
    // T3 writes "failed" on a task when it passes a slot over (missed, or the previous run held in the queue). That is
    // no failed dispatch: a missed run has its own notice (routine-missed-notice.mts, once, from the history), and a held one none.
    if (markerOf(task)) return;
    const record = await routines.alerts(task.id).catch(() => null);
    const owner = routineOwner(task, await bots(), record);
    if (!owner || owner === "ambiguous" || owner.hidden || owner.notifications === false) return;
    if (!effectiveAlerts(record, routinePlace(task, owner)).failed) return;
    const threadView = task.threadId && task.threadId !== owner.mainThreadId ? task.threadId : undefined;
    await send({
      title: `${owner.name} · ${task.title}`,
      body: tr("push.dispatchFailed"),
      tag: routineTag(task.id),
      url: `/?bot=${encodeURIComponent(owner.slug)}${task.threadId ? `&thread=${encodeURIComponent(task.threadId)}` : ""}`,
      bot: owner.slug,
      ...(threadView ? { thread: threadView } : {}),
      ...(await botIdentity(owner)),
      timestamp: Date.parse(task.lastRunAt ?? "") || Date.now(),
      kind: "failed",
      topic: "routine",
    });
    log(`push: dispatch_failed ${owner.slug} ${task.id}`);
  }

  async function notify(thread: ShellThread, kind: "finished" | "waiting") {
    const owner = await ownerFor(thread);
    // Only a finished run needs the reply for its body; a wait needs the projection only when an
    // explicit routine preference could change the answer. No polling: previews are cached by stamp.
    const value =
      preview && (kind === "waiting" ? await needsWaitingEvidence(thread) : await finishedPreviewWanted(thread, owner))
        ? await preview(thread.id, thread.updatedAt ?? null).catch(() => null)
        : null;
    const routine = await routineFor(thread, value?.routine ?? null);
    if (routine) {
      if (!routine.alerts[kind]) return;
      // A quiet pass has no body worth a notice: the routine's history keeps the run.
      if (kind === "finished" && value?.pass === true) {
        log(`push: silent pass ${routine.bot.slug} ${routine.task.id}`);
        return;
      }
      return sendRoutine(routine, thread, kind, value);
    }
    if (!owner) return;
    // The run completed and the bot wrote nothing to read, to a person who was waiting: a problem, not "Finished" (#57).
    const silent = kind === "finished" && !completionBody(thread, value) && finishedWithoutReply(thread, value);
    const body = silent
      ? silentBody()
      : kind === "finished"
        ? (completionBody(thread, value) ?? tr("push.finished"))
        : sideChat(thread)
          ? tr("push.sideChat")
          : waitingBody(thread.pendingRuntimeRequest, ownerLocale());
    const waiting = kind === "waiting";
    // a chat other than the Bot's main conversation is its own notice, link and presence key.
    const chat = (sideChat(thread) ? thread.lineage?.parentThreadId : thread.id) !== owner.mainThreadId;
    await send({
      title: owner.name,
      body,
      tag: waiting
        ? waitingTag(owner.slug, thread.id)
        : silent
          ? failedTag(owner.slug, thread.id)
          : chat
            ? `${owner.slug}:${thread.id}`
            : owner.slug,
      url:
        waiting || chat || silent
          ? `/?bot=${encodeURIComponent(owner.slug)}&thread=${encodeURIComponent(thread.id)}`
          : `/?bot=${encodeURIComponent(owner.slug)}`,
      bot: owner.slug,
      // A side chat is a conversation of its own; the Bot's chat is the Bot's view.
      ...((waiting || chat || silent) && thread.id !== owner.mainThreadId ? { thread: thread.id } : {}),
      ...(await botIdentity(owner)),
      timestamp: Date.parse(thread.updatedAt ?? "") || Date.now(),
      kind: silent ? "failed" : kind,
      ...(waiting ? requestDeadline(thread) : {}),
    });
    if (silent) notices.noted(thread.id);
    log(`push: ${silent ? "silent" : kind} ${owner.slug}`);
  }

  /** (#291) The provider stopped this bot for the plan's limit: one plain line with when it is back, never the provider's error. */
  async function notifyLimit(thread: ShellThread) {
    if (childThread(thread)) return;
    const owner = await ownerFor(thread);
    const limit = limitOf(thread);
    if (!owner || !limit) return;
    const run = limitedRun(thread);
    if (run && (await handled(thread.id, run).catch(() => false))) return;
    const locale = ownerLocale();
    const zone = await timeZone().catch(() => undefined);
    await send({
      title: limitTitle(locale, providerName(thread.modelSelection?.instanceId)),
      body: limitPushLine(locale, owner.name, limit.resetAt, now().getTime(), zone),
      tag: `limit:${owner.slug}`,
      url: `/?bot=${encodeURIComponent(owner.slug)}${thread.id !== owner.mainThreadId ? `&thread=${encodeURIComponent(thread.id)}` : ""}`,
      bot: owner.slug,
      ...(thread.id !== owner.mainThreadId ? { thread: thread.id } : {}),
      ...(await botIdentity(owner)),
      timestamp: now().getTime(),
      kind: "failed",
      topic: "problem",
    });
    log(`push: limit ${owner.slug}`);
  }

  /** A routine run ended in a provider failure; only an explicit per-routine choice speaks up. */
  async function notifyFailed(thread: ShellThread) {
    if (!routines || !routineCandidate(thread)) return notices.botFailed(thread); // Not a routine's thread: the bot's own turn failed (#57)
    const bound = boundTasks(thread);
    let wanted = false;
    for (const task of bound) {
      const record = await routines.alerts(task.id).catch(() => null);
      if (effectiveAlerts(record, "own").failed) {
        wanted = true;
        break;
      }
    }
    if (!wanted)
      for (const task of routineTasks.filter(
        (task) => taskMode(task) === "new_thread" && task.projectId === thread.projectId,
      )) {
        const record = await routines.alerts(task.id).catch(() => null);
        if (effectiveAlerts(record, "new").failed) {
          wanted = true;
          break;
        }
      }
    if (!wanted) return;
    const value = preview ? await preview(thread.id, thread.updatedAt ?? null).catch(() => null) : null;
    const routine = await routineFor(thread, value?.routine ?? null);
    if (!routine) return notices.botFailed(thread); // a turn of the person's own in a routine's thread (#57)
    if (!routine.alerts.failed) return;
    await sendRoutine(routine, thread, "failed", value);
  }

  /** The request was answered, here or on another device: close its notification everywhere. */
  async function resolve(thread: ShellThread) {
    const cached = routineThreads.get(thread.id);
    // A restarted process has no tag cache. The run's own message still names the routine, so one
    // focused projection read recovers the exact tag; a manual turn yields no routine and no notice.
    const routine =
      !cached && routines && routineCandidate(thread) && preview
        ? await preview(thread.id, thread.updatedAt ?? null)
            .catch(() => null)
            .then((value) => routineFor(thread, value?.routine ?? null, true))
        : null;
    const slug = cached?.bot ?? routine?.bot.slug;
    if (!slug) {
      const owner = await ownerFor(thread, true);
      if (!owner) return;
      await resolveNotice(owner, thread);
      return;
    }
    const owner = (await bots()).find((bot) => bot.slug === slug);
    if (!owner) return;
    routineThreads.delete(thread.id);
    await resolveNotice(owner, thread, cached?.title ?? routine?.task.title);
  }

  async function resolveNotice(owner: Bot, thread: ShellThread, routineTitle?: string) {
    await send({
      // An older worker shows this instead of closing it, so it still reads correctly.
      title: routineTitle ? `${owner.name} · ${routineTitle}` : owner.name,
      body: tr("push.answered"),
      tag: waitingTag(owner.slug, thread.id),
      url: `/?bot=${encodeURIComponent(owner.slug)}&thread=${encodeURIComponent(thread.id)}`,
      bot: owner.slug,
      ...(thread.id !== owner.mainThreadId ? { thread: thread.id } : {}),
      // The "Answered" a browser may be left with is still this Bot's.
      ...(await botIdentity(owner)),
      kind: "resolved",
    });
    log(`push: resolved ${owner.slug}`);
  }

  function handle(event: ShellEvent) {
    onShell?.(event);
    linkUp(); // T3 spoke, so it is there
    // A project-only enrichment snapshot (no threads) is not the roster: it must not reset it.
    if (
      event.kind === "snapshot" &&
      event.resolvedRepositoryIdentityRoots !== undefined &&
      !event.snapshot?.threads?.length
    )
      return;
    if (event.kind === "snapshot") {
      // After a reconnect: a request answered during the gap is resolved now. A thread missing from
      // the snapshot may only be omitted, so only one that is present and no longer waits counts.
      for (const thread of event.snapshot?.threads ?? []) {
        const before = typeof thread?.id === "string" ? previous.get(thread.id) : undefined;
        if (before?.pendingRuntimeRequest && !before.archivedAt && (!thread.pendingRuntimeRequest || thread.archivedAt))
          inOrder(thread.id, () => resolve(thread));
      }
      previous.clear();
      seeded = true;
      for (const thread of event.snapshot?.threads ?? [])
        if (typeof thread?.id === "string") previous.set(thread.id, thread);
      answered?.(
        [...previous.values()]
          .filter((thread) => !thread.pendingRuntimeRequest || thread.archivedAt)
          .map((thread) => thread.id),
      );
      return;
    }
    if (event.kind === "thread.removed" && typeof event.threadId === "string") {
      const before = previous.get(event.threadId);
      previous.delete(event.threadId);
      if (before?.pendingRuntimeRequest && !before.archivedAt) inOrder(before.id, () => resolve(before));
      return;
    }
    if (event.kind !== "thread.updated" || !event.thread || typeof event.thread.id !== "string") return;
    const next = event.thread;
    const before = previous.get(next.id);
    previous.set(next.id, next);
    // a thread created after the roster was read can first show up already ended (#57): that is news, not a first
    // look. Before the roster there is no telling a new thread from an old one, so nothing is said.
    const arrivedEnded = !before && seeded && justEnded(next, now().getTime());
    if (!before && !arrivedEnded) return;
    const archived = event.location === "archive" || !!next.archivedAt;
    // Before the archive and snooze guards: an answered (or archived) request's notice is stale either way.
    if (before?.pendingRuntimeRequest && !before.archivedAt && (!next.pendingRuntimeRequest || archived)) {
      inOrder(next.id, () => resolve(next));
    }
    if (before && failureOver(before, next, ACTIVE)) inOrder(next.id, () => notices.failureOver(next)); // a failure notice is over (#57)
    if (archived) return;
    if (next.snoozedUntil && Date.parse(next.snoozedUntil) > now().getTime()) return;
    // (#291) It just hit the plan's limit: that is the news, said plainly, not a failed run.
    if (before && !limitOf(before) && limitOf(next)) {
      inOrder(next.id, () => notifyLimit(next));
      return;
    }
    const wasActive = arrivedEnded || ACTIVE.has(before!.activityRunStatus ?? before!.status);
    const nowStatus = next.activityRunStatus ?? next.status;
    if (!before?.pendingRuntimeRequest && next.pendingRuntimeRequest) {
      inOrder(next.id, () => notify(next, "waiting"));
    } else if (!sideChat(next) && wasActive && nowStatus === "completed" && !next.pendingRuntimeRequest) {
      inOrder(next.id, () => notify(next, "finished"));
    } else if (!sideChat(next) && wasActive && nowStatus === "failed" && !limitOf(next)) {
      inOrder(next.id, () => notifyFailed(next));
    }
  }

  async function run() {
    while (!stopped) {
      try {
        const client = await connect();
        seeded = false; // The next snapshot is this connection's roster
        // A reconnect may land on a different T3: until its task snapshot arrives, guessing a
        // routine from the previous one would attribute someone else's run.
        routineTasks = [];
        // The first snapshot of a connection seeds dispatch state; a failure from before this
        // process watched is history, not a fresh alert.
        taskStates.clear();
        await new Promise<void>((resolve, reject) => {
          let settled = false;
          const wake = () => {
            if (!settled) {
              settled = true;
              resolve();
            }
          };
          const fail = (error: unknown) => {
            if (!settled) {
              settled = true;
              reject(error);
            }
          };
          if (routines) {
            // T3 stays the only scheduler. The snapshot is small and only changes on a task edit.
            taskStream = client.stream("scheduledTasks.subscribe", {}, (event) => {
              const tasks = (event as TaskEvent)?.tasks;
              if (!Array.isArray(tasks)) return;
              const nextStates = new Map<string, string>();
              for (const task of tasks) {
                const signature = `${task.lastRunAt ?? ""}:${task.lastRunStatus ?? ""}`;
                const before = taskStates.get(task.id);
                if (before !== undefined && task.lastRunStatus === "failed" && before !== signature) {
                  inOrder(`task:${task.id}`, () => notifyDispatchFailed(task));
                }
                nextStates.set(task.id, signature);
              }
              taskStates.clear();
              for (const [id, signature] of nextStates) taskStates.set(id, signature);
              routineTasks = tasks;
            });
            // If this half of the connection ends, the map is stale immediately. Reconnect both
            // streams: an alert attributed from the old snapshot could name the wrong routine.
            taskStream.done.then(
              () => {
                routineTasks = [];
                if (!stopped) log("push: T3 task stream ended; reconnecting");
                try {
                  stream?.cancel();
                } catch {}
                wake();
              },
              (error) => {
                routineTasks = [];
                if (!stopped) log(`push: T3 task stream ended: ${(error as Error).message}`);
                try {
                  stream?.cancel();
                } catch {}
                fail(error);
              },
            );
          }
          stream = client.stream("orchestration.subscribeShell", { omitIdleSubagents: true }, (event) =>
            handle(event as ShellEvent),
          );
          stream.done.then(wake, fail);
        });
      } catch (error) {
        if (!stopped) log(`push: T3 shell stream ended: ${(error as Error).message}`);
      } finally {
        linkDown();
        stream = null;
        try {
          taskStream?.cancel();
        } catch {}
        taskStream = null;
      }
      if (stopped) break;
      await new Promise<void>((resolve) => {
        timer = setTimeout(resolve, retryMs);
        timer.unref?.();
      });
    }
  }

  return {
    stuck: notices.stuck, // The watchdog's word, from the gateway's scan (#57)
    missed: createMissedNotice({
      send: (payload) => send(payload as PushPayload),
      bots,
      alerts: routines?.alerts,
      identity: (owner) => botIdentity(owner as Bot),
      log,
    }), // a routine's missed run, from the history (#58)
    start() {
      if (!started) started = run();
      return started;
    },
    stop() {
      stopped = true;
      try {
        stream?.cancel();
      } catch {}
      try {
        taskStream?.cancel();
      } catch {}
      if (timer) clearTimeout(timer);
      if (linkTimer) clearTimeout(linkTimer);
    },
  };
}
