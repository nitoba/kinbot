// (#74) The WhatsApp channel as the gateway runs it: the sealed setup (channel-whatsapp-config.mts), the adapter over the
// library (channel-whatsapp.mts) and the hub it plugs into (channels.mts). Connecting needs the owner to have read the ban
// risk; then the adapter shows a QR (Settings › Channels draws it) until the phone scans it, and the number that scanned
// it is the owner. When WhatsApp ends the link (unlinked on the phone, refused, replaced by another copy, or the QR ran
// out) the session goes, nothing tries again on its own, and the card offers to connect again.
import type { MessageKey, Params } from "../shared/i18n/index.mts";
import type { AdapterStatus, ChannelHub } from "./channels.mts";
import type { ChannelStore } from "./channel-store.mts";
import type { WhatsAppConfig, WhatsAppSaved } from "./channel-whatsapp-config.mts";
import {
  bareJid,
  createWhatsAppAdapter,
  type WaDropReason,
  type WaMe,
  type WhatsAppLibrary,
} from "./channel-whatsapp.mts";

/**
 * What the card shows. `off`: nothing linked. `linking`: a QR to scan. `on`: linked and connected. `reconnecting`: linked,
 * WhatsApp can't be reached now. `dropped`: WhatsApp ended the link (`dropped.reason` says how). `unreadable`: the sealed
 * session won't open on this computer.
 */
export type WhatsAppStage = "off" | "linking" | "on" | "reconnecting" | "dropped" | "unreadable";

export type WhatsAppStatus = WhatsAppSaved & {
  stage: WhatsAppStage;
  /** The QR's contents while linking (the page draws it); null otherwise. */
  qr: string | null;
  link: AdapterStatus;
  waiting: number;
  working: number;
  toSend: number;
  lastReceivedAt: string | null;
};

const refuse = (message: string, status = 400) => Object.assign(new Error(message), { status });
/** WhatsApp makes a new QR every 20 s or so; one not refreshed for a minute is stale (the link closed). */
const QR_STALE_MS = 60_000;

