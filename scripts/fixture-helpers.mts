// The `helpers` fixture: Alpha's chats show every state of the helpers' team card (board "37 · Helpers · State sheet · Team").
// One chat per state, named for it ("Helpers · Needs you"). Everything is invented; no provider runs. "Stop all" on a team
// really stops its helpers here (`subagent.stop`), so the confirm and the receipt can be tried.
import type {
  FixtureInteractions,
  FixtureItem,
  FixtureModel,
  FixtureRequest,
  FixtureRun,
  FixtureThread,
} from "./fixture-scenarios.mts";

import { askedOf, pricesOf, workItems, type Move, type Work } from "./fixture-helper-work.mts";

type Child = "approval" | "question" | "plain" | "gone" | "none";

/** One helper, in seconds ago, the way the card reads it. */
type Helper = {
  id: string;
  title: string;
  status: "pending" | "running" | "waiting" | "completed" | "failed" | "cancelled" | "interrupted";
  /** Seconds since it started; null: not started. */
  started?: number | null;
  /** Seconds since it ended. */
  ended?: number | null;
  progress?: string;
  result?: string;
  child?: Child;
  remote?: string;
  /** T3 Workflow numbers. */
  workflow?: { toolCalls?: number; totalTokens?: number; attempt?: number };
  /** Seconds since its last news; the card says "no news" after ten minutes. */
  news?: number;
  /** How many helpers it called itself. */
  calls?: number;
  /** What its own conversation holds (its steps, the text it writes); a helper that has started gets the price-comparison steps. */
  work?: Work;
  /** The model T3 says it ran on, and what the record says it was asked (an older record has none: its conversation does). */
  model?: string;
  noPrompt?: boolean;
};

type Team = {
  slug: string;
  title: string;
  helpers: Helper[];
  /** The bot's run: running (still going), completed (it answered) or none. */
  run: "running" | "completed";
  answer?: string;
  archived?: boolean;
};

const live = (id: string, title: string, progress: string, started = 38, extra: Partial<Helper> = {}): Helper => ({
  id,
  title,
  status: "running",
  started,
  progress,
  ...extra,
});
const done = (
  id: string,
  title: string,
  result: string,
  started = 41,
  took = 31,
  extra: Partial<Helper> = {},
): Helper => ({
  id,
  title,
  status: "completed",
  started,
  ended: started - took,
  result,
  workflow: { toolCalls: 6, totalTokens: 21500 },
  ...extra,
});

