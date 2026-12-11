// `kinbot key`: the owner's access keys (server/access-keys.mts) from the terminal. Run inside a bot's sandbox it finds no
// account.db (the keys' folder is empty there) and makes none, so a bot that runs it gets nothing.
import { existsSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { AccessKeyScope } from "../shared/access-keys.mts";
import { addKey, keyName, listKeys } from "./access-keys.mts";
import type { AccountStore } from "./account-store.mts";

type Room = { id: string; name: string };
type Flags = Record<string, string | boolean | undefined>;

/** A name somebody else may have written (a bot can rename a room): nothing in it moves the terminal. */
const plain = (text: string) => text.replace(/[\p{Cc}\p{Cf}]/gu, " ").trim();

const roomLine = (room: Room) => `${room.id}  #${room.name}`;

/** The rooms, read from Kinbot's database without opening it to write. Discussions are part of their room's, not listed. */
export function roomsIn(dbFile: string): Room[] {
  if (!existsSync(dbFile)) return [];
  const db = new DatabaseSync(dbFile, { readOnly: true });
  try {
    return (db.prepare("SELECT data FROM rooms").all() as { data: string }[])
      .map((row) => JSON.parse(row.data) as Room & { parentId?: string | null })
      .filter((room) => typeof room?.id === "string" && !room.parentId)
      .map((room) => ({ id: room.id, name: plain(String(room.name ?? "")) }));
  } catch {
    return [];
  } finally {
    db.close();
  }
}

export async function keyCommand(
  [action = "list", ...words]: string[],
  flags: Flags,
  {
    ready,
    open,
    appDir,
    ask,
    say,
    explain,
    fail,
    cli,
  }: {
    /** Whether this Kinbot has its accounts' file: with none there is nothing to make a key in. */
    ready: () => boolean;
    open: () => Promise<AccountStore>;
    appDir: string;
    ask: (question: string) => Promise<string>;
    say: (line?: string) => void;
    /** To stderr: what isn't the answer. */
    explain: (line: string) => void;
    fail: (message: string) => never;
    cli: string;
  },
): Promise<void> {
  if (!["add", "list", "remove"].includes(action)) fail(`Unknown key action: ${action}. Use add, list or remove.`);
  if (!ready()) fail("There is no Kinbot here to make keys for. Start it once first.");
  const rooms = roomsIn(path.join(appDir, "kinbot.db"));
  const named = words.join(" ");
  const scopeText = (scope: AccessKeyScope | null) =>
    scope === null
      ? "nothing"
      : "room" in scope
        ? `room #${rooms.find((room) => room.id === scope.room)?.name ?? scope.room}`
        : "all rooms";

  function roomOf(said: string): Room {
    const bare = said.trim().replace(/^#/, "");
    const byId = rooms.find((room) => room.id === bare);
    const byName = rooms.filter((room) => room.name.toLowerCase() === bare.toLowerCase());
    if (byId) return byId;
    if (byName.length === 1) return byName[0]!;
    return fail(
      `${byName.length ? "More than one room has that name" : `No room ${plain(said)}`}. The rooms:\n${rooms.map(roomLine).join("\n") || "(none)"}`,
    );
  }

  async function scopeOf(): Promise<AccessKeyScope> {
    if (flags["all-rooms"] && flags.room !== undefined) return fail("Choose one: --room or --all-rooms.");
    if (flags["all-rooms"]) return { rooms: "all" };
    if (typeof flags.room === "string") return { room: roomOf(flags.room).id };
    const how = `Say which room the key is for: --room <id or name>, or --all-rooms.`;
    if (!process.stdin.isTTY || flags.quiet) return fail(`${how}\n${rooms.map(roomLine).join("\n")}`);
    say(rooms.map(roomLine).join("\n"));
    const said = (await ask("Which room is it for? (its id or name, or * for all of them) ")).trim();
    return said === "*" ? { rooms: "all" } : said ? { room: roomOf(said).id } : fail(how);
  }

  if (action === "list") {
    const store = await open();
    try {
      const keys = listKeys(store);
      if (flags.json) return say(JSON.stringify(keys));
      if (!keys.length) return say("No access keys.");
      for (const key of keys)
        say(`${key.name}  (${scopeText(key.scope)}, ${key.lastUsedAt ? `last used ${key.lastUsedAt}` : "never used"})`);
    } finally {
      store.close();
    }
    return;
  }
  if (!named) fail(`Name the key: \`${cli} key ${action} <name>\`.`);
  if (action === "add") {
    keyName(named); // before asking anything
    if (!flags.quiet && !process.stdout.isTTY)
      fail("The key is shown only once, and this isn't a terminal. Add --quiet to print just the key.");
    const scope = await scopeOf();
    const store = await open();
    try {
      const { key, made } = addKey(store, { name: named, scope });
      if (!flags.quiet) explain(`Access key "${made.name}", for ${scopeText(made.scope)}. It is shown only now:`);
      say(key);
      if (!flags.quiet)
        explain(
          `Send it as \`Authorization: Bearer ${key.slice(0, 6)}…\`, and keep it where bots can't read it: docs/self-hosting.md, "Your own programs".`,
        );
    } finally {
      store.close();
    }
    return;
  }
  const store = await open();
  try {
    const key = listKeys(store).find((each) => each.name.toLowerCase() === named.toLowerCase());
    if (!key) return fail(`There is no key named ${named}. \`${cli} key list\` shows them.`);
    store.removeAccessKey(key.id);
    say(`Removed ${key.name}. It stopped working.`);
  } finally {
    store.close();
  }
}
