import assert from "node:assert/strict";
import { test } from "node:test";
import { withoutRoomPreamble } from "./fork-room-preamble.mts";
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
    parentId: null,
    ...extra,
  }) as unknown as Room;
const prompt = (text: string, options: { room?: Room; lines?: string[]; replyTo?: string; files?: boolean } = {}) =>
  promptFor({
    room: options.room ?? room(),
    member: member("alpha"),
    message: {
      text,
      replyTo: options.replyTo ?? null,
      attachments: options.files ? [{ name: "plan.pdf", type: "file" } as never] : [],
    },
    lines: options.lines ?? [],
    nameOf: (slug) => names[slug] ?? slug,
  });

const words = "Back up the db tonight.\nThen ping me";

test("a room prompt shows only the person's words, in a channel and in a discussion", () => {
  const discussion = room({
    name: "infra › Backup failure",
    parentId: "room-infra",
    settings: { mode: "roundtable" } as Room["settings"],
    members: [member("alpha")],
  });
  for (const framed of [
    prompt(words),
    prompt(words, { room: discussion }),
    prompt(words, {
      room: room({ description: "Servers", guidance: "Be brief" }),
      lines: ["User: is the backup done?", "Beta: [replying to User] not yet"],
      replyTo: "message-1",
      files: true,
    }),
  ]) {
    assert.ok(framed.includes("You are Alpha"), framed);
    assert.equal(withoutRoomPreamble(framed), words);
  }
  // Files with no message leave nothing of the frame.
  assert.equal(withoutRoomPreamble(prompt("", { files: true })), "");
});

test("text that is not a room prompt comes back as it is", () => {
  for (const text of [
    "ok",
    "You are right",
    "You are welcome, in a room full of people",
    "The user is wrong",
    "Recent room changes:\n- moved the desk",
    "Done.\n\nYou are welcome",
    "keep it short",
    "[Room 4] is free",
    "Commit message:\nfix the build",
    "It's your turn",
    "Hello\n\nIt's your call",
  ])
    assert.equal(withoutRoomPreamble(text), text);
});

test("a search snippet cut anywhere in a room prompt shows no frame and keeps the person's words", () => {
  for (const framed of [prompt(words), prompt(words, { room: room({ parentId: "room-infra" }) })]) {
    const start = framed.indexOf(words);
    const end = start + words.length;
    const lengths = [...Array.from({ length: 60 }, (_, index) => index + 1), 80, 120, 160, 240, 400];
    for (let from = 0; from < end; from++) {
      for (const length of lengths) {
        const to = Math.min(from + length, framed.length);
        const window = framed.slice(from, to);
        const shown = withoutRoomPreamble(window);
        if (from >= start || to > start) {
          // A snippet that reaches the words shows them, and only them.
          const expected = framed.slice(Math.max(from, start), Math.min(to, end)).trim();
          assert.equal(shown, expected, `${from}..${to}: ${JSON.stringify(window)}`);
        } else if (window.length >= 40) {
          assert.equal(shown, "", `${from}..${to}: ${JSON.stringify(window)}`);
        }
      }
    }
  }
});
