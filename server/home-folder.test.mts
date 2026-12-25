// (#280) Neither the home folder nor a folder that holds it becomes a bot's, whatever path leads there; a project inside it still does.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { foldersChecks } from "./health.mts";
import { holdsHome, looksLikeHome, otherMounts } from "./home-folder.mts";

/** `<root>/users/me` as the home folder, with a project in it and one beside it. */
function madeHome(t: TestContext) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "home-folder-")));
  const home = path.join(root, "users", "me");
  mkdirSync(path.join(home, "code", "app"), { recursive: true });
  mkdirSync(path.join(root, "elsewhere", "app"), { recursive: true });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return { root, home, held: (dir: string, at = home) => holdsHome(dir, [at]) };
}

test("the home folder and every folder above it are refused, and projects inside or beside it aren't", async (t) => {
  const { root, home, held } = madeHome(t);
  for (const dir of [home, `${home}${path.sep}`, path.join(root, "users"), root, path.parse(root).root])
    assert.equal(await held(dir), true, dir);
  for (const dir of [path.join(home, "code"), path.join(home, "code", "app"), path.join(root, "elsewhere", "app")])
    assert.equal(await held(dir), false, dir);
  assert.equal(await held(path.join(root, "not-there")), false);
});

test("a link, `..` or a link on the way changes nothing", async (t) => {
  const { root, home, held } = madeHome(t);
  symlinkSync(home, path.join(root, "to-home"), "junction");
  symlinkSync(path.join(root, "users"), path.join(home, "code", "up"), "junction");
  for (const dir of [
    path.join(root, "to-home"),
    path.join(home, "code", "up"),
    path.join(home, "code", "up", "me"),
    `${home}${path.sep}code${path.sep}..`,
    `${root}${path.sep}elsewhere${path.sep}..${path.sep}users`,
  ])
    assert.equal(await held(dir), true, dir);
  assert.equal(await held(path.join(root, "to-home", "code", "app")), false);
});

test("a home folder that is a link is held by the folder of the link and by where it leads", async (t) => {
  const { root, held } = madeHome(t);
  const link = path.join(root, "homes", "me");
  mkdirSync(path.dirname(link));
  symlinkSync(path.join(root, "users", "me"), link, "junction");
  for (const dir of [link, path.dirname(link), path.join(root, "users", "me"), path.join(root, "users")])
    assert.equal(await held(dir, link), true, dir);
});

test(
  "another case is the same folder where the disk ignores it",
  { skip: process.platform !== "darwin" && process.platform !== "win32" },
  async (t) => {
    const { root, home, held } = madeHome(t);
    for (const dir of [home, path.join(root, "users")]) assert.equal(await held(dir.toUpperCase()), true, dir);
  },
);

const bwrap = process.platform === "linux" && spawnSync("bwrap", ["--dev-bind", "/", "/", "true"]).status === 0;
test("another mount of the home folder is refused, and so is a folder that holds that mount", { skip: !bwrap }, (t) => {
  const { root, home } = madeHome(t);
  const away = path.join(root, "away");
  mkdirSync(path.join(away, "disk one"), { recursive: true });
  const dirs = [
    path.join(away, "disk one"),
    away,
    path.join(away, "disk one", "code", "app"),
    path.join(root, "elsewhere"),
  ];
  const script = `const { holdsHome } = await import(${JSON.stringify(new URL("./home-folder.mts", import.meta.url).href)});
    console.log(JSON.stringify(await Promise.all(${JSON.stringify(dirs)}.map((dir) => holdsHome(dir)))));`;
  const run = spawnSync(
    "bwrap",
    [
      "--dev-bind",
      "/",
      "/",
      "--proc",
      "/proc",
      "--bind",
      home,
      dirs[0]!,
      process.execPath,
      "--input-type=module",
      "-e",
      script,
    ],
    { encoding: "utf8", env: { ...process.env, HOME: home } },
  );
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(JSON.parse(run.stdout), [true, true, false, false]);
});

test("otherMounts finds a disk mounted twice and one folder of it, and ignores another disk", () => {
  const table = [
    "22 1 0:30 /root / rw - btrfs /dev/a rw",
    "23 22 0:30 /home /home rw - btrfs /dev/a rw",
    "24 22 0:30 / /mnt/whole\\040disk rw - btrfs /dev/a rw",
    "25 22 0:30 /home/me /srv/me rw - btrfs /dev/a rw",
    "26 22 0:30 /home/you /srv/you rw - btrfs /dev/a rw",
    "27 22 0:41 / /mnt/other rw - ext4 /dev/b rw",
  ].join("\n");
  assert.deepEqual(otherMounts("/home/me", table), ["/mnt/whole disk/home/me", "/srv/me"]);
  assert.deepEqual(otherMounts("/home/me", ""), []);
});

test("on another machine the path says it, as Linux, macOS and Windows write one", () => {
  for (const dir of [
    "/",
    "/home",
    "/home/ana",
    "/home/ana/",
    "/home/ana/code/..",
    "//home//ana",
    "/var/home/ana",
    "/root",
    "/var",
    "/export/home/ana",
    "/mnt/c/Users/ana",
    "/mnt/c/Users",
    "/mnt/c",
    "/volume1/homes/ana",
    "/volume1/homes",
    "/volume2",
    "/var/services/homes/ana",
    "/Users",
    "/Users/ana",
    "/users/ANA",
    "/System/Volumes/Data/Users/ana",
    "/System/Volumes/Data",
    "/private/var/root",
    "C:\\",
    "c:/users",
    "C:\\Users\\Ana",
    "C:\\Users\\Ana\\",
    "C:\\Users\\Ana\\code\\..",
    "\\\\?\\C:\\Users\\Ana",
    "\\\\localhost\\C$\\Users\\Ana",
    "\\\\?\\UNC\\localhost\\C$\\Users\\Ana",
  ])
    assert.equal(looksLikeHome(dir), true, dir);
  for (const dir of [
    "/home/ana/code",
    "/Users/ana/code/app",
    "/srv/app",
    "/opt/app",
    "/var/home/ana/code",
    "/homes/ana",
    "/var/www",
    "/export/data",
    "/mnt/data",
    "/mnt/c/work",
    "/mnt/c/Users/ana/code",
    "/volume1/docker",
    "/volume1/homes/ana/code",
    "C:\\Users\\Ana\\code",
    "D:\\work",
    "\\\\nas\\share\\app",
  ])
    assert.equal(looksLikeHome(dir), false, dir);
});

test("Health names the bots that already work in the home folder and what to do, and says nothing otherwise", () => {
  const report = { keysDir: "/k", lost: null, leftovers: [] };
  assert.deepEqual(foldersChecks({ ...report, homeBots: [] }), []);
  const [row] = foldersChecks({ ...report, homeBots: [{ name: "Vega", folder: "/home/me" }] });
  assert.deepEqual([row?.id, row?.state, row?.needsYou], ["home-bots", "warn", true]);
  assert.match(row!.message, /^Vega works in your whole home folder/);
  assert.equal(row!.guide![0], "Vega: /home/me");
  assert.match(row!.guide!.join("\n"), /Turn back into a plain project/);
});
