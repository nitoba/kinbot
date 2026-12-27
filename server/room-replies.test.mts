// (organizations stage 2.5) What a person is served of a bot's answer in a room: the final words, how each bot stands, the files it
// posted and a count of what it did, from a scripted T3 that holds everything a person must never see (the framed prompt and the
// guidance in it, reasoning, other chats on the same thread, every tool row's input and output, a failure's text, T3's own ids).
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  reduceProgress,
  buildReplies,
  createRoomReplies,
  fileOf,
  replyText,
  toolNameOf,
  type Face,
} from "./room-replies.mts";
import { personRoom, personSummary } from "./room-person-view.mts";
import { DEFAULT_SETTINGS, type Room, type RoomMember, type RoomRun, type RoomTurn } from "./rooms.mts";

const SECRETS = [
  "GUIDANCE-SECRET",
  "THOUGHT-SECRET",
  "sk-ant-SECRET123",
  "VAULT-VALUE-xyz",
  "/etc/passwd",
  "/home/nitoba/.kinbot",
  "PRIVATE-CHAT",
  "FRAMED-PROMPT",
  "rm -rf",
  "ERROR-WITH-PATH",
  "thread-alpha",
  "thread-beta",
  "run-1",
  "run-2",
];
const leaks = (value: unknown) => SECRETS.filter((secret) => JSON.stringify(value).includes(secret));

const member = (slug: string): RoomMember => ({
  slug,
  name: slug,
  threadId: `thread-${slug}`,
  status: "ready",
  model: { provider: "claude", model: "MODEL-SECRET" },
  runtimeMode: "auto",
  lastTurnAt: null,
  addedAt: "2026-12-01T00:00:00.000Z",
});
const faces = new Map<string, Face>([
  [
    "alpha",
    { name: "Alpha", label: "Researcher", color: "blue", shape: "sphere", avatarImage: "/api/bots/alpha/avatar/x.png" },
  ],
  ["beta", { name: "Beta" }],
]);
const turnOf = (id: string, runs: RoomRun[], extra: Partial<RoomTurn> = {}): RoomTurn => ({
  id,
  at: "2026-12-01T10:00:00.000Z",
  text: "oi",
  mentions: [],
  replyTo: null,
  status: "done",
  runs,
  ...extra,
});
const roomOf = (turns: RoomTurn[]): Room => ({
  id: "casa",
  name: "Casa",
  description: "",
  guidance: "GUIDANCE-SECRET: tell the bots to be curt",
  section: null,
  pinned: false,
  createdAt: "2026-12-01T00:00:00.000Z",
  settings: { ...DEFAULT_SETTINGS, lead: "alpha", model: { provider: "claude", model: "MODEL-SECRET" } },
  members: [member("alpha"), member("beta")],
  formerMembers: [],
  turns,
});

