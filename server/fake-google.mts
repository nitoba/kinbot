// A made-up Google Calendar and Gmail behind Executor, for the receipt's tests and its fixture: their tools have the real ones' names
// and answer in their shape, and a change here changes what the next read says.
import type { ToolFacts } from "../shared/tool-access.mts";

type Json = Record<string, any>;
const reads = (name: string) => ({ name, readOnly: true, annotations: { readOnlyHint: true } });
export const APP_TOOLS: Record<string, ToolFacts[]> = {
  agenda: [
    reads("api.events.calendarEventsGet"),
    reads("api.events.calendarEventsList"),
    { name: "api.events.calendarEventsInsert", title: "Create event" },
    { name: "api.events.calendarEventsPatch", title: "Change event" },
    { name: "api.events.calendarEventsUpdate" },
    { name: "api.events.calendarEventsDelete", title: "Delete event" },
    reads("api.calendars.calendarCalendarsGet"),
  ],
  gmail: [
    reads("api.users.gmailUsersMessagesGet"),
    reads("api.users.gmailUsersGetProfile"),
    reads("api.users.gmailUsersMessagesList"),
    reads("api.users.gmailUsersThreadsGet"),
    { name: "api.users.gmailUsersMessagesModify" },
    { name: "api.users.gmailUsersMessagesBatchModify" },
    { name: "api.users.gmailUsersMessagesTrash" },
    { name: "api.users.gmailUsersThreadsModify" },
    { name: "api.users.gmailUsersMessagesSend", title: "Send e-mail" },
  ],
  planilhas: [{ name: "api.values.sheetsSpreadsheetsValuesUpdate", title: "Update values" }],
  // An app that says one of its reads writes.
  notas: [{ name: "notes.get", annotations: { readOnlyHint: false } }, { name: "notes.create" }],
};

const done = (value: unknown) => ({ ok: true, value });

export function fakeGoogle() {
  let serial = 0;
  const stamp = () => ({ etag: `"e${++serial}"`, updated: new Date(1_800_000_000_000 + serial * 1000).toISOString() });
  const events = new Map<string, Json>();
  const mails = new Map<string, { id: string; threadId: string; labelIds: string[]; subject: string; from: string }>();
  const missing = { ok: false, error: { kind: "ToolFailure", message: "The app answered 404: Not Found" } };
  const change = (id: string, body: Json) => {
    const next: Json = { ...events.get(id)!, ...stamp() };
    for (const [key, value] of Object.entries(body))
      if (value === null) delete next[key];
      else if (key === "start" || key === "end")
        next[key] = Object.fromEntries(Object.entries({ ...next[key], ...value }).filter(([, one]) => one !== null));
      else next[key] = value;
    events.set(id, next);
    return next;
  };
  const relabel = (id: string, body: Json) => {
    const mail = mails.get(id)!;
    const removed = body.removeLabelIds ?? [];
    mail.labelIds = [
      ...new Set([...mail.labelIds.filter((one) => !removed.includes(one)), ...(body.addLabelIds ?? [])]),
    ];
    return { id, threadId: mail.threadId, labelIds: mail.labelIds };
  };
  const view = (id: string) => {
    const mail = mails.get(id)!;
    const headers = [
      { name: "From", value: mail.from },
      { name: "Subject", value: mail.subject },
    ];
    return { id, threadId: mail.threadId, labelIds: [...mail.labelIds], payload: { headers } };
  };
  /** Whose account the apps are connected to, and what the calendar leaves out of an answer. */
  const state = { account: "me@x.test", omit: false };
  return {
    state,
    events,
    mails,
    addEvent: (id: string, fields: Json) => events.set(id, { id, status: "confirmed", ...stamp(), ...fields }),
    addMail: (
      id: string,
      labelIds: string[],
      more: Partial<{ subject: string; from: string; threadId: string }> = {},
    ) =>
      mails.set(id, {
        id,
        threadId: id,
        labelIds,
        subject: `Subject ${id}`,
        from: `Shop ${id} <${id}@shop.test>`,
        ...more,
      }),
    change,
    call(tool: string, input: Json): Json {
      const { path: at = {}, body = {} } = input?.input ?? input ?? {};
      const name = tool.split(".").at(-1)!;
      if (name === "gmailUsersGetProfile") return done({ emailAddress: state.account });
      if (name === "calendarCalendarsGet") return done({ id: state.account });
      if (name.startsWith("calendarEvents")) {
        const id = String(at.eventId);
        if (name.endsWith("Insert")) {
          const made = { id: `ev${++serial}`, status: "confirmed", ...stamp(), ...body };
          events.set(made.id, made);
          if (!state.omit) return done(made);
          const { attendees: _attendees, ...rest } = made as Json;
          return done(rest);
        }
        if (!events.has(id)) return missing;
        if (name.endsWith("Get")) return done(structuredClone(events.get(id)));
        if (name.endsWith("Delete")) {
          change(id, { status: "cancelled" });
          return done(null);
        }
        return done(structuredClone(change(id, body)));
      }
      if (name === "gmailUsersMessagesSend") return done({ id: "sent-1", labelIds: ["SENT"] });
      if (name === "gmailUsersMessagesBatchModify") {
        for (const id of body.ids) if (mails.has(id)) relabel(id, body);
        return done(null);
      }
      if (name.startsWith("gmailUsersThreads")) {
        const inside = [...mails.values()].filter((mail) => mail.threadId === at.id);
        if (!inside.length) return missing;
        if (name.endsWith("Modify")) for (const { id } of inside) relabel(id, body);
        return done({ id: at.id, messages: inside.map(({ id }) => view(id)) });
      }
      if (name.startsWith("gmailUsersMessages")) {
        const id = String(at.id);
        if (!mails.has(id)) return missing;
        if (name.endsWith("Get")) return done(view(id));
        if (name.endsWith("Trash")) return done(relabel(id, { addLabelIds: ["TRASH"], removeLabelIds: ["INBOX"] }));
        return done(relabel(id, body));
      }
      if (name.startsWith("sheets")) return done({ updatedRows: 3 });
      return done({});
    },
  };
}
