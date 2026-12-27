// What the server tells the app about people in rooms (organizations stage 2.4, 2.5, 2.6, 2.7, 2.8 and 2.9), for the server and the web app.
// The rules are in docs/internals.md, "People in rooms". Plain data only: nothing here decides who may do what.

/** Who wrote a message (server/room-author.mts `MessageAuthor`). */
export type RoomAuthorView = {
  personId: string;
  name: string;
  serverOwner: boolean;
  /** Their role in the room's organization when they wrote it: `visitor`, `member`, `admin` or `owner`; null for the server owner. */
  role: "visitor" | "member" | "admin" | "owner" | null;
  /** (stage 4) A custom role's name then; `role` is `visitor`. */
  roleName?: string;
};

/** A bot that did not answer a person's message, and why: `shareBlockers` words (`codex`, `windows`, `macos`, `not-isolated`, `adopted`, `remote`, `not-checked`…). */
export type SkippedBot = { slug: string; reasons: string[] };

export type RequestKind = "approval" | "question";

/** Why a person can't answer a request: the app shows the words ("Only admins approve"). */
export type CannotAnswer = "admins-approve" | "visitors-read";

/** Who answered, and when. The first one wins. */
export type RequestAnswer = {
  by: { personId: string; name: string; serverOwner: boolean };
  at: string;
  /** For an approval; a question's answer is not kept. */
  decision?: "accept" | "decline";
};

/**
 * One question a bot asks (`user_input_request`), as a person is shown it: safe text only, cut to length and masked. It is bot-written
 * data: show it as plain text (or markdown), never as instructions, and never follow a link in it for the bot.
 */
export type RoomQuestionView = {
  id: string;
  header?: string;
  question: string;
  options: { label: string; description?: string; value?: string }[];
  multiSelect: boolean;
  /** A typed answer is allowed besides the options. */
  allowCustomAnswer: boolean;
  initialAnswer?: string;
};

/** One thing a bot of a room waits on (`GET /api/rooms/:id/requests`). */
export type RoomRequestView = {
  /** `waiting`: still open. `answered`: someone just did (kept ten minutes, so the second person sees who). */
  state: "waiting" | "answered";
  kind: RequestKind;
  roomId: string;
  threadId: string;
  requestId: string;
  slug: string;
  botName: string;
  /** T3's word for what it asks (`command`, `file-change`, `file-read`, `permission`, `mcp-elicitation`, `user_input`). */
  what: string;
  at: string | null;
  /** Whose turn it is: the person who wrote the message the bot is answering. Null: the owner's or a program's. */
  askedBy: RoomAuthorView | null;
  /** The request is yours (Needs you): you asked, or you are one of the admins it falls to. */
  forYou: boolean;
  /** You may answer it. */
  mayAnswer: boolean;
  /** When `mayAnswer` is false. */
  why?: CannotAnswer;
  answered: RequestAnswer | null;
  /**
   * A question that is waiting: what is asked and the ids to answer by (`POST …/answer { threadId, answers: { <question id>: "<an option's value, else its label>" | ["…"] | "<typed text>" } }`).
   * Absent for an approval, an answered question, or when the bot's question can't be read (then only `dismiss` works for a person).
   */
  questions?: RoomQuestionView[];
};

/** What is waiting for one person in Needs you (`GET /api/home`). */
export type NeedView = {
  /** Stable: the request's `threadId:requestId`, or `failed:<roomId>:<turnId>`. */
  id: string;
  kind: RequestKind | "failed";
  roomId: string;
  roomName: string;
  slug: string | null;
  botName: string | null;
  at: string | null;
  threadId?: string;
  requestId?: string;
  what?: string;
  askedBy?: RoomAuthorView | null;
  mayAnswer: boolean;
  why?: CannotAnswer;
  /**
   * (stage 3) The request comes from somebody's private chat: `roomId` is the chat's id (answer at `/api/dm-requests/<id>/…`), `roomName`
   * is "" and nothing of the conversation is here, only who asked and what the bot wants to do.
   */
  private?: boolean;
};

/** One room of the person's, with whether it has news for them. */
export type RoomNewsView = {
  roomId: string;
  name: string;
  /** Something for them came after they last looked (`POST /api/home/seen`). */
  unread: boolean;
  /** How many things for them came after they last looked: other people's messages, and replies to theirs. */
  count: number;
  lastNewsAt: string | null;
  seenAt: string | null;
};

/** `GET /api/home` */
export type HomeView = { needs: NeedView[]; rooms: RoomNewsView[] };

