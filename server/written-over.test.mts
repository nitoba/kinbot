// A bot's `AGENTS.md` is written over while its sessions hold it (`written-over.mts`), and no text of the owner's is lost at any step of
// it: a full disk or a killed process leaves the old text or the new one, whole.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { readTextIfExists } from "./instructions.mts";
import { writeInside, writeOver } from "./safe-write.mts";
import { testDir } from "./testdirs.mts";
import { onEachStep } from "./written-over-testkit.mts";
import { createWriteOver, finishWrites, readWhole } from "./written-over.mts";

after(() => writeOver(null));
const OLD = `${"old instructions of the owner\n".repeat(40)}end\n`;
const LONGER = `${"the new text, which is longer\n".repeat(60)}end\n`;
const SHORTER = "short\n";

function place(text = OLD) {
  const dir = testDir("written-over-");
  const bot = path.join(dir, "bots", "alpha");
  mkdirSync(bot, { recursive: true });
  const file = path.join(bot, "AGENTS.md");
  writeFileSync(file, text);
  const keep = path.join(dir, "saves");
  writeOver(createWriteOver({ which: (one) => one === file, keep }));
  return {
    bot,
    file,
    keep,
    disk: () => readFileSync(file, "utf8"),
    kept: () => (existsSync(keep) ? readdirSync(keep) : []),
  };
}
const keptName = (file: string) => createHash("sha256").update(path.resolve(file)).digest("hex").slice(0, 32);
const base64 = (value: string) => Buffer.from(value).toString("base64");
const full = () => Object.assign(new Error("no space left on device"), { code: "ENOSPC" });

test("a save writes over the file, and leaves nothing behind", async () => {
  const p = place();
  const { ino } = statSync(p.file);
  for (const text of [LONGER, SHORTER, SHORTER]) {
    await writeInside(p.bot, p.file, text);
    assert.equal(p.disk(), text);
  }
  assert.equal(statSync(p.file).ino, ino);
  assert.deepEqual(p.kept(), []);
});

test("a disk that fills at any step leaves the old text, for the file and for Kinbot's own readers", async () => {
  for (const next of [LONGER, SHORTER])
    for (const lasts of [false, true]) {
      let steps = 0;
      for (let fails = 0; ; fails++) {
        const p = place();
        const undo = await onEachStep(p.file, (step, half) => {
          steps = Math.max(steps, step + 1);
          if (step !== fails && !(lasts && step > fails)) return;
          half();
          throw full();
        });
        const error = await writeInside(p.bot, p.file, next).then(
          () => null,
          (reason: NodeJS.ErrnoException) => reason,
        );
        // The bot's instructions are read and written again from this by the next save.
        const read = await readTextIfExists(p.file);
        undo();
        const where = `step ${fails} of ${steps}, ${lasts ? "and on" : "once"}`;
        if (error) {
          assert.equal(error.code, "ENOSPC", where);
          assert.equal(read, OLD, where);
          if (!lasts) assert.equal(p.disk(), OLD, where);
          // Kinbot starts again, on a disk with room.
          if (p.disk() !== OLD) {
            await finishWrites(p.keep, () => {});
            assert.equal(p.disk(), OLD, `${where}: what was said to have failed is undone`);
          }
          await writeInside(p.bot, p.file, next);
        } else assert.equal(read, next, where);
        assert.equal(p.disk(), next, where);
        assert.equal((await readWhole(p.file)).toString(), next, where);
        if (fails > steps) break;
      }
      assert.ok(steps >= 7, `${steps} steps`);
    }
});

test("a process killed at any step loses neither text", { timeout: 120_000 }, async () => {
  const program = fileURLToPath(new URL("./written-over-testkit.mts", import.meta.url));
  for (const next of [LONGER, SHORTER]) {
    const left = new Set<string>();
    for (let n = 0; ; n++) {
      const p = place();
      const run = spawnSync(process.execPath, [program, p.file, p.keep, next, String(n)], { encoding: "utf8" });
      const said: string[] = [];
      const torn = p.disk() !== OLD && p.disk() !== next;
      await finishWrites(p.keep, (line) => said.push(line));
      const now = p.disk();
      assert.ok(now === OLD || now === next, `killed at ${n}: ${now.length} bytes`);
      if (torn) assert.equal(now, OLD, "put back");
      left.add(torn ? "torn" : now === OLD ? "old" : "new");
      assert.deepEqual(said, []);
      assert.deepEqual(
        p.kept().filter((name) => name.endsWith(".json") && !name.startsWith(".")),
        [],
      );
      if (run.status === 0) break;
      assert.ok(n < 40, run.stderr);
    }
    assert.deepEqual([...left].toSorted(), ["new", "old", "torn"], "every kind of end was seen");
  }
});

