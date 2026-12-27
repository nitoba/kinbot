// Scripted protocol fixtures, never an agent runner or a real T3 connection.
// Shapes follow runtime-cards.test.mts, bot-messages.test.mts and the installed
// T3 OrchestrationV2RuntimeRequest, ProviderApprovalDecision and
// SecretRequestAnswerInput contracts.
import { triggerRoutines } from "./fixture-routine-triggers.mts";
import { RICH_MESSAGES } from "./fixture-rich-content.mts";
import type { FixtureLink } from "./fixture-t3.mts"; // The Work board's linked machines
import { T3_MISSED_ERROR } from "../shared/routine-run-state.mts"; // T3's own words for a slot it passed over (#58)

// Loose shapes of the fake T3 records the fixtures build and mutate. Only the fields
// the fixtures read are named; the rest pass through as plain JSON.
export type FixtureModel = { instanceId: string; model: string };
export type FixtureSample = {
  slug: string;
  name: string;
  shape: string;
  color: string;
  primary: boolean;
  pinned?: boolean;
  section?: string;
  accessLevel?: string;
  model?: FixtureModel;
};
export type FixtureOption = { label: string; value?: string; description?: string };
export type FixtureQuestion = {
  id: string;
  question: string;
  header?: string;
  options: FixtureOption[];
  allowCustomAnswer?: boolean;
  multiSelect?: boolean;
  initialAnswer?: string;
};
export type FixtureApprovalOption = { decision: string; label: string; warning?: string };
export interface FixtureItem {
  id: string;
  threadId: string;
  ordinal: number;
  type: string;
  status: string;
  runId: string | null;
  startedAt: string;
  completedAt: string | null;
  updatedAt: string;
  title?: string | null;
  parentItemId?: string | null;
  text?: string;
  nodeId?: string | null;
  secretStatus?: string;
  questions?: FixtureQuestion[];
  options?: FixtureApprovalOption[];
  questionAnswer?: unknown;
  fields?: { name: string; label: string; placeholder?: string; secret?: boolean }[];
  [key: string]: unknown;
}
export type FixtureRequest = {
  id: string;
  nodeId?: string | null;
  providerTurnId?: null;
  nativeRequestRef?: null;
  kind: string;
  status: string;
  responseCapability: { type: string; providerSessionId?: string };
  createdAt: string;
  resolvedAt: string | null;
  decision?: string;
  answers?: Record<string, string | string[]>;
};
export interface FixtureThread {
  id: string;
  projectId: string;
  title: string;
  status: string;
  activeRunId: string | null;
  latestRunId: string | null;
  modelSelection: FixtureModel;
  runtimeMode: string;
  pendingRuntimeRequest: { id: string; kind: string; blocking: boolean } | null;
  latestVisibleMessage: null | { id: string; role: string; text: string; updatedAt: string };
  latestRunCompletedAt: string | null;
  latestUserMessageAt: string | null; // Null on a chat with no message, as T3 sends it
  lineage: {
    parentThreadId: string | null;
    relationshipToParent: string | null;
    rootThreadId: string;
    sideChat?: boolean;
  };
  archivedAt: string | null;
  settledOverride: string | null;
  settledAt: string | null;
  unsettledAt: string | null;
  snoozedUntil: string | null;
  autoSettleDisabledAt: string | null;
  lastVisitedAt: string;
  createdAt: string;
  updatedAt: string;
  activityRunStatus?: string | null;
  latestRunStartedAt?: string;
  tags?: string[];
  pinnedAt?: string | null; // Kinbot's chats
  worktreePath?: string | null;
  branch?: string | null;
  lastError?: string | null; // The Work board's worktree and failed cards
  pullRequests?: {
    host: string;
    repository: string;
    number: number;
    url: string;
    source: string;
    snapshot: { state: string; title: string };
    watch: null;
  }[];
}
export type FixtureRun = {
  id: string;
  userMessageId?: string;
  threadId?: string;
  ordinal: number;
  status: string;
  requestedAt: string;
  startedAt: string;
  completedAt: string | null;
  modelSelection: FixtureModel;
  /** Queued, and it doesn't go by itself: T3 holds the line after a stop. */
  queueHeld?: boolean;
};
export type FixtureProject = {
  id: string;
  title: string;
  workspaceRoot: string;
  defaultModelSelection: FixtureModel;
  createdAt: string;
  updatedAt: string;
  archivedAt?: string | null;
  faviconPath?: unknown;
  projectIcon?: unknown;
};
export type FixtureResponse = { error?: string; ok?: boolean; value?: unknown; tasks?: boolean };
/** A scripted scenario's runtime-request handlers, as the fake T3 server calls them. */
export interface FixtureInteractions {
  requests: Map<string, FixtureRequest[]>;
  inspect(): unknown;
  // Fixture control body and RPC payloads are untyped JSON from the client.
  armFailure(body: any): boolean;
  respond(tag: string, payload: any, context?: { publish?: () => void }): FixtureResponse | null;
  /** After a message lands in a thread (the avatars scenario answers drawing requests). */
  afterMessage?(thread: FixtureThread, text: string, publish: () => void): void;
  capabilities?: Record<string, boolean>;
}
type LandingEntry = {
  type: string;
  at: string;
  text?: string;
  requestId?: string;
  questions?: FixtureQuestion[];
  title?: string;
  childThreadId?: string;
  subagentId?: string;
};

export const DUMMY_SECRET = "fixture-dummy-only";
export const INITIAL_ANSWER = "  Proposed generic message\n\nKeep this second line  \n";
export const APPROVAL_OPTIONS: FixtureApprovalOption[] = [
  { decision: "accept", label: "Allow once" },
  { decision: "acceptForSession", label: "Allow for session", warning: "Synthetic session only" },
  { decision: "acceptAlways", label: "Always allow", warning: "Synthetic fixture only" },
  { decision: "decline", label: "Deny" },
  { decision: "cancel", label: "Cancel action" },
];
export const INTERACTION_IDS = {
  initial: "fixture-question-initial",
  multi: "fixture-question-multi",
  layout: "fixture-question-layout",
  approvals: APPROVAL_OPTIONS.map(({ decision }) => `fixture-approval-${decision}`),
  save: "fixture-secret-save",
  decline: "fixture-secret-decline",
  fields: "fixture-secret-fields",
};
// T3 Code 0.1.12: request_secret takes `fields`, several named values in one card.
export const SECRET_FIELDS = [
  { name: "email", label: "Email", placeholder: "Generic email", secret: false },
  { name: "password", label: "Password" },
];

export function validateScenario(scenario: string) {
  if (
    ![
      "basic",
      "interactions",
      "executor",
      "library",
      "landing",
      "latest-t3",
      "dictation",
      "avatars",
      "activity",
      "adopt",
      "release-notes",
      "whats-new",
      "rooms",
      "room-discussions",
      "work",
      "chats",
      "needs-you",
      "per-bot-access",
      "approval-rules",
      "all-chats",
      "home",
      "home-first-time",
      "routines",
      "routine-triggers",
      "spend",
      "mcp",
      "connectors",
      "bot-map",
      "conversation",
      "cut-answer",
      "helpers",
      "access",
      "never-silent",
      "providers",
      "accounts",
      "fresh-install",
      "update-undone",
      "health",
      "memory",
      "browser",
      "what-i-did",
      "skills",
      "context",
      "reserve",
      "memory-review",
      "share-photos",
      "questions",
      "generative-ui",
      "dashboard",
      "skill-offers",
      "hold-links-location",
      "showcase",
      "people",
      "fine-access",
      "app-receipt",
    ].includes(scenario)
  )
    throw new Error(
      "Scenario must be basic, interactions, executor, library, landing, latest-t3, avatars, activity, adopt, release-notes, whats-new, rooms, room-discussions, work, chats, needs-you, per-bot-access, approval-rules, all-chats, home, home-first-time, routines, spend, mcp, connectors, bot-map, conversation, helpers, access, never-silent, providers, accounts, fresh-install, update-undone, health, memory, browser, what-i-did, skills, context, memory-review, share-photos, generative-ui, dashboard, skill-offers, hold-links-location, showcase, people, fine-access or app-receipt.",
    ); // room-discussions, home, routines, connectors, bot-map, conversation, providers, fresh-install, update-undone, health, memory, browser, what-i-did
}

// A believable personal setup for product screenshots. Everything here is invented;
// no provider runs and nothing can be sent or answered.
export const LANDING_SAMPLES: FixtureSample[] = [
  { slug: "morning", name: "Morning", shape: "t3", color: "purple", primary: true },
  { slug: "money", name: "Money", shape: "clover", color: "pink", primary: false, pinned: true },
  { slug: "trips", name: "Trips", shape: "sparkle", color: "blue", primary: false, section: "personal" },
  { slug: "site", name: "Side project", shape: "hex", color: "purple", primary: false, section: "work" },
];
export const LANDING_SECTIONS = ["personal", "work"];
export const LANDING_USER = "Sam";

export function landingData(now = new Date()) {
  const at = (daysAgo: number, hour: number, minute = 0) => {
    const d = new Date(now);
    d.setDate(d.getDate() - daysAgo);
    d.setHours(hour, minute, 0, 0);
    return d.toISOString();
  };
  const transcripts: Record<string, LandingEntry[]> = {
    morning: [
      { type: "user_message", at: at(0, 8, 2), text: "What do I need to deal with today?" },
      {
        type: "assistant_message",
        at: at(0, 8, 2),
        text: "Two things.\n\n1. Your car insurance renews on Friday. The new quote is €412, up from €388 last year.\n2. The dentist moved you to Thursday at 4:30.\n\nThe rest of the week is clear.",
      },
      { type: "user_message", at: at(0, 8, 4), text: "Check this for me every morning." },
      {
        type: "assistant_message",
        at: at(0, 8, 4),
        text: "Done. I'll look at your calendar and inbox at 8:00 every day, and only message you when something needs you.",
      },
    ],
    money: [
      { type: "user_message", at: at(0, 7, 41), text: "Anything unusual this week?" },
      {
        type: "assistant_message",
        at: at(0, 7, 42),
        text: "One thing. A €49 charge from a streaming service you cancelled in September. Everything else matches last month.",
      },
      {
        type: "user_input_request",
        at: at(0, 7, 42),
        requestId: "landing-money-dispute",
        questions: [
          {
            id: "dispute",
            question: "Dispute the €49 charge?",
            allowCustomAnswer: false,
            options: [
              { label: "Yes, dispute it", value: "dispute" },
              { label: "Leave it", value: "leave" },
            ],
          },
        ],
      },
    ],
    trips: [
      {
        type: "user_message",
        at: at(1, 18, 10),
        text: "Find a hotel in Lisbon for the 14th to the 17th. Walkable, under €180 a night.",
      },
      {
        type: "assistant_message",
        at: at(1, 18, 16),
        text: "Booked Lisboa Pessoa, €164 a night, three minutes from Baixa-Chiado. The confirmation is in your email and in Library.",
      },
    ],
    site: [
      { type: "user_message", at: at(3, 14, 5), text: "The login page breaks on Safari. Can you fix it?" },
      {
        type: "subagent",
        at: at(3, 14, 6),
        title: "Safari regression check",
        childThreadId: "thread-site-child",
        subagentId: "safari-check",
      },
      {
        type: "assistant_message",
        at: at(3, 14, 31),
        text: "Found it. The form used a `:has()` selector that Safari 16 doesn't support. Fixed, tested on Safari 16 and 17, and opened PR #42.",
      },
    ],
    "site-child": [
      {
        type: "assistant_message",
        at: at(3, 14, 20),
        text: "Login renders and submits on Safari 16.6 and 17.2. No regressions on Chrome or Firefox.",
      },
    ],
  };
  const tasks = [
    {
      id: "landing-routine-morning",
      title: "Morning check",
      prompt: "Check my calendar and inbox. Tell me what needs me today.",
      enabled: true,
      schedule: { type: "fixed_time", timeOfDay: "08:00" },
      projectId: "project-morning",
      threadId: "thread-morning",
      nextRunAt: at(-1, 8),
      lastRunAt: at(0, 8),
      lastRunStatus: "completed",
      runCount: 23,
    },
    {
      id: "landing-routine-money",
      title: "Weekly recap",
      prompt: "Sum up what went out this week and flag anything unusual.",
      enabled: true,
      schedule: { type: "fixed_time", timeOfDay: "18:00", weekdays: [0] },
      projectId: "project-money",
      threadId: "thread-money",
      nextRunAt: at(-6, 18),
      lastRunAt: at(1, 18),
      lastRunStatus: "completed",
      runCount: 9,
    },
  ];
  return {
    samples: LANDING_SAMPLES,
    sections: LANDING_SECTIONS,
    userName: LANDING_USER,
    transcripts,
    tasks,
    unread: ["trips"],
    child: { parent: "site", title: "Safari regression check" },
  };
}

const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const onlyKeys = (value: unknown, keys: string[]) =>
  record(value) && Object.keys(value).every((key) => keys.includes(key));

export const FIXTURE_REPORTS = {
  launched:
    "From Sample feature: MERGED\n\nPR #12 merged as 0123abc into main.\n\n- Generic unit tests pass\n- `npm run check` passes\n- Synthetic screenshots attached for review\n\nNothing else is pending.",
  remote:
    "From Sample review. **Review done.** Two generic findings, both fixed.\n\n1. A synthetic edge case.\n2. A synthetic copy change.",
};

