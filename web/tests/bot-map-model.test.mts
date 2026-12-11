// The Bot map's data shapes (delivery 7): the org chart's structure, who talked to whom over a range, and the
// lines worth drawing. All pure, so none of it needs a browser.
import assert from "node:assert/strict";
import { test } from "node:test";
import { buildBotMapModel, modelBots, reportLines } from "../src/lib/kinbot/botMap.ts";
import { botMapOrbit } from "../src/lib/kinbot/botMapOrbit.ts";
import type { Bot } from "../src/lib/types.ts";
import { CHIP_LIMIT, PEER_LIMIT, chipPoints, lineId, linePath, mapLines } from "../src/lib/kinbot/botMapLayout.ts";
import {
  A_LOT_MIN,
  discussionExchanges,
  edgesOf,
  messageExchanges,
  roundtableExchanges,
  talkEdges,
  type Exchange,
} from "../src/lib/kinbot/botTalk.ts";

const NOW = Date.parse("2026-12-06T12:00:00.000Z");
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const ago = (ms: number) => new Date(NOW - ms).toISOString();

let created = 0;
const bot = (slug: string, over: Partial<Bot> = {}): Bot => ({
  ...({} as Bot),
  slug,
  name: slug[0].toUpperCase() + slug.slice(1),
  section: null,
  pinned: false,
  primary: false,
  creator: false,
  createdAt: `2026-01-${String(10 + (created += 1)).padStart(2, "0")}T00:00:00Z`,
  ...over,
});

const slugs = (bots: Bot[]) => bots.map((b) => b.slug);

// ---- Structure ----

test("the model puts leads on top, teams in saved order and the rest in no section", () => {
  const roster = [
    bot("dev", { section: "Work" }),
    bot("atlas", { primary: true }),
    bot("casa", { section: "Home & life" }),
    bot("financas", { name: "Finanças", section: "Home & life" }),
    bot("pesquisa", { section: "Work" }),
    bot("test"),
    bot("maker", { creator: true }),
  ];
  const model = buildBotMapModel(roster, ["Home & life", "Work"]);
  assert.deepEqual(slugs(model.leads), ["atlas", "maker"], "the Main Bot first, then the Bot Creator");
  assert.equal(model.head?.slug, "atlas");
  assert.deepEqual(
    model.teams.map((team) => team.name),
    ["Home & life", "Work"],
  );
  assert.deepEqual(slugs(model.teams[0].bots), ["casa", "financas"], "a team lists its bots by name");
  assert.deepEqual(slugs(model.teams[1].bots), ["dev", "pesquisa"]);
  assert.deepEqual(slugs(model.unsectioned), ["test"]);
  assert.deepEqual(slugs(modelBots(model)), ["atlas", "maker", "casa", "financas", "dev", "pesquisa", "test"]);
});

test("a lead stays a lead whatever its section says, and a team keeps its empty sections", () => {
  const model = buildBotMapModel(
    [bot("atlas", { primary: true, section: "Work" }), bot("dev", { section: "Work" })],
    ["Work", "Empty"],
  );
  assert.deepEqual(slugs(model.leads), ["atlas"]);
  assert.deepEqual(
    model.teams.map((team) => [team.name, slugs(team.bots)]),
    [
      ["Work", ["dev"]],
      ["Empty", []],
    ],
  );
});

test("a section only a bot names is a team after the saved ones; blank names are not teams", () => {
  const model = buildBotMapModel(
    [bot("a", { section: " Ops " }), bot("b", { section: "  " }), bot("c", { section: "Saved" })],
    ["Saved", "", "Saved"],
  );
  assert.deepEqual(
    model.teams.map((team) => team.name),
    ["Saved", "Ops"],
  );
  assert.deepEqual(slugs(model.unsectioned), ["b"], "a blank section is no section");
});

test("no lead means no head and no reports-to lines", () => {
  const model = buildBotMapModel([bot("a", { section: "Work" }), bot("b")], ["Work"]);
  assert.equal(model.head, null);
  assert.deepEqual(model.leads, []);
  assert.deepEqual(reportLines(model), []);
});

