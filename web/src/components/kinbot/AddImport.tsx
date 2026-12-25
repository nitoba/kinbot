// Import, in the add dialog (issue #82, part 2; `add-import` in docs/design/connectors). The servers already set up in Claude Code,
// Codex, Claude Desktop and Cursor, grouped by where they were found, each with what it runs. Pick and import. A server whose
// credentials the other app holds shows their names, masked, and only copies them when the person turns "Copy the key" on for it:
// nothing secret moves silently. The gateway reads those files (read-only) and does the saving; this page never holds a secret.
import { clsx } from "clsx";
import { KeyRoundIcon } from "../../icons";
import { useEffect, useMemo, useState } from "react";
import { t } from "../../lib/i18n";
import { importWords } from "../../lib/kinbot/importWords";
import {
  importApi,
  importable,
  keysLine,
  type BotsChoice,
  type FoundServer,
  type FoundSource,
  type ImportResult,
} from "../../lib/kinbot/connectorsAdd";
import { applyBots } from "../../lib/kinbot/connectorsAdd";
import { notifyMcpChange } from "../../lib/mcp";
import { Skeleton } from "./Shimmer";
import { Checkbox } from "./Checkbox";
import { Notice } from "./ConnectorParts";
import { runsLine, ServerDetails } from "./ServerDetails";
import { AddFoot, RunView, type PanelProps } from "./AddParts";
import { useAdder, type Outcome } from "./useAdder";

/** A copy of the set with the key in it, or out of it when it was in. */
function toggled(set: Set<string>, key: string) {
  const next = new Set(set);
  if (!next.delete(key)) next.add(key);
  return next;
}

function ServerRow({
  server,
  picked,
  copying,
  onPick,
  onCopy,
}: {
  server: FoundServer;
  picked: boolean;
  copying: boolean;
  onPick: () => void;
  onCopy: () => void;
}) {
  const already = server.existing === "same";
  const secrets = server.variables.filter((variable) => variable.secret);
  return (
    <li
      data-server={server.key}
      data-existing={server.existing ?? undefined}
      className="kin-conn-row flex items-start gap-3 border-b border-line px-3.5 py-2.5 last:border-b-0"
    >
      <label className={clsx("flex min-w-0 flex-1 items-start gap-3", already ? "opacity-60" : "cursor-pointer")}>
        <Checkbox
          checked={picked && !already}
          disabled={already}
          onChange={onPick}
          aria-label={t("connect.importOne", { name: server.name })}
          className="mt-1"
        />
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 items-center gap-2 text-[13.5px] font-semibold">
            <span className="truncate">{server.name}</span>
            {server.scope && (
              <span className="truncate text-[11.5px] font-normal text-text-subtle">
                {t("tools.import.in", { where: server.scope })}
              </span>
            )}
            {server.disabled && (
              <span className="shrink-0 text-[11.5px] font-normal text-text-subtle">{t("tools.import.offThere")}</span>
            )}
          </span>
          <ServerDetails server={server} className="mt-1 text-text-subtle" />
          {server.existing === "name" && (
            <span className="mt-0.5 block text-[12px] text-warn-text">
              {t("tools.import.sameName", { name: `${server.name}-2` })}
            </span>
          )}
        </span>
      </label>
      {already ? (
        <span className="mt-0.5 shrink-0 rounded-full border border-line px-2.5 py-0.5 text-[11.5px] text-text-subtle">
          {t("tools.alreadyAdded")}
        </span>
      ) : (
        secrets.length > 0 && (
          <button
            type="button"
            aria-pressed={copying}
            aria-label={t("tools.import.copyKeysOf", { name: server.name, count: secrets.length })}
            disabled={!picked}
            onClick={onCopy}
            className={clsx(
              "mt-0.5 flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11.5px] transition-[background,border-color,opacity,transform] active:scale-[0.97] disabled:opacity-40",
              copying ? "border-fg bg-active" : "border-line text-text-subtle hover:bg-hover",
            )}
          >
            <KeyRoundIcon size={12} aria-hidden="true" />
            {t(copying ? "tools.import.copying" : "tools.import.copy", { keys: keysLine(server) ?? "" })}
          </button>
        )
      )}
    </li>
  );
}

