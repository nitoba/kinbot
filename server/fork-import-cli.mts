// `kinbot import-threebot`'s wiring to this machine: where T3 Code is, how to ask the new gateway, which Bun. The command itself
// is fork-import-threebot.mts; this is what it is handed.
import { homedir } from "node:os";
import path from "node:path";
import { readFileSync } from "node:fs";
import { CLI_NAME } from "../shared/brand.mts";
import { parseEnv } from "./fork-env.mts";
import { importThreebot } from "./fork-import-threebot.mts";
import type { ImportResult, Ready } from "./fork-import-model.mts";
import { t3PortFromClient } from "./fork-import-t3.mts";
import { findBun } from "./fork-migrate.mts";
import { currentVersion, packageRoot, run } from "./release.mts";
import { T3Client } from "./t3rpc.mts";

const readText = (file: string) => {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return "";
  }
};

async function getJson(url: string, timeoutMs = 4000): Promise<Record<string, any> | null> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    return res.ok ? await res.json() : null;
  } catch {
    return null;
  }
}

/** The new gateway's own answers: the deep check, and the plain one that names the product. Null while nothing answers. */
export async function readyOn(port: number): Promise<Ready | null> {
  const plain = await getJson(`http://127.0.0.1:${port}/api/health`);
  if (!plain) return null;
  const deep = await getJson(`http://127.0.0.1:${port}/api/health/ready`, 15_000);
  return {
    ...(deep ?? { ok: false, problems: ["its deep health check didn't answer"] }),
    product: typeof plain.product === "string" ? plain.product : null,
  };
}

export function runImportCommand({
  confirm,
  say,
  rollbackOnly = false,
}: {
  confirm: (question: string) => Promise<boolean>;
  say: (line: string) => void;
  rollbackOnly?: boolean;
}): Promise<ImportResult> {
  const osHome = homedir();
  const env = process.env;
  return importThreebot({
    osHome,
    env,
    platform: process.platform,
    say,
    confirm,
    rollbackOnly,
    exec: run,
    bun: findBun,
    release: { root: packageRoot, version: currentVersion() },
    t3: async () => {
      // The old install's own settings say where T3 Code is and which token it uses (the data folder is where it was or, once moved, is).
      const home =
        [path.join(osHome, ".threebot"), path.join(osHome, ".kinbot")].find((dir) =>
          readText(path.join(dir, ".env")),
        ) ?? path.join(osHome, ".threebot");
      const settings = parseEnv(readText(path.join(home, ".env")));
      const url = String(settings.T3_URL || env.T3_URL || "http://127.0.0.1:3773").replace(/\/$/, "");
      const tokenFile = settings.T3_TOKEN_FILE || path.join(home, "t3-token");
      const token = env.T3_TOKEN?.trim() || readText(tokenFile).trim();
      if (!token) throw new Error(`no T3 token in ${tokenFile}`);
      const client = new T3Client({ baseUrl: url, token, clientLabel: `${CLI_NAME}-import`, timeoutMs: 15_000 });
      await client.connect();
      client.timeoutMs = undefined;
      return t3PortFromClient(client);
    },
    ready: readyOn,
    t3Dir: env.T3_STATE_DIR || path.join(osHome, ".t3", "userdata"),
    binDir: env.KINBOT_INSTALL_BIN_DIR || path.join(osHome, ".local", "bin"),
    claudeDir: env.CLAUDE_CONFIG_DIR?.trim() || path.join(osHome, ".claude"),
    installDeps: async (serverDir, bun) =>
      void (await run(bun, ["install", "--frozen-lockfile", "--production"], { cwd: serverDir })),
  });
}
