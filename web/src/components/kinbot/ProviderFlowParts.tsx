// The pieces the provider flow is drawn with (ProviderFlow.tsx picks one per step): the link as a button that opens
// a new tab, the device code with its copy button, the field for a code the CLI asks to be pasted, a box for a terminal's
// output, a form for credentials, the install's progress and the end states. Controls are the app's own (Pill, the
// settings input); every state change cross-fades (`kin-swap`) and the ✓ pops (`kin-count`), all off under reduced motion.
import { t } from "../../lib/i18n";
import { clsx } from "clsx";
import { CheckIcon, CircleAlertIcon, CopyIcon, ExternalLinkIcon } from "../../icons";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { safeUrl } from "../../lib/kinbot/providersModel";
import { Pill } from "../ui";
import { ShimmerText, Spinner } from "./Shimmer";

/** A phone's buttons are 44 px tall (DESIGN.md "Restrições"). */
const BUTTON = "max-md:h-11 max-md:px-4";
const INPUT =
  "h-10 w-full min-w-0 rounded-xl border border-line bg-card px-3 text-[16px] outline-none placeholder:text-faint focus:border-fg/40 md:text-[14px] max-md:h-11 disabled:opacity-50";

const hostOf = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return "";
  }
};

/** "Copy" that says "Copied" for a moment. Falls back to nothing when the browser won't let a page write the clipboard. */
export function CopyButton({
  text,
  label = t("provider.flow.copy"),
  className,
}: {
  text: string;
  label?: string;
  className?: string;
}) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      return;
    }
    setCopied(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), 1600);
  };
  return (
    <Pill variant="soft" className={clsx(BUTTON, className)} onClick={() => void copy()}>
      {copied ? <CheckIcon size={14} className="kin-count" /> : <CopyIcon size={14} />}
      <span key={copied ? "copied" : "copy"} className="kin-swap">
        {copied ? t("provider.flow.copied") : label}
      </span>
    </Pill>
  );
}

/** A real link that looks like the primary button: it opens the page in a new tab and leaves this one where it is. */
export function OpenLink({ url, children }: { url: string; children: ReactNode }) {
  const href = safeUrl(url);
  if (!href) return null;
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      data-pill="primary"
      className={clsx(
        "inline-flex h-9 items-center justify-center gap-1.5 rounded-lg bg-pill px-4 text-[13px] font-medium text-pill-fg hover:opacity-90",
        BUTTON,
      )}
    >
      {children}
      <ExternalLinkIcon size={14} aria-hidden="true" />
    </a>
  );
}

/** Wait line: a spinner and a shimmering sentence. A live region, so a screen reader hears the step change. */
export function Waiting({ children }: { children: ReactNode }) {
  return (
    <p role="status" className="flex items-center gap-2 text-[13px] text-text-subtle">
      <Spinner size={13} />
      <ShimmerText>{children}</ShimmerText>
    </p>
  );
}

export function Problem({ children }: { children: ReactNode }) {
  return (
    <p
      role="alert"
      className="kin-swap flex items-start gap-2 rounded-xl bg-danger-bg px-3 py-2.5 text-[13px] break-words text-danger-text"
    >
      <CircleAlertIcon size={15} className="mt-0.5 shrink-0" aria-hidden="true" />
      <span className="min-w-0">{children}</span>
    </p>
  );
}

export function LinkStep({
  url,
  acceptsCode,
  consent,
  message,
  name,
  busy,
  onCode,
  onAnswer,
}: {
  url: string;
  acceptsCode: boolean;
  consent: boolean;
  message: string | null;
  name: string;
  busy: boolean;
  onCode: (code: string) => void;
  onAnswer: (action: "accept" | "decline") => void;
}) {
  if (consent) {
    return (
      <div className="flex flex-col gap-3">
        <p className="text-[13.5px] leading-relaxed">{t("provider.flow.asks", { name })}</p>
        <div className="flex flex-wrap gap-2">
          <Pill className={BUTTON} loading={busy} onClick={() => onAnswer("accept")}>
            {t("provider.flow.continue")}
          </Pill>
          <Pill variant="soft" className={BUTTON} disabled={busy} onClick={() => onAnswer("decline")}>
            {t("provider.flow.notNow")}
          </Pill>
        </div>
      </div>
    );
  }
  const host = hostOf(url);
  return (
    <div className="flex flex-col gap-4">
      <ol className="flex flex-col gap-3.5 text-[13.5px]">
        <li className="flex flex-col items-start gap-2">
          <span>
            <b className="font-medium">1.</b> {t("provider.flow.step1", { name })}
          </span>
          <span className="flex flex-wrap items-center gap-2">
            <OpenLink url={url}>{t("provider.flow.openPage")}</OpenLink>
            <CopyButton text={url} label={t("provider.flow.copyLink")} />
          </span>
          {host && <span className="font-mono text-[12px] text-text-subtle">{host}</span>}
        </li>
        {acceptsCode && (
          <li className="flex flex-col gap-2">
            <span>
              <b className="font-medium">2.</b> {t("provider.flow.step2")}
            </span>
            <CodeField busy={busy} onSubmit={onCode} />
          </li>
        )}
      </ol>
      {message && <Problem>{message}</Problem>}
      {!acceptsCode && <Waiting>{t("provider.flow.waiting")}</Waiting>}
    </div>
  );
}