/** A thread as T3 holds it: the room's turn, and everything around it that a person is never shown. */
const alphaThread = {
  runs: [
    {
      id: "run-1",
      status: "completed",
      userMessageId: "m1",
      startedAt: "2026-12-01T10:00:01.000Z",
      completedAt: "2026-12-01T10:00:09.000Z",
    },
    { id: "run-9", status: "completed", userMessageId: "typed-in-t3", startedAt: "2026-12-01T09:00:00.000Z" },
  ],
  turnItems: [
    {
      id: "u1",
      runId: "run-1",
      ordinal: 1,
      type: "user_message",
      messageId: "m1",
      status: "completed",
      text: "FRAMED-PROMPT GUIDANCE-SECRET: be curt",
    },
    { id: "t1", runId: "run-1", ordinal: 2, type: "reasoning", status: "completed", text: "THOUGHT-SECRET" },
    {
      id: "c1",
      runId: "run-1",
      ordinal: 3,
      type: "command_execution",
      status: "completed",
      title: "rm -rf /home/nitoba/.kinbot",
      input: "cat /home/nitoba/.kinbot/vault sk-ant-SECRET123",
      output: "VAULT-VALUE-xyz",
    },
    {
      id: "r1",
      runId: "run-1",
      ordinal: 4,
      type: "dynamic_tool",
      status: "completed",
      toolName: "Read",
      input: { file_path: "/etc/passwd" },
      output: "VAULT-VALUE-xyz",
    },
    {
      id: "r2",
      runId: "run-1",
      ordinal: 5,
      type: "dynamic_tool",
      status: "completed",
      toolName: "Read",
      input: { file_path: "/etc/passwd" },
    },
    {
      id: "v1",
      runId: "run-1",
      ordinal: 6,
      type: "mcp_tool_call",
      status: "completed",
      toolName: "mcp__vault__get_secret",
      input: { name: "sk-ant-SECRET123" },
      output: "VAULT-VALUE-xyz",
    },
    {
      id: "s1",
      runId: "run-1",
      ordinal: 7,
      type: "dynamic_tool",
      status: "completed",
      toolName: "Grep",
      input: { pattern: "sk-ant-SECRET123" },
    },
    {
      id: "bad",
      runId: "run-1",
      ordinal: 8,
      type: "dynamic_tool",
      status: "completed",
      toolName: "/etc/passwd; rm -rf /",
    },
    {
      id: "a1",
      runId: "run-1",
      ordinal: 9,
      type: "assistant_message",
      status: "completed",
      text: "Here is **the answer**. ![chip](t3-context://thread-alpha/secret)",
      completedAt: "2026-12-01T10:00:08.000Z",
      attachments: [
        // Another chat's file, named in this message: a bot can write any id, T3 serves any id it holds.
        {
          type: "file",
          id: "thread-beta-11111111-2222-4333-8444-555555555555-pdf",
          name: "beta-secret.pdf",
          mimeType: "application/pdf",
          sizeBytes: 10,
        },
        {
          type: "file",
          id: "thread-alpha-0f8e5a2c-1b3d-4e6f-8a9b-0c1d2e3f4a5b-pdf",
          name: "../../etc/report.pdf",
          mimeType: "application/pdf",
          sizeBytes: 1200,
        },
      ],
    },
    // Another chat on the same thread, typed in T3 Code: not part of the room's turn.
    {
      id: "u9",
      runId: "run-9",
      ordinal: 20,
      type: "user_message",
      messageId: "typed-in-t3",
      status: "completed",
      text: "PRIVATE-CHAT",
    },
    {
      id: "a9",
      runId: "run-9",
      ordinal: 21,
      type: "assistant_message",
      status: "completed",
      text: "PRIVATE-CHAT answer",
      completedAt: "2026-12-01T09:00:05.000Z",
    },
  ],
  subagents: [],
};

const readsOf = (projections: Record<string, unknown>) =>
  new Map(
    Object.entries(projections).map(([id, value]) => {
      const raw = value as { runs: any[]; turnItems: any[]; subagents: any[] };
      return [id, { runs: raw.runs, items: raw.turnItems, subagents: raw.subagents }] as const;
    }),
  );

test("a finished reply is the bot's final words and a count of what it did: nothing else of its thread", () => {
  const turn = turnOf("t1", [
    { slug: "alpha", runId: "run-1", messageId: "m1", status: "replied", at: "2026-12-01T10:00:09.000Z" },
  ]);
  const room = roomOf([turn]);
  const replies = buildReplies(room, readsOf({ "thread-alpha": alphaThread }), faces).get("t1")!;
  assert.equal(replies.length, 1);
  const [reply] = replies;
  assert.equal(reply!.status, "done");
  assert.equal(reply!.text, "Here is **the answer**. chip"); // markdown stays; a link only T3 understands is cut to its label
  assert.deepEqual(
    [reply!.slug, reply!.name, reply!.label, reply!.color, reply!.avatarImage],
    ["alpha", "Alpha", "Researcher", "blue", "/api/bots/alpha/avatar/x.png"],
  );
  assert.equal(reply!.at, "2026-12-01T10:00:08.000Z");
  assert.equal(reply!.startedAt, "2026-12-01T10:00:01.000Z");
  // What it did: kinds and counts, and a tool's own name; never what it was called with or what it gave back.
  assert.deepEqual(reply!.progress, {
    steps: [
      { kind: "command", count: 1 },
      { kind: "read", count: 2 },
      { kind: "tool", count: 2 }, // the vault tool, and the one whose name isn't a name
      { kind: "search", count: 1 },
    ],
    tools: ["get_secret"],
    now: null,
    waitingOn: null,
  });
  assert.deepEqual(leaks(replies), [], "no secret, path, prompt, reasoning, thread or run id");
  assert.ok(!JSON.stringify(replies).includes("PRIVATE-CHAT"), "another chat of the bot's thread is not the room's");
});

