// The `routine-triggers` scenario (section 49 of the design): the Routines page with routines that start when something happens, and a
// week of runs behind it. The routines are T3's as Kinbot makes them (webhook routines only Kinbot calls); what each one watches is
// saved through the gateway's own routes by `seedRoutineTriggers`, as the page would, after the room is made and somebody wrote in it.
import { TRIGGER_SCHEDULE, withTriggerTail } from "../shared/routine-triggers.mts";
import type { SeedFixture } from "./fixture-people.mts";

export const TRIGGERS_SCENARIO = "routine-triggers";
type Task = Record<string, any>;
type Thread = { id: string; projectId: string };
type Run = (
  thread: any,
  taskId: string,
  prompt: string,
  status: string,
  startedAt: string,
  completedAt: string | null,
  extra?: object,
  ranOn?: any,
  dispatched?: string,
) => string;

/** The days from one to another, today being 0. */
const days = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, n) => from + n);

export function triggerRoutines({
  bots,
  task,
  run,
  conversation,
  say,
  did,
  at,
}: {
  bots: Record<"atlas" | "dev" | "financas" | "pesquisa" | "saude", any>;
  task: (id: string, title: string, bot: any, schedule: Task, extra?: Task) => Task;
  run: Run;
  conversation: (id: string, bot: any, title: string) => any;
  /** Adds what a run called, before its answer. */
  did: (thread: Thread, runId: string, title: string, at: string, failed: boolean) => void;
  /** Adds an answer to a run. */
  say: (thread: Thread, runId: string, text: string, at: string) => void;
  /** A moment on this machine's clock, days from today. */
  at: (days: number, time: string) => Date;
}): Task[] {
  const { atlas, dev, financas, pesquisa, saude } = bots;
  const weekdays = [1, 2, 3, 4, 5];
  const now = Date.now();
  /** One routine with a conversation of its own and the runs that have passed, two weeks back. */
  const own = (
    id: string,
    title: string,
    bot: any,
    schedule: Task,
    prompt: string,
    runs: {
      day: number;
      time: string;
      status?: string;
      says?: string;
      error?: string;
      minutes?: number;
      did?: string[];
    }[],
    extra: Task = {},
  ) => {
    const thread = conversation(`thread-${id}`, bot, title);
    const past = runs
      .map((one) => ({ ...one, start: at(one.day, one.time) }))
      .filter(({ start }) => start.getTime() < now - 60_000)
      .toSorted((a, b) => a.start.getTime() - b.start.getTime());
    for (const one of past) {
      const started = one.start.toISOString();
      const ended = new Date(one.start.getTime() + (one.minutes ?? 2) * 60_000).toISOString();
      const how =
        schedule.type === "webhook" ? `webhook:delivery:${one.start.getTime()}` : `${one.start.getTime()}:scheduled`;
      const runId = run(
        thread,
        id,
        prompt,
        one.status ?? "completed",
        started,
        ended,
        { lastError: one.error ?? null },
        undefined,
        `scheduled-task-message:${id}:${how}`,
      );
      for (const [index, step] of (one.did ?? []).entries()) {
        const when = new Date(one.start.getTime() + (index + 1) * 60_000).toISOString();
        did(thread, runId, step, when, one.status === "failed" && index === one.did!.length - 1);
      }
      if (one.says) say(thread, runId, one.says, ended);
    }
    const last = past.at(-1);
    return task(id, title, bot, schedule, {
      prompt,
      threadId: thread.id,
      runCount: past.length,
      lastRunAt: last?.start.toISOString() ?? null,
      lastRunStatus: last ? "succeeded" : null,
      ...extra,
    });
  };
  const workday = (day: number) => weekdays.includes(at(day, "12:00").getDay());
  const disk =
    "O disco do servidor está com 98% de uso. O backup parou na metade; o de segunda continua guardado e nada foi apagado.";
  return [
    own(
      "routine-decided",
      "Resumir o que ficou decidido",
      atlas,
      TRIGGER_SCHEDULE,
      withTriggerTail(
        "Resuma o que foi decidido na conversa e liste quem ficou com cada tarefa. Se não houve decisão, não escreva nada.",
        "quiet",
      ),
      [
        { day: -6, time: "17:40", says: "Ficou decidido: pagar a AWS hoje. Ana cuida disso." },
        { day: -1, time: "19:20", says: "Decidido: fechar o mês na sexta. Bruno revisa a planilha." },
      ],
    ),
    own(
      "routine-bills",
      "Guardar os boletos que chegam",
      financas,
      TRIGGER_SCHEDULE,
      withTriggerTail(
        "Salve o boleto na pasta Contas, anote valor e vencimento na planilha e me diga se já passou do prazo.",
        "app",
      ),
      [
        { day: -7, time: "11:05", says: "Guardei o boleto da internet: R$ 129,90, vence dia 20." },
        { day: -1, time: "09:10", says: "Guardei o boleto da AWS: R$ 412,00, vence dia 28." },
        { day: 0, time: "10:42", says: "Guardei a fatura do contador: R$ 900,00, vence dia 30." },
      ],
    ),
    own(
      "routine-inbox",
      "Limpar a caixa de entrada",
      atlas,
      { type: "fixed_time", timeOfDay: "16:00" },
      "Arquive o que é propaganda e me diga o que precisa de resposta.",
      days(-13, 0).map((day) => ({ day, time: "16:00", says: "Arquivei 14 e-mails. Dois precisam de resposta." })),
    ),
    own(
      "routine-morning",
      "Resumo da manhã",
      atlas,
      { type: "fixed_time", timeOfDay: "07:30", weekdays },
      "Leia a agenda e os e-mails e mande um resumo curto.",
      days(-13, 0)
        .filter(workday)
        .map((day) => ({ day, time: "07:30", says: "Três reuniões hoje. A das 10h mudou de sala." })),
    ),
    own(
      "routine-backups",
      "Conferir backups",
      dev,
      { type: "fixed_time", timeOfDay: "03:15", weekdays },
      "Confira os backups dos três servidores.",
      days(-13, 0)
        .filter(workday)
        .map((day) => ({
          day,
          time: "03:15",
          minutes: 4,
          ...(day >= 0
            ? {
                status: "failed",
                error: "disco cheio",
                says: disk,
                did: ["Conferiu os 3 servidores", "Copiou o banco de dados", "Copiar os arquivos: disco cheio"],
              }
            : { says: "Os três backups estão em dia." }),
        })),
    ),
    own(
      "routine-site",
      "Site no ar",
      dev,
      { type: "interval", everyMs: 3 * 3_600_000 },
      "Veja se o site responde.",
      days(-7, 0).flatMap((day) =>
        ["00:20", "03:20", "06:20", "09:20", "12:20", "15:20", "18:20", "21:20"].map((time) => ({
          day,
          time,
          says: "O site respondeu em 180 ms.",
        })),
      ),
    ),
    own(
      "routine-papers",
      "Resumir artigos novos",
      pesquisa,
      { type: "webhook", signature: null },
      "Resuma em cinco linhas o artigo de que o pedido fala.",
      [
        { day: -1, time: "21:00", says: "O artigo compara três formas de guardar memória." },
        { day: -8, time: "21:00", says: "O artigo mede o custo de cada modelo." },
      ],
      { enabled: false, nextRunAt: null },
    ),
    own(
      "routine-health",
      "Resumo de saúde",
      saude,
      { type: "fixed_time", timeOfDay: "08:00", weekdays: [0] },
      "Resuma a semana de sono e passos.",
      days(-13, 0)
        .filter((day) => at(day, "12:00").getDay() === 0)
        .map((day) => ({ day, time: "08:00", says: "Você dormiu 7 h em média e andou 6 mil passos por dia." })),
    ),
  ];
}

