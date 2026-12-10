// The questions scenario (issue #227, board 38): Alpha's chat, and a control that puts each state of the board's state sheet in
// front of the app (one question, several choices, several questions, text only, a long list, two waiting, a computer to take
// over, a question that can be dismissed, a helper asking, the receipts after). Synthetic data only: no provider runs, and
// an answer only changes the scripted request.
//   POST /fixture/questions/show  {"state": "single" | "multi" | "steps" | "text" | "long" | "queue" | "takeover" | "dismissable"
//                                  | "helper" | "expired" | "elsewhere" | "arrive" | "none", "thread"?: "thread-alpha", "failNext"?: true,
//                                  "attachments"?: false}
import type {
  FixtureInteractions,
  FixtureItem,
  FixtureQuestion,
  FixtureRequest,
  FixtureResponse,
  FixtureThread,
} from "./fixture-scenarios.mts";

export const QUESTION_STATES = [
  "single",
  "multi",
  "steps",
  "text",
  "long",
  "queue",
  "takeover",
  "dismissable",
  "helper",
  "expired",
  "elsewhere",
  "arrive",
  "none",
] as const;
type State = (typeof QUESTION_STATES)[number];

const DOMAIN: FixtureQuestion = {
  id: "when",
  header: "Domain",
  question: "When should I switch the domain?",
  options: [
    { label: "As soon as the test passes", description: "Takes about 5 minutes", value: "now" },
    { label: "Tonight at 2:00", description: "Almost nobody visits at that hour", value: "night" },
    { label: "Just let me know", description: "You decide later", value: "later" },
  ],
  allowCustomAnswer: true,
};
const COPY: FixtureQuestion = {
  id: "copy",
  question: "What should I copy to the new server?",
  header: "Copy",
  multiSelect: true,
  options: [
    { label: "Site files", description: "2.4 GB", value: "files" },
    { label: "Database", description: "With the orders up to today", value: "db" },
    { label: "Old e-mails", description: "About 40 minutes more", value: "mail" },
  ],
  allowCustomAnswer: true,
};
const LONG_OPTIONS = [
  [
    "Main production server, São Paulo, 16 GB dedicated plan",
    "Already hosts 4 sites and a database, with 38% of the space free",
  ],
  ["Staging, New York", "Empty"],
  ["Backup, Frankfurt", "Only copies"],
  ["Old shop, Miami", "Expires in 12 days"],
  ["Ana's tests", "Turned off"],
  ["Archive, Tokyo", "Cold storage, 6 TB"],
  ["Media, Lisbon", "Images and video for the three sites"],
  ["Mail, Amsterdam", "Delivers the shop's receipts"],
  ["Monitoring, Dublin", "Watches every server on this list"],
  ["Sandbox, Toronto", "Resets every night"],
  ["Spare, Sydney", "Never used"],
].map(([label, description], index) => ({ label, description, value: `server-${index}` }));

