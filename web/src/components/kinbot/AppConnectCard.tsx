// (#300, board 42 · "Conectar o app na hora") The app a request needs, connected right in the chat. The card asks ("Connect
// Gmail", what the bot will use it for, the safe default it keeps), opens the app's sign-in in a window, waits for Executor to
// say it's connected, and then tells the bot in a message of its own (hidden in the chat: the card says "Gmail connected ·
// Carrying on with your request…" there). "Not now", or writing something else, leaves a quiet line instead. Connecting is
// always the person's tap; the bot's call only draws the card.
import { useEffect, useRef, useState } from "react";
import { CheckIcon, MailIcon, PlugIcon, ShieldCheckIcon } from "../../icons";
import { t } from "../../lib/i18n";
import { appConnectedMessageId } from "../../../../shared/app-connect.mts";
import { appTint } from "../../lib/kinbot/connectApps";
import { appConnected, checkConnection, letBotUseApps, startConnect } from "../../lib/kinbot/appConnect";
import type { ExecutorConnection } from "../../lib/executor";
import { useRuntimeWork } from "../../lib/runtimeApi";
import type { Entry } from "../../lib/transcript";
import type { Bot } from "../../lib/types";
import { openDialog, sendCardAnswer } from "../../store";
import { AppIcon } from "../AppIcon";
import { richButton } from "./richButton";
import { IconTile, RichCard, RichFooter, RichHeader, Settle } from "./RichCard";
import { ProgramsNote } from "./ProgramsNote";
import { RowCard } from "./Receipt";
import { ShimmerText } from "./Shimmer";

type AppConnectEntry = Extract<Entry, { kind: "app-connect" }>;
type Phase =
  | { kind: "ask" }
  | { kind: "starting" }
  | { kind: "window"; connection: ExecutorConnection | null }
  | { kind: "telling" }
  | { kind: "failed" };

const POLL_MS = 2500;
const DECLINED = "kinbot.appConnectDeclined";

function declinedBefore(threadId: string, cardId: string) {
  try {
    return (JSON.parse(localStorage.getItem(DECLINED) ?? "[]") as string[]).includes(`${threadId}:${cardId}`);
  } catch {
    return false;
  }
}
function rememberDeclined(threadId: string, cardId: string) {
  try {
    const list = JSON.parse(localStorage.getItem(DECLINED) ?? "[]") as string[];
    localStorage.setItem(DECLINED, JSON.stringify([...list, `${threadId}:${cardId}`].slice(-60)));
  } catch {
    // the card stays declined until the page is reloaded
  }
}

function AppTile({ app }: { app: string }) {
  return (
    <IconTile tint="neutral" className="appc-tile">
      <AppIcon name={app} size={24} fallback={<PlugIcon size={18} aria-hidden="true" />} />
    </IconTile>
  );
}