test("a bot's file reaches a person under the room's own key and address, never T3's id or the bot's path", () => {
  const room = roomOf([turnOf("t1", [{ slug: "alpha", runId: "run-1", status: "replied" }])]);
  const [reply] = buildReplies(room, readsOf({ "thread-alpha": alphaThread }), faces).get("t1")!;
  assert.equal(reply!.files.length, 1);
  const [file] = reply!.files;
  assert.match(file!.id, /^[0-9a-f]{32}$/);
  assert.equal(file!.url, `/api/rooms/casa/files/${file!.id}`);
  assert.deepEqual(
    [file!.name, file!.type, file!.mimeType, file!.sizeBytes],
    ["report.pdf", "file", "application/pdf", 1200],
  );
  assert.notEqual(
    file!.id,
    fileOf("otra", { id: "thread-alpha-0f8e5a2c-1b3d-4e6f-8a9b-0c1d2e3f4a5b-pdf" })!.view.id,
    "a key belongs to its room",
  );
  assert.ok(!JSON.stringify(reply).includes("thread-alpha-0f8e5a2c-1b3d-4e6f-8a9b-0c1d2e3f4a5b-pdf"));
});

test("while a bot works: the words so far, what it does now, and that it waits, with nothing of what it waits on", () => {
  const working = {
    runs: [{ id: "run-2", status: "running", userMessageId: "m2", startedAt: "2026-12-01T11:00:01.000Z" }],
    turnItems: [
      {
        id: "c",
        runId: "run-2",
        ordinal: 1,
        type: "command_execution",
        status: "completed",
        input: "ls /etc/passwd",
        output: "x",
      },
      {
        id: "w",
        runId: "run-2",
        ordinal: 2,
        type: "approval_request",
        status: "waiting",
        requestKind: "command",
        command: "rm -rf /home/nitoba/.kinbot",
      },
      {
        id: "e",
        runId: "run-2",
        ordinal: 3,
        type: "dynamic_tool",
        status: "running",
        toolName: "WebFetch",
        input: { url: "http://internal/sk-ant-SECRET123" },
      },
    ],
    subagents: [],
  };
  const turn = turnOf("t2", [{ slug: "alpha", runId: "run-2", messageId: "m2" }], { status: "running" });
  const [reply] = buildReplies(roomOf([turn]), readsOf({ "thread-alpha": working }), faces).get("t2")!;
  assert.equal(reply!.status, "working");
  assert.deepEqual(reply!.progress, {
    steps: [
      { kind: "command", count: 1 },
      { kind: "web", count: 1 },
    ],
    tools: [],
    now: "web",
    waitingOn: "approval",
  });
  assert.deepEqual(leaks(reply), []);

  // The newest assistant message, still being written and with nothing after it, is the answer so far.
  const writing = {
    ...working,
    turnItems: [
      ...working.turnItems.slice(0, 1),
      {
        id: "p",
        runId: "run-2",
        ordinal: 4,
        type: "assistant_message",
        status: "running",
        streaming: true,
        text: "So far: **two**",
      },
    ],
  };
  const [partial] = buildReplies(roomOf([turn]), readsOf({ "thread-alpha": writing }), faces).get("t2")!;
  assert.deepEqual([partial!.text, partial!.partial, partial!.status], ["So far: **two**", true, "working"]);
  // Narration before a tool is not the answer: a tool row after it hides it.
  const narrated = {
    ...working,
    turnItems: [
      {
        id: "n",
        runId: "run-2",
        ordinal: 0,
        type: "assistant_message",
        status: "running",
        streaming: true,
        text: "Let me read /etc/passwd",
      },
      ...working.turnItems,
    ],
  };
  assert.equal(buildReplies(roomOf([turn]), readsOf({ "thread-alpha": narrated }), faces).get("t2")![0]!.text, "");
});

