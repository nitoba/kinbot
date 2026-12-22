// "No limits" on a bot's Apps and tools page: the switch, what it says while it is on, and the question before it is turned on
// (server/tool-access.mts `setNoLimits`).
import type { HearsFrom, ToolAccessView } from "../../../../shared/tool-access.mts";
import { CircleAlertIcon, ShieldCheckIcon, ShieldOffIcon, ZapIcon } from "../../icons";
import { fmt, t } from "../../lib/i18n";
import { useCallApprovals } from "../../lib/kinbot/callApprovals";
import { useApp } from "../../store";
import { Avatar } from "../Avatar";
import { Modal, Pill, Switch } from "../ui";
import { Block } from "./AccessLevel";
import { Card, Note, Tile } from "./finish";
import { ModalFooter } from "./ModalFooter";

const CHANNEL_NAMES = { telegram: "Telegram", whatsapp: "WhatsApp" } as const;

export function NoLimitsCard({
  name,
  on,
  mayTurnOn,
  busy,
  onChange,
}: {
  name: string;
  on: NonNullable<ToolAccessView["noLimits"]> | null;
  mayTurnOn: boolean;
  busy: boolean;
  onChange: (on: boolean) => void;
}) {
  const when = on && fmt.date(new Date(on.at), "dateTime");
  return (
    <Card tone={on ? "warn" : undefined} pad className="kin-ta-free" data-no-limits={on ? "on" : "off"}>
      <div className="kin-ta-free-row">
        <Tile size={44} tint={on ? "warn" : undefined}>
          <ZapIcon size={20} />
        </Tile>
        <div key={on ? "on" : "off"} className="kin-ta-free-copy kin-swap">
          <h2 id="no-limits-title">{t(on ? "tools.free.on.title" : "tools.free.title")}</h2>
          <p id="no-limits-text">
            {on ? t("tools.free.on.text", { bot: name }) : t("tools.free.text")}
            {!on && !mayTurnOn && ` ${t("tools.free.ownerOnly")}`}
          </p>
          {when && (
            <p className="kin-ta-free-since">
              {on.by ? t("tools.free.since", { when, name: on.by }) : t("tools.free.sinceNoName", { when })}
            </p>
          )}
        </div>
        <Switch
          checked={on !== null}
          busy={busy}
          disabled={busy || (!on && !mayTurnOn)}
          onChange={onChange}
          label={t("tools.free.title")}
          describedBy="no-limits-text"
        />
      </div>
    </Card>
  );
}

/** What it means, in plain words, before it is turned on; louder when somebody else could make this bot act. */
export function NoLimitsConfirm({
  slug,
  name,
  hears,
  servers,
  onClose,
  onConfirm,
}: {
  slug: string;
  name: string;
  hears?: HearsFrom;
  /** Whether the bot has MCP servers with levels of their own, which this doesn't touch. */
  servers: boolean;
  onClose: () => void;
  onConfirm: () => void;
}) {
  const bot = useApp((state) => state.bots[slug]);
  const waiting = useCallApprovals(
    ({ requests }) =>
      requests.filter(
        ({ bot: of, state, subject }) =>
          of.slug === slug && state === "pending" && subject.kind === "tool" && !subject.appId.startsWith("mcp:"),
      ).length,
  );
  const channels = (hears?.channels ?? []).map((id) => CHANNEL_NAMES[id]);
  const title = t("tools.free.ask.title", { bot: name });
  return (
    <Modal onClose={onClose} title={title} label={title} className="w-[520px] max-w-full">
      <div className="flex flex-col gap-4 p-4 text-[13.5px]" data-no-limits-ask="">
        {bot && (
          <div className="kin-state-in flex justify-center" aria-hidden="true">
            <Avatar shape={bot.shape} color={bot.color} picture={bot.avatarImage} size={56} state="idle" />
          </div>
        )}
        <p className="leading-5 text-muted">{t("tools.free.ask.lede", { bot: name })}</p>
        {hears?.people && (
          <Note tone="danger" title={t("tools.free.ask.risk.people.title")}>
            {t("tools.free.ask.risk.people", { bot: name })}
          </Note>
        )}
        {channels.length > 0 && (
          <Note tone="danger" title={t("tools.free.ask.risk.channels.title", { channels: fmt.list(channels) })}>
            {t("tools.free.ask.risk.channels", { bot: name })}
          </Note>
        )}
        <Block
          title={t("tools.free.ask.changes")}
          items={[
            t("tools.free.ask.acts"),
            t("tools.free.ask.later"),
            t("tools.free.ask.programs"),
            ...(waiting ? [t("tools.free.ask.waiting", { count: waiting })] : []),
          ]}
          icon={<CircleAlertIcon size={14} aria-hidden="true" />}
          warn
        />
        <Block
          title={t("tools.free.ask.keeps")}
          items={[
            t("tools.free.ask.vault"),
            t("tools.free.ask.commands"),
            t("tools.free.ask.people"),
            ...(servers ? [t("tools.free.ask.servers")] : []),
          ]}
          icon={<ShieldCheckIcon size={14} aria-hidden="true" />}
        />
      </div>
      <ModalFooter className="kin-delete-foot" note={t("tools.free.ask.footer")}>
        <Pill variant="soft" onClick={onClose}>
          {t("words.cancel")}
        </Pill>
        <Pill onClick={onConfirm} className="kin-state-btn bg-warn whitespace-nowrap text-on-warn">
          <ShieldOffIcon size={14} aria-hidden="true" /> {t("tools.free.ask.give")}
        </Pill>
      </ModalFooter>
    </Modal>
  );
}
