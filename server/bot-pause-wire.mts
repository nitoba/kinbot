// A bot's pause (bot-pause.mts) made from the gateway's own pieces: whose each conversation and routine is, T3 on every machine, the
// rooms' and private chats' engines, the chat apps and the page's socket.
import { formatWhen } from "../shared/when-words.mts";
import { tr } from "./owner-language.mts";
import { readAuthor } from "./room-author.mts";
import type { Room, RoomTurn } from "./rooms.mts";
import type { RoomEngine } from "./room-turn.mts";
import { createPageGate } from "./bot-pause-gate.mts";
import { createPauseOwner } from "./bot-pause-owner.mts";
import { createBotPause } from "./bot-pause.mts";
import type { BotPauseDeps, PauseProjection } from "./bot-pause-types.mts";
import { threadNotFound } from "./t3rpc.mts";

type Owner = Parameters<typeof createPauseOwner>[0];
type Engine = Pick<RoomEngine, "answerLate" | "heldBack">;

/** The name a kept message of a room goes by; none for the owner's own. */
function whoWrote({ fromKey, author }: Pick<RoomTurn, "fromKey" | "author">): { who?: string } {
  const person = readAuthor(author);
  const who = fromKey ?? (person?.serverOwner ? undefined : person?.name);
  return who ? { who } : {};
}

export function createBotPauseWire({
  file,
  gone,
  owner,
  call,
  dispatch,
  withThreadAccess,
  engineOf,
  runTask,
  mayResume,
  endOf,
  before,
  owing,
  zone,
  locale,
  t,
  onChange,
  log,
}: {
  file: string;
  gone: (slug: string) => Promise<boolean>;
  owner: Omit<Owner, "thread">;
  call: <T>(environmentId: string | null, tag: string, payload: object) => Promise<T>;
  dispatch: (environmentId: string | null, command: object) => Promise<unknown>;
  withThreadAccess: BotPauseDeps["withAccess"];
  /** The engine that runs a room, or a private chat. */
  engineOf: (roomId: string) => Engine;
  runTask: (id: string) => Promise<unknown>;
  mayResume: BotPauseDeps["mayResume"];
  endOf: NonNullable<BotPauseDeps["endOf"]>;
  before: NonNullable<BotPauseDeps["before"]>;
  owing: NonNullable<BotPauseDeps["owing"]>;
  zone: () => Promise<string>;
  locale: () => string;
  t: (key: "pause.until" | "pause.open", params: { name: string; when: string }) => string;
  onChange: () => void;
  log: (line: string) => void;
}) {
  const asked = (environmentId: string | null, threadId: string) =>
    call<PauseProjection>(environmentId, "orchestration.getThreadProjection", { threadId });
  const projection = (environmentId: string | null, threadId: string) =>
    asked(environmentId, threadId).catch((error) => {
      if (threadNotFound(error)) return null; // deleted: no answer to wait for
      throw error;
    });
  const whose = createPauseOwner({
    ...owner,
    thread: async (environmentId, threadId) =>
      (await asked(environmentId, threadId))?.thread as Awaited<ReturnType<Owner["thread"]>>,
  });
  const words = async (slug: string, until: string | null) => {
    const name = (await owner.bots().catch(() => [])).find((bot) => bot.slug === slug)?.name ?? slug;
    const when = until ? formatWhen(Date.parse(until), locale(), await zone().catch(() => undefined)) : "";
    return t(until ? "pause.until" : "pause.open", { name, when });
  };
  const pause = createBotPause({
    file,
    gone,
    ownerOf: whose.ownerOf,
    environmentOf: owner.environmentOf,
    threads: whose.threads,
    tasks: whose.tasks,
    tasksOn: owner.tasksOn,
    projection,
    dispatch,
    setTaskEnabled: (environmentId, id, enabled) => call(environmentId, "scheduledTasks.setEnabled", { id, enabled }),
    runTask: async (slug, id) => {
      const machine = await owner.environmentOf(slug);
      return machine && machine !== "local" ? call(machine, "scheduledTasks.runNow", { id }) : runTask(id);
    },
    mayResume,
    endOf,
    before,
    owing,
    withAccess: withThreadAccess,
    answerInRoom: (roomId, turnId, slug) => engineOf(roomId).answerLate(roomId, turnId, slug),
    roomTurn: whose.roomTurn,
    heldInRoom: (roomId, turnId, slug) => engineOf(roomId).heldBack(roomId, turnId, slug),
    botOfThread: (threadId) => whose.ownerOf(null, { threadId }),
    zone,
    words,
    onChange,
    log,
  });
  return {
    pause,
    pageGate: createPageGate({ quiet: pause.quiet, check: pause.guard, keep: pause.keepFromPage }),
    /** The rooms' question before a bot runs (`EngineDeps.paused`). */
    async inRoom(room: Room, turn: RoomTurn, slug: string): Promise<boolean> {
      if (!(await pause.paused(slug))) return false;
      await pause.keepInRoom(
        slug,
        { id: room.id, name: room.name, turnId: turn.id, ...(room.privateChat ? { private: true } : {}) },
        {
          text: turn.woke ? tr("roomWork.kept") : turn.text,
          files: turn.attachments?.length ?? 0,
          at: turn.at,
          ...whoWrote(turn),
        },
      );
      return true;
    },
    channels: {
      keep: pause.keepCommand,
      waiting: async (slug: string, messageId: string) => {
        const standing = await pause.standing(messageId);
        const notice = standing === "kept" ? await pause.paused(slug) : null;
        // The bot may be back, with this one waiting for those before it: nobody is told it is paused.
        return { standing, line: notice ? await words(slug, notice.until) : "" };
      },
    },
  };
}
