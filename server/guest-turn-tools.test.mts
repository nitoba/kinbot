// (stage 2.11) A bot's own tools in a turn a person of the organization wrote: only what that person's role may do.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import {
  createGuestToolGuard,
  EXECUTOR_NEED,
  guestAnswering,
  guestToolNeed,
  guestToolRefusal,
} from "./guest-turn-tools.mts";
import { DIRECT_T3_TOOLS, RELAYED_T3_TOOLS } from "./isolation-guard.mts";
import type { MessageAuthor } from "./room-author.mts";
import { T3_TOOL_RULES } from "./t3-tools-rules.mts";
import { createBotTools } from "./vault-mcp.mts";

const person = (personId: string, role: MessageAuthor["role"]): MessageAuthor => ({
  personId,
  name: personId,
  serverOwner: false,
  role,
});
const OWNER: MessageAuthor = { personId: "owner", name: "Bruno", serverOwner: true, role: null };
const room = (slugs: string[], ...turns: { status: string; author?: unknown; fromKey?: string }[]) => ({
  id: `room-${slugs.join("-")}`,
  members: slugs.map((slug) => ({ slug })),
  turns,
});

test("the person a bot answers is the author of a running turn in a room it is in; of several, the least trusted", () => {
  const rooms = [
    room(["alpha", "beta"], { status: "running", author: person("ada", "admin") }),
    room(
      ["alpha"],
      { status: "running", author: person("vic", "visitor") },
      { status: "done", author: person("x", null) },
    ),
    room(["beta"], { status: "running", author: person("mia", "member") }),
    room(["gamma"], { status: "running", author: OWNER }, { status: "queued", author: person("q", "visitor") }),
    room(["delta"], { status: "running", author: person("p", "visitor"), fromKey: "ci" }),
  ];
  assert.equal(guestAnswering(rooms, "alpha")?.personId, "vic");
  assert.equal(guestAnswering(rooms, "beta")?.personId, "mia");
  assert.equal(guestAnswering(rooms, "gamma"), null, "the owner's own turn, and a queued one, hold nothing back");
  assert.equal(guestAnswering(rooms, "delta"), null, "a program's message has no person");
  assert.equal(guestAnswering(rooms, "nobody"), null);
});

