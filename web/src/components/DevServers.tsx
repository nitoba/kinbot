import { useEffect, useState } from "react";
import { Modal } from "./ui";
import type { Bot } from "../lib/types";
import { copyText } from "../lib/t3";

import { t } from "../lib/i18n";
type Server = {
  id: string;
  bot: string;
  project: string;
  machine: string;
  port: number;
  status: "running" | "stopped" | "unavailable";
  urls: { kind: "localhost" | "lan" | "tailscale"; url: string }[];
  logs: string | null;
};
type State = { status: "available" | "unavailable"; servers: Server[] };

const POLL_MS = 10_000;
const COPY_MESSAGE_MS = 2000;

/**
 * Discovery is one machine-wide query, so every surface reads the same cache: the header pill and
 * the Details row used to poll `/api/dev-servers` on two independent timers. One timer runs while
 * anything is subscribed, skips hidden tabs, and refreshes as soon as the tab is visible again.
 */
let cache: State = { status: "unavailable", servers: [] };
let inflight: AbortController | undefined;
let timer: number | undefined;
const listeners = new Set<() => void>();

const visible = () => document.visibilityState === "visible";
const publish = (next: State) => {
  cache = next;
  for (const listener of listeners) listener();
};

async function refresh() {
  if (!visible()) return;
  inflight?.abort();
  const request = new AbortController();
  inflight = request;
  try {
    const res = await fetch("/api/dev-servers", { cache: "no-store", signal: request.signal });
    if (!res.ok) throw new Error("Discovery unavailable"); // i18n-ok
    const value = (await res.json()) as State;
    if (inflight === request) publish({ status: value.status, servers: value.servers });
  } catch (error) {
    // A superseded request says nothing about the current one; an aborted one usually is superseded.
    if (inflight !== request || (error instanceof DOMException && error.name === "AbortError")) return;
    publish({ status: "unavailable", servers: [] });
  }
}

function wake() {
  if (visible()) void refresh();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (listeners.size === 1) {
    void refresh();
    timer = window.setInterval(() => void refresh(), POLL_MS);
    document.addEventListener("visibilitychange", wake);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size) return;
    if (timer !== undefined) window.clearInterval(timer);
    timer = undefined;
    document.removeEventListener("visibilitychange", wake);
    inflight?.abort();
    inflight = undefined;
  };
}

const stateFor = (slug: string): State => ({
  status: cache.status,
  servers: cache.servers.filter((server) => server.bot === slug),
});

export function useDevServers(bot: Bot) {
  const [state, setState] = useState(() => stateFor(bot.slug));
  useEffect(() => {
    const sync = () => setState(stateFor(bot.slug));
    sync();
    return subscribe(sync);
  }, [bot.slug]);
  return state;
}

/** A discovered process counts only while it runs; a stopped entry keeps a stale address. */
export function runningServers(state: State) {
  return state.servers.filter((server) => server.status === "running");
}

export function DevServerPill({ bot }: { bot: Bot }) {
  const state = useDevServers(bot);
  const [open, setOpen] = useState(false);
  const running = runningServers(state);
  if (!running.length) return null;
  const visibleText = running.length === 1 ? `:${running[0].port}` : t("dev.servers", { count: running.length });
  return (
    <>
      <button
        type="button"
        aria-label={t("dev.openStatus", { label: visibleText })}
        onClick={() => setOpen(true)}
        className="hidden h-8 min-h-8 items-center justify-center rounded-full border border-line bg-chat px-3 text-[12px] text-fg hover:bg-hover pointer-coarse:h-11 pointer-coarse:min-h-11 sm:flex"
      >
        {visibleText}
      </button>
      {open && <DevServersSheet state={state} onClose={() => setOpen(false)} />}
    </>
  );
}