export function seedInteractions({
  threads,
  items,
  stamp,
}: {
  threads: FixtureThread[];
  items: Map<string, FixtureItem[]>;
  stamp: string;
}): FixtureInteractions {
  const requests = new Map<string, FixtureRequest[]>(threads.map(({ id }) => [id, []]));
  const targets = new Map<string, { item: FixtureItem; request?: FixtureRequest }>();
  let tick = 0;
  const now = () => new Date(Date.parse(stamp) + ++tick * 1000).toISOString();
  const append = (threadId: string, type: string, extra: Partial<FixtureItem> = {}) => {
    const ordinal = Math.max(0, ...items.get(threadId)!.map((item) => item.ordinal)) + 1;
    const at = now();
    const item: FixtureItem = {
      id: `${threadId}-interaction-${ordinal}`,
      threadId,
      ordinal,
      type,
      runId: null,
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      status: "completed",
      title: null,
      startedAt: at,
      completedAt: at,
      updatedAt: at,
      ...extra,
    };
    items.get(threadId)!.push(item);
    return item;
  };
  const message = (threadId: string, type: string, text: string, extra: Partial<FixtureItem> = {}) =>
    append(threadId, type, {
      messageId: `${threadId}-fixture-message-${items.get(threadId)!.length}`,
      text,
      ...(type === "user_message"
        ? { createdBy: "user", creationSource: "web", inputIntent: "turn_start", attachments: [] }
        : {}),
      ...extra,
    });
  for (let index = 1; index <= 12; index++)
    message(
      "thread-alpha",
      "assistant_message",
      `Generic history ${index}. This fixed paragraph gives the parent transcript a measurable scroll position.\n\nOnly disposable scripted data is present.`,
    );
  message(
    "thread-alpha",
    "assistant_message",
    "Exchange return anchor. Ask @Beta and @Gamma. Thread reference: t3-thread://v1/thread-beta.\n\nThese are paired synthetic messages, not live Bot delivery.",
  );
  const exchange = (sender: string, recipient: string, id: string, text: string) => {
    append(`thread-${sender.toLowerCase()}`, "dynamic_tool", {
      toolName: "t3-code.t3_thread_send",
      input: { threadId: `thread-${recipient.toLowerCase()}`, message: `From ${sender}: ${text}` },
      output: { threadId: `thread-${recipient.toLowerCase()}`, messageId: id },
    });
    message(`thread-${recipient.toLowerCase()}`, "user_message", `From ${sender}: ${text}`, {
      senderThreadId: `thread-${sender.toLowerCase()}`,
      messageId: id,
      createdBy: "agent",
      creationSource: "mcp",
    });
  };
  exchange("Alpha", "Beta", "fixture-alpha-beta", "Please review the generic sample.");
  exchange("Alpha", "Gamma", "fixture-alpha-gamma", "Please check the generic layout.");
  exchange("Beta", "Alpha", "fixture-beta-alpha", "The generic sample is ready.");
  // Threads that aren't Bots report back too: a launched coding thread here, and one on another machine.
  message("thread-alpha", "user_message", FIXTURE_REPORTS.launched, {
    senderThreadId: "mcp:launch:fixture-report",
    createdBy: "agent",
    creationSource: "mcp",
  });
  message("thread-alpha", "user_message", FIXTURE_REPORTS.remote, {
    linkedSender: { environmentId: "fixture-laptop", threadId: "mcp:launch:fixture-remote", title: "Sample review" },
    createdBy: "agent",
    creationSource: "mcp",
  });

  const addRequest = (
    id: string,
    type: string,
    extra: Partial<FixtureItem>,
    status = "pending",
    threadId = "thread-alpha",
    decision?: string,
  ) => {
    const item = append(threadId, type, {
      id: `${id}-item`,
      requestId: id,
      nodeId: `node-${id}`,
      status:
        status === "pending"
          ? "waiting"
          : status === "cancelled" || decision === "decline" || decision === "cancel"
            ? "cancelled"
            : "completed",
      ...(status === "pending" ? { completedAt: null } : {}),
      ...extra,
    });
    const request: FixtureRequest = {
      id,
      nodeId: item.nodeId,
      providerTurnId: null,
      nativeRequestRef: null,
      kind: type === "user_input_request" ? "user_input" : "command",
      status,
      responseCapability: { type: "live", providerSessionId: "fixture-session" },
      createdAt: item.startedAt,
      resolvedAt: status === "pending" ? null : item.completedAt,
      ...(decision ? { decision } : {}),
    };
    requests.get(threadId)!.push(request);
    targets.set(id, { item, request });
  };
  const initialQuestion: FixtureQuestion = {
    id: "draft",
    header: "Generic draft",
    question: "Review the proposed generic message",
    options: [],
    allowCustomAnswer: true,
    initialAnswer: INITIAL_ANSWER,
  };
  addRequest(INTERACTION_IDS.initial, "user_input_request", { questions: [initialQuestion] });
  addRequest(INTERACTION_IDS.multi, "user_input_request", {
    questions: [
      {
        id: "choices",
        header: "Generic choices",
        question: "Which generic samples should be checked?",
        multiSelect: true,
        allowCustomAnswer: false,
        options: [
          { label: "First sample", description: "Generic first sample", value: "first-id" },
          { label: "Second sample", description: "Generic second sample", value: "second-id" },
        ],
      },
      { ...initialQuestion, id: "detail", question: "Review the generic detail" },
    ],
  });
  // Asynchronous questions resume the provider through a synthetic message.
  // The real transcript must fold that message into its answered question.
  targets.get(INTERACTION_IDS.multi)!.request!.responseCapability = { type: "message" };
  for (const id of INTERACTION_IDS.approvals)
    addRequest(id, "approval_request", {
      requestKind: "command",
      title: `Generic approval: ${id.slice("fixture-approval-".length)}`,
      reason: "Synthetic decision only. No command executes and no permission is granted.",
      prompt: "Review the generic sample",
      options: structuredClone(APPROVAL_OPTIONS),
    });
  for (const [status, decision] of [["resolved", "accept"], ["resolved", "decline"], ["expired"], ["cancelled"]]) {
    const suffix = decision ?? status;
    addRequest(
      `fixture-terminal-approval-${suffix}`,
      "approval_request",
      { requestKind: "command", title: `Generic ${suffix} approval`, options: structuredClone(APPROVAL_OPTIONS) },
      status,
      "thread-beta",
      decision,
    );
  }
  for (const status of ["resolved", "expired", "cancelled"])
    addRequest(
      `fixture-terminal-question-${status}`,
      "user_input_request",
      { questions: [{ ...initialQuestion, question: `Generic ${status} question` }] },
      status,
      "thread-beta",
    );
  const addSecret = (id: string, status = "pending", threadId = "thread-alpha", extra: Partial<FixtureItem> = {}) => {
    const item = append(threadId, "secret_request", {
      id,
      ...extra,
      label: `Generic secret: ${id.slice("fixture-secret-".length)}`,
      reason: "Synthetic only. Use DUMMY_SECRET from scripts/fixture-scenarios.mts. No value is stored or delivered.",
      placeholder: "Fixed dummy fixture value only",
      secretStatus: status,
      status: status === "pending" ? "waiting" : status === "cancelled" ? "cancelled" : "completed",
      ...(status === "pending" ? { completedAt: null } : {}),
    });
    targets.set(id, { item });
  };
  addSecret(INTERACTION_IDS.save);
  addSecret(INTERACTION_IDS.decline);
  addSecret(INTERACTION_IDS.fields, "pending", "thread-alpha", { fields: structuredClone(SECRET_FIELDS) });
  for (const status of ["saved", "declined", "cancelled"])
    addSecret(`fixture-secret-${status}`, status, "thread-gamma");
  for (let index = 1; index <= 12; index++)
    message(
      "thread-alpha",
      "assistant_message",
      `Generic continuation ${index}. Return to the exchange anchor above to check exact parent scroll restoration.\n\nNo provider or real T3 runs in this scenario.`,
    );
  addRequest(INTERACTION_IDS.layout, "user_input_request", {
    questions: [
      {
        id: "layout",
        question: "Which layout do you prefer?",
        allowCustomAnswer: false,
        options: [
          { label: "Compact", value: "compact" },
          { label: "Spacious", value: "spacious" },
        ],
      },
    ],
  });
  targets.get(INTERACTION_IDS.layout)!.request!.responseCapability = { type: "message" };

  // Dedicated populated comparison lane; original Alpha acceptance specimens stay unchanged.
  message("thread-gamma", "user_message", "Please compare these disposable UI specimens.", { id: "fixture-rich-user" });
  for (const [name, text] of RICH_MESSAGES)
    message("thread-gamma", "assistant_message", text, {
      id: `fixture-rich-${name}`,
      runId: "fixture-rich-request-id",
    });
  const layout: FixtureQuestion = {
    id: "layout",
    question: "Pick a layout",
    allowCustomAnswer: true,
    options: [
      { label: "Compact", value: "compact" },
      { label: "Spacious", value: "spacious" },
    ],
  };
  addRequest("fixture-rich-choice", "user_input_request", { questions: [layout] }, "pending", "thread-gamma");
  targets.get("fixture-rich-choice")!.request!.responseCapability = { type: "message" };
  addRequest(
    "fixture-rich-custom",
    "user_input_request",
    { questions: [{ ...layout, question: "Choose format" }] },
    "pending",
    "thread-gamma",
  );
  targets.get("fixture-rich-custom")!.request!.responseCapability = { type: "message" };
  addRequest(
    "fixture-rich-review",
    "user_input_request",
    {
      questions: [
        layout,
        {
          id: "sections",
          question: "Pick sections",
          multiSelect: true,
          allowCustomAnswer: false,
          options: [
            { label: "Summary", value: "summary" },
            { label: "Code sample", value: "code" },
          ],
        },
      ],
      questionAnswer: {
        requestId: "fixture-rich-review",
        answers: { layout: "compact", sections: ["summary", "code"] },
      },
    },
    "resolved",
    "thread-gamma",
  );
  targets.get("fixture-rich-review")!.request!.answers = { layout: "compact", sections: ["summary", "code"] };

  const counters = new Map(
    [...targets].map(([id]) => [id, { attempts: 0, accepted: 0, failed: 0, rejected: 0, failOnce: false }]),
  );
  const statusOf = ({ item, request }: { item: FixtureItem; request?: FixtureRequest }) =>
    request?.status ?? item.secretStatus;
  const updateShell = () => {
    for (const thread of threads) {
      const pending = requests.get(thread.id)!.find((request) => request.status === "pending");
      thread.pendingRuntimeRequest = pending ? { id: pending.id, kind: pending.kind, blocking: true } : null;
    }
  };
  updateShell();
  const validAnswers = (questions: FixtureQuestion[], answers: Record<string, unknown>) =>
    onlyKeys(
      answers,
      questions.map(({ id }) => id),
    ) &&
    Object.keys(answers).length === questions.length &&
    questions.every((question) => {
      const answer = answers[question.id];
      const values = question.options.map((option) => option.value ?? option.label);
      const text = (value: unknown) =>
        typeof value === "string" &&
        value.length > 0 &&
        value.length <= 4096 &&
        (question.allowCustomAnswer !== false || values.includes(value));
      return question.multiSelect
        ? typeof answer === "string"
          ? question.allowCustomAnswer !== false && text(answer)
          : Array.isArray(answer) && answer.length > 0 && new Set(answer).size === answer.length && answer.every(text)
        : text(answer);
    });

  return {
    requests,
    inspect() {
      return {
        fixtureOnly: true,
        scenario: "interactions",
        liveDelivery: false,
        targets: [...targets].map(([id, target]) => ({
          id,
          threadId: target.item.threadId,
          kind: target.item.type,
          status: statusOf(target),
          ...counters.get(id),
          ...(target.request?.decision ? { decision: target.request.decision } : {}),
          ...(target.request?.answers
            ? {
                answerFields: Object.entries(target.request.answers).map(([id, value]) => ({
                  id,
                  type: Array.isArray(value) ? "array" : "string",
                })),
              }
            : {}),
        })),
      };
    },
    armFailure(body: any) {
      if (!onlyKeys(body, ["targetId"]) || typeof body.targetId !== "string") return false;
      const target = targets.get(body.targetId);
      if (!target || statusOf(target) !== "pending") return false;
      counters.get(body.targetId)!.failOnce = true;
      return true;
    },
    // Returns null for RPCs outside this deliberately narrow scenario.
    respond(tag: string, payload: any): FixtureResponse | null {
      const secret = tag === "secrets.answerRequest";
      const dismiss = tag === "orchestration.dispatchCommand" && payload?.type === "thread.user-input.dismiss";
      if (
        !secret &&
        !dismiss &&
        !(tag === "orchestration.dispatchCommand" && payload?.type === "runtime-request.respond")
      )
        return null;
      const target = targets.get(secret ? payload?.turnItemId : payload?.requestId);
      if (!target || target.item.threadId !== payload?.threadId || secret !== (target.item.type === "secret_request"))
        return { error: "Unknown fixture interaction target." };
      const count = counters.get(secret ? payload.turnItemId : payload.requestId)!;
      count.attempts++;
      const reject = (error: string) => {
        count.rejected++;
        return { error };
      };
      if (statusOf(target) !== "pending") return reject("Fixture interaction already answered or terminal.");
      if (secret) {
        // As T3 Code: a card with fields takes `values` for exactly those names, one without takes `secret`.
        const names = target.item.fields?.map(({ name }) => name);
        const save = payload.answer?.type === "save";
        if (save && "values" in payload.answer !== (names !== undefined))
          return reject("This request asks for different values. Update the app and try again.");
        if (
          !onlyKeys(payload, ["threadId", "turnItemId", "answer"]) ||
          !(
            (onlyKeys(payload.answer, ["type"]) && payload.answer.type === "decline") ||
            (save &&
              names === undefined &&
              onlyKeys(payload.answer, ["type", "secret"]) &&
              payload.answer.secret === DUMMY_SECRET) ||
            (save &&
              names !== undefined &&
              onlyKeys(payload.answer, ["type", "values"]) &&
              onlyKeys(payload.answer.values, names) &&
              names.every((name) => payload.answer.values[name] === DUMMY_SECRET))
          )
        ) {
          return reject("Fixture secret response rejected. Use only the fixed dummy fixture value or decline.");
        }
      } else {
        if (typeof payload.commandId !== "string" || !payload.commandId.length)
          return reject("Fixture response requires a commandId.");
        if (dismiss) {
          if (
            !onlyKeys(payload, ["commandId", "type", "threadId", "requestId"]) ||
            target.request!.kind !== "user_input" ||
            target.request!.responseCapability.type !== "message"
          )
            return reject("This fixture question needs an answer.");
        } else if (target.request!.kind === "user_input") {
          if (
            !onlyKeys(payload, ["commandId", "type", "threadId", "requestId", "answers"]) ||
            !validAnswers(target.item.questions!, payload.answers)
          )
            return reject("Fixture question requires complete valid answers.");
        } else if (
          !onlyKeys(payload, ["commandId", "type", "threadId", "requestId", "decision"]) ||
          !target.item.options!.some(({ decision }) => decision === payload.decision)
        )
          return reject("Unsupported fixture approval decision.");
      }
      if (count.failOnce) {
        count.failOnce = false;
        count.failed++;
        return { error: "Synthetic fixture response failed once. Try again." };
      }
      // Never retain, echo, log, hash or write the submitted secret value.
      const at = now();
      // T3 resolves the request for every decision, while decline/cancel mark
      // the associated action item cancelled (dispatchRuntimeRequestRespond).
      target.item.status =
        dismiss || (!secret && ["decline", "cancel"].includes(payload.decision)) ? "cancelled" : "completed";
      target.item.completedAt = at;
      target.item.updatedAt = at;
      if (secret) target.item.secretStatus = payload.answer.type === "save" ? "saved" : "declined";
      else {
        target.request!.status = "resolved";
        target.request!.resolvedAt = at;
        if (dismiss) target.request!.decision = "cancel";
        else if (target.request!.kind === "user_input") {
          target.request!.answers = structuredClone(payload.answers);
          target.item.questionAnswer = {
            requestId: target.request!.id,
            answers: structuredClone(payload.answers),
            attachmentsByQuestionId: {},
            questionTextById: Object.fromEntries(target.item.questions!.map(({ id, question }) => [id, question])),
          };
          if (target.request!.responseCapability.type === "message") {
            const text = target.item
              .questions!.map(({ id, question }) => {
                const answer = payload.answers[id];
                return `${question}\n${Array.isArray(answer) ? answer.join(", ") : answer}`;
              })
              .join("\n\n");
            message(target.item.threadId, "user_message", text, {
              messageId: `async-answer:${target.request!.id}`,
              creationSource: "server",
            });
          }
        } else target.request!.decision = payload.decision;
      }
      count.accepted++;
      updateShell();
      return { ok: true };
    },
  };
}

