// Two-step verification, in Settings › Your account (board "39 · Duas etapas"): turn on in three steps (read the code with an
// authenticator app, type the code it shows, keep the backup codes, which are shown once), manage (new backup codes, turn
// off) and turn off. It always asks for the password first; the code in text is for whoever is on the very phone.
import { useEffect, useMemo, useState } from "react";
import { renderSVG } from "uqr";
import { ClipboardCopyIcon, CopyIcon, DownloadIcon, KeyRoundIcon } from "../../../icons";
import type { TwoStepsSetup } from "../../../../../shared/account.mts";
import { t } from "../../../lib/i18n";
import { AccountError, accountApi } from "../../../lib/kinbot/account/accountApi";
import { errorText } from "../../../lib/kinbot/account/accountModel";
import { loadDetails, useAccount } from "../../../lib/kinbot/account/accountStore";
import { toast } from "../../../store";
import { Checkbox } from "../Checkbox";
import { Alert, CodeBoxes, GoButton, PasswordField } from "./AccountFields";
import { AccountDialog } from "./AccountDialogs";

const Cancel = ({ onClose, label }: { onClose: () => void; label: string }) => (
  <button type="button" className="acc-ghost" onClick={onClose}>
    {label}
  </button>
);

/** A backup code or a key in blocks that are easy to read out, such as "7K2M-9Q4X". */
const spaced = (secret: string) => secret.replace(/(.{4})/g, "$1 ").trim();

type Phase = "password" | "scan" | "confirm" | "codes";
const NUMBER: Record<Phase, number> = { password: 1, scan: 1, confirm: 2, codes: 3 };

