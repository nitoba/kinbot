// The pushes of a private chat (organizations stage 3, front 1). They carry no word of it: no message, no reply, no title of the chat.
// "<bot>: Answered" goes to the person alone; a request for an approval goes to the admins it falls to (and to the server's owner, who
// hears every one), as "<bot>: Waiting for an approval", and the person who asked is taken to their chat. Nothing else is sent to
// anybody else: an admin is never told a private chat had a reply, and the server's owner is not told of one either.
import type { RoomNotification } from "./room-turn.mts";
import type { Room } from "./rooms.mts";

/** Who hears a push, as `pushStore.send` takes it. */
export type Audience = { people: ReadonlySet<string>; owner: boolean };
export type PrivatePush = {
  title: string;
  body: string;
  url: string;
  kind: RoomNotification["kind"];
  tag: string;
  topic?: "botTalk";
  /** The bot whose face the push has; not part of what is sent. */
  speaker?: string;
};

export function createPrivateNotifier({
  chatOf,
  mayOpen,
  audienceOf,
  botName,
  send,
}: {
  chatOf: (id: string) => Room | null;
  /** Whether the person may still open this chat of theirs: a role that lost the bot hears nothing more of it. */
  mayOpen: (personId: string, chat: Room) => boolean;
  /** Who a request in this chat falls to (room-requests.mts `pushAudience`, for the private chats' instance). */
  audienceOf: (event: {
    roomId: string;
    kind: RoomNotification["kind"];
    author: NonNullable<RoomNotification["author"]> | null;
    ask?: RoomNotification["ask"];
  }) => Audience;
  botName: (slug: string | undefined) => Promise<string>;
  send: (push: PrivatePush, to: { audience: Audience }) => Promise<unknown>;
}) {
  return async function notify(payload: RoomNotification): Promise<void> {
    const chat = chatOf(payload.room);
    const mark = chat?.privateChat;
    if (!chat || !mark) return;
    const title = await botName(payload.speaker);
    const tag = payload.tag ?? payload.room;
    if (payload.kind === "finished" || payload.kind === "failed") {
      if (!mayOpen(mark.personId, chat)) return;
      await send(
        {
          title,
          body: payload.kind === "failed" ? "Couldn't answer" : "Answered",
          url: `/?room=${chat.id}`,
          kind: payload.kind,
          tag,
          topic: "botTalk",
          ...(payload.speaker ? { speaker: payload.speaker } : {}),
        },
        { audience: { people: new Set([mark.personId]), owner: false } },
      );
      return;
    }
    const audience = audienceOf({
      roomId: chat.id,
      kind: payload.kind,
      author: payload.author ?? null,
      ...(payload.ask ? { ask: payload.ask } : {}),
    });
    const body = payload.kind === "resolved" ? "Answered" : "Waiting for an approval";
    // Whoever asked is taken to their chat; an admin to the approval, which shows who asked and what for.
    if (audience.people.has(mark.personId))
      await send(
        {
          title,
          body,
          url: `/?room=${chat.id}`,
          kind: payload.kind,
          tag,
          ...(payload.speaker ? { speaker: payload.speaker } : {}),
        },
        { audience: { people: new Set([mark.personId]), owner: false } },
      );
    // A question is the asker's alone, also once they can't open the chat; the server's owner hears approvals, as they hear every one.
    const admins = new Set(payload.ask === "question" ? [] : [...audience.people].filter((id) => id !== mark.personId));
    await send(
      {
        title,
        body,
        url: "/",
        kind: payload.kind,
        tag: `${tag}:admins`,
        ...(payload.speaker ? { speaker: payload.speaker } : {}),
      },
      { audience: { people: admins, owner: payload.ask === "approval" } },
    );
  };
}
