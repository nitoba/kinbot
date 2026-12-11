// (#162) A real gateway, with bots isolated, finding `~/.config` turned into a link: every request answers 503 with what is
// wrong and the change that fixes it, the page says it in plain words, `kinbot isolation off` still works from the
// terminal, and the change offered opens Kinbot again with its keys. Temp HOME and a fake T3 only.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, readFileSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { startFakeT3 } from "../scripts/fixture-t3.mts";
import { appKeysDir } from "./app-keys.mts";
import { testDir } from "./testdirs.mts";

const cli = fileURLToPath(new URL("./cli.mts", import.meta.url));
const posix = { skip: process.platform === "win32" && "links" };

async function freePort(): Promise<number> {
  const server = net.createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as net.AddressInfo;
  server.close();
  await once(server, "close");
  return port;
}

test(
  "isolated, with ~/.config turned into a link: closed in plain words, the way out works, and the fix opens it",
  posix,
  async (t) => {
    const home = testDir("config-gateway-");
    const kinbotHome = path.join(home, ".kinbot");
    const dist = path.join(home, "dist");
    mkdirSync(dist);
    writeFileSync(path.join(dist, "index.html"), "<!doctype html><title>app</title>");
    mkdirSync(path.join(home, "t3"));
    const t3 = await startFakeT3(path.join(home, "t3"));
    t.after(() => t3.close());
    mkdirSync(path.join(kinbotHome, "bots", ".botapp"), { recursive: true });
    writeFileSync(
      path.join(kinbotHome, ".env"),
      `T3_URL=http://127.0.0.1:${t3.port}\nBOT_PASSWORD=a-long-password-here\nT3_TOKEN=fixture-only\n`,
      { mode: 0o600 },
    );
    const env = {
      PATH: process.env.PATH ?? "",
      HOME: home,
      KINBOT_HOME: kinbotHome,
      CODEX_HOME: path.join(home, "codex"),
      HOST: "127.0.0.1",
      STATIC_DIR: dist,
      T3_SECRETS_DIR: path.join(home, "secrets"),
      KINBOT_MEMORY: "off",
      KINBOT_ACCOUNT_SETUP: "off",
    };
    const children = new Set<ReturnType<typeof spawn>>();
    t.after(async () => {
      for (const child of children)
        if (child.exitCode === null && child.signalCode === null) {
          child.kill("SIGKILL");
          await once(child, "exit");
        }
    });
    const start = async (ready: RegExp) => {
      const port = await freePort();
      let log = "";
      const child = spawn(process.execPath, [cli, "serve"], {
        env: { ...env, PORT: String(port) },
        stdio: ["ignore", "pipe", "pipe"],
      });
      children.add(child);
      for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk) => (log += chunk));
      for (let waited = 0; !ready.test(log); waited += 50) {
        assert.ok(waited < 30_000 && child.exitCode === null, `the gateway starts\n${log}`);
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      // It says so just before it listens.
      for (let tries = 0; tries < 200; tries++) {
        if (
          await fetch(`http://127.0.0.1:${port}/api/health`).then(
            () => true,
            () => false,
          )
        )
          break;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      const stop = async () => {
        child.kill("SIGKILL");
        await once(child, "exit");
      };
      return { base: `http://127.0.0.1:${port}`, stop, log: () => log };
    };
    // A first start makes the keys' folder and its keys, which must survive.
    await (await start(/bot gateway on/)).stop();
    const keys = appKeysDir(home, kinbotHome);
    const sessionKey = readFileSync(path.join(keys, "session-secret"), "utf8");
    // Isolation on, as the switch leaves it; then ~/.config moves into a dotfiles folder behind a link.
    mkdirSync(path.join(kinbotHome, "bin"), { recursive: true });
    writeFileSync(
      path.join(kinbotHome, "bin", "isolation-state.json"),
      JSON.stringify({ enabled: true, previous: {}, wrappers: {}, error: null }),
    );
    const dotfiles = path.join(home, "dotfiles", "config");
    mkdirSync(path.dirname(dotfiles));
    renameSync(path.join(home, ".config"), dotfiles);
    symlinkSync(dotfiles, path.join(home, ".config"));

    const closed = await start(/stays closed/);
    for (const route of ["/api/bots", "/api/isolation", "/api/account"]) {
      const answer = await fetch(closed.base + route);
      assert.equal(answer.status, 503, route);
      const body = await answer.json();
      assert.equal(body.code, "isolation-untrusted", route);
      assert.match(body.found, /\.config is a link/);
      assert.equal(body.off, "kinbot isolation off");
      // GNU mv -T on Linux; elsewhere (macOS) a check that nothing came back between the rm and the mv.
      assert.match(
        body.fix,
        /^rm '.*\/\.config' && (mv -T |\[ ! -e '.*\/\.config' \] && mv )'.*\/dotfiles\/config' '.*\/\.config' && ln -s /,
      );
    }
    const page = await fetch(closed.base, { headers: { accept: "text/html", "accept-language": "en" } });
    const html = await page.text();
    assert.match(html, /Kinbot is closed/);
    assert.match(html, /one of Kinbot&#39;s folders is now a link/);
    assert.match(html, /data-copy="kinbot isolation off"/);
    assert.match(closed.log(), /The fix: rm /);
    const body = (await (await fetch(`${closed.base}/api/bots`)).json()) as { fix: string };
    await closed.stop();

    // The way out from the terminal works while the page is closed (not spawnSync: the fake T3 answers from this process).
    const off = spawn(process.execPath, [cli, "isolation", "off"], { env: { ...env, PORT: "1" } });
    let said = "";
    for (const stream of [off.stdout, off.stderr]) stream.on("data", (chunk) => (said += chunk));
    await once(off, "exit");
    // The fixture's T3 has no settings to change: that it was asked shows nothing of Kinbot's own stood in the way (turning
    // it off against a T3 that answers is isolation-control.test.mts's).
    assert.match(said, /Unavailable in local fixture: server\.getSettings/);

    // And so does the change offered, with isolation on again: Kinbot opens, and its keys are the ones it had.
    writeFileSync(
      path.join(kinbotHome, "bin", "isolation-state.json"),
      JSON.stringify({ enabled: true, previous: {}, wrappers: {}, error: null }),
    );
    const fixed = spawnSync("bash", ["-c", body.fix], { encoding: "utf8" });
    assert.equal(fixed.status, 0, fixed.stderr);
    const open = await start(/bot gateway on/);
    assert.notEqual((await fetch(`${open.base}/api/bots`)).status, 503);
    assert.equal(
      readFileSync(path.join(keys, "session-secret"), "utf8"),
      sessionKey,
      "the same keys: nobody signs in again",
    );
    await open.stop();
  },
);
