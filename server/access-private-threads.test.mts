// (organizations stage 3, security) A private chat's thread is its engine's alone: the routes an admin's `chat.manage` reaches
// (`/api/bots/:slug/chats/:thread/ensure|reopen`, a new chat that names a thread, `/api/access/threads/:thread/ensure`) answer 404
// for one, and never touch it. Any other thread works as before.
import assert from "node:assert/strict";
import type { IncomingMessage, ServerResponse } from "node:http";
import { test } from "node:test";
import type { AccessReconciler } from "./access-levels.mts";
import { createAccessRoutes } from "./access-routes.mts";

const PRIVATE = "thread-dm_aaaaaaaaaa";

function desk() {
  const touched: string[] = [];
  const said: { status?: number }[] = [];
  const routes = createAccessRoutes({
    marks: { ownersLevel: (_slug, now) => now, changingLevel: (_slug, _change, _current, _kept, work) => work() },
    levelOf: async () => null,
    reconciler: {
      ensureChat: async (_slug: string, threadId: string) => (touched.push(`ensure ${threadId}`), "approval-required"),
      reopenChat: async (_slug: string, threadId: string) => void touched.push(`reopen ${threadId}`),
      ensureThread: async (threadId: string) => (touched.push(`thread ${threadId}`), "approval-required"),
      createChat: async (_slug: string, input: { threadId?: string }) => (
        touched.push(`create ${input.threadId ?? "new"}`),
        { threadId: input.threadId ?? "fresh" }
      ),
    } as unknown as AccessReconciler,
    send: (_res, status) => void said.push({ status }),
    readBody: async (req) => (req as IncomingMessage & { body?: unknown }).body,
    requireJson: () => {},
    checkOrigin: () => true,
    privateThread: async (threadId) => threadId === PRIVATE,
  });
  const post = async (pathname: string, body?: unknown) => {
    const req = { method: "POST", body } as unknown as IncomingMessage;
    assert.equal(await routes.handle(req, {} as ServerResponse, new URL(pathname, "http://x")), true);
    return said.at(-1)!.status;
  };
  return { post, touched };
}

test("security: an admin's chat routes never ensure, reopen or adopt a private chat's thread", async () => {
  const { post, touched } = desk();
  assert.equal(await post(`/api/bots/alpha/chats/${PRIVATE}/ensure`), 404);
  assert.equal(await post(`/api/bots/alpha/chats/${PRIVATE}/reopen`), 404);
  assert.equal(await post(`/api/access/threads/${PRIVATE}/ensure`), 404);
  assert.equal(await post(`/api/bots/alpha/chats`, { threadId: PRIVATE }), 404);
  assert.deepEqual(touched, [], "nothing reached the reconciler");
  // Any other thread, as before.
  assert.equal(await post(`/api/bots/alpha/chats/thread-mine/ensure`), 200);
  assert.equal(await post(`/api/bots/alpha/chats/thread-mine/reopen`), 200);
  assert.equal(await post(`/api/access/threads/thread-mine/ensure`), 200);
  assert.equal(await post(`/api/bots/alpha/chats`, {}), 201);
  assert.deepEqual(touched, ["ensure thread-mine", "reopen thread-mine", "thread thread-mine", "create new"]);
});
