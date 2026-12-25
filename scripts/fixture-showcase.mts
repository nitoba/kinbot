// The `showcase` fixture scenario: a rich, believable household for product screenshots (the landing page). Five bots with
// faces and real names (Atlas, Lia, Finanças, Dev, Nina), long invented conversations, an approval, a question, a helpers team
// at work, cards a bot drew, routines, Bot-to-Bot talk and a room. It uses the same shapes as the other scenarios; nothing
// here is real, no provider runs and nothing a person presses changes more than the fixture's own memory.
//   Atlas      chief of staff; "Board call pack" is being written now
//   Lia        the house: she is asking to pay the electricity bill (an approval, in her own conversation)
//   Finanças   money: a conversation with two cards (a chart and a list to choose from), a transfer waiting for an OK
//   Dev        work: "Release 0.9 readiness" has four helpers on it, and the production migration waits for an OK
//   Nina       research and trips: the Lisbon hotel question waits, and a reading of 14 papers is under way
// The room (#offsite) is made after the gateway starts, through its own routes (seedShowcaseRoom).
import { checkUiSpec } from "../shared/ui-spec.mts";
import type { UiSpec } from "../shared/ui-spec.mts";
import type {
  FixtureItem,
  FixtureModel,
  FixtureRequest,
  FixtureRun,
  FixtureSample,
  FixtureThread,
} from "./fixture-scenarios.mts";
import { workItems, type Work } from "./fixture-helper-work.mts";
import { seedBotMap } from "./fixture-bot-map.mts";

export const SHOWCASE_SAMPLES: FixtureSample[] = [
  {
    slug: "atlas",
    name: "Atlas",
    shape: "sphere",
    color: "green",
    primary: true,
    pinned: true,
    accessLevel: "auto-review",
  },
  {
    slug: "lia",
    name: "Lia",
    shape: "clover",
    color: "pink",
    primary: false,
    section: "Home & life",
    accessLevel: "ask-first",
  },
  {
    slug: "financas",
    name: "Finanças",
    shape: "squircle",
    color: "orange",
    primary: false,
    section: "Home & life",
    accessLevel: "ask-first",
  },
  {
    slug: "dev",
    name: "Dev",
    shape: "hex",
    color: "blue",
    primary: false,
    section: "Work",
    accessLevel: "auto-review",
  },
  {
    slug: "nina",
    name: "Nina",
    shape: "sparkle",
    color: "purple",
    primary: false,
    section: "Work",
    accessLevel: "ask-first",
  },
];
export const SHOWCASE_SECTIONS = ["Home & life", "Work"];
export const SHOWCASE_USER = "Sam";

/** Who talks to whom (the Bot map counts these as messages one bot's agent sent into another's conversation). */
export const SHOWCASE_TALKS = [
  { from: "atlas", to: "dev", title: "Nightly test runs and the Safari fix", count: 9, minutesAgo: 95 },
  { from: "dev", to: "atlas", title: "Release 0.9 status for the board pack", count: 5, minutesAgo: 140 },
  { from: "atlas", to: "nina", title: "Lisbon offsite: hotels and venues", count: 6, minutesAgo: 70 },
  { from: "nina", to: "atlas", title: "Lisbon offsite: two shortlisted hotels", count: 3, minutesAgo: 120 },
  { from: "atlas", to: "lia", title: "Dentist moved, school run", count: 4, minutesAgo: 210 },
  { from: "lia", to: "financas", title: "Electricity and condo fee", count: 5, minutesAgo: 50 },
  { from: "atlas", to: "financas", title: "Car insurance quotes", count: 3, minutesAgo: 300 },
  { from: "financas", to: "nina", title: "Offsite budget", count: 2, minutesAgo: 180 },
  { from: "dev", to: "nina", title: "Paper summaries for the changelog", count: 2, minutesAgo: 60 * 5 },
];

const later = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

// ───────────────────────────── cards a bot draws (ui_show), in English ─────────────────────────────
type Element = UiSpec["elements"][string];
const el = (type: string, props: Record<string, unknown> = {}, children?: string[], footer?: string[]): Element => ({
  type,
  props,
  ...(children ? { children } : {}),
  ...(footer ? { slots: { footer } } : {}),
});

/** A chart of the month: where November's money went. */
const SPENDING_CARD: UiSpec = {
  root: "card",
  elements: {
    card: el(
      "Card",
      {
        title: "Where your money went",
        subtitle: "November · €3,184 in all, €412 less than October",
        icon: "wallet",
      },
      ["chart"],
    ),
    chart: el("Chart", {
      kind: "area",
      label: "Daily spending in November: calm until the 21st, when the car service and the Lisbon deposit landed",
      series: [
        {
          name: "Spending per day",
          color: "orange",
          values: [
            42, 64, 38, 120, 55, 48, 210, 36, 72, 44, 61, 39, 143, 58, 46, 82, 40, 67, 51, 96, 388, 64, 47, 52, 71, 44,
            59, 133, 48, 66,
          ],
        },
      ],
      ticks: ["Nov 1", "Nov 10", "Nov 20", "Nov 30"],
      marker: { index: 20, label: "Car service + deposit" },
      unit: "€",
    }),
  },
};

