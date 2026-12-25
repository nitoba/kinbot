// Settings › Organization (#306): which AI accounts an organization's bots run on, and whether it uses the first
// organization's connected apps. Only another organization than the first chooses here: the first keeps everything no
// other one took. Built from the pieces of "which bots get it" (BotChoice): a list of rows, each with a switch.
import { useId, useState, type ReactNode } from "react";
import { CircleAlertIcon, PlusIcon } from "../../icons";
import { t } from "../../lib/i18n";
import { firstOrganization, useCurrentOrganization, useOrganizations } from "../../lib/kinbot/organizations";
import { saveConnections, useConnectionsOf, type ConnectionsPatch } from "../../lib/kinbot/orgConnections";
import { useProviders } from "../../lib/kinbot/providers";
import { pickable } from "../../lib/kinbot/providersModel";
import { openSettings, useApp } from "../../store";
import { Modal, Pill, Switch } from "../ui";
import { ModalFooter } from "./ModalFooter";

function SwitchRow({
  label,
  note,
  checked,
  onChange,
}: {
  label: string;
  note?: string;
  checked: boolean;
  onChange: (on: boolean) => void;
}) {
  const id = useId();
  return (
    <li className="kin-cx-botrow" data-on={checked ? "" : undefined}>
      <span className="kin-cx-botrow-copy">
        <span id={id} className="kin-cx-botrow-name">
          {label}
        </span>
        {note && <span className="kin-cx-botrow-state">{note}</span>}
      </span>
      <Switch checked={checked} onChange={onChange} labelledBy={id} />
    </li>
  );
}

/** The dialog's frame: a title, a lead, the rows, an error, and Cancel and Save. */
function ConnectionsDialog({
  title,
  lead,
  patch,
  onClose,
  note,
  children,
}: {
  title: string;
  lead: string;
  patch: () => ConnectionsPatch;
  onClose: () => void;
  note?: ReactNode;
  children: ReactNode;
}) {
  const org = useCurrentOrganization();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = () => {
    if (!org) return;
    setBusy(true);
    setError(null);
    saveConnections(org.id, patch())
      .then(onClose)
      .catch((failure: Error) => setError(t("org.connections.failed", { error: failure.message })))
      .finally(() => setBusy(false));
  };
  return (
    <Modal onClose={onClose} label={title} title={title} className="w-[min(calc(var(--screen-w)*0.94),470px)]">
      <div className="org-form">
        <p className="org-hint">{lead}</p>
        <ul className="kin-cx-botlist" aria-label={title}>
          {children}
        </ul>
        {error && (
          <p className="org-field-error" role="alert">
            <CircleAlertIcon size={13} aria-hidden="true" />
            {error}
          </p>
        )}
        <ModalFooter note={note}>
          <Pill variant="ghost" onClick={onClose} disabled={busy}>
            {t("words.cancel")}
          </Pill>
          <Pill variant="primary" onClick={save} loading={busy}>
            {t("words.save")}
          </Pill>
        </ModalFooter>
      </div>
    </Modal>
  );
}

/** Its own accounts (one or more, none of another organization's), or the first organization's on purpose. */
export function OrgAccountDialog({ onClose }: { onClose: () => void }) {
  const org = useCurrentOrganization();
  const first = firstOrganization(useOrganizations((s) => s.list));
  const view = useConnectionsOf(org?.id);
  const providers = useApp((s) => s.providers);
  const states = useProviders((s) => s.list);
  const [shared, setShared] = useState(view?.ai.kind === "shared");
  const [ids, setIds] = useState<string[]>(view?.ai.kind === "own" ? view.ai.ids : []);
  if (!org) return null;
  const available = new Set(view?.ai.available ?? []);
  const accounts = pickable(providers, states).filter((provider) => available.has(provider.instanceId));
  return (
    <ConnectionsDialog
      title={t("org.ai.pickTitle", { name: org.name })}
      lead={t("org.ai.pickLead")}
      onClose={onClose}
      patch={() => ({ ai: shared ? { shared: true } : ids.length ? { ids } : null })}
      note={
        <Pill
          variant="ghost"
          onClick={() => {
            onClose();
            openSettings("models");
          }}
        >
          <PlusIcon size={14} /> {t("org.ai.addAccount")}
        </Pill>
      }
    >
      <SwitchRow
        label={t("org.ai.shareFirst", { first: first?.name ?? "" })}
        note={t("org.ai.sameBody")}
        checked={shared}
        onChange={setShared}
      />
      {!shared &&
        accounts.map((provider) => (
          <SwitchRow
            key={provider.instanceId}
            label={provider.displayName}
            checked={ids.includes(provider.instanceId)}
            onChange={(on) =>
              setIds(on ? [...ids, provider.instanceId] : ids.filter((id) => id !== provider.instanceId))
            }
          />
        ))}
      {!shared && accounts.length === 0 && (
        <li className="kin-cx-botrow">
          <span className="kin-cx-botrow-state">{t("org.ai.noAccounts")}</span>
        </li>
      )}
    </ConnectionsDialog>
  );
}

/** The first organization's Executor and MCP servers, on purpose; else its own (set up in Connectors while in it). */
export function OrgAppsDialog({ onClose }: { onClose: () => void }) {
  const org = useCurrentOrganization();
  const first = firstOrganization(useOrganizations((s) => s.list));
  const view = useConnectionsOf(org?.id);
  const [shared, setShared] = useState(view?.mcp.kind === "shared" && view.executor.kind === "shared");
  if (!org) return null;
  return (
    <ConnectionsDialog
      title={t("org.apps.pickTitle", { name: org.name })}
      lead={t("org.apps.pickLead")}
      onClose={onClose}
      patch={() =>
        shared
          ? { mcp: { shared: true }, executorShared: true }
          : { ...(view?.mcp.kind === "shared" ? { mcp: null } : {}), executorShared: false }
      }
    >
      <SwitchRow
        label={t("org.apps.shareFirst", { first: first?.name ?? "" })}
        note={t("org.apps.shareBody", { first: first?.name ?? "" })}
        checked={shared}
        onChange={setShared}
      />
    </ConnectionsDialog>
  );
}
