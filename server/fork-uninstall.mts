// `kinbot uninstall`: takes Kinbot off the machine and keeps the user's data. It stops and removes the background
// service, the `kinbot` and `kinbot` launchers the installer wrote and the installed versions (KINBOT_HOME/runtime).
// Bots, settings, the vault and the T3 token stay in KINBOT_HOME, and only `--purge` (after asking) deletes them.
// T3 Code and Bun are left alone: other programs may use them.
import { existsSync, readFileSync } from "node:fs";
import { promises as fs } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { LEGACY_HOME_DIR_NAME, LEGACY_LAUNCHER } from "./fork-legacy.mts";

/** The line install.sh writes into each launcher, so a `kinbot` somebody else wrote is never removed. */
export const LAUNCHER_MARK = "Written by the Kinbot installer";
export const LAUNCHERS = ["kinbot", LEGACY_LAUNCHER] as const;

/** What the purge question shows, and what it takes for a yes: the question is in Portuguese, so s/sim count (y/yes too). */
export const CONFIRM_HINT_PT = "s/N";
export const isYes = (answer: string): boolean => /^(y(es)?|s(im)?)$/i.test(answer.trim());

export type UninstallResult = {
  service: boolean;
  launchersRemoved: string[];
  launchersKept: string[];
  versionsRemoved: boolean;
  /** "kept": the data is still there; "purged": deleted; "declined": asked for, not confirmed. */
  data: "kept" | "purged" | "declined";
};

export type UninstallOptions = {
  home: string;
  binDir: string;
  /** Stops and removes the background service (a no-op when there is none). */
  removeService: () => Promise<void>;
  /** Takes away the names Kinbot added to a portless proxy (never the proxy, never another program's name); returns what to say. */
  removeAddress?: () => Promise<string[]>;
  /** Whether a service was installed, for the report. */
  serviceInstalled: () => boolean;
  purge?: boolean;
  /** Asked before the data is deleted; nothing is deleted when it answers false. */
  confirm: (question: string) => Promise<boolean>;
  say: (line: string) => void;
  userHome?: string;
};

/** KINBOT_HOME must be a folder of its own: never `/`, the user's home or a relative path. */
export function assertPurgeable(home: string, userHome = homedir()) {
  const resolved = path.resolve(home);
  if (
    !path.isAbsolute(home) ||
    resolved === path.parse(resolved).root ||
    resolved === path.resolve(userHome) ||
    resolved.split(path.sep).filter(Boolean).length < 2
  ) {
    throw new Error(`Não vou apagar ${home}: não parece uma pasta de dados do Kinbot.`);
  }
}

/** Whether `link` is a link whose target is the folder `home`. */
async function pointsAt(link: string, home: string): Promise<boolean> {
  try {
    if (!(await fs.lstat(link)).isSymbolicLink()) return false;
    return path.resolve(path.dirname(link), await fs.readlink(link)) === path.resolve(home);
  } catch {
    return false;
  }
}

export async function uninstallKinbot(options: UninstallOptions): Promise<UninstallResult> {
  const { home, binDir, say } = options;
  if (options.purge) assertPurgeable(home, options.userHome); // before anything is removed
  const hadService = options.serviceInstalled();
  say("Parando o Kinbot...");
  await options.removeService();
  // fork: the names go before the runtime folder does. A failure here never stops the uninstall.
  try {
    for (const line of (await options.removeAddress?.()) ?? []) say(line);
  } catch {
    say(
      "Não consegui conferir o endereço https://kinbot.localhost; ele não é removido do proxy, mas também não atrapalha.",
    );
  }
  const launchersRemoved: string[] = [];
  const launchersKept: string[] = [];
  for (const name of LAUNCHERS) {
    const file = path.join(binDir, name);
    if (!existsSync(file)) continue;
    let text = "";
    try {
      text = readFileSync(file, "utf8");
    } catch {
      /* unreadable: kept */
    }
    if (text.includes(LAUNCHER_MARK)) {
      await fs.rm(file, { force: true });
      launchersRemoved.push(file);
    } else launchersKept.push(file);
  }
  const versions = path.join(home, "runtime");
  const versionsRemoved = existsSync(versions);
  await fs.rm(versions, { recursive: true, force: true });
  say(hadService ? "O serviço do Kinbot foi removido." : "O Kinbot não estava instalado como serviço.");
  for (const file of launchersRemoved) say(`Removi o comando ${file}.`);
  for (const file of launchersKept) say(`Deixei ${file}: não foi o instalador do Kinbot que o escreveu.`);

  let data: UninstallResult["data"] = "kept";
  if (options.purge) {
    if (
      await options.confirm(
        `Apagar TODOS os dados do Kinbot em ${home} (bots, conversas, senhas guardadas)? Isso não tem volta.`,
      )
    ) {
      // The link ~/.threebot that the rename left points at this folder: it goes with it, or it would point at nothing.
      const oldLink = path.join(options.userHome ?? homedir(), LEGACY_HOME_DIR_NAME);
      const leftLink = await pointsAt(oldLink, home);
      await fs.rm(home, { recursive: true, force: true });
      if (leftLink) await fs.rm(oldLink, { force: true });
      data = "purged";
      say(`Apaguei ${home}.`);
    } else {
      data = "declined";
      say(`Não apaguei nada. Seus dados continuam em ${home}.`);
    }
  } else {
    say(`Seus dados continuam em ${home}. Para apagar tudo: kinbot uninstall --purge`);
  }
  say("O T3 Code e o Bun continuam instalados.");
  return { service: hadService, launchersRemoved, launchersKept, versionsRemoved, data };
}
