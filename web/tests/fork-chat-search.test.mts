// fork: what a person sees when they search chats: which words light up, which excerpt shows, and what a failing
// source does to the others.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  excerpt,
  foldHits,
  highlight,
  MESSAGE_LIMIT,
  roomThreadsOf,
  searchFiles,
  searchMessages,
  searchQuery,
  titleMatches,
  type SearchCall,
} from "../src/lib/fork/chatSearch.ts";

const match = (threadId: string, snippet: string) => ({ threadId, projectId: "p", snippet });
const marked = (text: string, query: string) =>
  highlight(text, query)
    .filter((s) => s.match)
    .map((s) => s.text);

test("a query needs two characters and is cut to the length T3 takes", () => {
  assert.equal(searchQuery(" a "), null);
  assert.equal(searchQuery("  po  "), "po");
  assert.equal(searchQuery("x".repeat(300))?.length, 200);
});

test("the phrase lights up as one piece, else each word does", () => {
  assert.deepEqual(marked("Commit a3f9c21 dropped the Postgres pool from 20 to 5", "postgres pool"), ["Postgres pool"]);
  assert.deepEqual(marked("the pool of Postgres connections", "postgres pool"), ["pool", "Postgres"]);
  assert.deepEqual(marked("nothing here", "pool"), []);
});

test("matching ignores case and accents, and the piece keeps the text as it was written", () => {
  assert.deepEqual(marked("Café Résumé", "cafe resume"), ["Café Résumé"]);
  assert.deepEqual(marked("Café, then Résumé", "cafe resume"), ["Café", "Résumé"]);
  assert.deepEqual(marked("Plano de ação", "acao"), ["ação"]);
  assert.equal(
    highlight("Plano de ação", "acao")
      .map((s) => s.text)
      .join(""),
    "Plano de ação",
    "pieces rebuild the original text",
  );
});

test("an excerpt is one line around the first match with ellipses where text was dropped", () => {
  const long = `${"intro ".repeat(40)}the Postgres pool is full\n\nand ${"outro ".repeat(40)}`;
  const line = excerpt(long, "postgres pool");
  assert.ok(line.startsWith("…") && line.endsWith("…"));
  assert.ok(line.includes("the Postgres pool is full"));
  assert.ok(!line.includes("\n"));
  assert.ok(line.length < 160);
  assert.equal(excerpt("short pool text", "pool"), "short pool text", "short text is shown whole");
});

test("a title matches when every word of the query is in it", () => {
  assert.ok(titleMatches("Black Friday traffic prep", "friday prep"));
  assert.ok(!titleMatches("Black Friday traffic prep", "friday deploy"));
  assert.ok(titleMatches("Reunião de planejamento", "reuniao"));
});

test("message hits fold per chat and keep T3's order", () => {
  const hits = foldHits([match("a", "1"), match("b", "2"), match("a", "3")]);
  assert.deepEqual(
    hits.map((hit) => [hit.threadId, hit.count, hit.matches.map((m) => m.snippet)]),
    [
      ["a", 2, ["1", "3"]],
      ["b", 1, ["2"]],
    ],
  );
});

test("the message search asks T3 once, bounded, and reports a failure instead of throwing", async () => {
  const asked: { tag: string; payload: unknown }[] = [];
  const ok: SearchCall = async (tag, payload) => {
    asked.push({ tag, payload });
    return { matches: [{ threadId: "t", projectId: "p", snippet: "pool" }, { nonsense: true }] };
  };
  const found = await searchMessages(ok, "pool");
  assert.equal(found.matches.length, 1, "a row that isn't a match is dropped");
  assert.deepEqual(asked, [{ tag: "orchestration.searchThreads", payload: { query: "pool", limit: MESSAGE_LIMIT } }]);
  const broken = await searchMessages(async () => Promise.reject(new Error("T3 timed out")), "pool");
  assert.deepEqual(broken, { matches: [], failures: [{ source: "messages", message: "T3 timed out" }] });
});

test("a message snippet that falls inside an @conversation block shows no markup", async () => {
  const snippet =
    'erence thread="thread-chat-monitor" title="Choose a monitor">\nThe person points you at another conversation of yours, "Choose a monitor": t3-thread://v1/thread-chat-monitor\nOpen it with t3_thread_read (threadId thread-chat-monitor) and use what it says as context for this message.\n</chat-reference>\n\nCompare the pool sizes';
  const found = await searchMessages(async () => ({ matches: [{ threadId: "t", projectId: "p", snippet }] }), "pool");
  assert.equal(found.matches[0]!.snippet, "Compare the pool sizes");
});

