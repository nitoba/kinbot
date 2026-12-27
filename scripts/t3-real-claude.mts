// A `claude` that answers T3 by itself, for `t3-real.mts`: no model, no network. What it does is in the words it is asked:
//   MAIL       sends an e-mail through an app (a call that ended), then goes on with the rest
//   READ<n>    reads n times through an app, each with a long result
//   CUT        begins a call to an app that never ends
//   WAIT       goes on until somebody stops it
//   HOW        says what it was started with (the folders given to it, and whether their CLAUDE.md loads)
//   STOP       the account is at its limit; STOP-TWO only on the second account
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";

const args = process.argv.slice(2);
const arg = (name: string) => {
  const at = args.findIndex((one) => one === name || one.startsWith(`${name}=`));
  return at < 0 ? undefined : args[at]!.includes("=") ? args[at]!.slice(name.length + 1) : args[at + 1];
};
const out = (value: object) => process.stdout.write(`${JSON.stringify(value)}\n`);
const LOADS_CLAUDE_MD = "CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD";
const second = (process.env.CLAUDE_CONFIG_DIR ?? "").includes("acct2");

if (args.includes("--version")) {
  console.log("2.1.346 (Claude Code)");
  process.exit();
}
if (args.slice(0, 2).includes("auth")) {
  out({ loggedIn: true, authMethod: "claude.ai", apiProvider: "firstParty", subscriptionType: "max" });
  process.exit();
}
if (!args.some((one) => one.startsWith("--output-format"))) process.exit();

const session_id = arg("--session-id") ?? arg("--resume") ?? randomUUID();
const model = arg("--model") ?? "claude-opus-5-6";
const usage = { input_tokens: 100, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, output_tokens: 20 };
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const turn = { stopped: false };

const says = (content: object[]) =>
  out({
    type: "assistant",
    message: {
      id: `msg_${randomUUID()}`,
      type: "message",
      role: "assistant",
      model,
      content,
      stop_reason: null,
      usage,
    },
    parent_tool_use_id: null,
    session_id,
    uuid: randomUUID(),
  });
const result = (text: string, limit = false) =>
  out({
    type: "result",
    subtype: "success",
    is_error: limit,
    duration_ms: 10,
    duration_api_ms: 10,
    num_turns: 1,
    result: text,
    stop_reason: "end_turn",
    session_id,
    total_cost_usd: 0,
    usage,
    modelUsage: {},
    permission_denials: [],
    uuid: randomUUID(),
    ...(limit ? { api_error_status: 429, terminal_reason: "api_error" } : {}),
  });
function call(name: string, input: object, returned?: string) {
  const id = `toolu_${randomUUID().slice(0, 12)}`;
  says([{ type: "tool_use", id, name, input }]);
  if (returned === undefined) return;
  out({
    type: "user",
    message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: returned }] },
    parent_tool_use_id: null,
    session_id,
    uuid: randomUUID(),
  });
}

async function answer(text: string) {
  turn.stopped = false;
  out({
    type: "system",
    subtype: "init",
    session_id,
    cwd: process.cwd(),
    model,
    tools: [],
    mcp_servers: [],
    permissionMode: "bypassPermissions",
    slash_commands: [],
    apiKeySource: "none",
    claude_code_version: "2.1.346",
    output_style: "default",
    skills: [],
    plugins: [],
    uuid: randomUUID(),
  });
  // T3 hands a new account the conversation so far with its message: an ASK that isn't the last thing said is of before.
  const asked = text.slice(text.lastIndexOf("ASK "));
  if (asked.startsWith("ASK ") && !/\[Kinbot\]|SECOND|THIRD/u.test(asked)) {
    if (asked.includes("MAIL")) call("mcp__gmail__send_email", { to: "ana@example.com" }, "sent id 1");
    const reads = Number(/READ(\d+)/u.exec(asked)?.[1] ?? 0);
    for (let at = 0; at < reads; at++) call("mcp__gmail__search", { q: `k${at}` }, "x".repeat(4_000));
    if (asked.includes("CUT")) call("mcp__gmail__send_email", { to: "bia@example.com" });
    if (asked.includes("WAIT")) {
      while (!turn.stopped) await pause(100);
      return result("stopped");
    }
    if (asked.includes("STOP") && (second || !asked.includes("STOP-TWO"))) {
      for (let waited = 0; waited < 30 && !turn.stopped; waited++) await pause(100);
      return result("You've hit your limit", true);
    }
  }
  if (asked.includes("HOW")) {
    const folders = args.filter((one) => one.startsWith("--add-dir=")).map((one) => one.slice(10));
    says([
      {
        type: "text",
        text: JSON.stringify([folders, process.env[LOADS_CLAUDE_MD] ?? null, arg("--resume") !== undefined]),
      },
    ]);
    return result("ok");
  }
  says([{ type: "text", text: `ok ${second ? "two" : "one"}` }]);
  result("ok");
}

createInterface({ input: process.stdin }).on("line", (line) => {
  const said = JSON.parse(line) as Record<string, any>;
  if (said.type === "control_request") {
    const { subtype } = said.request;
    if (subtype === "interrupt") turn.stopped = true;
    const response =
      subtype === "initialize"
        ? {
            commands: [],
            agents: [],
            output_style: "default",
            available_output_styles: ["default"],
            models: [{ value: "claude-opus-5-6", displayName: "Opus", description: "x" }],
            account: { email: "x@example.com", subscriptionType: "max" },
            pid: process.pid,
          }
        : subtype === "mcp_set_servers"
          ? { added: [], removed: [], errors: {} }
          : {};
    out({ type: "control_response", response: { subtype: "success", request_id: said.request_id, response } });
  } else if (said.type === "user") {
    const { content } = said.message;
    void answer(
      typeof content === "string" ? content : content.map((one: { text?: string }) => one.text ?? "").join(" "),
    );
  }
});
