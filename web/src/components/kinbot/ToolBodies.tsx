// What an opened tool call shows (issue #117, `Guide · Tool call`): a shell's command and its output (the last 12
// lines first), an edit's changed hunks, and a tool's arguments as pairs with a readable result. Every block reads in
// words and in mono, copies, and never makes the page scroll sideways: a long line scrolls inside its block.
import { clsx } from "clsx";
import { CheckIcon, ChevronsUpDownIcon, CopyIcon } from "../../icons";
import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { highlightCode, type CodeToken } from "../../lib/highlightCode";
import { fmt, t } from "../../lib/i18n";
import { copyText } from "../../lib/t3";
import { usePhone } from "../../lib/kinbot/usePhone";
import {
  byteSize,
  cutLines,
  editDiff,
  isBinary,
  languageOf,
  outputLines,
  readResult,
  SHOWN_DIFF_LINES,
  type Diff,
  type DiffLine,
} from "../../lib/kinbot/toolBody";
import type { WorkStep } from "../../lib/kinbot/workLog";
import { MaskedText } from "./SecretMark"; // (#67) a masked secret in a command or its output

/** "Copy" that says "Copied" for two seconds; it never moves the row it sits in (the label has a fixed slot). */
function CopyButton({ text, label = t("call.copy") }: { text: string; label?: string }) {
  const [state, setState] = useState<"idle" | "copied" | "error">("idle");
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const copy = () => {
    copyText(text)
      .then(
        () => setState("copied"),
        () => setState("error"),
      )
      .finally(() => {
        window.clearTimeout(timer.current);
        timer.current = window.setTimeout(() => setState("idle"), 2000);
      });
  };
  return (
    <button
      type="button"
      className="kin-call-action"
      onClick={copy}
      aria-label={state === "idle" ? label : `${label} (${t(state === "copied" ? "call.copied" : "call.copyFailed")})`}
    >
      {state === "copied" ? <CheckIcon size={13} aria-hidden="true" /> : <CopyIcon size={13} aria-hidden="true" />}
      <span>{state === "copied" ? t("call.copied") : state === "error" ? t("call.copyFailed") : label}</span>
    </button>
  );
}

function Section({ title, actions, children }: { title: ReactNode; actions?: ReactNode; children: ReactNode }) {
  return (
    <section className="kin-call-section">
      <div className="kin-call-head">
        <span className="kin-call-title">{title}</span>
        {actions && <span className="kin-call-actions">{actions}</span>}
      </div>
      {children}
    </section>
  );
}

function ShowAll({ all, onToggle, label }: { all: boolean; onToggle: () => void; label: string }) {
  return (
    <button type="button" className="kin-call-action" aria-pressed={all} onClick={onToggle}>
      <ChevronsUpDownIcon size={13} aria-hidden="true" />
      <span>{all ? t("call.showLess") : label}</span>
    </button>
  );
}

/** Lines of text in a mono block, arriving one after another (the first dozen; a long output does not wait on itself). */
function Lines({ lines, tone, animate }: { lines: readonly string[]; tone?: "danger"; animate: boolean }) {
  return (
    <pre className={clsx("kin-call-pre", tone === "danger" && "text-danger-text")} tabIndex={0}>
      <code>
        {lines.map((line, at) => (
          <span
            key={at}
            className="kin-call-line"
            data-cascade={animate && at < 12 ? "" : undefined}
            style={{ ["--kin-line-i" as string]: at } as CSSProperties}
          >
            {line ? <MaskedText text={line} /> : " "}
            {"\n"}
          </span>
        ))}
      </code>
    </pre>
  );
}

/** A shell's command and what it printed: the last 12 lines first, then "Show all". */
function ShellBody({ step }: { step: WorkStep }) {
  const body = step.body as Extract<WorkStep["body"], { type: "shell" }>;
  const [all, setAll] = useState(false);
  const binary = isBinary(body.output);
  const lines = useMemo(() => (binary ? [] : outputLines(body.output)), [body.output, binary]);
  const { shown, cut } = cutLines(lines, all, "end");
  const running = step.state === "running" || step.state === "waiting";
  return (
    <>
      {body.command && (
        <Section title={t("call.command")} actions={<CopyButton text={body.command} />}>
          <pre className="kin-call-pre kin-call-command" tabIndex={0}>
            <code>
              <span aria-hidden="true" className="kin-call-prompt">
                ${" "}
              </span>
              <MaskedText text={body.command} />
            </code>
          </pre>
        </Section>
      )}
      {step.state === "waiting" ? null : binary ? (
        <p className="kin-call-note">{t("call.binary", { size: byteSize(body.output) })}</p>
      ) : lines.length === 0 ? (
        <p className="kin-call-note">{t(running ? "call.noOutputYet" : "call.noOutput")}</p>
      ) : (
        <Section
          title={
            cut ? t("call.outputLast", { shown: shown.length, total: fmt.number(lines.length) }) : t("call.output")
          }
          actions={
            <>
              {lines.length > 12 && (
                <ShowAll all={all} onToggle={() => setAll((value) => !value)} label={t("call.showAll")} />
              )}
              <CopyButton text={lines.join("\n")} />
            </>
          }
        >
          <Lines lines={shown} animate={!all} />
        </Section>
      )}
    </>
  );
}

