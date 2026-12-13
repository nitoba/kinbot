// (#74) Settings › Channels, the Telegram card (Pencil section 41, "Canais", and its state sheet): connect in three steps
// (BotFather's token into the Vault, pairing by link or QR while it waits for /start, done with a test), then the card
// that says who answers, the two switches, the queue, and the ways out (a refused token, a lost link, disconnect).
// The token only lives in the field while it is typed: once Telegram accepted it, the page forgets it.
import { clsx } from "clsx";
import { useEffect, useRef, useState, type CSSProperties, type FormEvent, type ReactNode } from "react";
import {
  CheckIcon,
  CopyIcon,
  ExternalLinkIcon,
  KeyRoundIcon,
  Link2Icon,
  SendIcon,
  Settings2Icon,
  TrashIcon,
  UnplugIcon,
  VaultIcon,
} from "../../icons";
import { t } from "../../lib/i18n";
import { agoText } from "../../lib/kinbot/account/accountModel";
import {
  TELEGRAM_TOKEN,
  channelsApi,
  connectFailure,
  queueOf,
  telegramStage,
  type TelegramStatus,
} from "../../lib/kinbot/channels";
import type { Bot } from "../../lib/types";
import { toast, useApp } from "../../store";
import { QrCode } from "../QrCode";
import { Pill, Switch } from "../ui";
import { Bone, Card, Chip, ErrorNote, Note, Rows, Slot, Tile, type ChipTone } from "./finish";
import { DrawnCheck } from "./OptionRow";
import { Select } from "./Select";
import { Setting } from "./SettingRows";
import { ShimmerText } from "./Shimmer";
import { StatusFace } from "./StatusFace";
import { useFieldSave } from "./useFieldSave";

// i18n-ok: brands
const TELEGRAM = "Telegram";
const BOTFATHER = "https://t.me/BotFather";

/** Telegram's paper plane on its own blue (channels.css). */
export function ChannelLogo({ kind, children }: { kind: "telegram" | "whatsapp"; children: ReactNode }) {
  return (
    <Tile size={44} className="kin-ch-logo" style={{ "--ch": `var(--ch-${kind})` } as CSSProperties}>
      {children}
    </Tile>
  );
}

/** A channel card's head: the logo, the name with its state, one line, and what sits at its right. */
export function ChannelHead({
  logo,
  title,
  chip,
  detail,
  end,
}: {
  logo: ReactNode;
  title: ReactNode;
  chip?: ReactNode;
  detail: ReactNode;
  end?: ReactNode;
}) {
  return (
    <div className="kin-ch-head">
      {logo}
      <div className="kf-row-copy min-w-0 flex-1">
        <div className="kin-ch-title">
          <span>{title}</span>
          {chip}
        </div>
        <div className="kf-row-detail">{detail}</div>
      </div>
      {end && <div className="kin-ch-head-end">{end}</div>}
    </div>
  );
}

const plane = (
  <ChannelLogo kind="telegram">
    <SendIcon size={20} />
  </ChannelLogo>
);

/** A one-word state, with its dot. */
const state = (tone: ChipTone | undefined, words: string) => (
  <Chip tone={tone} dot>
    {words}
  </Chip>
);

const failed = (error: unknown) => t("chan.failed", { message: (error as Error).message });

type Flow = { step: 1 } | { step: 2; link: string | null } | { step: 3 } | null;

