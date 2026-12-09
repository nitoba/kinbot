// `kinbot import-threebot`: the one-time command for an OLD KINBOT whose data still lives in `~/.threebot` (a Kinbot built before
// the rename: 0.2.0 and its 0.2.0-dev builds). It brings that install into `~/.kinbot`, onto the new Kinbot, on Bun, with the owner's
// units and T3 Code's projects pointing at the new place. Kinbot never does this on its own: nothing else in Kinbot reads `~/.threebot`.
//
// It refuses to touch a real upstream Threebot (no `--force`), and anything it can't tell. The order is: look (read only), say what it
// will do and ask, stop the old service, back everything up, then move. Each step (fork-import-steps.mts) is recorded in a marker
// file inside the data folder (`.import-threebot.json`), so a run that was cut finishes on the next run, a finished one says it is done,
// and a step that fails (the health check at the end included) puts everything back from the backups: the undo of each step, last first.
//
// Linux with systemd only: that is where the old Kinbot ran as a service for the people this is for.
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { CLI_NAME, PRODUCT_NAME } from "../shared/brand.mts";
import { appKeysDir } from "./fork-app-keys.mts";
import { parseEnv } from "./fork-env.mts";
import { isEmptyDir, isMountPoint, lstatOrNull, realOrSelf, replacePathInText } from "./fork-import-home.mts";
import { findDependents, NEW_UNIT, OLD_UNIT, readOldUnit, userUnitDir } from "./fork-import-service.mts";
import { countT3, manualSteps, type T3Port } from "./fork-import-t3.mts";
import { bunIsNewEnough } from "./fork-runtime.mts";
import { ownerEnvironment } from "./fork-unit-env.mts";
import {
  readJson,
  readFileSyncOr,
  OLD_DB,
  NEW_DB,
  type ImportDeps,
  Interrupted,
  NeedsPerson,
  Refused,
  type Marker,
  markerProblem,
  MARKER,
  readMarker,
  writeMarker,
  backupDirFor,
  isActive,
  message,
  countBots,
  type ImportResult,
  type Plan,
} from "./fork-import-model.mts";
import { detectOldInstall } from "./fork-import-detect.mts";
export { detectOldInstall, type Detection } from "./fork-import-detect.mts";
export {
  type ImportDeps,
  type ImportResult,
  Interrupted,
  MARKER,
  NeedsPerson,
  type Ready,
  Refused,
  renameSettings,
} from "./fork-import-model.mts";
import { makeSteps, type Step } from "./fork-import-steps.mts";

