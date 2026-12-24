// A login that asks before each use ("Acesso fino", section 48 of the design): the chip on its row in Settings › Vault, the
// panel with the switch, who approves and the last use, and what the page says when which ones ask can't be read.
import { useCallback, useEffect, useState } from "react";
import type { VaultAsksAnswer, VaultAskView } from "../../../../shared/vault-asks.mts";
import { ChevronDownIcon, ChevronRightIcon, ShieldAlertIcon, ShieldIcon } from "../../icons";
import { fmt, t } from "../../lib/i18n";
import { useCallApprovals } from "../../lib/kinbot/callApprovals";
import { getVaultAsks, resetVaultAsks, setVaultAsk } from "../../lib/kinbot/vaultAsks";
import { useMayOpenSection } from "../../lib/kinbot/people/personStore";
import { useServerOwnerOnly } from "../../lib/kinbot/people/serverOwnerOnly";
import { openSettings, toast } from "../../store";
import { Pill, Switch } from "../ui";
import { Chip, ErrorNote, Note } from "./finish";

export type VaultAsks = {
  answer: VaultAsksAnswer | null;
  failed: boolean;
  busy: string | null;
  asks: (id: string) => boolean;
  set: (id: string, ask: boolean) => void;
  reload: () => void;
};

/** Read with the page, and again when an approval changes (the last use). */
export function useVaultAsks(): VaultAsks {
  const [answer, setAnswer] = useState<VaultAsksAnswer | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const reload = useCallback(() => {
    getVaultAsks().then(
      (next) => {
        setAnswer(next);
        setFailed(false);
      },
      () => setFailed(true),
    );
  }, []);
  useEffect(() => {
    reload();
    // Read again when an approval changes: that is when the last use does.
    return useCallApprovals.subscribe((state, before) => state.requests !== before.requests && reload());
  }, [reload]);
  return {
    answer,
    failed,
    busy,
    reload,
    asks: (id) => Boolean(answer && (answer.unreadable || answer.items[id]?.ask)),
    set: (id, ask) => {
      setBusy(id);
      setVaultAsk(id, ask)
        .then(reload)
        .catch((error: unknown) =>
          toast(error instanceof Error && error.message ? error.message : t("vaultAsk.failed")),
        )
        .finally(() => setBusy(null));
    },
  };
}

export function VaultAskChip() {
  return (
    <Chip tone="warn" className="kin-vault-ask-chip">
      <ShieldIcon size={12} aria-hidden="true" /> {t("vaultAsk.chip")}
    </Chip>
  );
}

/** Opens a login's panel. On a phone it is also where the row says the login asks. */
export function VaultAskToggle({
  id,
  title,
  asks,
  open,
  onToggle,
}: {
  id: string;
  title: string;
  asks: boolean;
  open: boolean;
  onToggle: () => void;
}) {
  const label = t("vaultAsk.show", { title });
  return (
    <button
      type="button"
      aria-label={asks ? `${label} · ${t("vaultAsk.chip")}` : label}
      aria-expanded={open}
      aria-controls={`panel-vault-ask-${id}`}
      data-asks={asks || undefined}
      onClick={onToggle}
      className="kf-icon-btn kin-ta-chevron kin-vault-ask-toggle"
    >
      <ChevronDownIcon size={16} aria-hidden="true" className="kin-vault-ask-open" />
      <ShieldIcon size={16} aria-hidden="true" className="kin-vault-ask-shield" />
    </button>
  );
}

const lastUse = (last: NonNullable<VaultAskView["last"]>) => {
  const when = fmt.date(new Date(last.at), "dateTime");
  return last.by ? t("vaultAsk.last", { when, name: last.by }) : t("vaultAsk.lastOwner", { when });
};

export function VaultAskPanel({ id, asks }: { id: string; asks: VaultAsks }) {
  const titleId = `vault-ask-${id}`;
  const textId = `${titleId}-text`;
  const last = asks.answer?.items[id]?.last;
  const on = asks.asks(id);
  // Only the server's owner stops a login from asking: for anyone else, on stays on.
  const locked = useServerOwnerOnly() && on;
  const maySeeRoles = useMayOpenSection("roles");
  return (
    <div className="kin-vault-ask kin-swap" id={`panel-${titleId}`}>
      <div className="kin-vault-ask-row">
        <div>
          <strong id={titleId}>{t("vaultAsk.title")}</strong>
          <span id={textId}>{t(locked ? "roleVault.askLocked" : "vaultAsk.text")}</span>
        </div>
        {!locked && (
          <Switch
            checked={on}
            busy={asks.busy === id}
            disabled={!asks.answer || asks.answer.unreadable || asks.busy === id}
            onChange={(next) => asks.set(id, next)}
            labelledBy={titleId}
            describedBy={textId}
          />
        )}
      </div>
      {on && maySeeRoles && (
        <button type="button" className="kin-vault-ask-row" onClick={() => openSettings("roles")}>
          <div>
            <strong>{t("vaultAsk.who")}</strong>
            <span>{t("vaultAsk.whoText")}</span>
          </div>
          <span className="kin-vault-ask-who">
            {t("vaultAsk.whoValue")} <ChevronRightIcon size={15} aria-hidden="true" />
          </span>
        </button>
      )}
      {last && <p className="kin-vault-ask-last">{lastUse(last)}</p>}
    </div>
  );
}

/** Over the list when which logins ask can't be read. */
export function VaultAskProblem({ asks }: { asks: VaultAsks }) {
  const ownerOnly = useServerOwnerOnly();
  if (asks.failed)
    return (
      <ErrorNote onRetry={asks.reload} title={t("vaultAsk.loadFailed")}>
        {null}
      </ErrorNote>
    );
  if (!asks.answer?.unreadable) return null;
  return (
    <Note
      tone="danger"
      icon={<ShieldAlertIcon size={16} />}
      title={t(asks.answer.missing ? "vaultAsk.missing.title" : "vaultAsk.unreadable.title")}
      action={
        ownerOnly ? undefined : (
          <Pill
            variant="soft"
            onClick={() =>
              resetVaultAsks()
                .then(asks.reload)
                .catch(() => toast(t("vaultAsk.failed")))
            }
          >
            {t("vaultAsk.unreadable.reset")}
          </Pill>
        )
      }
    >
      {t(asks.answer.missing ? "vaultAsk.missing.text" : "vaultAsk.unreadable.text")}
    </Note>
  );
}

/** One login's switch with the page's own reading of it: what Settings › Vault puts under a row (tests mount it alone). */
export function VaultAskHarness({ id }: { id: string }) {
  const asks = useVaultAsks();
  return (
    <>
      <VaultAskProblem asks={asks} />
      {asks.asks(id) && <VaultAskChip />}
      <VaultAskPanel id={id} asks={asks} />
    </>
  );
}
