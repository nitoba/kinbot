// A stand-in for Anthropic's API, for tests that run the Claude Code installed here on scripted tool calls (never a real account). Each
// request of the conversation is answered with the next call; once they are over, with a word. What Claude answered each is kept.
import { spawn } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import type { TestContext } from "node:test";
import { keysRootOf } from "./app-keys.mts";
import {
  hardeningRecordFile,
  installWrapper,
  isolationPlan,
  installGuard,
  installRelay,
  syncClaudeHardening,
  type HardeningOptions,
  type IsolationPaths,
} from "./isolation.mts";
import { renderPlatformWrapper } from "./isolation-macos.mts";
import { CONVERSATION_KEY } from "./people-lock.mts";
import { CONVERSATION_HEADER } from "./t3-tools-relay.mts";
import { ownersConversations } from "./people-lock-testkit.mts";
import { testDir } from "./testdirs.mts";

export type ScriptedCall = { name: string; input: Record<string, unknown> };
type Block = {
  type: string;
  text?: string;
  tool_use_id?: string;
  content?: unknown;
  is_error?: boolean;
};
const wordsOf = (content: unknown): string =>
  typeof content === "string"
    ? content
    : Array.isArray(content)
      ? (content as Block[]).map((block) => block.text ?? "").join("\n")
      : "";

export async function fakeClaudeApi() {
  let calls: ScriptedCall[] = [];
  let next = 0;
  /** In the calls' ids: a conversation that goes on has the ones of its sessions before. */
  let session = 0;
  const results = new Map<string, { text: string; error: boolean }>();
  const asked: { system: string; messages: string; tools: string[]; model: string }[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const json = (body: unknown) => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(body));
      };
      if (!req.url?.startsWith("/v1/messages")) return json({});
      if (req.url.includes("count_tokens")) return json({ input_tokens: 10 });
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      const tools: string[] = (body.tools ?? []).map((tool: { name: string }) => tool.name);
      for (const message of body.messages)
        if (Array.isArray(message.content))
          for (const block of message.content as Block[])
            if (block.type === "tool_result")
              results.set(block.tool_use_id!, { text: wordsOf(block.content), error: block.is_error === true });
      // Claude asks for small things besides (a title), with no tools.
      const main = tools.length > 0;
      if (main)
        asked.push({ system: wordsOf(body.system), messages: JSON.stringify(body.messages), tools, model: body.model });
      const call = main ? calls[next] : undefined;
      const block = call
        ? { type: "tool_use", id: `toolu_${session}_${next++}`, name: call.name, input: call.input }
        : { type: "text", text: "All done here." };
      const usage = { input_tokens: 10, output_tokens: 5 };
      const message = { id: `msg_${Date.now()}_${next}`, type: "message", role: "assistant", model: body.model };
      const stop = call ? "tool_use" : "end_turn";
      if (!body.stream) return json({ ...message, content: [block], stop_reason: stop, usage });
      res.writeHead(200, { "content-type": "text/event-stream" });
      const event = (type: string, data: object) =>
        res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
      event("message_start", { message: { ...message, content: [], stop_reason: null, usage } });
      event("content_block_start", {
        index: 0,
        content_block: call ? { ...block, input: {} } : { type: "text", text: "" },
      });
      event("content_block_delta", {
        index: 0,
        delta: call
          ? { type: "input_json_delta", partial_json: JSON.stringify(call.input) }
          : { type: "text_delta", text: "All done here." },
      });
      event("content_block_stop", { index: 0 });
      event("message_delta", { delta: { stop_reason: stop }, usage: { output_tokens: 5 } });
      event("message_stop", {});
      res.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    asked,
    /** Sets the calls of the next session. */
    script(list: ScriptedCall[]) {
      calls = list;
      next = 0;
      session++;
      results.clear();
      asked.length = 0;
    },
    /** What Claude gave back for the call at `index`. */
    result: (index: number) => results.get(`toolu_${session}_${index}`),
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

/**
 * A bot in the bots' folder of a home made for the test, isolated as the gateway isolates one (the wrapper, and the settings in its
 * folder), and the Claude installed here run in it against `fakeClaudeApi`.
 */
