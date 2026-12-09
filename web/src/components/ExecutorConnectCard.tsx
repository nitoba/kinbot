// The sign-in card for a connected app in a conversation (board 27 · Requests · Cards, "Conectar app"): the app, where it
// stands in one line, and the one action that moves it on. Kinbot draws it, so it wears the seal while a sign-in is waiting.
// It re-reads the real state when the management dialog closes and when the person comes back to the tab.
import { useEffect, useState } from "react";
import { CheckIcon, PlugIcon } from "../icons";
import { AppIcon } from "./AppIcon";
import { executorApi, executorConnectionConfirmed, type ExecutorApp } from "../lib/executor";
import { t } from "../lib/i18n";
import { openDialog, useApp } from "../store";
import { Pill } from "./ui";
import { RequestSeal } from "./kinbot/RequestSeal";
import { RowCard } from "./kinbot/Receipt";
import { IconTile } from "./kinbot/RichCard";

/** `ready`: a sign-in is waiting on the person (seal and a main button); `problem`: it failed, with the way to try again. */
type Phase = "checking" | "ready" | "pending" | "connected" | "problem";
type Summary = { text: string; action: string; confirmed: boolean; app: ExecutorApp | null; phase: Phase };

/** Historical cards re-read real state after management closes and on return. */
export function ExecutorConnectCard({ url, name }: { url: string; name: string }) {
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
  return (
    <RowCard
      data-kin-trusted="" // #118: a sign-in card is drawn by Kinbot, a theme's CSS never reaches it
      data-phase={phase}
      tone="bot"
      tile={
        app ? (
          <AppIcon
            name={app.name}
            src={app.icon}
            domain={app.domain}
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
            {(phase === "ready" || phase === "pending") && <RequestSeal />}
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
