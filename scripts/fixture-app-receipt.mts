// The `app-receipt` fixture scenario (section 53 of the design): what a bot did in apps without asking, one chat per state, with a
// made-up Google Calendar and Gmail behind the fake Executor, so Undo really puts things back there. All invented.
//   "Consulta da dentista"  the board's card: an event made, an e-mail sent, a sheet and twelve e-mails read
//   "Depois de desfazer"    what each looks like after: undone, asked, part of it, sent
//   "Organizar a semana"    a routine's turn: an event moved and a program
//   "Mudou depois"          somebody changed the event since: pressing Undo says so
//   "Problemas"             not known, gone, no answer, an error; and an event whose app fails when pressed
//   "Outra conta"           made in another account, not found, guests since, a tool Kinbot doesn't know, part of it waiting
//   "Só com o bot"          Kinbot's own way was refused, needs approving in Executor, and a tool that asked something midway
//   "Fora do prazo"         a day over
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { ReceiptWhat } from "../shared/receipt.mts";
import type { ToolFacts } from "../shared/tool-access.mts";
import type { StoredLine } from "../server/receipt-store.mts";
import { APP_TOOLS, fails, fakeGoogle } from "../server/fake-google.mts";
import type { FixtureItem, FixtureModel, FixtureRun, FixtureSample, FixtureThread } from "./fixture-scenarios.mts";

export const RECEIPT_SAMPLES: FixtureSample[] = [
  { slug: "alpha", name: "Atlas", shape: "sphere", color: "green", primary: true, pinned: true },
  { slug: "beta", name: "Beta", shape: "clover", color: "orange", primary: false },
];

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** The next one of this weekday (0: Sunday), at this time here. */
function next(weekday: number, hours: number, minutes = 0) {
  const at = new Date();
  at.setDate(at.getDate() + ((weekday - at.getDay() + 7) % 7 || 7));
  at.setHours(hours, minutes, 0, 0);
  return at.toISOString();
}
/** A moment as Google gives it, with its zone. */
const moment = (dateTime: string) => ({ dateTime, timeZone: "America/Sao_Paulo" });
const span = (start: string, hours = 1) => ({
  start: moment(start),
  end: moment(new Date(Date.parse(start) + hours * HOUR).toISOString()),
});
const timed = (at: string) => ({ at, allDay: false });
const DENTIST = next(4, 14);
const GYM = { was: next(3, 17), is: next(3, 18, 30) };
const DINNER = { was: next(5, 19), is: next(5, 20), now: next(6, 21) };

const CALENDAR = "api.calendars.calendarEvents";
const GMAIL = "api.users.gmailUsers";
export const RECEIPT_TOOLS: Record<string, ToolFacts[]> = {
  "google-calendar": APP_TOOLS.agenda!,
  gmail: APP_TOOLS.gmail!,
};

const SHOPS = [
  "Nubank",
  "Amazon",
  "Mercado Livre",
  "Inter",
  "Magalu",
  "Enjoei",
  "Shopee",
  "Kabum",
  "C6",
  "Decolar",
  "Livraria",
  "iFood",
];
const mails = (chat: string) =>
  SHOPS.map((from, index) => ({
    id: `${chat}-${index}`,
    from,
    subject: `${index % 2 ? "Sua compra chegou" : "Fatura fechada"} · ${from}`,
  }));