export function TelegramCard({
  view,
  onView,
  narrow,
}: {
  view: TelegramStatus;
  onView: (view: TelegramStatus) => void;
  narrow?: boolean;
}) {
  const [flow, setFlow] = useState<Flow>(null);
  const [confirming, setConfirming] = useState(false);
  const stage = telegramStage(view);
  const pairing = flow?.step === 2 || (stage === "pairing" && flow?.step !== 1);
  // The owner sent /start: from waiting to done, whether the steps began here or the page was opened while it waited.
  // (State adjusted while rendering, as React's docs do it: the step changes with the view, with no extra pass.)
  const [waited, setWaited] = useState(false);
  if (view.owner && waited) {
    setWaited(false);
    setFlow({ step: 3 });
  } else if (pairing && !waited && !view.owner) setWaited(true);

  const done = () => setFlow(null);
  if (confirming)
    return (
      <Confirm
        view={view}
        onCancel={() => setConfirming(false)}
        onDone={(next) => {
          setConfirming(false);
          setFlow(null);
          setWaited(false);
          onView(next);
        }}
      />
    );
  if (flow?.step === 1)
    return (
      <TokenStep
        onCancel={done}
        onConnected={(made) => {
          onView(made.telegram);
          setFlow({ step: 2, link: made.link });
        }}
      />
    );
  if (flow?.step === 3) return <DoneStep view={view} onView={onView} onDone={done} />;
  if (pairing)
    return (
      <PairStep
        view={view}
        link={flow?.step === 2 ? flow.link : null}
        narrow={narrow}
        onLink={(link, next) => {
          onView(next);
          setFlow({ step: 2, link });
        }}
        onDisconnect={() => setConfirming(true)}
      />
    );
  if (stage === "off")
    return (
      <Card tint="var(--ch-telegram)" className="kin-ch-card">
        <ChannelHead
          logo={plane}
          title={TELEGRAM}
          chip={state(undefined, t("chan.chip.off"))}
          detail={t("chan.tg.offText")}
          end={
            <Pill onClick={() => setFlow({ step: 1 })} className="max-md:h-11">
              {t("chan.tg.connect")}
            </Pill>
          }
        />
      </Card>
    );
  if (stage === "unreadable" || stage === "refused")
    return (
      <Card tint="var(--ch-telegram)" tone="danger" className="kin-ch-card">
        <ChannelHead
          logo={plane}
          title={TELEGRAM}
          chip={state("bad", t("chan.chip.refused"))}
          detail={t(stage === "unreadable" ? "chan.unreadable.text" : "chan.refused.text")}
        />
        <div className="kin-ch-body pt-0">
          <div className="kin-ch-foot justify-end">
            <Pill variant="ghost" onClick={() => setConfirming(true)} className="max-md:h-11">
              <UnplugIcon size={15} aria-hidden="true" /> {t("chan.disconnect")}
            </Pill>
            <Pill onClick={() => setFlow({ step: 1 })} className="max-md:h-11">
              <KeyRoundIcon size={15} aria-hidden="true" /> {t("chan.newToken")}
            </Pill>
          </div>
        </div>
      </Card>
    );
  return <Connected view={view} onView={onView} narrow={narrow} onDisconnect={() => setConfirming(true)} />;
}

/** "Connect Telegram · Step n of 3 · …". */
function StepHead({ n }: { n: 1 | 2 | 3 }) {
  return (
    <ChannelHead
      logo={plane}
      title={t("chan.flow.title")}
      detail={t("chan.flow.step", { n, name: t(`chan.flow.step${n}`) })}
      end={
        <span className="kin-ch-dots" aria-hidden="true">
          {[1, 2, 3].map((dot) => (
            <i key={dot} data-on={dot <= n || undefined} />
          ))}
        </span>
      }
    />
  );
}

/** BotFather's token as pasted: the token alone, even from the whole message BotFather sent. */
const tokenIn = (text: string) => /\d{5,16}:[A-Za-z0-9_-]{30,64}/u.exec(text)?.[0] ?? text.trim();

