// (#63) a push about an approval always leads to the card that has the buttons. The notification itself carries no
// Approve and Decline actions on purpose (docs/internals.md, "Notifications"): an approval answered from a lock screen would be
// answered unseen, with the command off the screen. So the contract is: it says what is asked, it names the exact chat
// (a side chat or a helper's chat has its own thread), and tapping it opens that chat, where the card is.
import assert from "node:assert/strict";
import test from "node:test";
import { createPushNotifier } from "./push.mts";

const bot = {
  slug: "alpha",
  name: "Alpha",
  projectId: "project",
  mainThreadId: "main",
  notifications: true,
  hidden: false,
};
const until = async (check: () => boolean) => {
  for (let i = 0; i < 400 && !check(); i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
};

async function waitingPush(threadId: string, request: { id: string; kind: string }) {
  let handler: ((event: unknown) => void) | null = null;
  const sent: Record<string, unknown>[] = [];
  const notifier = createPushNotifier({
    connect: async () =>
      ({
        stream(_tag: string, _payload: unknown, onItem: (event: unknown) => void) {
          handler = onItem;
          return { done: new Promise<void>(() => {}), cancel: () => {} };
        },
      }) as never,
    bots: async () => [bot as never],
    send: async (payload) => {
      sent.push(payload as never);
    },
    retryMs: 60_000,
    log: () => {},
  });
  void notifier.start();
  await new Promise((resolve) => setImmediate(resolve));
  const thread = (pending: unknown) => ({
    id: threadId,
    projectId: "project",
    status: "waiting",
    activityRunStatus: "waiting",
    tags: ["kinbot:chat"],
    pendingRuntimeRequest: pending,
    updatedAt: "2026-12-08T10:00:00.000Z",
  });
  handler!({ kind: "snapshot", snapshot: { threads: [thread(null)] } });
  handler!({ kind: "thread.updated", thread: thread({ ...request, blocking: true }) });
  await until(() => sent.length > 0);
  notifier.stop();
  return sent;
}

for (const [kind, words] of [
  ["command", /run a command/],
  ["file-change", /change files/],
  ["file-read", /read files/],
  ["permission", /use a tool/],
  ["mcp-elicitation", /connected app/],
] as const)
  test(`a push for a ${kind} approval says what is asked and opens the chat that holds its card`, async () => {
    const [push] = await waitingPush("chat-7", { id: "r1", kind });
    assert.ok(push, "the push went out");
    assert.equal(push.kind, "waiting");
    assert.match(String(push.body).toLowerCase(), words);
    assert.equal(push.url, "/?bot=alpha&thread=chat-7", "the exact chat, not only the bot");
    assert.equal(push.tag, "waiting:alpha:chat-7", "one notice per chat, replaced by its resolution");
    assert.equal(push.thread, "chat-7");
    assert.equal(
      "actions" in push,
      false,
      "no approve button on a lock screen: the card is where the command is shown",
    );
  });

test("a push for the bot's main chat opens the bot", async () => {
  const [push] = await waitingPush("main", { id: "r1", kind: "command" });
  assert.equal(push.url, "/?bot=alpha&thread=main");
  assert.equal("thread" in push, false);
});
