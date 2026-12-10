// (#168) Details › Access: whether this bot may use the owner's Podman and Docker. Hidden unless the owner says so, for this bot alone,
// after a question that says what it gives: a container runs outside the sandbox. It counts from the bot's next session.
import { useId, useState } from "react";
import { BoxIcon, ShieldOffIcon } from "../../icons";
import { t } from "../../lib/i18n";
import { setContainerAccess } from "../../lib/kinbot/accessApi";
import { toast } from "../../store";
import { Modal, Pill, Switch } from "../ui";
import { ModalFooter } from "./ModalFooter";

export function ContainerRow({
  slug,
  name,
  allowed,
  project,
  onChanged,
}: {
  slug: string;
  name: string;
  allowed: boolean;
  /** The bot was made from a project, where the sandbox can't tell the owner's sessions from its. */
  project: boolean;
  onChanged: (allowed: boolean) => void;
}) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const label = useId();
  const note = useId();
  const save = async (next: boolean) => {
    setAsking(false);
    setBusy(true);
    try {
      onChanged((await setContainerAccess(slug, next)).allowed);
    } catch (error) {
      toast(error instanceof Error ? error.message : t("access.containers.failed"));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="kin-acc-row" data-containers={allowed ? "allowed" : "hidden"}>
      <span className="kin-acc-icon" data-tone={allowed ? "never" : undefined} aria-hidden="true">
        {allowed ? <ShieldOffIcon size={15} /> : <BoxIcon size={15} />}
      </span>
      <span className="kin-acc-text">
        <span id={label} className="block">
          {t("access.containers")}
        </span>
        <span id={note} className={allowed ? "block text-[12px] text-warn-text" : "block text-[12px] text-muted"}>
          {t(allowed ? "access.containers.on" : "access.containers.off", { bot: name })}
          {project && !allowed && ` ${t("access.containers.project")}`}
        </span>
      </span>
      <Switch
        checked={allowed}
        labelledBy={label}
        describedBy={note}
        busy={busy}
        disabled={busy}
        onChange={(next) => (next ? setAsking(true) : void save(false))}
      />
      {asking && (
        <Modal
          onClose={() => setAsking(false)}
          title={t("access.containers.confirm", { bot: name })}
          className="w-[480px] max-w-full"
        >
          <div className="flex flex-col gap-3 p-4 text-[13.5px] leading-5">
            <p className="rounded-xl border border-warn/30 bg-warn-bg px-3 py-2.5">
              {t("access.containers.confirm.out", { bot: name })}
            </p>
            <p className="text-muted">{t("access.containers.confirm.when", { bot: name })}</p>
          </div>
          <ModalFooter className="kin-delete-foot">
            <Pill variant="soft" onClick={() => setAsking(false)}>
              {t("access.confirm.cancel")}
            </Pill>
            <Pill onClick={() => void save(true)} className="kin-state-btn bg-warn whitespace-nowrap text-on-warn">
              <ShieldOffIcon size={14} aria-hidden="true" /> {t("access.containers.confirm.allow")}
            </Pill>
          </ModalFooter>
        </Modal>
      )}
    </div>
  );
}