const TEAMS: Team[] = [
  {
    slug: "compare",
    title: "Helpers · Compare providers",
    run: "running",
    helpers: [
      done("hetzner", "Hetzner", "Sai 38% mais barata", 38, 31, { workflow: { toolCalls: 6, totalTokens: 21500 } }),
      live("digitalocean", "DigitalOcean", "…inclui 2 TB de tráfego e cópia"),
      {
        id: "vultr",
        title: "Vultr",
        status: "waiting",
        started: 38,
        child: "approval",
        progress: "Quer executar um comando",
      },
      live("linode", "Linode", "…o plano dedicado custa US$ 36 por mês"),
    ],
  },
  {
    slug: "one",
    title: "Helpers · One helper",
    run: "running",
    helpers: [live("linode", "Linode", "…o plano dedicado custa US$ 36 por mês")],
  },
  {
    slug: "six",
    title: "Helpers · Six helpers",
    run: "running",
    helpers: [
      done("home", "Página inicial", "Revisada", 100, 69),
      done("prices", "Preços", "Revisada", 100, 56),
      live("contact", "Contato", "Lendo contato.html", 98),
      live("blog", "Blog", "Escrevendo", 98),
      live("shop", "Loja", "Pesquisando", 98),
      { id: "footer", title: "Rodapé", status: "pending", started: 96 },
    ],
  },
  {
    slug: "fourteen",
    title: "Helpers · Fourteen helpers",
    run: "running",
    helpers: [
      ...Array.from({ length: 8 }, (_, at) => done(`ok${at}`, `Seção ${at + 1}`, "Pronta", 110, 70 - at * 5)),
      live("w1", "Seção 9", "Escrevendo a seção", 90),
      live("w2", "Seção 10", "Lendo as notas", 90),
      live("w3", "Seção 11", "Pesquisando", 90),
      {
        id: "ask",
        title: "Seção 12",
        status: "waiting",
        started: 90,
        child: "approval",
        progress: "Quer executar um comando",
      },
      {
        id: "bad",
        title: "Seção 13",
        status: "failed",
        started: 105,
        ended: 40,
        progress: "A página respondeu erro 503",
      },
      { id: "stop", title: "Seção 14", status: "cancelled", started: 105, ended: 60 },
    ],
  },
  {
    slug: "starting",
    title: "Helpers · Starting",
    run: "running",
    helpers: [
      { id: "hetzner", title: "Hetzner", status: "pending", started: 2 },
      { id: "digitalocean", title: "DigitalOcean", status: "pending", started: null },
    ],
  },
  {
    slug: "retrying",
    title: "Helpers · Trying again",
    run: "running",
    helpers: [
      live("digitalocean", "DigitalOcean", "…inclui 2 TB de tráfego e cópia", 38),
      live("hetzner", "Hetzner", "…a página não respondeu", 22, { workflow: { attempt: 2, toolCalls: 3 } }),
    ],
  },
  {
    slug: "called-others",
    title: "Helpers · Called others",
    run: "running",
    helpers: [
      live("digitalocean", "DigitalOcean", "…esperando os dois voltarem", 38, { calls: 2 }),
      live("linode", "Linode", "…o plano dedicado custa US$ 36 por mês", 38),
    ],
  },
  {
    slug: "asks-bot",
    title: "Helpers · Waits for the bot",
    run: "running",
    helpers: [
      {
        id: "hetzner",
        title: "Hetzner",
        status: "waiting",
        started: 36,
        child: "question",
        progress: "Qual região eu comparo?",
      },
      live("linode", "Linode", "…o plano dedicado custa US$ 36 por mês", 38),
    ],
  },
  {
    slug: "one-failed",
    title: "Helpers · One failed",
    run: "running",
    helpers: [
      { id: "vultr", title: "Vultr", status: "failed", started: 22, ended: 0, progress: "A página respondeu erro 503" },
      live("linode", "Linode", "…o plano dedicado custa US$ 36 por mês", 38),
    ],
  },
  {
    slug: "all-failed",
    title: "Helpers · All failed",
    run: "running",
    helpers: [
      { id: "hetzner", title: "Hetzner", status: "failed", started: 90, ended: 59, progress: "Sem acesso à internet" },
      { id: "linode", title: "Linode", status: "failed", started: 90, ended: 55, progress: "Sem acesso à internet" },
    ],
  },
  {
    slug: "silent",
    title: "Helpers · No news",
    run: "running",
    helpers: [
      { ...live("hetzner", "Hetzner", "Abrindo a página de preços", 1442), news: 1200 },
      live("linode", "Linode", "…o plano dedicado custa US$ 36 por mês", 38),
    ],
  },
  {
    slug: "stopped",
    title: "Helpers · Stopped by you",
    run: "running",
    helpers: [
      { id: "hetzner", title: "Hetzner", status: "cancelled", started: 90, ended: 59, workflow: { toolCalls: 3 } },
      { id: "linode", title: "Linode", status: "cancelled", started: 90, ended: 49, workflow: { toolCalls: 4 } },
    ],
  },
  {
    slug: "other-computer",
    title: "Helpers · Another computer",
    run: "running",
    helpers: [
      live("digitalocean", "DigitalOcean", "…inclui 2 TB de tráfego e cópia", 38, { remote: "mac-studio" }),
      live("linode", "Linode", "…o plano dedicado custa US$ 36 por mês", 38),
    ],
  },
  {
    slug: "long-name",
    title: "Helpers · Long names",
    run: "running",
    helpers: [
      live("a", "Notas de janeiro a dezembro de todas as empresas do grupo", "…lendo as notas fiscais", 38),
      live("b", "Conferir os impostos pagos em cada estado e município", "…somando os totais", 38),
    ],
  },
  {
    slug: "joining",
    title: "Helpers · All back",
    run: "running",
    helpers: [
      done("hetzner", "Hetzner", "Sai 38% mais barata", 41, 31),
      done("linode", "Linode", "US$ 36 por mês, cópia à parte", 41, 41),
    ],
  },
  {
    slug: "receipt",
    title: "Helpers · Receipt",
    run: "completed",
    answer:
      "A Hetzner vale a troca: sai 38% mais barata com a mesma configuração. Posso preparar a mudança para o fim de semana?",
    helpers: [
      done("hetzner", "Hetzner", "Sai 38% mais barata", 400, 31, { workflow: { toolCalls: 6, totalTokens: 21500 } }),
      done("digitalocean", "DigitalOcean", "Inclui 2 TB de tráfego", 400, 38, {
        workflow: { toolCalls: 7, totalTokens: 24700 },
      }),
      done("vultr", "Vultr", "Desconto só no plano anual", 400, 36, {
        workflow: { toolCalls: 5, totalTokens: 18300 },
      }),
      done("linode", "Linode", "US$ 36 por mês", 400, 41, { workflow: { toolCalls: 5, totalTokens: 21500 } }),
    ],
  },
  {
    slug: "receipt-failed",
    title: "Helpers · Receipt with a failure",
    run: "completed",
    answer: "Três de quatro voltaram. A Vultr falhou, então não sei o preço dela.",
    helpers: [
      done("hetzner", "Hetzner", "Sai 38% mais barata", 400, 41),
      done("digitalocean", "DigitalOcean", "Inclui 2 TB de tráfego", 400, 38),
      { id: "vultr", title: "Vultr", status: "failed", started: 400, ended: 360, progress: "a página não respondeu" },
      done("linode", "Linode", "US$ 36 por mês", 400, 41),
    ],
  },
  {
    slug: "long-ask",
    title: "Helpers · Long request",
    run: "running",
    helpers: [
      {
        ...live("linode", "Linode", "…o plano dedicado custa US$ 36 por mês", 38),
        work: {
          prompt:
            "Compare o Linode dedicado com o nosso plano atual de 4 processadores, 8 GB de memória e 160 GB de disco.\n\nTraga o preço por mês, o que é cobrado à parte (cópia diária, tráfego, IP extra, suporte) e quanto custa cada extra.\n\nDiga também onde ficam os servidores, o que muda se a gente migrar do Brasil e se há desconto para pagar o ano todo.\n\nNo fim, resuma em três linhas para eu colar numa planilha, sem inventar número que a página não mostra.",
        },
      },
      live("hetzner", "Hetzner", "…lendo a tabela de preços", 30),
    ],
  },
  {
    slug: "no-steps",
    title: "Helpers · Without its steps",
    run: "running",
    helpers: [
      done("hetzner", "Hetzner", "Sai 38% mais barata", 90, 31, { child: "none" }),
      live("linode", "Linode", "…o plano dedicado custa US$ 36 por mês", 38, { child: "none", noPrompt: true }),
    ],
  },
  {
    slug: "gone",
    title: "Helpers · Work is gone",
    run: "completed",
    answer: "Os dois voltaram, mas o trabalho da Hetzner foi apagado.",
    helpers: [
      done("hetzner", "Hetzner", "Sai 38% mais barata", 400, 31, { child: "gone" }),
      done("linode", "Linode", "US$ 36 por mês, cópia à parte", 400, 41),
    ],
  },
  {
    slug: "no-prompt",
    title: "Helpers · Asked in its conversation",
    run: "running",
    helpers: [
      { ...live("linode", "Linode", "…o plano dedicado custa US$ 36 por mês", 38), noPrompt: true },
      live("hetzner", "Hetzner", "…lendo a tabela de preços", 30),
    ],
  },
  {
    slug: "archived",
    title: "Helpers · Archived",
    run: "running",
    archived: true,
    helpers: [
      live("hetzner", "Hetzner", "…a página não respondeu", 22),
      done("linode", "Linode", "US$ 36 por mês", 41, 10),
    ],
  },
];

