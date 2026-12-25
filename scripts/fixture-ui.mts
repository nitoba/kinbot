// The `generative-ui` fixture scenario (issue #204, board `26 · Generative UI`). One chat per card of the examples, and one
// per state of the state sheet, each over a `ui_show` call recorded in the thread like a bot's own:
//   "Plano"                  the card, ready            "Peças"           the pieces that aren't in an example
//   "Revisão do carro"       a schedule                 "Servidor"        a chart and figures
//   "Voo"                    rows with prices           "Mudança"         steps and a question
//   "Gastos"                 bars and a tip             "Formulário"      fields, one of them wrong
//   "Desenhando"             the call is being made     "Respondido"      the card collapsed to its receipt
//   "Na fila"                the answer waits for the bot                   "Não enviou": sending fails (offline)
//   "Seguiu"                 the person wrote something else first           "Errou o desenho": the spec was refused
//   "Arquivado"              an archived chat, read only
// A message sent from a card is stored by the fake T3 with the id the card gave it, so pressing a button here shows the
// receipt, and the page finds it again after a reload.
import type {
  FixtureInteractions,
  FixtureItem,
  FixtureModel,
  FixtureRun,
  FixtureSample,
  FixtureThread,
} from "./fixture-scenarios.mts";
import { seedDashboardChats } from "./fixture-dashboard-chats.mts";
import { FLIGHTS, FORM, INCIDENT, MIGRATION, PIECES, PLANS, SCHEDULE, SPENDING } from "../shared/ui-examples.mts";
import { checkUiSpec } from "../shared/ui-spec.mts";
import { seedSkillOfferChats } from "./fixture-skill-offers.mts";
import { seedChangeConnect } from "./fixture-change-connect.mts";

/** The bots whose colours the board's cards wear. */
export const UI_SAMPLES: FixtureSample[] = [
  { slug: "atlas", name: "Atlas", shape: "sphere", color: "green", primary: true, pinned: true },
  { slug: "casa", name: "Casa", shape: "clover", color: "teal", primary: false, pinned: true },
  { slug: "financas", name: "Finanças", shape: "sparkle", color: "orange", primary: false, pinned: true },
  { slug: "viagens", name: "Viagens", shape: "ball", color: "violet", primary: false },
  { slug: "servidor", name: "Servidor", shape: "hex", color: "blue", primary: false },
];

const ago = (seconds: number) => new Date(Date.now() - seconds * 1000).toISOString();

const refused = (spec: unknown) => {
  const checked = checkUiSpec(spec);
  if ("errors" in checked) throw new Error(`The fixture's card is refused: ${checked.errors.join("; ")}`);
};

