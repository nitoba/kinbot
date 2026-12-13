// (#302) Turning link previews off stops every fetch, and a picture leaves with headers that keep it a picture.
import assert from "node:assert/strict";
import type { IncomingMessage, ServerResponse } from "node:http";
import { test } from "node:test";
import { createLinkPreviewRoutes } from "./link-preview-routes.mts";

const call = async (on: boolean, path: string) => {
  const asked: string[] = [];
  let sent: { status: number; body: unknown; headers?: Record<string, string> } | null = null;
  const routes = createLinkPreviewRoutes({
    enabled: async () => on,
    previews: {
      preview: async (url) => {
        asked.push(`preview ${url}`);
        return { url: String(url), site: "example.com", title: "T", description: "", image: true };
      },
      image: async (url) => {
        asked.push(`image ${url}`);
        return Buffer.from("webp");
      },
    },
    send: (_res, status, body, headers) => {
      sent = { status, body, headers };
    },
  });
  const url = new URL(path, "http://kinbot.localhost");
  const handled = await routes.handle({ method: "GET" } as IncomingMessage, {} as ServerResponse, url);
  return {
    handled,
    asked,
    sent: sent as unknown as { status: number; body: unknown; headers?: Record<string, string> },
  };
};

test("with previews off nothing is fetched", async () => {
  for (const path of [
    "/api/link-preview?url=https://example.com/",
    "/api/link-preview/image?url=https://example.com/",
  ]) {
    const { handled, asked, sent } = await call(false, path);
    assert.equal(handled, true);
    assert.equal(sent.status, 404);
    assert.deepEqual(asked, []);
  }
});

test("on, the card and its picture, the picture with a closed CSP and nosniff", async () => {
  const card = await call(true, "/api/link-preview?url=https://example.com/");
  assert.equal(card.sent.status, 200);
  assert.deepEqual(card.asked, ["preview https://example.com/"]);
  const picture = await call(true, "/api/link-preview/image?url=https://example.com/");
  assert.equal(picture.sent.headers?.["content-type"], "image/webp");
  assert.equal(picture.sent.headers?.["content-security-policy"], "default-src 'none'");
  assert.equal(picture.sent.headers?.["x-content-type-options"], "nosniff");
  assert.equal((await call(true, "/api/other")).handled, false);
});