/** A list to choose from: the subscriptions nobody opened. */
const SUBSCRIPTIONS_CARD: UiSpec = {
  root: "card",
  elements: {
    card: el(
      "Card",
      {
        title: "Subscriptions you haven't opened",
        subtitle: "None opened in more than 90 days",
        icon: "receipt",
        hint: "Takes effect at the end of the billing period",
      },
      ["subs"],
      ["cancel"],
    ),
    subs: el("Choice", { name: "subs", layout: "rows", multiple: true, default: ["streaming", "cloud"] }, [
      "s1",
      "s2",
      "s3",
    ]),
    s1: el("Option", {
      value: "streaming",
      label: "Streamflix Premium",
      description: "Last opened in August · renews on the 28th",
      trailing: "€17.99",
      icon: "box",
    }),
    s2: el("Option", {
      value: "cloud",
      label: "Cloud storage 2 TB",
      description: "Using 140 GB of 2 TB · renews on the 3rd",
      trailing: "€9.99",
      icon: "box",
    }),
    s3: el("Option", {
      value: "gym",
      label: "City Gym · off-peak",
      description: "Last visit in September · renews on the 1st",
      trailing: "€29.00",
      icon: "heart",
    }),
    cancel: el("Button", {
      label: "Cancel the selected",
      variant: "primary",
      answer: "Cancel these subscriptions: {subs}",
      receipt: "Cancel: {subs}",
    }),
  },
};

for (const card of [SPENDING_CARD, SUBSCRIPTIONS_CARD]) {
  const checked = checkUiSpec(card);
  if ("errors" in checked) throw new Error(`The showcase's card is refused: ${checked.errors.join("; ")}`);
}

// ───────────────────────────── the helpers' own work ─────────────────────────────
const WORK_TESTS: Work = {
  prompt:
    "Run the full test suite for 0.9 on Node 22 and Node 24, four shards each. Report any test that fails or takes longer than 5 seconds.",
  moves: [
    {
      kind: "command",
      command: "bun test --shard 1/4 --reporter=summary",
      output: "shard 1/4  145 passed  0 failed  38.2s\nslowest: auth/session-rotation.test.ts  4.1s",
      ago: 120,
      took: 41,
    },
    {
      kind: "command",
      command: "bun test --shard 2/4 --reporter=summary",
      output: "shard 2/4  147 passed  0 failed  41.7s\nslowest: rooms/discussion-merge.test.ts  3.8s",
      ago: 70,
      took: 44,
    },
  ],
  writing: "Shards 1 and 2 on Node 22 are green: 292 passed, none slower than 5 seconds. Shard 3 is running now.",
};
const WORK_AUDIT: Work = {
  prompt:
    "Audit the lockfile for known vulnerabilities. Separate what ships to users from what is only used in development, and say which fixes are a patch bump away.",
  moves: [
    { kind: "web", query: "GHSA advisories bun lockfile audit december 2026", ago: 140, took: 3 },
    { kind: "page", url: "https://github.com/advisories?query=ecosystem%3Anpm", ago: 128, took: 5 },
    {
      kind: "command",
      command: "bun audit --json | jq '.summary'",
      output: '{ "packages": 214, "critical": 0, "high": 1, "moderate": 3, "low": 5 }',
      ago: 100,
      took: 6,
    },
  ],
  writing:
    "214 packages checked. Nothing critical. One high: a regular-expression slowdown in a markdown parser that is a dependency of the docs build only, so it never reaches users. A patch bump fixes it. I'm reading the three moderate ones now to see whether any of them is on the shipped path.",
};
const WORK_CHANGELOG: Work = {
  prompt:
    "Compare the changelog for 0.9 with the pull requests merged since 0.8.4. List anything merged but not mentioned.",
  moves: [
    {
      kind: "command",
      command: "gh pr list --state merged --search 'merged:>2026-11-20' --json number,title | jq length",
      output: "31",
      ago: 300,
      took: 2,
    },
    { kind: "edit", path: "CHANGELOG.md", added: 2, removed: 0, ago: 240 },
  ],
  answer:
    "All 31 merged pull requests are covered. Two entries had no link to their PR (#212 and #219); I added the links in CHANGELOG.md. One entry, 'faster room loading', describes a change that was reverted in #224, so I removed it.",
};
const WORK_MIGRATION: Work = {
  prompt:
    "Read migration 0009_add_room_pins.sql and tell me whether it can run on the live database without locking the rooms table.",
  moves: [
    {
      kind: "command",
      command: "cat migrations/0009_add_room_pins.sql",
      output:
        "ALTER TABLE rooms ADD COLUMN pinned_at timestamptz;\nCREATE INDEX CONCURRENTLY rooms_pinned_idx ON rooms (pinned_at);",
      ago: 110,
      took: 1,
    },
    { kind: "web", query: "postgres 16 add nullable column lock level", ago: 96, took: 3 },
  ],
  writing:
    "Adding a nullable column with no default is a metadata-only change in Postgres 16, so it takes the lock for a few milliseconds and does not rewrite the table. The index is built concurrently, which does not block writes. I'm checking the one thing left: that the migration runner does not wrap it in a transaction, because CONCURRENTLY cannot run inside one.",
};

