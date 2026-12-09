// Seeds the `room-discussions` fixture with what the five room frames show: a channel "infra" with discussions in
// each group (one a Bot opened with its tools, one muted, one waiting for an approval, one resolved), a Bot outside the
// room to @, and an empty room for the first-time welcome. Everything goes through the gateway's own routes and the
// Bots' own MCP tools, the way the app and the Bots would do it; nothing is written to the stores directly.
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";

type Json = Record<string, any>;
export type SeedFixture = {
  root: string;
  url: string;
  request(route: string, method?: string, body?: unknown): Promise<{ status: number; body: any }>;
};

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function seedRoomDiscussions(fixture: SeedFixture, log: (line: string) => void = () => {}) {
  const until = async <T,>(
    label: string,
    read: () => Promise<T | null | undefined | false>,
    tries = 150,
  ): Promise<T> => {
    for (let i = 0; i < tries; i += 1) {
      const value = await read();
      if (value) return value;
      await wait(100);
    }
    throw new Error(`Timed out seeding the room discussions: ${label}`);
  };
  const ok = async (label: string, call: Promise<{ status: number; body: any }>) => {
    const answer = await call;
    if (answer.status >= 300)
      throw new Error(`Seeding ${label} failed (${answer.status}): ${JSON.stringify(answer.body)}`);
    return answer.body;
  };
  const room = async (id: string): Promise<Json> => (await fixture.request(`/api/rooms/${id}`)).body.room;
  const bearerOf = async (slug: string) => {
    const file = path.join(fixture.root, "bots", slug, ".mcp.json");
    await until(`${slug}'s .mcp.json`, async () => existsSync(file));
    return JSON.parse(await readFile(file, "utf8")).mcpServers.bot.headers.Authorization as string;
  };
  const tool = async (authorization: string, name: string, args: Json) => {
    const response = await fetch(fixture.url + "/mcp/bot", {
      method: "POST",
      headers: { authorization, "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
    });
    const { result } = (await response.json()) as Json;
    if (result.isError) throw new Error(`${name}: ${result.content[0].text}`);
    return JSON.parse(result.content[0].text) as Json;
  };
  const answering = (turns: Json[], slug: string) =>
    turns.find((turn) => turn.status === "running" && turn.runs.some((run: Json) => run.slug === slug && !run.status));
  const settled = (id: string) =>
    until(
      `${id} answered`,
      async () =>
        (await room(id)).turns.every((turn: Json) => turn.status === "done") && (await room(id)).turns.length > 0,
    );

  // The first-time room: nothing said yet.
  await ok("the empty room", fixture.request("/api/rooms", "POST", { name: "garden", members: ["alpha", "beta"] }));

  const channel = (
    await ok(
      "the channel",
      fixture.request("/api/rooms", "POST", {
        name: "infra",
        description: "Servers, deploys and home backups",
        members: ["alpha", "beta"],
      }),
    )
  ).room as Json;
  const alpha = await bearerOf("alpha");

  // Alpha is given a long job in the channel and hands it to a discussion while it answers.
  await ok(
    "the long job",
    fixture.request(`/api/rooms/${channel.id}/messages`, "POST", {
      text: "@Alpha long job: upgrade Debian on the server tonight",
      mentions: ["alpha"],
    }),
  );
  await until("Alpha's run", async () => answering((await room(channel.id)).turns, "alpha"));
  const opened = await tool(alpha, "room_discussion_open", {
    room: "infra",
    title: "Server update",
    with: ["Beta"],
    plan: "Snapshot, apt full-upgrade, reboot, then check the containers.",
  });
  log(`Seeded the discussion "${opened.title ?? "Server update"}" with Alpha's own tool.`);
  await settled(channel.id);

  // The user opens the others themselves, each with a first message.
  const open = async (title: string, members: string[], text: string) =>
    (
      await ok(
        `the discussion ${title}`,
        fixture.request(`/api/rooms/${channel.id}/discussions`, "POST", { title, members, text }),
      )
    ).discussion as Json;
  const muted = await open("Backup failure", ["beta"], "@Beta the 3 AM backup failed again. Look into it.");
  await ok("muting", fixture.request(`/api/rooms/${channel.id}/discussions/${muted.id}`, "PATCH", { follow: "muted" }));
  await open(
    "Free up backup disk",
    ["alpha"],
    "@Alpha free up the backup disk, but wait for my approval before you delete anything.",
  );
  const done = await open("Renew TLS certificates", ["alpha"], "@Alpha renew the TLS certificates.");
  await settled(done.id);
  await ok(
    "resolving",
    fixture.request(`/api/rooms/${channel.id}/discussions/${done.id}`, "PATCH", {
      state: "resolved",
      summary: "Done · 4 domains",
    }),
  );

  // Last: a Bot from outside the room is @mentioned, so the channel says "You added Gamma" and can still undo it.
  await ok(
    "the outside mention",
    fixture.request(`/api/rooms/${channel.id}/messages`, "POST", {
      text: "@Gamma anything in the Debian 13 notes that could break Docker?",
      mentions: ["gamma"],
    }),
  );
  log("Seeded: #infra (4 discussions, a join to undo) and an empty #garden.");
  return { channelId: channel.id };
}
