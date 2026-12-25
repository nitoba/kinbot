// A headless Chrome over its debugging protocol, for the scripts that look at the built app in a real browser
// (ui-audit.mts, phone-audit.mts and its test). No dependency: Node's own WebSocket.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import path from "node:path";

type Json = any;

/** The Chrome to use: `CHROME`, one Playwright downloaded, or the machine's own (GitHub's runners have one). Null: none. */
export async function findChrome(): Promise<string | null> {
  if (process.env.CHROME) return process.env.CHROME;
  const cache = path.join(homedir(), ".cache", "ms-playwright");
  for (const folder of (await readdir(cache).catch(() => [])).toSorted().toReversed()) {
    const shell = path.join(cache, folder, "chrome-headless-shell-linux64", "chrome-headless-shell");
    if (folder.startsWith("chromium_headless_shell-") && existsSync(shell)) return shell;
  }
  const names = ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser"];
  for (const folder of (process.env.PATH ?? "").split(path.delimiter))
    for (const name of names) if (existsSync(path.join(folder, name))) return path.join(folder, name);
  const mac = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  return existsSync(mac) ? mac : null;
}

export type Chrome = Awaited<ReturnType<typeof openChrome>>;

export async function openChrome() {
  const program = await findChrome();
  if (!program) throw new Error("Set CHROME to a Chrome or Chromium.");
  const profile = await mkdtemp(path.join(tmpdir(), "kinbot-ui-audit-"));
  const child = spawn(
    program,
    [
      "--headless",
      "--no-sandbox",
      "--hide-scrollbars",
      // A whole Chrome keeps the pages left behind, with their streams: six of those and the next page's requests wait a minute.
      "--disable-features=BackForwardCache",
      // Nothing from outside: what a page shows can't depend on the network of who measures it.
      "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost",
      "--lang=pt-BR",
      "--remote-debugging-port=0",
      `--user-data-dir=${profile}`,
      "about:blank",
    ],
    { stdio: ["ignore", "ignore", "pipe"] },
  );
  const endpoint = await new Promise<string>((done, fail) => {
    let said = "";
    child.stderr.on("data", (chunk) => {
      said += chunk;
      const match = /ws:\/\/\S+/.exec(said);
      if (match) done(match[0]);
    });
    child.once("exit", () => fail(new Error(`Chrome left: ${said}`)));
  });
  const socket = new WebSocket(endpoint);
  await new Promise((done) => socket.addEventListener("open", done, { once: true }));
  let serial = 0;
  const waiting = new Map<number, { done: (value: Json) => void; fail: (error: Error) => void }>();
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(String(event.data));
    const asked = waiting.get(message.id);
    if (!asked) return;
    waiting.delete(message.id);
    if (message.error) asked.fail(new Error(message.error.message));
    else asked.done(message.result);
  });
  const send = (method: string, params: object = {}, sessionId?: string) =>
    new Promise<Json>((done, fail) => {
      waiting.set(++serial, { done, fail });
      socket.send(JSON.stringify({ id: serial, method, params, sessionId }));
    });
  const { targetId } = await send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
  const page = (method: string, params: object = {}) => send(method, params, sessionId);
  await page("Page.enable");
  await page("Runtime.enable");
  return {
    page,
    async run(source: string): Promise<Json> {
      const said = await page("Runtime.evaluate", { expression: source, awaitPromise: true, returnByValue: true });
      if (said.exceptionDetails)
        throw new Error(said.exceptionDetails.exception?.description ?? said.exceptionDetails.text);
      return said.result.value;
    },
    async close() {
      const left = new Promise((done) => child.once("exit", done));
      socket.close();
      child.kill();
      await left;
      await rm(profile, { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
    },
  };
}