const ago = (seconds: number) => new Date(Date.now() - seconds * 1000).toISOString();

/** What a helper did, by how its record ends: a search and a page and a command; the files too when it finished or writes; a failure on the page. */
function defaultWork(helper: Helper): Work {
  const at = helper.started ?? 0;
  const moves: Move[] = [];
  const prices = pricesOf(helper.id);
  if (helper.status === "failed")
    moves.push(
      { kind: "web", query: `${helper.id} preços`, ago: at - 1, took: 2 },
      { kind: "page", url: `https://${helper.id}.com/pricing`, failed: "erro 503", ago: at - 4, took: 8 },
    );
  else if (helper.status === "cancelled") moves.push(prices[0]!, prices[1]!);
  else if (helper.status === "waiting") moves.push({ kind: "web", query: `${helper.id} preços`, ago: at - 1, took: 2 });
  else if (helper.status === "running" || helper.status === "completed") {
    moves.push(...prices);
    if (helper.status === "completed" || helper.id === "linode")
      moves.push(
        { kind: "edit", path: `notas/${helper.id}.md`, added: 42, removed: 0, created: true, ago: 12 },
        { kind: "edit", path: "notas/comparacao.md", added: 6, removed: 2, ago: 8 },
      );
  }
  const progress = (helper.progress ?? "").replace(/^…/, "");
  return {
    prompt: askedOf(helper.title),
    moves,
    writing:
      helper.status !== "running" || !(helper.id === "linode" || helper.progress?.startsWith("…"))
        ? undefined
        : helper.id === "linode"
          ? "O Linode dedicado custa US$ 36 por mês com 4 processadores, 8 GB e 160 GB de disco, o mesmo que vocês usam hoje. A cópia diária sai por mais US$ 5"
          : progress || undefined,
    answer: helper.result
      ? `${helper.result}.\n\nEntrega o mesmo que vocês usam hoje. A cópia diária é paga à parte: mais US$ 5 por mês.`
      : undefined,
  };
}