// Shapes added in T3 Code 0.1.6–0.1.10, so the app can be checked without a real T3:
// a child waiting on an approval, a Stop the agent ignored, one-time and policy-blocked
// routines, a Bot whose project was archived in T3 Code, and a secret card with a sign-in page.
// Synthetic data only.
export const LATEST_T3_IDS = {
  childApproval: "fixture-child-approval",
  stuckRun: "fixture-run-stuck",
  once: "fixture-routine-once",
  blocked: "fixture-routine-blocked",
  signInSecret: "fixture-secret-signin",
};
export function seedLatestT3({
  threads,
  items,
  runs,
  projects,
  model,
  stamp,
}: {
  threads: FixtureThread[];
  items: Map<string, FixtureItem[]>;
  runs: Map<string, FixtureRun[]>;
  projects: FixtureProject[];
  model: FixtureModel;
  stamp: string;
}) {
  const requests = new Map<string, FixtureRequest[]>(threads.map(({ id }) => [id, []]));
  const ordinal = (threadId: string) => Math.max(0, ...items.get(threadId)!.map((item) => item.ordinal)) + 1;
  const base = (threadId: string, type: string, extra: Partial<FixtureItem>): FixtureItem => ({
    id: `${threadId}-latest-${ordinal(threadId)}`,
    threadId,
    ordinal: ordinal(threadId),
    type,
    runId: null,
    status: "completed",
    title: null,
    startedAt: stamp,
    completedAt: stamp,
    updatedAt: stamp,
    parentItemId: null,
    ...extra,
  });
  projects.find((p) => p.id === "project-gamma")!.archivedAt = stamp;

  const child = threads.find((t) => t.id === "thread-alpha-child")!;
  const approval = base(child.id, "approval_request", {
    requestId: LATEST_T3_IDS.childApproval,
    requestKind: "command",
    status: "waiting",
    completedAt: null,
    title: "Delete the generic build folder",
    reason: "Synthetic decision only. No command executes.",
    prompt: "rm -rf ./generic-build",
    options: [
      { decision: "accept", label: "Allow once" },
      { decision: "decline", label: "Deny" },
    ],
  });
  items.get(child.id)!.push(approval);
  const request: FixtureRequest = {
    id: LATEST_T3_IDS.childApproval,
    kind: "command",
    status: "pending",
    responseCapability: { type: "live", providerSessionId: "fixture-session" },
    createdAt: stamp,
    resolvedAt: null,
  };
  requests.get(child.id)!.push(request);
  child.pendingRuntimeRequest = { id: request.id, kind: "command", blocking: true };

  const beta = threads.find((t) => t.id === "thread-beta")!;
  const run: FixtureRun = {
    id: LATEST_T3_IDS.stuckRun,
    ordinal: 1,
    status: "running",
    requestedAt: stamp,
    startedAt: stamp,
    completedAt: null,
    modelSelection: model,
  };
  runs.get(beta.id)!.push(run);
  Object.assign(beta, {
    status: "running",
    activityRunStatus: "running",
    activeRunId: run.id,
    latestRunId: run.id,
    latestRunStartedAt: stamp,
  });
  items
    .get(beta.id)!
    .push(base(beta.id, "run_interrupt_request", { runId: run.id, message: "Stop", unresponsiveAt: stamp }));

  const task = (
    id: string,
    title: string,
    schedule: { type: string; runAt?: string; timeOfDay?: string; weekdays?: number[] },
    extra: { enabled?: boolean; blockedByPolicy?: string } = {},
  ) => ({
    id,
    title,
    prompt: `Generic routine: ${title}`,
    enabled: false,
    schedule,
    projectId: "project-alpha",
    threadId: "thread-alpha",
    threadMode: "continue",
    workspaceStrategy: { type: "root" },
    modelSelection: model,
    runtimeMode: "auto",
    interactionMode: "default",
    nextRunAt: null,
    lastRunAt: null,
    lastRunStatus: null,
    lastRunError: null,
    runCount: 0,
    ...extra,
  });
  const tasks = [
    task(LATEST_T3_IDS.once, "Send the generic reminder once", { type: "once", runAt: "2026-12-01T08:30:00.000Z" }),
    task(
      LATEST_T3_IDS.blocked,
      "Generic weekday check",
      { type: "fixed_time", timeOfDay: "09:00", weekdays: [1, 2, 3, 4, 5] },
      { enabled: true, blockedByPolicy: "Scheduled tasks are turned off by Example Org." },
    ),
  ];
  // PR chips in every state. Snapshots are stale on purpose; pullRequests.detail is the truth.
  // #2, #10 and #11 finished before load (no chip); #24 merges after its first read (flips on focus).
  const alpha = threads.find((t) => t.id === "thread-alpha")!;
  const prs = (
    [
      [2, "merged", false, [], "open"],
      [10, "merged", false, [], "merged"],
      [11, "closed", false, [], "open"],
      [21, "open", false, ["success", "success"], "open"],
      [22, "open", true, ["pending"], "open"],
      [23, "open", false, ["success", "failure"], "open"],
      [24, "open", false, ["pending", "success"], "open"],
    ] as [number, string, boolean, string[], string][]
  ).map(([number, state, isDraft, checks, stale]) => ({ number, state, isDraft, checks, stale, reads: 0 }));
  alpha.pullRequests = prs.map(({ number, stale }) => ({
    host: "github.com",
    repository: "example/generic",
    number,
    url: `https://github.com/example/generic/pull/${number}`,
    source: "manual",
    snapshot: { state: stale, title: `Generic change ${number}` },
    watch: null,
  }));
  // T3 0.1.8 nightlies: a run can start a fresh session in the same thread.
  items.get(alpha.id)!.push(
    base(alpha.id, "user_message", {
      messageId: "fixture-fresh-routine-run",
      text: tasks[0].prompt,
      scheduledTaskId: tasks[0].id,
      freshContext: true,
      createdBy: "user",
      creationSource: "web",
      attachments: [],
    }),
  );
  // T3 0.1.10 nightlies: request_secret takes the sign-in page as `url`, a field on the card's item.
  items.get(alpha.id)!.push(
    base(alpha.id, "secret_request", {
      id: LATEST_T3_IDS.signInSecret,
      label: "Generic access token",
      status: "waiting",
      completedAt: null,
      reason: "Synthetic only. Create a token on the sign-in page, then paste it here.",
      url: "https://example.com/settings/tokens",
      secretStatus: "pending",
    }),
  );
  // T3 0.1.5+: provider turns carry token usage (0.1.7+ also names the models). Synthetic counts only.
  // They finished an hour ago, so a usage-stats preview (the last day) counts them.
  const recent = new Date(Date.now() - 60 * 60 * 1000).toISOString();
  const turn = (id: string, runAttemptId: string, usage: Record<string, unknown>) => ({
    id,
    providerThreadId: `${id}-provider`,
    nodeId: `${id}-node`,
    runAttemptId,
    nativeTurnRef: null,
    ordinal: 1,
    status: "completed",
    startedAt: recent,
    completedAt: recent,
    turnTokenUsage: { usageScope: "main_agent", usageStatus: "complete", hasSubagents: false, ...usage },
  });
  const usage = new Map<string, { providerTurns: unknown[]; attempts: unknown[] }>([
    [
      alpha.id,
      {
        attempts: [],
        providerTurns: [
          turn("fixture-turn-1", "fixture-attempt-x", {
            inputTokens: 12000,
            outputTokens: 800,
            cachedInputTokens: 9000,
            cacheCreationTokens: 500,
            models: ["fixture-opus"],
          }),
          turn("fixture-turn-2", "fixture-attempt-x", {
            inputTokens: 3000,
            outputTokens: 200,
            cachedInputTokens: 2500,
            cacheCreationTokens: 0,
            models: ["fixture-opus"],
          }),
        ],
      },
    ],
    // A Bot's child thread counts too.
    [
      child.id,
      {
        attempts: [],
        providerTurns: [
          turn("fixture-turn-3", "fixture-attempt-y", { inputTokens: 400, outputTokens: 40, models: ["fixture-opus"] }),
        ],
      },
    ],
    // Without reported models (T3 0.1.5–0.1.6), the run's selected model is used.
    [
      beta.id,
      {
        attempts: [{ id: "fixture-attempt-beta", runId: run.id }],
        providerTurns: [turn("fixture-turn-4", "fixture-attempt-beta", { inputTokens: 500, outputTokens: 50 })],
      },
    ],
  ]);
  for (const thread of [alpha, child, beta]) thread.updatedAt = recent;
  const calls: Record<string, unknown>[] = [];
  return {
    requests,
    tasks,
    usage,
    serverVersion: "0.1.8-nightly.20261106.4275",
    // Settings › Usage: the provider's limit windows, and T3's usage summary per transcript root (synthetic).
    usageLimits: {
      checkedAt: recent,
      windows: [
        {
          id: "five-hour",
          label: "Session",
          usedPercent: 34,
          resetsAt: new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString(),
        },
        {
          id: "weekly",
          label: "Weekly",
          usedPercent: 86,
          resetsAt: new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toISOString(),
        },
      ],
      resetCredits: { availableCount: 1 },
      externalUsage: { url: "https://example.com/usage" },
    },
    usageSummary: {
      contractVersion: 6,
      buckets: [
        {
          provider: "claudeAgent",
          sourcePath: "~/.claude/projects/-fixture-alpha",
          totals: {
            uncachedInputTokens: 90000,
            cachedInputTokens: 1200000,
            cacheCreationTokens: 40000,
            outputTokens: 30000,
          },
          costUsd: 4.2,
          unpricedRecords: 0,
        },
        {
          provider: "claudeAgent",
          sourcePath: "~/.claude-work/projects/-fixture-beta",
          totals: { uncachedInputTokens: 20000, cachedInputTokens: 300000, cacheCreationTokens: 0, outputTokens: 8000 },
          costUsd: 1.1,
          unpricedRecords: 2,
        },
        {
          provider: "codex",
          sourcePath: "/elsewhere/fixture-user/.codex/sessions/2026",
          totals: { uncachedInputTokens: 5000, cachedInputTokens: 0, cacheCreationTokens: 0, outputTokens: 1000 },
          costUsd: 0.05,
          unpricedRecords: 0,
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
      modelId: "fixture/speech",
      model: "Fixture speech (no model)",
      size: 0,
      supportsStreaming: false,
      supportsTranslation: false,
      languages: ["en", "es"],
      supportsLanguageDetection: false,
      acceleration: "auto",
      modelUnloadTimeout: "min_5",
      gpuDevices: [],
    },
    transcribe: fixtureTranscribe,
    inspect: () => ({
      fixtureOnly: true,
      scenario: "latest-t3",
      liveDelivery: false,
      request: request.status,
      decision: request.decision ?? null,
      run: run.status,
      gammaArchived: !!projects.find((p) => p.id === "project-gamma")!.archivedAt,
      tasks: tasks.map(({ id, enabled, threadMode }) => ({ id, enabled, threadMode })),
      calls,
    }),
    armFailure: () => false,
    respond(tag: string, payload: any): FixtureResponse | null {
      if (
        tag === "orchestration.dispatchCommand" &&
        payload?.type === "runtime-request.respond" &&
        payload.requestId === request.id
      ) {
        if (payload.threadId !== child.id) return { error: "This approval belongs to the child thread." };
        if (request.status !== "pending") return { error: "Fixture approval already answered." };
        Object.assign(request, {
          status: "resolved",
          decision: payload.decision,
          resolvedAt: new Date().toISOString(),
        });
        Object.assign(approval, {
          status: payload.decision === "decline" ? "cancelled" : "completed",
          completedAt: request.resolvedAt,
          updatedAt: request.resolvedAt,
        });
        child.pendingRuntimeRequest = null;
        calls.push({ tag, threadId: payload.threadId, decision: payload.decision });
        return { ok: true };
      }
      if (tag === "server.getUsageSummary") {
        calls.push({ tag, sinceDay: payload?.sinceDay, untilDay: payload?.untilDay });
        return { ok: true, value: this.usageSummary };
      }
      if (tag === "orchestration.forceStopThread") {
        if (payload?.threadId !== beta.id || payload.runId !== run.id)
          return { error: "Fixture force stop needs the stuck run." };
        const at = new Date().toISOString();
        Object.assign(run, { status: "interrupted", completedAt: at });
        Object.assign(beta, { status: "interrupted", activityRunStatus: null, activeRunId: null, updatedAt: at });
        items
          .get(beta.id)!
          .push(base(beta.id, "run_interrupt_result", { runId: run.id, scopeId: "fixture", files: [] }));
        calls.push({ tag, threadId: payload.threadId, runId: payload.runId });
        return { ok: true, value: { outcome: "killed", sharedWithThreadIds: [] } };
      }
      if (tag === "pullRequests.detail" || tag === "pullRequests.checks") {
        const pr = prs.find((p) => p.number === payload?.number && payload.repository === "example/generic");
        if (!pr) return { error: "Unknown fixture pull request." };
        if (tag === "pullRequests.checks")
          return { value: { checks: pr.checks.map((status, i) => ({ name: `generic-check-${i + 1}`, status })) } };
        if (pr.number === 24 && pr.reads++ > 0) pr.state = "merged";
        return {
          value: { number: pr.number, title: `Generic change ${pr.number}`, state: pr.state, isDraft: pr.isDraft },
        };
      }
      if (tag === "scheduledTasks.upsert") {
        const found = tasks.find((t) => t.id === payload?.id);
        if (!found || payload.requireExisting !== true) return { error: "Fixture routines can only be edited." };
        if (
          payload.threadMode !== undefined &&
          !["new_thread", "continue", "fresh_session"].includes(payload.threadMode)
        )
          return { error: "Unknown thread mode." };
        // Like T3: an omitted mode keeps the stored one.
        Object.assign(found, {
          title: payload.title,
          prompt: payload.prompt,
          enabled: payload.enabled,
          schedule: payload.schedule,
          threadMode: payload.threadMode ?? found.threadMode,
        });
        calls.push({ tag, id: found.id, threadMode: payload.threadMode ?? null });
        return { ok: true, value: { task: found }, tasks: true };
      }
      if (tag === "scheduledTasks.setEnabled") {
        const found = tasks.find((t) => t.id === payload?.id);
        if (!found || typeof payload.enabled !== "boolean") return { error: "Unknown fixture routine." };
        found.enabled = payload.enabled;
        calls.push({ tag, id: found.id, enabled: found.enabled });
        return { ok: true, value: { task: found }, tasks: true };
      }
      return null;
    },
  };
}

// Many object avatars (the sidebar's live cost, the editor's shared objects) and drawings. A drawing is
// an empty, archived "Avatar drawing job" thread with one hidden side chat per option; each side chat
// titled "Avatar drawing: …" answers with a scripted definition. No model draws anything.
const definition = (id: string, name: string, path: string) => ({
  version: 1,
  id,
  name,
  body: { path },
  eyes: { x: 50, y: 50, spacing: 15, scale: 1 },
});
export const AVATAR_OWN = [
  definition(
    "fixture-bean",
    "Bean",
    "M32 12 C56 6 86 16 88 42 C90 68 72 90 48 90 C24 90 10 72 12 50 C14 30 18 16 32 12 Z",
  ),
  definition(
    "fixture-pebble",
    "Pebble",
    "M50 14 C74 14 90 30 90 54 C90 76 74 88 50 88 C26 88 10 76 10 54 C10 30 26 14 50 14 Z",
  ),
];
export const AVATAR_DRAWN = definition(
  "fixture-acorn",
  "Acorn",
  "M50 10 C72 10 88 22 88 38 L82 42 C84 68 70 90 50 90 C30 90 16 68 18 42 L12 38 C12 22 28 10 50 10 Z",
);
export const AVATAR_SAMPLES = [
  { slug: "alpha", name: "Alpha", shape: "sphere", color: "teal", primary: true, pinned: true },
  ...["cat", "ghost", "rocket", "mug", "cloud", "book", "bunny", "lightbulb", "sprout", "controller"].map(
    (id, index) => ({
      slug: id,
      name: id[0].toUpperCase() + id.slice(1),
      shape: `object:${id}`,
      primary: false,
      pinned: true,
      color: ["orange", "purple", "blue", "pink", "green", "red", "yellow", "teal", "green", "violet"][index],
    }),
  ),
  ...AVATAR_OWN.map((own, index) => ({
    slug: own.id.slice("fixture-".length),
    name: own.name,
    shape: `object:${own.id}`,
    avatarDefinition: own,
    color: ["brown", "gray"][index],
    primary: false,
    pinned: true,
  })),
  // Custom colours at the edges: near-black, near-white and very saturated, on a shape and an object.
  { slug: "ink", name: "Ink", shape: "ball", color: "#15131c", primary: false, pinned: true },
  { slug: "paper", name: "Paper", shape: "squircle", color: "#fbf9f2", primary: false, pinned: true },
  { slug: "neon", name: "Neon", shape: "star", color: "#39ff14", primary: false, pinned: true },
  { slug: "plum", name: "Plum", shape: "object:ghost", color: "#5b2a86", primary: false, pinned: true },
];
export const AVATAR_DRAWING_TITLE = "Avatar drawing: ";
export const AVATAR_DRAWING_JOB = "Avatar drawing job";
/** What the avatars scenario says it offers, so the editor's automatic drawing model has a fast pick. */
export const AVATAR_PROVIDERS = [
  {
    instanceId: "codex",
    driver: "codex",
    displayName: "Codex",
    enabled: true,
    status: "ready",
    models: [
      {
        slug: "gpt-6-luna",
        name: "GPT-6-Luna",
        capabilities: {
          optionDescriptors: [
            {
              id: "reasoningEffort",
              label: "Reasoning",
              type: "select",
              currentValue: "medium",
              options: [
                { id: "low", label: "Low" },
                { id: "medium", label: "Medium" },
              ],
            },
            {
              id: "serviceTier",
              label: "Speed",
              type: "select",
              currentValue: "default",
              options: [
                { id: "default", label: "Standard" },
                { id: "priority", label: "Fast" },
              ],
            },
          ],
        },
      },
    ],
  },
];

export function seedAvatars({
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
  const calls: Record<string, unknown>[] = [];
  const finish = (thread: FixtureThread, text: string, publish: () => void) => {
    const now = new Date().toISOString();
    const run = runs.get(thread.id)?.find((candidate) => candidate.status === "running");
    if (!run || !thread.title.startsWith(AVATAR_DRAWING_TITLE)) return;
    const entries = items.get(thread.id)!;
    entries.push({
      id: `${thread.id}-${entries.length + 1}`,
      threadId: thread.id,
      ordinal: entries.length + 1,
      type: "assistant_message",
      messageId: `${thread.id}-reply-${entries.length + 1}`,
      runId: run.id,
      status: "completed",
      title: null,
      text,
      startedAt: now,
      completedAt: now,
      updatedAt: now,
      parentItemId: null,
    });
    Object.assign(run, { status: "completed", completedAt: now });
    Object.assign(thread, {
      status: "completed",
      activityRunStatus: null,
      activeRunId: null,
      latestRunCompletedAt: now,
      updatedAt: now,
    });
    publish();
  };
  return {
    requests: new Map<string, FixtureRequest[]>(threads.map(({ id }) => [id, []])),
    capabilities: { sideChats: true, threadForceStop: true },
    inspect: () => ({ fixtureOnly: true, scenario: "avatars", liveDelivery: false, calls }),
    armFailure: () => false,
    respond(tag: string, payload: any, { publish }: { publish?: () => void } = {}): FixtureResponse | null {
      // A drawing's empty job: a thread in the Bot's project, archived at once.
      if (tag === "orchestration.dispatchCommand" && payload?.type === "thread.create") {
        if (payload.title !== AVATAR_DRAWING_JOB) return { error: "Fixture creates only avatar drawing jobs." };
        const now = new Date().toISOString();
        threads.push({
          ...threads[0],
          id: payload.threadId,
          projectId: payload.projectId,
          title: payload.title,
          modelSelection: payload.modelSelection,
          runtimeMode: payload.runtimeMode,
          status: "idle",
          activityRunStatus: null,
          activeRunId: null,
          latestRunId: null,
          latestRunCompletedAt: null,
          latestVisibleMessage: null,
          lastVisitedAt: now,
          createdAt: now,
          updatedAt: now,
          lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: payload.threadId },
        });
        items.set(payload.threadId, []);
        runs.set(payload.threadId, []);
        calls.push({ type: "thread.create", title: payload.title, modelSelection: payload.modelSelection });
        return { value: { sequence: 0 } };
      }
      // "refused" turns down option 2's message, as a T3 that rejects one dispatch would.
      if (
        tag === "orchestration.dispatchCommand" &&
        payload?.type === "message.dispatch" &&
        /option 2 of/.test(payload.text ?? "") &&
        /refused/i.test(threads.find((thread) => thread.id === payload.threadId)?.title ?? "")
      )
        return { error: "Fixture refused this drawing option." };
      if (tag === "orchestration.dispatchCommand" && payload?.type === "thread.archive") {
        const job = threads.find((thread) => thread.id === payload.threadId && thread.title === AVATAR_DRAWING_JOB);
        if (!job) return null;
        job.archivedAt = new Date().toISOString();
        calls.push({ type: "thread.archive" });
        return { value: { sequence: 0 } };
      }
      if (tag === "orchestration.dispatchCommand" && payload?.type === "thread.fork") {
        const source = threads.find((thread) => thread.id === payload.sourceThreadId);
        if (!source || !payload.sideChat) return { error: "Fixture forks are side chats of a known thread." };
        const now = new Date().toISOString();
        // A side chat starts from its source's history; a drawing job has none.
        threads.push({
          ...source,
          archivedAt: null,
          id: payload.targetThreadId,
          title: payload.title ?? "Side chat",
          status: "idle",
          activityRunStatus: null,
          activeRunId: null,
          latestRunId: null,
          latestRunCompletedAt: null,
          lastVisitedAt: now,
          createdAt: now,
          updatedAt: now,
          lineage: {
            parentThreadId: source.id,
            relationshipToParent: "fork",
            rootThreadId: source.lineage.rootThreadId,
            sideChat: true,
          },
        });
        items.set(payload.targetThreadId, []);
        runs.set(payload.targetThreadId, []);
        if (source.title !== AVATAR_DRAWING_JOB) items.set(payload.targetThreadId, [...(items.get(source.id) ?? [])]);
        calls.push({
          type: "thread.fork",
          title: payload.title,
          sourceThreadId: source.id,
          history: items.get(payload.targetThreadId)!.length,
        });
        return { value: { sequence: 0 } };
      }
      if (tag === "orchestration.dispatchCommand" && payload?.type === "thread.delete") {
        const index = threads.findIndex((thread) => thread.id === payload.threadId);
        if (index < 0 || !(threads[index].lineage.sideChat || threads[index].title === AVATAR_DRAWING_JOB))
          return { error: "Fixture deletes only side chats and drawing jobs." };
        // As in T3, deleting a thread takes its side chats with it.
        for (const doomed of threads
          .filter((thread) => thread.id === payload.threadId || thread.lineage.parentThreadId === payload.threadId)
          .map((thread) => thread.id)) {
          threads.splice(
            threads.findIndex((thread) => thread.id === doomed),
            1,
          );
          items.delete(doomed);
          runs.delete(doomed);
        }
        calls.push({ type: "thread.delete" });
        return { value: { sequence: 0 } };
      }
      return null;
    },
    /**
     * After a drawing request lands: a valid definition. "broken" answers with an invalid one first and a
     * valid one when asked to fix it; "hopeless" never validates. "slow" takes 30s; the rest take 6s.
     */
    afterMessage(thread: FixtureThread, text: string, publish: () => void) {
      if (!thread.title.startsWith(AVATAR_DRAWING_TITLE)) return;
      calls.push({ type: "message.dispatch", threadId: thread.id, text, model: thread.modelSelection });
      const option = Number(text.match(/option (\d+) of/)?.[1] ?? 1);
      const fixing = /didn't validate/.test(text);
      const broken = /hopeless/i.test(thread.title) || (/broken/i.test(thread.title) && !fixing);
      const drawn = {
        ...AVATAR_DRAWN,
        id: `${AVATAR_DRAWN.id}-${option}`,
        name: ["Acorn", "Tall acorn", "Round acorn"][option - 1] ?? "Acorn",
      };
      const reply = broken
        ? "Here it is:\n\n```json\n" + JSON.stringify({ ...drawn, body: { path: "" } }) + "\n```"
        : "Here it is:\n\n```json\n" + JSON.stringify(drawn, null, 2) + "\n```";
      setTimeout(() => finish(thread, reply, publish), /slow/i.test(thread.title) ? 30000 : fixing ? 2000 : 6000);
    },
    model,
  };
}

// Bots doing different things at once, for the activity-driven avatars. Alpha walks
// through a scripted turn (thinking, searching, writing, a command, a subagent, a
// message to another Bot) and finishes; the rest hold one shell-level activity, and
// Theta keeps waking up for short runs. Synthetic shells and items only.
export const ACTIVITY_SAMPLES = [
  { slug: "alpha", name: "Alpha", shape: "object:cat", color: "purple", primary: true },
  { slug: "beta", name: "Beta", shape: "clover", color: "orange", primary: false, pinned: true },
  { slug: "gamma", name: "Gamma", shape: "sparkle", color: "purple", primary: false },
  { slug: "delta", name: "Delta", shape: "object:book", color: "blue", primary: false, pinned: true },
  { slug: "epsilon", name: "Epsilon", shape: "object:lightbulb", color: "pink", primary: false, pinned: true },
  {
    slug: "zeta",
    name: "Zeta",
    shape: "object:ghost",
    color: "teal",
    primary: false,
    pinned: true,
    material: "fluffy",
  },
  { slug: "eta", name: "Eta", shape: "object:cloud", color: "green", primary: false, pinned: true },
  {
    slug: "theta",
    name: "Theta",
    shape: "object:rocket",
    color: "teal",
    primary: false,
    pinned: true,
    material: "glass",
  },
  { slug: "iota", name: "Iota", shape: "t3", color: "purple", primary: false },
  { slug: "kappa", name: "Kappa", shape: "squircle", color: "blue", primary: false },
  { slug: "lambda", name: "Lambda", shape: "flower", color: "pink", primary: false },
  { slug: "mu", name: "Mu", shape: "gem", color: "orange", primary: false },
  { slug: "nu", name: "Nu", shape: "t3", color: "purple", primary: false },
  { slug: "xi", name: "Xi", shape: "star", color: "green", primary: false },
];
export const ACTIVITY_STEP_MS = 2600;
const ALPHA_SCRIPT: [string, { title?: string; [key: string]: unknown }][] = [
  ["reasoning", {}],
  ["web_search", { query: "generic sample query" }],
  ["assistant_message", { text: "Writing a generic sample reply…", streaming: true }],
  ["command_execution", { command: "echo sample", title: "Run a sample command" }],
  ["subagent", { title: "Sample helper" }],
  ["dynamic_tool", { toolName: "mcp__t3-code__t3_thread_send" }],
  ["file_change", { fileName: "notes/sample.md" }],
  ["done", {}],
  ["rest", {}],
];

export function seedActivity({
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
  const now = () => new Date().toISOString();
  const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
  const thread = (slug: string) => threads.find((t) => t.id === `thread-${slug}`)!;
  const start = (t: FixtureThread, status = "running") => {
    const list = runs.get(t.id)!;
    const run: FixtureRun = {
      id: `${t.id}-run-${list.length + 1}`,
      ordinal: list.length + 1,
      status,
      requestedAt: now(),
      startedAt: now(),
      completedAt: null,
      modelSelection: model,
    };
    list.push(run);
    Object.assign(t, {
      status,
      activityRunStatus: status,
      activeRunId: run.id,
      latestRunId: run.id,
      latestRunStartedAt: run.startedAt,
      latestRunCompletedAt: null,
      updatedAt: now(),
    });
    return run;
  };
  const finish = (t: FixtureThread, startedAgo = 0) => {
    const at = now();
    for (const run of runs.get(t.id)!)
      if (run.status === "running") Object.assign(run, { status: "completed", completedAt: at });
    Object.assign(t, {
      status: "completed",
      activityRunStatus: null,
      activeRunId: null,
      latestRunCompletedAt: at,
      lastVisitedAt: at,
      updatedAt: at,
      ...(startedAgo ? { latestRunStartedAt: ago(startedAgo) } : {}),
    });
  };
  for (const t of threads)
    Object.assign(t, {
      lastVisitedAt: now(),
      latestRunCompletedAt: ago(5 * 60_000),
      latestUserMessageAt: ago(5 * 60_000),
      createdAt: ago(86_400_000),
      status: "completed",
    });
  for (const slug of ["beta", "iota", "kappa", "lambda", "mu", "nu", "xi", "zeta"]) start(thread(slug));
  start(thread("gamma"), "starting");
  Object.assign(thread("delta"), {
    pendingRuntimeRequest: { id: "fixture-activity-question", kind: "user_input", blocking: true },
  });
  // Delta's question is also an item of its thread, so once the chat has been opened the sidebar's hover card can
  // offer its options inline (Guide · Sidebar). The scenario has no answer handler: choosing one changes nothing here.
  items.get(thread("delta").id)!.push({
    id: "thread-delta-activity-question",
    threadId: thread("delta").id,
    ordinal: 1,
    type: "user_input_request",
    runId: null,
    status: "waiting",
    title: null,
    startedAt: now(),
    completedAt: null,
    updatedAt: now(),
    parentItemId: null,
    requestId: "fixture-activity-question",
    nodeId: "node-fixture-activity-question",
    questions: [
      {
        id: "library",
        header: "Generic library",
        question: "Which generic library should the sample use?",
        multiSelect: false,
        allowCustomAnswer: true,
        options: [
          { label: "Library one", value: "one" },
          { label: "Library two", value: "two" },
        ],
      },
    ],
  });
  Object.assign(thread("epsilon"), {
    status: "failed",
    lastErrorClass: "provider_error",
    lastError: "Synthetic failure for the fixture.",
  });
  Object.assign(thread("eta"), { latestRunCompletedAt: ago(40 * 60_000), latestUserMessageAt: ago(40 * 60_000) });
  Object.assign(thread("theta"), { latestRunCompletedAt: ago(5 * 3_600_000), latestUserMessageAt: ago(5 * 3_600_000) });

  const alpha = thread("alpha");
  let step = 0;
  let run: FixtureRun | null = null;
  let thetaTicks = 0;
  const advance = () => {
    const [type, extra] = ALPHA_SCRIPT[step % ALPHA_SCRIPT.length];
    const list = items.get(alpha.id)!;
    for (const item of list)
      if (item.runId && item.status === "running")
        Object.assign(item, { status: "completed", streaming: false, completedAt: now(), updatedAt: now() });
    if (type === "done") {
      finish(alpha, 3 * 60_000);
      run = null;
    } else if (type !== "rest") {
      if (!run) run = start(alpha);
      const ordinal = Math.max(0, ...list.map((item) => item.ordinal)) + 1;
      list.push({
        id: `${alpha.id}-activity-${ordinal}`,
        threadId: alpha.id,
        ordinal,
        type,
        runId: run.id,
        status: "running",
        title: extra.title ?? null,
        startedAt: now(),
        completedAt: null,
        updatedAt: now(),
        parentItemId: null,
        ...extra,
      });
    }
    step++;
    // Theta sleeps, wakes for a short run, cheers, and nods off again.
    const theta = thread("theta");
    thetaTicks++;
    if (thetaTicks % 6 === 2) start(theta);
    else if (thetaTicks % 6 === 4) finish(theta);
    else if (thetaTicks % 6 === 0)
      Object.assign(theta, {
        latestRunCompletedAt: ago(5 * 3_600_000),
        latestUserMessageAt: ago(5 * 3_600_000),
        status: "completed",
      });
  };
  advance();
  return {
    start(publish: () => void) {
      const timer = setInterval(() => {
        advance();
        publish();
      }, ACTIVITY_STEP_MS);
      timer.unref?.();
      return () => clearInterval(timer);
    },
  };
}

// T3 0.1.8 nightly: 4-byte little-endian options length, options JSON, then 16 kHz mono Float32 PCM (at most 5 minutes).
const SPEECH_MAX_PCM = 16000 * 4 * 300;
export const FIXTURE_SPEECH_MAX_BODY = SPEECH_MAX_PCM + 128000 + 4;
function fixtureTranscribe(body: Buffer): { status: number; body: Record<string, unknown> } {
  const invalid = {
    status: 400,
    body: {
      _tag: "EnvironmentRequestInvalidError",
      code: "invalid_request",
      reason: "invalid_audio",
      traceId: "fixture",
    },
  };
  if (body.length < 4) return invalid;
  const length = body.readUInt32LE(0);
  if (length > 128000 || 4 + length >= body.length) return invalid;
  let options: Record<string, unknown>;
  try {
    options = JSON.parse(body.subarray(4, 4 + length).toString("utf8"));
  } catch {
    return invalid;
  }
  const keys = ["speechLanguage", "speechTranslateToEnglish", "speechCustomWords", "speechRemoveFillerWords"];
  if (
    !options ||
    typeof options !== "object" ||
    keys.some((key) => !(key in options)) ||
    typeof options.speechLanguage !== "string" ||
    options.speechLanguage.length < 2
  )
    return invalid;
  const pcm = body.length - 4 - length;
  if (pcm % 4 || pcm > SPEECH_MAX_PCM) return invalid;
  return {
    status: 200,
    body: { text: `Fixture transcript: ${(pcm / 4 / 16000).toFixed(1)} seconds in ${options.speechLanguage}` },
  };
}

/**
 * The release-notes scenario: a GitHub-API-shaped release list the gateway reads through
 * KINBOT_RELEASES_URL. The next version has notes in scripts/release-notes.mts's format (T3 Code's);
 * the running one has GitHub's own generated notes, as Kinbot's releases had before. Invented content,
 * except the logins, which are this repo's real contributors so their avatars load.
 */
export function fixtureReleases(current: string) {
  const [major, minor, patch] = current.split(/[.-]/).map(Number);
  const next = `${major}.${minor}.${patch + 1}`,
    previous = `${major}.${minor}.${Math.max(0, patch - 1)}`;
  const repo = "https://github.com/nitoba/kinbot";
  const pr = (n: number) => `${repo}/pull/${n}`;
  const asset = (v: string, name: string) => ({ name, browser_download_url: `http://127.0.0.1:9/v${v}/${name}` });
  const release = (v: string, body: string, publishedAt: string) => ({
    tag_name: `v${v}`,
    draft: false,
    prerelease: false,
    body,
    html_url: `${repo}/releases/tag/v${v}`,
    published_at: publishedAt,
    assets: [asset(v, `kinbot-${v}.tar.gz`), asset(v, "SHA256SUMS")],
  });
  const nextBody = `**v${next}** · 9 changes from 4 contributors

- **Release notes in the app.** See what changed in an update, with who made each change.
- **Web Push.** Get a notification on your phone when a Bot needs you.
- **Mac app.** Run Kinbot in its own window on your Mac (beta).

### Plus 6 more changes.

<details>
<summary>Full changelog</summary>

## What's Changed
* Show release notes with their authors in the app by @RokaSwK in ${pr(59)}
* Add Web Push notifications by @cristianbdev in ${pr(41)}
* Mac app: Kinbot in a native window by @mertbozkir in ${pr(43)}
* Keep the model picker's favorites per machine by @cristianbdev in ${pr(52)}
* Bump vite from 7.1.0 to 7.1.2 by @dependabot in ${pr(53)}
* Fix the update chip on narrow sidebars by @RokaSwK in ${pr(54)}
* <img src=x onerror="alert('release body')">Release bodies are untrusted text by @RokaSwK in ${pr(55)}
* Show linked machines' threads in search by @t3dotgg in ${pr(56)}
* Kinbot ${next} by @RokaSwK in ${pr(57)}

## New Contributors
* @t3dotgg made their first contribution in ${pr(56)}

**Full Changelog**: ${repo}/compare/v${current}...v${next}

</details>
`;
  const currentBody = `## What's Changed
* Landing: show the GitHub star count by @RokaSwK in ${pr(35)}
* Add durable Bot memory by @cristianbdev in ${pr(39)}
* Make memory a Markdown file that the Bot and you both edit by @RokaSwK in ${pr(46)}
* Kinbot ${current} by @RokaSwK in ${pr(48)}

**Full Changelog**: ${repo}/compare/v${previous}...v${current}`;
  return {
    next,
    previous,
    list: [
      release(next, nextBody, new Date(Date.now() - 2 * 3600_000).toISOString()),
      release(current, currentBody, new Date(Date.now() - 3 * 86400_000).toISOString()),
    ],
  };
}

/** The machines the Work board's delegated cards run on (T3's peer links); one is asleep. */
export function workLinks(): FixtureLink[] {
  const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
  const thread = (threadId: string, title: string) => ({
    threadId,
    title,
    status: "running",
    messages: [
      { type: "user_message" as const, text: title },
      { type: "assistant_message" as const, text: "Working on it." },
    ],
  });
  return [
    {
      environmentId: "fixture-mac-studio",
      label: "mac-studio",
      urls: [],
      status: "reachable",
      lastReachedAt: ago(0),
      threads: [thread("remote-papers", "Read 12 RAG eval papers")],
      tasks: [
        {
          parentThreadId: "thread-beta",
          threadId: "remote-papers",
          title: "Read 12 RAG eval papers",
          progress: "Reading paper 7 of 12",
          startedAt: ago(8),
        },
      ],
    },
    {
      environmentId: "fixture-mac-mini",
      label: "mac-mini",
      urls: [],
      status: "unreachable",
      lastReachedAt: ago(12),
      threads: [thread("remote-photos", "Index the photo archive")],
      tasks: [
        {
          parentThreadId: "thread-gamma",
          threadId: "remote-photos",
          title: "Index the photo archive",
          progress: "Indexed 4,200 photos",
          startedAt: ago(30),
        },
      ],
    },
  ];
}

/**
 * Kinbot's Work page, including a routine whose conversation has no Bot parent. and the Work board's frames
 * ("06 · Work"): two things waiting and a failed run, a subagent that reports its progress, a worktree that doesn't,
 * delegates on two machines (one asleep), routine runs, and enough finished work to page ("Show N more"), some of it
 * from the last week and the last month.
 */
export function seedWork({
  threads,
  items,
  runs,
  model,
  routineDelegated = false,
}: {
  routineDelegated?: boolean;
  threads: FixtureThread[];
  items: Map<string, FixtureItem[]>;
  runs: Map<string, FixtureRun[]>;
  model: FixtureModel;
}) {
  const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
  // `took`: how many minutes before it finished the run began (a finished card says how long it took).
  const present = (thread: FixtureThread, title: string, status: string, minutes: number, took = 0) => {
    const at = ago(minutes);
    const started = ago(minutes + took);
    const live = status === "running" || status === "waiting";
    const run = {
      id: `run-${thread.id}`,
      ordinal: 1,
      status,
      requestedAt: started,
      startedAt: started,
      completedAt: live ? null : at,
      modelSelection: model,
    };
    Object.assign(thread, {
      title,
      status,
      latestRunId: run.id,
      activeRunId: live ? run.id : null,
      latestRunStartedAt: started,
      latestRunCompletedAt: run.completedAt,
      updatedAt: at,
    });
    runs.set(thread.id, [run]);
    return run;
  };
  const alpha = threads.find((thread) => thread.id === "thread-alpha")!;
  const beta = threads.find((thread) => thread.id === "thread-beta")!;
  const gamma = threads.find((thread) => thread.id === "thread-gamma")!;
  const approval = threads.find((thread) => thread.id === "thread-alpha-child")!;
  const addThread = (id: string, parent: FixtureThread, sideChat = false): FixtureThread => {
    const thread = {
      ...parent,
      id,
      pendingRuntimeRequest: null,
      lineage: {
        parentThreadId: sideChat ? parent.id : null,
        relationshipToParent: sideChat ? "fork" : null,
        rootThreadId: sideChat ? parent.id : id,
        sideChat,
      },
    };
    threads.push(thread);
    items.set(id, []);
    return thread;
  };
  const side = addThread("thread-work-side", beta, true);
  const routine = addThread("thread-work-routine", gamma);
  const stopped = addThread("thread-work-cancelled", alpha, true);
  const unrelated = addThread("thread-work-personal", gamma);
  const old = addThread("thread-work-old", beta, true);
  const job = present(
    routine,
    "Check the docs links",
    routineDelegated ? "completed" : "running",
    routineDelegated ? 25 * 60 : 11,
  );
  const task = {
    id: "work-docs",
    title: routine.title,
    prompt: "Check the docs links.",
    projectId: routine.projectId,
    threadId: null,
    threadMode: "new_thread",
    enabled: true,
    schedule: { type: "interval", everyMs: 3_600_000 },
  };
  items.get(routine.id)!.push({
    id: "work-routine-message",
    threadId: routine.id,
    runId: job.id,
    type: "user_message",
    ordinal: 1,
    status: "completed",
    startedAt: job.startedAt,
    completedAt: job.startedAt,
    updatedAt: job.startedAt,
    text: "Check the docs links.",
    scheduledTaskId: task.id,
  });
  present(alpha, "Draft the release notes", "running", 4);
  present(beta, "Update the style guide", "completed", 24);
  present(gamma, "Export the inventory", "failed", 43);
  // Native subagents have a shell but no run. Their parent records the result.
  const finishedAt = ago(56);
  Object.assign(stopped, { title: "Try the new report layout", updatedAt: finishedAt, latestRunCompletedAt: null });
  stopped.lineage = { parentThreadId: alpha.id, rootThreadId: alpha.id, relationshipToParent: "subagent" };
  const native = {
    id: "work-native",
    title: stopped.title,
    status: "interrupted",
    childThreadId: stopped.id,
    startedAt: ago(58),
    completedAt: finishedAt,
    updatedAt: finishedAt,
    result: null,
  };
  const subagents = new Map<string, Record<string, unknown>[]>([[alpha.id, [native]]]);
  present(old, "Older than a day", "completed", 25 * 60);
  present(unrelated, "Personal work in the same project", "running", 6);
  // What a Bot opened. A child's own run says how it ended; its parent's record can carry its progress.
  const child = (
    id: string,
    parent: FixtureThread,
    title: string,
    status: string,
    minutes: number,
    took = 0,
    extra: Partial<FixtureThread> = {},
  ) => {
    const thread = {
      ...parent,
      id,
      pendingRuntimeRequest: null,
      lineage: { parentThreadId: parent.id, relationshipToParent: "subagent", rootThreadId: parent.id },
      ...extra,
    };
    threads.push(thread);
    items.set(id, []);
    present(thread, title, status, minutes, took);
    return thread;
  };
  const measure = child("thread-work-measure", alpha, "Measure p95 per route", "running", 0.7);
  subagents.get(alpha.id)!.push({
    id: "work-measure",
    title: measure.title,
    status: "running",
    childThreadId: measure.id,
    startedAt: measure.latestRunStartedAt,
    completedAt: null,
    updatedAt: ago(0),
    result: null,
    progress: "6 of ~10 routes",
    model: model.model,
    providerInstanceId: model.instanceId,
  });
  child("thread-work-tests", beta, "Run login test suite", "running", 3.2, 0, {
    worktreePath: "/tmp/fixture-worktrees/feat-iron-session",
    branch: "feat/iron-session",
  });
  child("thread-work-debian", alpha, "Upgrade Debian on server", "completed", 6, 17);
  child("thread-work-ci", beta, "Fix flaky CI", "completed", 12, 9, {
    worktreePath: "/tmp/fixture-worktrees/fix-flaky-ci",
    branch: "fix/flaky-ci",
  });
  child("thread-work-changelog", alpha, "Summarise the changelog", "completed", 21, 3);
  child("thread-work-monitors", beta, "Compare three monitors", "completed", 27, 5);
  child("thread-work-library", gamma, "Rename the Library folders", "completed", 33, 2);
  child("thread-work-tls", alpha, "Check the TLS expiry dates", "completed", 40, 1);
  child("thread-work-keys", alpha, "Rotate the API keys", "completed", 3 * 24 * 60, 4);
  child("thread-work-receipts", beta, "Archive the 2025 receipts", "completed", 12 * 24 * 60, 30);
  // Routine runs: each task makes a conversation of its own. One finished quietly and one failed.
  const routineRun = (
    id: string,
    bot: FixtureThread,
    title: string,
    status: string,
    minutes: number,
    extra: Partial<FixtureThread> = {},
  ) => {
    const thread = addThread(id, bot);
    Object.assign(thread, extra);
    const run = present(thread, title, status, minutes, 1);
    const routineTask = {
      id: `work-${id}`,
      title,
      prompt: title,
      projectId: thread.projectId,
      threadId: null,
      threadMode: "new_thread",
      enabled: true,
      schedule: { type: "interval", everyMs: 86_400_000 },
    };
    items.get(id)!.push({
      id: `${id}-message`,
      threadId: id,
      runId: run.id,
      type: "user_message",
      ordinal: 1,
      status: "completed",
      startedAt: run.startedAt,
      completedAt: run.startedAt,
      updatedAt: run.startedAt,
      text: title,
      scheduledTaskId: routineTask.id,
    });
    return routineTask;
  };
  const more = [
    routineRun("thread-work-price", alpha, "Price watch: Dell S2722QC", "completed", 62),
    routineRun("thread-work-backups", beta, "Check backups", "failed", 75, { lastError: "disk full" }),
  ];
  const requests = new Map<string, FixtureRequest[]>();
  const ask = (thread: FixtureThread, title: string, kind: string, extra: Partial<FixtureItem>) => {
    const run = present(thread, title, "waiting", 2);
    const request = {
      id: `request-${thread.id}`,
      kind,
      status: "pending",
      responseCapability: { type: "live" },
      createdAt: run.startedAt,
      resolvedAt: null,
    };
    thread.pendingRuntimeRequest = { id: request.id, kind, blocking: true };
    requests.set(thread.id, [request]);
    items.get(thread.id)!.push({
      id: `card-${thread.id}`,
      threadId: thread.id,
      runId: run.id,
      ordinal: 1,
      type: kind === "user_input" ? "user_input_request" : "approval_request",
      status: "waiting",
      startedAt: run.startedAt,
      updatedAt: run.startedAt,
      completedAt: null,
      requestId: request.id,
      ...extra,
    });
  };
  ask(approval, "Review the build output", "command", {
    requestKind: "command",
    title: "List the files in the build folder",
    prompt: "ls ./build",
    options: [
      { decision: "accept", label: "Allow once" },
      { decision: "decline", label: "Deny" },
    ],
  });
  ask(side, "Plan the team offsite", "user_input", {
    questions: [
      {
        id: "day",
        question: "Which day works for the offsite?",
        options: [{ label: "Tuesday" }, { label: "Thursday" }],
        allowCustomAnswer: false,
      },
    ],
  });
  const calls: { threadId: string; requestId: string }[] = [];
  return {
    tasks: [task, ...more],
    requests,
    subagents,
    inspect: () => ({ calls }),
    armFailure: () => false,
    respond(
      tag: string,
      payload: { type?: string; threadId?: string; requestId?: string; id?: string },
    ): FixtureResponse | null {
      // "Try again" on a failed routine run: the run finishes, so the card leaves Needs you.
      if (tag === "scheduledTasks.runNow") {
        const run = more.find((entry) => entry.id === payload.id);
        const failed = run && threads.find((entry) => `work-${entry.id}` === run.id);
        if (!failed) return { error: "Unknown fixture routine." };
        present(failed, failed.title, "completed", 0);
        failed.lastError = null;
        return { ok: true, value: { task: run }, tasks: true };
      }
      if (tag !== "orchestration.dispatchCommand" || payload.type !== "runtime-request.respond") return null;
      const thread = threads.find((entry) => entry.id === payload.threadId);
      const request = thread && requests.get(thread.id)?.find((entry) => entry.id === payload.requestId);
      if (!thread || !request || request.status !== "pending") return { error: "Unknown work request" };
      request.status = "resolved";
      thread.pendingRuntimeRequest = null;
      present(thread, thread.title, "completed", 0);
      calls.push({ threadId: thread.id, requestId: request.id });
      return { ok: true };
    },
  } satisfies FixtureInteractions & { tasks: unknown[]; subagents: unknown };
}

// The Needs you page (delivery 4). Alpha asks to run a command, Beta asks a question, Gamma's run failed,
// and Alpha's "Backups" chat asks to delete files: the four kinds of thing that wait on someone. Beta also has
// a chat that is still working, for the all-clear screen. Answering a request resolves it, like the work scenario.
export function seedNeedsYou({
  threads,
  items,
  runs,
  model,
  rules = false,
}: {
  threads: FixtureThread[];
  items: Map<string, FixtureItem[]>;
  runs: Map<string, FixtureRun[]>;
  model: FixtureModel;
  /** The approval-rules scenario adds the requests the rules, the expiry warning, Dismiss and "waiting on another bot" need. */
  rules?: boolean;
}) {
  const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
  const byId = (id: string) => threads.find((thread) => thread.id === id)!;
  const present = (thread: FixtureThread, title: string, status: string, minutes: number) => {
    const at = ago(minutes);
    const live = status === "running" || status === "waiting";
    const run = {
      id: `run-${thread.id}`,
      ordinal: 1,
      status,
      requestedAt: at,
      startedAt: at,
      completedAt: live ? null : at,
      modelSelection: model,
    };
    Object.assign(thread, {
      title,
      status,
      latestRunId: run.id,
      activeRunId: live ? run.id : null,
      latestRunStartedAt: at,
      latestRunCompletedAt: run.completedAt,
      updatedAt: at,
    });
    runs.set(thread.id, [run]);
    return run;
  };
  const chat = (id: string, bot: string, title: string) => {
    const thread: FixtureThread = {
      ...byId(`thread-${bot}`),
      id,
      title,
      tags: ["kinbot:chat"],
      pendingRuntimeRequest: null,
      lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: id },
    };
    threads.push(thread);
    items.set(id, []);
    return thread;
  };
  const requests = new Map<string, FixtureRequest[]>();
  const ask = (thread: FixtureThread, title: string, minutes: number, kind: string, extra: Partial<FixtureItem>) => {
    const run = present(thread, title, "waiting", minutes);
    const request = {
      id: `request-${thread.id}`,
      kind,
      status: "pending",
      responseCapability: { type: "live" },
      createdAt: run.startedAt,
      resolvedAt: null,
    };
    thread.pendingRuntimeRequest = { id: request.id, kind, blocking: true };
    requests.set(thread.id, [request]);
    items.get(thread.id)!.push({
      id: `card-${thread.id}`,
      threadId: thread.id,
      runId: run.id,
      ordinal: 10,
      type: kind === "user_input" ? "user_input_request" : "approval_request",
      status: "waiting",
      startedAt: run.startedAt,
      updatedAt: run.startedAt,
      completedAt: null,
      requestId: request.id,
      ...extra,
    });
  };
  const options = [
    { decision: "accept", label: "Approve and run" },
    { decision: "decline", label: "Decline" },
  ];
  ask(byId("thread-alpha"), "Production server", 2, "command", {
    requestKind: "command",
    title: "Run a command on prod",
    reason: "Reverts only the pool line. The app reloads without a restart.",
    prompt: "git revert a3f9c21 --no-edit && deploy --hot prod",
    options,
  });
  ask(byId("thread-beta"), "Login refactor", 60, "user_input", {
    questions: [
      {
        id: "library",
        question: "Which session library?",
        options: [{ label: "iron-session" }, { label: "lucia" }, { label: "auth.js" }],
        allowCustomAnswer: false,
      },
    ],
  });
  ask(chat("thread-chat-backups", "alpha", "Backups"), "Backups", 18, "file-change", {
    requestKind: "file-change",
    title: "Delete old backup snapshots",
    prompt: "rm 14 snapshots · frees 140 GB",
    options,
  });
  present(byId("thread-gamma"), "Weekly health summary", "failed", 3 * 60);
  // a routine's run that failed (Saúde's weekly summary on the board): "Try again" runs the routine again (scheduledTasks.runNow).
  const health = byId("thread-gamma");
  const routineThread: FixtureThread = {
    ...health,
    id: "thread-needs-routine",
    pendingRuntimeRequest: null,
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: "thread-needs-routine" },
  };
  threads.push(routineThread);
  const healthRun = present(routineThread, "Daily brief", "failed", 40);
  routineThread.lastError = "Claude hit its usage limit";
  const healthTask = {
    id: "needs-brief",
    title: "Daily brief",
    prompt: "Summarise the day.",
    projectId: routineThread.projectId,
    threadId: null,
    threadMode: "new_thread",
    enabled: true,
    schedule: { type: "interval", everyMs: 86_400_000 },
  };
  items.set(routineThread.id, [
    {
      id: "needs-brief-message",
      threadId: routineThread.id,
      runId: healthRun.id,
      type: "user_message",
      ordinal: 1,
      status: "completed",
      startedAt: healthRun.startedAt,
      completedAt: healthRun.startedAt,
      updatedAt: healthRun.startedAt,
      text: "Summarise the day.",
      scheduledTaskId: healthTask.id,
    },
  ]);
  present(chat("thread-chat-papers", "beta", "Reading 12 papers"), "Reading 12 papers", "running", 8);
  if (rules) {
    const commandOptions = [
      { decision: "accept", label: "Approve and run" },
      { decision: "decline", label: "Decline" },
    ];
    // Beta runs at Full access: a Never rule is the only thing that can stop these. The prompts are Codex's: the command, then `cwd`, then `network`.
    const cwd = "\ncwd /home/sample/project";
    const codex = { nativeItemRef: { driver: "codex", nativeId: "fixture" } };
    ask(chat("thread-chat-temp", "beta", "Clean the temp folder"), "Clean the temp folder", 4, "command", {
      requestKind: "command",
      title: "Delete the old temp files",
      prompt: `rm -rf ./tmp-old${cwd}`,
      ...codex,
      options: commandOptions,
    });
    ask(chat("thread-chat-shell", "beta", "Clean through a shell"), "Clean through a shell", 4, "command", {
      requestKind: "command",
      title: "Run a shell",
      prompt: `bash -lc 'rm -rf ./cache'${cwd}`,
      ...codex,
      options: commandOptions,
    });
    ask(chat("thread-chat-ls", "beta", "List the build"), "List the build", 4, "command", {
      requestKind: "command",
      title: "List the files",
      prompt: `ls ./build${cwd}`,
      ...codex,
      options: commandOptions,
    });
    ask(chat("thread-chat-find", "beta", "Clean with find"), "Clean with find", 4, "command", {
      requestKind: "command",
      title: "Delete with find",
      prompt: `find . -name '*.tmp' -delete${cwd}`,
      ...codex,
      options: commandOptions,
    });
    // T3 asks the person for these even in Full access: a command that reaches the network, a Codex permissions request, and one of T3's own MCP servers.
    ask(chat("thread-chat-net", "beta", "Fetch the page"), "Fetch the page", 4, "command", {
      requestKind: "command",
      title: "Fetch a page",
      prompt: `curl https://example.com${cwd}\nnetwork https example.com`,
      ...codex,
      options: commandOptions,
    });
    ask(chat("thread-chat-perms", "beta", "Write outside the folder"), "Write outside the folder", 4, "file-change", {
      requestKind: "file-change",
      title: "Allow writes",
      prompt: "write /srv/data",
      ...codex,
      options: commandOptions,
    });
    ask(chat("thread-chat-own", "beta", "Push the branch"), "Push the branch", 4, "mcp-elicitation", {
      requestKind: "mcp-elicitation",
      title: "Push the branch",
      prompt: "Push feat/x and run this repository's hooks?",
      pushHooks: { digest: "abc12345" },
      options: commandOptions,
    });
    // A request with a deadline: four minutes left, so the card is in its warning state.
    const soon = chat("thread-chat-release", "alpha", "Release prep");
    ask(soon, "Release prep", 3, "command", {
      requestKind: "command",
      title: "Check the working tree",
      prompt: `git status${"\ncwd /home/sample/project"}`,
      nativeItemRef: { driver: "codex", nativeId: "fixture" },
      options: commandOptions,
      expiresAt: new Date(Date.now() + 4 * 60_000).toISOString(),
    });
    Object.assign(soon.pendingRuntimeRequest as object, { expiresAt: new Date(Date.now() + 4 * 60_000).toISOString() });
    // Old and dead requests: three days old, and one whose run ended (T3 can't take an answer any more).
    const old = chat("thread-chat-old", "alpha", "Deploy from last week");
    ask(old, "Deploy from last week", 3 * 24 * 60, "command", {
      requestKind: "command",
      title: "Deploy the site",
      prompt: "deploy --site marketing",
      options: commandOptions,
    });
    const dead = chat("thread-chat-dead", "gamma", "Export the inventory");
    ask(dead, "Export the inventory", 6 * 24 * 60, "command", {
      requestKind: "command",
      title: "Write the export",
      prompt: "inventory export --all",
      options: commandOptions,
    });
    requests.get(dead.id)![0].responseCapability = { type: "not_resumable" };
    // A helper's question that its own bot answers: waiting on another bot, not on you (T3 says `userOnly: false`).
    const helper = {
      ...byId("thread-alpha"),
      id: "thread-helper-alpha",
      title: "Compare the two deploy tools",
      tags: [] as string[],
      pendingRuntimeRequest: null,
      lineage: { parentThreadId: "thread-alpha", relationshipToParent: "subagent", rootThreadId: "thread-alpha" },
    };
    threads.push(helper);
    items.set(helper.id, []);
    ask(helper, "Compare the two deploy tools", 3, "user_input", {
      questions: [
        {
          id: "tool",
          question: "Which deploy tool should I compare first?",
          options: [{ label: "deploy" }, { label: "ship" }],
          allowCustomAnswer: false,
        },
      ],
    });
    Object.assign(helper.pendingRuntimeRequest as unknown as object, { userOnly: false });
    // The same, 45 minutes old and still unanswered: T3 #26527, a delegated task's question that never reached its parent. It is yours now.
    const lost = {
      ...byId("thread-alpha"),
      id: "thread-helper-lost",
      title: "Pick the staging region",
      tags: [] as string[],
      pendingRuntimeRequest: null,
      lineage: { parentThreadId: "thread-alpha", relationshipToParent: "subagent", rootThreadId: "thread-alpha" },
    };
    threads.push(lost);
    items.set(lost.id, []);
    ask(lost, "Pick the staging region", 45, "user_input", {
      questions: [
        {
          id: "region",
          question: "Which region should staging use?",
          options: [{ label: "eu-west" }, { label: "us-east" }],
          allowCustomAnswer: false,
        },
      ],
    });
    Object.assign(lost.pendingRuntimeRequest as unknown as object, { userOnly: false });
  }
  const calls: { threadId: string; requestId: string; decision?: unknown }[] = [];
  return {
    requests,
    tasks: [healthTask],
    inspect: () => ({ fixtureOnly: true, scenario: "needs-you", calls }),
    armFailure: () => false,
    respond(
      tag: string,
      payload: {
        type?: string;
        threadId?: string;
        requestId?: string;
        decision?: unknown;
        answers?: Record<string, string | string[]>;
        id?: string;
      },
    ): FixtureResponse | null {
      // "Try again" on the failed routine runs it again: the run finishes, so the all-clear page can be reached.
      if (tag === "scheduledTasks.runNow") {
        if (payload.id !== healthTask.id) return { error: "Unknown fixture routine." };
        present(routineThread, routineThread.title, "completed", 0);
        routineThread.lastError = null;
        calls.push({ threadId: routineThread.id, requestId: `run-now:${healthTask.id}` });
        return { ok: true, value: { task: healthTask }, tasks: true };
      }
      // A message to the failed conversation is the person's retry: the fixture's run then finishes, so the all-clear page can be reached.
      if (tag === "orchestration.dispatchCommand" && payload.type === "message.dispatch") {
        const failed = threads.find((entry) => entry.id === payload.threadId && entry.status === "failed");
        if (failed) present(failed, failed.title, "completed", 0);
        return null;
      }
      if (tag !== "orchestration.dispatchCommand" || payload.type !== "runtime-request.respond") return null;
      const thread = threads.find((entry) => entry.id === payload.threadId);
      const request = thread && requests.get(thread.id)?.find((entry) => entry.id === payload.requestId);
      if (!thread || !request || request.status !== "pending") return { error: "Unknown needs-you request" };
      request.status = "resolved";
      // What was answered stays on the request, so the Needs you page can say how it ended.
      if (typeof payload.decision === "string") request.decision = payload.decision;
      if (payload.answers) request.answers = payload.answers;
      thread.pendingRuntimeRequest = null;
      present(thread, thread.title, "completed", 0);
      calls.push({ threadId: thread.id, requestId: request.id, decision: payload.decision });
      return { ok: true };
    },
  } satisfies FixtureInteractions & { tasks: unknown[] };
}

// per-bot access. Alpha asks first, Beta has full access and Gamma follows the global default, and their threads
// carry the matching mode. Alpha's request is waiting, so the "Always for Alpha" menu has something to raise.
export const ACCESS_SAMPLES: FixtureSample[] = [
  { slug: "alpha", name: "Alpha", shape: "sphere", color: "teal", primary: true, accessLevel: "ask-first" },
  { slug: "beta", name: "Beta", shape: "clover", color: "orange", primary: false, accessLevel: "full-access" },
  { slug: "gamma", name: "Gamma", shape: "sparkle", color: "purple", primary: false },
];
export const ACCESS_MODES: Record<string, string> = {
  "ask-first": "approval-required",
  "auto-review": "auto",
  "full-access": "full-access",
};

// T3 Code's MCP server settings (late 2026): `mcpServers` and each project's `projectSettingsOverrides[id].mcpServers`,
// `tools.list`, and `provider.mcpSignIn.*`. Like T3, a sensitive value moves to a secret store and every
// answer shows it as `{ value: "", valueRedacted: true }`. Every value here is a dummy.
export const MCP_DUMMY_SECRET = "fixture-mcp-dummy-secret";
export const MCP_SIGN_IN_URL = "https://auth.fixture.invalid/approve?client=fixture";
type McpVariable = { name: string; value: string; sensitive?: boolean; valueRedacted?: boolean };
type McpEntry = {
  enabled?: boolean;
  transport?:
    | { type: "stdio"; command: string; args?: string[]; env?: McpVariable[] }
    | {
        type: "http";
        url: string;
        headers?: McpVariable[];
        oauth?: { clientId: string; clientSecret?: Omit<McpVariable, "name"> };
      };
};
/** A linked machine's servers as its `t3_mcp_servers_read` shows them. */
export const MCP_LINKED_SERVERS = {
  "work-docs": {
    enabled: true,
    url: "https://docs.example.invalid/mcp",
    headers: { Authorization: { stored: true }, "X-Team": "sample" },
  },
  "work-tracker": {
    enabled: true,
    command: "npx",
    args: ["-y", "sample-tracker-mcp"],
    env: { TRACKER_TOKEN: { stored: true }, TRACKER_REGION: "eu" },
  },
  "work-calendar": {
    enabled: false,
    url: "https://calendar.example.invalid/mcp",
    headers: {},
    oauth: { clientId: "sample-client.apps.example.invalid", clientSecret: { stored: true } },
  },
};

export function seedMcp({
  projects,
  items,
  stamp,
  sample = false,
}: {
  projects: { id: string }[];
  items: Map<string, FixtureItem[]>;
  stamp: string;
  sample?: boolean;
}) {
  // Claude's notice in Alpha's chat that the calendar server needs a sign-in.
  const alpha = items.get("thread-alpha")!;
  alpha.push({
    id: "thread-alpha-mcp-sign-in",
    threadId: "thread-alpha",
    ordinal: alpha.length + 1,
    type: "system_notice",
    status: "completed",
    runId: null,
    title: `MCP server ${sample ? "context7" : "calendar"} needs a sign-in`,
    message: `The ${sample ? "context7" : "calendar"} MCP server needs a sign-in before Claude can use it.`,
    mcpSignIn: { server: sample ? "context7" : "calendar" },
    providerThreadId: "provider-alpha",
    startedAt: stamp,
    completedAt: stamp,
    updatedAt: stamp,
    parentItemId: null,
  });
  const vault = new Map<string, string>([
    ["docs/Authorization", `Bearer ${MCP_DUMMY_SECRET}`],
    ["tracker/TRACKER_TOKEN", MCP_DUMMY_SECRET],
  ]);
  const settings: {
    mcpServers: Record<string, McpEntry>;
    projectSettingsOverrides: Record<string, { mcpServers?: Record<string, McpEntry> } & Record<string, unknown>>;
  } = {
    mcpServers: {
      docs: {
        enabled: true,
        transport: {
          type: "http",
          url: "https://docs.example.invalid/mcp",
          headers: [{ name: "Authorization", value: "", sensitive: true, valueRedacted: true }],
        },
      },
      tracker: {
        enabled: true,
        transport: {
          type: "stdio",
          command: "npx",
          args: ["-y", "sample-tracker-mcp"],
          env: [
            { name: "TRACKER_TOKEN", value: "", sensitive: true, valueRedacted: true },
            { name: "TRACKER_REGION", value: "eu", sensitive: false },
          ],
        },
      },
      calendar: {
        enabled: true,
        transport: { type: "http", url: "https://calendar.example.invalid/mcp", headers: [] },
      },
      files: { enabled: false, transport: { type: "stdio", command: "sample-files-mcp", args: [], env: [] } },
    },
    // Beta keeps the work servers off; Gamma adds one of its own.
    projectSettingsOverrides: {
      "project-beta": { mcpServers: { docs: { enabled: false }, tracker: { enabled: false } } },
      "project-gamma": {
        mcpServers: {
          printer: {
            enabled: true,
            transport: { type: "stdio", command: "sample-printer-mcp", args: ["--port", "7125"], env: [] },
          },
        },
      },
    },
  };
  const signIns: { step: string; server: string; threadId: string }[] = [];
  // The agent finishes a sign-in on its own callback page, as when the browser is on its machine:
  // here 2 s after Kinbot first checks, so a test (or a screenshot) sees both states.
  const finishedByAgent = new Set<string>();
  const finishing = new Set<string>();
  const secretKey = (owner: string, server: string, name: string) =>
    `${owner === "environment" ? "" : owner + ":"}${server}/${name}`;
  const store = (owner: string, servers: Record<string, McpEntry | null>) => {
    for (const [server, entry] of Object.entries(servers)) {
      const transport = entry?.transport;
      const variables = !transport
        ? []
        : transport.type === "stdio"
          ? (transport.env ?? [])
          : [
              ...(transport.headers ?? []),
              ...(transport.oauth?.clientSecret ? [{ name: "clientSecret", ...transport.oauth.clientSecret }] : []),
            ];
      for (const variable of variables) {
        if (!variable.sensitive || (variable.valueRedacted && !variable.value)) continue;
        vault.set(secretKey(owner, server, variable.name), variable.value);
        variable.value = "";
        variable.valueRedacted = true;
        if (transport?.type === "http" && variable.name === "clientSecret" && transport.oauth?.clientSecret)
          Object.assign(transport.oauth.clientSecret, { value: "", valueRedacted: true });
      }
    }
  };
  // Connectors (Settings › Connectors): servers people know, one with a key nobody entered, one that wants a sign-in, and each
  // on for a different set of the three bots.
  if (sample) {
    const stdio = (command: string, args: string[], env: McpVariable[] = []): McpEntry => ({
      enabled: true,
      transport: { type: "stdio", command, args, env },
    });
    const http = (url: string): McpEntry => ({ enabled: true, transport: { type: "http", url, headers: [] } });
    settings.mcpServers = {
      playwright: stdio("npx", ["@playwright/mcp@latest"]),
      context7: http("https://mcp.context7.example.invalid/mcp"),
    };
    settings.projectSettingsOverrides = {
      "project-gamma": { mcpServers: { playwright: { enabled: false } } },
    };
  }
  // T3's Labs MCP Gateway (`mcpGateway.*`), off until a test turns it on (`fixture.gateway`). Its shape is the T3 nightly's of 2026-12:
  // `mcpGateway.servers` answers `{ enabled, servers: [{ name, signIn }] }`, and the sign-in RPCs take `{ server }` (else T3's schema refuses).
  // The sign-in page is never visited: a test finishes it by completing with an address that carries a `code`.
  let gatewayOn = false;
  const gatewaySignedIn = new Set<string>();
  const gatewayServers = () =>
    Object.entries(settings.mcpServers)
      .filter(([, entry]) => entry.transport?.type === "http")
      .map(([name]) => ({ name, signIn: gatewaySignedIn.has(name) ? "signed-in" : "signed-out" }));
  const wire = () => JSON.parse(JSON.stringify({ providerModelPreferences: {}, ...settings }));
  const effective = (projectId?: string) => {
    const own = (projectId && settings.projectSettingsOverrides[projectId]?.mcpServers) || {};
    const names = [...new Set([...Object.keys(settings.mcpServers), ...Object.keys(own)])];
    return names
      .map((name) => {
        const local = own[name],
          global = settings.mcpServers[name];
        const transport = local?.transport ?? global?.transport;
        const enabled = (local ?? global)?.enabled !== false;
        return {
          name,
          summary:
            transport?.type === "stdio"
              ? [transport.command, ...(transport.args ?? [])].join(" ")
              : (transport?.url ?? ""),
          definedBy: local?.transport ? "project" : "settings",
          settingsEnabled: enabled,
          enabled,
        };
      })
      .filter((server) => server.summary);
  };
  return {
    requests: new Map<string, FixtureRequest[]>(),
    inspect: () => ({ secrets: Object.fromEntries(vault), signIns, settings: wire() }),
    armFailure: () => false,
    respond(tag: string, payload: any): FixtureResponse | null {
      if (tag === "fixture.gateway") {
        gatewayOn = payload?.on === true;
        return { value: { on: gatewayOn } };
      }
      if (tag.startsWith("mcpGateway.")) {
        if (!gatewayOn) return { error: `Unknown request ${tag}` };
        if (tag === "mcpGateway.servers") return { value: { enabled: true, servers: gatewayServers() } };
        if (typeof payload?.server !== "string") return { error: `Missing key "server"` };
        const name = payload.server;
        if (!settings.mcpServers[name]) return { error: `No server named ${name}` };
        if (tag === "mcpGateway.signIn.start")
          return {
            value: {
              authorizationUrl: `https://auth.example.invalid/authorize?server=${encodeURIComponent(name)}`,
              signedInAt: gatewaySignedIn.has(name) ? "2026-01-01T12:00:00.000Z" : null,
            },
          };
        if (tag === "mcpGateway.signIn.complete") {
          if (!/[?&]code=/.test(String(payload?.callbackUrl)))
            return { error: `Couldn't finish the sign-in to ${name}.` };
          gatewaySignedIn.add(name);
          return { value: { signedInAt: "2026-01-01T12:00:00.000Z" } };
        }
        if (tag === "mcpGateway.signOut") {
          gatewaySignedIn.delete(name);
          return { value: {} };
        }
      }
      if (tag === "server.getSettings") return { value: wire() };
      if (tag === "server.updateSettings") {
        const patch = payload?.patch ?? {};
        if (patch.mcpServers) {
          store("environment", patch.mcpServers);
          for (const [name, entry] of Object.entries(patch.mcpServers as Record<string, McpEntry | null>)) {
            if (entry === null) delete settings.mcpServers[name];
            else settings.mcpServers[name] = entry;
          }
        }
        for (const [id, entry] of Object.entries((patch.projectSettingsOverrides ?? {}) as Record<string, any>)) {
          if (!projects.some((project) => project.id === id)) return { error: `Unknown project ${id}` };
          if (entry === null) {
            delete settings.projectSettingsOverrides[id];
            continue;
          }
          store(id, entry.mcpServers ?? {});
          settings.projectSettingsOverrides[id] = entry;
        }
        return { value: wire() };
      }
      if (tag === "tools.list") return { value: { mcpServers: effective(payload?.projectId), skills: [] } };
      if (tag === "provider.mcpSignIn.start") {
        signIns.push({ step: "start", server: payload.server, threadId: payload.threadId });
        return { value: { authorizationUrl: MCP_SIGN_IN_URL, signedInAt: null } };
      }
      if (tag === "provider.mcpSignIn.complete") {
        if (String(payload.callbackUrl) === "http://[" && !finishing.has(payload.server)) {
          finishing.add(payload.server);
          setTimeout(() => finishedByAgent.add(payload.server), 2000).unref?.();
        }
        // Like T3: a sign-in the agent finished on its own callback page succeeds before the address is read.
        if (finishedByAgent.has(payload.server)) return { value: { signedInAt: "2026-01-01T12:05:00.000Z" } };
        if (!/^https?:\/\/[^[]/.test(String(payload.callbackUrl)))
          return { error: "That isn't an address. Paste the whole address from your browser." };
        if (!/[?&]code=/.test(String(payload.callbackUrl)))
          return { error: `Couldn't finish the sign-in to ${payload.server}.` };
        signIns.push({ step: "complete", server: payload.server, threadId: payload.threadId });
        return { value: { signedInAt: "2026-01-01T12:05:00.000Z" } };
      }
      return null;
    },
  } satisfies FixtureInteractions;
}

// The All chats page and ⌘K (delivery 5). Three bots with chats of every kind: running, waiting on a question,
// failed, empty, archived (one far back, one on the same word), and threads that are not chats (an untagged one and a
// side chat) that say the same words, so a search must leave them out. Words to search: "pool" (several chats, several
// matches in one), "monitor", "kubernetes" (nothing). The files search finds `database.yml` for "pool" and "database".
export function seedAllChats({ threads, items }: { threads: FixtureThread[]; items: Map<string, FixtureItem[]> }) {
  const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
  const byId = (id: string) => threads.find((thread) => thread.id === id)!;
  const say = (thread: FixtureThread, lines: [string, string, number][]) => {
    const list = lines.map(([role, text, minutes], index): FixtureItem => {
      const at = ago(minutes);
      return {
        id: `${thread.id}-m${index}`,
        threadId: thread.id,
        ordinal: index + 1,
        type: role === "user" ? "user_message" : "assistant_message",
        status: "completed",
        runId: null,
        startedAt: at,
        completedAt: at,
        updatedAt: at,
        text,
      };
    });
    items.set(thread.id, list);
    const last = list.at(-1);
    if (last)
      thread.latestVisibleMessage = {
        id: last.id,
        role: last.type === "user_message" ? "user" : "assistant",
        text: last.text!,
        updatedAt: last.updatedAt,
      };
    thread.updatedAt = last?.updatedAt ?? thread.updatedAt;
  };
  const chat = (
    id: string,
    bot: string,
    title: string,
    lines: [string, string, number][],
    extra: Partial<FixtureThread> = {},
  ) => {
    const thread: FixtureThread = {
      ...byId(`thread-${bot}`),
      id,
      title,
      tags: ["kinbot:chat"],
      pendingRuntimeRequest: null,
      pinnedAt: null,
      archivedAt: null,
      latestVisibleMessage: null,
      lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: id },
      ...extra,
    };
    threads.push(thread);
    say(thread, lines);
    return thread;
  };
  say(byId("thread-alpha"), [
    ["user", "Remember: prod Postgres pool must stay at 20.", 60 * 24 * 40],
    ["assistant", "Noted. I will keep it at 20.", 60 * 24 * 40],
  ]);
  say(byId("thread-beta"), [
    ["user", "What is on my plate this week?", 90],
    ["assistant", "Two reviews and the login refactor.", 88],
  ]);
  say(byId("thread-gamma"), [["assistant", "Your sleep average was 7h 10m.", 60 * 26]]);
  chat("thread-ac-prod", "alpha", "Production server", [
    ["user", "Yesterday's deploy made the server slow. Can we roll it back?", 120],
    ["assistant", "Commit a3f9c21 dropped the Postgres pool from 20 to 5 connections.", 118],
    ["assistant", "database.yml pool: 5 is the line to revert.", 117],
    ["user", "Revert it and keep the pool at 20.", 100],
  ]);
  chat(
    "thread-ac-vps",
    "alpha",
    "Compare VPS providers",
    [
      ["user", "Which VPS is cheapest for a small API?", 30],
      ["assistant", "Checking Hetzner pricing…", 1],
    ],
    { status: "running", activeRunId: "run-ac-vps", activityRunStatus: "running" },
  );
  chat("thread-ac-monitor", "alpha", "Choose a monitor", [
    ["user", 'I need a 27" monitor for coding under $400.', 60 * 5],
    ["assistant", "Here are 3 that fit. All are 4K IPS with USB-C.", 60 * 5 - 2],
  ]);
  chat("thread-ac-kitchen", "alpha", "Kitchen renovation budget", [
    ["user", "Plan the kitchen budget.", 60 * 24 * 3],
    ["assistant", "4 phases, $18.4k total.", 60 * 24 * 3 - 5],
  ]);
  chat(
    "thread-ac-login",
    "beta",
    "Login refactor",
    [
      ["user", "Refactor the login flow.", 60 * 26],
      ["assistant", "Which session library?", 60 * 26 - 4],
    ],
    { pendingRuntimeRequest: { id: "request-ac-login", kind: "user_input", blocking: true }, status: "waiting" },
  );
  chat(
    "thread-ac-sales",
    "beta",
    "Black Friday traffic prep",
    [
      ["user", "How many connections do we need for the sale?", 60 * 24 * 21],
      ["assistant", "Raised the Postgres pool to 20 before the sale.", 60 * 24 * 21 - 3],
      ["assistant", "The pool stays at 20 until Monday.", 60 * 24 * 21 - 6],
    ],
    { archivedAt: ago(60 * 24 * 19) },
  );
  chat(
    "thread-ac-selfhost",
    "beta",
    "Self-hosting notes",
    [["assistant", "PgBouncer in transaction mode keeps the pool small.", 60 * 24 * 70]],
    { archivedAt: ago(60 * 24 * 68) },
  );
  chat(
    "thread-ac-health",
    "gamma",
    "Weekly health summary",
    [
      ["user", "Summarise my week.", 60 * 24 * 5],
      ["assistant", "Couldn't run: usage limit.", 60 * 24 * 5 - 1],
    ],
    { status: "failed" },
  );
  chat(
    "thread-ac-trip",
    "gamma",
    "Trip to Floripa",
    [
      ["user", "Plan 4 days in Florianópolis for Ana and me.", 60 * 24 * 40],
      ["assistant", "Saved the plan to your Library as floripa-march.md.", 60 * 24 * 40 - 2],
    ],
    { archivedAt: ago(60 * 24 * 38) },
  );
  chat("thread-ac-empty", "gamma", "New chat", []);
  // Not chats: they never show on the page, whatever they say.
  const routine: FixtureThread = {
    ...byId("thread-alpha"),
    id: "thread-ac-routine",
    title: "Daily digest",
    tags: [],
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: "thread-ac-routine" },
  };
  threads.push(routine);
  say(routine, [["assistant", "Digest: the pool is healthy.", 45]]);
  const side: FixtureThread = {
    ...byId("thread-alpha"),
    id: "thread-ac-side",
    title: "Side question",
    tags: [],
    lineage: {
      parentThreadId: "thread-ac-prod",
      relationshipToParent: "side",
      rootThreadId: "thread-ac-prod",
      sideChat: true,
    },
  };
  threads.push(side);
  say(side, [["user", "What is a pool?", 50]]);
}

