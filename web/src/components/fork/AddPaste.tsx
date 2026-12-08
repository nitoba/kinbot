// fork: Paste JSON, in the add dialog (issue #82, part 2; `add-paste-json` in docs/design/connectors). The snippet a tool's README shows,
// in Claude Desktop's `mcpServers` format or another the tools use: it is read as it is typed, and under it Kinbot says what it
// understood, what it left out and why, and what is still missing (a README's "YOUR_API_KEY_HERE" is a blank to fill, never a value).
// A key that was pasted goes to T3's secret store with the server: pasting it is the person saying so.
import { clsx } from "clsx";
import { Check, KeyRound } from "lucide-react";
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
} from "../../../../shared/fork-mcp-import.mts";
import type { BotsChoice } from "../../lib/fork/connectorsAdd";
import { AddFoot, RunView, type PanelProps } from "./AddParts";
import { Notice } from "./ConnectorParts";
import { OAuthConnect } from "./OAuthConnect";
import { useAdder } from "./useAdder";

const MASK = "••••••••";

/** What a server is, in a few words: "URL · https://…", "Command · npx @brave/…". A key inside it is masked, never shown. */
function lineOf(server: ImportedServer): string {
  return `${server.transport === "http" ? "URL" : "Command"} · ${maskedSummary(server)}`;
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
      <p className="text-[13px] leading-5 text-text-subtle">
        Paste the snippet from a tool's README. Kinbot reads it and shows what it understood before saving.
      </p>
      <textarea
        aria-label="MCP servers JSON"
        value={source}
        onChange={(event) => setSource(event.target.value)}
        rows={8}
        spellCheck={false}
        autoCapitalize="off"
        placeholder={'{\n  "mcpServers": {\n    "github": { "url": "https://api.githubcopilot.com/mcp/" }\n  }\n}'}
        className={clsx(
          "settings-input scroll-thin w-full resize-y py-2.5 font-mono text-[12.5px] leading-[19px]",
          parsed && !parsed.ok && "border-danger-text!",
        )}
      />
      {parsed && !parsed.ok && (
        <Notice tone="bad" title="Kinbot couldn't read that">
          {parsed.error}
        </Notice>
      )}
      {parsed?.ok && (
        <div data-understood className="kin-swap flex flex-col gap-2.5">
          <p role="status" className="text-[12.5px] font-semibold text-success-text">
            Kinbot understood {entries.length === 1 ? "1 server" : `${entries.length} servers`}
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
                    <Check size={15} strokeWidth={2.6} />
                  </span>
                  <input
                    aria-label={`Name for ${server.original}`}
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
                  <span className="pl-[26px] text-[12px] text-danger-text">
                    Lowercase letters, digits, - and _, starting with a letter. {name} is used instead.
                  </span>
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
                            aria-label={`Value for ${variable.name} in ${name}`}
                            placeholder="needs a value"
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
                            <KeyRound size={11} aria-hidden="true" /> goes to T3's secret store
                          </span>
                        )}
                        {variable.reference && (
                          <span className="ml-auto text-text-subtle">
                            a variable of this computer: set it where Kinbot runs
                          </span>
                        )}
                      </div>
                    );
                  })}
                {server.warnings.map((warning) => (
                  <span key={warning} className="pl-[26px] text-[12px] text-warn-text">
                    {warning}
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
            <Notice
              tone="warn"
              title={parsed.skipped.length === 1 ? "1 entry left out" : `${parsed.skipped.length} entries left out`}
            >
              {parsed.skipped.map((entry) => `${entry.name}: ${entry.reason}`).join(" ")}
            </Notice>
          )}
        </div>
      )}
      <AddFoot
        targets={targets}
        choice={choice}
        onChoice={setChoice}
        onClose={onClose}
        note={
          blank && parsed?.ok
            ? "A blank is left out: the server is added without it and says what it lacks."
            : undefined
        }
        primary={{ label: count > 0 ? `Verify & add ${count}` : "Verify & add", onClick: add, disabled: count === 0 }}
      />
    </div>
  );
}