// ---------- the diff ----------

function splitTokens(tokens: CodeToken[]): CodeToken[][] {
  const lines: CodeToken[][] = [[]];
  for (const token of tokens) {
    const parts = token.text.split("\n");
    parts.forEach((part, at) => {
      if (at > 0) lines.push([]);
      if (part) lines.at(-1)!.push({ ...token, text: part });
    });
  }
  return lines;
}

/** Colours for a block of code: plain at first, with the highlighter's tokens when they arrive (they never block reading). */
function useColours(source: string, language: string) {
  const [found, setFound] = useState<{ source: string; language: string; lines: CodeToken[][] } | null>(null);
  useEffect(() => {
    if (!source || !language) return;
    const controller = new AbortController();
    highlightCode(source, language, controller.signal)
      .then((tokens) => {
        if (!controller.signal.aborted && tokens) setFound({ source, language, lines: splitTokens(tokens) });
      })
      .catch(() => {});
    return () => controller.abort();
  }, [source, language]);
  return found && found.source === source && found.language === language ? found.lines : null;
}

const MARK = { add: "+", del: "−", ctx: " ", gap: "" } as const;

/** The lines of a diff to draw: all, or the first hunks up to `SHOWN_DIFF_LINES` changed lines. */
function limitDiff(diff: Diff, all: boolean): DiffLine[] {
  if (all || diff.added + diff.removed <= SHOWN_DIFF_LINES) return diff.lines;
  const out: DiffLine[] = [];
  let changed = 0;
  for (const line of diff.lines) {
    if (changed >= SHOWN_DIFF_LINES && (line.type === "add" || line.type === "del")) break;
    out.push(line);
    if (line.type === "add" || line.type === "del") changed++;
  }
  return out;
}

/** The place of each diff line among the lines of code (a gap is none): the highlighter's tokens are by that place. */
function codeIndexes(lines: DiffLine[]): number[] {
  let next = 0;
  return lines.map((line) => (line.type === "gap" ? -1 : next++));
}

function DiffBlock({ lines, fileName }: { lines: DiffLine[]; fileName: string }) {
  const code = lines.filter((line) => line.type !== "gap");
  const coloured = useColours(code.map((line) => line.text).join("\n"), languageOf(fileName));
  const width = Math.max(2, ...code.map((line) => String(line.next ?? line.old ?? "").length));
  const codeAt = codeIndexes(lines);
  return (
    <div
      className="kin-diff"
      role="group"
      aria-label={t("call.changes", { file: fileName || t("call.theFile") })}
      tabIndex={0}
      style={{ ["--kin-gutter" as string]: `${width}ch` } as CSSProperties}
    >
      {lines.map((line, index) => {
        if (line.type === "gap")
          return (
            <div key={index} className="kin-diff-gap" aria-hidden="true">
              ⋯
            </div>
          );
        const tokens = coloured?.[codeAt[index]!];
        return (
          <div
            key={index}
            className="kin-diff-line"
            data-type={line.type}
            data-cascade={index < 12 ? "" : undefined}
            style={{ ["--kin-line-i" as string]: index } as CSSProperties}
          >
            <span className="kin-diff-mark" aria-hidden="true">
              {MARK[line.type]}
            </span>
            <span className="kin-diff-no" aria-hidden="true">
              {line.next ?? line.old ?? ""}
            </span>
            <span className="kin-diff-code">
              <span className="sr-only">
                {line.type === "add" ? `${t("call.added")} ` : line.type === "del" ? `${t("call.removed")} ` : ""}
              </span>
              {tokens?.length
                ? tokens.map((token, k) => (
                    <span
                      key={k}
                      className="code-token"
                      style={
                        {
                          ["--code-light" as string]: token.light,
                          ["--code-dark" as string]: token.dark,
                        } as CSSProperties
                      }
                    >
                      {token.text}
                    </span>
                  ))
                : line.text || " "}
            </span>
          </div>
        );
      })}
    </div>
  );
}

