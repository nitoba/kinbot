// (#306) Details › Access: the Vault items this bot may see and use. The bots of an install from before have every item; a bot made
// since starts with none, and keeps what it saves itself. The choice is the connectors' one (a switch for all, one per item), on the
// gateway's list in the keys' folder (`server/vault-access.mts`), and counts from the bot's next tool call. A save names the items
// it listed, so one the bot saved while it was open isn't taken away.
import { useEffect, useId, useState } from "react";
import { CircleUserIcon, KeyRoundIcon } from "../../icons";
import { t } from "../../lib/i18n";
import { getVaultAccess, setVaultAccess, type VaultGrant } from "../../lib/kinbot/accessApi";
import { botOrganization } from "../../lib/kinbot/organizations";
import { vaultApi, type VaultItem } from "../../lib/vault";
import { Modal, Pill, Switch } from "../ui";
import { Notice } from "./ConnectorParts";
import { Skeleton } from "./Shimmer";
import { AccessRow } from "./AccessRows";

/** What the Access tab counts for a choice: the logins it can fill and the tokens it can read. */
export function vaultCounts(items: readonly VaultItem[], grant: VaultGrant) {
  const mine = grant === "all" ? items : items.filter((item) => grant.includes(item.id));
  const logins = mine.filter((item) => item.type === "login");
  return { logins: logins.length, tokens: logins.filter((item) => item.botCanRead === true).length };
}

export function VaultRow({
  slug,
  name,
  counts,
  onChanged,
}: {
  slug: string;
  name: string;
  counts: { logins: number; tokens: number };
  onChanged: (counts: { logins: number; tokens: number }) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <AccessRow
        icon={<KeyRoundIcon size={15} />}
        tag={t("acc.tag.vault")}
        title={t("acc.vaultChoose", { bot: name })}
        onClick={() => setOpen(true)}
      >
        {counts.logins ? t("acc.vaultLogins", { count: counts.logins }) : t("acc.vaultNone")}
        {counts.tokens ? t("acc.vaultTokens", { count: counts.tokens }) : ""}
      </AccessRow>
      {open && <VaultDialog slug={slug} name={name} onSaved={onChanged} onClose={() => setOpen(false)} />}
    </>
  );
}

function VaultDialog({
  slug,
  name,
  onSaved,
  onClose,
}: {
  slug: string;
  name: string;
  onSaved: (counts: { logins: number; tokens: number }) => void;
  onClose: () => void;
}) {
  const [items, setItems] = useState<VaultItem[] | null>(null);
  const [grant, setGrant] = useState<VaultGrant>([]);
  /** Somebody took a login from a bot that uses them all: it still takes in the new ones, until the owner says otherwise here. */
  const [later, setLater] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const allId = useId();
  const laterId = useId();
  useEffect(() => {
    let live = true;
    Promise.all([vaultApi.list(botOrganization(slug)), getVaultAccess(slug)]).then(
      ([list, saved]) => {
        if (!live) return;
        setItems(list);
        setGrant(saved.items);
        setLater(saved.later ?? null);
      },
      (error: unknown) => live && setFailure(error instanceof Error ? error.message : t("acc.vault.failed")),
    );
    return () => {
      live = false;
    };
  }, [slug]);
  const picked = grant === "all" ? (items ?? []).map((item) => item.id) : grant;
  const toggle = (id: string) =>
    setGrant(picked.includes(id) ? picked.filter((entry) => entry !== id) : [...picked, id]);
  const save = async () => {
    setBusy(true);
    setFailure("");
    try {
      const shown = (items ?? []).map((item) => item.id);
      const saved = await setVaultAccess(slug, grant, shown, grant !== "all" && later === true);
      // An item the bot saved while this was open stays on its list (the gateway keeps it), and counts.
      const now = await vaultApi.list(botOrganization(slug)).catch(() => items ?? []);
      onSaved(vaultCounts(now, saved.items));
      onClose();
    } catch (error) {
      setFailure(error instanceof Error && error.message ? error.message : t("acc.vault.failed"));
      setBusy(false);
    }
  };
  return (
    <Modal
      onClose={() => !busy && onClose()}
      title={t("acc.vault.title", { bot: name })}
      className="kin-cx-dialog w-[min(520px,calc(var(--screen-w)*0.94))]"
    >
      <div className="dialog-body flex flex-col gap-4 p-4 sm:p-5" data-vault-choice>
        {items === null && !failure ? (
          <div className="flex flex-col gap-2" role="status" aria-label={t("acc.vault.items")}>
            <Skeleton width="100%" height={40} radius={12} />
            <Skeleton width="100%" height={112} radius={16} />
          </div>
        ) : items !== null && items.length === 0 ? (
          <p className="text-[13.5px] text-muted">{t("acc.vault.empty")}</p>
        ) : items !== null ? (
          <div className="flex flex-col gap-2.5">
            <div className="kin-cx-botall">
              <span id={allId} className="text-[14px] font-medium">
                {t("acc.vault.all")}
              </span>
              <Switch
                checked={grant === "all"}
                labelledBy={allId}
                onChange={(on) => setGrant(on ? "all" : items.map((item) => item.id))}
              />
            </div>
            {later !== null && grant !== "all" && (
              <div className="kin-cx-botall">
                <span id={laterId} className="text-[14px] font-medium">
                  {t("acc.vault.later")}
                </span>
                <Switch checked={later} labelledBy={laterId} onChange={setLater} />
              </div>
            )}
            <ul aria-label={t("acc.vault.items")} className="kin-cx-botlist">
              {items.map((item) => (
                <ItemRow key={item.id} item={item} on={picked.includes(item.id)} onToggle={() => toggle(item.id)} />
              ))}
            </ul>
          </div>
        ) : null}
        <p className="text-[12.5px] leading-[18px] text-text-subtle">{t("acc.vault.note", { bot: name })}</p>
        {failure && (
          <Notice tone="bad" title={t("acc.vault.failed")}>
            {failure}
          </Notice>
        )}
        <div className="flex justify-end gap-2">
          <Pill variant="soft" onClick={onClose} disabled={busy} className="max-md:h-11">
            {t("connectors.cancel")}
          </Pill>
          <Pill loading={busy} disabled={items === null} onClick={() => void save()} className="max-md:h-11">
            {busy ? t("connectors.saving") : t("connectors.save")}
          </Pill>
        </div>
      </div>
    </Modal>
  );
}

function ItemRow({ item, on, onToggle }: { item: VaultItem; on: boolean; onToggle: () => void }) {
  const labelId = useId();
  const detail =
    item.type === "login"
      ? [item.domain || item.website, item.username, item.botCanRead ? t("acc.vault.token") : ""]
          .filter(Boolean)
          .join(" · ")
      : t("acc.vault.contact");
  return (
    <li data-item={item.id} data-on={on ? "" : undefined} className="kin-cx-botrow">
      <span className="kin-acc-icon" aria-hidden="true">
        {item.type === "login" ? <KeyRoundIcon size={15} /> : <CircleUserIcon size={15} />}
      </span>
      <span className="kin-cx-botrow-copy">
        <span id={labelId} className="kin-cx-botrow-name">
          {item.title}
        </span>
        <span className="kin-cx-botrow-state">{detail}</span>
      </span>
      <Switch checked={on} onChange={onToggle} labelledBy={labelId} />
    </li>
  );
}