export async function isolatedBot(
  t: TestContext,
  {
    claude,
    bwrap,
    hardening,
    places,
    gateway,
  }: {
    claude: string;
    bwrap: string;
    hardening?: (home: string) => Partial<HardeningOptions>;
    /** The projects bots were made from, and the like. */
    places?: (home: string) => Partial<IsolationPaths>;
    /** Stands in for the gateway: the wrapper asks it whose a conversation is, and Claude finds the bot's own server there. */
    gateway?: (asked: { path: string; body: any; headers: http.IncomingHttpHeaders }) => unknown;
  },
) {
  const root = testDir("claude-bot-");
  const home = path.join(root, "home");
  const kinbotHome = path.join(home, ".kinbot");
  const botsRoot = path.join(kinbotHome, "bots");
  const bot = path.join(botsRoot, "fiscal");
  const userdata = path.join(home, ".t3", "userdata");
  for (const dir of [path.join(botsRoot, ".botapp"), bot, keysRootOf(home), userdata, path.join(home, ".claude")])
    mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(home, ".claude.json"), "{}");
  const paths: IsolationPaths = {
    home,
    kinbotHome,
    botsRoot,
    vaultFile: path.join(kinbotHome, "vault.enc"),
    vaultKeyFile: path.join(kinbotHome, ".vault-key"),
    t3Userdata: userdata,
    ...places?.(home),
  };
  const plan = isolationPlan(paths);
  const binDir = path.join(kinbotHome, "bin");
  let relay;
  if (gateway) {
    const server = http.createServer(async (req, res) => {
      let text = "";
      for await (const chunk of req) text += chunk;
      const answer = gateway({ path: req.url!, body: text ? JSON.parse(text) : null, headers: req.headers });
      res.writeHead(answer === undefined ? 503 : 200, { "content-type": "application/json" });
      res.end(JSON.stringify(answer ?? {}));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    t.after(() => (server.closeAllConnections(), server.close()));
    const at = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const info = path.join(keysRootOf(home), "t3-tools.json");
    writeFileSync(info, JSON.stringify({ url: `${at}/mcp/t3`, secret: "relay-key" }));
    installGuard(binDir);
    relay = { runtime: process.execPath, script: installRelay(binDir), info, dir: binDir };
    const headers = { Authorization: "Bearer bot-key", [CONVERSATION_HEADER]: `\${${CONVERSATION_KEY}:-}` };
    writeFileSync(
      path.join(bot, ".mcp.json"),
      JSON.stringify({ mcpServers: { bot: { type: "http", url: `${at}/mcp/bot`, headers } } }),
    );
  }
  await syncClaudeHardening({
    enabled: true,
    privacy: true,
    plan,
    botDir: bot,
    recordFile: hardeningRecordFile(kinbotHome, bot),
    ...hardening?.(home),
  });
  const wrapper = installWrapper({
    binDir,
    ...renderPlatformWrapper("linux", { bwrap, claude, plan, relay, name: "kinbot-claude", binDir }),
  });
  ownersConversations(plan);
  const api = await fakeClaudeApi();
  t.after(() => {
    api.close();
    rmSync(root, { recursive: true, force: true });
  });
  /** One session with these calls; what Claude printed, a message each. */
  function run(
    args: string[],
    calls: ScriptedCall[] = [],
    env: NodeJS.ProcessEnv = {},
    /** Claude itself in place of the wrapper, for what its own settings hold. */
    program: string = wrapper,
    /** Where it starts: the bot's folder. */
    cwd: string = bot,
  ): Promise<any[]> {
    api.script(calls);
    return new Promise((resolve, reject) => {
      const child = spawn(
        program,
        ["-p", "--output-format", "stream-json", "--verbose", "--permission-mode", "bypassPermissions", ...args],
        {
          cwd,
          stdio: ["ignore", "pipe", "pipe"],
          env: {
            PATH: process.env.PATH,
            HOME: home,
            ANTHROPIC_API_KEY: "sk-ant-not-a-key",
            ANTHROPIC_BASE_URL: api.url,
            DISABLE_AUTOUPDATER: "1",
            CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
            ...env,
          },
        },
      );
      let out = "";
      let errors = "";
      child.stdout.on("data", (chunk) => (out += chunk));
      child.stderr.on("data", (chunk) => (errors += chunk));
      const timer = setTimeout(() => child.kill("SIGKILL"), 90_000);
      child.on("close", () => {
        clearTimeout(timer);
        const lines = out.split("\n").filter((line) => line.startsWith("{"));
        if (!lines.length) return reject(new Error(`Claude said nothing: ${errors}`));
        resolve(lines.map((line) => JSON.parse(line)));
      });
    });
  }
  return { home, kinbotHome, bot, paths, plan, api, run };
}