// ───────────────────────────── the seed ─────────────────────────────
/** (#298) A voice message as the composer sends it: the audio's words, for the bot, in a <voice-note> block. */
const voiceNote = (seconds: number, from: "recorded" | "shared", transcript: string) =>
  `<voice-note seconds="${seconds}" from="${from}" via="local">\n${transcript}\n</voice-note>`;
const audio = (id: string, name: string, sizeBytes: number) => ({
  type: "file",
  id,
  name,
  mimeType: name.endsWith(".ogg") ? "audio/ogg" : "audio/webm",
  sizeBytes,
});

export function seedShowcase({
  threads,
  items,
  runs,
  model,
}: {
  threads: FixtureThread[];
  items: Map<string, FixtureItem[]>;
  runs: Map<string, FixtureRun[]>;
  model: FixtureModel;
}) {
  seedBotMap({ threads, items, talks: SHOWCASE_TALKS }); // First: the talk is the oldest thing in each main conversation
  const requests = new Map<string, FixtureRequest[]>();
  const byId = (id: string) => threads.find((thread) => thread.id === id)!;
  let counter = 0;

  /** A chat of a bot's, in the sidebar's "Chats" (tagged as Kinbot's). The bot's main conversation is `thread-<slug>`. */
  const chat = (id: string, slug: string, title: string, extra: Partial<FixtureThread> = {}) => {
    const thread: FixtureThread = {
      ...byId(`thread-${slug}`),
      id,
      title,
      tags: ["kinbot:chat"],
      pendingRuntimeRequest: null,
      pinnedAt: null,
      status: "idle",
      activeRunId: null,
      latestRunId: null,
      lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: id },
      latestVisibleMessage: null,
      ...extra,
    };
    threads.push(thread);
    items.set(id, []);
    runs.set(id, []);
    return thread;
  };

  const put = (thread: FixtureThread, type: string, minutes: number, extra: Record<string, unknown> = {}) => {
    const list = items.get(thread.id) ?? [];
    items.set(thread.id, list);
    const ordinal = list.length + 1;
    const at = ago(minutes);
    const item = {
      id: `${thread.id}-s${ordinal}`,
      threadId: thread.id,
      ordinal,
      type,
      runId: null,
      status: "completed",
      title: null,
      startedAt: at,
      completedAt: at,
      updatedAt: at,
      parentItemId: null,
      ...extra,
    } as unknown as FixtureItem;
    list.push(item);
    return item;
  };
  const user = (thread: FixtureThread, minutes: number, text: string, runId: string | null = null) =>
    put(thread, "user_message", minutes, {
      messageId: `${thread.id}-m${++counter}`,
      text,
      createdBy: "user",
      creationSource: "web",
      inputIntent: "turn_start",
      attachments: [],
      runId,
    });
  const say = (thread: FixtureThread, minutes: number, text: string, runId: string | null = null) => {
    const item = put(thread, "assistant_message", minutes, { messageId: `${thread.id}-a${++counter}`, text, runId });
    thread.latestVisibleMessage = { id: item.id, role: "assistant", text, updatedAt: ago(minutes) };
    return item;
  };

  /** A run that ended well some minutes ago, so the chat reads as a finished conversation. */
  const finished = (thread: FixtureThread, minutes: number, started = minutes + 3) => {
    const run: FixtureRun = {
      id: `run-${thread.id}`,
      threadId: thread.id,
      ordinal: 1,
      status: "completed",
      requestedAt: ago(started),
      startedAt: ago(started),
      completedAt: ago(minutes),
      modelSelection: model,
    };
    runs.set(thread.id, [run]);
    Object.assign(thread, {
      status: "idle",
      latestRunId: run.id,
      activeRunId: null,
      latestRunStartedAt: run.startedAt,
      latestRunCompletedAt: run.completedAt,
      latestUserMessageAt: ago(started),
      lastVisitedAt: ago(Math.max(0, minutes - 1)),
      updatedAt: ago(minutes),
      createdAt: ago(minutes + 60 * 24 * 20),
    });
    return run;
  };
  /** A run still going, or waiting for the person. */
  const live = (thread: FixtureThread, started: number, status: "running" | "waiting") => {
    const run: FixtureRun = {
      id: `run-${thread.id}`,
      threadId: thread.id,
      ordinal: 1,
      status,
      requestedAt: ago(started),
      startedAt: ago(started),
      completedAt: null,
      modelSelection: model,
    };
    runs.set(thread.id, [run]);
    Object.assign(thread, {
      status,
      latestRunId: run.id,
      activeRunId: run.id,
      latestRunStartedAt: run.startedAt,
      latestRunCompletedAt: null,
      latestUserMessageAt: ago(started),
      lastVisitedAt: ago(Math.max(0, started - 1)),
      updatedAt: ago(Math.max(0, started - 1)),
      createdAt: ago(started + 60 * 24 * 12),
    });
    return run;
  };

  const approval = (
    thread: FixtureThread,
    run: FixtureRun,
    minutes: number,
    kind: string,
    fields: Record<string, unknown>,
  ) => {
    const request: FixtureRequest = {
      id: `request-${thread.id}`,
      kind,
      status: "pending",
      responseCapability: { type: "live" },
      createdAt: ago(minutes),
      resolvedAt: null,
    };
    requests.set(thread.id, [request]);
    thread.pendingRuntimeRequest = { id: request.id, kind, blocking: true };
    return put(thread, kind === "user_input" ? "user_input_request" : "approval_request", minutes, {
      requestId: request.id,
      nodeId: `node-${request.id}`,
      runId: run.id,
      status: "waiting",
      completedAt: null,
      ...fields,
    });
  };
  const options = [
    { decision: "accept", label: "Approve and pay" },
    { decision: "decline", label: "Decline" },
  ];

  // ── Atlas: the morning, and a pack being written now ──
  const atlas = byId("thread-atlas");
  user(atlas, 62, "Hi Atlas. What's on today, and did anything come up since yesterday?");
  say(
    atlas,
    61,
    "Hi Sam. Three things matter today.\n\n1. **Car insurance renews on Friday.** The new quote is €412, up from €388 last year. I asked Finanças to compare two other insurers and she will have numbers by tomorrow noon.\n2. **The dentist moved you to Thursday at 4:30 pm.** I updated your calendar and told Lia, so the school run does not collide with it.\n3. **The Lisbon offsite.** Nina narrowed it down to two hotels near Baixa-Chiado. One question is waiting for you in Needs you: which one to hold.\n\nSince yesterday, Dev merged the Safari login fix (PR #42) and the nightly tests are green. Nothing else needs you today.",
  );
  user(
    atlas,
    44,
    "Perfect. Put together a one-page pack for tomorrow's board call: release status, the budget for the offsite and the open risks.",
  );
  say(
    atlas,
    43,
    "On it. I'll pull the release status from Dev, the offsite budget from Finanças and the open risks from last week's notes, and write it as a single page. I'll tell you when it's ready.",
  );
  finished(atlas, 43, 44);
  const pack = chat("thread-atlas-pack", "atlas", "Board call pack");
  const packRun = live(pack, 14, "running");
  user(
    pack,
    14,
    "Write the board call pack: release status, offsite budget, open risks. One page, plain language, no jargon.",
    packRun.id,
  );
  put(pack, "command_execution", 12, {
    runId: packRun.id,
    input: "cat notes/board/2026-12-04-risks.md",
    output:
      "- Provider rate limits during the 0.9 rollout (owner: Dev)\n- Offsite venue deposit due Dec 19 (owner: Finanças)\n- Two bots share one Claude account: spend cap needed (owner: Sam)",
    exitCode: 0,
  });
  put(pack, "file_change", 8, {
    runId: packRun.id,
    fileName: "board-pack-2026-12-12.md",
    additions: 41,
    deletions: 0,
    changes: [{ operation: "add" }],
    newStr: "# Board call · Saturday 12 December\n",
    diffStr: "",
  });
  put(pack, "assistant_message", 1, {
    runId: packRun.id,
    messageId: "pack-writing",
    streaming: true,
    status: "running",
    completedAt: null,
    text: "Release 0.9 is on track for Tuesday: 31 pull requests merged, tests green on Node 22, and the dependency audit found nothing critical. The offsite budget is €6,840 for eleven people over two nights, €410 under the ceiling you set. I am adding the three open risks now, each with an owner and a date.",
  });

  // ── Lia: the electricity bill, waiting for an OK (the approval shot) ──
  const lia = byId("thread-lia");
  user(
    lia,
    95,
    "Lia, the electricity and the condo fee both come due this week. Pay them from the joint account like always, and tell me what the electricity came to.",
  );
  say(
    lia,
    93,
    "Both bills are in. Here is what I found:\n\n- **Electricity (EDP Comercial)** is €142.37, due Friday 18 December. That is €21 more than last month, because the heating ran for 12 more days. The invoice is 2026-12-0443.\n- **Condo fee** is €186.00, due on the 20th. It is the same as every month, and it is already scheduled to go out from the joint account, so there is nothing to do.\n\nSo only the electricity bill needs a payment from me.",
  );
  user(lia, 88, "Ok, go ahead with the electricity. Use the joint account, and keep the receipt with the others.");
  const liaRun = live(lia, 90, "waiting");
  say(
    lia,
    86,
    "I have the payment ready. Because it moves money, I need your OK before I send it. When you approve, I'll pay it, save the receipt to the Home folder and add it to this month's list.",
    liaRun.id,
  );
  approval(lia, liaRun, 85, "command", {
    requestKind: "command",
    title: "Pay the electricity bill",
    reason: "€142.37 to EDP Comercial from the joint account, invoice 2026-12-0443, due Friday 18 December.",
    prompt: 'bank pay --account joint --payee "EDP Comercial" --amount 142.37 --currency EUR --reference 2026-12-0443',
    options,
  });

  // ── Finanças: two cards, and a transfer waiting ──
  const fin = byId("thread-financas");
  user(
    fin,
    190,
    "Finanças, can you look at November for me? I feel like we spent more than usual and I can't tell where.",
  );
  const finRun: FixtureRun = {
    id: "run-thread-financas",
    threadId: fin.id,
    ordinal: 1,
    status: "completed",
    requestedAt: ago(190),
    startedAt: ago(190),
    completedAt: ago(184),
    modelSelection: model,
  };
  runs.set(fin.id, [finRun]);
  say(
    fin,
    188,
    "You actually spent less: **€3,184 against €3,596 in October**. The one jump is on the 21st, when the car service and the Lisbon deposit landed on the same day, which is probably what made it feel heavy. Here is the month.",
    finRun.id,
  );
  put(fin, "dynamic_tool", 187, {
    runId: finRun.id,
    toolName: "mcp__bot__ui_show",
    input: { spec: SPENDING_CARD },
    output: JSON.stringify({ shown: true, note: "The card is in the chat." }),
  });
  say(
    fin,
    186,
    "Going through the recurring charges, three subscriptions have not been opened in over 90 days. I preselected the two I would cancel. You can change the selection before I do anything.",
    finRun.id,
  );
  put(fin, "dynamic_tool", 185, {
    runId: finRun.id,
    toolName: "mcp__bot__ui_show",
    input: { spec: SUBSCRIPTIONS_CARD },
    output: JSON.stringify({ shown: true, note: "The card is in the chat." }),
  });
  Object.assign(fin, {
    status: "idle",
    latestRunId: finRun.id,
    latestRunStartedAt: finRun.startedAt,
    latestRunCompletedAt: finRun.completedAt,
    latestUserMessageAt: ago(190),
    lastVisitedAt: ago(100),
    updatedAt: ago(184),
  });
  // (#298) Voice messages: one said into the microphone, an audio the phone shared, and one sent as text only.
  const paraty = chat("thread-atlas-paraty", "atlas", "Long weekend in Paraty");
  Object.assign(
    user(
      paraty,
      36,
      voiceNote(
        14,
        "recorded",
        "Send me a few options for an inn in Paraty for the long weekend, near the historic centre, up to $80 a night.",
      ),
    ),
    { attachments: [audio("fixture-voice-1", "Voice message 10-02.webm", 23_400)] },
  );
  say(
    paraty,
    35,
    "I picked three, all less than ten minutes on foot from the historic centre:\n\n- **Pousada do Sandi**: $76 a night, breakfast included, rated 9.1.\n- **Casa Turquesa**: $79 a night, pool, four minutes from the centre.\n- **Pousada Arte Colonial**: $58 a night, seven minutes on foot.\n\nWant me to hold one?",
  );
  Object.assign(
    user(
      paraty,
      22,
      voiceNote(
        41,
        "shared",
        "Hi, it's Ana. I confirmed the Saturday booking for 8 pm, for six people. They asked us to arrive ten minutes early.",
      ),
    ),
    { attachments: [audio("fixture-voice-2", "PTT-20261213-WA0007.ogg", 66_100)] },
  );
  say(paraty, 21, "Noted: dinner on Saturday at 8 pm for six, arrive at 7:50. I put it in your calendar.");
  user(paraty, 9, "Remind me to pay the condo fee tomorrow");
  say(paraty, 8, "I'll remind you tomorrow at 9 am.");
  finished(paraty, 8, 9);
  const savings = chat("thread-fin-savings", "financas", "December savings transfer");
  const savingsRun = live(savings, 52, "waiting");
  user(
    savings,
    52,
    "Move the usual amount to the savings account, but check the balance first. The car insurance is coming.",
    savingsRun.id,
  );
  say(
    savings,
    50,
    "The joint account has €4,912 and the insurance renewal of €412 is due on Friday. After the insurance there is still more than enough for the month, so I can move the usual €1,500 to savings today.",
    savingsRun.id,
  );
  approval(savings, savingsRun, 49, "command", {
    requestKind: "command",
    title: "Move €1,500 to savings",
    reason:
      "The usual monthly transfer, from the joint account to the savings account. The balance after it stays above €3,000.",
    prompt: "bank transfer --from joint --to savings --amount 1500.00 --currency EUR --memo 'December savings'",
    options: [
      { decision: "accept", label: "Approve and transfer" },
      { decision: "decline", label: "Decline" },
    ],
  });

  // ── Dev: a release with four helpers, and a migration waiting ──
  const dev = byId("thread-dev");
  user(dev, 400, "The login page breaks on Safari 16. Can you fix it before the release?");
  say(
    dev,
    372,
    "Found it. The form used a `:has()` selector that Safari 16 does not support, so the submit button never enabled. I replaced it with a small state class, tested on Safari 16.6 and 17.2, and opened **PR #42**. No regressions on Chrome or Firefox. It is merged now.",
  );
  finished(dev, 372, 400);

  const release = chat("thread-dev-release", "dev", "Release 0.9 readiness");
  const releaseRun = live(release, 7, "running");
  user(
    release,
    8,
    "Is release 0.9 ready to go out on Tuesday? Check the tests, the changelog, the dependencies and the database migration.",
    releaseRun.id,
  );
  say(
    release,
    7,
    "I'll check all four at the same time. I called one helper for each, and I'll put their findings together when they come back.",
    releaseRun.id,
  );
  const helpers: {
    id: string;
    title: string;
    status: "running" | "completed";
    started: number;
    ended?: number;
    progress?: string;
    result?: string;
    work: Work;
    workflow?: { toolCalls: number; totalTokens: number };
  }[] = [
    {
      id: "tests",
      title: "Run the Node 22 and 24 tests",
      status: "running",
      started: 420,
      progress: "Shard 3 of 4 on Node 22",
      work: WORK_TESTS,
      workflow: { toolCalls: 6, totalTokens: 41200 },
    },
    {
      id: "changelog",
      title: "Check the changelog against merged PRs",
      status: "completed",
      started: 410,
      ended: 95,
      result: "yes",
      work: WORK_CHANGELOG,
      workflow: { toolCalls: 9, totalTokens: 28800 },
    },
    {
      id: "audit",
      title: "Audit dependencies for vulnerabilities",
      status: "running",
      started: 400,
      progress: "Reading the 3 moderate advisories",
      work: WORK_AUDIT,
      workflow: { toolCalls: 7, totalTokens: 33900 },
    },
    {
      id: "migration",
      title: "Review the room pins migration",
      status: "running",
      started: 380,
      progress: "Checking the migration runner",
      work: WORK_MIGRATION,
      workflow: { toolCalls: 4, totalTokens: 19400 },
    },
  ];
  helpers.forEach((helper, at) => {
    const childId = `thread-dev-release-${helper.id}`;
    const updated = ago(helper.ended ? helper.ended / 60 : 0.1);
    put(release, "subagent", 7 - at * 0.1, {
      id: `${release.id}-h${at}`,
      ordinal: 10 + at,
      runId: releaseRun.id,
      status: helper.status,
      title: helper.title,
      startedAt: ago(helper.started / 60),
      completedAt: helper.ended ? ago(helper.ended / 60) : null,
      updatedAt: updated,
      subagentId: `dev-${helper.id}`,
      childThreadId: childId,
      prompt: helper.work.prompt,
      executedModel: "claude-sonnet-5-5",
      progress: helper.progress ?? null,
      result: helper.result ? helper.work.answer : null,
      workflow: {
        toolCalls: helper.workflow!.toolCalls,
        totalTokens: helper.workflow!.totalTokens,
        agents: [{ label: helper.title, state: helper.status === "running" ? "running" : "completed", attempt: 1 }],
      },
    });
    const done = helper.status !== "running";
    const child: FixtureThread = {
      ...byId("thread-dev"),
      id: childId,
      title: helper.title,
      tags: [],
      pinnedAt: null,
      archivedAt: null,
      status: done ? "idle" : "running",
      activeRunId: done ? null : `${childId}-1`,
      latestRunId: `${childId}-1`,
      latestVisibleMessage: null,
      updatedAt: updated,
      pendingRuntimeRequest: null,
      lineage: { parentThreadId: release.id, relationshipToParent: "subagent", rootThreadId: release.id },
    };
    threads.push(child);
    items.set(childId, workItems(childId, `${childId}-1`, helper.started, helper.work, done));
    runs.set(childId, [
      {
        id: `${childId}-1`,
        threadId: childId,
        ordinal: 1,
        status: done ? "completed" : "running",
        requestedAt: ago(helper.started / 60),
        startedAt: ago(helper.started / 60),
        completedAt: helper.ended ? ago(helper.ended / 60) : null,
        modelSelection: model,
      },
    ]);
  });

  const migrate = chat("thread-dev-migrate", "dev", "Production database migration");
  const migrateRun = live(migrate, 31, "waiting");
  user(
    migrate,
    31,
    "Run migration 0009 on production after the backup finishes. Tell me if anything looks off before you do.",
    migrateRun.id,
  );
  say(
    migrate,
    29,
    "The nightly backup finished at 03:12 and I verified it restores into a scratch database: 2.4 GB, 18 seconds. Migration 0009 adds one nullable column and builds its index concurrently, so rooms stay writable the whole time. I expect it to take under a minute.",
    migrateRun.id,
  );
  approval(migrate, migrateRun, 28, "command", {
    requestKind: "command",
    title: "Run a migration on production",
    reason:
      "Adds rooms.pinned_at and its index. A verified backup from 03:12 exists, and the change can be rolled back with the down migration.",
    prompt: "kinbot-db migrate up --env production --to 0009_add_room_pins",
    options: [
      { decision: "accept", label: "Approve and run" },
      { decision: "decline", label: "Decline" },
    ],
  });

  // ── Nina: a question about the hotel, and 14 papers being read ──
  const nina = byId("thread-nina");
  user(
    nina,
    330,
    "Nina, we are taking the team to Lisbon on the 14th to the 17th of next month. Eleven people. Walkable to the centre, quiet at night, and a room we can use as a workspace. Under €180 a night each.",
  );
  const ninaRun = live(nina, 326, "waiting");
  say(
    nina,
    300,
    "I compared nineteen hotels and kept two. Both are a five-minute walk from Baixa-Chiado, and both have a room we can use as a workspace:\n\n- **Lisboa Pessoa**, €164 a night. The quietest, with a ground-floor meeting room that seats eleven and breakfast included.\n- **Casa do Largo**, €171 a night. A converted townhouse with a terrace, but the meeting room holds only ten, so we would have to split.\n\nI dropped Hotel Alfama Vista: it is the cheapest, but it faces a street with bars open until 2 am. My pick is Lisboa Pessoa. Tell me which to hold: the free cancellation ends on Monday.",
    ninaRun.id,
  );
  approval(nina, ninaRun, 299, "user_input", {
    questions: [
      {
        id: "hotel",
        header: "Lisbon offsite",
        question: "Which hotel should I hold for the team, 14 to 17 January?",
        options: [
          {
            label: "Lisboa Pessoa · €164 a night",
            description: "Quietest, meeting room for eleven, breakfast included",
          },
          { label: "Casa do Largo · €171 a night", description: "Terrace, but the meeting room holds ten" },
        ],
        allowCustomAnswer: false,
      },
    ],
  });
  const papers = chat("thread-nina-papers", "nina", "Reading 14 papers on small-team onboarding");
  const papersRun = live(papers, 22, "running");
  user(
    papers,
    22,
    "Read the 14 papers I saved on onboarding small remote teams and tell me what they agree on and where they disagree. Max one page.",
    papersRun.id,
  );
  put(papers, "web_search", 19, {
    runId: papersRun.id,
    query: "small team onboarding remote first 30 days evidence review",
    results: [],
  });
  put(papers, "command_execution", 15, {
    runId: papersRun.id,
    input: "pdftotext -layout papers/onboarding-07.pdf - | head -n 80",
    output:
      "Onboarding in distributed teams: a longitudinal study of 212 new hires\nAbstract. We follow 212 new hires across 31 companies for 90 days...",
    exitCode: 0,
  });
  put(papers, "assistant_message", 2, {
    runId: papersRun.id,
    messageId: "papers-writing",
    streaming: true,
    status: "running",
    completedAt: null,
    text: "I'm on paper 9 of 14. They already agree on three things: a named buddy in the first week, a first small task shipped within five days, and a weekly check-in that is not with the manager. Where they split is whether to cut the first-day meetings down or leave them as a welcome.",
  });

  // ── routines: ran today, next, later ──
  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);
  const ranToday = (minute: number) =>
    new Date(Math.min(Date.now() - 2 * 3_600_000, startOfToday.getTime() + minute * 60_000)).toISOString(); // a run is shown in its chat for a while: these are hours old
  const tomorrow = (hour: number, minute = 0) => {
    const d = new Date(startOfToday);
    d.setDate(d.getDate() + 1);
    d.setHours(hour, minute, 0, 0);
    return d.toISOString();
  };
  const task = (
    id: string,
    title: string,
    prompt: string,
    bot: string,
    time: string,
    extra: Record<string, unknown>,
  ) => ({
    id,
    title,
    prompt,
    enabled: true,
    schedule: { type: "fixed_time", timeOfDay: time },
    projectId: `project-${bot}`,
    threadId: null,
    nextRunAt: tomorrow(+time.slice(0, 2), +time.slice(3)),
    lastRunAt: null,
    lastRunStatus: null,
    runCount: 18,
    ...extra,
  });
  const tasks = [
    task(
      "show-brief",
      "Morning brief",
      "Check my calendar and inbox and tell me what needs me today.",
      "atlas",
      "07:30",
      { lastRunAt: ranToday(7 * 60 + 30), lastRunStatus: "completed", runCount: 41 },
    ),
    task(
      "show-bills",
      "Bills due this week",
      "List the bills due in the next seven days and flag any that changed.",
      "lia",
      "08:00",
      { lastRunAt: ranToday(8 * 60), lastRunStatus: "completed", runCount: 26 },
    ),
    task("show-nightly", "Nightly test report", "Run the nightly tests and summarise failures.", "dev", "06:30", {
      lastRunAt: ranToday(6 * 60 + 30),
      lastRunStatus: "completed",
      runCount: 112,
    }),
    task("show-inbox", "Afternoon inbox sweep", "Sweep the inbox and answer what you can.", "atlas", "17:00", {
      nextRunAt: later(38),
      lastRunAt: ranToday(13 * 60),
      lastRunStatus: "completed",
      runCount: 38,
    }),
    task(
      "show-recap",
      "Weekly spending recap",
      "Sum up what went out this week and flag anything unusual.",
      "financas",
      "18:00",
      {
        nextRunAt: later(150),
        lastRunAt: new Date(Date.now() - 6 * 86_400_000).toISOString(),
        lastRunStatus: "completed",
        runCount: 9,
      },
    ),
    task(
      "show-price",
      "Flight price watch",
      "Watch the Lisbon flights and tell me if the price drops.",
      "nina",
      "21:00",
      {
        nextRunAt: later(220),
        lastRunAt: new Date(Date.now() - 86_400_000).toISOString(),
        lastRunStatus: "completed",
        runCount: 14,
      },
    ),
  ];

  const calls: unknown[] = [];
  // Shaped like seedLatestT3's result where the fake T3 reads it (capabilities for helpers, voice and routines, plan limits for Settings).
  return {
    requests,
    tasks,
    usage: new Map<string, { providerTurns: unknown[]; attempts: unknown[] }>(),
    serverVersion: "0.1.16",
    usageLimits: {
      checkedAt: ago(10),
      windows: [
        {
          id: "five-hour",
          label: "Session",
          usedPercent: 34,
          resetsAt: new Date(Date.now() + 2 * 3_600_000).toISOString(),
        },
        {
          id: "weekly",
          label: "Weekly",
          usedPercent: 52,
          resetsAt: new Date(Date.now() + 3 * 86_400_000).toISOString(),
        },
      ],
    },
    capabilities: {
      sideChats: true,
      threadForceStop: true,
      voiceTranscription: true,
      freshContext: true,
      scheduledTaskThreadModes: true,
    },
    voiceStatus: {
      supported: true,
      state: "ready",
      modelId: "parakeet-ultra",
      model: "Parakeet Ultra",
      size: 0,
      supportsStreaming: false,
      supportsTranslation: false,
      languages: ["en", "pt"],
      supportsLanguageDetection: false,
      acceleration: "auto",
      modelUnloadTimeout: "min_5",
      gpuDevices: [],
    },
    // What a recording says, so a voice message or dictation in the showcase has words (#298).
    transcribe: () => ({ status: 200, body: { text: "Remind me to pay the condo fee tomorrow." } }),
    inspect: () => ({ fixtureOnly: true, scenario: "showcase", calls }),
    armFailure: () => false,
    respond(tag: string, payload: { type?: string; threadId?: string; requestId?: string; decision?: unknown }) {
      // Turning isolation on reads and writes T3's settings (Claude's sandbox); the showcase has none of its own to keep.
      if (tag === "server.getSettings" || tag === "server.updateSettings")
        return { ok: true, value: { mcpServers: {}, projectSettingsOverrides: {} } };
      // A bot that is paused has its routines switched off, and back on (section 54).
      if (tag === "scheduledTasks.setEnabled" || tag === "scheduledTasks.runNow") {
        const { id, enabled } = payload as { id?: string; enabled?: boolean };
        const found = tasks.find((entry) => entry.id === id) as { enabled: boolean; lastRunAt?: unknown } | undefined;
        if (!found) return { error: "Unknown showcase routine" };
        if (tag === "scheduledTasks.runNow") found.lastRunAt = new Date().toISOString();
        else found.enabled = enabled === true;
        return { ok: true, value: { task: found }, tasks: true };
      }
      if (tag !== "orchestration.dispatchCommand" || payload.type !== "runtime-request.respond") return null;
      const thread = threads.find((entry) => entry.id === payload.threadId);
      const request = thread && requests.get(thread.id)?.find((entry) => entry.id === payload.requestId);
      if (!thread || !request || request.status !== "pending") return { error: "Unknown showcase request" };
      request.status = "resolved";
      thread.pendingRuntimeRequest = null;
      Object.assign(thread, { status: "idle", activeRunId: null });
      calls.push({ threadId: thread.id, decision: payload.decision });
      return { ok: true };
    },
  };
}