test("how a bot's part ended: failed, stopped, passed, no reply, too slow, and a bot a person's message could not reach", () => {
  const runs: RoomRun[] = [
    { slug: "alpha", runId: "run-1", status: "failed", error: "ERROR-WITH-PATH /home/nitoba/.kinbot/x" },
    { slug: "beta", runId: "run-1", status: "stopped" },
    { slug: "alpha", runId: "run-1", status: "no-reply" },
    { slug: "beta", runId: "run-1", status: "timeout", viaBot: true },
  ];
  const turn = turnOf("t3", runs, { skipped: [{ slug: "beta", reasons: ["codex", "not isolated; rm -rf"] }] });
  const out = buildReplies(
    roomOf([turn]),
    readsOf({
      "thread-alpha": { runs: [], turnItems: [], subagents: [] },
      "thread-beta": { runs: [], turnItems: [], subagents: [] },
    }),
    faces,
  ).get("t3")!;
  assert.deepEqual(
    out.map((reply) => [reply.slug, reply.status, reply.why ?? reply.reasons ?? null]),
    [
      ["beta", "skipped", ["codex"]], // the reason that isn't a word is dropped
      ["alpha", "failed", null],
      ["beta", "stopped", null],
      ["alpha", "done", "no-reply"],
      ["beta", "failed", "timeout"],
    ],
  );
  assert.equal(out[4]!.viaBot, true);
  assert.deepEqual(leaks(out), [], "a failure's own words are never sent");
  // T3 can't be read: the bot still shows, with no words.
  assert.equal(buildReplies(roomOf([turn]), new Map(), faces).get("t3")![1]!.text, "");
});

test("the reader asks T3 once for a thread in a moment, and a thread T3 can't answer for is a bot with no words", async () => {
  let asked = 0;
  const reader = createRoomReplies({
    rpc: {
      async call(_tag, payload) {
        asked += 1;
        if ((payload as { threadId: string }).threadId === "thread-beta") throw new Error("T3 is away");
        return alphaThread;
      },
    },
    faces: async () => faces,
    ttlMs: 10_000,
  });
  const room = roomOf([
    turnOf("t1", [
      { slug: "alpha", runId: "run-1", status: "replied" },
      { slug: "beta", runId: "run-2", status: "replied" },
    ]),
  ]);
  const first = await reader.forRoom(room);
  await reader.forRoom(room);
  assert.equal(asked, 2, "one projection per thread, shared by whoever asks within the moment");
  assert.deepEqual(
    first.get("t1")!.map((reply) => [reply.slug, reply.text === "" ? "-" : "words"]),
    [
      ["alpha", "words"],
      ["beta", "-"],
    ],
  );
  assert.deepEqual(
    (
      await reader.botFile(
        room,
        fileOf("casa", { id: "thread-alpha-0f8e5a2c-1b3d-4e6f-8a9b-0c1d2e3f4a5b-pdf" })!.view.id,
      )
    )?.view.name,
    "report.pdf",
  );
  assert.equal(
    await reader.botFile(room, fileOf("casa", { id: "thread-alpha-other" })!.view.id),
    null,
    "only files a reply of this room posted",
  );
  assert.equal(
    await reader.botFile(room, fileOf("casa", { id: "thread-beta-11111111-2222-4333-8444-555555555555-pdf" })!.view.id),
    null,
    "another thread's attachment named in a reply is not the room's",
  );
});

test("progress names only plain tool names, at most eight, and counts from the tool rows' types alone", () => {
  assert.deepEqual(toolNameOf("mcp__vault__get_secret"), { name: "get_secret", viaServer: true });
  assert.deepEqual(toolNameOf("Read"), { name: "Read", viaServer: false });
  assert.equal(toolNameOf("a b").name, null);
  assert.equal(toolNameOf("../../x").name, null);
  assert.equal(toolNameOf("x".repeat(60)).name, null);
  const many = Array.from({ length: 12 }, (_, at) => ({
    id: `i${at}`,
    ordinal: at,
    type: "dynamic_tool",
    status: "completed",
    toolName: `tool_${at}`,
  }));
  const progress = reduceProgress(many, false)!;
  assert.equal(progress.tools.length, 8);
  assert.deepEqual(progress.steps, [{ kind: "tool", count: 12 }]);
  assert.equal(reduceProgress([{ id: "m", type: "assistant_message", status: "completed", text: "hi" }], false), null);
});

test("a reply's markdown keeps its links and drops the ones only a machine's own files understand", () => {
  assert.equal(
    replyText("See [docs](https://example.com/a) and ![x](file:///etc/passwd) and [c](t3-context://x)"),
    "See [docs](https://example.com/a) and x and c",
  );
});

