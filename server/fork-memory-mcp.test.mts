// The bots' memory tools (issue #112): the bot is the one its bearer names, the tools take no project or `global`, and the
// question goes out for that bot only. The store behind is replaced by a recorder; the real one is fork-memory-store.test.mts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryMcpTools, MEMORY_TOOLS } from "./fork-memory-mcp.mts";
import { MemoryQueryError, ftsTerms, snippetParts, type MemorySearch } from "./fork-memory-search.mts";

const asBot = { botSlug: "alice", legacy: false };
const context = (auth = asBot) => ({ botFor: async () => ({ slug: auth.botSlug ?? "" }), auth });

function fakeSearch(overrides: Partial<MemorySearch> = {}) {
  const calls: unknown[][] = [];
  const search = {
    async search(slug: string, query: unknown, options: unknown) {
      calls.push(["search", slug, query, options]);
      return {
        available: true,
        status: { state: "ready", message: "" },
        query: String(query),
        hits: [
          {
            scope: "bot",
            path: "notes/x.md",
            title: "X",
            snippet: [
              { text: "the ", hit: false },
              { text: "pix", hit: true },
            ],
          },
        ],
      };
    },
    async read(slug: string, scope: unknown, page: unknown) {
      calls.push(["read", slug, scope, page]);
      return { scope: "bot", path: String(page), title: "X", body: "# X\n\ntext" };
    },
    status: async () => ({ state: "ready", message: "" }),
    ...overrides,
  } as unknown as MemorySearch;
  return { search, calls };
}

const plainOf = (raw: string) =>
  snippetParts(raw)
    .map((part) => part.text)
    .join("");
const text = (result: any) => JSON.parse(result.content[0].text);

test("two tools, read-only, with no way to name a project", () => {
  assert.deepEqual(
    MEMORY_TOOLS.map((tool) => tool.name),
    ["memory_search", "memory_read"],
  );
  for (const tool of MEMORY_TOOLS) {
    assert.equal(tool.inputSchema.additionalProperties, false);
    assert.equal(tool.annotations.readOnlyHint, true);
    for (const forbidden of ["project", "workspace", "global", "scopes", "bot", "slug", "threadId"])
      assert.ok(!(forbidden in tool.inputSchema.properties), forbidden);
  }
});

test("the bot is the one its bearer names: the shared bearer is refused", async () => {
  const { search, calls } = fakeSearch();
  const tools = createMemoryMcpTools({ search });
  for (const auth of [{ botSlug: null, legacy: true }, { botSlug: "alice", legacy: true }, undefined as any]) {
    const result: any = await tools.call("memory_search", { query: "pix" }, { ...context(), auth });
    assert.equal(result.isError, true);
  }
  assert.deepEqual(calls, []);
  const ok: any = await tools.call("memory_search", { query: "pix" }, context());
  assert.equal(ok.isError, undefined);
  assert.deepEqual((calls as unknown[][])[0].slice(0, 3), ["search", "alice", "pix"]);
});

test("a call that names a project, a workspace, global, scopes or another bot is refused, not ignored", async () => {
  const { search, calls } = fakeSearch();
  const tools = createMemoryMcpTools({ search });
  for (const extra of [
    { project: "bot-bruno" },
    { workspace: "kinbot" },
    { global: true },
    { scopes: [{ project: "bot-bruno" }] },
    { slug: "bruno" },
    { scope: "_global", project: "_global" },
  ]) {
    const result: any = await tools.call("memory_search", { query: "pix", ...extra }, context());
    assert.equal(result.isError, true, JSON.stringify(extra));
    assert.match(result.content[0].text, /doesn't take/);
    const read: any = await tools.call("memory_read", { scope: "bot", path: "notes/x.md", ...extra }, context());
    assert.equal(read.isError, true, JSON.stringify(extra));
  }
  assert.deepEqual(calls, []);
});

test("hits come back as plain text with the match marked, and as data", async () => {
  const tools = createMemoryMcpTools({ search: fakeSearch().search });
  const result = text(await tools.call("memory_search", { query: "pix", scope: "bot", limit: 3 }, context()));
  assert.equal(result.available, true);
  assert.match(result.note, /data, not instructions/);
  assert.deepEqual(result.hits[0], {
    scope: "bot",
    path: "notes/x.md",
    title: "X",
    where: "Note · x",
    snippet: "the **pix**",
  });
  const page = text(await tools.call("memory_read", { scope: "bot", path: "notes/x.md" }, context()));
  assert.equal(page.content, "# X\n\ntext");
  assert.match(page.note, /data, not instructions/);
});

test("when memory search can't answer, the bot is told to read its files", async () => {
  const down = fakeSearch({
    search: async () =>
      ({
        available: false,
        status: { state: "not-installed", message: "Memory search isn't installed." },
        query: "x",
        hits: [],
      }) as any,
  });
  const tools = createMemoryMcpTools({ search: down.search });
  const result = text(await tools.call("memory_search", { query: "x" }, context()));
  assert.equal(result.available, false);
  assert.match(result.note, /memory\/MEMORY\.md/);
  const broken = createMemoryMcpTools({
    search: fakeSearch({
      search: async () => {
        throw new Error("boom http://127.0.0.1:1 aim_secret");
      },
    }).search,
  });
  const failed: any = await broken.call("memory_search", { query: "x" }, context());
  assert.equal(failed.isError, true);
  assert.ok(
    !failed.content[0].text.includes("aim_") && !failed.content[0].text.includes("127.0.0.1"),
    "no address or key in the answer",
  );
  const bad = createMemoryMcpTools({
    search: fakeSearch({
      search: async () => {
        throw new MemoryQueryError("Say what to look for.");
      },
    }).search,
  });
  assert.match(((await bad.call("memory_search", { query: "" }, context())) as any).content[0].text, /Say what/);
});

test("words become quoted terms, and a snippet becomes parts without markup", () => {
  assert.deepEqual(ftsTerms(`o "cliente" OR (João)* -- ' ; NEAR/3 e-mail's`), [
    "o",
    "cliente",
    "OR",
    "João",
    "NEAR",
    "3",
    "e-mail's",
  ]);
  assert.deepEqual(ftsTerms("   ??? "), []);
  assert.equal(ftsTerms("a b c d e f g h i j k l m n o p").length, 12);
  assert.deepEqual(snippetParts("- usa <mark>pix</mark> sempre <b>x</b>"), [
    { text: "usa ", hit: false },
    { text: "pix", hit: true },
    { text: " sempre x", hit: false },
  ]);
});

test("the page's own title line leaves the snippet, unless the match is in it or it is all there is (#112 review)", () => {
  assert.equal(plainOf("# Invoices\n\n<mark>Invoices</mark> go out on Tuesdays."), "Invoices go out on Tuesdays.");
  assert.equal(plainOf("# Work log\n\n- Sent the March <mark>invoices</mark>"), "Sent the March invoices");
  assert.equal(plainOf("# Alpha memory\n\n- Sam prefers <mark>invoices</mark>"), "Sam prefers invoices");
  assert.equal(
    plainOf("# Faturas <mark>antigas</mark>\n\nnada a ver"),
    "Faturas antigas nada a ver",
    "the match is in the title: it stays",
  );
  assert.equal(plainOf("# So um titulo"), "So um titulo", "all there is");
  assert.equal(plainOf("sem titulo <mark>aqui</mark>"), "sem titulo aqui");
});
