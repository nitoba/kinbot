// fork (#63): answering a request takes it off Needs you on every client within 2 seconds. Two clients are two sockets
// on the gateway's T3 stream, the stream every page reads its Needs you list from (the shell: each thread's pending request).
// Client A answers; client B only watches. Both must see the thread stop waiting, and the web's own Needs you rules
// (`workState` and `needsItems`, the ones the page, the board and the sidebar's count read) must stop listing it. Real
// gateway, fake T3, no real T3 or `~/.threebot`.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createFixture } from "./fixture.mts";

// The page's own rules. web/ has its own type check (its imports have no file extensions, which this folder's check refuses), so
// they are loaded by URL and typed here by what the test uses.
const needsRules: {
  needsItems(rows: unknown[], now: number, dismissed: Record<string, string>): { id: string }[];
} = await import(new URL("../web/src/lib/fork/needsYou.ts", import.meta.url).href);
const overview: { workState(shell: unknown): Record<string, unknown> | undefined } = await import(
  new URL("../web/src/lib/workOverview.ts", import.meta.url).href
);
const { needsItems } = needsRules;
const { workState } = overview;

/** The RPC frame's discriminator, spelled out once. */
const TAG = "_tag";

/** Under this, a person sees it as "at once"; the issue's bar. */
const WITHIN_MS = 2000;

type Shell = {
  id: string;
  archivedAt?: string | null;
  pendingRuntimeRequest?: { id: string; kind: string } | null;
  [key: string]: unknown;
};

/** One page's view: a socket on the gateway that holds the latest shell snapshot, like the store does. */
async function client(url: string) {
  const socket = new WebSocket(url.replace(/^http/, "ws") + "/t3/ws");
  const threads = new Map<string, Shell>();
  const waiters: (() => void)[] = [];
  let snapshots = 0;
  let nextId = 1;
  const pending = new Map<string, (exit: { ok: boolean; value?: unknown }) => void>();
  socket.addEventListener("message", (event) => {
    const frames = JSON.parse(String(event.data));
    for (const frame of Array.isArray(frames) ? frames : [frames]) {
      if (frame[TAG] === "Chunk") {
        socket.send(JSON.stringify({ [TAG]: "Ack", requestId: String(frame.requestId) }));
        for (const value of frame.values) {
          if (value.kind !== "snapshot" || !value.snapshot) continue;
          snapshots++;
          threads.clear();
          for (const thread of value.snapshot.threads) threads.set(thread.id, thread);
          for (const wake of waiters.splice(0)) wake();
        }
      } else if (frame[TAG] === "Exit") {
        pending.get(String(frame.requestId))?.({ ok: frame.exit[TAG] === "Success", value: frame.exit.value });
        pending.delete(String(frame.requestId));
      }
    }
  });
  await new Promise<void>((resolve, reject) => {
    socket.addEventListener("open", () => resolve(), { once: true });
    socket.addEventListener("error", () => reject(new Error("the gateway refused the socket")), { once: true });
  });
  socket.send(
    JSON.stringify({
      [TAG]: "Request",
      id: String(nextId++),
      tag: "orchestration.subscribeShell",
      payload: { omitIdleSubagents: true },
      headers: [],
    }),
  );
  const changed = () => new Promise<void>((resolve) => waiters.push(resolve));
  /** Resolves when `ready` holds for the current shell, as soon as a snapshot makes it so. Returns the time it took. */
  const until = async (ready: () => boolean, what: string, limit = 10_000) => {
    const started = performance.now();
    const deadline = setTimeout(() => waiters.splice(0).forEach((wake) => wake()), limit);
    try {
      while (!ready()) {
        if (performance.now() - started > limit) assert.fail(`${what}: not within ${limit} ms`);
        await changed();
      }
    } finally {
      clearTimeout(deadline);
    }
    return performance.now() - started;
  };
  return {
    threads,
    until,
    get snapshots() {
      return snapshots;
    },
    /** A command through this page's own socket, as the card's button sends it. */
    dispatch(command: Record<string, unknown>) {
      const id = String(nextId++);
      return new Promise<{ ok: boolean; value?: unknown }>((resolve) => {
        pending.set(id, resolve);
        socket.send(
          JSON.stringify({
            [TAG]: "Request",
            id,
            tag: "orchestration.dispatchCommand",
            payload: { commandId: crypto.randomUUID(), ...command },
            headers: [],
          }),
        );
      });
    },
    /** What Needs you lists for this page right now, by the web's own rules. */
    needs() {
      const rows = [...threads.values()].flatMap((thread) => {
        const state = workState(thread);
        return state
          ? [
              {
                id: thread.id,
                title: String(thread.title ?? thread.id),
                bot: { slug: "x", name: "x" },
                inApp: true,
                ...state,
              },
            ]
          : [];
      });
      return needsItems(rows, Date.now(), {}).map((item) => item.id);
    },
    close: () => socket.close(),
  };
}

test("answering a request takes it off Needs you on every client within 2 seconds", { timeout: 60_000 }, async (t) => {
  const fixture = await createFixture({ scenario: "needs-you" });
  const phone = await client(fixture.url);
  const desktop = await client(fixture.url);
  try {
    const target = "thread-alpha";
    for (const page of [phone, desktop])
      await page.until(() => page.needs().includes(target), "the request is listed before it is answered");
    const waiting = desktop.threads.get(target)?.pendingRuntimeRequest;
    assert.equal(waiting?.kind, "command", "the fixture's approval");
    const others = phone.needs().filter((id) => id !== target);

    // The phone answers. The clock starts when it sends.
    const sentAt = performance.now();
    const answered = await phone.dispatch({
      type: "runtime-request.respond",
      threadId: target,
      requestId: waiting!.id,
      decision: "accept",
    });
    assert.equal(answered.ok, true, "the gateway took the answer");

    // Both pages stop listing it, and neither loses anything else.
    const gone = await Promise.all(
      [phone, desktop].map(async (page) => {
        await page.until(() => !page.needs().includes(target), "the answered request leaves Needs you", WITHIN_MS);
        return performance.now() - sentAt;
      }),
    );
    t.diagnostic(`left Needs you after ${gone.map((took) => Math.round(took)).join(" ms and ")} ms (phone, desktop)`);
    for (const took of gone)
      assert.ok(took < WITHIN_MS, `left Needs you in ${Math.round(took)} ms, under ${WITHIN_MS}`);
    for (const page of [phone, desktop]) {
      assert.equal(page.threads.get(target)?.pendingRuntimeRequest ?? null, null, "the shell no longer says it waits");
      assert.deepEqual(page.needs(), others, "everything else is still listed");
    }
  } finally {
    phone.close();
    desktop.close();
    await fixture.close();
  }
});

test("a request answered a second time is refused and leaves Needs you as it was", { timeout: 60_000 }, async () => {
  const fixture = await createFixture({ scenario: "needs-you" });
  const page = await client(fixture.url);
  try {
    await page.until(() => page.needs().includes("thread-alpha"), "listed");
    const requestId = page.threads.get("thread-alpha")!.pendingRuntimeRequest!.id;
    const command = { type: "runtime-request.respond", threadId: "thread-alpha", requestId, decision: "accept" };
    assert.equal((await page.dispatch(command)).ok, true);
    await page.until(() => !page.needs().includes("thread-alpha"), "answered");
    // Another device that still shows the old card presses too: T3 says no, and nothing comes back.
    assert.equal((await page.dispatch(command)).ok, false, "a request can be answered once");
    assert.equal(page.needs().includes("thread-alpha"), false);
  } finally {
    page.close();
    await fixture.close();
  }
});