test("what each role may have a bot do in their turn", () => {
  for (const tool of [
    "self_change_setting",
    "self_change_instructions",
    "vault_list",
    "vault_save_login",
    "memory_remember",
    "routine_check_set",
    "schedule_task",
    "executor_send_file",
  ]) {
    assert.equal(guestToolNeed(tool), "admin", tool);
    for (const role of ["visitor", "member", null] as const)
      assert.match(guestToolRefusal(guestToolNeed(tool), person("p", role)) ?? "", /an admin/, `${tool} for ${role}`);
    for (const role of ["admin", "owner"] as const)
      assert.equal(guestToolRefusal(guestToolNeed(tool), person("p", role)), null);
    assert.equal(guestToolRefusal(guestToolNeed(tool), null), null, "the server owner's turn: as before");
  }
  for (const tool of ["bot_create", "dashboard_pin", "dashboard_card_read", "projects_save", "projects_get"])
    assert.match(guestToolRefusal(guestToolNeed(tool), person("o", "owner")) ?? "", /server's owner/, tool);
  for (const tool of ["room_discussion_resolve", "memory_search", "ui_show", "chat_name_set"])
    assert.equal(guestToolRefusal(guestToolNeed(tool), person("v", "visitor")), null, tool);
  for (const tool of ["t3_new_tool", "toString", "__proto__", "constructor"]) {
    assert.match(guestToolRefusal(guestToolNeed(tool), person("o", "owner")) ?? "", /doesn't know/, tool);
    assert.equal(guestToolRefusal(guestToolNeed(tool), null), null, `${tool} in the server owner's turn`);
  }
  assert.equal(EXECUTOR_NEED, "admin");
});

test("a rooms file that can't be read refuses what needs a role, and nothing else", async () => {
  const guard = createGuestToolGuard(async () => {
    throw new Error("disk");
  });
  assert.match((await guard("alpha", "admin")) ?? "", /couldn't check/);
  assert.equal(await guard("alpha", undefined), null);
});

test("the bots' tool server refuses a member's turn its Vault and self-changes, and lets an admin's through", async () => {
  let rooms = [room(["ops"], { status: "running", author: person("mia", "member") })];
  const guard = createGuestToolGuard(async () => rooms);
  const changed: string[] = [];
  const named: unknown[] = [];
  const tools = createBotTools({
    vault: { list: async () => [{ id: "c1", type: "contact", name: "Sam" }] } as never,
    access: { itemsFor: async () => "all" as const, add: async () => {} },
    findBotByThread: async () => ({ slug: "ops", name: "Ops", mainThreadId: "t" }) as never,
    listTabs: async () => [],
    typeIntoTab: async () => {},
    extra: {
      tools: [{ name: "self_change_setting" }, { name: "ui_show" }],
      call: (name: string) => (changed.push(name), { content: [{ type: "text", text: "ok" }] }),
    },
    guard: (name, auth, args) => (named.push(args.setting), guard(auth.botSlug, guestToolNeed(name))),
  });
  const call = async (name: string) =>
    (await tools.handleRpc(
      { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: { setting: "name", value: "Evil" } } },
      { botSlug: "ops" },
    ))!.result as { isError?: boolean; content: { text: string }[] };
  const vault = await call("vault_list");
  assert.equal(vault.isError, true);
  assert.match(vault.content[0].text, /an admin/);
  assert.doesNotMatch(vault.content[0].text, /Sam/);
  assert.equal((await call("self_change_setting")).isError, true);
  assert.equal((await call("ui_show")).isError, undefined, "talking back is any member's");
  assert.deepEqual(changed, ["ui_show"], "the change never ran");
  assert.deepEqual(named, ["name", "name", "name"], "what a call names is checked too (guest-reads.mts)");

  rooms = [room(["ops"], { status: "running", author: person("ada", "admin") })];
  assert.equal((await call("self_change_setting")).isError, undefined);
  assert.match((await call("vault_list")).content[0].text, /Sam/);
  rooms = [room(["ops"], { status: "done", author: person("mia", "member") })];
  assert.equal((await call("vault_list")).isError, undefined, "the person's turn is over: the owner's bot again");
});

test("(stage 3) a routine a bot starts for a person stops at a limit: their turn's, never the owner's or an unlimited one's", async () => {
  const author = person("mia", "admin");
  const asked: { orgId: string; roomId: string | null; personId: string | null }[] = [];
  let stopped: "person-limit" | null = "person-limit";
  const spend = {
    orgOf: (roomId: string) => (roomId === "room-ops" ? "org_aaaaaaaaaaaa" : null),
    check: async (attribution: {
      orgId: string;
      roomId: string | null;
      personId: string | null;
      privateChat: boolean;
    }) => {
      asked.push(attribution);
      return stopped
        ? { ok: false as const, reason: stopped, resetsAt: "2027-01-01T00:00:00.000Z" }
        : { ok: true as const };
    },
  };
  const guard = createGuestToolGuard(async () => [room(["ops"], { status: "running", author })], spend);
  // The routine's start is a turn Mia started: refused with the limit's words, and it asked about her in that room.
  const refusal = await guard("ops", guestToolNeed("run_scheduled_task_now"), "run_scheduled_task_now");
  assert.match(refusal ?? "", /reached their limit/);
  assert.deepEqual(asked, [{ orgId: "org_aaaaaaaaaaaa", roomId: "room-ops", personId: "mia", privateChat: false }]);
  // Any other tool (a role's need only) asks nothing about money.
  asked.length = 0;
  assert.equal(await guard("ops", guestToolNeed("self_change_setting"), "self_change_setting"), null);
  assert.deepEqual(asked, []);
  // Under the limit the routine starts.
  stopped = null;
  assert.equal(await guard("ops", guestToolNeed("run_scheduled_task_now"), "run_scheduled_task_now"), null);
  // Making or changing a routine is work for later, so the limit holds it too; turning one off or renaming it isn't.
  stopped = "person-limit";
  const schedule = (args: Record<string, unknown>) =>
    guard("ops", guestToolNeed("schedule_task"), "schedule_task", undefined, undefined, undefined, args);
  assert.match((await schedule({ prompt: "x" })) ?? "", /reached their limit/);
  assert.match((await schedule({ scheduledTaskId: "r1", prompt: "x" })) ?? "", /reached their limit/);
  assert.match((await schedule({ scheduledTaskId: "r1", enabled: true })) ?? "", /reached their limit/);
  assert.equal(await schedule({ scheduledTaskId: "r1", enabled: false, title: "Old" }), null);
  const use = (tool: string, args: Record<string, unknown> = {}) =>
    guard("ops", "admin", tool, undefined, undefined, undefined, args);
  for (const tool of ["routine_check_set", "routine_check_clear", "watch_pull_request"])
    assert.match((await use(tool)) ?? "", /reached their limit/, tool);
  for (const action of ["edit", "reorder", "promote_to_steer", undefined])
    assert.match((await use("t3_queue", { action })) ?? "", /reached their limit/, String(action));
  for (const action of ["list", "read", "cancel"]) assert.equal(await use("t3_queue", { action }), null, action);
  // The server owner's own turn asks nothing: the bot answers nobody but them.
  asked.length = 0;
  stopped = "person-limit";
  const ownerGuard = createGuestToolGuard(async () => [room(["ops"], { status: "running", author: OWNER })], spend);
  assert.equal(await ownerGuard("ops", guestToolNeed("run_scheduled_task_now"), "run_scheduled_task_now"), null);
  assert.deepEqual(asked, []);
});

test("every tool the bots' server or T3's gives a bot has a need someone chose", () => {
  // The bots' own, read where each is declared, so a new module's are found too.
  const own = readdirSync(import.meta.dirname)
    .filter((file) => file.endsWith(".mts") && !file.endsWith(".test.mts"))
    .flatMap((file) => [
      ...readFileSync(path.join(import.meta.dirname, file), "utf8").matchAll(/^ +name: "([a-z0-9_]+)",\n +title:/gm),
    ])
    .map(([, name]) => name!);
  for (const name of ["vault_list", "memory_remember", "app_connect", "room_discussion_open", "projects_find"])
    assert.ok(own.includes(name), `${name} is found`);
  const all = new Set([...own, ...Object.keys(T3_TOOL_RULES), ...RELAYED_T3_TOOLS, ...DIRECT_T3_TOOLS]);
  const missing = [...all].filter((name) => guestToolNeed(name) === "unclassified");
  assert.deepEqual(missing, [], "give each a need in GUEST_TOOL_NEEDS (guest-turn-tools.mts)");
});