export function seedQuestions({
  threads,
  items,
  stamp,
}: {
  threads: FixtureThread[];
  items: Map<string, FixtureItem[]>;
  stamp: string;
}): FixtureInteractions & { show(body: unknown): boolean } {
  const requests = new Map<string, FixtureRequest[]>(threads.map(({ id }) => [id, []]));
  const original = new Map(
    threads.map((thread) => [thread.id, { title: thread.title, lineage: { ...thread.lineage } }]),
  );
  const targets = new Map<string, { item: FixtureItem; request: FixtureRequest }>();
  let tick = 0;
  let counter = 0;
  let failNext = false;
  let attachments = true;
  const now = () => new Date(Date.now() - 60_000 + ++tick * 1000).toISOString();
  const updateShell = () => {
    for (const thread of threads) {
      const pending = (requests.get(thread.id) ?? []).find((request) => request.status === "pending");
      thread.pendingRuntimeRequest = pending ? { id: pending.id, kind: pending.kind, blocking: true } : null;
      thread.status = pending ? "running" : thread.status;
    }
  };

  const clear = (threadId: string) => {
    for (const [id, target] of targets)
      if (target.item.threadId === threadId) {
        targets.delete(id);
        const list = items.get(threadId)!;
        const index = list.indexOf(target.item);
        if (index >= 0) list.splice(index, 1);
        const asked = requests.get(threadId)!;
        asked.splice(asked.indexOf(target.request), 1);
        const echo = list.findIndex((entry) => entry.messageId === `async-answer:${id}`);
        if (echo >= 0) list.splice(echo, 1);
      }
  };
  const ask = (threadId: string, questions: FixtureQuestion[], message = false) => {
    const id = `fixture-ask-${++counter}`;
    const ordinal = Math.max(0, ...items.get(threadId)!.map((entry) => entry.ordinal)) + 1;
    const at = now();
    const item: FixtureItem = {
      id: `${id}-item`,
      threadId,
      ordinal,
      type: "user_input_request",
      runId: null,
      nodeId: `node-${id}`,
      requestId: id,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      status: "waiting",
      title: null,
      startedAt: at,
      completedAt: null,
      updatedAt: at,
      questions,
    };
    const request: FixtureRequest = {
      id,
      nodeId: item.nodeId,
      providerTurnId: null,
      nativeRequestRef: null,
      kind: "user_input",
      status: "pending",
      responseCapability: message ? { type: "message" } : { type: "live", providerSessionId: "fixture-session" },
      createdAt: at,
      resolvedAt: null,
    };
    items.get(threadId)!.push(item);
    requests.get(threadId)!.push(request);
    targets.set(id, { item, request });
    return { item, request };
  };
  const settle = (id: string, answers: Record<string, unknown>) => {
    const target = targets.get(id)!;
    const at = now();
    Object.assign(target.item, { status: "completed", completedAt: at, updatedAt: at });
    Object.assign(target.request, { status: "resolved", resolvedAt: at, answers: structuredClone(answers) });
    target.item.questionAnswer = {
      requestId: id,
      answers: structuredClone(answers),
      attachmentsByQuestionId: {},
      questionTextById: Object.fromEntries(target.item.questions!.map((question) => [question.id, question.question])),
    };
  };

  const show = (body: unknown) => {
    const request = body as { state?: State; thread?: string; failNext?: boolean; attachments?: boolean };
    if (!request || !QUESTION_STATES.includes(request.state as State)) return false;
    // "room:<title>:<bot>": the thread a room made for that bot (its title holds the room's name)
    const room = /^room:(.+):([a-z0-9-]+)$/.exec(request.thread ?? "");
    const project = room ? threads.find((candidate) => candidate.id === `thread-${room[2]}`)?.projectId : undefined;
    const found = room
      ? threads.find((candidate) => candidate.title.includes(room[1]) && candidate.projectId === project)?.id
      : (request.thread ?? "thread-alpha");
    if (!found || !threads.some((candidate) => candidate.id === found)) return false;
    const threadId = found;
    if (!requests.has(threadId)) requests.set(threadId, []);
    if (!original.has(threadId)) {
      const thread = threads.find((candidate) => candidate.id === threadId)!;
      original.set(threadId, { title: thread.title, lineage: { ...thread.lineage } });
    }
    failNext = request.failNext === true;
    if (typeof request.attachments === "boolean") attachments = request.attachments;
    const state = request.state as State;
    if (state === "elsewhere") {
      // The question is answered from another screen (the phone, T3, Needs you): this one only hears about it.
      const open = (requests.get(threadId) ?? []).find((candidate) => candidate.status === "pending");
      if (open) settle(open.id, { [targets.get(open.id)!.item.questions![0].id]: "Answered on the phone" });
    } else if (state === "arrive") {
      ask(threadId, [{ ...DOMAIN, id: `late-${counter}`, question: "One more thing: should I keep the old plan?" }]);
    } else {
      clear(threadId);
      Object.assign(
        threads.find((candidate) => candidate.id === threadId)!,
        structuredClone(original.get(threadId)!),
      );
      if (state === "single") ask(threadId, [DOMAIN]);
      else if (state === "multi") ask(threadId, [COPY]);
      else if (state === "steps")
        ask(threadId, [
          {
            id: "who",
            question: "Who do I tell when it's done?",
            options: [
              { label: "Only you", value: "you" },
              { label: "The shop team", description: "Ana, Pedro and 4 more", value: "team" },
              { label: "Nobody", value: "nobody" },
            ],
            allowCustomAnswer: true,
          },
          { ...COPY, id: "copy2" },
          {
            id: "address",
            question: "Which address do I use for the new site?",
            header: "Address",
            options: [],
            allowCustomAnswer: true,
          },
        ]);
      else if (state === "text")
        ask(threadId, [
          {
            id: "address",
            question: "Which address do I use for the new site?",
            header: "For example, shop.example.com",
            options: [],
            allowCustomAnswer: true,
          },
        ]);
      else if (state === "long")
        ask(threadId, [
          {
            id: "server",
            question:
              "On which of the servers you have already hired should I install the new store, given what each one holds today?",
            options: LONG_OPTIONS,
            allowCustomAnswer: true,
          },
        ]);
      else if (state === "queue") {
        ask(threadId, [DOMAIN]);
        ask(threadId, [{ ...COPY, id: "copy-queue" }]);
      } else if (state === "takeover")
        ask(threadId, [
          {
            id: "signin",
            question:
              "I need you to sign in to the bank: please take over the computer and then tell me when it is done.",
            options: [
              { label: "Done, I signed in", value: "done" },
              { label: "I can't right now", value: "later" },
            ],
            allowCustomAnswer: true,
          },
        ]);
      else if (state === "dismissable") ask(threadId, [DOMAIN], true);
      else if (state === "expired") {
        // The request ran out: it can't be answered, and its options can still go as a message
        const { item, request: expired } = ask(threadId, [DOMAIN], true);
        Object.assign(item, { status: "expired", completedAt: now() });
        Object.assign(expired, { status: "expired", resolvedAt: now() });
      } else if (state === "helper") {
        const thread = threads.find((candidate) => candidate.id === threadId)!;
        thread.title = "Vultr";
        thread.lineage = {
          parentThreadId: "thread-beta",
          relationshipToParent: "subagent",
          rootThreadId: "thread-beta",
        };
        ask(threadId, [
          {
            ...DOMAIN,
            id: "plan",
            question: "Which plan should I compare?",
            options: [
              { label: "The 4 GB one", description: "Close to the one you have", value: "4" },
              { label: "The 8 GB one", description: "Double the current", value: "8" },
            ],
          },
        ]);
      }
    }
    updateShell();
    return true;
  };

  return {
    requests,
    get capabilities() {
      return { questionAttachments: attachments };
    },
    inspect: () => ({
      fixtureOnly: true,
      scenario: "questions",
      attachments,
      targets: [...targets].map(([id, { item, request }]) => ({
        id,
        threadId: item.threadId,
        status: request.status,
        answers: request.answers ?? null,
        attachments:
          (item.questionAnswer as { attachmentsByQuestionId?: unknown } | undefined)?.attachmentsByQuestionId ?? null,
      })),
    }),
    armFailure() {
      failNext = true;
      return true;
    },
    show,
    respond(tag: string, payload: any): FixtureResponse | null {
      if (tag !== "orchestration.dispatchCommand") return null;
      const dismiss = payload?.type === "thread.user-input.dismiss";
      if (!dismiss && payload?.type !== "runtime-request.respond") return null;
      const target = targets.get(payload.requestId);
      if (!target || target.item.threadId !== payload.threadId) return { error: "Unknown fixture question." };
      if (target.request.status !== "pending") return { error: "Fixture question already answered or terminal." };
      if (failNext) {
        failNext = false;
        return { error: "Synthetic fixture response failed once. Try again." };
      }
      if (dismiss) {
        if (target.request.responseCapability.type !== "message")
          return { error: "This fixture question needs an answer." };
        const at = now();
        Object.assign(target.item, { status: "cancelled", completedAt: at, updatedAt: at });
        Object.assign(target.request, { status: "resolved", resolvedAt: at, decision: "cancel" });
      } else {
        if (typeof payload.answers !== "object" || payload.answers === null)
          return { error: "Fixture question requires answers." };
        if (payload.attachmentsByQuestionId !== undefined && !attachments)
          return { error: "This T3 doesn't take files with an answer." };
        settle(payload.requestId, payload.answers);
        if (payload.attachmentsByQuestionId)
          (target.item.questionAnswer as { attachmentsByQuestionId: unknown }).attachmentsByQuestionId =
            structuredClone(payload.attachmentsByQuestionId);
        if (target.request.responseCapability.type === "message") {
          const ordinal = Math.max(0, ...items.get(target.item.threadId)!.map((entry) => entry.ordinal)) + 1;
          const at = now();
          items.get(target.item.threadId)!.push({
            ...target.item,
            id: `${target.item.id}-echo`,
            ordinal,
            type: "user_message",
            messageId: `async-answer:${payload.requestId}`,
            text: "answer",
            createdBy: "user",
            creationSource: "server",
            inputIntent: "turn_start",
            attachments: [],
            status: "completed",
            startedAt: at,
            completedAt: at,
            updatedAt: at,
            questions: undefined,
            requestId: undefined,
          } as FixtureItem);
        }
      }
      updateShell();
      void stamp;
      return { ok: true };
    },
  };
}
