// The pictures, videos and sounds a bot shows in a message, written as `![name](file)` or as links: in its chat, a room and a topic, for
// its own files, ones it left elsewhere on its computer and those of a room's project folder.
import assert from "node:assert/strict";
import { after, afterEach, beforeEach, test } from "node:test";
import { moduleEnv } from "./harness.mts";
import { messageMediaPath, workspaceLinkPath } from "../src/lib/workspaceLinks.ts";

const ROOT = "/home/sam/bots/dev";
const env = await moduleEnv(
  "message-media",
  (path) => `export { MessageMedia } from ${path("components/MessageMedia.tsx")};
export { MessageFileStack } from ${path("components/MessageFileStack.tsx")};
export { RoomWords } from ${path("components/kinbot/RoomWords.tsx")};
export { WorkspaceFileContext } from ${path("lib/workspaceFile.ts")};
export { useApp } from ${path("store.ts")};
export { t3 } from ${path("lib/t3.ts")};`,
);
const { h, act } = env;
const { MessageMedia, MessageFileStack, RoomWords, WorkspaceFileContext, useApp, t3 } = env.mod as any;
after(() => env.close());

let signed: { _tag: string; path: string }[] = [];
let gone: string[] = [];
let inFolder: Record<string, string> = {};
beforeEach(() => {
  signed = [];
  gone = [];
  inFolder = {};
  t3.call = async (_tag: string, { resource }: { resource: { _tag: string; path: string } }) => {
    if (gone.includes(resource.path)) throw new Error("Media file was not found.");
    signed.push(resource);
    return { relativeUrl: `/signed/${resource.path}` };
  };
  globalThis.fetch = (async (input: unknown) => {
    const url = new URL(String(input), "http://message-media.test");
    if (!url.pathname.endsWith("/folder/files")) return new Response("", { status: 404 });
    const files = url.searchParams.getAll("path").flatMap((asked) =>
      inFolder[asked] ? [{ asked, path: inFolder[asked], kind: "video", size: 1, url: `/api/rooms/r/folder/file?path=${inFolder[asked]}` }] : [],
    ); // prettier-ignore
    return Response.json({ files });
  }) as typeof fetch;
  useApp.setState({ bots: { dev: { slug: "dev", name: "Dev", workspaceRoot: ROOT, mainThreadId: "main", color: "teal" } } });
}); // prettier-ignore
afterEach(() => env.unmount());

const settle = () => act(async () => new Promise<void>((resolve) => setTimeout(resolve, 30)));
const media = async (src: string, alt = "Clip") => {
  await env.unmount();
  const workspace = { workspaceRoot: ROOT, threadId: "main", openFile() {} };
  await env.mount(h(WorkspaceFileContext, { value: workspace }, h(MessageMedia, { src, alt })));
  await settle();
};
const words = async (text: string, room: object = { id: "r" }) => {
  await env.unmount();
  await env.mount(h(RoomWords, { room, member: { slug: "dev", threadId: "dev-room" }, bots: [], text, className: "md" }));
  await settle();
}; // prettier-ignore
const src = (tag: string) => document.querySelector(tag)?.getAttribute("src") ?? null;
/** No picture asks this app for a file of the computer, which is what a broken one is. */
const nothingBroken = () => {
  for (const one of document.querySelectorAll("img, video, audio"))
    assert.match(one.getAttribute("src") ?? "", /^(\/t3\/|\/api\/rooms\/|https:|blob:)/);
};

test("a path names one of the bot's files, by either name of the home folder, or media anywhere on its computer", () => {
  assert.equal(workspaceLinkPath("/var/home/sam/bots/dev/out/a.pdf", ROOT), "out/a.pdf");
  assert.equal(workspaceLinkPath("/home/sam/bots/dev/out/a.pdf", `/var${ROOT}`), "out/a.pdf");
  assert.equal(workspaceLinkPath("/var/home/sam/other/a.pdf", ROOT), null);
  assert.equal(messageMediaPath("out/clip.mp4", ROOT), "out/clip.mp4");
  assert.equal(messageMediaPath("/tmp/out/my%20clip.mp4", ROOT), "/tmp/out/my clip.mp4");
  assert.equal(messageMediaPath("file:///tmp/../tmp/shot.png", ROOT), "/tmp/shot.png");
  for (const href of ["/etc/passwd", "/tmp/notes.md", "/api/rooms/r/a.png", "/t3/x.png", "https://a.test/x.png", "//a.test/x.png", "../x.png", "/tmp/x.png?y"])
    assert.equal(messageMediaPath(href, ROOT), null, href);
}); // prettier-ignore

