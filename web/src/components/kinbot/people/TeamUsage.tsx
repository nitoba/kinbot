// Settings › Team usage (board "46 · Configurações · Uso da equipe" and its states in "46 · Aprovações, uso e ajustes · estados"): the
// month of the organization in view, by room and by person, with the limits an admin or the owner sets. A line fills a fixed-width
// bar, turns amber near its limit and red at it, and says "Raise" when the bots have stopped. What was said never shows: only money.
// Also a person's own use (in their account): theirs alone, with the limit they have and what stops them.
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { clsx } from "clsx";
import { PencilIcon } from "../../../icons";
import { fmt, t } from "../../../lib/i18n";
import type { OrgUsageView, OwnUsageView, UsageLine } from "../../../../../shared/org-spend.mts";
import { limitInput } from "../../../lib/kinbot/spend";
import { mayManagePeople, permissionsOf, type Role } from "../../../lib/kinbot/people/model";
import { peopleApi, peopleErrorText } from "../../../lib/kinbot/people/peopleApi";
import { useMembership, useMyRole, usePerson } from "../../../lib/kinbot/people/personStore";
import { useOrganizations } from "../../../lib/kinbot/organizations";
import {
  barPercent,
  limitField,
  limitText,
  meterTone,
  monthLabel,
  moneyText,
  needsAttention,
  ownNote,
  peakOf,
  percentOf,
  raisedLimit,
  resetDay,
  showMoneyIn,
  toneOf,
  unitHint,
} from "../../../lib/kinbot/people/teamUsage";
import { toast } from "../../../store";
import { Pill } from "../../ui";
import { Select } from "../Select";
import { Target } from "../SettingRows";
import { BoneRows, Empty, ErrorNote, Note, Section } from "../finish";
import { PersonBadge, roleName } from "./PeopleParts";

export function TeamUsageSection() {
  const orgId = useOrganizations((state) => state.current);
  const list = useOrganizations((state) => state.list);
  const asPerson = usePerson((state) => state.person !== null);
  const personRole = useMyRole();
  const membership = useMembership();
  const role: Role | null = asPerson ? personRole : "owner";
  const permissions = asPerson && membership ? permissionsOf(membership).org : null;
  const may = asPerson ? !!permissions?.usage : mayManagePeople(role);
  if (!orgId || !may) return <Empty title={t("teamUsage.notFound.title")}>{t("people.notFound.text")}</Empty>;
  const name = list?.find((org) => org.id === orgId)?.name ?? "";
  return <TeamUsage key={orgId} orgId={orgId} orgName={name} mayLimit={!permissions || permissions.usageLimits} />;
}

type Target = { scope: "org" } | { scope: "room"; id: string } | { scope: "person"; id: string };
const same = (a: Target | null, b: Target) =>
  !!a && a.scope === b.scope && (a.scope === "org" || a.id === (b as { id: string }).id);

