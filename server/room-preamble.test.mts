import assert from "node:assert/strict";
import { test } from "node:test";
import { roomMessageWords, roomSnippetWords, roomThreadIds, USER_ADDRESS, USER_MESSAGE } from "./room-preamble.mts";
import { promptFor } from "./room-turn.mts";
import type { Room, RoomMember } from "./rooms.mts";

const names: Record<string, string> = { alpha: "Alpha", beta: "Beta" };
const member = (slug: string) => ({ slug, threadId: `thread-${slug}`, status: "ready" }) as unknown as RoomMember;
const room = (extra: Partial<Room> = {}) =>
  ({
    id: "room-infra",
    name: "infra",
    description: "",
    guidance: "",
    settings: { mode: "panel" },
    members: [member("alpha"), member("beta")],
    formerMembers: [],
    parentId: null,
    ...extra,
  }) as unknown as Room;
type Variant = { room?: Room; lines?: string[]; replyTo?: string; files?: boolean; fromKey?: string };
const prompt = (text: string, options: Variant = {}) =>
  promptFor({
    room: options.room ?? room(),
    member: member("alpha"),
    message: {
      text,
      replyTo: options.replyTo ?? null,
      fromKey: options.fromKey,
      attachments: options.files ? [{ name: "plan.pdf", type: "file" } as never] : [],
    },
    lines: options.lines ?? [],
    nameOf: (slug) => names[slug] ?? slug,
  });

const words = "Back up the db tonight.\nThen ping me";
const discussion = room({
  id: "room-backup",
  name: "infra › Backup failure",
  parentId: "room-infra",
  members: [member("alpha")],
});
/** Every part promptFor can add: each mode, history, a reply, files, the room's description and guidance, a discussion. */
const variants: Variant[] = [
  {},
  { room: room({ settings: { mode: "roundtable" } as Room["settings"] }) },
  { room: discussion },
  { room: room({ ...discussion, settings: { mode: "roundtable" } as Room["settings"] }) },
  { lines: ["User: is the backup done?", "Beta: [replying to User] not yet"] },
  { replyTo: "message-1" },
  { fromKey: "discord" },
  { files: true },
  { room: room({ description: "Servers and backups", guidance: "Be brief" }) },
  {
    room: room({
      description: "Servers and backups",
      guidance: "Be brief",
      settings: { mode: "roundtable" } as Room["settings"],
    }),
    lines: ["User: is the backup done?", "Beta: [replying to User] not yet"],
    replyTo: "message-1",
    files: true,
  },
];

test("a room member's message shows only the person's words, in every variant of the frame", () => {
  for (const variant of variants) {
    const framed = prompt(words, variant);
    assert.ok(framed.includes("You are Alpha"), framed);
    assert.equal(roomMessageWords(framed), words);
    // Files with no message leave nothing of the frame.
    assert.equal(roomMessageWords(prompt("", { ...variant, files: true })), "");
  }
});

test("a message the user typed into a room member's thread comes back as it is", () => {
  for (const text of ["ok", "message:\nfix the build", "Summary below.\nYou are Bob, in a room with the user and me"])
    assert.equal(roomMessageWords(text), text);
});

