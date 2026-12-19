// The pieces the account screens are made of (board "39 · Account"): a field with a floating label, a check that pops in and a
// note that unfolds under it; the password field's eye; the strength bars and the three rule chips; the six boxes of a code;
// a banner; a button that sweeps while it works and says "Done!"; a command to copy. Styles: account.css. Every move is under
// `no-preference`; reduced motion draws the end state.
import {
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type HTMLAttributes,
  type KeyboardEvent,
  type ReactNode,
  type Ref,
} from "react";
import {
  CheckIcon,
  CircleAlertIcon,
  ClockIcon,
  CopyIcon,
  EyeIcon,
  EyeOffIcon,
  LockIcon,
  TriangleAlertIcon,
  WifiOffIcon,
  type IconComponent,
} from "../../../icons";
import { t } from "../../../lib/i18n";
import {
  BADGE_COLORS,
  digitsOf,
  rulesOf,
  strengthOf,
  NEW_PASSWORD_LENGTH,
  PASSPHRASE_LENGTH,
  type BadgeColor,
  type Strength,
} from "../../../lib/kinbot/account/accountModel";
import { botTokens } from "../../../lib/kinbot/botTokens";
import { Spinner } from "../../ui";

export type FieldState = "good" | "bad" | "warn" | null;

type FieldProps = {
  id: string;
  label: string;
  icon: IconComponent;
  value: string;
  onChange: (value: string) => void;
  type?: "text" | "email" | "password" | "tel";
  autoComplete?: string;
  name?: string;
  state?: FieldState;
  /** What unfolds under the field: the reason for a `bad` or `warn` state. */
  note?: string | null;
  inputMode?: "text" | "numeric" | "email";
  autoFocus?: boolean;
  disabled?: boolean;
  maxLength?: number;
  required?: boolean;
  /** At the end of the field, after the check: the eye. */
  trailing?: ReactNode;
  onFocus?: () => void;
  onBlur?: () => void;
  onKeyDown?: (event: KeyboardEvent<HTMLInputElement>) => void;
  inputRef?: Ref<HTMLInputElement>;
};

/** A field whose label floats up when there is something in it. The state draws its border; `good` pops a check in. */
export function AccountField({
  id,
  label,
  icon: Icon,
  value,
  onChange,
  type = "text",
  autoComplete,
  name,
  state = null,
  note,
  inputMode,
  autoFocus,
  disabled,
  maxLength,
  required,
  trailing,
  onFocus,
  onBlur,
  onKeyDown,
  inputRef,
}: FieldProps) {
  const noteId = `${id}-note`;
  return (
    <div className="acc-field" data-state={state ?? undefined} data-filled={value ? "" : undefined}>
      <div className="acc-in">
        <Icon size={17} aria-hidden="true" className="acc-in-icon" />
        <div className="acc-in-box">
          <input
            ref={inputRef}
            id={id}
            name={name ?? id}
            type={type}
            value={value}
            placeholder=" "
            autoComplete={autoComplete}
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            inputMode={inputMode}
            autoFocus={autoFocus}
            disabled={disabled}
            maxLength={maxLength}
            required={required}
            aria-invalid={state === "bad" || undefined}
            aria-describedby={note ? noteId : undefined}
            onChange={(event: ChangeEvent<HTMLInputElement>) => onChange(event.target.value)}
            onFocus={onFocus}
            onBlur={onBlur}
            onKeyDown={onKeyDown}
          />
          <label htmlFor={id}>{label}</label>
        </div>
        <span className="acc-ok" aria-hidden="true">
          <CheckIcon size={13} />
        </span>
        {state === "good" && <span className="sr-only">{t("account.field.ok")}</span>}
        {trailing}
      </div>
      <div className="acc-note" data-open={note ? "" : undefined} data-tone={state === "bad" ? "bad" : "warn"}>
        <div>
          <span id={noteId} role={note && state === "bad" ? "alert" : undefined}>
            {note}
          </span>
        </div>
      </div>
    </div>
  );
}

