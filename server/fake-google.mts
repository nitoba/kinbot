// A made-up Google Calendar and Gmail behind Executor, for the receipt's tests and its fixture. No kinder than the real ones: what they
// take is written from Google's public definition of each API (calendar v3 rev. 20261216, gmail v1), and how a call fails is Executor's
// own way of saying it (UsefulSoftwareCo/executor, branch v2, b96e676f). A change here changes what the next read says. The calendar's
// tool paths, the account every call names and the words of the rate limit are as a real account gave them on 2026-12-25.
import type { ToolFacts } from "../shared/tool-access.mts";

type Json = Record<string, any>;
const reads = (name: string) => ({ name, readOnly: true, annotations: { readOnlyHint: true } });
export const APP_TOOLS: Record<string, ToolFacts[]> = {
  agenda: [
    reads("api.calendars.calendarEventsGet"),
    reads("api.calendars.calendarEventsList"),
    { name: "api.calendars.calendarEventsInsert", title: "Create event" },
    { name: "api.calendars.calendarEventsPatch", title: "Change event" },
    { name: "api.calendars.calendarEventsUpdate" },
    { name: "api.calendars.calendarEventsDelete", title: "Delete event" },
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
    { name: "api.users.gmailUsersMessagesUntrash" },
    { name: "api.users.gmailUsersThreadsModify" },
    { name: "api.users.gmailUsersMessagesSend", title: "Send e-mail" },
  ],
  planilhas: [{ name: "api.values.sheetsSpreadsheetsValuesUpdate", title: "Update values" }],
  // An app that says one of its reads writes.
  notas: [{ name: "notes.get", annotations: { readOnlyHint: false } }, { name: "notes.create" }],
};

// ---------- how Executor says a call failed ----------

const failure = (code: string, status: number, message: string) => ({
  ok: false,
  error: {
    kind: "ToolFailure",
    message: `${code} (HTTP ${status}): ${message} Retryable (unchanged call): no. Phase: call.`,
    response: { code, status, message, recovery: { action: "Read it.", instructions: "Read it." }, retryable: false },
  },
});
/** What Executor says of an app that turned the account away, by the app's number. */
const PROVIDER: Record<number, string> = {
  401: "rejected the credentials",
  403: "refused the request",
  429: "is limiting requests",
};
export const fails = {
  /**
   * The app's API said no, or broke: always 502 to Executor's client, with the app's number in the text. 401, 403, 429 and 5xx have a
   * name of their own, and of those only 403 brings the app's words; the others end with them.
   */
  app: (request: string, status: number, stated = "Not Found") =>
    PROVIDER[status] || status >= 500
      ? failure(
          "AppProviderFailed",
          502,
          `The connected service ${PROVIDER[status] ?? "returned a server error"} (HTTP ${status}) while calling a tool.${status === 403 ? ` The service reported ${status}: ${JSON.stringify(stated)}.` : ""}`,
        )
      : failure(
          "ToolCallFailed",
          502,
          `The app's API call failed: ${request} responded with HTTP ${status} (application/json; charset=UTF-8, 210 bytes), which matches no error with a message in the API's OpenAPI document. It stated: ${JSON.stringify(stated)} (code: ${status}).`,
        ),
  /** Google's own limit, which comes as a 403. Its sentence names whose account it is. */
  limited: (account: string) =>
    failure(
      "AppProviderFailed",
      502,
      `Google Calendar is limiting requests for account “${account}” (HTTP 403) while calling a tool. The service reported 403: "Rate Limit Exceeded".`,
    ),
  /** No account was named. */
  noAccount: () => failure("AppAccountRequired", 409, "Choose the account to call this tool with."),
  /** No answer came from the app's API. */
  silent: (request: string) =>
    failure("ToolCallFailed", 502, `The app's API call failed: ${request} failed before a response arrived.`),
  /** The tool's own code broke. */
  thrown: (message: string) => failure("ToolCallFailed", 502, `The app threw Error: ${message}`),
  /** What it was given isn't what its schema takes: checked before the tool runs. */
  input: (found: readonly string[]) => failure("InputInvalid", 422, `Input failed validation: ${found.join("; ")}`),
  /** It ran, and what it answered doesn't fit. */
  tooLarge: () =>
    failure(
      "ToolResultTooLarge",
      413,
      "The tool finished, but its result is 9 MB, more than an Executor chat session can hold, so it was not returned. Any change the tool made has happened.",
    ),
  /** It never started. */
  notYet: () =>
    failure("ToolNotRunYet", 503, "The tool did not run, so nothing changed. Its results are large, and this chat"),
  /** A person said no to it. */
  denied: () => ({ ok: false, error: { kind: "ToolFailure", message: "ApprovalDenied" } }),
};