// The Routines page (delivery 7; "06 · Routines" frames). Atlas, Dev, Finanças, Pesquisa and Saúde, and six routines,
// one in each state and each group: Daily brief on schedule, the inbox sweep running now, Check backups failed with
// "disk full", the weekly health summary waiting for an approval, Pay the bills on schedule and the paper summary (a
// webhook) paused. Times follow this machine's clock, so "Tomorrow 7:30 AM" is always tomorrow. The task calls the
// editor makes (save, Run now, the switch, delete) change the tasks, as T3 does, and `/fixture/interactions` lists them.
export const ROUTINES_SAMPLES: FixtureSample[] = [
  { slug: "alpha", name: "Atlas", shape: "sphere", color: "green", primary: true },
  { slug: "dev", name: "Dev", shape: "clover", color: "blue", primary: false },
  { slug: "financas", name: "Finanças", shape: "squircle", color: "orange", primary: false },
  { slug: "pesquisa", name: "Pesquisa", shape: "hex", color: "violet", primary: false },
  { slug: "saude", name: "Saúde", shape: "sparkle", color: "pink", primary: false },
];

type FixtureTask = Record<string, any>;
const HOUR_MS = 3_600_000;
/** A day on this machine's clock, `days` from today, at a time. */
const atLocal = (days: number, timeOfDay: string) => {
  const [hour, minute] = timeOfDay.split(":").map(Number);
  const at = new Date();
  at.setDate(at.getDate() + days);
  at.setHours(hour, minute, 0, 0);
  return at;
};
/** The next time a daily or weekly routine fires (`direction` 1) or last did (-1), by this machine's clock. */
const fireAt = (timeOfDay: string, weekdays: number[] | undefined, direction: 1 | -1) => {
  for (let day = 0; day < 9; day++) {
    const at = atLocal(day * direction, timeOfDay);
    if (
      (direction === 1 ? at.getTime() > Date.now() : at.getTime() <= Date.now()) &&
      (!weekdays?.length || weekdays.includes(at.getDay()))
    )
      return at.toISOString();
  }
  return null;
};
const nextRunFor = (schedule: FixtureTask): string | null =>
  schedule.type === "fixed_time"
    ? fireAt(schedule.timeOfDay, schedule.weekdays, 1)
    : schedule.type === "interval"
      ? new Date(Date.now() + schedule.everyMs).toISOString()
      : schedule.type === "once"
        ? Date.parse(schedule.runAt) > Date.now()
          ? schedule.runAt
          : null
        : null;

