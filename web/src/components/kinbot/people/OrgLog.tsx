// Settings › Log (boards "47 · Configurações · Registro" and its states in "47 · Cargos e registro · estados"): who did what in the
// organization in view, and when, by day, newest first, filtered by person, kind and period. Admins and the owner. What was said
// never shows: the gateway keeps none of it.
import { createElement, useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import {
  BanIcon,
  BriefcaseBusinessIcon,
  CoinsIcon,
  CrownIcon,
  KeyRoundIcon,
  LinkIcon,
  LockIcon,
  BotIcon,
  PlugIcon,
  RepeatIcon,
  ShieldIcon,
  TrashIcon,
  UsersIcon,
  type IconComponent,
} from "../../../icons";
import { fmt, t } from "../../../lib/i18n";
import {
  LOG_CATEGORIES,
  type LogCategory,
  type LogEntryView,
  type LogPage,
} from "../../../../../shared/action-log.mts";
import { useOrganizations } from "../../../lib/kinbot/organizations";
import { permissionsOf } from "../../../lib/kinbot/people/model";
import {
  appendPage,
  byDay,
  categoryOf,
  dayLabel,
  isFiltered,
  logQuery,
  NO_FILTER,
  PERIODS,
  sentence,
  timeLabel,
  actorName,
  type LogFilter,
  type Period,
} from "../../../lib/kinbot/people/orgLog";
import { peopleApi } from "../../../lib/kinbot/people/peopleApi";
import { useMembership, usePerson } from "../../../lib/kinbot/people/personStore";
import { setSpendDisplay } from "../../../lib/kinbot/spend";
import { toast } from "../../../store";
import { Pill } from "../../ui";
import { Select } from "../Select";
import { Target } from "../SettingRows";
import { BoneRows, Empty, ErrorNote, Note } from "../finish";
import { PersonBadge } from "./PeopleParts";

const KIND_ICON: Record<LogCategory, IconComponent> = {
  people: UsersIcon,
  invites: LinkIcon,
  roles: CrownIcon,
  approvals: ShieldIcon,
  limits: CoinsIcon,
  privacy: LockIcon,
  vault: KeyRoundIcon,
  connections: PlugIcon,
  bots: BotIcon,
  routines: RepeatIcon,
  organization: BriefcaseBusinessIcon,
};
/** A few lines say more with their own picture: someone taken out, something switched off. */
function iconOf(entry: LogEntryView): IconComponent {
  if (entry.kind === "person.removed") return TrashIcon;
  if (entry.kind.startsWith("privacy.") && entry.details.on === false) return BanIcon;
  return KIND_ICON[categoryOf(entry)];
}

export function OrgLogSection() {
  const orgId = useOrganizations((state) => state.current);
  const asPerson = usePerson((state) => state.person !== null);
  const membership = useMembership();
  // The log takes its own permission (an admin's, an owner's, or a custom role with "See the log").
  const may = asPerson ? !!membership && permissionsOf(membership).org.log : true;
  if (!orgId || !may) return <Empty title={t("orgLog.notFound.title")}>{t("people.notFound.text")}</Empty>;
  return <OrgLog key={orgId} orgId={orgId} />;
}

function OrgLog({ orgId }: { orgId: string }) {
  const [filter, setFilter] = useState<LogFilter>(NO_FILTER);
  // The page and the filter it answers: while they differ the old lines stay, marked busy.
  // `at`: when it was read, which is what "today" means on it.
  const [shown, setShown] = useState<{ page: LogPage; filter: LogFilter; at: Date } | null>(null);
  const [failed, setFailed] = useState<LogFilter | null>(null);
  const [more, setMore] = useState(false);
  const reading = useRef(0);

  const read = useCallback(
    async (asked: LogFilter, live: () => boolean = () => true) => {
      const mine = ++reading.current;
      try {
        const page = await peopleApi.log(orgId, logQuery(asked, new Date()));
        if (mine !== reading.current || !live()) return;
        setSpendDisplay(page.display);
        setShown({ page, filter: asked, at: new Date() });
        setFailed(null);
      } catch {
        if (mine === reading.current && live()) setFailed(asked);
      }
    },
    [orgId],
  );
  useEffect(() => {
    let live = true;
    // oxlint-disable-next-line react/set-state-in-effect -- it sets state only once the gateway has answered
    void read(filter, () => live);
    return () => {
      live = false;
    };
  }, [read, filter]);

  const change = (patch: Partial<LogFilter>) => {
    setFailed(null);
    setFilter((current) => ({ ...current, ...patch }));
  };

  const loadMore = async () => {
    if (!shown?.page.next) return;
    const mine = ++reading.current;
    setMore(true);
    try {
      const next = await peopleApi.log(orgId, logQuery(shown.filter, new Date(), shown.page.next));
      if (mine === reading.current) setShown({ ...shown, page: appendPage(shown.page, next) });
    } catch {
      toast(t("orgLog.moreFailed"));
    } finally {
      setMore(false);
    }
  };

  const busy = shown !== null && shown.filter !== filter && failed !== filter;
  const people = shown?.page.people ?? [];
  const chosen = people.find((person) => person.id === filter.person);

  return (
    <div className="org-log kf-enter" data-testid="org-log">
      <Target id="log.list" className="org-log-body">
        <div className="org-log-filters">
          <Select<string>
            aria-label={t("orgLog.filter.person")}
            value={filter.person}
            options={[
              { value: "", label: t("orgLog.person.all") },
              ...people.map((person) => ({ value: person.id, label: person.name || t("orgLog.someone") })),
            ]}
            onChange={(person) => change({ person })}
          />
          <Select<string>
            aria-label={t("orgLog.filter.kind")}
            value={filter.kind}
            options={[
              { value: "", label: t("orgLog.kind.all") },
              ...LOG_CATEGORIES.map((kind) => ({ value: kind, label: t(`orgLog.kind.${kind}`) })),
            ]}
            onChange={(kind) => change({ kind: kind as LogFilter["kind"] })}
          />
          <Select<Period>
            aria-label={t("orgLog.filter.period")}
            value={filter.period}
            options={PERIODS.map((value) => ({ value, label: t(`orgLog.period.${value}`) }))}
            onChange={(period) => change({ period })}
          />
        </div>

        {shown?.page.brokenAt && (
          <Note
            tone="warn"
            role="status"
            title={t("orgLog.broken.title", { date: fmt.date(new Date(shown.page.brokenAt), "dateLong") })}
          >
            {t("orgLog.broken.text")}
          </Note>
        )}
        {failed === filter ? (
          <ErrorNote title={t("orgLog.error.title")} retry={t("orgLog.retry")} onRetry={() => change({})}>
            {t("orgLog.error.text")}
          </ErrorNote>
        ) : !shown ? (
          <div aria-busy="true" aria-label={t("orgLog.loading")}>
            <BoneRows rows={5} lead="tile" />
          </div>
        ) : shown.page.entries.length === 0 ? (
          isFiltered(shown.filter) ? (
            <Empty
              title={t("orgLog.nothing.title")}
              action={
                <Pill variant="soft" onClick={() => change(NO_FILTER)}>
                  {t("orgLog.clear")}
                </Pill>
              }
            >
              {chosen ? t("orgLog.nothing.person", { name: chosen.name }) : t("orgLog.nothing.text")}
            </Empty>
          ) : (
            <Empty title={t("orgLog.empty.title")}>{t("orgLog.empty.text")}</Empty>
          )
        ) : (
          <Days page={shown.page} now={shown.at} busy={busy} />
        )}

        {failed !== filter && shown?.page.next && (
          <div className="org-log-more">
            <Pill variant="ghost" onClick={() => void loadMore()} loading={more} disabled={busy}>
              {t("orgLog.more")}
            </Pill>
          </div>
        )}
      </Target>
    </div>
  );
}

function Days({ page, now, busy }: { page: LogPage; now: Date; busy: boolean }) {
  return (
    <div className="org-log-days" aria-busy={busy || undefined}>
      {byDay(page.entries).map((day) => (
        <section key={day.key} className="org-log-day">
          <h3 className="org-log-date">{dayLabel(day.at, now)}</h3>
          <ul className="settings-card org-log-rows">
            {day.entries.map((entry, index) => (
              <Line key={entry.id} entry={entry} index={index} />
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

function Line({ entry, index }: { entry: LogEntryView; index: number }) {
  const at = new Date(entry.at);
  return (
    <li className="org-log-row" data-kind={entry.kind} style={{ "--i": Math.min(index, 8) } as CSSProperties}>
      <span className="org-log-who">
        <PersonBadge name={actorName(entry)} color={entry.actor.color} size={30} />
        <span className="org-log-tile" aria-hidden="true">
          {createElement(iconOf(entry), { size: 14 })}
        </span>
      </span>
      <span className="org-log-words">
        {/* A name someone gave sits in its own <bdi>: its direction marks can't turn the words around it. */}
        {sentence(entry).map((part, piece) => (typeof part === "string" ? part : <bdi key={piece}>{part.value}</bdi>))}
      </span>
      <time className="org-log-time" dateTime={entry.at} title={fmt.date(at, "dateTime")}>
        {timeLabel(at)}
      </time>
    </li>
  );
}