function TeamUsage({ orgId, orgName, mayLimit }: { orgId: string; orgName: string; mayLimit: boolean }) {
  const [view, setView] = useState<OrgUsageView | null>(null);
  const [month, setMonth] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [refreshing, setRefreshing] = useState(true);
  const [editing, setEditing] = useState<Target | null>(null);
  const reading = useRef(0);

  const fetchView = useCallback(
    async (which: string | null, live: () => boolean) => {
      const mine = ++reading.current;
      try {
        const next = await peopleApi.usage(orgId, which);
        if (mine !== reading.current || !live()) return;
        showMoneyIn(next.display);
        setView(next);
        setFailed(false);
      } catch {
        if (mine === reading.current && live()) setFailed(true);
      } finally {
        if (mine === reading.current && live()) setRefreshing(false);
      }
    },
    [orgId],
  );
  useEffect(() => {
    let live = true;
    // oxlint-disable-next-line react/set-state-in-effect -- it sets state only once the gateway has answered
    void fetchView(month, () => live);
    return () => {
      live = false;
    };
  }, [fetchView, month]);
  const read = () => {
    setRefreshing(true);
    return fetchView(month, () => true);
  };

  const save = async (target: Target, name: string, limitUsd: number | null) => {
    const next = await peopleApi.setLimit(orgId, {
      scope: target.scope,
      ...("id" in target ? { id: target.id } : {}),
      limitUsd,
    });
    // The answer is this month's: a read of another month still on its way must not replace it, and the selector follows it.
    reading.current += 1;
    showMoneyIn(next.display);
    setView(next);
    setRefreshing(false);
    if (month !== null && month !== next.month) setMonth(next.current ? null : next.month);
    setEditing(null);
    toast(t(limitUsd === null ? "teamUsage.cleared" : "teamUsage.saved", { name }));
  };

  if (!view)
    return (
      <Frame
        bar={
          failed ? (
            <ErrorNote
              title={t("teamUsage.error.title")}
              onRetry={() => void read()}
              retry={t("teamUsage.retry")}
              busy={refreshing}
            >
              {t("teamUsage.error.text")}
            </ErrorNote>
          ) : (
            <div aria-busy="true" aria-label={t("teamUsage.loading")}>
              <BoneRows rows={4} lead="tile" end={3} />
            </div>
          )
        }
      />
    );

  showMoneyIn(view.display);
  const live = view.current;
  const people = view.people;
  // Nothing spent by anyone: the organization, whatever the people are, has no use to show yet.
  const empty = view.org.tokens === 0;
  // (stage 4) The rooms a custom role doesn't read are one line, with no name and no limit of its own.
  const otherRooms: UsageLine | null = view.otherRooms
    ? { ...view.otherRooms, limitUsd: null, ratio: null, state: view.otherRooms.usd > 0 ? "ok" : "none" }
    : null;
  const roomsPeak = peakOf(otherRooms ? [...view.rooms, otherRooms] : view.rooms);
  /** Whether the one looking may set this limit: their role says so, and (a custom role) it reaches that room or person. */
  const limitable = (target: Target) =>
    mayLimit &&
    (!view.limitable ||
      (target.scope === "org"
        ? view.limitable.org
        : (target.scope === "room" ? view.limitable.rooms : view.limitable.people).includes(target.id)));
  const peoplePeak = peakOf(people);

  const bar = (
    <div className="team-usage-bar">
      <label className="people-label" htmlFor="team-usage-month">
        {t("teamUsage.month")}
      </label>
      <Select<string>
        id="team-usage-month"
        aria-label={t("teamUsage.month")}
        value={view.month}
        options={view.months.map((value) => ({
          value,
          text: monthLabel(value),
          label:
            value === view.months[0] && value === currentOf(view)
              ? t("teamUsage.monthNow", { month: monthLabel(value) })
              : monthLabel(value),
        }))}
        onChange={(value) => setMonth(value)}
      />
      <span className="people-quiet" data-testid="resets">
        {live ? t("teamUsage.resets", { date: resetDay(view.resetsAt, view.zone) }) : t("teamUsage.pastMonth")}
      </span>
      {(refreshing || failed) && (
        <span className="people-quiet" role="status">
          {failed ? (
            <button type="button" className="team-link" onClick={() => void read()}>
              {t("teamUsage.retry")}
            </button>
          ) : (
            t("teamUsage.updating")
          )}
        </span>
      )}
    </div>
  );

  return (
    <Frame bar={bar}>
      {live && view.limitsUnknown && (
        <Note tone="danger" title={t("teamUsage.unknown.title")} data-testid="limits-unknown">
          {t("teamUsage.unknown.text")}
        </Note>
      )}
      {live && needsAttention(view.org) && (
        <Note
          tone={view.org.state === "limit" ? "danger" : "warn"}
          title={t(view.org.state === "limit" ? "teamUsage.state.limit" : "teamUsage.state.warn")}
          data-testid="org-banner"
        >
          {view.org.state === "limit"
            ? t("teamUsage.banner.limit", { what: t("teamUsage.what.org"), date: resetDay(view.resetsAt, view.zone) })
            : t("teamUsage.banner.warn", { what: t("teamUsage.what.org"), percent: percentOf(view.org) ?? 0 })}
        </Note>
      )}

      <article className="team-org" data-tone={toneOf(view.org.state)} data-testid="org-card" aria-label={orgName}>
        <header>
          <span className="people-label">{t("teamUsage.org.kicker")}</span>
          <h3 className="people-subtitle">{orgName}</h3>
        </header>
        <Figures line={view.org} live={live} />
        <Meter line={view.org} peak={view.org.usd} name={orgName} />
        <div className="team-org-end">
          <LimitControl
            name={orgName}
            line={view.org}
            live={live}
            locked={!limitable({ scope: "org" })}
            open={same(editing, { scope: "org" })}
            onOpen={(on) => setEditing(on ? { scope: "org" } : null)}
            onSave={(limit) => save({ scope: "org" }, orgName, limit)}
          />
        </div>
        {view.org.estimate && <Estimate unpriced={view.org.unpricedTokens} />}
      </article>

      {empty ? (
        <Empty mood="happy" title={t("teamUsage.none.title")}>
          {t("teamUsage.none.text")}
        </Empty>
      ) : (
        <>
          <Section title={t("teamUsage.rooms")} hint={t("teamUsage.rooms.count", { count: view.rooms.length })}>
            <div className="team-list settings-card" role="list">
              {view.rooms.map((room) => (
                <UsageRow
                  key={room.roomId}
                  id={`room-${room.roomId}`}
                  name={room.name}
                  line={room}
                  peak={roomsPeak}
                  live={live}
                  locked={!limitable({ scope: "room", id: room.roomId })}
                  open={same(editing, { scope: "room", id: room.roomId })}
                  onOpen={(on) => setEditing(on ? { scope: "room", id: room.roomId } : null)}
                  onSave={(limit) => save({ scope: "room", id: room.roomId }, room.name, limit)}
                />
              ))}
              {otherRooms && (
                <UsageRow
                  id="room-other"
                  name={t("teamUsage.otherRooms")}
                  line={otherRooms}
                  peak={roomsPeak}
                  live={live}
                  locked
                  open={false}
                  onOpen={() => {}}
                  onSave={async () => {}}
                />
              )}
            </div>
          </Section>
          <Section title={t("teamUsage.people")} hint={t("teamUsage.people.count", { count: people.length })}>
            <div className="team-list settings-card" role="list">
              {people.map((person) => (
                <UsageRow
                  key={person.personId}
                  id={`person-${person.personId}`}
                  name={person.name || "—"}
                  lead={<PersonBadge name={person.name || "?"} color={null} size={32} />}
                  detail={
                    person.removed
                      ? t("teamUsage.removed")
                      : (person.roleName ?? (person.role ? roleName(person.role) : undefined))
                  }
                  line={person}
                  peak={peoplePeak}
                  live={live && !person.removed}
                  locked={!limitable({ scope: "person", id: person.personId })}
                  open={same(editing, { scope: "person", id: person.personId })}
                  onOpen={(on) => setEditing(on ? { scope: "person", id: person.personId } : null)}
                  onSave={(limit) => save({ scope: "person", id: person.personId }, person.name, limit)}
                />
              ))}
            </div>
            {view.other.usd > 0 && (
              <p className="people-quiet team-other" data-testid="other">
                <b>{t("teamUsage.other")}.</b> {t("teamUsage.other.text", { amount: moneyText(view.other.usd) })}
              </p>
            )}
          </Section>
        </>
      )}
      <p className="people-quiet team-foot">{t("teamUsage.footnote")}</p>
    </Frame>
  );
}