export function AppConnectCard({
  entry,
  bot,
  threadId,
  readOnly,
}: {
  entry: AppConnectEntry;
  bot: Pick<Bot, "slug" | "name" | "color" | "executorApproval">;
  threadId: string;
  readOnly?: boolean;
}) {
  const [phase, setPhase] = useState<Phase>({ kind: "ask" });
  const [declined, setDeclined] = useState(() => declinedBefore(threadId, entry.id));
  const work = useRuntimeWork(threadId);
  const messageId = appConnectedMessageId(entry.id);
  const carrier = work.runs.find((run) => run.userMessageId === messageId);
  const connected = entry.connected !== null || carrier !== undefined || phase.kind === "telling";
  const continuing =
    connected &&
    (!carrier || ["queued", "preparing", "starting", "running", "waiting"].includes(String(carrier.status)));
  const tint = appTint(entry.app);
  const glow = tint ? ({ "--appc-tint": tint } as React.CSSProperties) : undefined;

  const tell = async () => {
    setPhase({ kind: "telling" });
    await letBotUseApps(bot.slug).catch(() => {});
    try {
      await sendCardAnswer(threadId, t("appc.message", { app: entry.app }), messageId);
    } catch {
      setPhase({ kind: "failed" });
    }
  };

  const told = useRef(tell);
  useEffect(() => {
    told.current = tell;
  });
  // While the window is open: Executor is asked every few seconds, and when the page comes back to the front.
  const waiting = phase.kind === "window";
  const connection = waiting ? phase.connection : null;
  useEffect(() => {
    if (!waiting) return;
    let stopped = false;
    const check = async () => {
      try {
        const state = connection
          ? await checkConnection(connection)
          : (await appConnected(entry.app))
            ? "connected"
            : "waiting";
        if (stopped) return;
        if (state === "connected") void told.current();
        else if (state === "failed") setPhase({ kind: "failed" });
      } catch {
        /* the next tick tries again */
      }
    };
    const timer = window.setInterval(() => void check(), POLL_MS);
    window.addEventListener("focus", check);
    return () => {
      stopped = true;
      window.clearInterval(timer);
      window.removeEventListener("focus", check);
    };
  }, [waiting, connection, entry.app]);

  const connect = () => {
    if (phase.kind === "starting" || readOnly) return;
    // The window is opened in the tap itself (a browser blocks one opened later), blank until the sign-in's address is known.
    const opened = window.open("about:blank", "_blank");
    if (opened) opened.opener = null;
    setPhase({ kind: "starting" });
    startConnect(entry.app).then(
      (start) => {
        if (start.kind === "connected") {
          opened?.close();
          void tell();
        } else if (start.kind === "window") {
          if (opened) opened.location.href = start.connection.url;
          setPhase({ kind: "window", connection: start.connection });
        } else {
          opened?.close();
          openDialog("connect-apps");
          setPhase({ kind: "window", connection: null });
        }
      },
      () => {
        opened?.close();
        setPhase({ kind: "failed" });
      },
    );
  };
  const reopen = () => {
    if (phase.kind !== "window") return;
    if (phase.connection) window.open(phase.connection.url, "_blank", "noopener,noreferrer");
    else openDialog("connect-apps");
  };
  const notNow = () => {
    rememberDeclined(threadId, entry.id);
    setDeclined(true);
  };

  if (connected)
    return (
      <Settle stateKey="connected">
        <RowCard
          color={bot.color}
          style={glow}
          data-app-connect=""
          data-appc-phase={continuing ? "continuing" : "connected"}
          className="appc-card"
          tile={<AppTile app={entry.app} />}
          title={t("appc.connected", { app: entry.app })}
          subtitle={
            continuing ? <ShimmerText>{t("appc.continuing")}</ShimmerText> : t("appc.continued", { bot: bot.name })
          }
          aside={
            <span className="appc-done" aria-hidden="true">
              <CheckIcon size={14} />
            </span>
          }
        />
      </Settle>
    );

  if (declined || entry.moved || (readOnly && phase.kind === "ask"))
    return (
      <Settle stateKey="declined">
        <RowCard
          data-app-connect=""
          data-appc-phase="declined"
          className="appc-card appc-quiet"
          tile={
            <IconTile tint="neutral" size={30}>
              <MailIcon size={15} aria-hidden="true" />
            </IconTile>
          }
          title={t("appc.declined", { app: entry.app, bot: bot.name })}
          subtitle={t("appc.declinedLine")}
        />
      </Settle>
    );

  const busy = phase.kind === "starting";
  const safe = bot.executorApproval !== "automatic";
  return (
    <Settle stateKey={phase.kind === "failed" ? "failed" : "ask"}>
      <RichCard
        color={bot.color}
        style={glow}
        waiting
        data-app-connect=""
        data-appc-phase={phase.kind}
        className="appc-card"
        aria-label={t("appc.label", { bot: bot.name, app: entry.app })}
      >
        <RichHeader
          tile={<AppTile app={entry.app} />}
          title={t("appc.title", { app: entry.app })}
          subtitle={entry.why || undefined}
        />
        {phase.kind === "ask" && !readOnly && (
          <ProgramsNote app={[entry.app, entry.app.toLowerCase().replace(/[^a-z0-9]+/g, "-")]} className="appc-note" />
        )}
        {phase.kind === "window" ? (
          <div className="appc-wait" role="status">
            <span className="appc-wait-dot" aria-hidden="true" />
            <span>
              {phase.connection ? t("appc.finish", { app: entry.app }) : t("appc.finishDialog", { app: entry.app })}
            </span>
            <button type="button" className="appc-reopen" onClick={reopen}>
              {t("appc.reopen")}
            </button>
          </div>
        ) : (
          <RichFooter
            primaryFirst
            hint={
              phase.kind === "failed" ? (
                <span className="appc-failed">{t("appc.failed", { app: entry.app })}</span>
              ) : safe ? (
                <span className="appc-safe">
                  <ShieldCheckIcon size={14} aria-hidden="true" />
                  {t("appc.safe", { bot: bot.name })}
                </span>
              ) : undefined
            }
          >
            <button
              type="button"
              className={richButton("primary")}
              onClick={connect}
              disabled={busy}
              aria-busy={busy || undefined}
            >
              <PlugIcon size={14} aria-hidden="true" />
              {busy ? (
                <ShimmerText>{t("appc.connect")}</ShimmerText>
              ) : phase.kind === "failed" ? (
                t("appc.retry")
              ) : (
                t("appc.connect")
              )}
            </button>
            <button type="button" className={richButton("soft")} onClick={notNow} disabled={busy}>
              {t("appc.notNow")}
            </button>
          </RichFooter>
        )}
      </RichCard>
    </Settle>
  );
}
