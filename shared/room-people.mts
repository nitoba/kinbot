// What the server tells the app about people in rooms (organizations stage 2.4, 2.8 and 2.9), for the server and the web app.
// The rules are in docs/internals.md, "People in rooms". Plain data only: nothing here decides who may do what.

/** Who wrote a message (server/room-author.mts `MessageAuthor`). */
export type RoomAuthorView = {
  personId: string;
  name: string;
  serverOwner: boolean;
  /** Their role in the room's organization when they wrote it: `visitor`, `member`, `admin` or `owner`; null for the server owner. */
  role: "visitor" | "member" | "admin" | "owner" | null;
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
