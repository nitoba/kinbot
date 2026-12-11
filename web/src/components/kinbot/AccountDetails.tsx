// What an account's card opens in Settings › Models: whose it is, why it isn't working when it isn't, what is left of the plan, its models, and
// what can be done with it (sign in again, sign out, another account, take it out).
import { clsx } from "clsx";
import { useState, type ReactNode } from "react";
import { ChevronRightIcon, LogInIcon, LogOutIcon, TrashIcon, UserPlusIcon } from "../../icons";
import { t } from "../../lib/i18n";
import { removeAccount, signOutAccount, useProviders } from "../../lib/kinbot/providers";
import { canRun, isActive, rowOf, type FlowKind, type ProviderInfo } from "../../lib/kinbot/providersModel";
import type { QuotaRow } from "../../lib/kinbot/quota";
import { useApp } from "../../store";
import { Modal, Pill } from "../ui";
import { accountTint, AccountTile, InT3, plainLine } from "./AccountParts";
import { Card, Chip, Note, Tile } from "./finish";
import { PlanMeter } from "./PlanMeter";
import { Problem, Waiting } from "./ProviderFlowParts";

const MODELS_SHOWN = 8;

/** Why bots can't use it now, in plain words, or null when they can. */
function whyNot(provider: ProviderInfo): string | null {
  const { status, detail } = rowOf(provider);
  const { name } = provider;
  if (provider.task?.phase === "failed") return detail;
  if (isActive(provider.task)) return null;
  if (status === "needs-sign-in") return t("accounts.why.signedOut", { name });
  if (status === "not-installed") return t("accounts.why.missing", { name });
  if (status === "off") return t("accounts.why.off", { name });
  // It is signed in and T3 still has something against it: T3's own words.
  return provider.status === "error" || provider.status === "warning"
    ? (provider.message ?? t("accounts.why.unknown", { name }))
    : null;
}