function TokenStep({
  onCancel,
  onConnected,
}: {
  onCancel: () => void;
  onConnected: (made: { link: string; telegram: TelegramStatus }) => void;
}) {
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<"wrong" | "unreachable" | null>(null);
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => field.current?.focus(), []);
  const canPaste = typeof navigator !== "undefined" && !!navigator.clipboard?.readText;

  const submit = async (event?: FormEvent) => {
    event?.preventDefault();
    const value = tokenIn(token);
    if (!TELEGRAM_TOKEN.test(value)) return setFailure("wrong");
    setBusy(true);
    setFailure(null);
    try {
      const made = await channelsApi.connect(value);
      setToken("");
      onConnected(made);
    } catch (error) {
      setFailure(connectFailure(error));
    } finally {
      setBusy(false);
    }
  };
  const again = () => {
    setFailure(null);
    if (failure === "unreachable") return void submit();
    setToken("");
    field.current?.focus();
  };
  const steps = [t("chan.s1.a", { botfather: "@BotFather" }).split("@BotFather"), [t("chan.s1.b")], [t("chan.s1.c")]];
  return (
    <Card tint="var(--ch-telegram)" className="kin-ch-card kin-swap" data-flow="">
      <StepHead n={1} />
      <form className="kin-ch-body" onSubmit={(event) => void submit(event)}>
        <ol className="kin-ch-steps">
          {steps.map((parts, index) => (
            <li key={index} style={{ "--i": index } as CSSProperties}>
              <span className="kin-ch-tick" aria-hidden="true">
                <CheckIcon size={13} />
              </span>
              <span>
                {parts[0]}
                {parts.length > 1 && (
                  <>
                    <a href={BOTFATHER} target="_blank" rel="noopener noreferrer" className="kin-ch-link">
                      @BotFather
                    </a>
                    {parts[1]}
                  </>
                )}
              </span>
            </li>
          ))}
        </ol>
        <div className="kin-ch-token" data-invalid={failure === "wrong" || undefined}>
          <KeyRoundIcon size={15} aria-hidden="true" className="shrink-0 text-muted" />
          <input
            ref={field}
            value={token}
            onChange={(event) => {
              setToken(event.target.value);
              if (failure) setFailure(null);
            }}
            // BotFather's whole message, pasted: a one-line field would glue its lines together, so the token is taken here.
            onPaste={(event) => {
              const pasted = event.clipboardData.getData("text");
              if (!pasted.includes("\n")) return;
              event.preventDefault();
              setToken(tokenIn(pasted));
              if (failure) setFailure(null);
            }}
            aria-label={t("chan.token.label")}
            aria-invalid={failure === "wrong" || undefined}
            // i18n-ok: the shape of a token
            placeholder="123456789:AA…"
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            data-1p-ignore
            data-lpignore="true"
            disabled={busy}
          />
          {canPaste && !token && (
            <button
              type="button"
              className="kin-ch-paste"
              onClick={() =>
                void navigator.clipboard.readText().then(
                  (text) => setToken(tokenIn(text)),
                  () => field.current?.focus(),
                )
              }
            >
              {t("chan.token.paste")}
            </button>
          )}
        </div>
        <Slot open={!!failure}>
          {failure && (
            <ErrorNote
              title={t(failure === "wrong" ? "chan.wrong.title" : "chan.unreachable.title")}
              onRetry={again}
              retry={t("chan.tryAgain")}
            >
              {t(failure === "wrong" ? "chan.wrong.text" : "chan.unreachable.text")}
            </ErrorNote>
          )}
        </Slot>
        <div className="kin-ch-foot">
          <span className="kin-ch-quiet mr-auto">
            <VaultIcon size={14} aria-hidden="true" /> {t("chan.token.vault")}
          </span>
          <Pill type="button" variant="ghost" onClick={onCancel} disabled={busy}>
            {t("chan.cancel")}
          </Pill>
          <Pill type="submit" loading={busy} disabled={!token.trim()}>
            {busy ? (
              t("chan.token.checking")
            ) : (
              <>
                <SendIcon size={14} aria-hidden="true" /> {t("chan.token.continue")}
              </>
            )}
          </Pill>
        </div>
      </form>
    </Card>
  );
}

const copyLink = (url: string) =>
  navigator.clipboard.writeText(url).then(
    () => toast(t("chan.s2.copied")),
    () => toast(url),
  );

