// a share sent with no connection waits here (issue #73). The files stay in the cache the service
// worker put them in; this list remembers who they are for and what the person wrote, and the first pass
// after the connection is back sends them. Cancel takes the entry out and the files with it.
import { selectThread, toast, useApp } from "../store";
import { rememberShareRecipient } from "./shareRecent";
import { classifyShareFiles, describeShareCount, filesToSend } from "./shareFiles";
import { sendShare, type ShareProgress } from "./shareSend";
import { browserShareStorage, discardShare, readShare, shareBase } from "./shareTarget";
import { t } from "./i18n.ts";

export const SHARE_QUEUE_KEY = "kinbot.share.queue.v1";

export type QueuedShare = {
  /** The share's id, which is also its message id: a pass that dies half way sends the same message again, never a second one. */
  id: string;
  slug: string;
  note: string;
  /** The unsupported files the person said to send anyway (their positions in the share). */
  plain: number[];
  queuedAt: string;
};

const listeners = new Set<() => void>();
export const onShareQueueChange = (fn: () => void) => (listeners.add(fn), () => void listeners.delete(fn));
const changed = () => {
  for (const fn of listeners) fn();
};
/** A share that the pass sent (not one the person cancelled): a sheet still open on it has nothing left to ask. */
const sentListeners = new Set<(id: string) => void>();
export const onQueuedShareSent = (fn: (id: string) => void) => (
  sentListeners.add(fn),
  () => void sentListeners.delete(fn)
);

export function readShareQueue(storage: Pick<Storage, "getItem"> = localStorage): QueuedShare[] {
  try {
    const value: unknown = JSON.parse(storage.getItem(SHARE_QUEUE_KEY) ?? "[]");
    if (!Array.isArray(value)) return [];
    return value.flatMap((item): QueuedShare[] => {
      if (!item || typeof item !== "object") return [];
      const { id, slug, note, plain, queuedAt } = item as Record<string, unknown>;
      if (typeof id !== "string" || typeof slug !== "string") return [];
      return [
        {
          id,
          slug,
          note: typeof note === "string" ? note : "",
          plain: Array.isArray(plain) ? plain.filter((n): n is number => Number.isInteger(n)) : [],
          queuedAt: typeof queuedAt === "string" ? queuedAt : "",
        },
      ];
    });
  } catch {
    return [];
  }
}

function write(list: QueuedShare[]) {
  try {
    if (list.length === 0) localStorage.removeItem(SHARE_QUEUE_KEY);
    else localStorage.setItem(SHARE_QUEUE_KEY, JSON.stringify(list));
  } catch {
    throw new Error(t("share.keepFailed"));
  }
  changed();
}

export const queuedShare = (id: string) => readShareQueue().find((entry) => entry.id === id) ?? null;

export function queueShare(entry: Omit<QueuedShare, "queuedAt">) {
  write([
    ...readShareQueue().filter((queued) => queued.id !== entry.id),
    { ...entry, queuedAt: new Date().toISOString() },
  ]);
}

export function cancelQueuedShare(id: string) {
  write(readShareQueue().filter((entry) => entry.id !== id));
}

let pass: Promise<number> | undefined;
/** Send every queued share; the one that fails stays queued. Run by the outbox pass when the connection is back. */
export function flushQueuedShares(): Promise<number> {
  if (useApp.getState().offline || (typeof navigator !== "undefined" && navigator.onLine === false))
    return Promise.resolve(0);
  return (pass ??= drain().finally(() => {
    pass = undefined;
  }));
}

async function drain(): Promise<number> {
  let sent = 0;
  for (const entry of readShareQueue()) {
    try {
      const bot = useApp.getState().bots[entry.slug];
      const read = await readShare(browserShareStorage(), shareBase(location.href), entry.id);
      // A bot that is gone, or a share the cache lost, is a send that can never happen: drop it and say so.
      if (!bot || read.state !== "ready") {
        cancelQueuedShare(entry.id);
        toast(t("share.queuedGone"));
        continue;
      }
      const states = classifyShareFiles(read.payload, read.files);
      const files = filesToSend(states, new Set(entry.plain));
      const progress: ShareProgress = { files, uploaded: [], next: 0 };
      await sendShare({ bot, payload: read.payload, note: entry.note, messageId: entry.id, progress });
      cancelQueuedShare(entry.id);
      rememberShareRecipient(bot.slug);
      await discardShare(browserShareStorage(), shareBase(location.href), entry.id).catch(() => {});
      const what = describeShareCount(states, files);
      toast(what ? t("share.sentCountTo", { what, name: bot.name }) : t("share.sentTo", { name: bot.name }), {
        href: "#",
        label: t("share.openChat"),
        open: () => selectThread(bot, bot.mainThreadId!),
      });
      for (const fn of sentListeners) fn(entry.id);
      sent++;
    } catch {
      break;
    } // still offline or the gateway is away: the rest wait for the next pass
  }
  return sent;
}