/** The two rows of this section the settings page knows (the month, and the limits); each state of the page keeps both in place. */
function Frame({ bar, children }: { bar: ReactNode; children?: ReactNode }) {
  return (
    <div className="team-usage kf-enter" data-testid="team-usage">
      <Target id="team-usage.month">{bar}</Target>
      <Target id="team-usage.limits" className="team-usage-body">
        {children}
      </Target>
    </div>
  );
}

/** The month the gateway is in now: the first of `months` (newest first) is it when the view is of it. */
const currentOf = (view: OrgUsageView) => (view.current ? view.month : (view.months[0] ?? view.month));

/** The amount, the limit and the share, in one line of figures. */
function Figures({ line, live }: { line: UsageLine; live: boolean }) {
  const percent = percentOf(line);
  return (
    <p className="team-figures tabular" data-tone={toneOf(line.state)}>
      <b>{moneyText(line.usd)}</b>
      {live && line.limitUsd !== null ? (
        <span>
          {" "}
          {t("teamUsage.ofLimit", { limit: limitText(line.limitUsd) })}
          {percent !== null && ` · ${t("teamUsage.percent", { percent })}`}
        </span>
      ) : (
        <span> {t("teamUsage.usedWord")}</span>
      )}
    </p>
  );
}

/** A fixed-width bar: amber near the limit, red at it. */
function Meter({ line, peak, name }: { line: UsageLine; peak: number; name: string }) {
  const percent = barPercent(line, peak);
  return (
    <div
      className="kf-meter team-meter"
      data-tone={meterTone(line.state)}
      role="meter"
      aria-label={name}
      aria-valuenow={percent}
      aria-valuemin={0}
      aria-valuemax={100}
    >
      <span style={{ ["--value" as string]: Math.min(100, Math.max(line.usd > 0 ? 2 : 0, percent)) }} />
    </div>
  );
}