export function AccountDetails({
  provider,
  quota,
  onClose,
  onFlow,
  onAnother,
}: {
  provider: ProviderInfo;
  quota: QuotaRow | undefined;
  onClose: () => void;
  onFlow: (kind: FlowKind, again: boolean) => void;
  onAnother: () => void;
}) {
  const models = useApp((state) => state.providers).find((entry) => entry.instanceId === provider.id)?.models ?? [];
  // The only account, to say what signing out of it leaves.
  const last = useProviders((state) => state.list?.filter(canRun).length === 1) && canRun(provider);
  const [asking, setAsking] = useState<"sign-out" | "remove" | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const row = rowOf(provider);
  const why = whyNot(provider);
  const usable = canRun(provider);
  const who = [provider.account?.label, provider.account?.email].filter((line): line is string => !!line);

  const run = async (work: () => Promise<void>, after?: () => void) => {
    setBusy(true);
    setError("");
    try {
      await work();
      setAsking(null);
      after?.();
    } catch (cause) {
      const code = (cause as { code?: string } | null)?.code;
      if (code === "cannot-check") setError(t("accounts.remove.cannotCheck"));
      else if (code === "login-left") setError(t("accounts.remove.loginLeft"));
      else setError(cause instanceof Error ? cause.message : t("provider.wrong"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal onClose={onClose} title={provider.name} className="kin-account-details w-full sm:w-[480px]">
      <div className="flex min-h-0 flex-col gap-4 overflow-y-auto px-5 pt-1 pb-5" data-account-details={provider.id}>
        <Card tint={accountTint(provider.driver)} className="flex items-center gap-4 p-4">
          <AccountTile provider={provider} size={56} />
          <div className="min-w-0 flex-1">
            <Chip tone={usable && !why ? "ok" : "warn"} dot>
              {usable ? t(`provider.status.${row.status}`) : row.label}
            </Chip>
            <div className="mt-2 text-[13.5px] leading-[19px]">
              {(who.length > 0 ? who : [plainLine(provider.driver)]).map((line, index) => (
                <div key={line} className={clsx("wrap-anywhere", index === 0 ? "font-medium" : "text-muted")}>
                  {line}
                </div>
              ))}
            </div>
          </div>
        </Card>

        {why && (
          <div data-why>
            <Note tone="warn" title={t("accounts.why")}>
              {why}
            </Note>
          </div>
        )}

        {usable && quota && quota.rings.length > 0 && (
          <div className="kf-inset flex flex-col gap-4 p-4">
            {quota.rings.map((ring) => (
              <div key={ring.id}>
                <div className="mb-1.5 text-[12.5px] text-muted">{ring.label}</div>
                <PlanMeter name={`${provider.name}, ${ring.label}`} percent={ring.percent} resetsAt={ring.resetsAt} />
              </div>
            ))}
          </div>
        )}

        {usable && models.length > 0 && (
          <div>
            <div className="mb-2.5 text-[14px] font-semibold">{t("models.count", { count: models.length })}</div>
            <ul className="flex flex-wrap gap-1.5">
              {models.slice(0, MODELS_SHOWN).map((model) => (
                <li key={model.slug} className="max-w-full">
                  <Chip className="max-w-full text-fg">
                    <span className="truncate">{model.name}</span>
                  </Chip>
                </li>
              ))}
              {models.length > MODELS_SHOWN && (
                <li className="px-1.5 py-1 text-[12.5px] text-muted">
                  {t("accounts.more", { count: models.length - MODELS_SHOWN })}
                </li>
              )}
            </ul>
          </div>
        )}

        {error && <Problem>{error}</Problem>}

        {asking ? (
          <Card tone="danger" className="kin-swap flex flex-col gap-3.5 p-4" data-asking={asking}>
            <p className="text-[14px] leading-[21px]">
              {asking === "remove"
                ? t("accounts.remove.ask", { name: provider.name })
                : t(last ? "accounts.signOut.askLast" : "accounts.signOut.ask", { name: provider.name })}
            </p>
            {busy ? (
              <Waiting>{t(asking === "remove" ? "accounts.removing" : "accounts.signingOut")}</Waiting>
            ) : (
              <div className="flex flex-wrap gap-2">
                <Pill
                  variant="danger"
                  className="max-md:h-11 max-md:px-4"
                  onClick={() =>
                    void (asking === "remove"
                      ? run(() => removeAccount(provider.id), onClose)
                      : run(() => signOutAccount(provider.id)))
                  }
                >
                  {t(asking === "remove" ? "accounts.remove" : "accounts.signOut")}
                </Pill>
                <Pill variant="soft" className="max-md:h-11 max-md:px-4" onClick={() => setAsking(null)}>
                  {t("words.cancel")}
                </Pill>
              </div>
            )}
          </Card>
        ) : (
          <div className="kf-rows settings-card empty:hidden">
            {row.action && (
              <Action icon={<LogInIcon size={19} />} onClick={() => onFlow(row.action!.kind, false)}>
                {row.action.label}
              </Action>
            )}
            {!row.action && usable && provider.signIn !== "none" && (
              <Action
                icon={<LogInIcon size={19} />}
                onClick={() => onFlow("sign-in", provider.signedIn)}
                hint={t("accounts.again.hint")}
              >
                {t("accounts.again")}
              </Action>
            )}
            {usable && provider.canAddAnother && (
              <Action icon={<UserPlusIcon size={19} />} onClick={onAnother}>
                {t("accounts.another", { name: provider.name })}
              </Action>
            )}
            {provider.canSignOut && !isActive(provider.task) && (
              <Action icon={<LogOutIcon size={19} />} onClick={() => setAsking("sign-out")}>
                {t("accounts.signOut")}
              </Action>
            )}
            {provider.canRemove && !provider.signedIn && (
              <Action icon={<TrashIcon size={19} />} onClick={() => setAsking("remove")} danger>
                {t("accounts.remove")}
              </Action>
            )}
          </div>
        )}

        {!asking && !row.action && (provider.signIn === "none" || row.status === "off") && (
          <InT3>{t(row.status === "off" ? "accounts.stuck.off" : "accounts.elsewhere", { name: provider.name })}</InT3>
        )}
      </div>
    </Modal>
  );
}

function Action({
  icon,
  children,
  hint,
  danger,
  onClick,
}: {
  icon: ReactNode;
  children: ReactNode;
  hint?: string;
  danger?: boolean;
  onClick: () => void;
}) {
  return (
    <button type="button" onClick={onClick} data-press="" className="kf-row">
      <span className="kf-row-main">
        <Tile tint={danger ? "danger" : undefined}>{icon}</Tile>
        <span className="kf-row-copy">
          <span className={clsx("kf-row-title", danger && "text-danger-text")}>{children}</span>
          {hint && <span className="kf-row-detail block">{hint}</span>}
        </span>
      </span>
      <span className="kf-row-end">
        <ChevronRightIcon size={18} aria-hidden="true" className="kf-row-chevron" />
      </span>
    </button>
  );
}