const ok = async (label: string, asked: Promise<{ status: number; body: any }>) => {
  const answer = await asked;
  if (answer.status >= 300)
    throw new Error(`Seeding ${label} failed (${answer.status}): ${JSON.stringify(answer.body)}`);
  return answer.body;
};

/** The rooms, what was said in them, and what each routine watches. */
export async function seedRoutineTriggers(fixture: SeedFixture, log: (line: string) => void = () => {}) {
  const room = async (name: string, members: string[]) =>
    (await ok(name, fixture.request("/api/rooms", "POST", { name, description: "", members }))).room.id as string;
  const financeiro = await room("Financeiro", ["alpha", "financas"]);
  await room("Fechamento mensal", ["alpha", "dev"]);
  await ok(
    "a message",
    fixture.request(`/api/rooms/${financeiro}/messages`, "POST", {
      text: "Fechado: pago a AWS hoje e o Bruno revisa a planilha até sexta.",
      mentions: [],
    }),
  );
  await ok(
    "the quiet trigger",
    fixture.request("/api/routine-triggers/routine-decided", "PUT", {
      bot: "alpha",
      trigger: { kind: "quiet", where: { type: "room", id: financeiro }, minutes: 30 },
      answer: { type: "room", id: financeiro },
    }),
  );
  await ok(
    "the e-mail trigger",
    fixture.request("/api/routine-triggers/routine-bills", "PUT", {
      bot: "financas",
      trigger: {
        kind: "app",
        source: "mail",
        app: "gmail",
        account: "acct_gmail",
        conditions: [
          { field: "subject", words: "boleto, fatura ou vencimento" },
          { field: "attachment", words: "" },
        ],
      },
      answer: { type: "chat" },
    }),
  );
  log("Seeded routine triggers: Atlas watches Financeiro, Finanças watches an e-mail.");
  return { financeiro };
}
