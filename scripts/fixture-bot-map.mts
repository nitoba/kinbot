// The `bot-map` fixture (delivery 7): the org chart's frames with real exchanges. A lead (Atlas), two sections
// ("Home & life" and "Work") and a bot with no section (Test bot). Bots talk the way they do for real: one bot's agent
// sends a message (`t3_thread_send`) into another bot's main conversation, which carries the sender's thread id. The gateway
// reads those messages and their times (GET /api/bot-talk); nothing here writes the map's state directly.
//
// In the last 24 h (the design's frame): Atlas–Dev 14, Atlas–Pesquisa 6, Atlas–Casa 5, Dev–Pesquisa 3, Atlas–Finanças 2.
// Older: Atlas–Saúde 2 three days ago (shows in 7 days) and Finanças–Saúde 1 twenty days ago (shows in 30 days).
// Saúde and Test bot have no talk in the last 24 h: Saúde keeps a "Reports to, no talk yet" line there, Test bot has no line.
import type { FixtureItem, FixtureSample, FixtureThread } from "./fixture-scenarios.mts";

export const BOT_MAP_SECTIONS = ["Home & life", "Work"];
export const BOT_MAP_SAMPLES: FixtureSample[] = [
  { slug: "atlas", name: "Atlas", shape: "sphere", color: "green", primary: true },
  { slug: "financas", name: "Finanças", shape: "clover", color: "orange", primary: false, section: "Home & life" },
  { slug: "saude", name: "Saúde", shape: "sparkle", color: "pink", primary: false, section: "Home & life" },
  { slug: "casa", name: "Casa", shape: "hex", color: "teal", primary: false, section: "Home & life" },
  { slug: "dev", name: "Dev", shape: "ball", color: "blue", primary: false, section: "Work" },
  { slug: "pesquisa", name: "Pesquisa", shape: "squircle", color: "purple", primary: false, section: "Work" },
  { slug: "test", name: "Test bot", shape: "ball", color: "gray", primary: false },
];

type Talk = { from: string; to: string; title: string; count: number; minutesAgo: number };
/** Who sent what to whom, and when the latest one was; the others are spread over the hours before it. */
export const BOT_MAP_TALKS: Talk[] = [
  { from: "atlas", to: "dev", title: "Container lists, test runs", count: 9, minutesAgo: 120 },
  { from: "dev", to: "atlas", title: "Container lists, test runs", count: 5, minutesAgo: 180 },
  { from: "atlas", to: "pesquisa", title: "Research briefs", count: 4, minutesAgo: 240 },
  { from: "pesquisa", to: "atlas", title: "Research briefs", count: 2, minutesAgo: 300 },
  { from: "atlas", to: "casa", title: "Lights and the door", count: 5, minutesAgo: 90 },
  { from: "dev", to: "pesquisa", title: "Paper summaries", count: 3, minutesAgo: 60 },
  { from: "atlas", to: "financas", title: "Electricity bill", count: 2, minutesAgo: 400 },
  { from: "atlas", to: "saude", title: "Sleep summary", count: 2, minutesAgo: 60 * 24 * 3 },
  { from: "financas", to: "saude", title: "Gym fee", count: 1, minutesAgo: 60 * 24 * 20 },
];
/** What each pair shows in the last 24 h, the way the map counts it (the pair's two directions together). */
export const BOT_MAP_LAST_DAY: Record<string, number> = {
  "atlas|dev": 14,
  "atlas|pesquisa": 6,
  "atlas|casa": 5,
  "dev|pesquisa": 3,
  "atlas|financas": 2,
};

export function seedBotMap({
  threads,
  items,
  talks = BOT_MAP_TALKS,
}: {
  threads: FixtureThread[];
  items: Map<string, FixtureItem[]>;
  talks?: Talk[]; // The showcase scenario has its own bots and talk
}) {
  const now = Date.now();
  const main = (slug: string) => threads.find((thread) => thread.id === `thread-${slug}`)!;
  const append = (threadId: string, item: Partial<FixtureItem> & { id: string; type: string; at: string }) => {
    const list = items.get(threadId) ?? [];
    items.set(threadId, list);
    const { at, ...rest } = item;
    list.push({
      threadId,
      ordinal: list.length + 1,
      status: "completed",
      runId: null,
      startedAt: at,
      completedAt: at,
      updatedAt: at,
      ...rest,
    } as FixtureItem);
  };
  for (const [index, talk] of talks.entries()) {
    // The sending thread is a chat of the sender's, titled for what it was about: that is what the panel shows.
    const senderId = `thread-bm-${index}`;
    threads.push({
      ...main(talk.from),
      id: senderId,
      title: talk.title,
      tags: ["kinbot:chat"],
      pendingRuntimeRequest: null,
      pinnedAt: null,
      archivedAt: null,
      lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: senderId },
    });
    items.set(senderId, []);
    for (let n = 0; n < talk.count; n += 1) {
      const at = new Date(now - (talk.minutesAgo + n * 17) * 60_000).toISOString();
      const id = `bm-${index}-${n}`;
      append(senderId, {
        id: `${id}-send`,
        type: "dynamic_tool",
        at,
        toolName: "t3-code.t3_thread_send",
        input: { threadId: `thread-${talk.to}`, message: talk.title },
        output: { threadId: `thread-${talk.to}`, messageId: id },
      });
      append(`thread-${talk.to}`, {
        id,
        messageId: id,
        type: "user_message",
        at,
        text: talk.title,
        senderThreadId: senderId,
        createdBy: "agent",
        creationSource: "mcp",
        inputIntent: "turn_start",
        attachments: [],
      });
    }
  }
}