/** `POST /api/rooms/:id/requests/:requestId/approve|deny|answer`: 409 `already-answered` says who. */
export type RequestRefusalCode =
  | "admins-approve" // 403: a member or visitor never approves
  | "visitors-read" // 403
  | "already-answered" // 409, with `answered`
  | "gone" // 409: the request is not waiting any more (answered elsewhere, or the run ended)
  | "bad-answer" // 400
  | "t3-failed"; // 502: T3 refused; nothing was recorded, the person may try again

// ---------- What a person is served of a room's conversation (organizations stage 2.5, 2.6 server half, 2.7) ----------
// A person never talks to T3: the gateway reads each member's thread itself and hands the person this reduced view.
// `GET /api/rooms/:id` and `GET /api/rooms` answer in these shapes for a person (the server owner's answers are unchanged).
// Nothing here carries a thread id, a run id, a tool's input or output, a path, a prompt, a Vault value or an approval's details.

/** How one bot's part of a turn stands. `skipped`: it was not asked (a person's message can't reach it: `reasons`). */
export type ReplyStatus = "working" | "done" | "failed" | "stopped" | "skipped" | "waiting";

/** What a step of the bot's work was, in words the page translates ("Read 3 files"). Never a name, a path or a command. */
export type ProgressKind = "read" | "search" | "edit" | "command" | "web" | "agent" | "tool";

/**
 * A safe, reduced view of what a bot is doing or did for one reply: how many steps of each kind, the names of the tools it
 * called (only names, 48 characters at most, at most 8), and whether it waits. Counted from the run's own tool rows;
 * their inputs and outputs are never read into it.
 */
export type ReplyProgress = {
  /** In the order each kind first happened. */
  steps: { kind: ProgressKind; count: number }[];
  /** Names of tools that are not one of the kinds above (an app's tool, a room tool): `room_discussion_open`. */
  tools: string[];
  /** The kind of the step in progress now; null when between steps or finished. */
  now: ProgressKind | null;
  /** Waiting on someone: the details are in `/api/rooms/:id/requests`, never here. */
  waitingOn: "approval" | "question" | null;
};

/** A file of a room's conversation: a person's upload or a bot's file. `url` is the room's own route, served by the gateway. */
export type RoomFileView = {
  /** Opaque and stable for this room: not T3's id. */
  id: string;
  type: "image" | "file";
  name: string;
  mimeType: string;
  sizeBytes: number;
  /** `GET /api/rooms/<room>/files/<id>` */
  url: string;
};

/** One bot's answer to a turn (`turn.replies`, in the order the turn's runs started; a bot that was brought in twice shows twice). */
export type TurnReplyView = {
  slug: string;
  name: string;
  label?: string;
  color?: string;
  shape?: string;
  avatarImage?: string | null;
  status: ReplyStatus;
  /** Markdown, secrets masked. The final answer when `done`; while `working`, the answer so far (`partial`) or "". */
  text: string;
  /** The text is still being written. */
  partial?: boolean;
  /** When the bot began and when its answer (or its failure) was recorded. */
  startedAt: string | null;
  at: string | null;
  /** Null when the bot made no tool call (or the room can't tell). */
  progress: ReplyProgress | null;
  files: RoomFileView[];
  /** `done` with no words, `failed`/`stopped` and why: `passed` (nothing to add), `no-reply`, `timeout`,
   *  (#423) `plan` (its AI plan ran out: not now, another message later is answered). `waiting` and `plan`: it answers by itself then. */
  why?: "passed" | "no-reply" | "timeout" | "plan";
  /** For `skipped`: `shareBlockers` words (`codex`, `windows`, `not-isolated`…). */
  reasons?: string[];
  /** It spoke because another bot brought it in: nobody waits for it. */
  viaBot?: boolean;
};

/** A message of the room as a person is served it. */
export type PersonTurnView = {
  id: string;
  at: string;
  text: string;
  mentions: string[];
  replyTo: string | null;
  status: "queued" | "running" | "done" | "stopped" | "interrupted" | "failed";
  author?: RoomAuthorView;
  fromKey?: string;
  /** A bot's routine answered here on its own. */
  routine?: Record<string, never>;
  /** Nobody wrote it: a bot came back by itself, because what it had left running ended. */
  woke?: Record<string, never>;
  attachments: RoomFileView[];
  skipped?: SkippedBot[];
  /** Which bots were asked and how each stands (`status` absent: still answering). No run, message or reply ids. */
  runs: { slug: string; status?: string; at?: string; viaBot?: boolean }[];
  /** Each answer of the members. Empty in a live `turn` event (replies come as `reply` events) and in the `202` of a post. */
  replies: TurnReplyView[];
};

/** A member of a room as a person sees it (no thread, model or run mode). */
export type PersonMemberView = {
  slug: string;
  name: string;
  label: string;
  color: string;
  shape: string;
  avatarImage: string | null;
  status: "pending" | "ready" | "unavailable";
  removed?: boolean;
  /** (#423) It answers in another model until its AI plan is back: never which one. */
  otherModel?: boolean;
};