export async function importThreebot(d: ImportDeps): Promise<ImportResult> {
  const { say } = d;
  const now = d.now ?? (() => new Date());
  const oldHome = path.join(d.osHome, ".threebot");
  const newHome = path.join(d.osHome, ".kinbot");
  const fail = (text: string): never => {
    throw new Refused(text);
  };
  const run = async (): Promise<ImportResult> => {
    if (d.platform !== "linux")
      fail(`${CLI_NAME} import-threebot works on Linux with systemd only. Nothing was changed.`);

    // ----- resume, or say it is done -----
    const earlier = readMarker(oldHome, newHome);
    const untrusted = earlier
      ? markerProblem(earlier, { osHome: d.osHome, unitDir: userUnitDir(d.osHome, d.env) })
      : null;
    if (untrusted)
      fail(
        `The marker ${MARKER} can't be believed (${untrusted}), so nothing was changed. Delete it if you wrote it, and look at what changed it if you didn't.`,
      );
    if (earlier?.status === "done") {
      say(`Already done: ${oldHome} was imported into ${newHome} (${earlier.finishedAt ?? ""}). Nothing to do.`);
      say(`The backups are in ${earlier.backupDir}.`);
      for (const line of manualSteps(earlier.manual, oldHome, newHome)) say(line);
      return { code: 0, manual: earlier.manual };
    }
    if (earlier?.status === "rollback-failed")
      fail(
        `An earlier import couldn't be undone completely. Everything it saved is in ${earlier.backupDir} (see README.txt there). Nothing was changed now.`,
      );
    const resuming = earlier !== null && earlier.status === "running";
    if (d.rollbackOnly && !resuming) {
      say(
        earlier?.status === "rolled-back"
          ? "Already rolled back: nothing to put back."
          : "No import is in progress: nothing to put back.",
      );
      return { code: 0, manual: [] };
    }

    const bun = d.bun();
    if (!bun) fail("Bun wasn't found. Install it from https://bun.sh, then run this again. Nothing was changed.");
    if (!bunIsNewEnough(bun!.version))
      fail(`Bun ${bun!.version} is older than ${CLI_NAME} needs. Run \`bun upgrade\`. Nothing was changed.`);

    const unitDir = userUnitDir(d.osHome, d.env);
    const home = resuming && lstatOrNull(newHome) && !lstatOrNull(oldHome) ? newHome : oldHome;

    // ----- look (read only) -----
    if (!resuming) {
      const found = detectOldInstall({ home: oldHome, osHome: d.osHome, binDir: d.binDir });
      if (found.kind === "none") fail(`There is no ${oldHome}: nothing to import. Nothing was changed.`);
      if (found.kind === "threebot")
        fail(
          `This is Threebot, not Kinbot: ${found.reason}\n${PRODUCT_NAME} doesn't import Threebot's data, and it leaves it alone. Nothing was changed.`,
        );
      if (found.kind === "unsure")
        fail(`Can't tell that ${oldHome} is an old ${PRODUCT_NAME}: ${found.reason}\nNothing was changed.`);
      say(`${oldHome} is an old ${PRODUCT_NAME} (${(found as any).version}): ${(found as any).evidence.join("; ")}.`);
      if (lstatOrNull(newHome) && !(lstatOrNull(newHome)?.isDirectory() && isEmptyDir(newHome)))
        fail(
          `${newHome} already has data, and ${PRODUCT_NAME} won't merge it with ${oldHome}.\nIf it is only what the installer made, move it aside (mv ${newHome} ${newHome}.fresh), run this again, and remove it later. Nothing was changed.`,
        );
      if (isMountPoint(oldHome))
        fail(
          `${oldHome} is a mount point, so it can't be renamed to ${newHome} (that would be a copy). Nothing was changed.`,
        );
      if (lstatOrNull(path.join(unitDir, NEW_UNIT)))
        fail(
          `${NEW_UNIT} already exists (${path.join(unitDir, NEW_UNIT)}). Remove it first (\`${CLI_NAME} service uninstall\`). Nothing was changed.`,
        );
      const keysNew = appKeysDir(d.osHome, newHome);
      if (lstatOrNull(keysNew))
        fail(
          `The keys folder for ${newHome} already exists (${keysNew}), and ${PRODUCT_NAME} won't merge it. Nothing was changed.`,
        );
    }

    const env = parseEnv(readFileSyncOr(path.join(home, ".env")));
    const unitText = readOldUnit(unitDir) ?? "";
    const isolated = readJson(path.join(home, "bin", "isolation-state.json"))?.enabled === true;
    const botsRoot = env.BOTS_ROOT || path.join(home, "bots");
    const appDirOld = path.join(botsRoot, ".botapp");
    const oldDbFile = path.join(appDirOld, OLD_DB);
    if (!resuming && lstatOrNull(path.join(appDirOld, NEW_DB)))
      fail(
        `${path.join(appDirOld, NEW_DB)} exists beside ${OLD_DB}: one of them is stale and ${PRODUCT_NAME} can't tell which. Nothing was changed.`,
      );
    if (!resuming) {
      const root = d.release.root;
      if (
        !existsSync(path.join(root, "server", "cli.mjs")) ||
        !existsSync(path.join(root, "web", "dist", "index.html"))
      )
        fail(
          `${CLI_NAME} import-threebot has to run from a release (an unpacked kinbot-<version>.tar.gz, or an installed one): ${root} has no built app. Nothing was changed.`,
        );
    }

    let t3: T3Port;
    try {
      t3 = await d.t3();
    } catch (error) {
      return fail(
        `T3 Code didn't answer (${message(error)}), and it has to: it holds the paths of your bots' projects, which this rewrites. Start T3 Code and run this again. Nothing was changed.`,
      );
    }
    try {
      const plan: Plan = {
        oldHome,
        newHome,
        botsRoot,
        oldDb: oldDbFile,
        bots: countBots(botsRoot),
        t3: await countT3(t3, oldHome, newHome, { claudeRequired: isolated }),
        oldUnit: readOldUnit(unitDir),
        dependents: findDependents(unitDir),
        oldRunning: await isActive(d.exec, OLD_UNIT),
        unitDir,
        port: Number(env.PORT || ownerEnvironment(unitText, new Set()).find(([key]) => key === "PORT")?.[1] || 3780),
        bun: bun!,
        isolated,
      };
      return await go(plan, resuming ? earlier! : null, t3);
    } finally {
      t3.close();
    }
  };

  async function go(plan: Plan, earlier: Marker | null, t3: T3Port): Promise<ImportResult> {
    const { botsRoot } = plan;
    const resuming = earlier !== null;
    const marker: Marker =
      earlier ??
      ({
        schema: 1,
        status: "running",
        startedAt: now().toISOString(),
        oldHome,
        newHome,
        backupDir: backupDirFor(d.osHome, now()),
        steps: [],
        undo: {},
        expect: { bots: plan.bots, rooms: 0 },
        dependents: plan.dependents,
        manual: [],
        notes: [],
      } satisfies Marker);

    if (resuming) plan.dependents = marker.dependents;
    if (!resuming) {
      say("");
      say(`This will import the old ${PRODUCT_NAME} in ${oldHome} into ${newHome}:`);
      say(
        `  - stop ${OLD_UNIT}${plan.oldUnit === null ? " (there is none)" : plan.oldRunning ? " (it is running now)" : " (it is stopped)"}`,
      );
      say(`  - back up to ${marker.backupDir}: a tar of ${oldHome}, the database, T3 Code's state, your units`);
      say(
        `  - rename ${oldHome} to ${newHome} (one rename, nothing copied), with ${OLD_DB} as ${NEW_DB}, the keys folder and Claude's transcript folders under the new name`,
      );
      say(
        `  - install ${PRODUCT_NAME} ${d.release.version} as the program, on Bun ${plan.bun.version} (${plan.bun.path})`,
      );
      say(
        `  - point T3 Code at the new place: ${plan.t3.projects} project(s), ${plan.t3.threads} worktree thread(s), ${plan.t3.claude} Claude instance(s)`,
      );
      say(
        `  - make ${NEW_UNIT} from ${OLD_UNIT} (your Environment= lines and drop-ins come along), and remove ${OLD_UNIT}`,
      );
      say(
        `  - start ${NEW_UNIT} and check it: health, T3 Code, ${plan.bots} bot(s), the rooms. If a check fails everything is put back.`,
      );
      if (plan.dependents.length) {
        say(`Your units that name ${OLD_UNIT}:`);
        for (const item of plan.dependents) for (const line of item.lines) say(`  ${item.file}: ${line}`);
      }
      if (!(await d.confirm(`Import ${oldHome} into ${newHome}?`)))
        fail("Stopped: nothing was changed. (With no terminal to answer on, pass --yes.)");
      if (plan.oldRunning && !(await d.confirm(`${OLD_UNIT} is running. Stop it now?`)))
        fail("Stopped: nothing was changed. (With no terminal to answer on, pass --yes.)");
      if (
        plan.dependents.length &&
        !(await d.confirm(
          `Change ${plan.dependents.length} of your units to name ${NEW_UNIT} (the originals are copied to the backup)?`,
        ))
      )
        fail("Stopped: nothing was changed. (With no terminal to answer on, pass --yes.)");
      mkdirSync(marker.backupDir, { recursive: true, mode: 0o700 });
      writeMarker(marker);
    } else {
      say(`Resuming an import that was cut (${marker.steps.length} step(s) done).`);
    }

    const bun = plan.bun.path;
    const real = realOrSelf(d.osHome);
    const oldReal = path.join(real, ".threebot");
    const newReal = path.join(real, ".kinbot");
    const cli = path.join(newHome, "runtime", "current", "server", "cli.mjs");
    const files = path.join(marker.backupDir, "files");
    const save = () => writeMarker(marker);
    const homeNow = () => (lstatOrNull(newHome) && !lstatOrNull(oldHome) ? newHome : oldHome);

    const toOld = (file: string | null) => (file === null ? null : (replacePathInText(file, newHome, oldHome) ?? file));
    const toNew = (file: string | null) => (file === null ? null : (replacePathInText(file, oldHome, newHome) ?? file));
    const steps = makeSteps({
      d,
      plan,
      marker,
      say,
      save,
      files,
      bun,
      oldHome,
      newHome,
      oldReal,
      newReal,
      cli,
      homeNow,
      botsRoot,
      t3,
      now,
      toOld,
      toNew,
    });

    const done = (name: string) => marker.steps.includes(name);
    const ran: Step[] = [];
    if (d.rollbackOnly) {
      for (const step of steps) if (done(step.name)) ran.push(step);
      return await rollback(new Error("rolled back on request"), marker, ran, steps, say, save);
    }
    try {
      for (const step of steps) {
        if (done(step.name)) {
          ran.push(step);
          continue;
        }
        await d.before?.(step.name);
        await step.run();
        marker.steps.push(step.name);
        ran.push(step);
        save();
      }
    } catch (error) {
      if (error instanceof Interrupted) throw error;
      if (error instanceof NeedsPerson) {
        say(error.message);
        return { code: 2, manual: marker.manual };
      }
      return await rollback(error, marker, ran, steps, say, save);
    }
    marker.status = "done";
    marker.finishedAt = now().toISOString();
    save();
    say("");
    say(`Done. ${oldHome} is now ${newHome}, and ${NEW_UNIT} runs ${PRODUCT_NAME} ${d.release.version} on Bun.`);
    say(`${OLD_UNIT} was removed. The backups are in ${marker.backupDir}; delete them when you are happy.`);
    for (const line of marker.notes) say(`Note: ${line}`);
    say(
      `Claude Code keeps per-folder trust settings in ~/.claude.json by path: it may ask once more to trust each bot's folder.`,
    );
    return { code: 0, manual: marker.manual };
  }

  async function rollback(
    error: unknown,
    marker: Marker,
    ran: { name: string; undo?: () => Promise<void> }[],
    steps: { name: string; undo?: () => Promise<void> }[],
    say: (line: string) => void,
    save: () => void,
  ): Promise<ImportResult> {
    const why = error instanceof Refused ? error.message : message(error);
    say("");
    say(`Something failed: ${why}`);
    say(`Putting everything back from the backups (${marker.backupDir}).`);
    const problems: string[] = [];
    // Every step that started is undone, the one that failed included (it may have done part of its work).
    const failedStep = steps.find((step) => !marker.steps.includes(step.name) && !ran.includes(step));
    const undo = [...(failedStep ? [failedStep] : []), ...[...ran].reverse()];
    for (const step of undo) {
      if (!step.undo) continue;
      try {
        await step.undo();
      } catch (e) {
        problems.push(`${step.name}: ${message(e)}`);
      }
    }
    if (problems.length) {
      marker.status = "rollback-failed";
      writeFileSync(path.join(marker.backupDir, "ROLLBACK-FAILED.txt"), `${problems.join("\n")}\n`);
      try {
        save();
      } catch {
        /* the folder may be in either place */
      }
      say(`ERROR: couldn't put everything back. ${problems.join(" | ")}`);
      say(
        `Your data is safe: ${marker.backupDir} has a tar of ${oldHomeOf(marker)}, the database and your units. See README.txt there.`,
      );
      return { code: 1, manual: marker.manual };
    }
    marker.status = "rolled-back";
    marker.finishedAt = now().toISOString();
    try {
      save();
    } catch {
      /* best effort */
    }
    say(
      `Everything is back as it was: ${marker.oldHome} and ${OLD_UNIT}${marker.undo.oldWasRunning ? " (running again)" : ""}. The failed run is recorded in ${marker.backupDir}.`,
    );
    return { code: 1, manual: marker.manual };
  }

  const oldHomeOf = (marker: Marker) => marker.oldHome;

  try {
    return await run();
  } catch (error) {
    if (error instanceof Refused) {
      say(error.message);
      return { code: 1, manual: [] };
    }
    throw error;
  }
}