/** Like T3: a webhook's rules that a save doesn't name stay as they were; an empty list of filters is none. */
function keptSchedule(before: FixtureTask, next: FixtureTask): FixtureTask {
  if (next.type !== "webhook") return next;
  const { dedupe = before?.dedupe, filters = before?.filters, ...rest } = next;
  return { ...rest, ...(dedupe ? { dedupe } : {}), ...(filters?.length ? { filters } : {}) };
}

export function seedRoutines({
  threads,
  items,
  runs,
  model,
  withDigest = false,
  withTriggers = false,
}: {
  threads: FixtureThread[];
  items: Map<string, FixtureItem[]>;
  runs: Map<string, FixtureRun[]>;
  model: FixtureModel;
  /** a seventh routine whose history has every one of the five run states (#58); only the `routines` scenario has it. */
  withDigest?: boolean;
  /** The routines of section 49 instead: ones that start when something happens, and a week of runs. */
  withTriggers?: boolean;
}) {
  const byId = (id: string) => threads.find((thread) => thread.id === id)!;
  const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
  const calls: Record<string, unknown>[] = [];
  const requests = new Map<string, FixtureRequest[]>();
  // A conversation of its own for a routine. It is a thread of the bot's project, with a run in the state the frame needs.
  const conversation = (id: string, bot: FixtureThread, title: string) => {
    const thread: FixtureThread = {
      ...bot,
      id,
      title,
      pendingRuntimeRequest: null,
      lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: id },
    };
    threads.push(thread);
    items.set(id, []);
    runs.set(id, []);
    return thread;
  };
  /** One run of a routine in a thread: the dispatched message names the task, as T3 does. */
  const run = (
    thread: FixtureThread,
    taskId: string,
    prompt: string,
    status: string,
    startedAt: string,
    completedAt: string | null,
    extra: Partial<FixtureThread> = {},
    ranOn: FixtureModel = model,
    dispatched?: string,
  ) => {
    const live = status === "running" || status === "waiting";
    const id = `run-${thread.id}-${runs.get(thread.id)!.length + 1}`;
    const messageId = dispatched ?? `${id}-message`;
    runs.get(thread.id)!.push({
      id,
      userMessageId: messageId,
      threadId: thread.id,
      ordinal: runs.get(thread.id)!.length + 1,
      status,
      requestedAt: startedAt,
      startedAt,
      completedAt,
      modelSelection: ranOn,
    });
    items.get(thread.id)!.push({
      id: messageId,
      threadId: thread.id,
      runId: id,
      type: "user_message",
      ordinal: items.get(thread.id)!.length + 1,
      status: "completed",
      startedAt,
      completedAt: startedAt,
      updatedAt: startedAt,
      text: prompt,
      messageId,
      scheduledTaskId: taskId,
      createdBy: "user",
      creationSource: "web",
      attachments: [],
    } as FixtureItem);
    // The newest run is the thread's: what the Work overview reads.
    Object.assign(thread, {
      status,
      latestRunId: id,
      activeRunId: live ? id : null,
      latestRunStartedAt: startedAt,
      latestRunCompletedAt: completedAt,
      updatedAt: completedAt ?? startedAt,
      ...extra,
    });
    return id;
  };
  const task = (
    id: string,
    title: string,
    bot: FixtureThread,
    schedule: FixtureTask,
    extra: FixtureTask = {},
  ): FixtureTask => ({
    id,
    title,
    prompt: `${title}.`,
    enabled: true,
    schedule,
    projectId: bot.projectId,
    threadId: bot.id,
    threadMode: "continue",
    workspaceStrategy: { type: "root" },
    modelSelection: model,
    runtimeMode: "approval-required",
    interactionMode: "default",
    nextRunAt: nextRunFor(schedule),
    lastRunAt: null,
    lastRunStatus: null,
    lastRunError: null,
    runCount: 0,
    createdBy: "user",
    creationSource: "web",
    ...extra,
  });

  const atlas = byId("thread-alpha"),
    dev = byId("thread-dev"),
    financas = byId("thread-financas"),
    pesquisa = byId("thread-pesquisa"),
    saude = byId("thread-saude");
  const weekdays = [1, 2, 3, 4, 5];
  const brief = task(
    "routine-brief",
    "Daily brief",
    atlas,
    { type: "fixed_time", timeOfDay: "07:30", weekdays },
    {
      runCount: 42,
      lastRunAt: fireAt("07:30", weekdays, -1),
      lastRunStatus: "succeeded",
      prompt:
        "Read my calendar, unread email and the Florianópolis weather. Send a short brief with what needs action today, most urgent first.",
    },
  );
  // Its runs happen in Atlas's chat: four of them for the History tab, the newest two finished and the one before failed. The
  // oldest started 12 minutes late (#299: the fixture's journal says there was no internet then). Their messages carry T3's
  // own id, `scheduled-task-message:<task>:<ms>:scheduled`, so the gateway knows each was scheduled and when.
  (
    [
      ["completed", 1, "07:30"],
      ["completed", 2, "07:30"],
      ["failed", 3, "07:30"],
      ["completed", 6, "07:42"],
    ] as const
  ).forEach(([status, back, time], index) => {
    const at = atLocal(-back, time).toISOString();
    const message = `scheduled-task-message:${brief.id}:${Date.parse(at)}:scheduled`;
    runs.get(atlas.id)!.unshift({
      id: `run-brief-${back}`,
      userMessageId: message,
      threadId: atlas.id,
      ordinal: 4 - index,
      status,
      requestedAt: at,
      startedAt: at,
      completedAt: at,
      modelSelection: model,
    });
    items.get(atlas.id)!.push({
      id: message,
      threadId: atlas.id,
      runId: `run-brief-${back}`,
      type: "user_message",
      ordinal: 100 + back,
      status: "completed",
      startedAt: at,
      completedAt: at,
      updatedAt: at,
      text: brief.prompt,
      messageId: message,
      scheduledTaskId: brief.id,
      createdBy: "user",
      creationSource: "web",
      attachments: [],
    } as FixtureItem);
  });

  const sweepThread = conversation("thread-routine-sweep", atlas, "Afternoon inbox sweep");
  const sweep = task(
    "routine-sweep",
    "Afternoon inbox sweep",
    atlas,
    { type: "fixed_time", timeOfDay: "16:00" },
    {
      threadId: sweepThread.id,
      runCount: 118,
      lastRunAt: ago(40_000),
      lastRunStatus: "running",
      prompt: "Sweep my inbox: archive what is read, and list what needs an answer.",
    },
  );
  run(sweepThread, sweep.id, sweep.prompt, "running", ago(40_000), null);

  const backupsThread = conversation("thread-routine-backups", dev, "Check backups");
  const failedAt = fireAt("03:15", undefined, -1)!;
  const backups = task(
    "routine-backups",
    "Check backups",
    dev,
    { type: "fixed_time", timeOfDay: "03:15" },
    {
      threadId: null,
      threadMode: "new_thread",
      runCount: 61,
      lastRunAt: failedAt,
      lastRunStatus: "succeeded",
      prompt: "Check that the backup finished and how full the disk is.",
    },
  );
  run(
    backupsThread,
    backups.id,
    backups.prompt,
    "failed",
    failedAt,
    new Date(Date.parse(failedAt) + 60_000).toISOString(),
    { lastError: "disk full" },
  );

  const healthThread = conversation("thread-routine-health", saude, "Weekly health summary");
  const health = task(
    "routine-health",
    "Weekly health summary",
    saude,
    { type: "fixed_time", timeOfDay: "08:00", weekdays: [0] },
    {
      threadId: healthThread.id,
      runCount: 17,
      lastRunAt: ago(2 * 60_000),
      lastRunStatus: "succeeded",
      prompt: "Summarize my week from the Apple Health export: sleep, steps and workouts.",
    },
  );
  const healthRun = run(healthThread, health.id, health.prompt, "waiting", ago(2 * 60_000), null);
  const request: FixtureRequest = {
    id: "request-routine-health",
    kind: "command",
    status: "pending",
    responseCapability: { type: "live", providerSessionId: "fixture-session" },
    createdAt: ago(2 * 60_000),
    resolvedAt: null,
  };
  requests.set(healthThread.id, [request]);
  healthThread.pendingRuntimeRequest = { id: request.id, kind: "command", blocking: true };
  items.get(healthThread.id)!.push({
    id: "card-routine-health",
    threadId: healthThread.id,
    runId: healthRun,
    ordinal: 2,
    type: "approval_request",
    status: "waiting",
    startedAt: request.createdAt,
    updatedAt: request.createdAt,
    completedAt: null,
    requestId: request.id,
    requestKind: "command",
    title: "Read your Apple Health export",
    prompt: "cat ~/Health/export.xml",
    options: [
      { decision: "accept", label: "Allow once" },
      { decision: "decline", label: "Deny" },
    ],
  } as FixtureItem);

  const bills = task(
    "routine-bills",
    "Pay the bills",
    financas,
    { type: "interval", everyMs: 30 * 24 * HOUR_MS },
    {
      runCount: 11,
      lastRunAt: ago(18 * 24 * HOUR_MS),
      lastRunStatus: "succeeded",
      nextRunAt: new Date(Date.now() + 12 * 24 * HOUR_MS).toISOString(),
      prompt: "Pay the bills that are due and tell me the total.",
    },
  );
  const papers = task(
    "routine-papers",
    "Summarize new papers",
    pesquisa,
    { type: "webhook", signature: null },
    {
      enabled: false,
      threadId: null,
      threadMode: "new_thread",
      nextRunAt: null,
      runCount: 9,
      lastRunAt: ago(5 * 24 * HOUR_MS),
      lastRunStatus: "succeeded",
      prompt: "Summarize the paper this request is about in five lines.",
      webhook: { path: "hooks/r_7f3a", url: "https://bot.local/hooks/r_7f3a", hasSecret: true },
    },
  );

  const tasks: FixtureTask[] = [brief, sweep, backups, health, bills, papers];
  if (withDigest) {
    // (#58) "Morning digest" has been ok, quiet, failed and run twice for one slot, and its time just passed with nothing
    // run: T3 still says its next run was 3 hours ago, and the gateway reads that as missed when it starts.
    const digestThread = conversation("thread-routine-digest", atlas, "Morning digest");
    const digestPrompt = "Read the overnight email and send a short digest. If nothing needs me, reply (pass).";
    const DAY_MS = 24 * HOUR_MS;
    const slot = (days: number, extraMs = 0) => ago(days * DAY_MS + 3 * HOUR_MS - extraMs);
    const finish = (startedAt: string) => new Date(Date.parse(startedAt) + 90_000).toISOString();
    const digestRun = (
      days: number,
      status: string,
      over: { extraMs?: number; reply?: string; lastError?: string | null } = {},
    ) => {
      const startedAt = slot(days, over.extraMs ?? 0);
      const id = run(digestThread, "routine-digest", digestPrompt, status, startedAt, finish(startedAt), {
        lastError: over.lastError ?? null,
      });
      if (over.reply)
        items.get(digestThread.id)!.push({
          id: `${id}-reply`,
          threadId: digestThread.id,
          runId: id,
          ordinal: items.get(digestThread.id)!.length + 1,
          type: "assistant_message",
          status: "completed",
          startedAt,
          completedAt: finish(startedAt),
          updatedAt: finish(startedAt),
          text: over.reply,
        } as FixtureItem);
      return id;
    };
    digestRun(7, "completed", { reply: "Three emails need an answer today." });
    digestRun(6, "completed", { reply: "Nothing new overnight. (pass)" });
    digestRun(5, "failed", { lastError: "rate limited" });
    digestRun(4, "completed", { reply: "Two emails need an answer." });
    digestRun(3, "completed", { reply: "One email needs an answer." });
    digestRun(3, "completed", { extraMs: 70_000, reply: "One email needs an answer." }); // the same slot, run again a minute later
    digestRun(1, "completed", { reply: "Four emails need an answer." });
    // T3 was off at 06:30, came back late and passed the slot over, as it does: the next run moves on, the last run stays, and it
    // writes its own words on the task (the gateway, away at the time, reads them as a miss when it starts).
    tasks.push(
      task(
        "routine-digest",
        "Morning digest",
        atlas,
        { type: "fixed_time", timeOfDay: "06:30" },
        {
          threadId: null,
          threadMode: "new_thread",
          runCount: 7,
          prompt: digestPrompt,
          lastRunAt: slot(1),
          lastRunStatus: "failed",
          lastRunError: T3_MISSED_ERROR,
          updatedAt: ago(3 * HOUR_MS),
          nextRunAt: new Date(Date.now() + 21 * HOUR_MS).toISOString(),
        },
      ),
    );
  }
  /** The answer of a run, after its message. */
  const answer = (threadId: string, runId: string, text: string, at: string) =>
    items.get(threadId)!.push({
      id: `${runId}-reply`,
      threadId,
      runId,
      ordinal: items.get(threadId)!.length + 1,
      type: "assistant_message",
      status: "completed",
      startedAt: at,
      completedAt: at,
      updatedAt: at,
      text,
    } as FixtureItem);
  if (withTriggers)
    tasks.splice(
      0,
      tasks.length,
      ...triggerRoutines({
        bots: { atlas, dev, financas, pesquisa, saude },
        task,
        run,
        conversation,
        say: (thread, runId, text, at) => answer(thread.id, runId, text, at),
        did: (thread, runId, title, at, failed) =>
          items.get(thread.id)!.push({
            id: `${runId}-${items.get(thread.id)!.length}`,
            threadId: thread.id,
            runId,
            ordinal: items.get(thread.id)!.length + 1,
            type: "command_execution",
            status: failed ? "failed" : "completed",
            title,
            input: "./backup.sh",
            output: "",
            startedAt: at,
            completedAt: at,
            updatedAt: at,
          } as FixtureItem),
        at: atLocal,
      }),
    );
  for (const one of tasks)
    if (one.schedule.type === "webhook" && withTriggers)
      one.webhook = {
        path: `/api/hooks/${one.id}/token`,
        url: `https://bot.local/api/hooks/${one.id}/token`,
        hasSecret: false,
      };
  /** The calls a webhook routine took, by key: T3 runs one key once (`dedupe`). */
  const keys = new Set<string>();
  let stuck = false;
  let created = 0;
  const known = (id: string) => tasks.find((candidate) => candidate.id === id);
  return {
    tasks,
    requests,
    armFailure: () => false,
    inspect: () => ({ tasks, calls }),
    stick: (on: boolean) => void (stuck = on),
    /** T3 deletes with a conversation every routine bound to it (`deleteForThread`). */
    threadGone(threadId: string) {
      for (const one of tasks.filter((each) => each.threadId === threadId)) tasks.splice(tasks.indexOf(one), 1);
    },
    /** A call to a webhook routine's address, as T3 takes one: the status it answers. */
    hook(id: string, body: string): number {
      const found = known(id);
      if (!found || found.schedule.type !== "webhook") return 404;
      if (!found.enabled) return 409;
      const sent = JSON.parse(body || "{}") as { key?: string; about?: string };
      if (found.schedule.filters?.length) return 202; // Taken, and nothing runs: none of Kinbot's calls pass another's filter
      const key = `${id} ${found.schedule.dedupe?.replayKey ? sent.key : ""}`;
      calls.push({ tag: "hook", id, ...sent });
      if (found.schedule.dedupe?.replayKey && sent.key && keys.has(key)) return 202;
      keys.add(key);
      const thread = threads.find((entry) => entry.id === found.threadId)!;
      const at = new Date().toISOString();
      const prompt = String(found.prompt).replace("{{body.about}}", `<webhook-data>${sent.about ?? ""}</webhook-data>`);
      const message = `scheduled-task-message:${id}:webhook:delivery:${keys.size}`;
      const runId = run(thread, id, prompt, "completed", at, at, {}, undefined, message);
      answer(thread.id, runId, "Ficou decidido: pagar a AWS hoje (Ana) e revisar a planilha até sexta (Bruno).", at);
      Object.assign(found, { lastRunAt: at, lastRunStatus: "succeeded", runCount: found.runCount + 1 });
      return 202;
    },
    respond(tag: string, payload: any): FixtureResponse | null {
      if (tag === "orchestration.dispatchCommand" && payload.type === "runtime-request.respond") {
        const thread = threads.find((entry) => entry.id === payload.threadId);
        const pending = thread && requests.get(thread.id)?.find((entry) => entry.id === payload.requestId);
        if (!thread || !pending || pending.status !== "pending") return { error: "Unknown routine request" };
        pending.status = "resolved";
        thread.pendingRuntimeRequest = null;
        Object.assign(thread, {
          status: "completed",
          activeRunId: null,
          latestRunCompletedAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        });
        const finished = runs.get(thread.id)!.at(-1)!;
        Object.assign(finished, { status: "completed", completedAt: thread.updatedAt });
        calls.push({ tag: payload.type, threadId: thread.id });
        return { ok: true };
      }
      if (tag === "scheduledTasks.upsert" && stuck) return { error: "Couldn't save the schedule task." };
      if (tag === "scheduledTasks.upsert") {
        const found = payload.id ? known(payload.id) : null;
        if (payload.id && !found) return { error: "Unknown fixture routine." };
        if (
          payload.threadMode !== undefined &&
          !["new_thread", "continue", "fresh_session"].includes(payload.threadMode)
        )
          return { error: "Unknown thread mode." };
        const target =
          found ??
          task(`routine-new-${++created}`, payload.title, atlas, payload.schedule, {
            projectId: payload.projectId,
            threadId: payload.threadId,
          });
        // Like T3: an omitted mode keeps the stored one.
        Object.assign(target, {
          title: payload.title,
          prompt: payload.prompt,
          enabled: payload.enabled,
          schedule: keptSchedule(target.schedule, payload.schedule),
          projectId: payload.projectId,
          threadId: payload.threadId,
          threadMode: payload.threadMode ?? target.threadMode,
          modelSelection: payload.modelSelection ?? target.modelSelection,
          runtimeMode: payload.runtimeMode ?? target.runtimeMode,
          createdBy: found ? target.createdBy : payload.createdBy,
          creationSource: payload.creationSource ?? target.creationSource,
        });
        target.nextRunAt = target.enabled ? nextRunFor(target.schedule) : null;
        if (target.schedule.type === "webhook" && !target.webhook)
          target.webhook = {
            path: withTriggers ? `/api/hooks/${target.id}/token` : `hooks/${target.id}`,
            url: `https://bot.local/hooks/${target.id}`,
            hasSecret: false,
          };
        if (!found) tasks.push(target);
        calls.push({
          tag,
          id: target.id,
          created: !found,
          title: target.title,
          prompt: target.prompt,
          schedule: target.schedule,
          enabled: target.enabled,
          threadId: target.threadId,
          threadMode: target.threadMode,
        });
        return { ok: true, value: { task: target }, tasks: true };
      }
      if (tag === "scheduledTasks.setEnabled") {
        const found = known(payload?.id);
        if (!found || typeof payload.enabled !== "boolean") return { error: "Unknown fixture routine." };
        found.enabled = payload.enabled;
        found.nextRunAt = found.enabled ? nextRunFor(found.schedule) : null;
        calls.push({ tag, id: found.id, enabled: found.enabled });
        return { ok: true, value: { task: found }, tasks: true };
      }
      if (tag === "scheduledTasks.runNow") {
        const found = known(payload?.id);
        if (!found) return { error: "Unknown fixture routine." };
        if (found.schedule.type === "webhook")
          return { error: "Webhook routines run when their sender calls the private URL." };
        Object.assign(found, {
          lastRunAt: new Date().toISOString(),
          lastRunStatus: "succeeded",
          runCount: found.runCount + 1,
        });
        // (#71) T3 sends a bound routine's message without a model, so the run is on the thread's model at that moment; a routine
        // that starts a new thread each run launches it on the task's model (read from T3's scheduler, `sendBound` and `launch`).
        const bound = found.threadId ? threads.find((entry) => entry.id === found.threadId) : undefined;
        const ranOn = (bound ? bound.modelSelection : found.modelSelection) as FixtureModel;
        const startedAt = new Date().toISOString();
        const home =
          bound ??
          conversation(
            `thread-run-${found.id}-${found.runCount}`,
            threads.find((entry) => entry.projectId === found.projectId)!,
            found.title,
          );
        run(
          home,
          found.id,
          found.prompt,
          "completed",
          startedAt,
          startedAt,
          {},
          ranOn,
          `scheduled-task-message:${found.id}:${Date.parse(startedAt)}:manual`,
        );
        calls.push({ tag, id: found.id, ranOn });
        return { ok: true, value: { task: found }, tasks: true };
      }
      if (tag === "scheduledTasks.delete") {
        const index = tasks.findIndex((candidate) => candidate.id === payload?.id);
        if (index < 0) return { error: "Unknown fixture routine." };
        tasks.splice(index, 1);
        calls.push({ tag, id: payload.id });
        return { ok: true, value: { id: payload.id }, tasks: true };
      }
      return null;
    },
  } satisfies FixtureInteractions & {
    tasks: FixtureTask[];
    hook(id: string, body: string): number;
    threadGone(threadId: string): void;
    stick(on: boolean): void;
  };
}