/** T3's `buildSearchSnippet` around a match at `match`: one line, from a word just before it, "…" where it cuts. */
function snippetAt(text: string, match: number) {
  let start = Math.max(0, match - 24);
  const word = text.slice(start, match).search(/\s/);
  if (start > 0 && word !== -1) start += word + 1;
  const shown = text
    .slice(start, start + 480)
    .replace(/\*\*|`+/g, "")
    .replace(/\s+/g, " ")
    .trim();
  const end = Math.min(shown.length, 238);
  const cut = end < shown.length || start + 480 < text.length;
  return { start, stop: start + end, snippet: `${start > 0 ? "…" : ""}${shown.slice(0, end)}${cut ? "…" : ""}` };
}

const long =
  "Back up the db tonight, then check every pool on the second server, ".repeat(6) + "and ping me when it is done.";

test("a search snippet from anywhere in a room member's message shows the person's words, or nothing", () => {
  // Words that end like a line of the frame ("to add.", "here.", "message.") or quote it stay found (review, 2026-12-06).
  const echoes = [
    "We shipped it. Nothing else to add. Next week we migrate billing.",
    "I'll be over there. Otherwise answer here. Ping me when the deploy is done.",
    "Read my last message. Then restart the worker please.",
    "Please keep it short and in a room with the user only.",
  ];
  for (const said of [words, long, ...echoes]) {
    for (const variant of variants) {
      // Spacing collapsed up front, so a window's offsets are the snippet's.
      const framed = prompt(said, variant).replace(/\s+/g, " ");
      const flat = said.replace(/\s+/g, " ");
      const from = framed.indexOf(`${USER_MESSAGE} ${flat}`) + USER_MESSAGE.length + 1;
      const to = from + flat.length;
      for (let match = 0; match < framed.length; match++) {
        if (match > 0 && framed[match - 1] !== " ") continue;
        const { start, stop, snippet } = snippetAt(framed, match);
        const label = `${match}: ${JSON.stringify(snippet)}`;
        if (start < to && stop > from) {
          // A snippet that reaches the words shows them, and only them, with "…" where it cuts them.
          const kept = framed.slice(Math.max(start, from), Math.min(stop, to)).trim();
          const expected = `${start >= from ? "…" : ""}${kept}${stop <= to + 1 && stop < framed.length ? "…" : ""}`;
          assert.equal(roomSnippetWords(snippet), expected, label);
        } else {
          // A snippet of the frame alone (rules, history, description, files, the turn) has no words to show.
          assert.equal(roomSnippetWords(snippet), "", label);
        }
      }
      // With no message, no snippet shows anything.
      const filesOnly = prompt("", { ...variant, files: true }).replace(/\s+/g, " ");
      for (let match = 0; match < filesOnly.length; match++)
        if (match === 0 || filesOnly[match - 1] === " ")
          assert.equal(roomSnippetWords(snippetAt(filesOnly, match).snippet), "", snippetAt(filesOnly, match).snippet);
    }
  }
});

test("the snippets the review found leaking show nothing", () => {
  for (const snippet of [
    "…ecent room: User: is the backup done? Be…",
    "…ou have nothing to add. Servers and backups Teammates in this…",
    "…he user attached: plan.pdf (file). The …",
  ])
    assert.equal(roomSnippetWords(snippet), "", snippet);
  // A big room's names push the frame's long wording out of the window that opens the message.
  const crowd = ["beta", "atlas", "devops", "saude", "finance", "writer", "research", "marketing", "legal"];
  const big = prompt(words, { room: room({ members: [member("alpha"), ...crowd.map(member)] }) }).replace(/\s+/g, " ");
  assert.equal(roomSnippetWords(snippetAt(big, 0).snippet), "", snippetAt(big, 0).snippet);
});

test("words that start with the end of a frame label stay found", () => {
  for (const snippet of [
    "…room: the big one on the third floor, not the small one by the kitchen. It's your turn, Alpha.",
    "…attached: the logs from last night and the crash dump from the worker. It's your turn, Alpha.",
  ])
    assert.equal(roomSnippetWords(snippet), snippet.slice(0, snippet.indexOf(" It's your turn")), snippet);
});

test("room threads are every member thread of every room, discussions and former members included", () => {
  const channel = room({ formerMembers: [{ ...member("gamma"), removedAt: "2026-12-01" }] as Room["formerMembers"] });
  const child = room({
    id: "room-backup",
    parentId: "room-infra",
    members: [member("delta"), { ...member("eps"), threadId: null }],
  });
  assert.deepEqual(roomThreadIds([channel, child]).toSorted(), [
    "thread-alpha",
    "thread-beta",
    "thread-delta",
    "thread-gamma",
  ]);
});

test("the line that teaches a bot to write @user is frame too: a snippet of it shows nothing", () => {
  assert.equal(roomSnippetWords(USER_ADDRESS.slice(20, 120)), "");
  assert.equal(roomSnippetWords(`…${USER_ADDRESS.slice(-50)} Servers and backups Teammates in this…`), "");
});
