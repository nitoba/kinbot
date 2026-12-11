// The sign-in card for a connected app in a conversation (board 27 · Requests · Cards, "Conectar app"): the app, where it
// stands in one line, and the one action that moves it on. It re-reads the real state when the management dialog closes and
// when the person comes back to the tab.
// The link that brought it here is a bot's words (its text, its address), so none of that text is drawn in the card. The
// card's title is the app's own name, from the executor; until that is known it says a fixed "An app". Only a card whose
// app was resolved wears the seal and the trusted mark: bot-written text never sits inside a sealed card.
import { useEffect, useState } from "react";
import { CheckIcon, PlugIcon } from "../icons";
import { AppIcon } from "./AppIcon";
import { executorApi, executorConnectionConfirmed, type ExecutorApp } from "../lib/executor";
import { t } from "../lib/i18n";
import { dataLine } from "../lib/kinbot/helpers";
import { holdWaitingCard } from "../lib/kinbot/awaitsOwner";
import { openDialog, useApp } from "../store";
import { Pill } from "./ui";
import { RequestSeal } from "./kinbot/RequestSeal";
import { RowCard } from "./kinbot/Receipt";
import { IconTile } from "./kinbot/RichCard";

/** `ready`: a sign-in is waiting on the person (seal and a main button); `problem`: it failed, with the way to try again. */
type Phase = "checking" | "ready" | "pending" | "connected" | "problem";
type Summary = { text: string; action: string; confirmed: boolean; app: ExecutorApp | null; phase: Phase };

/** Historical cards re-read real state after management closes and on return. */
export function ExecutorConnectCard({ url }: { url: string }) {
  const dialogOpen = useApp((state) => state.dialog !== null);
  const [summary, setSummary] = useState<Summary>({
    text: t("signin.checking"),
    action: t("signin.action.open"),
    confirmed: false,
    app: null,
    phase: "checking",
  });
  useEffect(() => {
    if (dialogOpen) return;
    let current: AbortController | null = null;
    const refresh = async () => {
      current?.abort();
      const request = new AbortController();
      current = request;
      try {
        const result = await executorApi.resolve(url, request.signal);
        let next: Summary;
        if (result.kind === "connection") {
          const app = await executorApi.app(result.connection.appId, request.signal);
          const confirmed = executorConnectionConfirmed(result.connection, app);
          const status = result.connection.status;
          const text = confirmed
            ? t("signin.connected")
            : status === "pending"
              ? t("signin.pending")
              : status === "expired"
                ? t("signin.expired")
                : status === "cancelled"
                  ? t("signin.cancelled")
                  : t("signin.check");
          next = {
            text,
            action: confirmed
              ? t("signin.action.manage")
              : status === "pending"
                ? t("signin.action.continue")
                : status === "expired" || status === "cancelled"
                  ? t("signin.action.again")
                  : t("signin.action.open"),
            confirmed,
            app,
            phase: confirmed ? "connected" : status === "pending" ? "pending" : "problem",
          };
        } else if (result.kind === "app") {
          const ready = result.app.status === "connected" || result.app.status === "ready";
          next = {
            text:
              result.app.status === "connected"
                ? t("signin.connected")
                : result.app.status === "ready"
                  ? t("signin.ready")
                  : result.app.status === "unknown"
                    ? t("signin.check")
                    : t("signin.toConnect"),
            action: ready ? t("signin.action.manage") : t("signin.action.signIn"),
            confirmed: ready,
            app: result.app,
            phase: ready ? "connected" : result.app.status === "unknown" ? "problem" : "ready",
          };
        } else
          next = {
            text: t("signin.manageApps"),
            action: t("signin.action.open"),
            confirmed: false,
            app: null,
            phase: "ready",
          };
        if (!request.signal.aborted) setSummary(next);
      } catch {
        if (!request.signal.aborted)
          setSummary((previous) => ({
            text: t("signin.check"),
            action: t("signin.action.open"),
            confirmed: false,
            app: previous.app,
            phase: "problem",
          }));
      }
    };
    const focus = () => {
      void refresh();
    };
    const visible = () => {
      if (document.visibilityState === "visible") focus();
    };
    focus();
    window.addEventListener("focus", focus);
    document.addEventListener("visibilitychange", visible);
    return () => {
      current?.abort();
      window.removeEventListener("focus", focus);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [url, dialogOpen]);
  const app = summary.app;
  const open = () => openDialog({ kind: "connect-apps", url });
  const { phase } = summary;
  // A sign-in waits on the person, and no request in the store says so: nothing may open over it by itself
  const waits = !!app && (phase === "ready" || phase === "pending");
  useEffect(() => (waits ? holdWaitingCard() : undefined), [waits]);
  const name = dataLine(app?.name, 60) || t("signin.appName");
  // The chat's bot wears its own colour here, never the theme's accent (a bot's surface is the bot's).
  const color = useApp((s) => (s.selected ? s.bots[s.selected]?.color : undefined));
  return (
    <RowCard
      data-kin-trusted={app ? "" : undefined} // #118: a theme's CSS never reaches a sign-in card Kinbot drew about a real app
      data-phase={phase}
      tone="bot"
      color={color}
      tile={
        app ? (
          <AppIcon
            name={app.name}
            src={app.icon}
            domain={app.domain}
            size={40}
            fallback={<PlugIcon size={18} />}
            badge={summary.confirmed ? <CheckIcon size={10} aria-hidden="true" /> : undefined}
          />
        ) : (
          <IconTile>
            <PlugIcon size={18} />
          </IconTile>
        )
      }
      title={name}
      subtitle={<span className={phase === "problem" ? "text-warn-text" : undefined}>{summary.text}</span>}
      aside={
        phase === "checking" ? (
          <span role="presentation" className="rich-busy" />
        ) : (
          <>
            {app && (phase === "ready" || phase === "pending") && <RequestSeal />}
            {phase === "connected" && (
              <span className="rich-chip" data-tone="success">
                {t("signin.connectedChip")}
              </span>
            )}
            <Pill
              onClick={open}
              aria-label={`${name}: ${summary.text}`}
              className={
                phase === "ready" || phase === "pending"
                  ? "rich-primary rich-row-action"
                  : "rich-outline rich-row-action"
              }
              data-phase-action={phase}
            >
              {summary.action}
            </Pill>
          </>
        )
      }
    />
  );
}