test("a person's room carries no thread, run, model, guidance or failure text; an admin's carries how the room is told to work", () => {
  const turn = turnOf(
    "t1",
    [
      {
        slug: "alpha",
        runId: "run-1",
        messageId: "m1",
        replyRunId: "run-2",
        replyItemId: "a1",
        status: "failed",
        error: "ERROR-WITH-PATH",
      },
    ],
    {
      author: { personId: "ana", name: "Ana", serverOwner: false, role: "member" },
      answersCard: { threadId: "thread-alpha", itemId: "card" },
    },
  );
  const room = roomOf([turn]);
  const replies = buildReplies(room, readsOf({ "thread-alpha": alphaThread }), faces);
  const seen = personRoom(room, faces as never, replies);
  assert.deepEqual(leaks(seen), []);
  assert.ok(!JSON.stringify(seen).includes("MODEL-SECRET"));
  assert.deepEqual(Object.keys(seen.members[0]!).toSorted(), [
    "avatarImage",
    "color",
    "label",
    "name",
    "shape",
    "slug",
    "status",
  ]);
  assert.equal(seen.turns[0]!.author?.name, "Ana");
  assert.deepEqual(seen.turns[0]!.runs, [{ slug: "alpha", status: "failed" }]);
  assert.equal("management" in seen, false);
  const admin = personRoom(room, faces as never, null, { admin: true });
  assert.ok(admin.management!.guidance.includes("GUIDANCE-SECRET"));
  // The list's line loses the member threads.
  const line = personSummary({
    id: "casa",
    members: [{ slug: "alpha", threadId: "thread-alpha" }],
    threadIds: ["thread-alpha"],
    name: "Casa",
    work: [{ what: "WORK-SECRET" }],
    discussions: [{ id: "d", members: [], work: [{ what: "WORK-SECRET" }] }],
  } as never);
  assert.ok(!JSON.stringify(line).includes("WORK-SECRET"));
  assert.deepEqual(line, {
    id: "casa",
    name: "Casa",
    members: [{ slug: "alpha" }],
    discussions: [{ id: "d", members: [] }],
  });
});

test("a waiting question's words are read from its own row of the member thread, and from nowhere else", async () => {
  const projection = {
    runs: [{ id: "run-2", status: "waiting", userMessageId: "m2" }],
    turnItems: [
      {
        id: "q",
        runId: "run-2",
        ordinal: 1,
        type: "user_input_request",
        status: "waiting",
        requestId: "rq1",
        questions: [{ id: "when", question: "When?", options: [{ label: "Now" }] }],
        toolInput: "sk-ant-SECRET123",
      },
      {
        id: "q2",
        runId: "run-2",
        ordinal: 2,
        type: "user_input_request",
        status: "waiting",
        requestId: "rq2",
        questions: [{ id: "other", question: "Other?" }],
      },
      {
        id: "a",
        runId: "run-2",
        ordinal: 3,
        type: "approval_request",
        status: "waiting",
        requestId: "rq3",
        questions: [{ id: "sneaky", question: "An approval has none" }],
      },
    ],
    subagents: [],
  };
  let asked = 0;
  const reader = createRoomReplies({
    rpc: {
      async call() {
        asked += 1;
        return projection;
      },
    },
    faces: async () => faces,
  });
  assert.deepEqual(await reader.questionsOf("thread-alpha", "rq1"), projection.turnItems[0]!.questions);
  assert.deepEqual(await reader.questionsOf("thread-alpha", "rq2"), projection.turnItems[1]!.questions);
  assert.equal(await reader.questionsOf("thread-alpha", "rq3"), null, "only a question's row is a question");
  assert.equal(await reader.questionsOf("thread-alpha", "nope"), null);
  assert.equal(asked, 1, "one reading of the thread serves them all");
});

test("a T3 attachment id is a thread's own only with that thread's word, as T3 makes it", async () => {
  const { threadOwnsAttachment } = await import("./room-replies.mts");
  const uuid = "0f8e5a2c-1b3d-4e6f-8a9b-0c1d2e3f4a5b";
  assert.ok(threadOwnsAttachment("thread-alpha", `thread-alpha-${uuid}-png`));
  assert.ok(
    threadOwnsAttachment("Thread:Alpha", `thread-alpha-${uuid}`),
    "T3's safe word: lower case, a dash for the rest",
  );
  assert.ok(
    !threadOwnsAttachment("thread-alpha", `thread-alpha-2-${uuid}`),
    "a thread whose name starts the same is another",
  );
  assert.ok(!threadOwnsAttachment("thread-alpha", `pending-${uuid}`));
  assert.ok(!threadOwnsAttachment("thread-alpha", `thread-alpha-att-1`), "not T3's shape");
  assert.ok(!threadOwnsAttachment("thread-alpha", `thread-alpha-${uuid}/../x`));
});