export function createWhatsAppService({
  config,
  hub,
  store,
  loadLibrary,
  t,
  log = (line: string) => console.log(line),
  now = () => new Date(),
  minGapMs,
  jitterMs,
  retryMs,
}: {
  config: WhatsAppConfig;
  hub: ChannelHub;
  store: ChannelStore;
  /** The library, loaded the first time WhatsApp runs (the real one opens a connection; tests give a fake). */
  loadLibrary: () => Promise<WhatsAppLibrary>;
  t: (key: MessageKey, params?: Params) => string;
  log?: (line: string) => void;
  now?: () => Date;
  minGapMs?: number;
  jitterMs?: number;
  retryMs?: number;
}) {
  let library: Promise<WhatsAppLibrary> | null = null;
  let attached: ReturnType<typeof createWhatsAppAdapter> | null = null;
  let qr: { code: string; at: number } | null = null;
  let turn: Promise<unknown> = Promise.resolve();
  /** Changes to what runs happen one after another. */
  const inTurn = <T,>(task: () => Promise<T>) => {
    const next = turn.then(task, task);
    turn = next.catch(() => {});
    return next;
  };
  const counterKey = "whatsapp:sentDay";

  const identity = {
    owner: () => config.owner(),
    // The owner is the number that scanned the QR; nothing said in a chat makes someone the owner.
    pairingMatches: () => false,
    bindOwner: async () => {},
    needsYou: () => config.needsYou(),
    voice: () => config.voice(),
    answers: () => config.answers(),
  };

  async function attach() {
    library ??= loadLibrary().catch((error) => {
      library = null;
      throw error;
    });
    const adapter = createWhatsAppAdapter({
      library: await library,
      vault: config.vault,
      counter: { get: () => store.meta(counterKey), set: (value) => store.setMeta(counterKey, value) },
      t,
      log,
      now,
      ...(minGapMs !== undefined ? { minGapMs } : {}),
      ...(jitterMs !== undefined ? { jitterMs } : {}),
      ...(retryMs !== undefined ? { retryMs } : {}),
      events: {
        qr: (code) => {
          qr = { code, at: now().getTime() };
        },
        linked: (me) => linked(me),
        dropped: (reason) => void dropped(adapter, reason),
      },
    });
    attached = adapter;
    hub.attach(adapter, identity);
  }

  async function detach() {
    if (!attached) return;
    attached = null;
    qr = null;
    await hub.detach("whatsapp");
    await config.flush();
  }

  async function linked(me: WaMe) {
    qr = null;
    const id = bareJid(me.id);
    const owner = config.owner();
    if (owner?.id === id) return;
    // Another number than before: its chats start fresh.
    if (owner) store.forget("whatsapp");
    await config.bindOwner(id, me.name ?? "");
    log("channels: whatsapp linked to its owner's number");
  }

  function dropped(adapter: ReturnType<typeof createWhatsAppAdapter>, reason: WaDropReason) {
    return inTurn(async () => {
      if (attached !== adapter) return;
      await detach();
      await config.drop(reason);
    });
  }

  /** Runs the adapter the saved session says: one while a session can be used, none otherwise. */
  function sync() {
    return inTurn(async () => {
      await config.load();
      const saved = await config.view();
      const usable = saved.session && !saved.unreadable && !saved.dropped;
      if (usable && !attached) await attach();
      if (!usable && attached) await detach();
    });
  }

  function stageOf(saved: WhatsAppSaved, link: AdapterStatus): WhatsAppStage {
    if (saved.unreadable) return "unreadable";
    if (saved.dropped) return "dropped";
    if (attached) return !saved.owner ? "linking" : link.state === "ok" ? "on" : "reconnecting";
    return saved.session && saved.owner ? "reconnecting" : "off";
  }

  async function view(): Promise<WhatsAppStatus> {
    const status = hub.status("whatsapp");
    const saved = await config.view();
    const answering = saved.owner ? await hub.ownerBot("whatsapp").catch(() => null) : null;
    const stage = stageOf(saved, status.adapter);
    const fresh = qr && now().getTime() - qr.at < QR_STALE_MS ? qr.code : null;
    return {
      ...saved,
      answers: answering?.slug ?? saved.answers,
      stage,
      qr: stage === "linking" ? fresh : null,
      link: status.adapter,
      waiting: status.waiting,
      working: status.working,
      toSend: status.toSend,
      lastReceivedAt: status.lastReceivedAt,
    };
  }

  /** Starts a new link by QR, after the owner read the ban risk. A number linked before is let go first. */
  async function connect(risk: unknown) {
    if (risk !== true) throw refuse("Read the risk of the number being blocked first, then connect.");
    await inTurn(async () => {
      await config.load();
      const owner = config.owner();
      if (attached && owner && attached.status().state === "ok")
        throw refuse("WhatsApp is already connected. Disconnect it first.", 409);
      // A linked session let go while WhatsApp can't be reached stays listed on the phone: the card says to remove it.
      const unlinkOnPhone = !!owner && config.hasSession() && !config.dropped();
      await detach();
      await config.startLinking({ unlinkOnPhone });
      store.forget("whatsapp");
      await attach();
    });
    log("channels: whatsapp is waiting for its QR to be scanned");
    return view();
  }

  /** Unlinks the device on the phone when it can, then forgets the session, the owner and the channel's messages. */
  async function disconnect() {
    await inTurn(async () => {
      await config.load();
      const adapter = attached;
      // Linked once and not ended by WhatsApp: the phone lists this device until it is unlinked from here or there.
      let unlinkOnPhone = !!config.owner() && config.hasSession() && !config.dropped();
      if (unlinkOnPhone && adapter?.status().state === "ok") {
        const socketGone = await Promise.race([
          adapter.logout().then(() => true),
          new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 5_000)),
        ]).catch(() => false);
        unlinkOnPhone = !socketGone;
      }
      if (unlinkOnPhone) log("channels: whatsapp couldn't unlink the device on the phone; remove it there too");
      await detach();
      await config.disconnect({ unlinkOnPhone });
      store.forget("whatsapp");
    });
    log("channels: whatsapp disconnected");
    return view();
  }

  async function setNeedsYou(on: unknown) {
    if (typeof on !== "boolean") throw refuse("needsYou must be true or false.");
    await config.setNeedsYou(on);
    return view();
  }

  async function setVoice(on: unknown) {
    if (typeof on !== "boolean") throw refuse("voice must be true or false.");
    await config.setVoice(on);
    return view();
  }

  async function setAnswers(slug: unknown) {
    if (slug !== null && typeof slug !== "string") throw refuse("answers must be a bot or null.");
    const all = await hub.bots();
    const bot = slug === null ? (all.find((one) => one.primary) ?? null) : all.find((one) => one.slug === slug);
    if (slug !== null && !bot) throw refuse("No bot with that name can take messages.", 404);
    await config.setAnswers(slug);
    const owner = config.owner();
    if (owner && bot) store.setChatBot("whatsapp", owner.id, bot.slug);
    return view();
  }

  async function test() {
    if (!config.owner() || !attached) throw refuse("Connect WhatsApp first.", 409);
    if (!(await hub.test("whatsapp"))) throw refuse("Connect WhatsApp first.", 409);
    return view();
  }

  return {
    view,
    connect,
    disconnect,
    setNeedsYou,
    setVoice,
    setAnswers,
    test,
    sync,
    async start() {
      await sync();
      hub.start();
    },
    /** Stops the adapter and writes the session down, before the database and the keys close. */
    stop: () => inTurn(detach),
  };
}

export type WhatsAppService = ReturnType<typeof createWhatsAppService>;