test("a cut save that can't be undone at the start keeps the old text for the readers, and for the next save", async () => {
  const p = place();
  mkdirSync(p.keep);
  // As a kill in the middle of a save leaves it: part of the new text over the old one, and both texts kept.
  const torn = LONGER.slice(0, 100) + OLD.slice(100);
  writeFileSync(p.file, torn);
  const at = createHash("sha256").update(path.resolve(p.file)).digest("hex").slice(0, 32);
  const saved = { file: p.file, pid: 2 ** 30, before: base64(OLD), content: base64(LONGER) };
  writeFileSync(path.join(p.keep, `${at}.json`), JSON.stringify(saved));
  const stop = () =>
    onEachStep(p.file, () => {
      throw full();
    });
  const said: string[] = [];
  let undo = await stop();
  await finishWrites(p.keep, (line) => said.push(line));
  undo();
  assert.match(said.join(), /Couldn't finish saving/);
  assert.equal(p.disk(), torn, "the disk is still full");
  assert.equal(await readTextIfExists(p.file), OLD);
  assert.equal(p.kept().length, 1);
  let steps = 0;
  undo = await onEachStep(p.file, (step) => {
    steps = step + 1;
  });
  await writeInside(p.bot, p.file, SHORTER);
  undo();
  assert.equal(p.disk(), SHORTER);
  assert.deepEqual(p.kept(), []);
  // And when that save fails too, at any step: what it goes back to is the old text, not the mix.
  for (let fails = 0; fails < steps; fails++) {
    writeFileSync(p.file, torn);
    writeFileSync(path.join(p.keep, `${at}.json`), JSON.stringify(saved));
    undo = await stop();
    await finishWrites(p.keep, () => {});
    undo();
    undo = await onEachStep(p.file, (step, half) => {
      if (step < fails) return;
      half();
      throw full();
    });
    const failed = await writeInside(p.bot, p.file, SHORTER).then(
      () => false,
      () => true,
    );
    undo();
    assert.equal(await readTextIfExists(p.file), failed ? OLD : SHORTER, `step ${fails}`);
    await writeInside(p.bot, p.file, OLD);
    assert.equal(p.disk(), OLD, `step ${fails}`);
  }
});

test("a file somebody repaired after a save left it in pieces is theirs, and what was kept is set aside", async () => {
  const MINE = "repaired by hand\n";
  const breaks: Record<string, (p: ReturnType<typeof place>) => Promise<void>> = {
    "at the start": async (p) => {
      mkdirSync(p.keep);
      writeFileSync(p.file, LONGER.slice(0, 100) + OLD.slice(100));
      const saved = { file: p.file, pid: 2 ** 30, before: base64(OLD), content: base64(LONGER) };
      writeFileSync(path.join(p.keep, `${keptName(p.file)}.json`), JSON.stringify(saved));
      const undo = await onEachStep(p.file, () => {
        throw full();
      });
      await finishWrites(p.keep, () => {});
      undo();
    },
    "while Kinbot runs": async (p) => {
      let cut = false;
      const undo = await onEachStep(p.file, (_step, half) => {
        if (!cut && readdirSync(p.bot).length && p.kept().some((name) => /^[0-9a-f]{32}\.json$/.test(name))) cut = true;
        if (!cut) return;
        half();
        throw full();
      });
      await assert.rejects(writeInside(p.bot, p.file, LONGER));
      undo();
    },
  };
  for (const [when, cutSave] of Object.entries(breaks))
    for (const [how, repair, text] of [
      ["edited", (file: string) => writeFileSync(file, MINE), MINE],
      ["removed", (file: string) => rmSync(file), ""],
    ] as const)
      for (const first of ["read", "write"]) {
        const where = `${when}, ${how}, ${first}`;
        const p = place();
        await cutSave(p);
        assert.equal(await readTextIfExists(p.file), OLD, `${where}: in pieces`);
        assert.notEqual(p.disk(), OLD, where);
        repair(p.file);
        if (first === "read") {
          assert.equal((await readTextIfExists(p.file)) ?? "", text, where);
          assert.equal(existsSync(p.file) ? p.disk() : "", text, where);
        }
        await writeInside(p.bot, p.file, SHORTER);
        assert.equal(p.disk(), SHORTER, where);
        // Both texts are still somewhere.
        const old = p.kept().filter((name) => name.endsWith(".old"));
        assert.equal(old.length, 1, `${where}: ${p.kept()}`);
        assert.equal(JSON.parse(readFileSync(path.join(p.keep, old[0]!), "utf8")).before, base64(OLD), where);
        assert.deepEqual(p.kept(), old, where);
      }
});

test("a repair made only of bytes of the two texts is theirs too", async () => {
  // What there was, what was being saved, where that was cut, and what the owner made of it.
  const repairs: Record<string, [old: string, next: string, torn: string, repaired: string]> = {
    "the leftover at the end removed": [
      "one\ntwo\nthree\nfour\n",
      "ONE\nTWO\n",
      "ONE\nTWO\nthree\nfour\n",
      "ONE\nTWO\n",
    ],
    "the cut line completed": ["say hello\nend\n", "say howdy\nend\n", "say howlo\nend\n", "say howdy\nend\n"],
    "one of two new lines kept": ["x\n", "x\n- one\n- two\n", "x\n- one\n- t", "x\n- one\n"],
    "only the second box ticked": [
      "- [ ] a\n- [ ] b\n",
      "- [x] a\n- [x] b\n",
      "- [x] a\n- [ ] b\n",
      "- [ ] a\n- [x] b\n",
    ],
  };
  for (const [how, [old, next, torn, repaired]] of Object.entries(repairs))
    for (const running of [false, true])
      for (const first of ["read", "write"]) {
        const where = `${how}, ${running ? "while Kinbot runs" : "at the start"}, ${first}`;
        const p = place(old);
        if (running) {
          // The save stops half way, and nothing more can be written.
          const undo = await onEachStep(p.file, (_step, half) => {
            if (!p.kept().some((name) => /^[0-9a-f]{32}\.json$/.test(name))) return;
            if (p.disk() === old) half();
            throw full();
          });
          await assert.rejects(writeInside(p.bot, p.file, next), where);
          undo();
        } else {
          mkdirSync(p.keep);
          writeFileSync(p.file, torn);
          const saved = { file: p.file, pid: 2 ** 30, before: base64(old), content: base64(next) };
          writeFileSync(path.join(p.keep, `${keptName(p.file)}.json`), JSON.stringify(saved));
          const undo = await onEachStep(p.file, () => {
            throw full();
          });
          await finishWrites(p.keep, () => {});
          undo();
        }
        assert.ok(![old, repaired].includes(p.disk()), `${where}: in pieces`);
        assert.equal(await readTextIfExists(p.file), old, where);
        writeFileSync(p.file, repaired);
        if (first === "read") assert.equal(await readTextIfExists(p.file), repaired, where);
        // A save that fails now goes back to the repaired text.
        let cut = false;
        const undo = await onEachStep(p.file, (_step, half) => {
          if (cut || !p.kept().some((name) => /^[0-9a-f]{32}\.json$/.test(name))) return;
          half();
          cut = p.disk() !== repaired;
          if (cut) throw full();
        });
        await assert.rejects(writeInside(p.bot, p.file, LONGER), where);
        undo();
        assert.equal(p.disk(), repaired, where);
        const kept = p.kept();
        assert.equal(kept.length, 1, `${where}: ${kept}`);
        assert.match(kept[0]!, /\.old$/, where);
        assert.equal(JSON.parse(readFileSync(path.join(p.keep, kept[0]!), "utf8")).before, base64(old), where);
      }
});

test("an edit made by hand after a save was cut stands, and both texts are kept", async () => {
  const p = place();
  mkdirSync(p.keep);
  const saved = { file: p.file, pid: 2 ** 30, before: base64("one\n"), content: base64("two\n") };
  writeFileSync(path.join(p.keep, "a.json"), JSON.stringify(saved));
  const said: string[] = [];
  await finishWrites(p.keep, (line) => said.push(line));
  assert.equal(p.disk(), OLD);
  assert.match(said.join(), /left as it is/);
  assert.match(p.kept().join(), /^a\.json\.\d+\.old$/);
  await finishWrites(p.keep, (line) => said.push(line));
  assert.equal(said.length, 1);
});

test("Kinbot's readers never see part of a save on its way", async () => {
  const p = place();
  const seen = new Set<string>();
  const saves = { over: false };
  const reading = (async () => {
    while (!saves.over) {
      seen.add(await readTextIfExists(p.file));
      await new Promise((resolve) => setImmediate(resolve));
    }
  })();
  for (let at = 0; at < 60; at++) await writeInside(p.bot, p.file, at % 2 ? OLD : LONGER);
  saves.over = true;
  await reading;
  for (const text of seen) assert.ok(text === OLD || text === LONGER, `${text.length} bytes`);
});
