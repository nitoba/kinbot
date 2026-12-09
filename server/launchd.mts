// Loading a launchd agent so that it is loaded at the end (docs/design/BUN.md, slice 7).
//
// `launchctl bootout` returns before launchd has let go of the job, and a `bootstrap` sent meanwhile fails with
// `5: Input/output error` or `37: Operation already in progress`. Done blindly, that leaves no job loaded and no
// gateway. So: boot out, wait until `launchctl print` stops finding the job, and retry bootstrap on those two errors.
// When it still fails, the error says what is loaded and gives the command that loads the file.
import { mkdirSync, writeFileSync } from "node:fs";
import { userInfo } from "node:os";
import path from "node:path";
import type { run } from "./release.mts";

type Exec = typeof run;
type Sleep = (ms: number) => Promise<void>;

const defaultSleep: Sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export const guiDomain = () => `gui/${userInfo().uid}`;

/** The bootstrap errors that mean "the old job is still going away", not "this plist is wrong". */
const RACE = /Input\/output error|Operation already in progress|\b(?:5|37): /;
/** The waits between bootstrap tries: six tries in about 12 seconds. */
const BACKOFF_MS = [500, 1000, 2000, 4000, 4000];
const POLL_MS = 250;

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Polls `launchctl print` until it no longer finds the job. False when it is still loaded after `tries` looks. */
async function unloaded(target: string, exec: Exec, sleep: Sleep, tries: number): Promise<boolean> {
  for (let i = 0; ; i++) {
    try {
      await exec("launchctl", ["print", target]);
    } catch {
      return true;
    }
    if (i + 1 >= tries) return false;
    await sleep(POLL_MS);
  }
}

export type LaunchAgent = { domain?: string; label: string; file: string; exec: Exec; sleep?: Sleep };

/** Boots out `label`, waits until it is gone, and bootstraps `file` in its place. Throws only when nothing worked. */
export async function loadLaunchAgent({ domain = guiDomain(), label, file, exec, sleep = defaultSleep }: LaunchAgent) {
  const target = `${domain}/${label}`;
  await exec("launchctl", ["bootout", target]).catch(() => {});
  await unloaded(target, exec, sleep, 40);
  await exec("launchctl", ["enable", target]).catch(() => {});
  for (let attempt = 0; ; attempt++) {
    let failure: unknown;
    try {
      await exec("launchctl", ["bootstrap", domain, file]);
      return;
    } catch (error) {
      failure = error;
    }
    if (!RACE.test(message(failure))) throw failure;
    if (attempt >= BACKOFF_MS.length) {
      const stillLoaded = !(await unloaded(target, exec, sleep, 1));
      const quoted = shellQuote(file);
      throw new Error(
        `launchctl couldn't load ${file} after ${attempt + 1} tries (${message(failure)}). ` +
          (stillLoaded
            ? `launchd still has the earlier ${label} loaded. To load this file: launchctl bootout ${target}; launchctl bootstrap ${domain} ${quoted}`
            : `Nothing is loaded for ${label}, so it won't start until you run: launchctl bootstrap ${domain} ${quoted}`),
      );
    }
    await sleep(BACKOFF_MS[attempt]);
    await unloaded(target, exec, sleep, 8);
  }
}

const xml = (value: string) =>
  value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export type LaunchdJob = LaunchAgent & { args: string[]; env: Record<string, string>; workdir: string; log: string };

/**
 * Runs `args` once as a launchd job of its own: outside the job of the process that starts it, so booting that job
 * out can't take it down. The plist lives where `file` says (not LaunchAgents, so it never loads at login).
 */
export async function startLaunchdJob(job: LaunchdJob): Promise<void> {
  const env = Object.entries(job.env)
    .map(([key, value]) => `      <key>${xml(key)}</key><string>${xml(value)}</string>`)
    .join("\n");
  mkdirSync(path.dirname(job.file), { recursive: true });
  mkdirSync(path.dirname(job.log), { recursive: true }); // launchd opens the log but makes no folder for it
  writeFileSync(
    job.file,
    `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
  <dict>
    <key>Label</key><string>${xml(job.label)}</string>
    <key>ProgramArguments</key>
    <array>
${job.args.map((arg) => `      <string>${xml(arg)}</string>`).join("\n")}
    </array>
    <key>EnvironmentVariables</key>
    <dict>
${env}
    </dict>
    <key>WorkingDirectory</key><string>${xml(job.workdir)}</string>
    <key>RunAtLoad</key><true/>
    <key>KeepAlive</key><false/>
    <key>StandardOutPath</key><string>${xml(job.log)}</string>
    <key>StandardErrorPath</key><string>${xml(job.log)}</string>
  </dict>
</plist>
`,
  );
  await loadLaunchAgent(job);
}

/** `value` as one word for a POSIX shell, so a recovery command pasted into Terminal works for any path. */
export const shellQuote = (value: string) => `'${value.replace(/'/g, "'\\''")}'`;