test("every bot in a team reports to the head; bots with no team do not", () => {
  const model = buildBotMapModel(
    [bot("atlas", { primary: true }), bot("maker", { creator: true }), bot("dev", { section: "Work" }), bot("solo")],
    ["Work"],
  );
  assert.deepEqual(reportLines(model), [{ from: "atlas", to: "dev" }]);
});

// ---- Edges ----

const exchange = (id: string, from: string, to: string, at: string, over: Partial<Exchange> = {}): Exchange => ({
  id,
  from,
  to,
  at,
  source: "message",
  title: null,
  ...over,
});

test("with no exchanges there are no edges", () => {
  assert.deepEqual(talkEdges([], "24h", NOW), []);
  assert.deepEqual(talkEdges([exchange("x", "a", "b", ago(31 * DAY))], "30d", NOW), []);
});

test("an edge is a pair: both directions count together, with the latest one's time and title", () => {
  const edges = talkEdges(
    [
      exchange("1", "dev", "atlas", ago(5 * HOUR), { title: "Container lists" }),
      exchange("2", "atlas", "dev", ago(2 * HOUR), { title: "Run the tests", source: "discussion" }),
      exchange("3", "dev", "atlas", ago(3 * HOUR)),
    ],
    "24h",
    NOW,
  );
  assert.deepEqual(edges, [
    {
      from: "atlas",
      to: "dev",
      count: 3,
      lastAt: ago(2 * HOUR),
      kind: "a-lot",
      lastTitle: "Run the tests",
      lastSource: "discussion",
    },
  ]);
});

test("ranges are rolling windows ending now: 24 h, 7 days, 30 days", () => {
  const list = [
    exchange("recent", "a", "b", ago(23 * HOUR)),
    exchange("week", "a", "c", ago(6 * DAY)),
    exchange("month", "a", "d", ago(29 * DAY)),
    exchange("old", "a", "e", ago(31 * DAY)),
  ];
  const peers = (range: "24h" | "7d" | "30d") =>
    talkEdges(list, range, NOW)
      .map((edge) => edge.to)
      .toSorted();
  assert.deepEqual(peers("24h"), ["b"]);
  assert.deepEqual(peers("7d"), ["b", "c"]);
  assert.deepEqual(peers("30d"), ["b", "c", "d"]);
});

test("the edge of a range is inclusive at its start and an exchange from the future is not counted", () => {
  const list = [
    exchange("edge", "a", "b", ago(24 * HOUR)),
    exchange("late", "a", "b", ago(24 * HOUR + 1)),
    exchange("future", "a", "b", new Date(NOW + 1).toISOString()),
  ];
  assert.equal(talkEdges(list, "24h", NOW)[0].count, 1);
});

test("an exchange counts once by its id, self-talk and unparseable times are dropped", () => {
  const edges = talkEdges(
    [
      exchange("dup", "a", "b", ago(HOUR)),
      exchange("dup", "a", "b", ago(HOUR)),
      exchange("self", "a", "a", ago(HOUR)),
      exchange("bad", "a", "b", "yesterday-ish"),
    ],
    "24h",
    NOW,
  );
  assert.deepEqual(
    edges.map((edge) => edge.count),
    [1],
  );
});

test("only bots the map shows are counted when it is told who they are", () => {
  const list = [exchange("1", "a", "gone", ago(HOUR)), exchange("2", "a", "b", ago(HOUR))];
  assert.deepEqual(
    talkEdges(list, "24h", NOW, new Set(["a", "b"])).map((edge) => edge.to),
    ["b"],
  );
  assert.equal(talkEdges(list, "24h", NOW).length, 2);
});

const many = (prefix: string, to: string, n: number) =>
  Array.from({ length: n }, (_, i) => exchange(`${prefix}${i}`, "atlas", to, ago((i + 1) * 10 * 60_000)));

test("edges come busiest first and a lot means at least A_LOT_MIN and half of the busiest", () => {
  const edges = talkEdges(
    [
      ...many("d", "dev", 14),
      ...many("p", "pesquisa", 6),
      ...many("c", "casa", 5),
      ...many("f", "financas", 2),
      ...many("t", "test", 1),
    ],
    "24h",
    NOW,
  );
  assert.deepEqual(
    edges.map((edge) => [edge.to, edge.count, edge.kind]),
    [
      ["dev", 14, "a-lot"],
      ["pesquisa", 6, "talked"],
      ["casa", 5, "talked"],
      ["financas", 2, "talked"],
      ["test", 1, "talked"],
    ],
  );
  // Half of 14 is 7: 6 and 5 are not "a lot" next to it. Alone, 6 is.
  assert.equal(talkEdges(many("p", "pesquisa", 6), "24h", NOW)[0].kind, "a-lot");
  assert.equal(talkEdges(many("p", "pesquisa", A_LOT_MIN - 1), "24h", NOW)[0].kind, "talked");
});

