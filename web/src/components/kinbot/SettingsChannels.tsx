// (#74) Settings › Channels (Pencil section 41, "Canais"; its phone board and state sheet): the owner talks to the bots
// from a messaging app: Telegram (ChannelsTelegram.tsx) and WhatsApp on the owner's own number (ChannelsWhatsApp.tsx, the
// risk of the number being blocked said before it connects). Under both, the line that passwords and money never pass
// through a chat app.
import { useCallback, useEffect, useRef, useState } from "react";
import { ShieldCheckIcon } from "../../icons";
import { t } from "../../lib/i18n";
import { channelsApi, telegramStage, type TelegramStatus, type WhatsAppStatus } from "../../lib/kinbot/channels";
import { Bone, ErrorNote, Loading, Note, Section } from "./finish";
import { TelegramCard } from "./ChannelsTelegram";
import { WhatsAppCard } from "./ChannelsWhatsApp";
import { Target } from "./SettingRows";

/** How often the cards read the gateway: quickly while one waits (for /start, a QR, a queue), slowly otherwise. */
const pollMs = (view: TelegramStatus | null, whatsapp: WhatsAppStatus | null) => {
  if (!view) return 0;
  if (whatsapp?.stage === "linking") return 2_000;
  const stage = telegramStage(view);
  if (stage === "pairing" || stage === "reconnecting" || view.waiting + view.working + view.toSend > 0) return 2_500;
  if (whatsapp && (whatsapp.stage === "reconnecting" || whatsapp.waiting + whatsapp.working + whatsapp.toSend > 0))
    return 2_500;
  return stage === "off" && (!whatsapp || whatsapp.stage === "off") ? 0 : 20_000;
};

/** Two cards, as tall as Telegram's connected one and WhatsApp's. */
function ChannelsSkeleton() {
  return (
    <div className="kin-ch">
      {[248, 196].map((height, index) => (
        <div key={index} className="kf-card kin-ch-card" style={{ height }}>
          <div className="kin-ch-head">
            <Bone width={44} height={44} radius={13} className="shrink-0" />
            <div className="flex min-w-0 flex-1 flex-col gap-2">
              <Bone width={150} height={13} radius={6} />
              <Bone width={index ? 260 : 320} height={9} radius={5} className="max-w-full" />
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}

export function ChannelsSection({ narrow }: { narrow?: boolean }) {
  const [view, setView] = useState<TelegramStatus | null>(null);
  const [whatsapp, setWhatsApp] = useState<WhatsAppStatus | null>(null);
  const [error, setError] = useState("");
  const [retrying, setRetrying] = useState(false);
  const live = useRef(true);
  const read = useCallback(
    () =>
      channelsApi.readAll().then(
        (next) => {
          if (!live.current) return;
          setView(next.telegram);
          setWhatsApp(next.whatsapp ?? null);
          setError("");
        },
        (cause) => live.current && setError((cause as Error).message),
      ),
    [],
  );
  useEffect(() => {
    live.current = true;
    void read();
    return () => {
      live.current = false;
    };
  }, [read]);
  // Waiting for /start or a QR, a queue going down, the link coming back: the cards follow without a reload.
  const every = pollMs(view, whatsapp);
  useEffect(() => {
    if (!every) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void read();
    }, every);
    return () => window.clearInterval(timer);
  }, [every, read]);

  let body;
  if (!view && error)
    body = (
      <ErrorNote
        title={t("chan.loadFailed")}
        busy={retrying}
        onRetry={() => {
          setRetrying(true);
          void read().finally(() => setRetrying(false));
        }}
      >
        {error}
      </ErrorNote>
    );
  else if (!view)
    body = (
      <Loading loading label={t("chan.loading")} skeleton={<ChannelsSkeleton />}>
        {null}
      </Loading>
    );
  else
    body = (
      <div className="kin-ch kf-enter">
        <Target id="channels.telegram">
          <TelegramCard view={view} onView={setView} narrow={narrow} />
        </Target>
        {whatsapp && (
          <Target id="channels.whatsapp">
            <WhatsAppCard view={whatsapp} onView={setWhatsApp} narrow={narrow} />
          </Target>
        )}
      </div>
    );

  return (
    <Section title={t("chan.yours")}>
      {body}
      <Note icon={<ShieldCheckIcon size={16} />} className="kin-ch-safety">
        {t("chan.safety")}
      </Note>
    </Section>
  );
}
