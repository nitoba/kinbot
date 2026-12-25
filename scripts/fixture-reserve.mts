// The `reserve` fixture (#423): the routines scenario's five bots on Claude (the plan is near its end), Codex with room, and
// Gemini paid by use. No provider runs. A message is answered by a scripted line a moment later; one with "limite" in it stops
// half way at the plan's limit, as T3 records it (one with "e-mail" too stops in the middle of an app call; one with
// "longa" does it after an e-mail that was sent and 120 commands: more than T3's window has).
// POST /fixture/reserve { claude?, codex?, resetsInMinutes?, codexSignedOut?, claudeOnly? } changes what the plans say.
import type { FixtureItem, FixtureRun, FixtureThread } from "./fixture-scenarios.mts";

const CLAUDE = { instanceId: "claudeAgent", model: "claude-opus-5-6", options: [{ id: "effort", value: "medium" }] };
const ANSWER_MS = 700;
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

type Control = {
  claude?: number;
  codex?: number;
  resetsInMinutes?: number;
  codexSignedOut?: boolean;
  claudeOnly?: boolean;
};

const provider = (instanceId: string, driver: string, displayName: string, models: object[], more: object) => ({
  instanceId,
  driver,
  displayName,
  enabled: true,
  installed: true,
  status: "ready",
  auth: { status: "authenticated", type: "subscription" },
  models,
  ...more,
});

const window = (id: string, label: string, usedPercent: number, minutes: number) => ({
  id,
  kind: "session",
  label,
  usedPercent,
  resetsAt: new Date(Math.ceil((Date.now() + minutes * 60_000) / 3_600_000) * 3_600_000).toISOString(),
  windowDurationMins: 300,
});