test("edgesOf lists one bot's pairs with the bot on the other end", () => {
  const edges = talkEdges(
    [
      exchange("1", "atlas", "dev", ago(HOUR)),
      exchange("2", "pesquisa", "atlas", ago(HOUR)),
      exchange("3", "dev", "pesquisa", ago(HOUR)),
    ],
    "24h",
    NOW,
  );
  assert.deepEqual(
    edgesOf(edges, "dev")
      .map((edge) => edge.other)
      .toSorted(),
    ["atlas", "pesquisa"],
  );
  assert.deepEqual(edgesOf(edges, "nobody"), []);
});

// ---- Sources ----

test("a message's title is its sending thread's, never a bot's main conversation", () => {
  const titles: Record<string, string> = { "side-1": "  Renew the certificates ", "main-a": "Atlas", blank: "  " };
  const list = messageExchanges(
    [
      { id: "m1", from: "atlas", to: "dev", at: ago(HOUR), threadId: "side-1" },
      { id: "m2", from: "atlas", to: "dev", at: ago(HOUR), threadId: "main-a" },
      { id: "m3", from: "atlas", to: "dev", at: ago(HOUR), threadId: "unknown" },
      { id: "m4", from: "atlas", to: "dev", at: ago(HOUR), threadId: "blank" },
    ],
    (id) => titles[id],
    new Set(["main-a"]),
  );
  assert.deepEqual(
    list.map((e) => [e.id, e.source, e.title]),
    [
      ["message:m1", "message", "Renew the certificates"],
      ["message:m2", "message", null],
      ["message:m3", "message", null],
      ["message:m4", "message", null],
    ],
  );
});

const discussion = (id: string, openedBy: unknown, members: string[]) => ({
  id,
  title: `Title ${id}`,
  openedAt: ago(HOUR),
  openedBy,
  members: members.map((slug) => ({ slug, threadId: null })),
});

test("a discussion a bot opened is one exchange from the opener to each other participant", () => {
  const rooms = [
    {
      discussions: [
        discussion("d1", { kind: "bot", slug: "atlas" }, ["atlas", "dev", "pesquisa"]),
        discussion("d2", { kind: "user" }, ["dev", "pesquisa"]),
      ],
    },
    {},
  ] as unknown as Parameters<typeof discussionExchanges>[0];
  assert.deepEqual(
    discussionExchanges(rooms).map((e) => [e.id, e.from, e.to, e.title]),
    [
      ["discussion:d1:dev", "atlas", "dev", "Title d1"],
      ["discussion:d1:pesquisa", "atlas", "pesquisa", "Title d1"],
    ],
  );
});

const run = (slug: string, status: string, at?: string) => ({ slug, runId: `r-${slug}`, status, at });

test("a roundtable counts each pair that replied to the same message; a panel counts none", () => {
  const turn = (id: string, runs: ReturnType<typeof run>[]) => ({
    id,
    at: ago(HOUR),
    text: "",
    mentions: [],
    replyTo: null,
    status: "done",
    runs,
  });
  const room = (id: string, mode: string, turns: ReturnType<typeof turn>[]) => ({
    id,
    name: id,
    settings: { mode },
    turns,
  });
  const rooms = [
    room("infra", "roundtable", [
      turn("t1", [
        run("atlas", "replied", ago(50 * 60_000)),
        run("dev", "replied", ago(40 * 60_000)),
        run("pesquisa", "passed"),
        run("casa", "failed"),
      ]),
      turn("t2", [run("atlas", "replied"), run("atlas", "replied")]),
    ]),
    room("panel", "panel", [turn("t3", [run("atlas", "replied"), run("dev", "replied")])]),
  ] as unknown as Parameters<typeof roundtableExchanges>[0];
  const list = roundtableExchanges(rooms);
  assert.equal(list.length, 1, "one pair, one message: atlas and dev; passing and failing members said nothing");
  assert.deepEqual(
    [list[0].from, list[0].to, list[0].source, list[0].title, list[0].at],
    ["atlas", "dev", "roundtable", "#infra", ago(40 * 60_000)],
  );
});

