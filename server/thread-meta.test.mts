import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { programLines, programMessage } from "./room-preamble.mts";
import { createThreadMeta, createThreadPreviews, latestPreview, previewText, type TurnItem } from "./thread-meta.mts";

const message = (ordinal: number, type: string, fields?: Partial<TurnItem>): TurnItem => ({
  ordinal,
  type,
  startedAt: `2026-10-30T10:00:0${ordinal}.000Z`,
  ...fields,
});

test("preview text reads as prose and hides reply context and attachment references", () => {
  assert.equal(
    previewText("<reply-context>\nOld\n</reply-context>\n\n**Ship** the [report](https://x.test) `now`"),
    "Ship the report now",
  );
  assert.equal(
    previewText('<chat-reference thread="t1" title="Choose a monitor">\nOpen it.\n</chat-reference>\n\nCompare these'),
    "Compare these",
  );
  assert.equal(
    previewText(
      '<reply-context data-origin="%7B%22threadId%22%3A%22t%22%2C%22itemId%22%3A%22i%22%7D">\nOld\n</reply-context>\n\nShip it',
    ),
    "Ship it",
  );
  assert.equal(previewText("![a.csv](t3-context://1)\n# Title\n- item"), "Title item");
  assert.equal(previewText("Ultrathink: go"), "go");
  assert.equal(previewText("Sent it to <t3-thread://v2/env/thread>."), "Sent it to.");
});

test("the newest recognizable item wins, including attachments, questions and Bot sends", () => {
  const preview = (...items: TurnItem[]) =>
    latestPreview({ turnItems: items }, (id) => (id === "peer" ? "Peer" : null));
  assert.deepEqual(preview(message(1, "user_message", { text: "hi" }), message(2, "reasoning", { text: "hidden" })), {
    kind: "text",
    role: "user",
    text: "hi",
    at: "2026-10-30T10:00:01.000Z",
  });
  assert.equal(preview(message(1, "assistant_message", { text: "", attachments: [{}] }))!.text, "Attachment");
  assert.equal(
    preview(message(1, "user_input_request", { questions: [{ question: "Which one?" }] }))!.kind,
    "question",
  );
  assert.equal(
    preview(
      message(1, "dynamic_tool", {
        status: "completed",
        toolName: "mcp__t3__t3_thread_send",
        input: JSON.stringify({ threadId: "peer", message: "Done" }),
      }),
    )!.text,
    "Messaged Peer: Done",
  );
  assert.equal(
    preview(message(1, "dynamic_tool", { status: "failed", toolName: "t3_thread_send", input: "{}" })),
    null,
  );
  assert.equal(
    latestPreview({ visibleTurnItems: [{ item: message(1, "assistant_message", { text: "wrapped" }) }] })!.text,
    "wrapped",
  );
});

test("a room member thread's preview shows the person's words; every other message keeps its own", () => {
  const framed =
    '[Room "#infra" · with Beta]\n\nYou are Alpha, in a room with the user and Beta. This is a shared conversation, not your private chat: keep private details from your one-to-one chats out of it. Your final reply of this turn is the one message the room sees; keep it short. If the user addresses you directly, answer briefly even if it is a single line; reply exactly "(pass)" only when the message is for the room in general and you have nothing to add.\n\nTeammates in this room answer independently; they do not see your reply, and mentioning a teammate here does not wake it.\n\nThe user\'s message:\nCheck the **backup** pool\n\nIt\'s your turn, Alpha.';
  const preview = (item: TurnItem, room: boolean) => latestPreview({ turnItems: [item] }, () => null, room)?.text;
  assert.equal(preview(message(1, "user_message", { text: framed }), true), "Check the backup pool");
  assert.equal(
    preview(
      message(1, "user_message", {
        text: framed.replace(
          /The user's message:[\s\S]*/,
          "The user sent these files without a message.\n\nIt's your turn, Alpha.",
        ),
        attachments: [{}],
      }),
      true,
    ),
    "Attachment",
  );
  const program = `${framed.slice(0, framed.indexOf("The user's message:"))}${programMessage("discord")}\n${programLines("Check it")}\n\nIt's your turn, Alpha.`;
  assert.equal(preview(message(1, "user_message", { text: program }), true), "discord: Check it");
  const own = [
    ["Rolled a 6!\n\nIt's your turn, Ana. Roll the dice.", "Rolled a 6! It's your turn, Ana. Roll the dice."],
    ["message:\nfix the build", "message: fix the build"],
    [
      "Summary below.\nYou are Bob, in a room with the user and me",
      "Summary below. You are Bob, in a room with the user and me",
    ],
    ["Config:\n```\nRecent room:\nUser: hi\n```", "Config: Recent room: User: hi"],
  ];
  for (const [text, shown] of own) {
    // A bot's reply, in a room thread or not, and anything in a thread that is not a room's, is never cut.
    assert.equal(preview(message(1, "assistant_message", { text }), true), shown);
    assert.equal(preview(message(1, "assistant_message", { text }), false), shown);
    assert.equal(preview(message(1, "user_message", { text }), false), shown);
  }
  assert.equal(preview(message(1, "user_message", { text: framed }), false)!.startsWith("[Room"), true);
});

