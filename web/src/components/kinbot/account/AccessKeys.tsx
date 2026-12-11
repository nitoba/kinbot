// Settings › Your account › Access keys: what the owner's own programs call Kinbot with (shared/access-keys.mts). The list,
// a new one (its key is shown once, with Copy) and removing one. With an account, making one asks for its password.
import { useEffect, useMemo, useState } from "react";
import { ClipboardCopyIcon, CopyIcon, KeyRoundIcon, PencilIcon } from "../../../icons";
import type { AccessKey } from "../../../../../shared/access-keys.mts";
import { t } from "../../../lib/i18n";
import { accountApi } from "../../../lib/kinbot/account/accountApi";
import { agoText, MAX_KEY_NAME } from "../../../lib/kinbot/account/accountModel";
import { useApp } from "../../../store";
import { Select } from "../Select";
import { Target } from "../SettingRows";
import { AccountDialog, Cancel, useAttempt } from "./AccountDialogs";
import { AccountField, Alert, GoButton, PasswordField } from "./AccountFields";

const ALL = "*";

export function AccessKeys({ password = false, narrow = false }: { password?: boolean; narrow?: boolean }) {
  const [keys, setKeys] = useState<AccessKey[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [dialog, setDialog] = useState<"new" | AccessKey | null>(null);
  const rooms = useApp((s) => s.rooms);
  const load = () => {
    accountApi
      .keys()
      .then((answer) => setKeys(answer.keys))
      .catch(() => setFailed(true));
  };
  useEffect(load, []);

  const scopeText = ({ scope }: AccessKey) =>
    scope === null
      ? t("account.keys.nothing")
      : "room" in scope
        ? rooms[scope.room]
          ? `#${rooms[scope.room].name}`
          : t("account.keys.gone")
        : t("account.keys.all");
  const add = (
    <button type="button" className={narrow ? "acc-ghost acc-wide" : "acc-ghost"} onClick={() => setDialog("new")}>
      {t("account.keys.new")}
    </button>
  );
  return (
    <Target id="account.keys" className="acc-block">
      <div className="acc-block-head">
        <div>
          <h3 className="acc-block-title">{t("account.keys.title")}</h3>
          <p className="acc-block-sub">{t("account.keys.sub")}</p>
        </div>
        {!narrow && add}
      </div>
      {failed && (
        <Alert tone="bad">
          {t("account.keys.loadFailed")}{" "}
          <button
            type="button"
            className="acc-link"
            onClick={() => {
              setFailed(false);
              load();
            }}
          >
            {t("account.retry")}
          </button>
        </Alert>
      )}
      {!failed && !keys?.length && (
        <p className="acc-devices-empty" aria-busy={keys === null || undefined}>
          {keys ? t("account.keys.empty") : t("account.keys.loading")}
        </p>
      )}
      {!!keys?.length && (
        <ul className="acc-panel" aria-label={t("account.keys.title")}>
          {keys.map((key) => (
            <li key={key.id} className="acc-row-target">
              <div className="acc-row" data-testid="access-key">
                <span className="acc-tile" aria-hidden="true">
                  <KeyRoundIcon size={18} />
                </span>
                <span className="acc-row-text">
                  <b>{key.name}</b>
                  <span>
                    {scopeText(key)}
                    {" · "}
                    {key.lastUsedAt
                      ? t("account.keys.used", { ago: agoText(key.lastUsedAt) })
                      : t("account.keys.never")}
                  </span>
                </span>
                <button
                  type="button"
                  className="acc-ghost"
                  aria-label={`${t("account.keys.remove")}: ${key.name}`}
                  onClick={() => setDialog(key)}
                >
                  {t("account.keys.remove")}
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {narrow && add}
      {dialog === "new" && <NewKey password={password} onKeys={setKeys} onClose={() => setDialog(null)} />}
      {dialog !== null && dialog !== "new" && (
        <RemoveKey accessKey={dialog} onKeys={setKeys} onClose={() => setDialog(null)} />
      )}
    </Target>
  );
}

function NewKey({
  password,
  onKeys,
  onClose,
}: {
  password: boolean;
  onKeys: (keys: AccessKey[]) => void;
  onClose: () => void;
}) {
  const summaries = useApp((s) => s.rooms);
  const rooms = useMemo(() => Object.values(summaries).toSorted((a, b) => a.name.localeCompare(b.name)), [summaries]);
  const [name, setName] = useState("");
  const [room, setRoom] = useState(() => rooms[0]?.id ?? ALL); // one room first: the smallest reach
  const [given, setGiven] = useState("");
  const [made, setMade] = useState<string | null>(null);
  const attempt = useAttempt();
  if (made) return <ShowKey value={made} onClose={onClose} />;
  const valid = !!name.trim() && (!password || !!given);
  const submit = () =>
    valid &&
    void attempt.run(async () => {
      const answer = await accountApi.addKey({
        name: name.trim(),
        ...(room === ALL ? { rooms: "all" as const } : { room }),
        ...(password ? { password: given } : {}),
      });
      onKeys(answer.keys);
      setMade(answer.key);
    });
  const badName = attempt.code === "key-name" || attempt.code === "key-taken";
  const badPassword = attempt.code === "wrong" || attempt.code === "wait";
  return (
    <AccountDialog
      title={t("account.keys.add.title")}
      sub={t("account.keys.add.sub")}
      onClose={onClose}
      onSubmit={submit}
      actions={
        <>
          <Cancel onClose={onClose} />
          <GoButton busy={attempt.busy} disabled={!valid}>
            {t("account.keys.add.submit")}
          </GoButton>
        </>
      }
    >
      <AccountField
        id="acc-key-name"
        label={t("account.keys.add.name")}
        icon={PencilIcon}
        autoComplete="off"
        autoFocus
        maxLength={MAX_KEY_NAME}
        value={name}
        onChange={(value) => {
          setName(value);
          attempt.clear();
        }}
        state={badName && attempt.error ? "bad" : null}
        note={badName ? attempt.error : null}
      />
      <Select
        aria-label={t("account.keys.add.room")}
        className="h-[46px] w-full rounded-xl border border-line px-3.5 text-[14px]"
        value={room}
        onChange={setRoom}
        options={[
          ...rooms.map((each) => ({ value: each.id, label: `#${each.name}` })),
          { value: ALL, label: t("account.keys.all") },
        ]}
      />
      {password && (
        <PasswordField
          id="acc-key-password"
          label={t("account.field.yourPassword")}
          icon={KeyRoundIcon}
          autoComplete="current-password"
          name="password"
          value={given}
          onChange={(value) => {
            setGiven(value);
            attempt.clear();
          }}
          state={badPassword && attempt.error ? "bad" : null}
          note={badPassword ? attempt.error : null}
        />
      )}
      {attempt.error && !badName && !badPassword && (
        <Alert tone="bad" live="assertive">
          {attempt.error}
        </Alert>
      )}
    </AccountDialog>
  );
}

/** The key, the one time it is on a screen: only its button closes this. */
function ShowKey({ value, onClose }: { value: string; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1800);
    return () => window.clearTimeout(timer);
  }, [copied]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
    } catch {
      /* it is on the screen to select */
    }
  };
  return (
    <AccountDialog
      title={t("account.keys.show.title")}
      sub={t("account.keys.show.sub")}
      onClose={onClose}
      onDismiss={() => {}}
      onSubmit={onClose}
      actions={
        <>
          <button type="button" className="acc-ghost" onClick={() => void copy()} data-copied={copied || undefined}>
            {copied ? <ClipboardCopyIcon size={14} aria-hidden="true" /> : <CopyIcon size={14} aria-hidden="true" />}
            <span key={copied ? "c" : "n"} className="kin-swap">
              {copied ? t("account.copied") : t("account.copy")}
            </span>
          </button>
          <GoButton>{t("account.keys.show.done")}</GoButton>
        </>
      }
    >
      <div className="acc-secret">
        <code>{value}</code>
      </div>
      <span role="status" className="sr-only">
        {copied ? t("account.copied") : ""}
      </span>
    </AccountDialog>
  );
}

function RemoveKey({
  accessKey,
  onKeys,
  onClose,
}: {
  accessKey: AccessKey;
  onKeys: (keys: AccessKey[]) => void;
  onClose: () => void;
}) {
  const attempt = useAttempt();
  return (
    <AccountDialog
      title={t("account.keys.remove.title", { name: accessKey.name })}
      sub={t("account.keys.remove.text")}
      onClose={onClose}
      onSubmit={() =>
        void attempt.run(async () => {
          onKeys((await accountApi.removeKey(accessKey.id)).keys);
          onClose();
        })
      }
      actions={
        <>
          <Cancel onClose={onClose} />
          <GoButton busy={attempt.busy} tone="danger">
            {t("account.keys.remove.confirm")}
          </GoButton>
        </>
      }
    >
      {attempt.error && (
        <Alert tone="bad" live="assertive">
          {attempt.error}
        </Alert>
      )}
    </AccountDialog>
  );
}