test("a video or a sound written as a picture plays, and a picture is a picture", async () => {
  await media("library/clip.mp4");
  assert.equal(src("video"), "/t3/signed/library/clip.mp4#t=0.001");
  assert.ok(document.querySelector("video")!.hasAttribute("controls"));
  assert.equal(document.querySelector("video")!.getAttribute("aria-label"), "Clip");
  assert.deepEqual(signed.at(-1), { _tag: "media-file", threadId: "main", path: "library/clip.mp4" });
  await media("library/tone.mp3");
  assert.equal(src("audio"), "/t3/signed/library/tone.mp3");
  await media("library/shot.png");
  assert.equal(src("img"), "/t3/signed/library/shot.png");
  assert.equal(document.querySelectorAll("video, audio").length, 0);
  await media("https://a.test/film.webm?x=1");
  assert.equal(src("video"), "https://a.test/film.webm?x=1#t=0.001");
});

test("one left outside the bot's folder is asked of T3 by its whole path", async () => {
  await media("/tmp/out/shot.png");
  assert.equal(signed.at(-1)!._tag, "media-file");
  assert.equal(signed.at(-1)!.path, "/tmp/out/shot.png");
  nothingBroken();
  await media("/tmp/out/clip.mp4");
  assert.equal(signed.at(-1)!.path, "/tmp/out/clip.mp4");
  nothingBroken();
});

test("one that is gone says so and can be tried again", async () => {
  gone = ["library/clip.mp4"];
  await media("library/clip.mp4");
  assert.equal(document.querySelectorAll("video").length, 0);
  assert.match(document.querySelector("[role=status]")!.textContent!, /Couldn't load Clip/);
  gone = [];
  await env.click(env.buttonNamed("Retry"));
  await settle();
  assert.ok(src("video"));
  // It had an address and doesn't play.
  await act(async () => document.querySelector("video")!.dispatchEvent(new env.window.Event("error")));
  assert.match(document.body.textContent!, /Couldn't load Clip/);
  // Another site's picture is its address then.
  await media("https://a.test/gone.png", "Chart");
  await act(async () => document.querySelector("img")!.dispatchEvent(new env.window.Event("error")));
  assert.equal(document.querySelector("a")!.getAttribute("href"), "https://a.test/gone.png");
  assert.equal(document.querySelectorAll("img").length, 0);
});

test("under a message, a file that doesn't come has its name and not a broken picture", async () => {
  gone = ["library/a.png"];
  const workspace = { workspaceRoot: ROOT, threadId: "main", openFile() {} };
  await env.mount(h(WorkspaceFileContext, { value: workspace }, h(MessageFileStack, { text: "[chart](library/a.png) [film](/tmp/b.mp4)" }))); // prettier-ignore
  await settle();
  assert.match(document.body.textContent!, /chart/);
  assert.equal(document.querySelectorAll("img").length, 0);
  assert.equal(src("video"), "/t3/signed//tmp/b.mp4#t=0.001");
});

test("in a room and a topic a bot's pictures and videos are shown, and its files open there", async () => {
  await words("Look:\n\n![Chart](out/chart.png)\n\n![Film](/tmp/film.mp4)\n\nAnd [the notes](out/notes.md), [a video](out/two.mp4), [the host](/etc/hosts.conf).");
  nothingBroken();
  assert.deepEqual(signed.map((one) => one.path).toSorted(), ["/tmp/film.mp4", "out/chart.png", "out/two.mp4"]);
  assert.ok(signed.every((one: any) => one.threadId === "dev-room"), "by the bot's conversation in that room");
  assert.equal(document.querySelectorAll("video").length, 2);
  assert.equal(env.buttonNamed("the notes")!.tagName, "BUTTON");
  assert.equal(document.querySelectorAll('a[href*="etc"], a[href*="notes"]').length, 0, "no address of the app's");
  assert.match(document.body.textContent!, /the host/);
  await env.click(env.buttonNamed("a video"));
  await settle();
  assert.ok(document.querySelector('[role="dialog"] video'));
}); // prettier-ignore

test("in a room with a project folder a file is looked for there first, then in the bot's own", async () => {
  inFolder = { "renders/film.mp4": "renders/film.mp4" };
  await words("![Film](renders/film.mp4)", { id: "r", folder: { usable: true, path: "/work/video" } });
  assert.equal(src("video"), "/api/rooms/r/folder/file?path=renders/film.mp4#t=0.001");
  assert.deepEqual(signed, []);
  await words("![Mine](out/mine.mp4)", { id: "r", folder: { usable: true, path: "/work/video" } });
  assert.equal(src("video"), "/t3/signed/out/mine.mp4#t=0.001");
});

test("a bot that isn't there any more leaves a picture's words", async () => {
  useApp.setState({ bots: {} });
  await words("![Chart](out/chart.png)");
  assert.equal(document.querySelectorAll("img").length, 0);
  assert.match(document.body.textContent!, /Chart/);
});