// The Home page (delivery 7). Needs you's four waiting things (an approval, a question, a chat's approval, a failed
// run) and a chat that is working, with the last words each chat shows on Home, three more chats, and routines that
// ran today, are next and come later. To reach the all-calm frame: answer the three requests on Needs you, archive the
// failed chat on All chats and stop the working one. The first-time frame is the `home-first-time` scenario (no bots).
export function seedHome({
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
  const interactions = seedNeedsYou({ threads, items, runs, model });
  const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
  const byId = (id: string) => threads.find((thread) => thread.id === id)!;
  const say = (thread: FixtureThread, text: string, minutes: number) => {
    const at = ago(minutes);
    thread.latestVisibleMessage = { id: `${thread.id}-last`, role: "assistant", text, updatedAt: at };
    thread.updatedAt = at;
  };
  const chat = (
    id: string,
    bot: string,
    title: string,
    text: string,
    minutes: number,
    extra: Partial<FixtureThread> = {},
  ) => {
    const thread: FixtureThread = {
      ...byId(`thread-${bot}`),
      id,
      title,
      tags: ["kinbot:chat"],
      pendingRuntimeRequest: null,
      pinnedAt: null,
      status: "idle",
      activeRunId: null,
      activityRunStatus: null,
      lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: id },
      ...extra,
    };
    threads.push(thread);
    items.set(id, []);
    runs.set(id, []);
    say(thread, text, minutes);
    return thread;
  };
  // The failed run is a chat, so it can be put away on All chats; Gamma's own conversation is quiet again.
  const gamma = byId("thread-gamma");
  Object.assign(gamma, {
    title: "Gamma",
    status: "idle",
    latestRunId: null,
    activeRunId: null,
    latestRunStartedAt: undefined,
    latestRunCompletedAt: ago(60 * 24 * 3),
    updatedAt: ago(60 * 24 * 3),
  });
  runs.set(gamma.id, []);
  // Needs you's failed routine run ("Try again") belongs to that page; Home has its own failed chat instead.
  const routineRun = threads.findIndex((thread) => thread.id === "thread-needs-routine");
  if (routineRun >= 0) threads.splice(routineRun, 1);
  const failedAt = ago(3 * 60);
  chat("thread-home-health", "gamma", "Weekly health summary", "Couldn't run: usage limit.", 3 * 60, {
    status: "failed",
    latestRunId: "run-home-health",
    latestRunStartedAt: failedAt,
    latestRunCompletedAt: failedAt,
  });
  runs.set("thread-home-health", [
    {
      id: "run-home-health",
      ordinal: 1,
      status: "failed",
      requestedAt: failedAt,
      startedAt: failedAt,
      completedAt: failedAt,
      modelSelection: model,
    },
  ]);
  say(byId("thread-alpha"), "I can revert the pool change on prod. Want me to run it?", 2);
  say(byId("thread-beta"), "Which session library?", 60);
  say(byId("thread-chat-backups"), "I found 14 old snapshots that free 140 GB.", 18);
  say(byId("thread-chat-papers"), "Reading paper 7 of 12…", 8);
  chat("thread-home-vps", "alpha", "Compare VPS providers", "Hetzner CX32 is 40% cheaper.", 100);
  chat("thread-home-tax", "gamma", "Tax return 2027", "8 of 11 documents found.", 60 * 26);
  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);
  const ranToday = (minute: number) => new Date(startOfToday.getTime() + minute * 60_000).toISOString();
  const later = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();
  const tomorrow = new Date(startOfToday.getTime() + 24 * 3_600_000 + 7.5 * 3_600_000).toISOString();
  const task = (id: string, title: string, bot: string, extra: Record<string, unknown>) => ({
    id,
    title,
    prompt: `${title}.`,
    enabled: true,
    schedule: { type: "fixed_time", timeOfDay: "07:30" },
    projectId: `project-${bot}`,
    threadId: null,
    nextRunAt: tomorrow,
    lastRunAt: null,
    lastRunStatus: null,
    runCount: 4,
    ...extra,
  });
  const tasks = [
    task("home-brief", "Daily brief", "alpha", { lastRunAt: ranToday(1), lastRunStatus: "completed" }),
    task("home-backups", "Check backups", "beta", { lastRunAt: ranToday(2), lastRunStatus: "completed" }),
    task("home-health", "Weekly health", "gamma", { lastRunAt: ranToday(3), lastRunStatus: "failed" }),
    task("home-sweep", "Afternoon inbox sweep", "alpha", {
      nextRunAt: later(38),
      lastRunAt: ranToday(4),
      lastRunStatus: "completed",
    }),
    task("home-price", "Monitor price watch", "alpha", { nextRunAt: later(180) }),
  ];
  return {
    ...interactions,
    tasks,
    inspect: () => ({ ...(interactions.inspect() as object), scenario: "home" }),
  } satisfies FixtureInteractions & { tasks: unknown[] };
}