function Estimate({ unpriced }: { unpriced: number }) {
  return (
    <p className="people-quiet team-estimate" data-testid="estimate">
      <span className="kf-chip" data-tone="warn" title={t("teamUsage.estimate.hint")}>
        {t("teamUsage.estimate")}
      </span>{" "}
      {t("teamUsage.estimate.hint")}
      {unpriced > 0 && ` ${t("teamUsage.unpriced", { tokens: fmt.number(unpriced) })}`}
    </p>
  );
}

function UsageRow({
  id,
  name,
  lead,
  detail,
  line,
  peak,
  live,
  locked,
  open,
  onOpen,
  onSave,
}: {
  id: string;
  name: string;
  lead?: ReactNode;
  detail?: string | undefined;
  line: UsageLine;
  peak: number;
  live: boolean;
  /** Their role sees the use but sets no limits. */
  locked: boolean;
  open: boolean;
  onOpen: (open: boolean) => void;
  onSave: (limitUsd: number | null) => Promise<void>;
}) {
  const tone = live ? toneOf(line.state) : line.usd > 0 ? "ok" : "neutral";
  return (
    <div className="team-row" role="listitem" data-tone={tone} data-testid={id}>
      <div className="team-row-main">
        {lead}
        <span className="team-row-name">
          <b title={name}>{name}</b>
          {detail && <i>{detail}</i>}
        </span>
        <Meter line={live ? line : { ...line, ratio: null }} peak={peak} name={name} />
        <span className="team-row-amount tabular">
          {moneyText(line.usd)}
          {line.estimate && (
            <abbr className="team-est" title={t("teamUsage.estimate.hint")}>
              ~
            </abbr>
          )}
        </span>
        <LimitControl
          name={name}
          line={line}
          live={live}
          locked={locked}
          open={open}
          onOpen={onOpen}
          onSave={onSave}
          compact
        />
      </div>
      {open && <LimitEditor name={name} line={line} onClose={() => onOpen(false)} onSave={onSave} />}
    </div>
  );
}

/** The chip that says the limit (or offers to set one), and "Raise" when the bots have stopped or are about to. */
function LimitControl({
  name,
  line,
  live,
  locked,
  open,
  onOpen,
  onSave,
  compact,
}: {
  name: string;
  line: UsageLine;
  live: boolean;
  locked: boolean;
  open: boolean;
  onOpen: (open: boolean) => void;
  onSave: (limitUsd: number | null) => Promise<void>;
  compact?: boolean;
}) {
  if (!live) return compact ? <span className="team-chip-slot" /> : null;
  if (locked)
    return line.limitUsd === null ? (
      compact ? (
        <span className="team-chip-slot" />
      ) : null
    ) : (
      <span className="team-limit">
        <span className="kf-chip team-chip">{t("teamUsage.limit", { amount: limitText(line.limitUsd) })}</span>
      </span>
    );
  const raise = needsAttention(line) && line.limitUsd !== null;
  return (
    <span className="team-limit">
      {raise && (
        <Pill
          variant="soft"
          className="team-raise"
          aria-label={t("teamUsage.raise.aria", { name })}
          onClick={() => {
            onOpen(true);
          }}
        >
          {t("teamUsage.raise")}
        </Pill>
      )}
      <button
        type="button"
        className="kf-chip team-chip"
        data-tone={line.state === "limit" ? "bad" : line.state === "warn" ? "warn" : undefined}
        aria-label={t("teamUsage.limit.aria", { name })}
        aria-expanded={open}
        onClick={() => onOpen(!open)}
      >
        {line.limitUsd === null ? (
          t("teamUsage.setLimit")
        ) : (
          <>
            {t("teamUsage.limit", { amount: limitText(line.limitUsd) })}
            <PencilIcon size={12} aria-hidden="true" />
          </>
        )}
      </button>
      {!compact && open && <LimitEditor name={name} line={line} onClose={() => onOpen(false)} onSave={onSave} />}
    </span>
  );
}

