// Organizations, stage 1 (#306; DESIGN.md 2026-12-14, Pencil section 44): the switcher at the top of the sidebar and of
// the phone's menu, making one, the corner notice when the one in view was deleted elsewhere, the page's skeleton while
// switching, an empty organization's first steps, and "Goes in: <organization>" where bots and rooms are made.
import { clsx } from "clsx";
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import {
  CheckIcon,
  ChevronsUpDownIcon,
  CircleAlertIcon,
  InfoIcon,
  LockIcon,
  PlugIcon,
  PlusIcon,
  RefreshCwIcon,
  SearchIcon,
  Settings2Icon,
  SparklesIcon,
  TriangleAlertIcon,
  UploadIcon,
} from "../../icons";
import { t } from "../../lib/i18n";
import { foldIncludes } from "../../../../shared/fold.mts";
import {
  botOrganization,
  firstOrganization,
  roomOrganization,
  initial,
  keepOrganization,
  LOGO_TYPES,
  manyOrganizations,
  MAX_LOGO_BYTES,
  ORG_COLORS,
  setOrganizationState,
  uploadLogo,
  useCurrentOrganization,
  useOrganizations,
  type OrgColor,
  type Organization,
} from "../../lib/kinbot/organizations";
import { pickable } from "../../lib/kinbot/providersModel";
import { useProviders } from "../../lib/kinbot/providers";
import { createOrganization, openDialog, openSettings, switchOrganization, useApp } from "../../store";
import { Avatar } from "../Avatar";
import { usePerson } from "../../lib/kinbot/people/personStore";
import { switchPersonOrganization } from "../../store/personSlice";
import { Modal, Pill } from "../ui";
import { ModalFooter } from "./ModalFooter";
import { Chip } from "./finish";
import { OrgAccountDialog } from "./OrgConnectionsDialogs";
import { useConnectionsOf } from "../../lib/kinbot/orgConnections";

/** Making an organization: one dialog for the whole app, opened from the switcher. */
export const openNewOrganization = () => setOrganizationState({ creating: true });
const closeNewOrganization = () => setOrganizationState({ creating: false });

/** An organization's mark: its logo, else its initial on its colour. */
export function OrgMark({
  org,
  size = 28,
  className,
}: {
  org: Pick<Organization, "name" | "color" | "logo">;
  size?: number;
  className?: string;
}) {
  return (
    <span
      aria-hidden="true"
      data-org-color={org.color}
      className={clsx("org-mark", org.logo && "org-mark-logo", className)}
      style={{ width: size, height: size, fontSize: Math.round(size * 0.46) }}
    >
      {org.logo ? <img src={org.logo} alt="" draggable={false} /> : initial(org.name)}
    </span>
  );
}

/** How many requests wait in each organization: a thread asking for approval or an answer, by its bot's organization. */
export function useOrgPending(): Map<string, number> {
  const allBots = useApp((s) => s.allBots);
  const threads = useApp((s) => s.threads);
  const state = useOrganizations();
  return useMemo(() => {
    const pending = new Map<string, number>();
    if (!manyOrganizations(state.list)) return pending;
    const byProject = new Map<string, string>();
    for (const bot of Object.values(allBots)) if (bot.projectId) byProject.set(bot.projectId, bot.slug);
    for (const thread of Object.values(threads)) {
      if (!thread.pendingRuntimeRequest || thread.archivedAt) continue;
      const slug = byProject.get(thread.projectId);
      const org = slug && botOrganization(slug, state);
      if (org) pending.set(org, (pending.get(org) ?? 0) + 1);
    }
    return pending;
  }, [allBots, threads, state]);
}

/**
 * The switcher. On a desktop it opens a list under itself; in the phone's menu (`inline`) the list opens in place and
 * pushes the menu down. `compact`: only the mark, for the sidebar's rail.
 */
