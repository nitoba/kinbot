// (#74) Settings › Channels, the WhatsApp card (Pencil section 41, "Canais", and section 2 of the state sheet): the risk of
// the number being blocked before anything connects, then the QR with its three steps while it waits for the phone,
// connected (who answers, the two switches, the queue, a test), a link WhatsApp ended (connect again), and disconnect.
// The QR is the gateway's; the page only draws it, and reads again every two seconds while it waits.
import { clsx } from "clsx";
import { useState, type CSSProperties, type ReactNode } from "react";
import { CheckIcon, MessageCircleIcon, QrCodeIcon, Settings2Icon, UnplugIcon } from "../../icons";
import { t } from "../../lib/i18n";
import { agoText } from "../../lib/kinbot/account/accountModel";
import { queueOf, whatsappApi, type WhatsAppStatus } from "../../lib/kinbot/channels";
import { QrCode } from "../QrCode";
import { Pill } from "../ui";
import { Bone, Card, Chip, ErrorNote, Note, Rows, Slot, type ChipTone } from "./finish";
import {
  ChannelHead,
  ChannelLogo,
  ChannelSwitch,
  ConfirmRemove,
  TestButton,
  WhoAnswers,
  useAnswering,
} from "./ChannelsTelegram";
import { ShimmerText } from "./Shimmer";

// i18n-ok: a brand
const WHATSAPP = "WhatsApp";
const TINT = "var(--ch-whatsapp)";

const bubble = (
  <ChannelLogo kind="whatsapp">
    <MessageCircleIcon size={20} />
  </ChannelLogo>
);

const chip = (tone: ChipTone | undefined, words: string) => (
  <Chip tone={tone} dot>
    {words}
  </Chip>
);

const failed = (error: unknown) => t("chan.failed", { message: (error as Error).message });

export function WhatsAppCard({
  view,
  onView,
  narrow,
}: {
  view: WhatsAppStatus;
  onView: (view: WhatsAppStatus) => void;
  narrow?: boolean;
}) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const connect = async () => {
    setBusy(true);
    setError("");
    try {
      onView(await whatsappApi.connect());
    } catch (cause) {
      setError(failed(cause));
    } finally {
      setBusy(false);
    }
  };
  const errorNote = error ? <ErrorNote>{error}</ErrorNote> : null;
  // A link let go while WhatsApp couldn't be reached: the phone may still list Kinbot.
  const unlinkNote = view.unlinkOnPhone ? (
    <Note tone="warn" data-unlink-on-phone="">
      {t("chan.wa.unlinkOnPhone")}
    </Note>
  ) : null;

  if (confirming)
    return (
      <ConfirmRemove
        title={t("chan.wa.confirm.title")}
        text={t("chan.wa.confirm.text")}
        remove={async () => {
          onView(await whatsappApi.disconnect());
          setConfirming(false);
        }}
        onCancel={() => setConfirming(false)}
      />
    );
  if (view.stage === "linking")
    return <LinkStep view={view} narrow={narrow} note={unlinkNote} onCancel={() => setConfirming(true)} />;
  if (view.stage === "on" || view.stage === "reconnecting")
    return <Connected view={view} onView={onView} narrow={narrow} onDisconnect={() => setConfirming(true)} />;
  if (view.stage === "dropped" || view.stage === "unreadable") {
    const expired = view.dropped?.reason === "expired";
    const words =
      view.stage === "unreadable"
        ? t("chan.wa.unreadable")
        : t(`channels.wa.dropped.${view.dropped?.reason ?? "logged-out"}`);
    return (
      <Card tint={TINT} tone={expired ? undefined : "danger"} className="kin-ch-card" data-channel="whatsapp">
        <ChannelHead
          logo={bubble}
          title={WHATSAPP}
          chip={chip(expired ? undefined : "bad", t(expired ? "chan.chip.off" : "chan.chip.dropped"))}
          detail={words}
        />
        <div className="kin-ch-body pt-0">
          {unlinkNote}
          {errorNote}
          <div className="kin-ch-foot justify-end">
            <Pill variant="ghost" onClick={() => setConfirming(true)} className="max-md:h-11">
              <UnplugIcon size={15} aria-hidden="true" /> {t("chan.disconnect")}
            </Pill>
            <Pill loading={busy} onClick={() => void connect()} className="max-md:h-11">
              <QrCodeIcon size={15} aria-hidden="true" /> {t(expired ? "chan.wa.newCode" : "chan.wa.again")}
            </Pill>
          </div>
        </div>
      </Card>
    );
  }
  // Not connected: the risk comes first, and connecting is choosing to take it.
  return (
    <Card tint={TINT} className="kin-ch-card" data-channel="whatsapp">
      <ChannelHead
        logo={bubble}
        title={WHATSAPP}
        chip={chip(undefined, t("chan.chip.off"))}
        detail={t("chan.wa.offText")}
      />
      <div className="kin-ch-body pt-0">
        {narrow ? (
          <p className="kin-ch-risk-short">{t("chan.wa.riskShort")}</p>
        ) : (
          <Note tone="warn" title={t("chan.wa.risk.title")}>
            {t("chan.wa.risk.text")}
          </Note>
        )}
        {unlinkNote}
        {errorNote}
        <div className="kin-ch-foot">
          <span className="kin-ch-quiet mr-auto">
            <QrCodeIcon size={14} aria-hidden="true" /> {t("chan.wa.qrOnce")}
          </span>
          <Pill loading={busy} onClick={() => void connect()} className="max-md:h-11">
            {busy ? (
              t("chan.wa.making")
            ) : (
              <>
                <QrCodeIcon size={15} aria-hidden="true" /> {t("chan.wa.connect")}
              </>
            )}
          </Pill>
        </div>
      </div>
    </Card>
  );
}