export function seedReserve({
  threads,
  items,
  runs,
  tasks,
}: {
  threads: FixtureThread[];
  items: Map<string, FixtureItem[]>;
  runs: Map<string, FixtureRun[]>;
  tasks: { modelSelection?: unknown }[];
}) {
  const now: Required<Control> = {
    claude: 62,
    codex: 41,
    resetsInMinutes: 137,
    codexSignedOut: false,
    claudeOnly: false,
  };
  for (const task of tasks) task.modelSelection = structuredClone(CLAUDE);
  for (const thread of threads) thread.modelSelection = structuredClone(CLAUDE) as never;
  const told = new Map<string, string>();
  const main = threads.find((thread) => /Atlas/u.test(thread.title) || thread.id.includes("atlas")) ?? threads[0]!;
  const chat = (id: string, title: string, minutes: number, said: [string, string]) => {
    const at = ago(minutes);
    threads.push({
      ...main,
      id,
      title,
      tags: ["kinbot:chat"],
      pinnedAt: null,
      status: "idle",
      activeRunId: null,
      latestRunId: `${id}-1`,
      pendingRuntimeRequest: null,
      modelSelection: structuredClone(CLAUDE) as never,
      createdAt: at,
      updatedAt: at,
      latestUserMessageAt: at,
      latestRunCompletedAt: at,
      lastVisitedAt: new Date().toISOString(),
      latestVisibleMessage: { id: `${id}-a`, role: "assistant", text: said[1], updatedAt: at } as never,
      lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: id },
    });
    const line = (ordinal: number, type: string, extra: object) =>
      ({
        id: `${id}-${ordinal}`,
        threadId: id,
        ordinal,
        type,
        runId: `${id}-1`,
        status: "completed",
        title: null,
        startedAt: at,
        completedAt: at,
        updatedAt: at,
        ...extra,
      }) as unknown as FixtureItem;
    items.set(id, [
      line(1, "user_message", {
        messageId: `${id}-m`,
        text: said[0],
        createdBy: "user",
        creationSource: "web",
        attachments: [],
      }),
      line(2, "assistant_message", { messageId: `${id}-a`, text: said[1] }),
    ]);
    runs.set(id, [
      {
        id: `${id}-1`,
        threadId: id,
        ordinal: 1,
        status: "completed",
        userMessageId: `${id}-m`,
        requestedAt: at,
        startedAt: at,
        completedAt: at,
        modelSelection: CLAUDE,
      } as unknown as FixtureRun,
    ]);
  };
  chat("reserve-trip", "Viagem para Floripa", 6, [
    "Acha hotéis perto da praia para 4 pessoas",
    "Separei 3 hotéis na Praia dos Ingleses, todos com café da manhã e quarto para 4 pessoas. O mais barato sai por R$ 412 a diária.",
  ]);
  chat("reserve-monitor", "Escolher um monitor", 95, [
    "Procura um monitor bom para texto",
    "Achei 3 monitores até R$ 2 mil.",
  ]);
  chat("reserve-kitchen", "Reforma da cozinha", 60 * 30, ["Me ajuda a planejar a reforma", "Dividi em 4 fases."]);

  return {
    providers: () =>
      [
        provider(
          "claudeAgent",
          "claudeAgent",
          "Claude",
          [
            { slug: "claude-opus-5-6", name: "Opus 5.6", isDefault: true },
            { slug: "claude-sonnet-5-6", name: "Sonnet 5.6" },
          ],
          {
            usageLimits: {
              checkedAt: new Date().toISOString(),
              windows: [window("five_hour", "Session", now.claude, now.resetsInMinutes)],
            },
          },
        ),
        provider("codex", "codex", "Codex", [{ slug: "gpt-5", name: "GPT-5", isDefault: true }], {
          ...(now.codexSignedOut ? { auth: { status: "unauthenticated" }, status: "error" } : {}),
          usageLimits: { checkedAt: new Date().toISOString(), windows: [window("primary", "Session", now.codex, 250)] },
        }),
        provider("gemini", "opencode", "Google", [{ slug: "gemini-3-pro", name: "Gemini 3 Pro", isDefault: true }], {
          auth: { status: "authenticated", type: "apiKey" },
        }),
      ].slice(0, now.claudeOnly ? 1 : undefined),
    priceOverrides: { "gemini-3-pro": { input: 2, output: 12, cacheRead: 0.2, cacheWrite: 2 } },
    /** `told`: what a conversation was last sent. */
    control: (body: Control) => ({ ...Object.assign(now, body), told: Object.fromEntries(told) }),
    /** Ends the run a message started: an answer, or the plan's limit. */
    answer(thread: FixtureThread, run: FixtureRun, text: string, publish: () => void) {
      told.set(thread.id, text);
      run.modelSelection = structuredClone(thread.modelSelection);
      Object.assign(thread, { limitRecovery: null });
      const line = (type: string, extra: object) => {
        const list = items.get(thread.id)!;
        const at = new Date().toISOString();
        list.push({
          id: `${thread.id}-${list.length + 1}`,
          threadId: thread.id,
          ordinal: list.length + 1,
          type,
          runId: run.id,
          status: "completed",
          title: null,
          startedAt: at,
          completedAt: at,
          updatedAt: at,
          ...extra,
        } as unknown as FixtureItem);
      };
      setTimeout(() => {
        if (run.status !== "running") return;
        const account = thread.modelSelection.instanceId === "codex" ? "codex" : "claude";
        const stops = /limite/iu.test(text) || now[account] >= 100;
        const at = new Date().toISOString();
        if (stops) {
          now[account] = 100;
          if (/longa/iu.test(text)) {
            line("dynamic_tool", {
              toolName: "gmail.send_email",
              input: { to: "ana@exemplo.test" },
              output: "sent 42",
            });
            for (let file = 0; file < 120; file++) line("command_execution", { input: `cat ${file}.md`, output: "ok" });
          }
          if (/e-mail/iu.test(text))
            line("dynamic_tool", { toolName: "gmail.send_email", input: { to: "ana@exemplo.test" }, status: "failed" });
          else line("assistant_message", { text: "Comecei pelos hotéis que aceitam animais." });
          line("error", {
            status: "failed",
            failure: { class: "usage_limit", message: "You've hit your session limit" },
          });
        } else
          line("assistant_message", {
            text: "Dois dos três aceitam. O Costa Norte cobra R$ 60 por noite e pede que o cachorro tenha até 10 kg.",
          });
        Object.assign(run, { status: stops ? "failed" : "completed", completedAt: at });
        Object.assign(thread, {
          status: stops ? "failed" : "idle",
          activityRunStatus: null,
          activeRunId: null,
          latestRunId: run.id,
          latestRunCompletedAt: at,
          updatedAt: at,
          lastErrorClass: stops ? "usage_limit" : null,
          // As T3 marks a conversation its plan stopped, for the notices that say so on their own.
          limitRecovery: stops
            ? {
                runId: run.id,
                resetAt: new Date(Date.now() + now.resetsInMinutes * 60_000).toISOString(),
                autoResume: true,
                snooze: false,
              }
            : null,
          usageLimitResetAt: stops ? new Date(Date.now() + now.resetsInMinutes * 60_000).toISOString() : null,
        });
        publish();
      }, ANSWER_MS);
    },
  };
}