// ---- Lines ----

const edge = (a: string, b: string, count: number) => ({
  from: a < b ? a : b,
  to: a < b ? b : a,
  count,
  lastAt: ago(HOUR),
  kind: "talked" as const,
  lastTitle: null,
  lastSource: "message" as const,
});

test("with no talk every line is reports-to, dashed and without a count", () => {
  const lines = mapLines({
    reports: [
      { from: "atlas", to: "dev" },
      { from: "atlas", to: "casa" },
    ],
    edges: [],
    head: "atlas",
    active: null,
  });
  assert.deepEqual(
    lines.map((l) => [l.kind, l.count, l.chip, l.lead]),
    [
      ["reports", 0, false, true],
      ["reports", 0, false, true],
    ],
  );
});

test("a talk line replaces the reports-to line of the same pair and peers stay neutral", () => {
  const lines = mapLines({
    reports: [
      { from: "atlas", to: "dev" },
      { from: "atlas", to: "pesquisa" },
      { from: "atlas", to: "casa" },
    ],
    edges: [edge("atlas", "dev", 14), edge("dev", "pesquisa", 3)],
    head: "atlas",
    active: null,
  });
  assert.deepEqual(
    lines.map((l) => [l.id, l.kind, l.lead, l.chip]),
    [
      [lineId("atlas", "pesquisa"), "reports", true, false],
      [lineId("atlas", "casa"), "reports", true, false],
      [lineId("dev", "pesquisa"), "talked", false, true],
      [lineId("atlas", "dev"), "talked", true, true],
    ],
  );
});

test("looking at a bot fades the lines that don't touch it", () => {
  const lines = mapLines({
    reports: [
      { from: "atlas", to: "dev" },
      { from: "atlas", to: "casa" },
    ],
    edges: [edge("atlas", "dev", 4)],
    head: "atlas",
    active: "dev",
  });
  assert.deepEqual(
    lines.map((l) => [l.id, l.dim]),
    [
      [lineId("atlas", "casa"), true],
      [lineId("atlas", "dev"), false],
    ],
  );
});

test("with 20 bots the chart keeps its main lines and shows the rest on demand", () => {
  const bots = Array.from({ length: 19 }, (_, i) => `bot${String(i).padStart(2, "0")}`);
  const reports = bots.map((to) => ({ from: "atlas", to }));
  // Every pair of the first 8 talked: 28 peer edges, plus the head with all 19.
  const edges = [
    ...bots.map((to, i) => edge("atlas", to, 40 - i)),
    ...bots.slice(0, 8).flatMap((a, i) => bots.slice(i + 1, 8).map((b) => edge(a, b, 2 + ((i * 7) % 5)))),
  ].toSorted((a, b) => b.count - a.count);
  const idle = mapLines({ reports, edges, head: "atlas", active: null });
  const peers = idle.filter((l) => !l.lead);
  assert.equal(peers.length, PEER_LIMIT, "peer lines are capped");
  assert.equal(idle.filter((l) => l.lead).length, 19, "every line from the head stays");
  assert.equal(
    idle.filter((l) => l.chip).length,
    0,
    "past CHIP_LIMIT edges no count is drawn until a bot is looked at",
  );
  assert.ok(edges.length > CHIP_LIMIT);
  const look = mapLines({ reports, edges, head: "atlas", active: "bot07" });
  const mine = look.filter((l) => l.from === "bot07" || l.to === "bot07");
  assert.ok(mine.length >= 7, "bot07's own lines all come back");
  assert.ok(mine.every((l) => l.chip && !l.dim));
  assert.ok(look.filter((l) => !mine.includes(l)).every((l) => l.dim && !l.chip));
});

test("with 3 bots every talk line shows its count", () => {
  const lines = mapLines({
    reports: [
      { from: "atlas", to: "dev" },
      { from: "atlas", to: "casa" },
    ],
    edges: [edge("atlas", "dev", 2), edge("casa", "dev", 1)],
    head: "atlas",
    active: null,
  });
  assert.ok(lines.filter((l) => l.kind !== "reports").every((l) => l.chip));
});