// ---------- what each tool takes ----------

type Shape = "string" | "boolean" | "integer" | "any" | [Shape] | { [key: string]: Shape };
const MOMENT: Shape = { date: "string", dateTime: "string", timeZone: "string" };
const EVENT: Shape = {
  summary: "string",
  description: "string",
  location: "string",
  colorId: "string",
  eventLabelId: "string",
  start: MOMENT,
  end: MOMENT,
  originalStartTime: MOMENT,
  status: "string",
  transparency: "string",
  visibility: "string",
  recurrence: ["string"],
  recurringEventId: "string",
  attendees: [
    { email: "string", displayName: "string", optional: "boolean", responseStatus: "string", self: "boolean" },
  ],
  attendeesOmitted: "boolean",
  reminders: "any",
  id: "string",
  etag: "string",
  sequence: "integer",
};
const LABELS: Shape = { addLabelIds: ["string"], removeLabelIds: ["string"] };
type Takes = { path: Shape; query?: Shape; body?: Shape; needs?: string[] };
const CALENDAR_ID = { calendarId: "string" } as const;
const ONE_EVENT = { ...CALENDAR_ID, eventId: "string" } as const;
const SENDS: Shape = { sendUpdates: "string", conferenceDataVersion: "integer" };
const USER = { userId: "string" } as const;
const ONE = { ...USER, id: "string" } as const;
const FORMAT: Shape = { format: "string", metadataHeaders: ["string"] };
const TAKES: Record<string, Takes> = {
  calendarEventsGet: { path: ONE_EVENT, query: { maxAttendees: "integer", timeZone: "string" } },
  calendarEventsList: { path: CALENDAR_ID, query: { timeMin: "string", timeMax: "string" } },
  calendarEventsInsert: { path: CALENDAR_ID, query: SENDS, body: EVENT },
  calendarEventsPatch: { path: ONE_EVENT, query: SENDS, body: EVENT },
  calendarEventsUpdate: { path: ONE_EVENT, query: SENDS, body: EVENT },
  calendarEventsDelete: { path: ONE_EVENT, query: { sendUpdates: "string" } },
  calendarCalendarsGet: { path: CALENDAR_ID },
  gmailUsersGetProfile: { path: USER },
  gmailUsersMessagesGet: { path: ONE, query: FORMAT },
  gmailUsersMessagesList: { path: USER, query: { q: "string" } },
  gmailUsersThreadsGet: { path: ONE, query: FORMAT },
  gmailUsersMessagesModify: { path: ONE, body: LABELS },
  gmailUsersThreadsModify: { path: ONE, body: LABELS },
  gmailUsersMessagesBatchModify: { path: USER, body: { ids: ["string"], ...LABELS } },
  gmailUsersMessagesTrash: { path: ONE },
  gmailUsersMessagesUntrash: { path: ONE },
};

/** What is wrong with a value, as Executor's own check of a schema says it. No type here takes `null`: Google's don't. */
function problems(value: unknown, shape: Shape, at: string): string[] {
  if (shape === "any") return [];
  if (typeof shape === "string") {
    const right = shape === "integer" ? Number.isInteger(value) : typeof value === shape;
    return right ? [] : [`${at}: Expected ${shape}`];
  }
  if (Array.isArray(shape))
    return Array.isArray(value)
      ? value.flatMap((one, index) => problems(one, shape[0], `${at}[${index}]`))
      : [`${at}: Expected array`];
  if (value === null || typeof value !== "object" || Array.isArray(value)) return [`${at}: Expected object`];
  return Object.entries(value).flatMap(([key, one]) =>
    Object.hasOwn(shape, key) ? problems(one, shape[key]!, `${at}.${key}`) : [`${at}: Unexpected key "${key}"`],
  );
}
function refusedInput(name: string, input: Json): string[] {
  const takes = TAKES[name];
  if (!takes) return [];
  const { path, query, body } = takes;
  const missing = Object.keys(path).flatMap((key) =>
    input.path?.[key] === undefined ? [`path.${key}: Missing key`] : [],
  );
  if (body && input.body === undefined) missing.push("body: Missing key");
  const shape: Shape = { path, ...(query ? { query } : {}), ...(body ? { body, contentType: "string" } : {}) };
  return [...missing, ...problems(input, shape, "input")];
}

