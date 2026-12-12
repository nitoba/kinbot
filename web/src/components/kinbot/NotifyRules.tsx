// Settings › Notifications, under the devices (#289, board 41 "Notificações"): the quiet hours that let through what expires,
// what each kind of notice does (rings, quiet, off), and the bots one by one. The gateway's push sender keeps these
// (shared/notify-rules.mts); nothing here hides anything from Needs you, and the page says so at the foot.
import { clsx } from "clsx";
import { useState, type ReactNode } from "react";
import {
  BellRingIcon,
  CalendarClockIcon,
  CircleCheckIcon,
  ClockIcon,
  HandIcon,
  HourglassIcon,
  MessagesSquareIcon,
  MoonIcon,
  ShieldCheckIcon,
  TriangleAlertIcon,
  type IconComponent,
} from "../../icons";
import { getLocale, t } from "../../lib/i18n";
import { useMobileChat } from "../../lib/useMobileChat";
import { useMinute } from "./PlainAlerts";
import { changeSettings, updateBot, useApp } from "../../store";
import {
  NOTIFY_KINDS,
  quietUntil,
  readNotifyRules,
  type NotifyKind,
  type NotifyMode,
  type NotifyRules,
  type QuietDays,
} from "../../../../shared/notify-rules.mts";
import { spokenHHMM, spokenTime } from "../../../../shared/spoken-time.mts";
import type { Bot } from "../../lib/types";
import { Avatar } from "../Avatar";
import { Select } from "../SettingsParts";
import { Pill, Switch } from "../ui";
import { Card, Chip, Row, Rows, Section, Tile } from "./finish";
import { FieldStatus, Target } from "./SettingRows";
import { Segmented } from "./SettingsKit";
import { useFieldSave } from "./useFieldSave";

const KIND_ICON: Record<NotifyKind, IconComponent> = {
  finished: CircleCheckIcon,
  routine: CalendarClockIcon,
  problem: TriangleAlertIcon,
  botTalk: MessagesSquareIcon,
};

/** The rules as saved, and a save that merges one change into them once every earlier save has landed. */
function useRules() {
  const rules = readNotifyRules(useApp((state) => state.settings?.notify));
  const field = useFieldSave();
  const save = (change: (rules: NotifyRules) => NotifyRules) =>
    field.run(() => changeSettings((settings) => ({ notify: change(readNotifyRules(settings?.notify)) })));
  return { rules, field, save };
}

export function NotifyRulesSections() {
  const { rules, field, save } = useRules();
  // What the person just chose shows at once; the saved value takes over when the write lands.
  const [shown, setShown] = useState<NotifyRules | null>(null);
  const current = shown ?? rules;
  const change = (next: (rules: NotifyRules) => NotifyRules) => {
    setShown(next(current));
    void save(next).finally(() => setShown(null));
  };
  return (
    <>
      <QuietHours rules={current} change={change} status={<FieldStatus field={field} />} />
      <Kinds rules={current} change={change} />
      <PerBot />
      <p className="kin-notify-foot kf-section">
        <ShieldCheckIcon size={15} aria-hidden="true" />
        <span>{t("notify.neverHides")}</span>
      </p>
    </>
  );
}

type Change = (next: (rules: NotifyRules) => NotifyRules) => void;

const dayName = (value: QuietDays) => t(`notify.days.${value}`);

function QuietHours({ rules, change, status }: { rules: NotifyRules; change: Change; status: ReactNode }) {
  const locale = getLocale();
  const zone = useApp((state) => state.settings?.timezone?.trim() || undefined);
  const { quiet } = rules;
  const until = quietUntil(rules, useMinute(), zone);
  const set = (patch: Partial<NotifyRules["quiet"]>) =>
    change((saved) => ({ ...saved, quiet: { ...saved.quiet, ...patch } }));
  return (
    <Target id="notifications.quiet">
      <Section title={t("notify.quiet.title")} hint={t("notify.quiet.hint")} action={status}>
        <Card tint="var(--bot)" selected={quiet.on} className="kf-rows kin-quiet" data-on={quiet.on || undefined}>
          <Row
            lead={
              <Tile tint={quiet.on ? "bot" : undefined}>
                <MoonIcon size={19} />
              </Tile>
            }
            title={t("notify.quiet.switch")}
            detail={
              !quiet.on
                ? t("notify.quiet.off")
                : until !== null
                  ? t("notify.quiet.now", { time: spokenTime(locale, until, zone) })
                  : t("notify.quiet.window", {
                      from: spokenHHMM(locale, quiet.from),
                      to: spokenHHMM(locale, quiet.to),
                      days: t(`notify.daysShort.${quiet.days}`),
                    })
            }
            end={<Switch checked={quiet.on} label={t("notify.quiet.switch")} onChange={(on) => set({ on })} />}
          />
          {quiet.on && (
            <div className="kf-row kin-quiet-window kin-swap" data-stack="">
              <div className="kin-quiet-times">
                <span className="text-muted">{t("notify.quiet.from")}</span>
                <TimeField
                  label={t("notify.quiet.fromLabel")}
                  value={quiet.from}
                  other={quiet.to}
                  onChange={(from) => set({ from })}
                />
                <span className="text-muted">{t("notify.quiet.to")}</span>
                <TimeField
                  label={t("notify.quiet.toLabel")}
                  value={quiet.to}
                  other={quiet.from}
                  onChange={(to) => set({ to })}
                />
              </div>
              <Segmented
                label={t("notify.quiet.daysLabel")}
                value={quiet.days}
                options={(["every", "weekdays", "weekends"] as const).map((value) => [value, dayName(value)] as const)}
                onChange={(value) => set({ days: value })}
              />
            </div>
          )}
          <Row
            lead={
              <Tile>
                <HourglassIcon size={19} />
              </Tile>
            }
            title={t("notify.expiring.title")}
            detail={t("notify.expiring.text", { time: spokenHHMM(locale, quiet.to) })}
            end={
              <Switch
                checked={quiet.letExpiring}
                disabled={!quiet.on}
                label={t("notify.expiring.title")}
                onChange={(letExpiring) => set({ letExpiring })}
              />
            }
          />
        </Card>
      </Section>
    </Target>
  );
}

