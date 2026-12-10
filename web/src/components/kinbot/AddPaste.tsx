// Paste JSON, in the add dialog (issue #82, part 2; `add-paste-json` in docs/design/connectors). The snippet a tool's README shows,
// in Claude Desktop's `mcpServers` format or another the tools use: it is read as it is typed, and under it Kinbot says what it
// understood, what it left out and why, and what is still missing (a README's "YOUR_API_KEY_HERE" is a blank to fill, never a value).
// A key that was pasted goes to T3's secret store with the server: pasting it is the person saying so.
import { clsx } from "clsx";
import { t } from "../../lib/i18n";
import { importWords } from "../../lib/kinbot/importWords";
import { CheckIcon, KeyRoundIcon } from "../../icons";
import { useMemo, useState } from "react";
import {
  freeName,
  isForbidden,
  leftOut,
  maskedSummary,
  own,
  parsePaste,
  toInput,
  type ImportedServer,
} from "../../../../shared/mcp-import.mts";
import type { BotsChoice } from "../../lib/kinbot/connectorsAdd";
import { AddFoot, RunView, type PanelProps } from "./AddParts";
import { Notice } from "./ConnectorParts";
import { OAuthConnect } from "./OAuthConnect";
import { useAdder } from "./useAdder";

const MASK = "••••••••";

/** What a server is, in a few words: "URL · https://…", "Command · npx @brave/…". A key inside it is masked, never shown. */
function lineOf(server: ImportedServer): string {
  return `${t(server.transport === "http" ? "tools.url" : "tools.command")} · ${maskedSummary(server)}`;
}