test("a room member's message shows the person's words in a snippet, and a hit with none of them is dropped", async () => {
  // T3's snippets: one line, "…" where the message is cut.
  const words =
    "…you have nothing to add. Teammates in this room answer independently. The user's message: Compare the pool sizes It's your turn, Alpha.";
  const frame =
    "…he user attached: plan.pdf (file). The user sent these files without a message. It's your turn, Alpha.";
  const bot = "Rolled a 6 on the pool table! It's your turn, Ana. Roll the dice.";
  const matches = [
    { threadId: "room", projectId: "p", source: "user", snippet: words },
    { threadId: "room", projectId: "p", source: "user", snippet: frame },
    { threadId: "room", projectId: "p", source: "assistant", snippet: bot },
    { threadId: "chat", projectId: "p", source: "user", snippet: words },
    {
      threadId: "chat",
      projectId: "p",
      source: "user",
      snippet: '<chat-reference thread="t" title="x">\n</chat-reference>',
    },
  ];
  const found = await searchMessages(
    async () => ({ matches }),
    "pool",
    roomThreadsOf({ a: { threadIds: ["room"] }, b: {} }),
  );
  assert.deepEqual(
    found.matches.map((hit) => [hit.threadId, hit.snippet]),
    [
      ["room", "Compare the pool sizes"],
      ["room", bot],
      ["chat", words],
    ],
  );
});

const bot = (slug: string) => ({ slug, name: slug, workspaceRoot: `/bots/${slug}` });

const mergedCall: SearchCall = async (tag, payload) => {
  const { cwd } = payload as { cwd: string };
  if (cwd === "/bots/dev") throw new Error("T3 timed out");
  if (tag === "projects.searchEntries")
    return {
      entries: [
        { path: "database.yml", kind: "file" },
        { path: "notes", kind: "directory" },
      ],
      truncated: false,
    };
  return {
    matches: [
      { path: "database.yml", lineNumber: 14, lineContent: "  pool: 5  " },
      { path: "ops.md", lineNumber: 2, lineContent: "pool" },
    ],
    truncated: false,
  };
};

test("a room's threads include its current members even before its thread list is fetched again", () => {
  const rooms = {
    a: { threadIds: ["old"], members: [{ threadId: "new" }, { threadId: null }] },
    b: { members: [{ threadId: "joined" }] },
  };
  assert.deepEqual([...roomThreadsOf(rooms)].toSorted(), ["joined", "new", "old"]);
});

test("files come from names and contents, merged by path, and one failing bot doesn't hide the others", async () => {
  const { files, failures } = await searchFiles(mergedCall, [bot("atlas"), bot("dev"), bot("saude")], "pool");
  assert.deepEqual(files.map((f) => [f.botSlug, f.path, f.line?.number ?? null, f.line?.text ?? null]).toSorted(), [
    ["atlas", "database.yml", 14, "pool: 5"],
    ["atlas", "ops.md", 2, "pool"],
    ["saude", "database.yml", 14, "pool: 5"],
    ["saude", "ops.md", 2, "pool"],
  ]);
  assert.deepEqual(failures, [{ source: "files", botSlug: "dev", message: "T3 timed out" }]);
});

const contentsFail: SearchCall = async (tag) => {
  if (tag === "projects.searchContents") throw new Error("unsupported");
  return { entries: [{ path: "a.txt", kind: "file" }], truncated: false };
};

test("a bot whose content search fails still shows its file names", async () => {
  const { files, failures } = await searchFiles(contentsFail, [bot("atlas")], "a");
  assert.deepEqual(
    files.map((f) => f.path),
    ["a.txt"],
  );
  assert.deepEqual(failures, []);
});

test("file search never runs more than three bots at once", async () => {
  let running = 0;
  let peak = 0;
  const call: SearchCall = async (tag) => {
    if (tag === "projects.searchContents") return { matches: [] };
    running++;
    peak = Math.max(peak, running);
    await new Promise((resolve) => setTimeout(resolve, 5));
    running--;
    return { entries: [] };
  };
  await searchFiles(
    call,
    Array.from({ length: 8 }, (_, i) => bot(`b${i}`)),
    "x",
  );
  assert.ok(peak <= 3, `peak was ${peak}`);
});
