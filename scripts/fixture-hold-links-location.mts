// The `hold-links-location` fixture scenario (Pencil section 42; issues #301, #302, #303). One chat per state:
//   "Pagar a conta"       Finanças asks to pay a bill: hold to approve on a touch screen, a plain Approve with a mouse
//   "Forçar o push"       Servidor asks to force-push: a command that can't be undone, held too
//   "Farmácia e férias"   a reply with three link cards and a phone number, then Atlas asks where you are
//   "Link sem prévia"     a link the gateway can't preview: the plain line with "no preview"
//   "Localização enviada" / "Localização recusada" / "Pedido fechado"   the location card's receipts
// The links are real pages: the fixture's gateway fetches them through the same guard a real one uses (no network, no cards).
import type {
  FixtureInteractions,
  FixtureItem,
  FixtureModel,
  FixtureRequest,
  FixtureRun,
  FixtureSample,
  FixtureThread,
} from "./fixture-scenarios.mts";
import { locationAnswerMessageId } from "../shared/location-answer.mts";

export const HLL_SAMPLES: FixtureSample[] = [
  { slug: "atlas", name: "Atlas", shape: "sphere", color: "green", primary: true, pinned: true },
  { slug: "financas", name: "Finanças", shape: "sparkle", color: "orange", primary: false, pinned: true },
  { slug: "servidor", name: "Servidor", shape: "hex", color: "blue", primary: false },
];

const ago = (seconds: number) => new Date(Date.now() - seconds * 1000).toISOString();