function PairStep({
  view,
  link,
  narrow,
  onLink,
  onDisconnect,
}: {
  view: TelegramStatus;
  link: string | null;
  narrow?: boolean;
  onLink: (link: string, view: TelegramStatus) => void;
  onDisconnect: () => void;
}) {
  const [making, setMaking] = useState(false);
  const [error, setError] = useState("");
  const [now, setNow] = useState(() => Date.now());
  const expired = !view.pairing || Date.parse(view.pairing.expiresAt) <= now;
  // The link runs out on its own: the clock moves so the step says so.
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 5_000);
    return () => window.clearInterval(timer);
  }, []);
  const make = async () => {
    setMaking(true);
    setError("");
    try {
      const made = await channelsApi.pair();
      setNow(Date.now());
      onLink(made.link, made.telegram);
    } catch (cause) {
      setError(failed(cause));
    } finally {
      setMaking(false);
    }
  };
  // Opened again while it waited: the code isn't kept anywhere to show, so a fresh link takes its place.
  const asked = useRef(false);
  useEffect(() => {
    if (!link && !expired && !asked.current) {
      asked.current = true;
      void make();
    }
  });
  return (
    <Card tint="var(--ch-telegram)" className="kin-ch-card kin-swap" data-flow="">
      <StepHead n={2} />
      <div className="kin-ch-body">
        {!expired ? (
          <div className="kin-ch-pair">
            {!narrow && (
              <span className="kin-qr kin-ch-qr">
                {link ? <QrCode url={link} className="size-[132px]" /> : <Bone width={132} height={132} radius={12} />}
              </span>
            )}
            <div className="flex min-w-0 flex-1 flex-col gap-3">
              <p className="text-[13.5px] text-fg">{t(narrow ? "chan.s2.scanPhone" : "chan.s2.scan")}</p>
              <div className="kin-address">
                <Link2Icon size={15} aria-hidden="true" className="shrink-0 text-muted" />
                {link ? (
                  <a href={link} target="_blank" rel="noopener noreferrer" className="min-w-0 flex-1 truncate">
                    {link.replace(/^https:\/\//u, "")}
                  </a>
                ) : (
                  <Bone width={220} height={10} radius={5} />
                )}
                {link && (
                  <button
                    type="button"
                    className="kf-icon-btn -mr-2"
                    aria-label={t("chan.s2.copy")}
                    title={t("chan.s2.copy")}
                    onClick={() => void copyLink(link)}
                  >
                    <CopyIcon size={15} aria-hidden="true" />
                  </button>
                )}
              </div>
              {narrow && link && (
                <a href={link} target="_blank" rel="noopener noreferrer" data-pill="primary" className="kf-btn h-11">
                  <ExternalLinkIcon size={15} aria-hidden="true" /> {t("chan.s2.open")}
                </a>
              )}
              <p className="kin-ch-wait" role="status">
                <i aria-hidden="true" />
                <ShimmerText>{t("chan.s2.waiting")}</ShimmerText>
              </p>
            </div>
          </div>
        ) : (
          <Note
            tone="warn"
            title={t("chan.s2.expired")}
            action={
              <Pill variant="soft" loading={making} onClick={() => void make()}>
                {making ? t("chan.s2.making") : t("chan.s2.newLink")}
              </Pill>
            }
          >
            {t("chan.s2.expiredText")}
          </Note>
        )}
        {error && <ErrorNote>{error}</ErrorNote>}
        <div className="kin-ch-foot">
          <span className="kin-ch-quiet mr-auto">{t("chan.s2.only")}</span>
          <Pill variant="ghost" onClick={onDisconnect}>
            {t("chan.cancel")}
          </Pill>
        </div>
      </div>
    </Card>
  );
}

/** The bot that answers: the one Settings or `/use` chose, else the Main Bot. */
export function useAnswering(view: { answers: string | null }) {
  const bots = useApp((store) => store.bots);
  const list = Object.values(bots)
    .filter((bot) => !bot.hidden && bot.mainThreadId)
    .toSorted((a, b) => Number(b.primary) - Number(a.primary) || a.name.localeCompare(b.name));
  const bot = list.find((one) => one.slug === view.answers) ?? list.find((one) => one.primary) ?? list[0] ?? null;
  return { list, bot };
}

/** "Send a test": `run` sends it, and the toast says where to look. */
export function TestButton({
  run,
  short,
  sent = t("chan.testSent"),
}: {
  run: () => Promise<unknown>;
  short?: boolean;
  sent?: string;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <Pill
      variant="soft"
      loading={busy}
      className="max-md:h-11"
      onClick={async () => {
        setBusy(true);
        try {
          await run();
          toast(sent);
        } catch (error) {
          toast(failed(error));
        } finally {
          setBusy(false);
        }
      }}
    >
      {busy ? (
        t("chan.testing")
      ) : (
        <>
          <SendIcon size={14} aria-hidden="true" /> {t(short ? "chan.testShort" : "chan.test")}
        </>
      )}
    </Pill>
  );
}

function DoneStep({
  view,
  onView,
  onDone,
}: {
  view: TelegramStatus;
  onView: (view: TelegramStatus) => void;
  onDone: () => void;
}) {
  const { bot } = useAnswering(view);
  return (
    <Card tint="var(--ch-telegram)" className="kin-ch-card kin-swap" data-flow="">
      <StepHead n={3} />
      <div className="kin-ch-body">
        <div className="kin-ch-done">
          <span className="kin-ch-ring" aria-hidden="true">
            <DrawnCheck size={20} />
          </span>
          <div className="min-w-0">
            <p className="kin-ch-done-title">{t("chan.s3.title")}</p>
            <p className="kf-row-detail">
              {t("chan.s3.text", { bot: view.bot?.username ?? "", name: bot?.name ?? t("words.mainBot") })}
            </p>
          </div>
        </div>
        <div className="kin-ch-foot">
          <TestButton run={async () => onView(await channelsApi.test())} />
          <Pill onClick={onDone} className="ml-auto max-md:h-11">
            {t("chan.s3.done")}
          </Pill>
        </div>
      </div>
    </Card>
  );
}

const faceOf = (bot: Bot) => <StatusFace bot={bot} status="idle" size={22} badge={false} />;

/** Who answers the owner's chat; `save` sends the choice. */
export function WhoAnswers({
  view,
  save,
  id = "channels.answers",
}: {
  view: { answers: string | null };
  save: (slug: string) => Promise<unknown>;
  id?: "channels.answers" | "channels.wa.answers";
}) {
  const field = useFieldSave();
  const { list, bot } = useAnswering(view);
  const [picked, setPicked] = useState<string | null>(null);
  const options = list.map((one) => ({
    value: one.slug,
    label: (
      <span className="flex min-w-0 items-center gap-2">
        {faceOf(one)}
        <span className="truncate">{one.primary ? `${one.name} · ${t("words.mainBot")}` : one.name}</span>
      </span>
    ),
  }));
  if (!bot) return null;
  return (
    <Setting id={id} field={field}>
      <Select
        aria-label={t("settings.row.channels.answers")}
        value={picked ?? bot.slug}
        options={options}
        className="settings-select kin-ch-who max-md:h-11"
        onChange={(slug) => {
          setPicked(slug);
          void field.run(() => save(slug)).then((ok) => ok && setPicked(null));
        }}
      />
    </Setting>
  );
}

export function ChannelSwitch({
  id,
  checked,
  save,
}: {
  id: "channels.needsYou" | "channels.voice" | "channels.wa.needsYou" | "channels.wa.voice";
  checked: boolean;
  save: (on: boolean) => Promise<unknown>;
}) {
  const field = useFieldSave();
  const [picked, setPicked] = useState<boolean | null>(null);
  return (
    <Setting id={id} field={field}>
      <Switch
        checked={picked ?? checked}
        label={t(id.endsWith("voice") ? "settings.row.channels.voice" : "settings.row.channels.needsYou")}
        onChange={(on) => {
          setPicked(on);
          void field.run(() => save(on)).then((ok) => ok && setPicked(null));
        }}
      />
    </Setting>
  );
}

function Connected({
  view,
  onView,
  narrow,
  onDisconnect,
}: {
  view: TelegramStatus;
  onView: (view: TelegramStatus) => void;
  narrow?: boolean;
  onDisconnect: () => void;
}) {
  const [open, setOpen] = useState(false);
  const stage = telegramStage(view);
  const { bot } = useAnswering(view);
  const username = view.bot?.username ?? "";
  const queue = queueOf(view);
  const away = stage === "reconnecting" || stage === "conflict";
  const chip =
    stage === "reconnecting"
      ? state("warn", t("chan.chip.reconnecting"))
      : stage === "conflict"
        ? state("warn", t("chan.chip.conflict"))
        : state("ok", t("chan.chip.connected"));
  const detail =
    stage === "reconnecting"
      ? view.waiting > 0
        ? t("chan.reconnecting.queue", { count: view.waiting })
        : t("chan.reconnecting.text")
      : stage === "conflict"
        ? t("chan.conflict.text")
        : narrow
          ? t("chan.answers.short", { name: bot?.name ?? t("words.mainBot") })
          : view.lastReceivedAt
            ? t("chan.on.talking", { bot: username, ago: agoText(view.lastReceivedAt) })
            : t("chan.on.talkingNew", { bot: username });
  const settings = (
    <>
      <WhoAnswers view={view} save={async (slug) => onView(await channelsApi.set({ answers: slug }))} />
      <Rows className="kin-ch-switches">
        <ChannelSwitch
          id="channels.needsYou"
          checked={view.needsYou}
          save={async (on) => onView(await channelsApi.set({ needsYou: on }))}
        />
        <ChannelSwitch
          id="channels.voice"
          checked={view.voice}
          save={async (on) => onView(await channelsApi.set({ voice: on }))}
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
    <Card tint="var(--ch-telegram)" tone={away ? "warn" : undefined} className="kin-ch-card" data-stage={stage}>
      <ChannelHead logo={plane} title={TELEGRAM} chip={chip} detail={detail} />
      {narrow ? (
        <>
          <div className="kin-ch-phone-actions">
            <TestButton run={async () => onView(await channelsApi.test())} short />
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
            <TestButton run={async () => onView(await channelsApi.test())} />
            {leave}
          </div>
        </div>
      )}
    </Card>
  );
}

function Confirm({
  view,
  onCancel,
  onDone,
}: {
  view: TelegramStatus;
  onCancel: () => void;
  onDone: (view: TelegramStatus) => void;
}) {
  return (
    <ConfirmRemove
      title={t("chan.confirm.title")}
      text={t("chan.confirm.text", { bot: view.bot?.username ?? TELEGRAM })}
      remove={async () => onDone(await channelsApi.disconnect())}
      onCancel={onCancel}
    />
  );
}

/** "Remove …?" in the card's place: Cancel has the focus, Escape cancels, and `remove` runs once. */
export function ConfirmRemove({
  title,
  text,
  remove,
  onCancel,
}: {
  title: string;
  text: string;
  remove: () => Promise<unknown>;
  onCancel: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const keep = useRef<HTMLButtonElement>(null);
  useEffect(() => keep.current?.focus(), []);
  return (
    <Card
      className="kin-ch-card kin-swap"
      role="alertdialog"
      aria-labelledby="kin-ch-confirm"
      onKeyDown={(event) => {
        if (event.key === "Escape" && !busy) onCancel();
      }}
    >
      <ChannelHead
        logo={
          <Tile size={44} tint="danger">
            <TrashIcon size={19} />
          </Tile>
        }
        title={<span id="kin-ch-confirm">{title}</span>}
        detail={text}
      />
      <div className="kin-ch-body pt-0">
        {error && <ErrorNote>{error}</ErrorNote>}
        <div className="kin-ch-foot justify-end">
          <Pill ref={keep} variant="soft" onClick={onCancel} disabled={busy} className="max-md:h-11">
            {t("chan.cancel")}
          </Pill>
          <Pill
            variant="danger"
            loading={busy}
            className="max-md:h-11"
            onClick={async () => {
              setBusy(true);
              setError("");
              try {
                await remove();
              } catch (cause) {
                setError(failed(cause));
                setBusy(false);
              }
            }}
          >
            {busy ? t("chan.confirm.removing") : t("chan.confirm.yes")}
          </Pill>
        </div>
      </div>
    </Card>
  );
}