/** The field for one limit, in the unit the person counts in (Settings › Usage and limits). Empty saves "no limit". */
function LimitEditor({
  name,
  line,
  onClose,
  onSave,
}: {
  name: string;
  line: UsageLine;
  onClose: () => void;
  onSave: (limitUsd: number | null) => Promise<void>;
}) {
  const id = useId();
  const input = limitInput();
  // "Raise" opens on a higher number than the limit it has; "Set a limit" opens empty.
  const suggestion = line.limitUsd !== null && needsAttention(line) ? raisedLimit(line.limitUsd, line.usd) : null;
  const [text, setText] = useState(() => limitField(suggestion ?? line.limitUsd));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const parsed = input.parse(text);

  const save = async (value: number | null) => {
    setBusy(true);
    setError(null);
    try {
      await onSave(value);
    } catch (cause) {
      setError(peopleErrorText(cause));
      setBusy(false);
    }
  };
  const submit = () => {
    if (parsed === undefined) return setError(t("teamUsage.editor.invalid"));
    if (parsed === null && line.limitUsd === null) return onClose();
    void save(parsed);
  };
  return (
    <form
      className="team-editor"
      data-testid="limit-editor"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape") onClose();
      }}
    >
      <label htmlFor={id} className="people-label">
        {t("teamUsage.editor.label", { name })}
      </label>
      <div className="team-editor-line">
        <span className="kin-cap-input">
          {input.prefix && <span aria-hidden="true">{input.prefix}</span>}
          <input
            id={id}
            inputMode="decimal"
            autoComplete="off"
            autoFocus
            value={text}
            placeholder={t("teamUsage.noLimit")}
            aria-invalid={parsed === undefined || undefined}
            disabled={busy}
            onChange={(event) => {
              setText(event.target.value);
              setError(null);
            }}
          />
          {input.suffix && <span aria-hidden="true">{input.suffix}</span>}
        </span>
        <Pill type="submit" loading={busy} disabled={parsed === undefined}>
          {t("teamUsage.editor.save")}
        </Pill>
        {line.limitUsd !== null && (
          <Pill variant="soft" disabled={busy} onClick={() => void save(null)}>
            {t("teamUsage.editor.remove")}
          </Pill>
        )}
        <Pill variant="soft" disabled={busy} onClick={onClose}>
          {t("teamUsage.editor.cancel")}
        </Pill>
      </div>
      <p className="people-quiet">
        {t(unitHint())}
        {suggestion !== null && ` ${t("teamUsage.editor.suggest", { amount: limitText(suggestion) })}`}
      </p>
      {(error || parsed === undefined) && (
        <p role="alert" className="team-error">
          {error ?? t("teamUsage.editor.invalid")}
        </p>
      )}
    </form>
  );
}

// ---------- A person's own use (Settings › Account) ----------

/** What a person used this month in each organization, and the limit they have: theirs alone. */
export function OwnUsage() {
  const [view, setView] = useState<OwnUsageView | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    peopleApi
      .ownUsage()
      .then((next) => {
        if (!live) return;
        showMoneyIn(next.display);
        setView(next);
      })
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, []);
  if (failed && !view) return <p className="people-quiet">{t("teamUsage.own.error")}</p>;
  if (!view) return <BoneRows rows={1} lead="none" end={2} />;
  if (view.orgs.length === 0) return null;
  showMoneyIn(view.display);
  const day = resetDay(view.resetsAt, view.zone);
  return (
    <Section title={t("teamUsage.own.title")} hint={t("teamUsage.own.sub")} data-testid="own-usage">
      <div className="team-list settings-card" role="list">
        {view.orgs.map((org) => {
          const note = ownNote(org);
          const percent = percentOf(org);
          return (
            <div
              className="team-row team-own"
              role="listitem"
              key={org.orgId}
              data-tone={note.tone}
              data-testid={`own-${org.orgId}`}
            >
              <div className="team-row-main">
                <span className="team-row-name">
                  <b>{org.name}</b>
                  <i>
                    {org.limitUsd === null
                      ? t("teamUsage.own.noLimit")
                      : t("teamUsage.own.limit", { amount: limitText(org.limitUsd) })}
                  </i>
                </span>
                <Meter line={org} peak={org.usd} name={org.name} />
                <span className="team-row-amount tabular">
                  {org.usd === 0 && org.tokens === 0 ? "—" : moneyText(org.usd)}
                  {org.estimate && org.usd > 0 && (
                    <abbr className="team-est" title={t("teamUsage.estimate.hint")}>
                      ~
                    </abbr>
                  )}
                </span>
              </div>
              {org.tokens === 0 && <p className="people-quiet">{t("teamUsage.own.none")}</p>}
              {note.key && (
                <p
                  className={clsx("team-own-note")}
                  data-tone={note.tone}
                  role={note.tone === "danger" ? "alert" : "status"}
                >
                  {t(note.key, { date: day, percent: percent ?? 0 })}
                </p>
              )}
            </div>
          );
        })}
      </div>
    </Section>
  );
}