export function seedHelpers({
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
  const alpha = threads.find((thread) => thread.id === "thread-alpha")!;
  const requests = new Map<string, FixtureRequest[]>();
  const stoppable: { thread: FixtureThread; run: FixtureRun; item: FixtureItem; child?: FixtureThread }[] = [];

  TEAMS.forEach((team, index) => {
    const id = `thread-helpers-${team.slug}`;
    const seconds = 60 + index * 90;
    const runId = `helpers-${team.slug}-1`;
    const asking = team.helpers.find((helper) => helper.child === "approval" || helper.child === "question");
    const chat: FixtureThread = {
      ...alpha,
      id,
      title: team.title,
      tags: ["kinbot:chat"],
      pinnedAt: null,
      archivedAt: team.archived ? ago(30) : null,
      status: team.run === "running" ? (asking ? "waiting" : "running") : "idle",
      activeRunId: team.run === "running" ? runId : null,
      latestRunId: runId,
      modelSelection: model,
      latestVisibleMessage: null,
      lastVisitedAt: ago(seconds - 60),
      createdAt: ago(seconds + 900),
      updatedAt: ago(seconds),
      latestUserMessageAt: ago(seconds + 30),
      latestRunStartedAt: ago(team.run === "running" ? 45 : 460),
      latestRunCompletedAt: team.run === "running" ? null : ago(300),
      pendingRuntimeRequest: null,
      lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: id },
    };
    threads.push(chat);
    const list: FixtureItem[] = [];
    items.set(id, list);
    const add = (ordinal: number, type: string, at: number, extra: Record<string, unknown>) =>
      list.push({
        id: `${id}-${ordinal}`,
        threadId: id,
        ordinal,
        type,
        runId,
        status: "completed",
        title: null,
        startedAt: ago(at),
        completedAt: ago(at),
        updatedAt: ago(at),
        parentItemId: null,
        ...extra,
      } as FixtureItem);
    add(1, "user_message", 480, {
      messageId: `${id}-m1`,
      createdBy: "user",
      creationSource: "web",
      attachments: [],
      text: "Compara a Hetzner, a DigitalOcean, a Vultr e o Linode com o que a gente usa hoje e me diz qual vale a troca.",
    });
    add(2, "assistant_message", 470, {
      messageId: `${id}-a1`,
      text: "Vou olhar os quatro ao mesmo tempo. Chamei um ajudante para cada.",
    });
    const run: FixtureRun = {
      id: runId,
      threadId: id,
      ordinal: 1,
      status: team.run === "running" ? (asking ? "waiting" : "running") : "completed",
      requestedAt: ago(480),
      startedAt: ago(team.run === "running" ? 45 : 460),
      completedAt: team.run === "running" ? null : ago(300),
      modelSelection: model,
      userMessageId: `${id}-m1`,
    };
    runs.set(id, [run]);
    team.helpers.forEach((helper, at) => {
      const childId =
        helper.child === "none" ? null : helper.child || helper.remote === undefined ? `${id}-${helper.id}` : null;
      const started = helper.started ?? null;
      const ended = helper.ended ?? null;
      const updated = ago(helper.news ?? Math.min(ended ?? 5, 20));
      const record = {
        id: `${id}-${100 + at}`,
        threadId: id,
        ordinal: 10 + at,
        type: "subagent",
        runId,
        status: helper.status,
        title: helper.title,
        startedAt: started === null ? null : ago(started),
        completedAt: ended === null ? null : ago(ended),
        updatedAt: updated,
        parentItemId: null,
        subagentId: `${team.slug}-${helper.id}`,
        ...(helper.remote
          ? {
              remoteChild: {
                threadId: `remote-${helper.id}`,
                environmentId: "environment-mac-studio",
                label: helper.remote,
              },
            }
          : childId
            ? { childThreadId: childId }
            : {}),
        prompt: helper.noPrompt ? null : (helper.work?.prompt ?? askedOf(helper.title)),
        executedModel: helper.model ?? "claude-sonnet-5-5",
        progress: helper.progress ?? null,
        result: helper.result ? (helper.work?.answer ?? defaultWork(helper).answer ?? helper.result) : null,
        workflow: helper.workflow
          ? {
              toolCalls: helper.workflow.toolCalls,
              totalTokens: helper.workflow.totalTokens,
              agents: [
                {
                  label: helper.title,
                  state: helper.status === "running" ? "running" : "completed",
                  attempt: helper.workflow.attempt ?? 1,
                },
              ],
            }
          : undefined,
      } as unknown as FixtureItem;
      list.push(record);
      if (!childId || helper.remote || helper.child === "gone") return;
      const status =
        helper.child === "approval" || helper.child === "question"
          ? "waiting"
          : helper.status === "running"
            ? "running"
            : "idle";
      const child: FixtureThread = {
        ...alpha,
        id: childId,
        title: `atlas/${helper.id}`,
        tags: [],
        pinnedAt: null,
        archivedAt: null,
        status,
        activeRunId: status === "idle" ? null : `${childId}-1`,
        latestRunId: `${childId}-1`,
        modelSelection: model,
        latestVisibleMessage: null,
        updatedAt: updated,
        pendingRuntimeRequest: null,
        lineage: { parentThreadId: id, relationshipToParent: "subagent", rootThreadId: id },
      };
      threads.push(child);
      for (let n = 1; n <= (helper.calls ?? 0); n++)
        threads.push({
          ...child,
          id: `${childId}-sub${n}`,
          title: `atlas/${helper.id}/${n}`,
          lineage: { parentThreadId: childId, relationshipToParent: "subagent", rootThreadId: id },
        });
      // Its own conversation: what it was asked and the steps it took, so the panel has something to say about each state.
      items.set(
        childId,
        started === null || helper.status === "pending"
          ? []
          : workItems(
              childId,
              `${childId}-1`,
              started,
              { ...defaultWork(helper), ...helper.work },
              helper.status !== "running" && helper.status !== "waiting",
            ),
      );
      runs.set(childId, [
        {
          id: `${childId}-1`,
          threadId: childId,
          ordinal: 1,
          status: status === "idle" ? "completed" : status,
          requestedAt: ago(started ?? 5),
          startedAt: ago(started ?? 5),
          completedAt: null,
          modelSelection: model,
        },
      ]);
      if (helper.child === "approval" || helper.child === "question") {
        const request: FixtureRequest = {
          id: `${childId}-request`,
          kind: helper.child === "approval" ? "command" : "user_input",
          status: "pending",
          responseCapability: { type: "live" },
          createdAt: ago(30),
          resolvedAt: null,
        };
        requests.set(childId, [request]);
        Object.assign(child, {
          pendingRuntimeRequest:
            helper.child === "approval"
              ? { id: request.id, kind: "command", blocking: true }
              : { id: request.id, kind: "user_input", blocking: true, userOnly: false },
        });
        items.get(childId)!.push(
          helper.child === "approval"
            ? ({
                id: `${childId}-1`,
                threadId: childId,
                ordinal: 90,
                type: "approval_request",
                runId: `${childId}-1`,
                status: "waiting",
                title: "Quer executar um comando",
                startedAt: ago(30),
                completedAt: null,
                updatedAt: ago(30),
                parentItemId: null,
                requestId: request.id,
                requestKind: "command",
                reason: helper.id === "vultr" ? "Para ler os preços da Vultr." : "Para conferir a seção.",
                prompt: "curl -s api.vultr.com/v2/plans",
                options: [
                  { decision: "accept", label: "Allow once" },
                  { decision: "decline", label: "Deny" },
                ],
              } as unknown as FixtureItem)
            : ({
                id: `${childId}-1`,
                threadId: childId,
                ordinal: 90,
                type: "user_input_request",
                runId: `${childId}-1`,
                status: "waiting",
                title: "Qual região eu comparo?",
                startedAt: ago(30),
                completedAt: null,
                updatedAt: ago(30),
                parentItemId: null,
                requestId: request.id,
                questions: [{ id: "region", header: "Região", question: "Qual região eu comparo?", options: [] }],
              } as unknown as FixtureItem),
        );
      }
      if (helper.status === "running" || helper.status === "waiting")
        stoppable.push({ thread: chat, run, item: record, child });
    });
    if (team.answer) add(40, "assistant_message", 300, { messageId: `${id}-a2`, text: team.answer });
    chat.latestVisibleMessage = {
      id: `${id}-a1`,
      role: "assistant",
      text: team.answer ?? "Vou olhar os quatro ao mesmo tempo.",
      updatedAt: ago(seconds),
    };
  });

  return {
    requests,
    inspect: () => ({ fixtureOnly: true, scenario: "helpers", teams: TEAMS.map((team) => team.slug) }),
    armFailure: () => false,
    respond(
      tag: string,
      payload: { type?: string; threadId?: string; runId?: string; subagentId?: string },
      context?: { publish?: () => void },
    ) {
      if (tag !== "orchestration.dispatchCommand" || payload.type !== "subagent.stop") return null;
      const found = stoppable.find(
        (entry) =>
          entry.thread.id === payload.threadId &&
          (entry.item as unknown as { subagentId: string }).subagentId === payload.subagentId,
      );
      if (!found) return { error: "Unknown helper" };
      Object.assign(found.item, { status: "cancelled", completedAt: ago(0), updatedAt: ago(0) });
      if (found.child) Object.assign(found.child, { status: "idle", activeRunId: null, pendingRuntimeRequest: null });
      context?.publish?.();
      return { ok: true };
    },
  } satisfies FixtureInteractions;
}
