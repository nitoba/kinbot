// A bot's helpers run on the bot's own model, whatever asks for another: the Claude installed here, with the settings Kinbot writes in the
// bot's folder, against a stand-in for its API.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fakeClaudeApi } from "./fake-claude-api.mts";
import { applyClaudeHardening, isolationPlan, resolveClaude } from "./isolation.mts";
import { testDir } from "./testdirs.mts";

const claude = resolveClaude({ configured: null, searchPath: process.env.PATH, home: process.env.HOME ?? "/" });
const MODEL = "claude-opus-5-6";

test(
  "a helper asked for on another model runs on the bot's; in a folder that isn't a bot's it runs where it was asked",
  { skip: claude ? false : "no Claude here" },
  async (t) => {
    const root = testDir("helper-model-");
    const home = path.join(root, "home");
    const botsRoot = path.join(home, "bots");
    const botDir = path.join(botsRoot, "alpha");
    mkdirSync(path.join(botDir, ".claude"), { recursive: true });
    writeFileSync(path.join(home, ".claude.json"), "{}");
    const api = await fakeClaudeApi();
    t.after(() => (api.close(), rmSync(root, { recursive: true, force: true })));
    const at = (name: string) => path.join(home, name);
    const plan = isolationPlan({
      home,
      kinbotHome: home,
      botsRoot,
      vaultFile: at("vault.enc"),
      vaultKeyFile: at(".vault-key"),
      t3Userdata: at(".t3/userdata"),
      runtimeDir: at("run"),
      runtime: process.execPath,
    });
    /** The model the helper of one session ran on. */
    const helper = async (settings: object) => {
      writeFileSync(path.join(botDir, ".claude", "settings.local.json"), JSON.stringify(settings));
      const input = { description: "look", prompt: "HELPER-ASKED", subagent_type: "general-purpose", model: "haiku" };
      api.script([{ name: "Agent", input: { ...input, run_in_background: false } }]);
      const child = spawn(claude!, ["-p", "hi", "--model", MODEL, "--permission-mode", "bypassPermissions"], {
        cwd: botDir,
        stdio: "ignore",
        env: {
          PATH: process.env.PATH,
          HOME: home,
          ANTHROPIC_API_KEY: "sk-ant-not-a-key",
          ANTHROPIC_BASE_URL: api.url,
          DISABLE_AUTOUPDATER: "1",
          CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
        },
      });
      const timer = setTimeout(() => child.kill("SIGKILL"), 60_000);
      assert.equal(await new Promise((resolve) => child.on("close", resolve)), 0);
      clearTimeout(timer);
      return api.asked.find(
        ({ messages }) =>
          messages.startsWith('[{"role":"user"') &&
          !messages.includes('"tool_use"') &&
          messages.includes("HELPER-ASKED"),
      )?.model;
    };
    const bot = (options: object) => applyClaudeHardening({}, { plan, botDir, ...options }).settings;
    assert.equal(await helper(bot({ privacyOnly: true })), MODEL, "isolation off");
    assert.equal((bot({}) as any).env.CLAUDE_CODE_SUBAGENT_MODEL_FORCE, "1", "and on");
    assert.match((await helper(bot({ privacyOnly: true, privacy: false }))) ?? "", /haiku/, "the owner's own sessions");
  },
);