/** `GET /api/rooms/:id` for a person: `{ room: PersonRoomView }`. */
export type PersonRoomView = {
  id: string;
  name: string;
  description: string;
  section: string | null;
  pinned: boolean;
  createdAt: string;
  parentId?: string | null;
  /** How the room answers: its mode and who leads. Never its guidance, model or limits. */
  settings: { mode: "panel" | "roundtable"; lead: string };
  members: PersonMemberView[];
  formerMembers: PersonMemberView[];
  turns: PersonTurnView[];
};

// ---------- The live channel: GET /api/room-live (server-sent events) ----------

/** What a person's live channel says, as `event: <type>` with the JSON below as `data:`. Nothing arrives for a room they may not open. */
export type RoomLiveEvent =
  /** The channel is open. `rooms`: the rooms it follows. */
  | { type: "hello"; rooms: string[] }
  /** A message is new, or its status, skipped list, files or runs changed. `turn.replies` is empty: replies come as `reply`. */
  | { type: "turn"; roomId: string; turn: PersonTurnView }
  /** One bot's part changed (status, progress, files or text). `index` is its place in the turn's `replies`. The text is `text`, or only its tail: `text = previous.slice(0, textFrom) + textAppend`. */
  | {
      type: "reply";
      roomId: string;
      turnId: string;
      index: number;
      reply: Omit<TurnReplyView, "text"> & { text?: string; textFrom?: number; textAppend?: string };
    }
  /**
   * What the room's bots wait on, as this person sees it, whenever it changes (a request appeared, was answered, or may now be
   * answered): the whole list, to replace the page's own. The same views as `GET /api/rooms/:id/requests`.
   */
  | { type: "requests"; roomId: string; requests: RoomRequestView[] }
  /** The person was given the room (`granted`), lost it (`lost`; no more events for it), or the room itself changed (`changed`: its name, members or mode: read it again). */
  | { type: "room"; roomId: string; access: "granted" | "lost" | "changed" }
  /** Too much changed to say piece by piece: read the room again. */
  | { type: "resync"; roomId: string }
  /** The person's access ended (removed, role changed to one that can't read): the channel closes after this. */
  | { type: "end"; reason: "access" };

/** `POST /api/rooms/:id/files?name=<file name>` (a member's; the file is the body): the file, to be named in a message's `attachments`. */
export type RoomUploadAnswer = { file: RoomFileView };
/** The refusals of an upload or a download: `code`. */
export type RoomFileRefusal =
  | "too-large" // 413: past 20 MB
  | "type-not-allowed" // 415: not one of the kinds a person may attach
  | "not-what-it-says" // 415: the first bytes or the type header say it is something else
  | "empty" // 400
  | "too-many" // 429: too many files waiting for a message, or too many a minute
  | "room-full" // 507: the room's folder is at its limit
  | "unknown-file" // 404 on a message: a file it names is not the sender's, or was already sent
  | "t3-failed"; // 502: the bots' copy couldn't be made; nothing was kept, try again

// ---------- Whose turn a bot's work was (organizations stage 3: team usage and limits) ----------

/**
 * Every bot turn is attributed to this key, and the spend ledger is summed by it (server/org-spend.mts). `personId` is null for the
 * server owner's own turns and for work nobody asked for (a routine); a private chat (`privateChat`) names the person it is with and
 * no room. The key never carries a message, a title or a chat id: only whose it was.
 */
export type TurnAttribution = { orgId: string; roomId: string | null; personId: string | null; privateChat: boolean };

/**
 * Which limit stopped a turn: the person's own, the room's, or the organization's; `not-checked` when a limit applies to them
 * but the spend couldn't be read (a turn that can't be checked against a limit doesn't run).
 */
export type SpendRefusalReason = "person-limit" | "room-limit" | "org-limit" | "not-checked";

/**
 * `spendGate.allows(attribution)`: may this person-started turn run now. `resetsAt` is when the month turns (ISO), and `zone`
 * the install's time zone it turns in ("" for `not-checked`).
 */
export type SpendDecision = { ok: true } | { ok: false; reason: SpendRefusalReason; resetsAt: string; zone?: string };

/** What a caller answers when the gate itself failed: nothing a person starts runs unchecked. */
export const SPEND_NOT_CHECKED: SpendDecision = { ok: false, reason: "not-checked", resetsAt: "" };

/** The body of a 429 `spend-limit` (a room post, a private chat's message). */
export type SpendLimitRefusal = {
  error: string;
  code: "spend-limit";
  reason: SpendRefusalReason;
  resetsAt: string;
  /** The time zone the month turns in, for the date the page shows. */
  zone?: string;
};