/** The calendar and the inbox, as they are now. */
export function receiptGoogle() {
  const google = fakeGoogle();
  const event = (id: string, summary: string, start: string, more: object = {}) =>
    google.addEvent(id, { etag: `"${id}"`, updated: new Date().toISOString(), summary, ...span(start), ...more });
  event("dentist", "Consulta com a dentista", DENTIST);
  event("gym", "Academia", GYM.is);
  event("dinner", "Jantar com a Ana", DINNER.now, { etag: '"dinner-ana"' });
  event("broken", "Reunião de condomínio", next(2, 19));
  for (const { id, from, subject } of mails("inbox"))
    google.addMail(id, ["INBOX"], { from: `${from} <oi@x.test>`, subject });
  const run = (one: any) => {
    const tool = String(one.path).replace(/^tools\["[^"]+"\]\.|^tools\.[^.]+\./, "");
    // This one's app takes no change.
    if (one.input?.input?.path?.eventId === "broken" && tool.endsWith("Delete"))
      return fails.app("DELETE /calendars/{calendarId}/events/{eventId}", 400, "Bad Request");
    return google.call(tool, one.input);
  };
  const mcp = (message: any): unknown => {
    if (message.id === undefined) return null;
    const reply = (result: unknown) => ({ jsonrpc: "2.0", id: message.id, result });
    if (message.method === "initialize")
      return reply({ protocolVersion: "2025-06-18", capabilities: {}, serverInfo: { name: "fixture", version: "1" } });
    if (message.method !== "tools/call" || message.params?.name !== "call") return reply({});
    const { calls } = message.params.arguments;
    const value = Array.isArray(calls) ? calls.map(run) : run(calls);
    return reply({ structuredContent: { status: "completed", execution: { ok: true, value, toolCalls: [] } } });
  };
  return { google, mcp, tools: RECEIPT_TOOLS };
}

type Turn = {
  thread: string;
  title: string;
  ago: number;
  task: string;
  answer: string;
  tag?: string;
  lines: Partial<StoredLine>[];
};
const OWNER = { id: null, name: "Nitoba" };
const app = (id: string) =>
  ({
    "google-calendar": { id, name: "Google Agenda" },
    gmail: { id, name: "Gmail" },
    "google-sheets": { id, name: "Google Planilhas" },
  })[id]!;
const event = (
  did: "created" | "changed" | "deleted",
  title: string,
  start: string,
  was?: string,
): Partial<StoredLine> => ({
  app: app("google-calendar"),
  tool: `${CALENDAR}${did === "created" ? "Insert" : did === "changed" ? "Patch" : "Delete"}`,
  toolTitle: "Criar evento",
  what: { kind: "event", did, title, start: timed(start), ...(was ? { before: { title, start: timed(was) } } : {}) },
  way: "undo",
});
const back = (eventId: string, more: object = {}) =>
  ({
    kind: "event-made" as const,
    account: "acc",
    tool: `${CALENDAR}Insert`,
    calendarId: "primary",
    eventId,
    etag: `"${eventId}"`,
    print: "",
    ...more,
  }) as StoredLine["back"];
/** The version an event had before the bot changed it. */
const BEFORE = { old: '"before"', updated: Date.now() - 2 * DAY };
const sent: Partial<StoredLine> = {
  app: app("gmail"),
  tool: `${GMAIL}MessagesSend`,
  toolTitle: "Enviar e-mail",
  what: { kind: "mail-sent", to: ["contato@clinicasorriso.test"], more: 0, subject: "Confirmação de horário" },
  way: "none",
};
const sheet: Partial<StoredLine> = {
  app: app("google-sheets"),
  tool: "api.values.sheetsSpreadsheetsValuesUpdate",
  toolTitle: "Atualizar valores",
  what: { kind: "sheet", rows: 3 },
  way: "ask",
};
const read = (chat: string): Partial<StoredLine> => ({
  app: app("gmail"),
  tool: `${GMAIL}MessagesBatchModify`,
  toolTitle: "Marcar e-mails",
  what: { kind: "mail-marked", did: "read", count: 12, from: ["Nubank", "Amazon"] },
  way: "undo",
  back: {
    kind: "labels",
    account: "acc",
    tool: `${GMAIL}MessagesBatchModify`,
    batch: true,
    mails: mails(chat).map((one) => ({ ...one, added: [], removed: ["UNREAD"] })),
  },
});
const PROGRAM: ReceiptWhat = {
  kind: "program",
  code: `const events = await tools["google-calendar"].api.calendars.calendarEventsList({\n  input: { path: { calendarId: "primary" } },\n});\nconst clash = events.items.filter((one) => one.start.dateTime.includes("T17"));\nreturn clash.map((one) => one.summary);`,
  cut: false,
};
const undone = (state: object, minutes: number) =>
  ({ at: new Date(Date.now() - minutes * MINUTE).toISOString(), by: OWNER, ...state }) as StoredLine["undo"];

const TURNS: Turn[] = [
  {
    thread: "rcp-dentist",
    title: "Consulta da dentista",
    ago: 8 * MINUTE,
    task: "Confirma a dentista para quinta às 14h e anota o gasto",
    answer:
      "Confirmado para quinta às 14:00. Coloquei na agenda, somei R$ 280,00 nos gastos da casa e limpei os e-mails que já estavam resolvidos.",
    lines: [
      { ...event("created", "Consulta com a dentista", DENTIST), back: back("dentist") },
      sent,
      sheet,
      read("inbox"),
    ],
  },
  {
    thread: "rcp-after",
    title: "Depois de desfazer",
    ago: 40 * MINUTE,
    task: "Desfaz o que deu errado",
    answer: "Feito.",
    lines: [
      { ...event("created", "Consulta com a dentista", DENTIST), undo: undone({ state: "done" }, 31) },
      { ...sheet, asked: { at: new Date(Date.now() - 30 * MINUTE).toISOString(), by: OWNER } },
      {
        ...read("gone"),
        undo: undone(
          {
            state: "partial",
            back: 9,
            total: 12,
            again: false,
            left: mails("gone")
              .slice(0, 3)
              .map(({ from, subject }) => ({ from, subject, why: "deleted" })),
          },
          29,
        ),
      },
      sent,
    ],
  },
  {
    thread: "rcp-week",
    title: "Organizar a semana",
    ago: 3 * HOUR,
    task: "Olhe a minha semana e resolva o que bater no mesmo horário.",
    answer:
      "Sua semana tem 6 compromissos. Dois batiam no mesmo horário na quarta, então mudei o da academia para as 18:30.",
    tag: "kinbot:chat",
    lines: [
      {
        ...event("changed", "Academia", GYM.is, GYM.was),
        back: back("gym", {
          kind: "event-changed",
          tool: `${CALENDAR}Patch`,
          ...BEFORE,
          was: span(GYM.was),
          left: span(GYM.is),
        }),
      },
      { app: { id: "", name: "" }, tool: "execute", toolTitle: "execute", what: PROGRAM, way: "ask" },
    ],
  },
  {
    thread: "rcp-moved",
    title: "Mudou depois",
    ago: 70 * MINUTE,
    task: "Passa o jantar para as 20h",
    answer: "Pronto, o jantar ficou para as 20:00.",
    lines: [
      {
        ...event("changed", "Jantar com a Ana", DINNER.is, DINNER.was),
        back: back("dinner", {
          kind: "event-changed",
          tool: `${CALENDAR}Patch`,
          ...BEFORE,
          was: { start: moment(DINNER.was) },
          left: { start: moment(DINNER.is) },
        }),
      },
    ],
  },
  {
    thread: "rcp-problems",
    title: "Problemas",
    ago: 2 * HOUR,
    task: "Arruma a agenda da semana",
    answer: "Terminei o que deu.",
    lines: [
      { ...event("created", "Reunião de condomínio", next(2, 19)), back: back("broken") },
      { ...event("deleted", "Aula de violão", next(1, 10)), undo: undone({ state: "unknown" }, 60) },
      { ...event("deleted", "Almoço de equipe", next(1, 12)), undo: undone({ state: "gone" }, 60) },
      { ...event("created", "Dentista das crianças", next(2, 9)), outcome: "unanswered", way: "ask" },
      { ...sheet, outcome: "error" },
    ],
  },
  {
    thread: "rcp-account",
    title: "Outra conta",
    ago: 90 * MINUTE,
    task: "Deixa a agenda pronta",
    answer: "Agenda pronta.",
    lines: [
      { ...event("created", "Pilates", next(1, 7)), back: back("pilates", { mark: "another account" }) },
      { ...event("created", "Aula de inglês", next(2, 18)), undo: undone({ state: "missing" }, 70) },
      { ...event("changed", "Churrasco", next(6, 13)), undo: undone({ state: "wider", why: "guests" }, 70) },
      { ...sheet, app: { id: "notas", name: "Notas" }, tool: "notes.create", what: { kind: "tool" } },
      { ...sheet, outcome: "paused", part: { index: 0, of: 2 }, requestId: "apr_1" },
    ],
  },
  {
    thread: "rcp-wont",
    title: "Só com o bot",
    ago: 80 * MINUTE,
    task: "Ajeita os horários de sexta",
    answer: "Sexta ajeitada.",
    lines: [
      { ...event("changed", "Natação", next(5, 8), next(5, 7)), way: "ask", undo: undone({ state: "refused" }, 70) },
      { ...event("created", "Reunião da escola", next(5, 15)), way: "ask", undo: undone({ state: "approve" }, 70) },
      {
        ...event("created", "Entrega do sofá", next(5, 17)),
        way: "ask",
        outcome: "paused",
        midway: true,
        requestId: "elc_1",
      },
    ],
  },
  {
    thread: "rcp-late",
    title: "Fora do prazo",
    ago: DAY + HOUR,
    task: "Marca a revisão do carro",
    answer: "Marquei a revisão para terça às 9:00.",
    lines: [{ ...event("created", "Revisão do carro", next(2, 9)), back: back("late") }],
  },
];

/** The receipt's own file, where the gateway keeps it. */
export async function seedReceipts(keys: string) {
  let serial = 0;
  const lines = TURNS.flatMap(({ thread, ago, lines: done }) =>
    done.map((line, index): StoredLine => ({
      id: `rcp_${String(++serial).padStart(24, "0")}`,
      at: new Date(Date.now() - ago + (index + 1) * 2_000).toISOString(),
      app: { id: "", name: "" },
      tool: "",
      toolTitle: "",
      what: { kind: "tool" },
      outcome: "done",
      way: "ask",
      from: [{ threadId: thread, rooms: [], privateChat: false }],
      ...line,
    })),
  );
  // One made while two conversations were going on: it is in the bot's day alone.
  lines.push({
    ...lines[0]!,
    id: `rcp_${"f".repeat(24)}`,
    at: new Date(Date.now() - 5 * MINUTE).toISOString(),
    what: { kind: "mail-marked", did: "archived", count: 2, from: ["Inter"] },
    app: app("gmail"),
    way: "ask",
    from: [],
  });
  delete lines.at(-1)!.back;
  // What was done in Ana's private chat: the owner sees how many, by app.
  for (const [index, id] of ["google-calendar", "google-calendar", "gmail"].entries())
    lines.push({
      ...lines[2]!,
      id: `rcp_${String(index).padStart(24, "e")}`,
      at: new Date(Date.now() - 20 * MINUTE).toISOString(),
      app: app(id),
      from: [{ threadId: "dm", rooms: [], privateChat: true, chat: { id: "dm_ana", personId: "ana" } }],
    });
  lines.sort((a, b) => a.at.localeCompare(b.at));
  await mkdir(path.join(keys, "receipts"), { recursive: true, mode: 0o700 });
  await writeFile(
    path.join(keys, "receipts", "alpha.json"),
    JSON.stringify({ version: 1, lines, lostAt: null, cutAt: null }),
    { mode: 0o600 },
  );
}

export function seedAppReceipt({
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
  for (const { thread: id, title, ago, task, answer } of TURNS) {
    const began = Date.now() - ago;
    const at = (seconds: number) => new Date(began + seconds * 1_000).toISOString();
    const run = `${id}-run`;
    threads.push({
      ...alpha,
      id,
      title,
      tags: ["kinbot:chat"],
      pendingRuntimeRequest: null,
      pinnedAt: null,
      archivedAt: null,
      status: "idle",
      activeRunId: null,
      latestRunId: run,
      latestRunStartedAt: at(0),
      modelSelection: model,
      latestVisibleMessage: null,
      lastVisitedAt: at(60),
      createdAt: at(-60),
      updatedAt: at(30),
      latestUserMessageAt: at(0),
      latestRunCompletedAt: at(30),
      lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: id },
    } as FixtureThread);
    const item = (ordinal: number, type: string, seconds: number, extra: object) =>
      ({
        id: `${id}-${ordinal}`,
        threadId: id,
        ordinal,
        type,
        runId: run,
        status: "completed",
        title: null,
        startedAt: at(seconds),
        completedAt: at(seconds),
        updatedAt: at(seconds),
        parentItemId: null,
        ...extra,
      }) as FixtureItem;
    items.set(id, [
      item(1, "user_message", 0, {
        messageId: `${run}-m`,
        createdBy: "user",
        creationSource: "web",
        attachments: [],
        text: task,
      }),
      item(2, "dynamic_tool", 4, {
        toolName: "mcp__executor__call",
        input: { calls: { path: "tools.google-calendar.api.calendars.calendarEventsInsert" } },
        output: '{"status":"completed"}',
      }),
      item(3, "assistant_message", 30, { messageId: `${run}-a`, text: answer }),
    ]);
    runs.set(id, [
      {
        id: run,
        threadId: id,
        ordinal: 1,
        status: "completed",
        requestedAt: at(0),
        startedAt: at(0),
        completedAt: at(30),
        modelSelection: model,
        userMessageId: `${run}-m`,
      } as FixtureRun,
    ]);
  }
}