/** Turn the two steps on. Closing before the third step leaves them off (nothing is on until the code is confirmed). */
export function TurnOnTwoSteps({ onClose }: { onClose: () => void }) {
  const [phase, setPhase] = useState<Phase>("password");
  const [password, setPassword] = useState("");
  const [setup, setSetup] = useState<TwoStepsSetup | null>(null);
  const [code, setCode] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [wrongCode, setWrongCode] = useState(false);

  const svg = useMemo(() => (setup ? renderSVG(setup.uri, { border: 2 }) : ""), [setup]);
  const fail = (cause: unknown) => setError(errorText(cause));

  const begin = async () => {
    if (!password || busy) return;
    setBusy(true);
    setError(null);
    try {
      setSetup(await accountApi.twoStepsBegin(password));
      setPhase("scan");
    } catch (cause) {
      fail(cause);
    } finally {
      setBusy(false);
    }
  };

  const confirm = async (typed = code) => {
    if (typed.length !== 6 || busy) return;
    setBusy(true);
    setError(null);
    setWrongCode(false);
    try {
      await accountApi.twoStepsConfirm(typed);
      setPhase("codes");
    } catch (cause) {
      if (cause instanceof AccountError && cause.code === "wrong") {
        setWrongCode(true);
        setError(t("account.code.wrong"));
        window.setTimeout(() => setCode(""), 450);
      } else fail(cause);
    } finally {
      setBusy(false);
    }
  };

  const finish = () => {
    void loadDetails().catch(() => {});
    toast(t("account.two.on"));
    onClose();
  };

  const eyebrow = phase === "password" ? null : t("account.two.step", { at: NUMBER[phase] });

  if (phase === "password")
    return (
      <AccountDialog
        title={t("account.two.password.title")}
        sub={t("account.two.password.sub")}
        onClose={onClose}
        onSubmit={() => void begin()}
        actions={
          <>
            <Cancel onClose={onClose} label={t("account.cancel")} />
            <GoButton busy={busy} disabled={!password}>
              {t("account.continue")}
            </GoButton>
          </>
        }
      >
        <PasswordField
          id="acc-two-password"
          label={t("account.field.yourPassword")}
          icon={KeyRoundIcon}
          autoComplete="current-password"
          name="password"
          autoFocus
          value={password}
          onChange={(value) => {
            setPassword(value);
            setError(null);
          }}
          state={error ? "bad" : null}
          note={error}
        />
      </AccountDialog>
    );

  if (phase === "scan" && setup)
    return (
      <AccountDialog
        title={t("account.two.intro.title")}
        sub={t("account.two.intro.sub")}
        eyebrow={eyebrow}
        onClose={onClose}
        actions={
          <>
            <Cancel onClose={onClose} label={t("account.cancel")} />
            <GoButton type="button" onClick={() => setPhase("confirm")}>
              {t("account.two.next")}
            </GoButton>
          </>
        }
      >
        <div className="acc-qr" role="img" aria-label={t("account.two.qr")} dangerouslySetInnerHTML={{ __html: svg }} />
        <button
          type="button"
          className="acc-link acc-center"
          aria-expanded={showKey}
          onClick={() => setShowKey(!showKey)}
        >
          {t("account.two.cantRead")}
        </button>
        <div className="acc-fold" data-open={showKey || undefined}>
          <div>
            <div className="acc-secret">
              <span>{t("account.two.secret")}</span>
              <code>{spaced(setup.secret)}</code>
            </div>
          </div>
        </div>
      </AccountDialog>
    );

  if (phase === "confirm")
    return (
      <AccountDialog
        title={t("account.two.confirm.title")}
        sub={t("account.two.confirm.sub")}
        eyebrow={eyebrow}
        onClose={onClose}
        onSubmit={() => void confirm()}
        actions={
          <>
            <Cancel onClose={() => setPhase("scan")} label={t("account.back")} />
            <GoButton busy={busy} disabled={code.length !== 6}>
              {t("account.two.confirm.submit")}
            </GoButton>
          </>
        }
      >
        <CodeBoxes
          value={code}
          onChange={(value) => {
            setCode(value);
            setWrongCode(false);
            setError(null);
          }}
          onComplete={(value) => void confirm(value)}
          state={wrongCode ? "bad" : null}
          disabled={busy}
          label={t("account.field.codeLabel")}
        />
        {error && (
          <Alert tone="bad" live="assertive">
            {error}
          </Alert>
        )}
      </AccountDialog>
    );

  // The third step: the codes are shown once, and the dialog doesn't close by a click outside or Esc until they are kept.
  return (
    <AccountDialog
      title={t("account.two.codes.title")}
      sub={t("account.two.codes.sub")}
      eyebrow={eyebrow}
      onClose={finish}
      onDismiss={() => {}}
      onSubmit={() => saved && finish()}
      actions={<GoButton disabled={!saved}>{t("account.two.codes.finish")}</GoButton>}
    >
      <BackupCodes codes={setup?.backupCodes ?? []} />
      <label className="acc-check">
        <Checkbox checked={saved} onChange={(event) => setSaved(event.target.checked)} />
        <span>{t("account.two.codes.saved")}</span>
      </label>
    </AccountDialog>
  );
}

/** The backup codes, two columns of eight, with Copy and Download. */
export function BackupCodes({ codes }: { codes: readonly string[] }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1800);
    return () => window.clearTimeout(timer);
  }, [copied]);
  const text = `${t("account.two.codes.fileText")}\n\n${codes.join("\n")}\n`;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(codes.join("\n"));
      setCopied(true);
    } catch {
      /* the codes are on the screen to select */
    }
  };
  const download = () => {
    const url = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = t("account.two.codes.file");
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  return (
    <div className="acc-codes">
      <ul className="acc-code-list" aria-label={t("account.two.codes.title")}>
        {codes.map((code) => (
          <li key={code}>{code}</li>
        ))}
      </ul>
      <div className="acc-code-actions">
        <button type="button" className="acc-ghost" onClick={() => void copy()} data-copied={copied || undefined}>
          {copied ? <ClipboardCopyIcon size={14} aria-hidden="true" /> : <CopyIcon size={14} aria-hidden="true" />}
          <span key={copied ? "c" : "n"} className="kin-swap">
            {copied ? t("account.copied") : t("account.copy")}
          </span>
        </button>
        <button type="button" className="acc-ghost" onClick={download}>
          <DownloadIcon size={14} aria-hidden="true" />
          {t("account.download")}
        </button>
      </div>
      <span role="status" className="sr-only">
        {copied ? t("account.copied") : ""}
      </span>
    </div>
  );
}