/** A time of day, "22:00". One equal to the other end of the window is refused: the window would be empty. */
function TimeField({
  label,
  value,
  other,
  onChange,
}: {
  label: string;
  value: string;
  other: string;
  onChange: (value: string) => void;
}) {
  return (
    <label className="kin-time kf-input">
      <ClockIcon size={14} aria-hidden="true" />
      <input
        type="time"
        aria-label={label}
        value={value}
        step={300}
        onChange={(event) => {
          const next = event.currentTarget.value;
          if (/^\d{2}:\d{2}$/u.test(next) && next !== other) onChange(next);
        }}
      />
    </label>
  );
}

function Kinds({ rules, change }: { rules: NotifyRules; change: Change }) {
  const phone = useMobileChat();
  const modes = (["sound", "quiet", "off"] as const).map((mode) => [mode, t(`notify.mode.${mode}`)] as const);
  const set = (kind: NotifyKind, mode: NotifyMode) =>
    change((saved) => ({ ...saved, kinds: { ...saved.kinds, [kind]: mode } }));
  return (
    <Target id="notifications.kinds">
      <Section title={t("notify.kinds.title")}>
        <Rows>
          <Row
            data-kind="request"
            lead={
              <Tile>
                <HandIcon size={19} />
              </Tile>
            }
            title={t("notify.kind.request")}
            detail={phone ? undefined : t("notify.kind.request.text")}
            end={<Chip tone="ok">{t("notify.alwaysRings")}</Chip>}
          />
          {NOTIFY_KINDS.map((kind) => {
            const Icon = KIND_ICON[kind];
            const name = t(`notify.kind.${kind}`);
            const label = t("notify.modeLabel", { kind: name });
            return (
              <Row
                key={kind}
                data-kind={kind}
                lead={
                  <Tile>
                    <Icon size={19} />
                  </Tile>
                }
                title={phone && kind !== "problem" ? t(`notify.kind.${kind}.short`) : name}
                detail={phone ? undefined : t(`notify.kind.${kind}.text`)}
                end={
                  phone ? (
                    <Select
                      label={label}
                      value={rules.kinds[kind]}
                      options={modes}
                      onChange={(mode) => set(kind, mode)}
                    />
                  ) : (
                    <Segmented
                      label={label}
                      value={rules.kinds[kind]}
                      options={modes}
                      onChange={(mode) => set(kind, mode)}
                    />
                  )
                }
              />
            );
          })}
        </Rows>
      </Section>
    </Target>
  );
}

function PerBot() {
  const bots = useApp((state) => state.bots);
  const shown = Object.values(bots)
    .filter((bot) => !bot.hidden)
    .toSorted((a, b) => Number(!!b.primary) - Number(!!a.primary) || a.name.localeCompare(b.name));
  if (!shown.length) return null;
  return (
    <Target id="notifications.bots">
      <Section title={t("notify.bots.title")}>
        <Rows>
          {shown.map((bot) => (
            <BotRow key={bot.slug} bot={bot} />
          ))}
        </Rows>
      </Section>
    </Target>
  );
}

function BotRow({ bot }: { bot: Bot }) {
  const field = useFieldSave();
  const [picked, setPicked] = useState<boolean | null>(null);
  const on = picked ?? bot.notifications !== false;
  const turn = (next: boolean) => {
    setPicked(next);
    void field.run(() => updateBot(bot.slug, { notifications: next })).finally(() => setPicked(null));
  };
  return (
    <Row
      data-bot={bot.slug}
      lead={
        <Tile bare size={38}>
          <Avatar
            shape={bot.shape}
            color={bot.color}
            picture={bot.avatarImage}
            size={36}
            state={on ? "idle" : "sleeping"}
          />
        </Tile>
      }
      title={bot.name}
      detail={on ? bot.label || undefined : t("notify.bot.muted")}
      detailTone={on ? undefined : "warn"}
      status={<FieldStatus field={field} />}
      end={
        <span className={clsx("flex items-center gap-2")}>
          {!on && (
            <Pill variant="soft" className="kin-swap max-md:hidden" onClick={() => turn(true)}>
              <BellRingIcon size={14} aria-hidden="true" /> {t("notify.bot.unmute")}
            </Pill>
          )}
          <Switch checked={on} label={t("notify.bot.switch", { name: bot.name })} onChange={turn} />
        </span>
      }
    />
  );
}
