// fork: `kinbot up` on Windows writes %THREEBOT_HOME%\threebot-serve.cmd with the absolute path of the
// runtime it ran on, and the "Threebot Gateway" Startup shortcut runs it. The launcher swapping the
// bundle's runtime\ folder (node.exe <-> bun.exe, docs/design/BUN.md slice 6) deletes that exe, so
// the next logon starts nothing. The gateway fixes it when it starts: a runner whose exe is gone is
// rewritten for the runtime running now. A runner whose exe is still there is the user's choice and
// stays as it is; a missing runner stays missing, since only `service install` decides to have one.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { executableInServiceFile } from "./fork-runtime.mts";
import { type ServiceSpec, windowsRunnerPath, windowsRunnerScript } from "./service.mts";

/**
 * Rewrites the Windows runner when the executable it names no longer exists. `spec` is the service
 * as it would be installed by the runtime running now; it is only built on Windows. Returns the
 * runner it rewrote, or undefined when it left everything alone.
 */
export function repairWindowsRunner(
  spec: () => ServiceSpec,
  platform: NodeJS.Platform = process.platform,
): string | undefined {
  if (platform !== "win32") return undefined;
  const current = spec();
  const runner = windowsRunnerPath(current);
  let text: string;
  try {
    text = readFileSync(runner, "utf8");
  } catch {
    return undefined;
  }
  const exe = executableInServiceFile(text);
  if (!exe || existsSync(exe)) return undefined;
  writeFileSync(runner, windowsRunnerScript(current));
  return runner;
}