/** Asks for the password and does one thing with it: turn off, or make new backup codes. */
function PasswordAction({
  title,
  sub,
  submit,
  danger,
  run,
  onClose,
  done,
}: {
  title: string;
  sub: string;
  submit: string;
  danger?: boolean;
  run: (password: string) => Promise<void>;
  onClose: () => void;
  done?: boolean;
}) {
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const go = async () => {
    if (!password || busy) return;
    setBusy(true);
    setError(null);
    try {
      await run(password);
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };
  return (
    <AccountDialog
      title={title}
      sub={sub}
      onClose={onClose}
      onSubmit={() => void go()}
      actions={
        <>
          <Cancel onClose={onClose} label={t("account.cancel")} />
          <GoButton busy={busy} done={done} disabled={!password} tone={danger ? "danger" : undefined}>
            {submit}
          </GoButton>
        </>
      }
    >
      <PasswordField
        id="acc-two-confirm"
        label={t("account.field.yourPassword")}
        icon={KeyRoundIcon}
        autoComplete="current-password"
        name="password"
        autoFocus
        value={password}
        onChange={(value) => {
          setPassword(value);
          setError(null);
        }}
        state={error ? "bad" : null}
        note={error}
      />
    </AccountDialog>
  );
}

export function TurnOffTwoSteps({ onClose }: { onClose: () => void }) {
  return (
    <PasswordAction
      title={t("account.two.off.title")}
      sub={t("account.two.off.sub")}
      submit={t("account.two.off.submit")}
      danger
      onClose={onClose}
      run={async (password) => {
        await accountApi.twoStepsOff(password);
        await loadDetails().catch(() => {});
        toast(t("account.two.off.done"));
        onClose();
      }}
    />
  );
}

/** New backup codes: the password confirms, the old ones stop working, and the new ones are shown once. */
export function NewBackupCodes({ onClose }: { onClose: () => void }) {
  const [codes, setCodes] = useState<string[] | null>(null);
  const [saved, setSaved] = useState(false);
  if (!codes)
    return (
      <PasswordAction
        title={t("account.two.newcodes.title")}
        sub={t("account.two.newcodes.sub")}
        submit={t("account.two.newcodes.submit")}
        onClose={onClose}
        run={async (password) => setCodes((await accountApi.twoStepsCodes(password)).backupCodes)}
      />
    );
  const finish = () => {
    void loadDetails().catch(() => {});
    onClose();
  };
  return (
    <AccountDialog
      title={t("account.two.codes.title")}
      sub={t("account.two.codes.sub")}
      onClose={finish}
      onDismiss={() => {}}
      onSubmit={() => saved && finish()}
      actions={<GoButton disabled={!saved}>{t("account.two.codes.finish")}</GoButton>}
    >
      <BackupCodes codes={codes} />
      <label className="acc-check">
        <Checkbox checked={saved} onChange={(event) => setSaved(event.target.checked)} />
        <span>{t("account.two.codes.saved")}</span>
      </label>
    </AccountDialog>
  );
}

/** What "Manage" opens: how many backup codes are left, new ones, and turning off. */
export function ManageTwoSteps({
  onClose,
  onNewCodes,
  onTurnOff,
}: {
  onClose: () => void;
  onNewCodes: () => void;
  onTurnOff: () => void;
}) {
  const left = useAccount((store) => store.details?.twoSteps.backupCodesLeft ?? 0);
  return (
    <AccountDialog
      title={t("account.two.manage.title")}
      sub={t("account.two.manage.codes", { count: left })}
      onClose={onClose}
      actions={
        <button type="button" className="acc-ghost" onClick={onClose}>
          {t("account.close")}
        </button>
      }
    >
      <button type="button" className="acc-choice" onClick={onNewCodes}>
        <span>
          <b>{t("account.two.manage.new")}</b>
          <small>{t("account.two.manage.newSub")}</small>
        </span>
      </button>
      <button type="button" className="acc-choice" data-danger onClick={onTurnOff}>
        <span>
          <b>{t("account.two.manage.off")}</b>
          <small>{t("account.two.off.sub")}</small>
        </span>
      </button>
    </AccountDialog>
  );
}