export function PastePanel({ taken, targets, environmentId, onClose, onAdded }: PanelProps) {
  const [source, setSource] = useState("");
  const [names, setNames] = useState<Record<string, string>>({});
  const [typed, setTyped] = useState<Record<string, Record<string, string>>>({});
  const [choice, setChoice] = useState<BotsChoice>({ mode: "all" });
  // Servers added by their own Connect: they are in, so the main button leaves them out and their names stay as they were.
  const [placed, setPlaced] = useState<ReadonlySet<string>>(new Set());
  const adder = useAdder({ environmentId, targets, onAdded });
  const parsed = useMemo(() => (source.trim() ? parsePaste(source) : null), [source]);

  // Each server's final name: what the person typed, else its own, never one that is taken or used twice here.
  const entries = useMemo(() => {
    if (!parsed?.ok) return [];
    const used = new Set([...taken].filter((name) => !placed.has(name)));
    return parsed.servers.map((server) => {
      const wanted = own(names, server.name)?.trim();
      const name = freeName(wanted && /^[a-z][a-z0-9_-]{0,47}$/.test(wanted) ? wanted : server.name, used);
      used.add(name);
      return { server, name, bad: wanted !== undefined && wanted !== "" && !/^[a-z][a-z0-9_-]{0,47}$/.test(wanted) };
    });
  }, [parsed, names, taken, placed]);

  const add = () => {
    if (!parsed?.ok) return;
    void adder.run(
      entries
        .filter(({ name }) => !placed.has(name))
        .map(({ server, name }) => ({
          name,
          input: toInput(server, { secrets: "copy", overrides: own(typed, server.name) ?? {} }),
        })),
      choice,
    );
  };

  if (adder.state.kind !== "idle")
    return (
      <RunView state={adder.state} choice={choice} onBack={adder.cancel} onDone={onClose} onForce={adder.forceAll} />
    );

  const count = entries.filter(({ name }) => !placed.has(name)).length;
  const blank = entries.some(({ server }) => leftOut(server, "copy", own(typed, server.name) ?? {}).length > 0);
  return (
    <div data-panel="paste" className="flex min-h-0 flex-col gap-3">
      <p className="text-[13px] leading-5 text-text-subtle">{t("tools.paste.lead")}</p>
      <textarea
        aria-label={t("tools.paste.field")}
        value={source}
        onChange={(event) => setSource(event.target.value)}
        rows={8}
        spellCheck={false}
        autoCapitalize="off"
        placeholder={'{\n  "mcpServers": {\n    "github": { "url": "https://api.githubcopilot.com/mcp/" }\n  }\n}'}
        className={clsx(
          "settings-input scroll-thin w-full resize-y py-2.5 font-mono text-[12.5px] leading-[19px]",
          parsed && !parsed.ok && "border-danger-text!", // i18n-ok
        )}
      />
      {parsed && !parsed.ok && (
        <Notice tone="bad" title={t("tools.paste.unreadable")}>
          {importWords(parsed.error)}
        </Notice>
      )}
      {parsed?.ok && (
        <div data-understood className="kin-swap flex flex-col gap-2.5">
          <p role="status" className="text-[12.5px] font-semibold text-success-text">
            {t("tools.paste.understood", { count: entries.length })}
          </p>
          <ul className="overflow-hidden rounded-xl border border-line">
            {entries.map(({ server, name, bad }) => (
              <li
                key={server.name}
                data-pasted={name}
                className="flex flex-col gap-1.5 border-b border-line bg-fill-1 px-3.5 py-3 last:border-b-0"
              >
                <div className="flex items-center gap-2.5">
                  <span aria-hidden="true" className="text-success-text">
                    <CheckIcon size={15} />
                  </span>
                  <input
                    aria-label={t("tools.paste.nameFor", { name: server.original })}
                    value={own(names, server.name) ?? name}
                    onChange={(event) => setNames({ ...names, [server.name]: event.target.value })}
                    spellCheck={false}
                    className={clsx(
                      "min-w-0 flex-1 bg-transparent text-[13.5px] font-semibold outline-none",
                      bad && "text-danger-text",
                    )}
                  />
                </div>
                <span className="pl-[26px] font-mono text-[12px] break-all text-text-subtle">{lineOf(server)}</span>
                {bad && (
                  <span className="pl-[26px] text-[12px] text-danger-text">{t("tools.paste.badName", { name })}</span>
                )}
                {server.variables
                  .filter((variable) => !isForbidden(variable.name))
                  .map((variable) => {
                    const value = own(own(typed, server.name), variable.name);
                    return (
                      <div key={variable.name} className="flex flex-wrap items-center gap-2 pl-[26px] text-[12px]">
                        <span className="font-mono text-text-subtle">{variable.name}</span>
                        {variable.missing && value === undefined ? (
                          <input
                            type={/key|token|secret|pass/i.test(variable.name) ? "password" : "text"}
                            aria-label={t("tools.paste.valueFor", { variable: variable.name, name })}
                            placeholder={t("tools.paste.needsValue")}
                            autoComplete="off"
                            spellCheck={false}
                            onChange={(event) =>
                              setTyped({
                                ...typed,
                                [server.name]: { ...typed[server.name], [variable.name]: event.target.value },
                              })
                            }
                            className="settings-input h-8 w-44 font-mono text-[12px]"
                          />
                        ) : (
                          <span className="font-mono text-text-subtle">
                            {variable.secret || (value !== undefined && /key|token|secret|pass/i.test(variable.name))
                              ? MASK
                              : variable.reference
                                ? variable.value
                                : (value ?? variable.value)}
                          </span>
                        )}
                        {variable.secret && !variable.missing && (
                          <span className="ml-auto inline-flex items-center gap-1 text-text-subtle">
                            <KeyRoundIcon size={11} aria-hidden="true" /> {t("tools.paste.toStore")}
                          </span>
                        )}
                        {variable.reference && (
                          <span className="ml-auto text-text-subtle">{t("tools.paste.reference")}</span>
                        )}
                      </div>
                    );
                  })}
                {server.warnings.map((warning) => (
                  <span key={warning} className="pl-[26px] text-[12px] text-warn-text">
                    {importWords(warning)}
                  </span>
                ))}
                {server.transport === "http" && server.url && (
                  <div className="pl-[26px]">
                    <OAuthConnect
                      address={server.url}
                      name={name}
                      build={(client) => ({
                        ...toInput(server, { secrets: "copy", overrides: own(typed, server.name) ?? {} }),
                        ...(client
                          ? {
                              oauth: {
                                clientId: client.clientId,
                                ...(client.clientSecret ? { clientSecret: { secret: client.clientSecret } } : {}),
                              },
                            }
                          : {}),
                      })}
                      choice={choice}
                      targets={targets}
                      environmentId={environmentId}
                      onAdded={(added) => {
                        setPlaced(new Set([...placed, ...added]));
                        onAdded(added);
                      }}
                      onDone={() => {}}
                    />
                  </div>
                )}
              </li>
            ))}
          </ul>
          {parsed.skipped.length > 0 && (
            <Notice tone="warn" title={t("tools.paste.skipped", { count: parsed.skipped.length })}>
              {parsed.skipped.map((entry) => `${entry.name}: ${importWords(entry.reason)}`).join(" ")}
            </Notice>
          )}
        </div>
      )}
      <AddFoot
        targets={targets}
        choice={choice}
        onChoice={setChoice}
        onClose={onClose}
        note={blank && parsed?.ok ? t("tools.paste.blank") : undefined}
        primary={{
          label: count > 0 ? t("tools.paste.addCount", { count }) : t("tools.paste.add"),
          onClick: add,
          disabled: count === 0,
        }}
      />
    </div>
  );
}