/** The code the CLI asks to have pasted. Enter sends it; a wrong one comes back as the task's message. */
function CodeField({ busy, onSubmit }: { busy: boolean; onSubmit: (code: string) => void }) {
  const [code, setCode] = useState("");
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (code.trim() && !busy) onSubmit(code.trim());
  };
  return (
    <form onSubmit={submit} className="flex flex-wrap items-center gap-2">
      <input
        aria-label={t("provider.flow.codeLabel")}
        value={code}
        onChange={(event) => setCode(event.target.value)}
        disabled={busy}
        placeholder={t("provider.flow.codePlaceholder")}
        autoComplete="off"
        autoCapitalize="off"
        autoCorrect="off"
        spellCheck={false}
        className={clsx(INPUT, "min-w-[12rem] flex-1 font-mono")}
      />
      <Pill type="submit" className={BUTTON} loading={busy} disabled={!code.trim()}>
        {t("provider.flow.continue")}
      </Pill>
    </form>
  );
}

export function DeviceStep({ url, userCode }: { url: string; userCode: string }) {
  const host = hostOf(url);
  return (
    <div className="flex flex-col gap-4">
      <p className="text-[13.5px]">
        <b className="font-medium">1.</b> {t("provider.flow.openAndCode", { host: host ? ` ${host}` : "" })}
      </p>
      <div className="flex flex-wrap items-center gap-2.5">
        <span
          aria-label={t("provider.flow.codeLabel", { code: userCode })}
          className="kin-swap rounded-xl bg-fill-1 px-4 py-2.5 font-mono text-[22px] font-semibold tracking-[0.18em] select-all"
        >
          {userCode}
        </span>
        <CopyButton text={userCode} label={t("provider.flow.copyCode")} />
      </div>
      <div>
        <OpenLink url={url}>{t("provider.flow.openThePage")}</OpenLink>
      </div>
      <Waiting>{t("provider.flow.waiting")}</Waiting>
    </div>
  );
}

export function TerminalStep({ output }: { output: string }) {
  return (
    <div className="flex flex-col gap-3">
      <pre
        // New lines arrive at the bottom, so the box stays on them.
        ref={(box) => {
          if (box) box.scrollTop = box.scrollHeight;
        }}
        tabIndex={0}
        aria-label={t("provider.flow.outputLabel")}
        className="max-h-56 overflow-auto rounded-xl bg-fill-1 p-3 font-mono text-[12px] leading-relaxed break-words whitespace-pre-wrap"
      >
        {output.trim() || t("provider.flow.starting2")}
      </pre>
      <Waiting>{t("provider.flow.followSteps")}</Waiting>
    </div>
  );
}

export function CredentialsStep({
  fields,
  message,
  busy,
  onSubmit,
}: {
  fields: { name: string; label: string; secret: boolean }[];
  message: string | null;
  busy: boolean;
  onSubmit: (values: Record<string, string>) => void;
}) {
  const [values, setValues] = useState<Record<string, string>>({});
  const filled = fields.every((field) => (values[field.name] ?? "").trim() !== "");
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (filled && !busy) onSubmit(values);
  };
  return (
    <form onSubmit={submit} className="flex flex-col gap-3">
      {fields.map((field) => (
        <label key={field.name} className="flex flex-col gap-1.5 text-[12.5px] text-muted">
          {field.label}
          <input
            type={field.secret ? "password" : "text"}
            value={values[field.name] ?? ""}
            onChange={(event) => setValues({ ...values, [field.name]: event.target.value })}
            disabled={busy}
            // A key pasted here is not a login for the page: no password manager offers to save it or fills it.
            autoComplete={field.secret ? "new-password" : "off"}
            spellCheck={false}
            className={INPUT}
          />
        </label>
      ))}
      {message && <Problem>{message}</Problem>}
      <div>
        <Pill type="submit" className={BUTTON} loading={busy} disabled={!filled}>
          {t("provider.flow.signInButton")}
        </Pill>
      </div>
    </form>
  );
}

/** An install's progress: a bar that fills as bytes arrive, or a sweep when the size isn't known. */
export function InstallStep({ label, percent }: { label: string; percent: number | null }) {
  return (
    <div className="flex flex-col gap-3">
      <p role="status" className="flex items-center justify-between gap-3 text-[13.5px]">
        <span key={label} className="kin-swap flex items-center gap-2">
          <Spinner size={13} />
          <ShimmerText>{label}</ShimmerText>
        </span>
        {percent !== null && <span className="font-mono text-[12px] text-text-subtle">{percent}%</span>}
      </p>
      <div
        role="progressbar"
        aria-label={t("provider.flow.installingLabel")}
        aria-valuemin={0}
        aria-valuemax={100}
        {...(percent !== null ? { "aria-valuenow": percent } : {})}
        className="h-1.5 overflow-hidden rounded-full bg-fill-2"
      >
        <div
          className={clsx(
            "h-full rounded-full bg-fg/70 transition-[width] duration-300 ease-out",
            percent === null && "w-1/3 animate-pulse",
          )}
          style={percent !== null ? { width: `${percent}%` } : undefined}
        />
      </div>
    </div>
  );
}

export function Success({ title, detail }: { title: string; detail?: string | null }) {
  return (
    <div className="flex items-center gap-3">
      <span className="kin-count grid size-10 shrink-0 place-items-center rounded-full bg-success-bg text-success-text">
        <CheckIcon size={20} aria-hidden="true" />
      </span>
      <div role="status" className="min-w-0">
        <div className="text-[14px] font-medium">{title}</div>
        {detail && <div className="truncate text-[12.5px] text-text-subtle">{detail}</div>}
      </div>
    </div>
  );
}
