import { spawn } from "node:child_process";
import { chmodSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import type { TestContext } from "node:test";
import {
  bwrapStatus,
  installRelay,
  installWrapper,
  isolationPlan,
  renderWrapper,
  type IsolationPlan,
} from "./isolation.mts";
import { EVERY, ownSettings, peopleSettings } from "./people-lock.mts";
import { testDir } from "./testdirs.mts";

const bwrap = bwrapStatus();
const program = bwrap.ok ? bwrap.bwrap : "";

/** Whose conversations the wrapper finds on the gateway's list: these, or every one, as where nobody but the owner has an account. */
export function ownersConversations(plan: IsolationPlan, ids: readonly string[] = [EVERY]) {
  mkdirSync(path.dirname(plan.ownerConversations), { recursive: true });
  writeFileSync(plan.ownerConversations, ids.map((id) => `${id}\n`).join(""));
}

export function furnish(bot: string) {
  for (const dir of ["memory", ".bot/routines", ".bot/tools/bin"]) mkdirSync(path.join(bot, dir), { recursive: true });
  writeFileSync(path.join(bot, "AGENTS.md"), "OWNERS-INSTRUCTIONS\n");
  symlinkSync("AGENTS.md", path.join(bot, "CLAUDE.md"));
  writeFileSync(path.join(bot, "memory", "MEMORY.md"), "- one\n");
  writeFileSync(path.join(bot, ".bot", "bot.json"), "{}");
}

/** A bot whose sessions run `sh`, given the script, in place of Claude. `answers`: what a gateway says of a conversation. */
export async function install(
  t: TestContext,
  answers?: (threadId: string) => unknown,
  {
    shell = "",
    bin = program,
    bots,
    adopted = [],
    accounts = [],
    before,
  }: {
    shell?: string;
    bin?: string;
    /** Where the bots' folder and the projects bots were made from are, from the home folder. */
    bots?: string;
    adopted?: string[];
    /** Claude's accounts besides `~/.claude`. */
    accounts?: string[];
    /** Runs once the folders are there, before the wrapper is written. */
    before?: (home: string) => void;
  } = {},
) {
  const root = testDir("people-lock-");
  const home = path.join(root, "home");
  const kinbotHome = path.join(home, ".kinbot");
  const botsRoot = bots ? path.join(home, bots) : path.join(kinbotHome, "bots");
  const bot = path.join(botsRoot, "alpha");
  const binDir = path.join(kinbotHome, "bin");
  const plan = isolationPlan({
    home,
    kinbotHome,
    botsRoot,
    vaultFile: path.join(kinbotHome, "vault.enc"),
    vaultKeyFile: path.join(kinbotHome, ".vault-key"),
    t3Userdata: path.join(home, ".t3", "userdata"),
    runtimeDir: path.join(root, "run"),
    adoptedProjects: adopted.map((dir) => path.join(home, dir)),
    claudeAccounts: accounts.map((dir) => path.join(home, dir)),
  });
  for (const dir of [...plan.required, bot]) mkdirSync(dir, { recursive: true });
  furnish(bot);
  before?.(home);
  const asked: { bearer?: string; url?: string; cwd: string; threadId: string; key?: string }[] = [];
  let relay;
  if (answers) {
    const server = http.createServer(async (req, res) => {
      let text = "";
      for await (const chunk of req) text += chunk;
      const body = JSON.parse(text);
      asked.push({ bearer: req.headers.authorization, url: req.url, ...body });
      const owner = answers(body.threadId);
      res.writeHead(owner === undefined ? 503 : 200);
      res.end(JSON.stringify(owner === "common" ? { owner: true, common: true } : { owner }));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    t.after(() => (server.closeAllConnections(), server.close()));
    const info = path.join(home, ".config", "kinbot", "keys", "t3-tools.json");
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp/t3`;
    writeFileSync(info, JSON.stringify({ url, secret: "relay-key" }));
    relay = { runtime: process.execPath, script: installRelay(binDir), info, dir: binDir };
  }
  const fake = path.join(root, "claude");
  writeFileSync(fake, '#!/bin/sh\nexec sh -c "$1"\n');
  chmodSync(fake, 0o755);
  const wrapper = installWrapper({
    binDir,
    script: renderWrapper({ bwrap: bin, claude: fake, plan, relay }),
    people: peopleSettings(botsRoot),
    own: ownSettings(botsRoot, (file) => `ask ${file}`),
  });
  function start(script: string, { thread = "t-people", cwd = bot, path: PATH = process.env.PATH, how = shell } = {}) {
    const child = spawn(how || wrapper, how ? [wrapper, script] : [script], {
      cwd,
      env: { PATH, HOME: home, ...(thread ? { T3CODE_THREAD_ID: thread } : {}) },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    let said = "";
    child.stdout.on("data", (chunk) => (out += chunk));
    child.stderr.on("data", (chunk) => (said += chunk));
    return new Promise<{ out: string; said: string; code: number | null }>((resolve) =>
      child.on("close", (code) => resolve({ out, said, code })),
    );
  }
  return { root, home, kinbotHome, botsRoot, bot, plan, asked, start };
}

/** `name: yes` for each of these that a session could do. */
export const tries = (all: Record<string, string>) =>
  Object.entries(all)
    .map(([name, command]) => `if (${command}) 2>/dev/null; then echo '${name}: yes'; else echo '${name}: no'; fi`)
    .join("\n");
export const could = (out: string) => [...out.matchAll(/^(\S+): yes$/gm)].map(([, name]) => name);