export function OrgSwitcher({ inline, compact }: { inline?: boolean; compact?: boolean }) {
  const list = useOrganizations((s) => s.list);
  const current = useCurrentOrganization();
  const pending = useOrgPending();
  // Someone invited: only the organizations they are in, and no way to make or set one up (those are the server owner's).
  const asPerson = usePerson((state) => state.person !== null);
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const menuId = useId();
  useEffect(() => {
    if (!open) return;
    const away = (event: PointerEvent) => !box.current?.contains(event.target as Node) && setOpen(false);
    const key = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOpen(false);
      box.current?.querySelector<HTMLElement>(".org-trigger")?.focus();
    };
    window.addEventListener("pointerdown", away);
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("pointerdown", away);
      window.removeEventListener("keydown", key);
    };
  }, [open]);
  if (!list || !current) return null;
  const waitingElsewhere = [...pending].some(([id, count]) => id !== current.id && count > 0);
  const choose = (org: Organization) => {
    setOpen(false);
    if (org.id === current.id) return;
    if (asPerson) void switchPersonOrganization(org.id);
    else void switchOrganization(org.id);
  };
  // Arrow keys move between the rows of the list.
  const move = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    const items = [...(box.current?.querySelectorAll<HTMLElement>("[data-org-item]") ?? [])];
    const at = items.indexOf(document.activeElement as HTMLElement);
    items[(at + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus();
  };
  return (
    <div ref={box} className={clsx("org-switcher", inline && "org-switcher-inline", compact && "org-switcher-compact")}>
      <button
        type="button"
        className="org-trigger"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={t("org.switch", { name: current.name })}
        title={compact ? current.name : undefined}
        onClick={() => setOpen((was) => !was)}
      >
        <span key={current.id} className="kin-swap">
          <OrgMark org={current} size={compact ? 30 : 28} />
        </span>
        {!compact && (
          <span className="org-trigger-copy">
            <span key={current.id} className="org-name kin-swap" title={current.name}>
              {current.name}
            </span>
            <span className="org-kind">{t("org.kind")}</span>
          </span>
        )}
        {waitingElsewhere && (
          <i className="org-dot" role="img" aria-label={t("org.elsewhere")} title={t("org.elsewhere")} />
        )}
        {!compact && <ChevronsUpDownIcon size={15} className="org-chevrons" aria-hidden="true" />}
      </button>
      {open && (
        <div id={menuId} role="menu" aria-label={t("org.yours")} className="org-pop pop-in" onKeyDown={move}>
          {list.length > 1 && <div className="org-pop-head">{t("org.yours")}</div>}
          <div className="org-pop-list scroll-thin">
            {list.map((org) => {
              const waiting = org.id === current.id ? 0 : (pending.get(org.id) ?? 0);
              return (
                <button
                  key={org.id}
                  type="button"
                  role="menuitemradio"
                  aria-checked={org.id === current.id}
                  data-org-item=""
                  className="org-item"
                  onClick={() => choose(org)}
                >
                  <OrgMark org={org} size={30} />
                  <span className="org-item-copy">
                    <span className="org-name" title={org.name}>
                      {org.name}
                    </span>
                    <span className={clsx("org-item-detail", waiting > 0 && "org-item-waiting")}>
                      {waiting > 0
                        ? t("org.pending", { count: waiting })
                        : org.id === current.id && list.length > 3
                          ? t("org.current")
                          : asPerson
                            ? t("people.orgRooms", { count: org.rooms })
                            : t("org.counts", { bots: org.bots, rooms: org.rooms })}
                    </span>
                  </span>
                  {org.id === current.id ? (
                    <CheckIcon size={15} className="org-check" aria-hidden="true" />
                  ) : (
                    waiting > 0 && <i className="org-dot" aria-hidden="true" />
                  )}
                </button>
              );
            })}
          </div>
          {!asPerson && (
            <div className="org-pop-foot">
              <button
                type="button"
                role="menuitem"
                data-org-item=""
                className="org-item org-action"
                onClick={() => {
                  setOpen(false);
                  openNewOrganization();
                }}
              >
                <span className="org-plus" aria-hidden="true">
                  <PlusIcon size={15} />
                </span>
                {t("org.new")}
              </button>
              {list.length > 1 && (
                <button
                  type="button"
                  role="menuitem"
                  data-org-item=""
                  className="org-item org-action org-action-quiet"
                  onClick={() => {
                    setOpen(false);
                    openSettings("organization");
                  }}
                >
                  <span className="org-plus org-plus-bare" aria-hidden="true">
                    <Settings2Icon size={15} />
                  </span>
                  {t("org.configure")}
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** "The organization X was deleted": once, in a corner, gone by itself after 8 s. */
export function OrgDeletedNotice() {
  const name = useOrganizations((s) => s.deletedNotice);
  const list = useOrganizations((s) => s.list);
  useEffect(() => {
    if (!name) return;
    const timer = window.setTimeout(() => setOrganizationState({ deletedNotice: null }), 8_000);
    return () => window.clearTimeout(timer);
  }, [name]);
  if (!name) return null;
  return (
    <div role="status" className="org-notice pop-in">
      <span className="org-notice-icon" aria-hidden="true">
        <InfoIcon size={15} />
      </span>
      <span className="min-w-0 flex-1">
        <strong>{t("org.deleted.title", { name })}</strong>
        <span>{t("org.deleted.body", { first: firstOrganization(list)?.name ?? "" })}</span>
      </span>
      <Pill variant="ghost" onClick={() => setOrganizationState({ deletedNotice: null })}>
        {t("org.ok")}
      </Pill>
    </div>
  );
}

/** While switching: Home's blocks, the same size, shimmering. The sidebar stays as it is. */
export function OrgSwitching({ children }: { children: ReactNode }) {
  const switching = useOrganizations((s) => s.switching);
  const current = useCurrentOrganization();
  if (!switching) return <>{children}</>;
  return (
    <div
      className="org-skeleton shimmer-container"
      aria-busy="true"
      aria-label={t("org.opening", { name: current?.name ?? "" })}
    >
      <span className="kin-skeleton shimmer org-skeleton-title" />
      <span className="kin-skeleton shimmer org-skeleton-bar" />
      <span className="org-skeleton-pair">
        <span className="kin-skeleton shimmer" />
        <span className="kin-skeleton shimmer" />
      </span>
    </div>
  );
}

/**
 * Whether a usable AI account is there for the current organization: with one organization, the install's; with more,
 * the ones it connected (server/organization-connections.mts), or the first one's when the owner chose to share them
 * ("Same account as Personal"). Until the gateway answered, another organization has none.
 */
export function useOrgAccount(): { state: "connected" | "same" | "none"; names: string[] } {
  const providers = useApp((s) => s.providers);
  const states = useProviders((s) => s.list);
  const current = useCurrentOrganization();
  const many = useOrganizations((s) => manyOrganizations(s.list));
  const view = useConnectionsOf(many ? current?.id : null);
  const usable = pickable(providers, states).filter((provider) => provider.enabled);
  const mine = many ? usable.filter((provider) => view?.ai.ids.includes(provider.instanceId)) : usable;
  if (!mine.length) return { state: "none", names: [] };
  return {
    state: view?.ai.kind === "shared" ? "same" : "connected",
    names: mine.map((provider) => provider.displayName),
  };
}

/** Whether the current organization is a new one with no bot yet: its Home is the first steps. */
export function useOrgIsNew() {
  const current = useCurrentOrganization();
  const list = useOrganizations((s) => s.list);
  const empty = useApp((s) => Object.keys(s.bots).length === 0);
  return Boolean(current && !current.personal && manyOrganizations(list) && empty);
}

/** An empty organization's Home: two steps, then its bots start working. */
export function OrgFirstSteps() {
  const current = useCurrentOrganization();
  const list = useOrganizations((s) => s.list);
  const account = useOrgAccount();
  const [choosing, setChoosing] = useState(false);
  if (!current) return null;
  const first = firstOrganization(list);
  const ready = account.state !== "none";
  return (
    <section className="org-ready" aria-labelledby="org-ready-title">
      <header className="org-ready-head">
        <OrgMark org={current} size={64} className="org-ready-mark" />
        <span>
          <h1 id="org-ready-title">{t("org.ready.title", { name: current.name })}</h1>
          <p>{t("org.ready.lead")}</p>
        </span>
      </header>
      <ol className="org-steps">
        <li data-done={ready ? "" : undefined}>
          <span className="org-step-n">{ready ? <CheckIcon size={15} /> : 1}</span>
          <span className="org-step-copy">
            <strong>{t("org.ready.account")}</strong>
            <span>{t("org.ready.accountBody")}</span>
          </span>
          {ready ? (
            <Chip tone={account.state === "same" ? "warn" : "ok"} dot>
              {account.state === "same" ? t("org.ai.same", { first: first?.name ?? "" }) : t("org.ai.connected")}
            </Chip>
          ) : (
            <Pill onClick={() => setChoosing(true)}>
              <PlugIcon size={14} /> {t("org.ready.accountAction")}
            </Pill>
          )}
          {choosing && <OrgAccountDialog onClose={() => setChoosing(false)} />}
        </li>
        <li data-locked={ready ? undefined : ""}>
          <span className="org-step-n">2</span>
          <span className="org-step-copy">
            <strong>{t("org.ready.bot")}</strong>
            <span>{t("org.ready.botBody")}</span>
          </span>
          <Pill variant={ready ? "primary" : "soft"} disabled={!ready} onClick={() => openDialog("new-bot")}>
            <PlusIcon size={14} /> {t("org.ready.botAction")}
          </Pill>
        </li>
      </ol>
      <p className="org-separate">
        <InfoIcon size={14} aria-hidden="true" />
        {t("org.ready.separate", { first: first?.name ?? "" })}
      </p>
    </section>
  );
}

/** "Goes in: <organization> · Can't be moved later", where a bot or a room is made. Only with more than one. */
export function OrgWhere() {
  const list = useOrganizations((s) => s.list);
  const current = useCurrentOrganization();
  if (!current || !manyOrganizations(list)) return null;
  return (
    <div className="org-where">
      <OrgMark org={current} size={24} />
      <span className="org-where-name">{t("org.where", { name: current.name })}</span>
      <span className="org-where-fixed">{t("org.whereFixed")}</span>
    </div>
  );
}

/** In a room's member picker: the bots of the other organizations, greyed out, each saying whose it is. */
export function OtherOrgBots() {
  const allBots = useApp((s) => s.allBots);
  const bots = useApp((s) => s.bots);
  const state = useOrganizations();
  const current = useCurrentOrganization();
  if (!current || !manyOrganizations(state.list)) return null;
  const others = Object.values(allBots)
    .filter((bot) => !bots[bot.slug] && !bot.adopted)
    .toSorted((a, b) => a.name.localeCompare(b.name));
  return others.map((bot) => {
    const home = state.list?.find((org) => org.id === botOrganization(bot.slug, state));
    const why = t("org.otherBot", { name: home?.name ?? "", current: current.name });
    return (
      <span key={bot.slug} className="dlg-bot org-bot-locked" aria-disabled="true" title={why}>
        <Avatar shape={bot.shape} color={bot.color} picture={bot.avatarImage} size={48} state="idle" />
        <span className="dlg-bot-name">{bot.name}</span>
        <span className="dlg-bot-note">{why}</span>
        <span className="dlg-bot-mark" aria-hidden="true">
          <LockIcon size={14} />
        </span>
      </span>
    );
  });
}

/** Search's "<organization> | All", beside the field. Only with more than one organization. */
export function OrgSearchScope({
  everywhere,
  onChange,
}: {
  everywhere: boolean;
  onChange: (everywhere: boolean) => void;
}) {
  const list = useOrganizations((s) => s.list);
  const current = useCurrentOrganization();
  if (!current || !manyOrganizations(list)) return null;
  return (
    <span role="group" aria-label={t("org.search.scope")} className="org-scope">
      <button type="button" aria-pressed={!everywhere} onClick={() => onChange(false)} title={current.name}>
        {current.name}
      </button>
      <button type="button" aria-pressed={everywhere} onClick={() => onChange(true)}>
        {t("org.search.all")}
      </button>
    </span>
  );
}

/** "3 more results in Personal": bots, rooms and routines of another organization whose names match. */
export function OrgSearchMore({ needle, onAll }: { needle: string; onAll: () => void }) {
  const allBots = useApp((s) => s.allBots);
  const bots = useApp((s) => s.bots);
  const allRooms = useApp((s) => s.allRooms);
  const rooms = useApp((s) => s.rooms);
  const tasks = useApp((s) => s.tasks);
  const state = useOrganizations();
  const best = useMemo(() => {
    if (!manyOrganizations(state.list)) return null;
    const match = (text?: string | null) => foldIncludes(text, needle);
    const counts = new Map<string, number>();
    const add = (org: string | null) => org && counts.set(org, (counts.get(org) ?? 0) + 1);
    const outside = Object.values(allBots).filter((bot) => !bots[bot.slug]);
    for (const bot of outside) if (match(bot.name) || match(bot.label)) add(botOrganization(bot.slug, state));
    for (const room of Object.values(allRooms))
      if (!rooms[room.id] && (match(room.name) || match(room.description))) add(roomOrganization(room, state));
    const byProject = new Map(outside.map((bot) => [bot.projectId, bot.slug]));
    for (const task of tasks) {
      const slug = byProject.get(task.projectId);
      if (slug && (match(task.title) || match(task.prompt))) add(botOrganization(slug, state));
    }
    const [id, count] = [...counts].toSorted((a, b) => b[1] - a[1])[0] ?? [];
    const org = state.list?.find((one) => one.id === id);
    return org && count ? { name: org.name, count } : null;
  }, [needle, allBots, bots, allRooms, rooms, tasks, state]);
  if (!best) return null;
  return (
    <button type="button" className="org-more" style={{ order: 3 }} onClick={onAll}>
      <SearchIcon size={14} aria-hidden="true" />
      {t("org.search.more", { count: best.count, name: best.name })}
    </button>
  );
}

/** A logo picked from the disk, checked here first (type and size); the gateway checks the bytes again. */
export function logoProblem(file: File): string | null {
  if (!LOGO_TYPES.includes(file.type)) return t("org.logo.wrongType");
  if (file.size > MAX_LOGO_BYTES)
    return t("org.logo.tooBig", { size: Math.max(3, Math.round(file.size / (1024 * 1024))) });
  return null;
}

/** The colour swatches: eight, as radio buttons. */
export function OrgColors({
  value,
  onChange,
  disabled,
}: {
  value: OrgColor;
  onChange: (color: OrgColor) => void;
  disabled?: boolean;
}) {
  return (
    <div role="radiogroup" aria-label={t("org.color")} className="org-colors">
      {ORG_COLORS.map((color) => (
        <label key={color} className="org-swatch" data-org-color={color} title={t(`org.color.${color}`)}>
          <input
            type="radio"
            className="peer absolute inset-0 size-full cursor-pointer opacity-0"
            name="org-color"
            checked={value === color}
            disabled={disabled}
            aria-label={t(`org.color.${color}`)}
            onChange={() => onChange(color)}
          />
          {value === color && <CheckIcon size={15} aria-hidden="true" />}
        </label>
      ))}
    </div>
  );
}

/** The logo's button and its states: send, sending N%, change and remove, too big. */
export function LogoPicker({
  org,
  logo,
  progress,
  error,
  onPick,
  onRemove,
  disabled,
}: {
  org: Pick<Organization, "name" | "color" | "logo">;
  logo: string | null;
  progress: number | null;
  error: string | null;
  onPick: (file: File) => void;
  onRemove?: () => void;
  disabled?: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className="org-logo-row">
      <input
        ref={input}
        type="file"
        accept={LOGO_TYPES.join(",")}
        hidden
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          if (file) onPick(file);
        }}
      />
      {progress !== null ? (
        <span className="org-uploading" role="status">
          {t("org.logo.uploading", { percent: progress })}
        </span>
      ) : (
        <Pill variant="soft" disabled={disabled} onClick={() => input.current?.click()}>
          <UploadIcon size={14} />{" "}
          {error ? t("org.logo.other") : logo || org.logo ? t("org.logo.change") : t("org.logo.upload")}
        </Pill>
      )}
      {error ? (
        <span className="org-field-error" role="alert">
          <CircleAlertIcon size={13} aria-hidden="true" />
          {error}
        </span>
      ) : logo || org.logo ? (
        onRemove && (
          <Pill variant="ghost" disabled={disabled || progress !== null} onClick={onRemove}>
            {t("org.logo.remove")}
          </Pill>
        )
      ) : (
        progress === null && <span className="org-optional">{t("org.logo.optional")}</span>
      )}
    </div>
  );
}

/** Nova organização: name, optional logo, colour. Errors in place; a failed save keeps everything and offers Try again. */
export function NewOrganizationDialog() {
  const open = useOrganizations((s) => s.creating);
  if (!open) return null;
  return <NewOrganization onClose={closeNewOrganization} />;
}

function NewOrganization({ onClose }: { onClose: () => void }) {
  const list = useOrganizations((s) => s.list) ?? [];
  const [name, setName] = useState("");
  const [color, setColor] = useState<OrgColor>(() => ORG_COLORS[list.length % ORG_COLORS.length]);
  const [logo, setLogo] = useState<{ file: File; url: string } | null>(null);
  const [logoError, setLogoError] = useState<string | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [nameError, setNameError] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const titleId = useId();
  useEffect(
    () => () => {
      if (logo) URL.revokeObjectURL(logo.url);
    },
    [logo],
  );
  const clean = name.replace(/\s+/g, " ").trim();
  const taken = (value: string) =>
    list.some((org) => org.name.localeCompare(value, undefined, { sensitivity: "accent" }) === 0);
  const submit = async () => {
    if (!clean) return setNameError(t("org.name.empty"));
    if (taken(clean)) return setNameError(t("org.name.taken"));
    setBusy(true);
    setFailed(false);
    try {
      const made = await createOrganization({ name: clean, color });
      if (logo) {
        setProgress(0);
        const withLogo = await uploadLogo(made.id, logo.file, setProgress).catch(() => null);
        if (withLogo) keepOrganization(withLogo);
      }
      onClose();
    } catch (error) {
      const status = (error as { status?: number }).status;
      if (status === 409) setNameError(t("org.name.taken"));
      else if (status === 400) setNameError((error as Error).message);
      else setFailed(true);
    } finally {
      setBusy(false);
      setProgress(null);
    }
  };
  const preview = { name: clean || "?", color, logo: logo?.url ?? null };
  return (
    <Modal
      onClose={onClose}
      bare
      label={t("org.new")}
      className="w-[min(calc(var(--screen-w)*0.94),520px)]"
      initialFocus={field}
    >
      <form
        className="org-form"
        aria-labelledby={titleId}
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <header className="org-form-head">
          <OrgMark org={preview} size={44} className="kin-swap" key={`${color}${preview.logo}`} />
          <span>
            <h2 id={titleId}>{t("org.new")}</h2>
            <p>{t("org.create.lead")}</p>
          </span>
        </header>
        <label className="org-label" htmlFor={`${titleId}-name`}>
          {t("org.name")}
        </label>
        <input
          ref={field}
          id={`${titleId}-name`}
          className="kf-input org-input"
          value={name}
          maxLength={60}
          placeholder={t("org.name.placeholder")}
          aria-invalid={nameError ? true : undefined}
          aria-describedby={nameError ? `${titleId}-error` : undefined}
          disabled={busy}
          onChange={(event) => {
            setName(event.currentTarget.value);
            setNameError(null);
          }}
        />
        {nameError && (
          <p id={`${titleId}-error`} className="org-field-error" role="alert">
            <CircleAlertIcon size={13} aria-hidden="true" />
            {nameError}
          </p>
        )}
        <span className="org-label">{t("org.logo")}</span>
        <LogoPicker
          org={preview}
          logo={logo?.url ?? null}
          progress={progress}
          error={logoError}
          disabled={busy}
          onPick={(file) => {
            const problem = logoProblem(file);
            setLogoError(problem);
            setLogo(problem ? null : { file, url: URL.createObjectURL(file) });
          }}
          onRemove={() => setLogo(null)}
        />
        <span className="org-label">{t("org.color")}</span>
        <span className="org-hint">{t("org.color.hint")}</span>
        <OrgColors value={color} onChange={setColor} disabled={busy} />
        <p className="org-note">
          <SparklesIcon size={15} aria-hidden="true" />
          {t("org.create.note")}
        </p>
        {failed && (
          <p className="org-failed" role="alert">
            <TriangleAlertIcon size={15} aria-hidden="true" />
            {t("org.create.failed")}
          </p>
        )}
        <ModalFooter>
          <Pill variant="ghost" onClick={onClose} disabled={busy}>
            {t("words.cancel")}
          </Pill>
          <Pill type="submit" loading={busy}>
            {failed && <RefreshCwIcon size={14} />}
            {failed ? t("words.tryAgain") : t("org.create.submit")}
          </Pill>
        </ModalFooter>
      </form>
    </Modal>
  );
}

/** The organization's name as it is shown, for a row that says where something else is. */
export function useOrgName(id: string | null) {
  return useOrganizations((s) => s.list?.find((org) => org.id === id)?.name ?? "");
}

// ---------- Profiles (beta) became organizations ----------
/** The notice on top of the profiles: what an organization is, and that profiles keep working until moved. */
export function ProfilesBecameOrganizations() {
  return (
    <div className="org-profiles-note">
      <span className="org-profiles-icon" aria-hidden="true">
        <SparklesIcon size={18} />
      </span>
      <span>
        <strong>{t("org.profiles.title")}</strong>
        <span>{t("org.profiles.body")}</span>
      </span>
    </div>
  );
}

/** What moving a profile will do. */
export function WhenProfileMoves() {
  return (
    <div className="org-when">
      <strong>{t("org.profiles.whenMoving")}</strong>
      <ul>
        {(["org.profiles.step1", "org.profiles.step2", "org.profiles.step3"] as const).map((key) => (
          <li key={key}>
            <CheckIcon size={14} aria-hidden="true" />
            {t(key)}
          </li>
        ))}
      </ul>
    </div>
  );
}
