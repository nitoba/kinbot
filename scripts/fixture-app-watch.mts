// A made-up Gmail and Google Calendar behind the fake Executor, for the routines that start with an app: the tools have the real ones'
// names and answer in their shape, and the search reads the few words Kinbot writes (`mailQuery`, server/app-watch.mts).
type Mail = { id: string; from: string; subject: string; text: string; at: number; file?: boolean; labels?: string[] };
const HOUR = 3_600_000;

export const WATCH_TOOLS = {
  gmail: [
    {
      name: "api.users.gmailUsersMessagesList",
      title: "Buscar e-mails",
      description: "Lists messages.",
      readOnly: true,
    },
    { name: "api.users.gmailUsersMessagesGet", title: "Ler um e-mail", description: "Gets a message.", readOnly: true },
    { name: "api.users.gmailUsersMessagesSend", title: "Enviar e-mail", description: "Sends a message." },
  ],
  "google-calendar": [
    { name: "api.events.calendarEventsList", title: "Listar eventos", description: "Lists events.", readOnly: true },
  ],
};

const ago = (hours: number) => Date.now() - hours * HOUR;
const words = (query: string, prefix: string) =>
  [...query.matchAll(new RegExp(`${prefix}"([^"]+)"`, "g"))].map((found) => found[1]!.toLowerCase());
const any = (list: string[], text: string) => !list.length || list.some((one) => text.toLowerCase().includes(one));

export function fakeApps() {
  let serial = 0;
  const mailbox: Mail[] = [
    { from: "AWS <faturas@aws.test>", subject: "Boleto AWS dezembro", hours: 26, file: true },
    { from: "Contador <contador@contas.test>", subject: "Fatura do contador 12/2026", hours: 50, file: true },
    {
      from: "Condomínio <sindico@vila.test>",
      subject: "2ª via, boleto do condomínio Vila das Palmeiras",
      hours: 98,
      file: true,
    },
    { from: "Loja <promo@loja.test>", subject: "Semana de ofertas", hours: 20 },
    { from: "Ana Beatriz <ana@empresa.test>", subject: "Ata da reunião de segunda", hours: 30 },
  ].map(({ hours, ...one }) => ({ id: `mail-${++serial}`, text: "Segue em anexo.", at: ago(hours), ...one }));
  const events = [
    { summary: "Reunião de caixa", hours: 30 },
    { summary: "Consulta com o contador", hours: 74 },
    { summary: "Almoço com a Ana", hours: 100 },
  ].map(({ summary, hours }) => ({
    id: `event-${++serial}`,
    status: "confirmed",
    summary,
    created: new Date(ago(hours)).toISOString(),
    updated: new Date(ago(hours)).toISOString(),
    start: { dateTime: new Date(ago(hours - 48)).toISOString() },
    organizer: { email: "ana@empresa.test", displayName: "Ana Beatriz" },
  }));
  /** `off`: the app answers nothing for a while. `odd`: it answers this, whatever it is asked. */
  const state = { off: false, odd: null as unknown, calls: [] as string[] };
  function call(path: string, { path: at = {}, query = {} }: { path?: any; query?: any }): unknown {
    state.calls.push(path);
    if (path.endsWith("MessagesList")) {
      const q = String(query.q);
      const after = Number(/after:(\d+)/.exec(q)?.[1] ?? 0) * 1000;
      const found = mailbox
        .filter((one) => one.at >= after && (!q.includes("has:attachment") || one.file))
        .filter((one) => any(words(q, "subject:"), one.subject) && any(words(q, "from:"), one.from))
        .toSorted((a, b) => b.at - a.at);
      return { messages: found.map(({ id }) => ({ id, threadId: id })), resultSizeEstimate: found.length };
    }
    if (path.endsWith("MessagesGet")) {
      const one = mailbox.find(({ id }) => id === at.id);
      return (
        one && {
          id: one.id,
          internalDate: String(one.at),
          labelIds: one.labels ?? ["INBOX"],
          snippet: one.text,
          payload: {
            headers: [
              { name: "From", value: one.from },
              { name: "Subject", value: one.subject },
            ],
          },
        }
      );
    }
    if (path.endsWith("EventsList")) {
      const from = Date.parse(query.timeMin ?? 0);
      const to = Date.parse(query.timeMax ?? "2100-01-01");
      const since = Date.parse(query.updatedMin ?? 0);
      const starts = (event: (typeof events)[number]) => Date.parse(event.start.dateTime);
      return {
        items: events.filter((one) => starts(one) >= from && starts(one) <= to && Date.parse(one.updated) >= since),
      };
    }
    return null;
  }
  return {
    state,
    /** An e-mail comes now. */
    receive: (mail: Partial<Mail>) =>
      void mailbox.push({
        id: `mail-${++serial}`,
        from: "X <x@x.test>",
        subject: "",
        text: "",
        at: Date.now(),
        ...mail,
      }),
    /** One message of Executor's MCP, and its answer; null when it takes none. */
    mcp(message: any): unknown {
      if (message.id === undefined) return null;
      const reply = (result: unknown) => ({ jsonrpc: "2.0", id: message.id, result });
      if (message.method === "initialize")
        return reply({
          protocolVersion: "2025-06-18",
          capabilities: {},
          serverInfo: { name: "fixture", version: "1" },
        });
      if (message.method !== "tools/call" || message.params?.name !== "call") return reply({});
      const { path, input } = message.params.arguments.calls;
      const value = state.off ? null : (state.odd ?? call(String(path), input.input ?? {}));
      return reply({
        structuredContent: { status: "completed", execution: { ok: !!value, value: { ok: !!value, value } } },
      });
    },
  };
}