/** A password field with its eye. `onPeek` tells the page the password is shown, so Kinbot can wink. */
export function PasswordField({
  onPeek,
  ...props
}: Omit<FieldProps, "type" | "icon" | "trailing"> & { icon: IconComponent; onPeek?: (shown: boolean) => void }) {
  const [shown, setShown] = useState(false);
  return (
    <AccountField
      {...props}
      type={shown ? "text" : "password"}
      trailing={
        <button
          type="button"
          className="acc-eye"
          data-shown={shown || undefined}
          aria-pressed={shown}
          aria-label={shown ? t("account.password.hide") : t("account.password.show")}
          // The cursor stays in the field: Kinbot looks away or winks by where it is.
          onMouseDown={(event) => event.preventDefault()}
          onClick={(event) => {
            const input = event.currentTarget.closest(".acc-in")?.querySelector("input");
            if (event.detail > 0) input?.focus();
            // Showing the password makes it another kind of field, which would send the cursor to its start.
            const at = input?.selectionStart ?? null;
            if (input && at !== null) requestAnimationFrame(() => input.setSelectionRange(at, at));
            setShown(!shown);
            onPeek?.(!shown);
          }}
        >
          {shown ? <EyeIcon size={17} aria-hidden="true" /> : <EyeOffIcon size={17} aria-hidden="true" />}
        </button>
      }
    />
  );
}

const BAR_TONE = (strength: Strength) => (strength < 2 ? "bad" : strength < 3 ? "warn" : "good");

/** Four bars that fill one after another, and what they say. */
export function StrengthMeter({ password }: { password: string }) {
  const strength = strengthOf(password);
  const label = t(`account.strength.${strength}` as "account.strength.0");
  return (
    <div className="acc-meter" data-tone={BAR_TONE(strength)}>
      <div className="acc-bars" role="img" aria-label={`${t("account.strength.label")}: ${label}`}>
        {[0, 1, 2, 3].map((index) => (
          <i key={index} style={{ "--i": index } as React.CSSProperties} data-on={index < strength ? "" : undefined} />
        ))}
      </div>
      <em aria-live="polite">{strength === 0 ? "" : label}</em>
    </div>
  );
}

/** The rules a password meets, as three chips that turn on one by one. */
export function RuleChips({ password, repeat }: { password: string; repeat: string }) {
  const rules = rulesOf(password, repeat);
  const items: [boolean, string][] = [
    [rules.length, t("account.rule.length", { count: NEW_PASSWORD_LENGTH })],
    [rules.mix, t("account.rule.mix", { count: PASSPHRASE_LENGTH })],
    [rules.same, t("account.rule.same")],
  ];
  return (
    <ul className="acc-chips" aria-label={t("account.rule.aria")}>
      {items.map(([met, text]) => (
        <li key={text} data-on={met ? "" : undefined}>
          <CheckIcon size={11} aria-hidden="true" />
          <span>{text}</span>
          <span className="sr-only">{met ? t("account.rule.met") : t("account.rule.todo")}</span>
        </li>
      ))}
    </ul>
  );
}

/** The weak-password hint, which only teaches: it unfolds while the password is too short. */
export function WeakHint({ password }: { password: string }) {
  const open = password !== "" && password.length < NEW_PASSWORD_LENGTH;
  return (
    <div className="acc-note acc-hint" data-open={open ? "" : undefined} data-tone="hint">
      <div>
        <span>{t("account.hint.weak", { count: NEW_PASSWORD_LENGTH })}</span>
      </div>
    </div>
  );
}

const ALERT_ICON = { bad: CircleAlertIcon, warn: TriangleAlertIcon, wait: ClockIcon, offline: WifiOffIcon } as const;

/** A banner at the top of a card: what went wrong, or what to know. `bad` and `offline` interrupt a screen reader less than they look. */
export function Alert({
  tone,
  children,
  live = "polite",
}: {
  tone: keyof typeof ALERT_ICON | "good";
  children: ReactNode;
  live?: "polite" | "assertive" | "off";
}) {
  const Icon = tone === "good" ? CheckIcon : ALERT_ICON[tone];
  return (
    <div
      className="acc-alert"
      data-tone={tone}
      role={live === "assertive" ? "alert" : live === "polite" ? "status" : undefined}
    >
      <Icon size={15} aria-hidden="true" />
      <span>{children}</span>
    </div>
  );
}

/** The main button: it sweeps while it works, says "Done!" at the end and keeps its size throughout. */
export function GoButton({
  children,
  busy,
  done,
  disabled,
  arrow,
  type = "submit",
  onClick,
  tone,
  ...rest
}: {
  children: ReactNode;
  busy?: boolean;
  done?: boolean;
  disabled?: boolean;
  arrow?: ReactNode;
  type?: "submit" | "button";
  onClick?: () => void;
  tone?: "danger" | "quiet";
} & Omit<HTMLAttributes<HTMLButtonElement>, "onClick">) {
  return (
    <button
      {...rest}
      type={type}
      className="acc-go"
      data-busy={busy || undefined}
      data-done={done || undefined}
      data-tone={tone}
      disabled={disabled || busy || done}
      aria-busy={busy || undefined}
      onClick={onClick}
    >
      {busy && <Spinner size={14} />}
      <span key={String(children)} className="kin-swap">
        {children}
      </span>
      {done ? <CheckIcon size={16} aria-hidden="true" /> : !busy && arrow}
    </button>
  );
}