const chip = (a, b, others = [a, b]) => chipPoints([{ id: "a|b", from: a, to: b }], others).get("a|b")!;
const chipBox = (point: { x: number; y: number }) => ({
  left: point.x - 26,
  right: point.x + 26,
  top: point.y - 11,
  bottom: point.y + 11,
});
const overlap = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

/** The polyline through a path's points (corner controls included) runs through the rect. */
const crosses = (path: string, rect) => {
  const points = [...path.matchAll(/([\d.]+) ([\d.]+)/g)].map((m) => [Number(m[1]), Number(m[2])]);
  return points.slice(1).some(([x2, y2], index) => {
    const [x1, y1] = points[index]!;
    for (let t = 0; t <= 1; t += 0.05) {
      const x = x1 + (x2 - x1) * t;
      const y = y1 + (y2 - y1) * t;
      if (x > rect.left && x < rect.right && y > rect.top && y < rect.bottom) return true;
    }
    return false;
  });
};

test("a connector is an elbow: down from the upper bot to a bus, across, down to the lower face", () => {
  const upper = { x: 100, top: 20, bottom: 80, foot: 80 };
  const lower = { x: 300, top: 220, bottom: 280, foot: 300 };
  assert.equal(linePath(upper, lower), "M 100 80 L 100 98 Q 100 108 110 108 L 290 108 Q 300 108 300 118 L 300 220");
  assert.equal(linePath(lower, upper), linePath(upper, lower), "whichever way it is read");
  assert.ok(!/ C /.test(linePath(upper, lower)), "no free curve: only straight runs and corners");
  assert.deepEqual(chip(upper, lower), { x: 200, y: 108 }, "the count sits mid-way along the line's own run across");
  const under = { x: 100, top: 200, bottom: 260, foot: 290 };
  assert.equal(linePath(upper, under), "M 100 80 L 100 200", "a bot right under another is one straight drop");
});

test("two bots in a row are joined by a straight line between their faces, or by a bridge over a bot in between", () => {
  const left = { x: 100, top: 200, bottom: 260, foot: 290 };
  const right = { x: 260, top: 200, bottom: 260, foot: 290 };
  assert.equal(linePath(left, right), "M 130 230 L 230 230", "from the edge of one face to the edge of the other");
  assert.deepEqual(chip(left, right, [left, right]), { x: 180, y: 230 }, "its count is mid-way");
  const between = { x: 180, top: 200, bottom: 260, foot: 290 };
  assert.equal(
    linePath(left, right, [left, between, right]),
    "M 100 200 L 100 184 Q 100 174 110 174 L 250 174 Q 260 174 260 184 L 260 200",
  );
  assert.equal(chip(left, right, [left, between, right]).y, 174, "its count rides the bridge");
  const aside = { x: 180, top: 40, bottom: 100, foot: 130 };
  assert.equal(linePath(left, right, [aside]), linePath(left, right), "a bot in another row is not in the way");
});

test("a lead's line to its team starts under the lead's caption, not under its face", () => {
  // The lead's face ends at 80; its name and "Lead · role" run on to 124.
  const lead = { x: 200, top: 10, bottom: 80, foot: 124 };
  const member = { x: 120, top: 260, bottom: 320, foot: 356 };
  const start = /^M ([\d.]+) ([\d.]+) /.exec(linePath(lead, member));
  assert.ok(start, "the path starts with a move");
  assert.equal(Number(start[1]), lead.x);
  assert.ok(Number(start[2]) >= lead.foot, `starts at y ${start[2]}, below the caption's bottom ${lead.foot}`);
  assert.deepEqual(chip(lead, member), { x: 160, y: 152 }, "its count sits on the run across, under the caption");
});