export function seedUi({
  threads,
  items,
  runs,
  model,
  dashboard = false,
  offers = false,
}: {
  /** Only the chats of what bots offer to learn (fixture-skill-offers.mts). */
  offers?: boolean;
  dashboard?: boolean;
  threads: FixtureThread[];
  items: Map<string, FixtureItem[]>;
  runs: Map<string, FixtureRun[]>;
  model: FixtureModel;
}) {
  const messages = new Map<string, unknown[]>();
  const offline = new Set<string>();

  const chat = (id: string, slug: string, title: string, seconds: number, extra: Partial<FixtureThread> = {}) => {
    const base = threads.find((thread) => thread.id === `thread-${slug}`)!;
    const thread: FixtureThread = {
      ...base,
      id,
      title,
      tags: ["kinbot:chat"],
      pendingRuntimeRequest: null,
      pinnedAt: null,
      archivedAt: null,
      status: "idle",
      activeRunId: null,
      latestRunId: null,
      modelSelection: model,
      latestVisibleMessage: null,
      lastVisitedAt: ago(seconds - 60),
      createdAt: ago(seconds + 900),
      updatedAt: ago(seconds),
      latestUserMessageAt: ago(seconds + 200),
      latestRunCompletedAt: ago(seconds),
      lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: id },
      ...extra,
    };
    threads.push(thread);
    items.set(id, []);
    runs.set(id, []);
    return thread;
  };

  /** A turn: one counter for its items so the ordinals read in order. Returns the id each item got. */
  const turn = (
    thread: FixtureThread,
    runId: string,
    { at, status = "completed", userMessageId = `${runId}-m` }: { at: number; status?: string; userMessageId?: string },
  ) => {
    let clock = at;
    const push = (type: string, extra: object, took = 1) => {
      const list = items.get(thread.id)!;
      const ordinal = list.length + 1;
      const start = ago((clock -= 2));
      const item = {
        id: `${thread.id}-${ordinal}`,
        threadId: thread.id,
        ordinal,
        type,
        runId,
        status: "completed",
        title: null,
        startedAt: start,
        completedAt: new Date(Date.parse(start) + took * 1000).toISOString(),
        updatedAt: start,
        parentItemId: null,
        ...extra,
      } as FixtureItem;
      list.push(item);
      return item.id;
    };
    const api = {
      user: (text: string, extra: object = {}) =>
        push(
          "user_message",
          { messageId: userMessageId, createdBy: "user", creationSource: "web", attachments: [], text, ...extra },
          0,
        ),
      say: (text: string) => {
        const id = push("assistant_message", { messageId: `${runId}-a-${items.get(thread.id)!.length}`, text }, 0);
        thread.latestVisibleMessage = { id, role: "assistant", text, updatedAt: ago(clock) } as never;
        return id;
      },
      card: (spec: unknown, extra: { status?: string; output?: string } = {}) => {
        if (extra.status !== "failed") refused(spec); // the card of "the bot got it wrong" is the one that isn't valid
        return push(
          "dynamic_tool",
          {
            toolName: "mcp__bot__ui_show",
            input: { spec },
            output: JSON.stringify({ shown: true, note: "The card is in the chat." }),
            ...extra,
          },
          0.4,
        );
      },
      /** (#297, #300) A call on the bots' own tool server, as recorded. */
      tool: (name: string, input: object, output: object) =>
        push("dynamic_tool", { toolName: `mcp__bot__${name}`, input, output: JSON.stringify(output) }, 0.4),
      finish: (ended: number | null = at - 20) => {
        const list = runs.get(thread.id)!;
        list.push({
          id: runId,
          threadId: thread.id,
          ordinal: list.length + 1,
          status,
          requestedAt: ago(at),
          startedAt: ago(at),
          completedAt: ended === null ? null : ago(ended),
          modelSelection: model,
          userMessageId,
        } as FixtureRun);
        Object.assign(thread, { latestRunId: runId, latestRunStartedAt: ago(at) });
        if (status === "running") Object.assign(thread, { status: "running", activeRunId: runId });
      },
    };
    return api;
  };

  const simple = (
    id: string,
    slug: string,
    title: string,
    seconds: number,
    ask: string,
    say: string,
    spec: unknown,
  ) => {
    const thread = chat(id, slug, title, seconds);
    const t = turn(thread, `${id}-run`, { at: seconds + 40 });
    t.user(ask);
    t.say(say);
    t.card(spec);
    t.finish();
    return thread;
  };

  const interactions = {
    requests: new Map(),
    messages,
    /** The fake T3 refuses a card's answer in a chat of this list, as a connection that dropped would. */
    failsAnswer: (threadId: string, messageId: unknown) =>
      offline.has(threadId) && String(messageId).startsWith("ui-answer:"),
    inspect: () => ({ fixtureOnly: true, scenario: "generative-ui" }),
    armFailure: () => false,
    respond: () => null,
  } satisfies FixtureInteractions & {
    messages: typeof messages;
    failsAnswer: (threadId: string, messageId: unknown) => boolean;
  };
  if (offers) {
    seedSkillOfferChats({ chat, turn });
    return interactions;
  }

  simple(
    "thread-ui-plans",
    "atlas",
    "Escolha de plano",
    600,
    "Qual plano de servidor eu escolho?",
    "Comparei os três planos que cabem no seu bolso.",
    PLANS,
  );
  simple(
    "thread-ui-schedule",
    "casa",
    "Revisão do carro",
    700,
    "Marca a revisão do carro para mim.",
    "A oficina tem estes horários:",
    SCHEDULE,
  );
  simple(
    "thread-ui-incident",
    "servidor",
    "Servidor de produção",
    800,
    "O servidor está lento. O que houve?",
    "Achei a causa: o deploy das 18h02.",
    INCIDENT,
  );
  simple(
    "thread-ui-flights",
    "viagens",
    "Ida para Florianópolis",
    900,
    "Procura voo para Florianópolis na sexta.",
    "Estes foram os melhores:",
    FLIGHTS,
  );
  simple(
    "thread-ui-migration",
    "atlas",
    "Mudar o site de servidor",
    1000,
    "Como está a mudança do site?",
    "Estamos no passo 3 de 5.",
    MIGRATION,
  );
  simple(
    "thread-ui-spending",
    "financas",
    "Contas do mês",
    1100,
    "Para onde foi meu dinheiro em novembro?",
    "Fechei novembro. Olha para onde foi:",
    SPENDING,
  );
  simple(
    "thread-ui-pieces",
    "financas",
    "Compras de novembro",
    1150,
    "Mostra as compras de novembro.",
    "Aqui estão as maiores:",
    PIECES,
  );
  simple(
    "thread-ui-form",
    "atlas",
    "Formulário",
    1200,
    "Preciso reservar a mesa.",
    "Quase lá. Preciso de três coisas:",
    FORM,
  );

  // Drawing: the call is still being made.
  const drawing = chat("thread-ui-drawing", "atlas", "Desenhando", 30);
  const d = turn(drawing, "thread-ui-drawing-run", { at: 20, status: "running" });
  d.user("Qual plano de servidor eu escolho?");
  d.say("Vou comparar os planos.");
  d.card(PLANS, { status: "running", output: undefined });
  d.finish(null);

  // Answered: the card is a receipt, the answer is the person's message with the id the card gave it.
  const answered = chat("thread-ui-answered", "atlas", "Respondido", 400);
  const a = turn(answered, "thread-ui-answered-run", { at: 460 });
  a.user("Qual plano de servidor eu escolho?");
  a.say("Comparei os três planos que cabem no seu bolso.");
  const answeredCard = a.card(PLANS);
  a.finish();
  const a2 = turn(answered, "thread-ui-answered-run-2", { at: 300, userMessageId: `ui-answer:${answeredCard}` });
  a2.user("Vou com o Plano B");
  a2.say("Combinado: Plano B. Já deixei tudo pronto para a migração.");
  a2.finish();

  // Queued: the bot is busy; the answer waits its turn (the fake T3 keeps a queued message as a run and a message, no item).
  const queued = chat("thread-ui-queued", "atlas", "Na fila", 200);
  const q = turn(queued, "thread-ui-queued-run", { at: 260 });
  q.user("Qual plano de servidor eu escolho?");
  q.say("Comparei os três planos que cabem no seu bolso.");
  const queuedCard = q.card(PLANS);
  q.finish();
  const busy = turn(queued, "thread-ui-queued-busy", { at: 90, status: "running" });
  busy.user("Compare também as regiões.", { messageId: "thread-ui-queued-busy-m" });
  busy.finish(null);
  runs.get(queued.id)!.push({
    id: "thread-ui-queued-run-3",
    threadId: queued.id,
    ordinal: 3,
    status: "queued",
    requestedAt: ago(20),
    startedAt: ago(20),
    completedAt: null,
    modelSelection: model,
    userMessageId: `ui-answer:${queuedCard}`,
    queuePosition: 1,
  } as FixtureRun & { queuePosition: number });
  messages.set(queued.id, [
    {
      id: `ui-answer:${queuedCard}`,
      threadId: queued.id,
      role: "user",
      attachments: [],
      createdBy: "user",
      creationSource: "web",
      runId: "thread-ui-queued-run-3",
      text: "Vou com o Plano B",
    },
  ]);

  // Offline: sending fails, so the choice stays marked and the footer offers Try again.
  const off = simple(
    "thread-ui-offline",
    "atlas",
    "Não enviou",
    250,
    "Qual plano de servidor eu escolho?",
    "Comparei os três planos que cabem no seu bolso.",
    PLANS,
  );
  offline.add(off.id);

  // The conversation moved on: the person wrote something else before answering.
  const moved = chat("thread-ui-moved", "atlas", "A conversa seguiu", 150);
  const m = turn(moved, "thread-ui-moved-run", { at: 220 });
  m.user("Qual plano de servidor eu escolho?");
  m.say("Comparei os três planos que cabem no seu bolso.");
  m.card(PLANS);
  m.finish();
  const m2 = turn(moved, "thread-ui-moved-run-2", { at: 120 });
  m2.user("Na verdade, vamos deixar o servidor para a semana que vem.");
  m2.say("Combinado, deixo para a semana que vem.");
  m2.finish();

  // The bot got the drawing wrong: the gateway refused the spec; the bot answers in text.
  const wrong = chat("thread-ui-failed", "atlas", "Errou o desenho", 100);
  const w = turn(wrong, "thread-ui-failed-run", { at: 160 });
  w.user("Qual plano de servidor eu escolho?");
  w.card(
    {
      root: "c",
      elements: {
        c: { type: "Card", props: { title: "Planos", icon: "shield" }, children: ["p"] },
        p: { type: "PasswordField", props: {} },
      },
    },
    {
      status: "failed",
      output:
        'The card wasn\'t drawn. Fix these and call ui_show again:\n- elements.c.props.icon: icon "shield" is refused: shield, lock and key icons mean a request from Kinbot itself\n- elements.p.type: "PasswordField" isn\'t in the catalog and never will be',
    },
  );
  w.say("O Plano B é o que eu escolheria: R$ 42 por mês, com folga para o pico de dezembro.");
  w.finish();

  // Archived: read only.
  seedChangeConnect({ chat, turn }); // (#297, #300) a change with Undo, and the app a request needs
  if (dashboard) seedDashboardChats({ chat, turn }); // (#307) the bot pins a card, and offers to
  const archived = chat("thread-ui-archived", "atlas", "Arquivado", 90, { archivedAt: ago(60) });
  const r = turn(archived, "thread-ui-archived-run", { at: 130 });
  r.user("Qual plano de servidor eu escolho?");
  r.say("Comparei os três planos que cabem no seu bolso.");
  r.card(PLANS);
  r.finish();

  return interactions;
}
