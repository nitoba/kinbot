// The first run's "Take it on your phone" step (issue #288): what this computer can tell about the person's phone, so the
// step's three rows (scan, install, test notification) tick by themselves. A phone page says it exists with every presence
// heartbeat (and whether it runs as the installed app); a phone that allowed notifications has a subscription the push store
// marks as a phone's; the test push's worker says when it was shown. Memory only: after a restart the step asks again.
import type { IncomingMessage, ServerResponse } from "node:http";

/** A phone heard from in the last ten minutes counts as connected. */
export const PHONE_SEEN_MS = 10 * 60_000;
/** The test push's tag: the worker reports it back when it shows it. */
export const PHONE_TEST_TAG = "test:phone";
/** A test still on its way: the computer and the phone both open the step, and only one of them sends it. */
export const PHONE_TEST_WAIT_MS = 30_000;

export type PhoneStatus = {
  /** A phone opened Kinbot (lately), or holds a subscription. */
  seen: boolean;
  /** A phone page ran as the installed app. */
  installed: boolean;
  /** How many phones can get a push. */
  phones: number;
  /** The last test: when it went, and when the phone showed it (null until it does). */
  test: { sentAt: number; arrivedAt: number | null } | null;
};

export function createPhoneLink({ now = Date.now }: { now?: () => number } = {}) {
  let seenAt = 0;
  let installed = false;
  let test: PhoneStatus["test"] = null;
  return {
    /** A phone page's heartbeat. */
    seen(standalone: boolean) {
      seenAt = now();
      if (standalone) installed = true;
    },
    sent() {
      test = { sentAt: now(), arrivedAt: null };
    },
    /** The worker showed a push with this tag. Only the test's, and only once it went. */
    arrived(tag: unknown) {
      if (tag === PHONE_TEST_TAG && test && test.arrivedAt === null) test = { ...test, arrivedAt: now() };
    },
    /** A test went less than `PHONE_TEST_WAIT_MS` ago and hasn't shown yet. */
    pending() {
      return !!test && test.arrivedAt === null && now() - test.sentAt < PHONE_TEST_WAIT_MS;
    },
    status(phones: number): PhoneStatus {
      return { seen: phones > 0 || (seenAt > 0 && now() - seenAt < PHONE_SEEN_MS), installed, phones, test };
    },
  };
}

export type PhoneLink = ReturnType<typeof createPhoneLink>;

type Push = {
  phoneEndpoints(): Promise<string[]>;
  send(
    message: { title: string; body: string; tag: string; url: string; icon?: string; timestamp?: number },
    options: { endpoint: string },
  ): Promise<{ sent: number }>;
};

type Io = {
  send: (res: ServerResponse, status: number, body: unknown, headers?: Record<string, string>) => unknown;
  readBody: (req: IncomingMessage) => Promise<Record<string, unknown> | null | undefined>;
  /** (stage 2.8) Whether the server's owner asks: a person's worker is answered, but their push is not the owner's phone test. */
  isOwner?: (req: IncomingMessage) => boolean;
};

/**
 * `GET /api/phone` (the step's status), `POST /api/phone/test` (a test push to every phone) and `POST /api/push/received` (the
 * worker showed a push). Answers true when it handled the request.
 */
export function phoneRoutes(link: PhoneLink, push: Push, io: Io, words: () => { title: string; body: string }) {
  const noStore = { "cache-control": "no-store" };
  return async (req: IncomingMessage, res: ServerResponse, path: string): Promise<boolean> => {
    if (path === "/api/phone" && req.method === "GET") {
      io.send(res, 200, link.status((await push.phoneEndpoints()).length), noStore);
      return true;
    }
    if (path === "/api/phone/test" && req.method === "POST") {
      const again = (await io.readBody(req))?.again === true;
      const phones = await push.phoneEndpoints();
      // "Send again" always sends; the step's own first test doesn't go twice when two screens show the step.
      if (!phones.length || (link.pending() && !again)) {
        io.send(res, 200, { sent: 0, ...link.status(phones.length) }, noStore);
        return true;
      }
      link.sent();
      const { title, body } = words(); // in the owner's language at the time
      let sent = 0;
      for (const endpoint of phones) {
        const result = await push.send(
          {
            title,
            body,
            tag: PHONE_TEST_TAG,
            url: "/",
            icon: "/icon-192.png",
            timestamp: Date.now(),
          },
          { endpoint },
        );
        sent += result.sent;
      }
      io.send(res, 200, { sent, ...link.status(phones.length) }, noStore);
      return true;
    }
    if (path === "/api/push/received" && req.method === "POST") {
      const tag = (await io.readBody(req))?.tag;
      if (io.isOwner?.(req) ?? true) link.arrived(tag);
      io.send(res, 200, { ok: true }, noStore);
      return true;
    }
    return false;
  };
}
