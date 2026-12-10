// (#67) The words Details › Access builds from the gateway's answer.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  enabledMcpServers,
  folderTag,
  hiddenSummary,
  newFolders,
  remoteMachine,
  shortScope,
} from "../src/lib/kinbot/accessView.ts";

test("the hidden line names the first groups and counts the rest", () => {
  const ids = [
    "kinbot-keys",
    "t3-data",
    "other-bots",
    "kinbot-data",
    "browsers",
    "credentials",
    "history",
    "owner-memory",
    "session",
  ] as const;
  assert.equal(hiddenSummary(ids.map((id) => ({ id }))), "Hidden: your keys, T3's data, other bots and 6 more");
  assert.equal(hiddenSummary(ids.slice(0, 3).map((id) => ({ id }))), "Hidden: your keys, T3's data and other bots");
  assert.equal(hiddenSummary([{ id: "browsers" }]), "Hidden: browser cookies");
  assert.equal(hiddenSummary([]), "Nothing is hidden");
});

test("a folder tag says what the bot may do there", () => {
  assert.equal(folderTag({ path: "~/a", mode: "write", kind: "bot" }), "read & write");
  assert.equal(folderTag({ path: "~/a", mode: "read", kind: "project" }), "read only");
});

test("only a folder that was not in the last read is new, and nothing is new on the first read", () => {
  const a = { path: "~/a", mode: "write", kind: "bot" } as const;
  const b = { path: "~/b", mode: "write", kind: "project" } as const;
  assert.deepEqual(newFolders(null, [a, b]), []);
  assert.deepEqual(newFolders([a], [a, b]), ["~/b"]);
  assert.deepEqual(newFolders([a, b], [a]), []);
});

test("a bot is remote when its active machine isn't this one", () => {
  const machines = [
    { environmentId: "here", local: true },
    { environmentId: "srv", local: false, label: "nitoba-server" },
  ] as never;
  assert.equal(remoteMachine({}, machines), null);
  assert.equal(remoteMachine({ activeEnvironmentId: "here" }, machines), null);
  assert.equal(remoteMachine({ environmentId: "local" }, machines), null);
  assert.equal(remoteMachine({ activeEnvironmentId: "srv" }, machines)?.label, "nitoba-server");
  assert.equal(remoteMachine({ activeEnvironmentId: "srv" }, null), null);
});

test("the MCP servers a bot starts: the global ones that are on, and its own over them", () => {
  const list = {
    supported: true,
    servers: { gmail: { enabled: true }, off: { enabled: false }, shared: { enabled: true } },
    projects: { p1: { shared: { enabled: false }, mine: { enabled: true } } },
  } as never;
  assert.deepEqual(enabledMcpServers(list, "p1"), ["gmail", "mine"]);
  assert.deepEqual(enabledMcpServers(list, null), ["gmail", "shared"]);
  assert.deepEqual(enabledMcpServers(null, "p1"), []);
  assert.deepEqual(enabledMcpServers({ supported: false, servers: {}, projects: {} } as never, "p1"), []);
});

test("a rule's scope reads short: the command, the tool, the app", () => {
  assert.equal(shortScope({ type: "command", prefix: "rm -rf" }), "rm -rf");
  assert.equal(shortScope({ type: "tool", name: "mcp_x" }), "mcp_x");
  assert.equal(shortScope({ type: "app", name: "Gmail" }), "Gmail app");
  assert.match(shortScope({ type: "kind", kind: "file-change" }), /file/i);
});