export function ImportPanel({ targets, environmentId, onClose, onAdded }: PanelProps) {
  const [sources, setSources] = useState<FoundSource[] | null>(null);
  const [unavailable, setUnavailable] = useState("");
  const [error, setError] = useState("");
  const [picked, setPicked] = useState<Set<string> | null>(null);
  const [copying, setCopying] = useState<Set<string>>(new Set());
  const [choice, setChoice] = useState<BotsChoice>({ mode: "all" });
  const [busy, setBusy] = useState(false);
  const adder = useAdder({ environmentId, targets, onAdded });

  useEffect(() => {
    const request = new AbortController();
    importApi.sources(request.signal).then(
      ({ sources: found, unavailable: why }) => {
        setSources(found);
        setUnavailable(why ?? "");
        // Everything that is new is ticked; what is already there never is.
        setPicked(new Set(found.flatMap((source) => importable(source).map((server) => server.key))));
      },
      (failure) => {
        if (!request.signal.aborted)
          setError(failure instanceof Error ? failure.message : t("tools.import.lookFailed"));
      },
    );
    return () => request.abort();
  }, []);

  const all = useMemo(() => (sources ?? []).flatMap((source) => source.servers), [sources]);
  const count = picked ? all.filter((server) => picked.has(server.key) && server.existing !== "same").length : 0;
  const present = (sources ?? []).filter((source) => source.servers.length > 0);

  const run = async () => {
    if (!picked) return;
    setBusy(true);
    try {
      const items = all
        .filter((server) => picked.has(server.key) && server.existing !== "same")
        .map((server) => ({ key: server.key, fingerprint: server.fingerprint, copySecrets: copying.has(server.key) }));
      const results: ImportResult[] = await importApi.run(items);
      const saved = results.filter((result): result is Extract<ImportResult, { ok: true }> => result.ok);
      const failed: Outcome[] = results.flatMap((result, index) =>
        result.ok
          ? []
          : [
              {
                name: all.find((server) => server.key === items[index]!.key)?.name ?? t("tools.one"),
                status: "not-saved" as const,
                detail: importWords(result.error),
              },
            ],
      );
      if (choice.mode !== "all")
        for (const result of saved) await applyBots(result.name, choice, targets, environmentId);
      if (saved.length) {
        notifyMcpChange();
        onAdded(saved.map((result) => result.name));
      }
      await adder.verifySaved(
        saved.map((result) => result.name),
        Object.fromEntries(saved.map((result) => [result.name, result.leftOut])),
        failed,
      );
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : t("tools.import.failed"));
    } finally {
      setBusy(false);
    }
  };

  if (adder.state.kind !== "idle")
    return (
      <RunView state={adder.state} choice={choice} onBack={adder.cancel} onDone={onClose} onForce={adder.forceAll} />
    );

  return (
    <div data-panel="import" className="flex min-h-0 flex-col gap-3">
      <p className="text-[13px] leading-5 text-text-subtle">
        {t("tools.import.lead")}{" "}
        <strong data-runs-line className="font-semibold text-fg">
          {runsLine()}
        </strong>
      </p>
      {unavailable && (
        <Notice tone="warn" title={t("tools.import.unavailable")}>
          {unavailable}
        </Notice>
      )}
      {error && (
        <Notice tone="bad" title={t("tools.import.couldntLook")}>
          {error}
        </Notice>
      )}
      {!sources && !error && (
        <div
          role="status"
          aria-label={t("connect.looking")}
          className="shimmer-container flex flex-col gap-3 rounded-xl border border-line p-4"
        >
          {[0, 1, 2].map((row) => (
            <div key={row} className="flex items-center gap-3">
              <Skeleton width={18} height={18} radius={5} />
              <div className="flex flex-1 flex-col gap-2">
                <Skeleton width={row ? 110 : 140} height={11} radius={6} />
                <Skeleton width={row ? 220 : 180} height={9} radius={5} />
              </div>
            </div>
          ))}
        </div>
      )}
      {sources && !unavailable && present.length === 0 && (
        <div data-empty className="flex flex-col gap-2.5">
          <Notice tone="warn" title={t("tools.import.none")}>
            {t("tools.import.noneText")}
          </Notice>
          {sources
            .filter((source) => source.error)
            .map((source) => (
              <p key={source.id} className="text-[12.5px] text-warn-text">
                {source.label}: {importWords(source.error ?? "")}
              </p>
            ))}
        </div>
      )}
      {picked && !unavailable && present.length > 0 && (
        <div className="scroll-thin max-h-[min(360px,calc(var(--screen-h)*0.45))] overflow-y-auto rounded-xl border border-line">
          {sources!.map((source) =>
            source.servers.length === 0 && !source.error ? null : (
              <section key={source.id} aria-label={source.label}>
                <h4 className="sticky top-0 z-[1] flex items-baseline gap-2 border-b border-line bg-fill-2 px-3.5 py-1.5 text-[12px] font-semibold">
                  {source.label}
                  <span className="font-mono text-[11.5px] font-normal text-text-subtle">{source.shown}</span>
                </h4>
                {source.error && (
                  <p className="px-3.5 py-2.5 text-[12.5px] text-warn-text">{importWords(source.error)}</p>
                )}
                <ul>
                  {source.servers.map((server) => (
                    <ServerRow
                      key={server.key}
                      server={server}
                      picked={picked.has(server.key)}
                      copying={copying.has(server.key)}
                      onPick={() => setPicked(toggled(picked, server.key))}
                      onCopy={() => setCopying(toggled(copying, server.key))}
                    />
                  ))}
                </ul>
              </section>
            ),
          )}
        </div>
      )}
      <AddFoot
        targets={targets}
        choice={choice}
        onChoice={setChoice}
        onClose={onClose}
        note={
          [...copying].some((key) => picked?.has(key))
            ? t("tools.import.keysCopied")
            : all.some((server) => picked?.has(server.key) && server.variables.some((variable) => variable.secret))
              ? t("tools.import.keysStay")
              : undefined
        }
        primary={{
          label: busy ? t("connect.importing") : t("tools.import.run", { count }),
          onClick: () => void run(),
          disabled: busy || count === 0 || Boolean(unavailable),
        }}
      />
    </div>
  );
}
