// (organizations stage 2.5, 2.6, 2.7) How the gateway serves a room to a person, read from the code: behind the gate, with the person's
// own view, and a progress that is built from the tool rows' types and names alone.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const source = (name: string) => readFileSync(path.join(here, name), "utf8");
const gateway = source("gateway.mts");
const handler = gateway.slice(gateway.indexOf("const server = http.createServer("));
const code = (name: string) =>
  source(name)
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "")
    .replace(/\s\/\/ .*$/gm, "");

test("the live channel, the files and the person's room answer after the gate, and the live channel asks the gate again", () => {
  const checked = handler.indexOf("gate.check(req, url)");
  const files = handler.indexOf("roomFilesRoutes.handle(req, res, url)");
  const rooms = handler.indexOf("roomRoutes.handle(req, res, url,");
  assert.ok(checked > 0 && files > checked && rooms > files, "files before the room's own routes, both after the gate");
  assert.match(handler, /roomRoutes\.handle\(req, res, url, \{[^}]*person: personPresenterFor\(req\)/);
  const live = handler.slice(handler.indexOf('p === "/api/room-live"'));
  assert.ok(
    handler.indexOf('p === "/api/room-live"') > handler.indexOf("account?.hold(req, res)"),
    "a connection ends with its device",
  );
  assert.match(
    live.slice(0, 900),
    /gate\.check\(req, url\)[\s\S]*viewerOf\(req\)/,
    "who it is, asked again, each look",
  );
  assert.match(gateway, /roomParent: async \(id\) => \(await rooms\.get\(id\)\)\?\.parentId/);
  assert.match(gateway, /isBusy: \(id\) => roomEngine\.isBusy\(id\)/);
  // A bot's question reaches a person cut to safe text and masked, and an answer is told to the people looking at the room at once.
  assert.match(
    gateway,
    /questions: async \(threadId, requestId\) => \{\s*const asked = readQuestions\(await roomReplies\.questionsOf\(threadId, requestId\)\);\s*return \{ view: masker\.maskValue\(asked\.view\), sends: asked\.sends \};/,
  );
  assert.match(handler, /answerSection === "requests" &&\s*answerRoom\s*\)\s*roomLive\.poke\(answerRoom\)/);
  assert.match(gateway, /if \(event === "rooms"\) liveRooms\.current\?\.poke\(\)/);
});

test("the gateway makes T3's copy of a person's file with its own token, and serves T3's files only by an id a room recorded", () => {
  const files = gateway.slice(
    gateway.indexOf("const roomFiles = createRoomFiles("),
    gateway.indexOf("const roomFilesRoutes"),
  );
  assert.match(files, /authorization: `Bearer \$\{machine\.token\}`/);
  assert.ok(!/headers\.cookie|req\.headers/.test(files), "the person's session never goes to T3");
  assert.match(files, /redirect: "error"/);
  const own = code("room-files.mts");
  // `serve` reads T3 only for a file of a message of the room or one a reply of the room posted.
  assert.equal(own.split("t3.read(").length - 1, 2);
  assert.match(own, /for \(const turn of room\.turns\)[\s\S]{0,300}t3\.read\(file\.id, room\)/);
  assert.match(own, /replies\.botFile\(room, key\)[\s\S]{0,200}t3\.read\(bot\.id, room\)/);
  // The upload's name never reaches a path: files are named by the room's key, in a folder named by the room's id.
  assert.ok(!/path\.join\([^)]*(file|name)\.name/.test(own));
});

test("what a person is told of a bot's work is read from rows' types and names, never from what a row holds", () => {
  const replies = code("room-replies.mts");
  for (const field of ["input", "output", "command", "title", "arguments", "diff", "error", "content"])
    assert.ok(!new RegExp(`(?:item|row|run|recorded)\\??\\.${field}\\b`).test(replies), `${field} is never read`);
  assert.match(replies, /item\.toolName/);
  // Nothing of T3's ids goes out: a file is named by a key, a reply never carries a thread or run.
  const room = code("room-person-view.mts");
  assert.ok(
    !/threadId:|runId:|messageId:/.test(
      room.slice(room.indexOf("export function personRoom"), room.indexOf("export function personSummary")),
    ),
  );
  const view = replies.slice(replies.indexOf("export function personTurn"));
  assert.ok(
    !/runId|messageId|replyRunId|replyItemId|\.error/.test(view),
    "a turn's runs are slugs, statuses and times",
  );
});

test("what the live channel says and the files routes answer carry no thread", () => {
  const live = code("room-live.mts");
  assert.ok(!/(?:out\.push|write)\(\{[^}]*(?:threadId|runId|messageId)/.test(live), "an event is never given a thread");
  assert.ok(!/threadId/.test(code("room-files-routes.mts")));
  assert.ok(
    !/\bt3\b|t3rpc|environmentPool/i.test(live),
    "the live channel is given what it reads, and asks T3 for nothing itself",
  );
});