// ───────────────────────────── what a room's members say ─────────────────────────────
const said = new Map<string, number>();
const ROOM_REPLIES: Record<string, string[]> = {
  Atlas: [
    "Here is the calendar side. Everyone is free on 14 to 17 January except Priya, who lands on the 14th at 3 pm, so I'd start the first session at 5. I put a hold on all eleven calendars and drafted the invitation. I'll send it as soon as the hotel is confirmed.",
    "Agenda draft: Thursday evening arrival and dinner, Friday a full working day with the roadmap in the morning and the pairing sessions after lunch, Saturday a half day and the walk up to Alfama. I kept Saturday afternoon free on purpose.",
  ],
  Nina: [
    "I shortlisted the venues and the hotels. Lisboa Pessoa has a ground-floor room for eleven with natural light and a projector, and it is five minutes from the Baixa-Chiado metro. I also found a quiet restaurant for the group dinner that takes a table of twelve on Thursday at 8 pm.",
    "I checked the flights from Berlin, Porto and Madrid. The cheapest shared arrival is Thursday morning, which gives everyone an afternoon to settle in. I'll keep watching the prices and tell you if they drop.",
  ],
  Finanças: [
    "Budget so far: hotel €5,412 for eleven rooms over three nights, dinners €1,100, the workspace room is included. That is €6,840 with transport still to come, and it stays €410 under the ceiling. The venue deposit of €1,368 is due on the 19th.",
    "I checked the numbers again with Nina's hotel pick. If the group travels on Thursday morning we save €640 on flights, which more than pays for the second dinner. I'll prepare the deposit payment for your approval on the 18th.",
  ],
};
/** The rich words a room's member answers with (the fake T3 asks for them instead of its scripted line). */
export function showcaseRoomReply(name: string, userText: string): string {
  const key = Object.hasOwn(ROOM_REPLIES, name) ? name : "Atlas";
  const n = said.get(key) ?? 0;
  said.set(key, n + 1);
  const options = ROOM_REPLIES[key];
  if (/busy/i.test(userText)) return options[1];
  return options[n % options.length];
}

// ───────────────────────────── the room, made through the gateway ─────────────────────────────
type SeedFixture = {
  root: string;
  url: string;
  request(route: string, method?: string, body?: unknown): Promise<{ status: number; body: any }>;
};
/** Makes #offsite with Atlas, Nina and Finanças, still quiet (so Home has nothing from it); the shots write in it themselves. */
export async function seedShowcaseRoom(fixture: SeedFixture, log: (line: string) => void = () => {}) {
  const created = await fixture.request("/api/rooms", "POST", {
    name: "offsite",
    description: "The Lisbon offsite, 14 to 17 January",
    members: ["atlas", "nina", "financas"],
  });
  if (created.status >= 300) throw new Error(`Seeding the room failed: ${JSON.stringify(created.body)}`);
  const room = created.body.room;
  log(
    `Seeded #offsite (${room.id}). POST /api/rooms/${room.id}/messages with the word "busy" keeps its three members at work for 45 s.`,
  );
  return { roomId: room.id as string };
}