/** The QR and its three steps, while the gateway waits for the phone to scan it. */
function LinkStep({
  view,
  narrow,
  note,
  onCancel,
}: {
  view: WhatsAppStatus;
  narrow?: boolean;
  note: ReactNode;
  onCancel: () => void;
}) {
  const steps = [t("chan.wa.s.a"), t("chan.wa.s.b"), t("chan.wa.s.c")];
  return (
    <Card tint={TINT} className="kin-ch-card kin-swap" data-flow="" data-channel="whatsapp">
      <ChannelHead logo={bubble} title={t("chan.wa.flow.title")} detail={t("chan.wa.flow.detail")} />
      <div className="kin-ch-body">
        <div className="kin-ch-pair">
          <span className="kin-qr kin-ch-qr">
            {view.qr ? (
              <QrCode url={view.qr} className="size-[148px]" />
            ) : (
              <Bone width={148} height={148} radius={12} />
            )}
          </span>
          <div className="flex min-w-0 flex-1 flex-col gap-3">
            {narrow && <p className="text-[13.5px] text-fg">{t("chan.wa.qrPhone")}</p>}
            <ol className="kin-ch-steps">
              {steps.map((words, index) => (
                <li key={index} style={{ "--i": index } as CSSProperties}>
                  <span className="kin-ch-tick" aria-hidden="true">
                    {index + 1}
                  </span>
                  <span>{words}</span>
                </li>
              ))}
            </ol>
            <p className="kin-ch-wait" role="status">
              <i aria-hidden="true" />
              <ShimmerText>{view.qr ? t("chan.wa.waiting") : t("chan.wa.making")}</ShimmerText>
            </p>
          </div>
        </div>
        {note}
        <div className="kin-ch-foot">
          <span className="kin-ch-quiet mr-auto">{t("chan.wa.only")}</span>
          <Pill variant="ghost" onClick={onCancel} className="max-md:h-11">
            {t("chan.cancel")}
          </Pill>
        </div>
      </div>
    </Card>
  );
}

function Connected({
  view,
  onView,
  narrow,
  onDisconnect,
}: {
  view: WhatsAppStatus;
  onView: (view: WhatsAppStatus) => void;
  narrow?: boolean;
  onDisconnect: () => void;
}) {
  const [open, setOpen] = useState(false);
  const { bot } = useAnswering(view);
  const name = bot?.name ?? t("words.mainBot");
  const away = view.stage === "reconnecting";
  const queue = queueOf(view);
  const detail = away
    ? view.waiting > 0
      ? t("chan.reconnecting.queue", { count: view.waiting })
      : t("chan.wa.reconnecting")
    : narrow
      ? t("chan.answers.short", { name })
      : [
          t(view.voice ? "chan.wa.onVoice" : "chan.wa.on", { name }),
          view.owner?.number,
          view.lastReceivedAt ? agoText(view.lastReceivedAt) : null,
        ]
          .filter(Boolean)
          .join(" · ");
  const test = (
    <TestButton run={async () => onView(await whatsappApi.test())} short={narrow} sent={t("chan.wa.testSent")} />
  );
  const settings = (
    <>
      <WhoAnswers
        id="channels.wa.answers"
        view={view}
        save={async (slug) => onView(await whatsappApi.set({ answers: slug }))}
      />
      <Rows className="kin-ch-switches">
        <ChannelSwitch
          id="channels.wa.needsYou"
          checked={view.needsYou}
          save={async (on) => onView(await whatsappApi.set({ needsYou: on }))}
        />
        <ChannelSwitch
          id="channels.wa.voice"
          checked={view.voice}
          save={async (on) => onView(await whatsappApi.set({ voice: on }))}
        />
      </Rows>
    </>
  );
  const queueLine = (
    <span className="kin-ch-quiet mr-auto" role="status" data-queue={queue ? "busy" : "empty"}>
      {queue ? (
        <i className="kin-ch-pulse" aria-hidden="true" />
      ) : (
        <span className="kin-ch-ok" aria-hidden="true">
          <CheckIcon size={11} />
        </span>
      )}
      {queue ? t(queue.key, { count: queue.count }) : t("chan.queue.empty")}
    </span>
  );
  const leave = (
    <Pill variant="ghost" onClick={onDisconnect} className="max-md:h-11">
      <UnplugIcon size={15} aria-hidden="true" /> {t("chan.disconnect")}
    </Pill>
  );
  return (
    <Card
      tint={TINT}
      tone={away ? "warn" : undefined}
      className="kin-ch-card"
      data-channel="whatsapp"
      data-stage={view.stage}
    >
      <ChannelHead
        logo={bubble}
        title={WHATSAPP}
        chip={away ? chip("warn", t("chan.chip.reconnecting")) : chip("ok", t("chan.chip.connected"))}
        detail={detail}
      />
      {narrow ? (
        <>
          <div className="kin-ch-phone-actions">
            {test}
            <Pill
              variant="soft"
              aria-expanded={open}
              onClick={() => setOpen((value) => !value)}
              className={clsx("max-md:h-11", open && "kin-ch-adjusting")}
            >
              <Settings2Icon size={15} aria-hidden="true" /> {t("chan.adjust")}
            </Pill>
          </div>
          <Slot open={open}>
            <div className="kin-ch-body pt-0">
              {settings}
              <div className="kin-ch-foot">
                {queueLine}
                {leave}
              </div>
            </div>
          </Slot>
        </>
      ) : (
        <div className="kin-ch-body pt-0">
          {settings}
          <div className="kin-ch-foot">
            {queueLine}
            {test}
            {leave}
          </div>
        </div>
      )}
    </Card>
  );
}