test("two lines ending on one bot keep their counts apart, each on a stretch of its own line", () => {
  // The lead and a section bot both talked to a bot with no section, which sits under the lead's column.
  const lead = { x: 300, top: 10, bottom: 80, foot: 124 };
  const section = {
    x: 120,
    top: 210,
    bottom: 270,
    foot: 300,
    box: 180,
    label: { left: 100, right: 180, top: 168, bottom: 188 },
  };
  const loose = { x: 300, top: 400, bottom: 422, foot: 422, box: 390 };
  const others = [lead, section, loose];
  const lines = [
    { id: "lead|loose", from: lead, to: loose },
    { id: "loose|section", from: section, to: loose },
  ];
  const chips = chipPoints(lines, others);
  const [first, second] = lines.map((line) => chips.get(line.id)!);
  assert.ok(!overlap(chipBox(first), chipBox(second)), `apart: ${JSON.stringify(first)} and ${JSON.stringify(second)}`);
  assert.notEqual(first.y, second.y, "not stacked on the lower bot's drop");

  // Two section bots in one row both talked to the same bot below: the counts sit on their own runs across.
  const a = { x: 100, top: 210, bottom: 270, foot: 300 };
  const b = { x: 400, top: 210, bottom: 270, foot: 300 };
  const below = { x: 250, top: 400, bottom: 422, foot: 422 };
  const both = chipPoints(
    [
      { id: "a|below", from: a, to: below },
      { id: "b|below", from: b, to: below },
    ],
    [a, b, below],
  );
  assert.ok(both.get("a|below")!.x < 250 && both.get("b|below")!.x > 250, "each on its own side of the shared drop");
  assert.ok(!overlap(chipBox(both.get("a|below")!), chipBox(both.get("b|below")!)));
});

test("a line into a section comes in beside its name, and its count stays in the gap above the border", () => {
  const lead = { x: 140, top: 10, bottom: 80, foot: 124 };
  // "Home & life" sits on the section's top border at 180, right over the member's column.
  const label = { left: 96, right: 186, top: 168, bottom: 188 };
  const member = { x: 140, top: 208, bottom: 268, foot: 300, box: 180, label };
  const path = linePath(lead, member);
  assert.ok(!crosses(path, label), `the line keeps clear of the name: ${path}`);
  assert.ok(crosses(path, { left: 0, right: 400, top: 179, bottom: 181 }), "and comes in through the border");
  assert.ok(path.endsWith("L 140 208"), "and still ends on the member's face");
  const point = chip(lead, member);
  assert.ok(point.y + 11 <= label.top, `the count ${JSON.stringify(point)} sits above the name and the border`);
  assert.ok(point.y - 11 >= lead.foot, "and under the lead's caption");

  // A bot in a section that its name does not stand over takes the plain elbow, its count above the border too.
  const aside = { x: 320, top: 208, bottom: 268, foot: 300, box: 180, label };
  assert.equal(
    linePath(lead, aside).split(" L ").length,
    linePath({ ...lead }, { ...aside, label: undefined }).split(" L ").length,
  );
  const asideChip = chip(lead, aside, [lead, aside]);
  assert.ok(asideChip.y + 11 <= 168, "clear of the border band");
});

test("a bridge inside a section runs in the lane under its name, not through it", () => {
  const label = { left: 76, right: 160, top: 168, bottom: 188 };
  const box = 180;
  const left = { x: 100, top: 208, bottom: 268, foot: 300, box, label };
  const middle = { x: 220, top: 208, bottom: 268, foot: 300, box, label };
  const right = { x: 340, top: 208, bottom: 268, foot: 300, box, label };
  const path = linePath(left, right, [left, middle, right]);
  const ys = [...path.matchAll(/(?:L|Q) [\d.]+ ([\d.]+)/g)].map((m) => Number(m[1]));
  assert.ok(Math.min(...ys) > label.bottom, `the bridge stays under the name (${path})`);
  assert.ok(Math.min(...ys) < left.top, "and over the faces");
});

test("a crew with no sections stands inside the stage, each in a place of its own, whatever the window", () => {
  for (const size of [
    { w: 820, h: 800 },
    { w: 1180, h: 620 },
    { w: 410, h: 690 },
  ])
    for (let count = 1; count <= 9; count++) {
      const { places } = botMapOrbit(count, size);
      assert.equal(places.length, count);
      for (const { x, y } of places)
        assert.ok(x >= 48 && x <= size.w - 48 && y >= 48 && y <= size.h - 80, `${count} in ${size.w}: ${x},${y}`);
      assert.equal(new Set(places.map(({ x, y }) => `${x},${y}`)).size, count);
    }
});