/** A link-like button of the card's last row: it underlines itself from the left when pointed at. */
export function TextButton({
  children,
  onClick,
  disabled,
  ...rest
}: { children: ReactNode; onClick: () => void; disabled?: boolean } & Omit<
  HTMLAttributes<HTMLButtonElement>,
  "onClick"
>) {
  return (
    <button {...rest} type="button" className="acc-link" onClick={onClick} disabled={disabled}>
      {children}
    </button>
  );
}

/** A command to run on the computer where Kinbot is, with its Copy button. */
export function CommandBox({ command, label }: { command: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(command);
      setCopied(true);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setCopied(false), 1800);
    } catch {
      /* the command is on screen to select: a blocked clipboard changes nothing else */
    }
  };
  return (
    <div className="acc-command">
      <code aria-label={label ?? t("account.command.label")}>{command}</code>
      <button type="button" onClick={() => void copy()} data-copied={copied || undefined}>
        {copied ? <CheckIcon size={13} aria-hidden="true" /> : <CopyIcon size={13} aria-hidden="true" />}
        <span key={copied ? "c" : "n"} className="kin-swap">
          {copied ? t("account.copied") : t("account.copy")}
        </span>
      </button>
      <span role="status" className="sr-only">
        {copied ? t("account.copied") : ""}
      </span>
    </div>
  );
}

/** Six boxes over one real input: typing, pasting and a phone's code suggestion all land in it, and the boxes just show it. */
export function CodeBoxes({
  value,
  onChange,
  onComplete,
  state,
  disabled,
  autoFocus = true,
  label,
}: {
  value: string;
  onChange: (value: string) => void;
  onComplete?: (code: string) => void;
  state?: "bad" | "ok" | null;
  disabled?: boolean;
  autoFocus?: boolean;
  label: string;
}) {
  const [focused, setFocused] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (autoFocus) input.current?.focus({ preventScroll: true });
  }, [autoFocus]);
  return (
    <div className="acc-code" data-state={state ?? undefined} data-focused={focused || undefined}>
      {Array.from({ length: 6 }, (_, index) => {
        const digit = value[index] ?? "";
        const next = index === value.length;
        return (
          <div
            key={index}
            className="acc-digit"
            aria-hidden="true"
            data-full={digit ? "" : undefined}
            data-next={focused && next ? "" : undefined}
            data-ok={state === "ok" ? "" : undefined}
            style={{ "--i": index } as React.CSSProperties}
          >
            {digit && <span key={digit}>{digit}</span>}
          </div>
        );
      })}
      <input
        ref={input}
        value={value}
        inputMode="numeric"
        autoComplete="one-time-code"
        name="one-time-code"
        pattern="[0-9]*"
        maxLength={12}
        disabled={disabled}
        aria-label={label}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onChange={(event) => {
          const next = digitsOf(event.target.value);
          onChange(next);
          if (next.length === 6) onComplete?.(next);
        }}
      />
    </div>
  );
}

/** The lock line under a form ("It stays on this server"). */
export function Stays({ children }: { children: ReactNode }) {
  return (
    <p className="acc-stays">
      <LockIcon size={13} aria-hidden="true" />
      {children}
    </p>
  );
}

/** The five colours of the badge, as a group of radio buttons the arrow keys walk through. */
export function ColorDots({ value, onChange }: { value: BadgeColor; onChange: (color: BadgeColor) => void }) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  return (
    <div className="acc-dots" role="radiogroup" aria-label={t("account.color.label")}>
      {BADGE_COLORS.map((color, index) => (
        <button
          key={color}
          ref={(node) => {
            refs.current[index] = node;
          }}
          type="button"
          role="radio"
          aria-checked={value === color}
          aria-label={t(`account.color.${color}` as "account.color.green")}
          tabIndex={value === color ? 0 : -1}
          style={botTokens(color)}
          onClick={() => onChange(color)}
          onKeyDown={(event) => {
            const step =
              event.key === "ArrowRight" || event.key === "ArrowDown"
                ? 1
                : event.key === "ArrowLeft" || event.key === "ArrowUp"
                  ? -1
                  : 0;
            if (!step) return;
            event.preventDefault();
            const next = (index + step + BADGE_COLORS.length) % BADGE_COLORS.length;
            onChange(BADGE_COLORS[next]!);
            refs.current[next]?.focus();
          }}
        />
      ))}
    </div>
  );
}