/** An edit: the changed hunks with line numbers and a +/− margin; a huge diff shows its first hunks and "Show all N lines". */
function EditBody({ step }: { step: WorkStep }) {
  const body = step.body as Extract<WorkStep["body"], { type: "edit" }>;
  const phone = usePhone();
  const [all, setAll] = useState(false);
  const diff = useMemo(() => editDiff(body), [body]);
  const total = diff ? diff.added + diff.removed : 0;
  // On a phone only the changed lines: the context would push the change off a narrow screen.
  const shown = diff ? limitDiff(diff, all).filter((line) => !phone || line.type === "add" || line.type === "del") : [];
  const rawText = !diff ? body.diff || body.newStr : "";
  return (
    <>
      {body.fileName && (
        <Section
          title={<span className="kin-call-path">{body.fileName}</span>}
          actions={<CopyButton text={body.fileName} label={t("call.copyPath")} />}
        >
          {diff ? (
            <>
              <DiffBlock lines={shown} fileName={body.fileName} />
              {total > SHOWN_DIFF_LINES && (
                <button
                  type="button"
                  className="kin-call-more-lines"
                  onClick={() => setAll((value) => !value)}
                  aria-pressed={all}
                >
                  {all ? t("call.showLess") : t("call.showLines", { total: fmt.number(total) })}
                </button>
              )}
            </>
          ) : rawText ? (
            <TextResult lines={outputLines(rawText)} />
          ) : (
            <p className="kin-call-note">{t("call.noChanges")}</p>
          )}
        </Section>
      )}
    </>
  );
}

// ---------- a tool's arguments and result ----------

/** A result as text: the first 12 lines, "Show all", copy. */
function TextResult({ lines }: { lines: readonly string[] }) {
  const [all, setAll] = useState(false);
  const { shown, cut } = cutLines(lines, all, "start");
  return (
    <>
      <Lines lines={shown} animate={!all} />
      {(cut || all) && (
        <span className="kin-call-actions kin-call-below">
          <ShowAll
            all={all}
            onToggle={() => setAll((value) => !value)}
            label={t("call.showLines", { total: fmt.number(lines.length) })}
          />
          <CopyButton text={lines.join("\n")} />
        </span>
      )}
    </>
  );
}

function FieldsBody({ step }: { step: WorkStep }) {
  const body = step.body as Extract<WorkStep["body"], { type: "fields" }>;
  const result = useMemo(() => readResult(body.result), [body.result]);
  const errorLines = outputLines(body.error);
  const asked = step.kind === "read" || step.kind === "fetch" || step.kind === "search" || step.kind === "web";
  return (
    <>
      {body.args.length > 0 && (
        <Section title={t(asked ? "call.input" : "call.asked")}>
          <dl className="kin-kv">
            {body.args.map(([key, value]) => (
              <div key={key} className="kin-kv-row">
                <dt>{key}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
        </Section>
      )}
      {errorLines.length > 0 && (
        <Section title={t("call.error")} actions={<CopyButton text={errorLines.join("\n")} />}>
          <Lines lines={errorLines} tone="danger" animate />
        </Section>
      )}
      {result && errorLines.length === 0 && (
        <Section
          title={result.kind === "table" ? t("call.gotRows", { count: result.total }) : t("call.got")}
          actions={
            result.kind === "table" ? (
              <CopyButton text={[result.columns, ...result.rows].map((row) => row.join("\t")).join("\n")} />
            ) : undefined
          }
        >
          {result.kind === "table" ? (
            <div className="kin-table" role="group" aria-label={t("call.rows")} tabIndex={0}>
              <table>
                <thead>
                  <tr>
                    {result.columns.map((column) => (
                      <th key={column}>{column}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {result.rows.map((row, at) => (
                    <tr key={at}>
                      {row.map((value, k) => (
                        <td key={k} data-number={/^-?\d+(\.\d+)?$/.test(value) ? "" : undefined}>
                          {value}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <TextResult lines={result.lines} />
          )}
        </Section>
      )}
      {body.args.length === 0 && !result && errorLines.length === 0 && (
        <p className="kin-call-note">{t("call.nothing")}</p>
      )}
    </>
  );
}

/** The opened body of one call, by what it is. */
export function CallBody({ step }: { step: WorkStep }) {
  const body = step.body;
  if (!body) return null;
  return (
    <div className="kin-call-content">
      {body.type === "shell" ? (
        <ShellBody step={step} />
      ) : body.type === "edit" ? (
        <EditBody step={step} />
      ) : (
        <FieldsBody step={step} />
      )}
    </div>
  );
}

/** Whether a call has anything to open: a command, a diff, arguments, a result or an error. */
export function hasBody(step: WorkStep): boolean {
  const body = step.body;
  if (!body) return false;
  if (body.type === "shell") return !!(body.command || body.output);
  if (body.type === "edit") return !!(body.fileName || body.diff || body.newStr);
  return (
    body.args.length > 0 || (body.result !== undefined && body.result !== null && body.result !== "") || !!body.error
  );
}
