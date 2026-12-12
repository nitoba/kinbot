// (#74) Settings › Channels (Pencil section 41, "Canais"; its phone board and state sheet): the owner talks to the bots
// from a messaging app. Telegram works (ChannelsTelegram.tsx); WhatsApp comes in a later version, so its card says so, with
// the risk of the number being blocked, and offers nothing to press. Under both, the line that passwords and money never
// pass through a chat app.
import { useCallback, useEffect, useRef, useState } from "react";
import { MessageCircleIcon, QrCodeIcon, ShieldCheckIcon } from "../../icons";
import { t } from "../../lib/i18n";
import { channelsApi, telegramStage, type TelegramStatus } from "../../lib/kinbot/channels";
import { Bone, Card, Chip, ErrorNote, Loading, Note, Section } from "./finish";
import { ChannelHead, ChannelLogo, TelegramCard } from "./ChannelsTelegram";
import { Target } from "./SettingRows";

// i18n-ok: a brand
const WHATSAPP = "WhatsApp";

/** How often the card reads the gateway: quickly while it waits for /start or for Telegram, slowly otherwise. */
const pollMs = (view: TelegramStatus | null) => {
  if (!view) return 0;
  const stage = telegramStage(view);
  if (stage === "pairing" || stage === "reconnecting" || view.waiting + view.working + view.toSend > 0) return 2_500;
  return stage === "off" ? 0 : 20_000;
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

function WhatsAppCard({ narrow }: { narrow?: boolean }) {
  return (
    <Card tint="var(--ch-whatsapp)" className="kin-ch-card" data-soon="">
      <ChannelHead
        logo={
          <ChannelLogo kind="whatsapp">
            <MessageCircleIcon size={20} />
          </ChannelLogo>
        }
        title={WHATSAPP}
        chip={<Chip dot>{t("chan.chip.soon")}</Chip>}
        detail={t("chan.wa.text")}
      />
      <div className="kin-ch-body pt-0">
        {narrow ? (
          <p className="kin-ch-risk-short">{t("chan.wa.riskShort")}</p>
        ) : (
          <Note tone="warn" title={t("chan.wa.risk.title")}>
            {t("chan.wa.risk.text")}
          </Note>
        )}
        <p className="kin-ch-quiet">
          <QrCodeIcon size={14} aria-hidden="true" /> {t("chan.wa.soon")}
        </p>
      </div>
    </Card>
  );
}

export function ChannelsSection({ narrow }: { narrow?: boolean }) {
  const [view, setView] = useState<TelegramStatus | null>(null);
  const [error, setError] = useState("");
  const [retrying, setRetrying] = useState(false);
  const live = useRef(true);
  const read = useCallback(
    () =>
      channelsApi.read().then(
        (next) => {
          if (!live.current) return;
          setView(next);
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
  // Waiting for /start, a queue going down, the link coming back: the card follows without a reload.
  const every = pollMs(view);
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
        <Target id="channels.whatsapp">
          <WhatsAppCard narrow={narrow} />
        </Target>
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