export function DevServersRow({ bot }: { bot: Bot }) {
  const state = useDevServers(bot);
  const [open, setOpen] = useState(false);
  const running = runningServers(state);
  if (!running.length) return null;
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="flex min-h-11 w-full items-center justify-between gap-3 kf-card px-4 py-3 text-left text-[13.5px] font-medium"
        data-press=""
      >
        <span>{t("dev.title")}</span>
        <span className="flex items-center gap-2 text-muted">
          <span aria-hidden="true" className="size-2 rounded-full bg-success" />
          {t("dev.running", { count: running.length })}
        </span>
      </button>
      {open && <DevServersSheet state={state} onClose={() => setOpen(false)} />}
    </>
  );
}

export function DevServersSheet({ state, onClose }: { state: State; onClose: () => void }) {
  const [copyMessage, setCopyMessage] = useState("");
  useEffect(() => {
    if (!copyMessage) return;
    const reset = window.setTimeout(() => setCopyMessage(""), COPY_MESSAGE_MS);
    return () => window.clearTimeout(reset);
  }, [copyMessage]);
  const close = () => {
    setCopyMessage("");
    onClose();
  };
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(window.location.hostname);
  return (
    <Modal title={t("dev.title")} onClose={close} className="w-full max-w-xl">
      <div className="space-y-5 p-4 text-[13px]">
        {state.status === "unavailable" && <p>{t("dev.unavailable")}</p>}
        {state.status === "available" && !state.servers.length && <p>{t("dev.none")}</p>}
        {state.servers.map((server) => (
          <section key={server.id} className="space-y-3 border-b border-line pb-4 last:border-0">
            <h3 className="font-semibold">
              {t("dev.port", {
                port: server.port,
                status: t(server.status === "running" ? "dev.statusRunning" : "dev.statusStopped"),
              })}
            </h3>
            <p className="break-all text-muted">
              {server.project} · {server.machine}
            </p>
            {server.urls.length === 0 && <p>{t("dev.noAddress")}</p>}
            {server.urls.map((item) => (
              <div key={item.url} className="space-y-1">
                <div className="break-all">
                  {t(item.kind === "lan" ? "dev.lan" : item.kind === "tailscale" ? "dev.tailscale" : "dev.localhost")}:{" "}
                  {item.url}
                </div>
                <div className="flex gap-2">
                  {server.status !== "running" ? (
                    <span className="flex min-h-11 items-center text-muted">{t("dev.notRunning")}</span>
                  ) : item.kind === "localhost" && !local ? (
                    <span className="flex min-h-11 items-center text-muted">{t("dev.localOnly")}</span>
                  ) : (
                    <a
                      href={item.url}
                      target="_blank"
                      rel="noreferrer"
                      aria-label={t("dev.openNewTab", { url: item.url })}
                      className="inline-flex min-h-11 items-center rounded-lg border border-line px-3 hover:bg-hover"
                    >
                      {t("dev.open")}
                    </a>
                  )}
                  <button
                    type="button"
                    aria-label={t("dev.copyAddress", {
                      kind: t(
                        item.kind === "lan" ? "dev.lan" : item.kind === "tailscale" ? "dev.tailscale" : "dev.localhost",
                      ).toLowerCase(),
                      url: item.url,
                    })}
                    className="min-h-11 rounded-lg border border-line px-3 hover:bg-hover"
                    onClick={() =>
                      void copyText(item.url).then(
                        () => setCopyMessage(t("dev.copied")),
                        () => setCopyMessage(t("dev.copyFailed")),
                      )
                    }
                  >
                    {t("dev.copy")}
                  </button>
                </div>
              </div>
            ))}
            <h4 className="font-medium">{t("dev.logs")}</h4>
            <div
              role="region"
              aria-label={t("dev.logsFor", { port: server.port })}
              tabIndex={0}
              className="max-h-48 overflow-auto whitespace-pre-wrap rounded-lg bg-card p-3 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
            >
              {server.logs || t("dev.noLogs")}
            </div>
          </section>
        ))}
        <p role="status">{copyMessage}</p>
      </div>
    </Modal>
  );
}