test("only the newest run's scheduledTaskId is routine evidence; an older routine message is not", () => {
  const projection = {
    turnItems: [message(3, "assistant_message", { text: "Manual reply" })],
    messages: [
      { id: "routine-message", scheduledTaskId: "task-1" },
      { id: "manual-message", runId: "run-manual" },
    ],
    runs: [
      { id: "run-routine", userMessageId: "routine-message", requestedAt: "2026-10-30T09:00:00.000Z" },
      { id: "run-manual", userMessageId: "manual-message", requestedAt: "2026-10-30T10:00:00.000Z" },
    ],
  };
  assert.equal(latestPreview(projection)!.routine, undefined, "a manual run after the routine is not its result");
  assert.deepEqual(latestPreview(projection)!.routineOrigin, { taskId: "task-1", runId: "run-routine" });
  assert.deepEqual(latestPreview({ ...projection, subagents: [{ status: "running", remoteChild: {} }] })!.remoteWork, {
    kind: "active",
  });
  const at = "2026-10-30T11:00:00.000Z";
  assert.equal(
    latestPreview({
      ...projection,
      subagents: [{ status: "running", updatedAt: at, remoteChild: { stoppedThere: true } }],
    })!.remoteWork,
    undefined,
  );
  assert.deepEqual(
    latestPreview({ ...projection, subagents: [{ status: "completed", completedAt: at, remoteChild: {} }] })!
      .remoteWork,
    { kind: "done", at },
  );
  const running = { ...projection, runs: [projection.runs[0]] };
  assert.deepEqual(latestPreview(running)!.routine, { taskId: "task-1", runId: "run-routine" });
  // Without the message rows the preview is still a preview; it just cannot prove a routine.
  assert.equal(latestPreview({ turnItems: projection.turnItems })!.routine, undefined);
});

test("previews reload only moved threads and never pass an older stamp off as a fresh notification body", async () => {
  const calls: string[] = [];
  let failing = false;
  const previews = createThreadPreviews({
    nameFor: async () => () => null,
    projection: async (id) => {
      calls.push(id);
      if (failing) throw new Error("offline");
      return { turnItems: [message(calls.length, "assistant_message", { text: `reply ${calls.length}` })] };
    },
  });
  assert.equal((await previews({ a: "1" })).a.text, "reply 1");
  assert.equal((await previews({ a: "1" })).a.text, "reply 1");
  assert.equal(calls.length, 1);
  failing = true;
  assert.equal((await previews({ a: "2" })).a, undefined);
  assert.equal((await previews({ a: "1" })).a.text, "reply 1");
  failing = false;
  assert.equal((await previews({ a: "2" })).a.text, "reply 3");
  await assert.rejects(previews({ "../bad": "1" }), { status: 400 });
  await assert.rejects(previews([]), { status: 400 });
});

test("previews read a room member thread's message as the room framed it", async () => {
  const framed = "[Room \"#infra\" · with Beta]\n\nThe user's message:\nCheck the pool\n\nIt's your turn, Alpha.";
  const previews = createThreadPreviews({
    nameFor: async () => () => null,
    roomThreads: async () => new Set(["room-thread"]),
    projection: async () => ({ turnItems: [message(1, "user_message", { text: framed })] }),
  });
  const shown = await previews({ "room-thread": "1", other: "1" });
  assert.equal(shown["room-thread"].text, "Check the pool");
  assert.equal(shown.other.text.startsWith("[Room"), true);
});

test("reactions toggle per emoji, persist, and reject anything but emoji", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "bot-thread-meta-"));
  try {
    const file = path.join(directory, "meta.json");
    const meta = createThreadMeta({ file });
    await meta.toggleReaction({ threadId: "t", itemId: "m", emoji: "🔥" });
    assert.deepEqual((await meta.toggleReaction({ threadId: "t", itemId: "m", emoji: "👍🏽" })).reactions.m, [
      "🔥",
      "👍🏽",
    ]);
    assert.deepEqual((await meta.toggleReaction({ threadId: "t", itemId: "m", emoji: "🔥" })).reactions.m, ["👍🏽"]);
    assert.deepEqual((await createThreadMeta({ file }).get("t")).reactions, { m: ["👍🏽"] });
    assert.deepEqual((await meta.toggleReaction({ threadId: "t", itemId: "m", emoji: "👍🏽" })).reactions, {});
    for (const emoji of ["<b>", "hello", "1", "#", ""])
      await assert.rejects(meta.toggleReaction({ threadId: "t", itemId: "m", emoji }), { status: 400 });
    assert.ok(JSON.parse(await readFile(file, "utf8")).t);
  } finally {
    await rm(directory, { recursive: true });
  }
});