const done = (value: unknown) => ({ ok: true, value });
/** What Google leaves out of an event: a field with nothing in it, or that says what is so anyway. */
const UNSAID: Json = { summary: "", location: "", description: "", transparency: "opaque", visibility: "default" };

export function fakeGoogle() {
  let serial = 100;
  const stamp = () => ({ etag: `"e${++serial}"`, updated: new Date(1_800_000_000_000 + serial * 1000).toISOString() });
  const events = new Map<string, Json>();
  const mails = new Map<
    string,
    { id: string; threadId: string; labelIds: string[]; subject: string; from: string; to?: string; historyId?: string }
  >();
  const put = (id: string, event: Json) => {
    const kept = Object.fromEntries(
      Object.entries(event).filter(([key, value]) => value !== undefined && UNSAID[key] !== value),
    );
    for (const key of ["start", "end"])
      if (kept[key]?.dateTime) kept[key] = { timeZone: "America/Sao_Paulo", ...kept[key] };
    events.set(id, kept);
    return kept;
  };
  /** What anybody changes, in the app or through it: only what is named, and a start or an end key by key. */
  const change = (id: string, body: Json) => {
    const old = events.get(id)!;
    const next: Json = { ...old, ...stamp(), ...body, ...(state.still ? { updated: old.updated } : {}) };
    for (const key of ["start", "end"]) if (body[key]) next[key] = { ...old[key], ...body[key] };
    return put(id, next);
  };
  /** Google takes a day or a moment, never both, and the same kind of each; what was there and isn't named stays. */
  const badTime = (event: Json) => {
    const kinds = ["start", "end"].map((key) => {
      const { date, dateTime } = event[key] ?? {};
      return date && dateTime ? "both" : date ? "day" : dateTime ? "moment" : "none";
    });
    return kinds[0] !== kinds[1] || kinds[0] === "both" || kinds[0] === "none";
  };
  const label = (id: string, { addLabelIds: add = [], removeLabelIds: remove = [] }: Json) => {
    const mail = mails.get(id)!;
    // What goes to the trash leaves the inbox, by whichever way it is sent there.
    const out = add.includes("TRASH") ? [...remove, "INBOX"] : remove;
    mail.labelIds = [...new Set([...mail.labelIds.filter((one) => !out.includes(one)), ...add])];
    if (!state.still) mail.historyId = String(++serial);
    return { id, threadId: mail.threadId, labelIds: [...mail.labelIds] };
  };
  const view = (id: string) => {
    const mail = mails.get(id)!;
    const headers = [
      { name: "From", value: mail.from },
      { name: "Subject", value: mail.subject },
      ...(mail.to ? [{ name: "To", value: mail.to }] : []),
    ];
    const { threadId, historyId = "0" } = mail;
    return { id, threadId, historyId, labelIds: [...mail.labelIds], payload: { headers } };
  };
  /**
   * Whose account the apps are connected to, and what the calendar leaves out of an answer; `slow`: how many reads of an event or an e-mail still
   * say what it was before its last change; `quota`: how many calls it takes in five seconds.
   */
  const state = {
    account: "me@x.test",
    omit: false,
    slow: 0 as number | ((id: string) => number),
    quota: Infinity,
    /** A Gmail whose `historyId` doesn't move, and a calendar whose `updated` doesn't. */
    still: false,
  };
  /** Changes that don't show yet: what an event was, for as many reads as `slow` says. */
  const unseen = new Map<string, { was: Json; reads: number }>();
  const late = (id: string, was: Json) => {
    const times = typeof state.slow === "number" ? state.slow : state.slow(id);
    if (times) unseen.set(id, { was: structuredClone(was), reads: times });
  };
  const seen = (id: string, now: Json) => {
    const old = unseen.get(id);
    return structuredClone(old && old.reads-- > 0 ? old.was : now);
  };
  /** When it was asked lately: more than `quota` in five seconds is too many. */
  let asked: number[] = [];

  function calendar(name: string, { path: at, body }: Json): Json {
    const id = String(at.eventId);
    const one = "/calendars/{calendarId}/events/{eventId}";
    if (name.endsWith("List")) return done({ items: [...events.values()].map((event) => structuredClone(event)) });
    if (name.endsWith("Insert")) {
      if (badTime(body)) return fails.app("POST /calendars/{calendarId}/events", 400, "Missing end time.");
      const own = body.id ?? `ev${++serial}`;
      const made = put(own, { id: own, status: "confirmed", ...stamp(), ...body });
      if (!state.omit) return done(structuredClone(made));
      const { attendees: _attendees, ...rest } = made;
      return done(rest);
    }
    const method = { Get: "GET", Patch: "PATCH", Update: "PUT", Delete: "DELETE" }[name.slice("calendarEvents".length)];
    const old = events.get(id);
    if (!old) return fails.app(`${method} ${one}`, 404);
    if (name.endsWith("Get")) return done(seen(id, old));
    late(id, old);
    if (name.endsWith("Delete")) {
      if (old.status === "cancelled") return fails.app(`${method} ${one}`, 410, "Resource has been deleted");
      change(id, { status: "cancelled" });
      return done(null);
    }
    // An update takes the place of the whole event.
    const whole = name.endsWith("Update");
    const next: Json = { ...(whole ? {} : old), ...body };
    if (!whole) for (const key of ["start", "end"]) if (body[key]) next[key] = { ...old[key], ...body[key] };
    if (badTime(next)) return fails.app(`${method} ${one}`, 400, "Invalid start time.");
    const { status } = old;
    return done(structuredClone(whole ? put(id, { id, status, ...stamp(), ...body }) : change(id, body)));
  }
  function gmail(name: string, { path: at, body }: Json): Json {
    const relabel = (id: string, labels: Json) => {
      late(id, view(id));
      return label(id, labels);
    };
    if (name.endsWith("BatchModify")) {
      for (const id of body.ids) if (mails.has(id)) relabel(id, body);
      return done(null);
    }
    const id = String(at.id);
    const whole = name.startsWith("gmailUsersThreads");
    const inside = whole ? [...mails.values()].filter((mail) => mail.threadId === id) : [mails.get(id)].filter(Boolean);
    const verb = name.replace(/^gmailUsers(?:Messages|Threads)/, "");
    if (!inside.length)
      return fails.app(
        `${verb === "Get" ? "GET" : "POST"} /gmail/v1/users/{userId}/${whole ? "threads" : "messages"}/{id}`,
        404,
        "Requested entity was not found.",
      );
    for (const one of inside)
      if (verb === "Trash") relabel(one!.id, { addLabelIds: ["TRASH"] });
      else if (verb === "Untrash") relabel(one!.id, { removeLabelIds: ["TRASH"] });
      else if (verb === "Modify") relabel(one!.id, body);
    if (whole) return done({ id, messages: inside.map((one) => seen(one!.id, view(one!.id))) });
    return done(
      verb === "Get"
        ? seen(id, view(id))
        : { id, threadId: mails.get(id)!.threadId, labelIds: [...mails.get(id)!.labelIds] },
    );
  }

  return {
    state,
    events,
    mails,
    addEvent: (id: string, fields: Json) => put(id, { id, status: "confirmed", ...stamp(), ...fields }),
    addMail: (
      id: string,
      labelIds: string[],
      more: Partial<{ subject: string; from: string; to: string; threadId: string }> = {},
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
    relabel: label,
    /** The next `times` it is read, it says what it was then. */
    stale: (id: string, was: Json, times = 1) => void unseen.set(id, { was: structuredClone(was), reads: times }),
    view,
    call(tool: string, given: Json): Json {
      const name = tool.split(".").at(-1)!;
      if (/^(calendar|gmail|sheets)/.test(name) && !given?.accountId) return fails.noAccount();
      asked = asked.filter((at) => at > Date.now() - 5_000);
      if (asked.push(Date.now()) > state.quota) return fails.limited(state.account);
      const input = given?.input ?? {};
      const refused = refusedInput(name, input);
      if (refused.length) return fails.input(refused);
      if (name === "gmailUsersGetProfile") return done({ emailAddress: state.account });
      if (name === "calendarCalendarsGet") {
        const { calendarId } = input.path;
        return done(calendarId === "primary" ? { id: state.account } : { id: calendarId, summary: calendarId });
      }
      if (name === "gmailUsersMessagesSend") return done({ id: "sent-1", labelIds: ["SENT"] });
      if (name === "gmailUsersMessagesList")
        return done({ messages: [...mails.values()].map(({ id, threadId }) => ({ id, threadId })) });
      if (name.startsWith("calendarEvents")) return calendar(name, input);
      if (name.startsWith("gmailUsers")) return gmail(name, input);
      return done(name.startsWith("sheets") ? { updatedRows: 3 } : {});
    },
  };
}