export function seedHoldLinksLocation({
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
  const requests = new Map<string, FixtureRequest[]>();
  const chat = (id: string, slug: string, title: string, seconds: number) => {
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
    };
    threads.push(thread);
    items.set(id, []);
    runs.set(id, []);
    requests.set(id, []);
    return thread;
  };
  const turn = (thread: FixtureThread, runId: string, at: number, status = "completed") => {
    let clock = at;
    const push = (type: string, extra: object) => {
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
        completedAt: start,
        updatedAt: start,
        parentItemId: null,
        ...extra,
      } as FixtureItem;
      list.push(item);
      return item;
    };
    const api = {
      user: (text: string, messageId = `${runId}-m`) =>
        push("user_message", { messageId, createdBy: "user", creationSource: "web", attachments: [], text }),
      say: (text: string) => {
        const item = push("assistant_message", { messageId: `${runId}-a-${items.get(thread.id)!.length}`, text });
        thread.latestVisibleMessage = { id: item.id, role: "assistant", text, updatedAt: ago(clock) } as never;
        return item;
      },
      askLocation: () =>
        push("dynamic_tool", {
          toolName: "mcp__bot__location_ask",
          input: {},
          output: JSON.stringify({ shown: true, note: "The card is in the chat." }),
        }),
      approval: (requestKind: string, prompt: string) => {
        const request: FixtureRequest = {
          id: `${thread.id}-request`,
          kind: requestKind === "command" ? "command" : "permission",
          status: "pending",
          responseCapability: { type: "live" },
          createdAt: ago(clock),
          resolvedAt: null,
        };
        requests.get(thread.id)!.push(request);
        push("approval_request", {
          status: "waiting",
          completedAt: null,
          requestId: request.id,
          requestKind,
          prompt,
          options: [
            { decision: "accept", label: "Allow once" },
            { decision: "decline", label: "Deny" },
          ],
        });
        Object.assign(thread, {
          status: "waiting",
          activeRunId: runId,
          pendingRuntimeRequest: { id: request.id, kind: request.kind, blocking: true },
        });
        return request;
      },
      finish: () => {
        const list = runs.get(thread.id)!;
        list.push({
          id: runId,
          threadId: thread.id,
          ordinal: list.length + 1,
          status,
          requestedAt: ago(at),
          startedAt: ago(at),
          completedAt: status === "completed" ? ago(at - 20) : null,
          modelSelection: model,
          userMessageId: `${runId}-m`,
        } as FixtureRun);
        Object.assign(thread, { latestRunId: runId, latestRunStartedAt: ago(at) });
      },
    };
    return api;
  };

  // #301: money, held on a touch screen.
  const bill = chat("thread-hll-bill", "financas", "Pagar a conta", 120);
  const b = turn(bill, "thread-hll-bill-run", 200, "waiting");
  b.user("Paga a conta de luz que vence sexta?");
  b.say("Achei a conta da Light: R$ 184,20, vence sexta. Posso pagar pelo app do banco.");
  b.approval("mcp-elicitation", "Pay the Light bill: R$ 184,20 · due Friday");
  b.finish();

  // #301: a command that can't be undone.
  const push = chat("thread-hll-push", "servidor", "Forçar o push", 300);
  const p = turn(push, "thread-hll-push-run", 400, "waiting");
  p.user("Sobe a correção para a main, mesmo com o histórico diferente.");
  p.say("O histórico diverge, então só com push forçado.");
  p.approval("command", "git push --force origin main");
  p.finish();

  // #302 and #303: three link cards and a phone, then where are you.
  const trip = chat("thread-hll-trip", "atlas", "Farmácia e férias", 60);
  const t1 = turn(trip, "thread-hll-trip-1", 600);
  t1.user("Me manda umas opções de onde ficar em Paraty no feriado, perto do centro histórico.");
  t1.say(
    [
      "Separei três lugares para começar, todos perto do centro histórico:",
      "",
      "- [Casas por temporada no Airbnb](https://www.airbnb.com.br/paraty-brazil/stays)",
      "- [Prefeitura de Paraty](https://www.paraty.rj.gov.br/), com a agenda do feriado",
      "- https://pt.wikipedia.org/wiki/Paraty",
      "",
      "A central de turismo atende no (24) 3371-1897.",
    ].join("\n"),
  );
  t1.finish();
  const t2 = turn(trip, "thread-hll-trip-2", 200, "completed");
  t2.user("Tem farmácia aberta perto de mim agora?");
  t2.askLocation();
  t2.finish();

  const plain = chat("thread-hll-plain", "atlas", "Link sem prévia", 900);
  const l = turn(plain, "thread-hll-plain-run", 1000);
  l.user("Achou aquela oferta?");
  l.say("Achei esta: https://exemplo.com.br/oferta, mas não consegui abrir a página.");
  l.finish();

  const sent = chat("thread-hll-sent", "atlas", "Localização enviada", 1200);
  const s = turn(sent, "thread-hll-sent-run", 1300);
  s.user("Qual padaria abre cedo aqui perto?");
  const askedSent = s.askLocation();
  s.finish();
  const s2 = turn(sent, "thread-hll-sent-run-2", 1250);
  s2.user(
    "Minha localização aproximada (cerca de 1 km), só para este pedido (não guarde): -22.95, -43.18.",
    locationAnswerMessageId(askedSent.id, "approximate"),
  );
  s2.say("Perto de você, a Padaria Rio Lisboa abre às 6h.");
  s2.finish();

  const declined = chat("thread-hll-declined", "atlas", "Localização recusada", 1500);
  const d = turn(declined, "thread-hll-declined-run", 1600);
  d.user("Tem posto de gasolina 24 h por aqui?");
  const askedNo = d.askLocation();
  d.finish();
  const d2 = turn(declined, "thread-hll-declined-run-2", 1550);
  d2.user("Prefiro não mandar minha localização.", locationAnswerMessageId(askedNo.id, "no"));
  d2.say("Sem problema. Em que bairro você está?");
  d2.finish();

  const moved = chat("thread-hll-moved", "atlas", "Pedido fechado", 1800);
  const m = turn(moved, "thread-hll-moved-run", 1900);
  m.user("Onde tem chaveiro perto de mim?");
  m.askLocation();
  m.finish();
  const m2 = turn(moved, "thread-hll-moved-run-2", 1850);
  m2.user("Deixa, é no Centro, perto da Carioca.", "thread-hll-moved-run-2-m");
  m2.say("No Centro, o Chaveiro Carioca fica na Rua da Carioca, 12.");
  m2.finish();

  const waiting = [bill, push];
  return {
    requests,
    inspect: () => ({ fixtureOnly: true, scenario: "hold-links-location" }),
    armFailure: () => false,
    respond(tag: string, payload: { type?: string; threadId?: string; requestId?: string; decision?: unknown }) {
      if (tag !== "orchestration.dispatchCommand" || payload.type !== "runtime-request.respond") return null;
      const thread = waiting.find((candidate) => candidate.id === payload.threadId);
      const request = thread && requests.get(thread.id)!.find((entry) => entry.id === payload.requestId);
      if (!thread || !request || request.status !== "pending") return { error: "Unknown request" };
      request.status = "resolved";
      request.decision = String(payload.decision);
      request.resolvedAt = ago(0);
      const card = items.get(thread.id)!.find((entry) => entry.type === "approval_request");
      if (card) Object.assign(card, { status: "completed", completedAt: ago(0), decision: payload.decision });
      Object.assign(thread, { status: "idle", activeRunId: null, pendingRuntimeRequest: null });
      const run = runs.get(thread.id)!.at(-1);
      if (run) Object.assign(run, { status: "completed", completedAt: ago(0) });
      return { ok: true };
    },
  } satisfies FixtureInteractions;
}