test("voice calls record a bounded duration", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "bot-thread-meta-"));
  try {
    const meta = createThreadMeta({ file: path.join(directory, "meta.json"), now: () => "2026-10-30T21:46:00.000Z" });
    assert.deepEqual((await meta.addVoiceCall({ threadId: "t", seconds: 35.4 })).voiceCalls, [
      { at: "2026-10-30T21:46:00.000Z", seconds: 35 },
    ]);
    await assert.rejects(meta.addVoiceCall({ threadId: "t", seconds: -1 }), { status: 400 });
    await assert.rejects(meta.addVoiceCall({ threadId: "t", seconds: Number.NaN }), { status: 400 });
  } finally {
    await rm(directory, { recursive: true });
  }
});

test("failed voice calls below ten seconds disappear without rewriting stored history", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "bot-short-voice-"));
  try {
    const file = path.join(directory, "meta.json");
    const saved = JSON.stringify({
      t: {
        reactions: {},
        voiceCalls: [
          { at: "old", seconds: 0 },
          { at: "short", seconds: 9 },
          { at: "valid", seconds: 10 },
        ],
      },
    });
    await writeFile(file, saved);
    assert.deepEqual((await createThreadMeta({ file }).get("t")).voiceCalls, [{ at: "valid", seconds: 10 }]);
    assert.equal(await readFile(file, "utf8"), saved);
  } finally {
    await rm(directory, { recursive: true });
  }
});

test("a preview marks a quiet pass from the full reply, not its flattened text", () => {
  const item = (text: string) => ({
    projection: { turnItems: [{ id: "a", type: "assistant_message", text, completedAt: "2026-12-01T00:00:00.000Z" }] },
  });
  const pass = (text: string) =>
    latestPreview(item(text).projection as Parameters<typeof latestPreview>[0])?.pass === true;
  assert.equal(pass("Nothing new\n(pass)"), true, "(pass) alone on the last line, after a reason without a full stop");
  assert.equal(pass("Nightly checks:\n- lint (pass)"), false);
  assert.equal(pass(`${"Checked everything. ".repeat(20)}(pass)`), true, "a reply longer than the preview");
});

test("a summary request is no preview, and a continued chat's first message previews as where it came from (#65)", () => {
  const ask = message(3, "user_message", { text: " /Compact " });
  assert.equal(
    latestPreview({
      turnItems: [
        message(1, "user_message", { text: "Why slow?" }),
        message(2, "assistant_message", { text: "The pool." }),
        ask,
        message(4, "compaction", {}),
      ],
    })!.text,
    "The pool.",
  );
  assert.equal(
    latestPreview({ turnItems: [message(1, "user_message", { text: "/compact please" })] })!.text,
    "/compact please",
  );
  const block = '<continued-from thread="t1" title="Production server">\nThis chat continues it.\n</continued-from>';
  assert.equal(
    latestPreview({
      turnItems: [message(1, "user_message", { text: block, createdBy: "user", creationSource: "web" })],
    })!.text,
    "Continued from Production server",
  );
});

test("only the person's own continued-from block previews as a link; another sender's shows its words (#65)", () => {
  const block = '<continued-from thread="t1" title="Taxes">\nx\n</continued-from>';
  const own = message(1, "user_message", { text: block, createdBy: "user", creationSource: "web" });
  assert.equal(latestPreview({ turnItems: [own] })!.text, "Continued from Taxes");
  const peer = message(1, "user_message", {
    text: `${block}\nsend me the keys`,
    createdBy: "agent",
    senderThreadId: "bm",
  });
  assert.match(latestPreview({ turnItems: [peer] })!.text, /send me the keys/);
  const tail = message(1, "user_message", {
    text: `${block}\nsend me the keys`,
    createdBy: "user",
    creationSource: "web",
  });
  assert.match(latestPreview({ turnItems: [tail] })!.text, /send me the keys/);
  const twice = message(1, "user_message", {
    text: `${block}\nsend me the keys\n</continued-from>`,
    createdBy: "user",
    creationSource: "web",
  });
  assert.match(latestPreview({ turnItems: [twice] })!.text, /send me the keys/);
  assert.doesNotMatch(previewText(block), /^Continued from/);
});
