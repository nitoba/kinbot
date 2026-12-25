import { ScrollStrip } from "./kinbot/ScrollStrip";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, ReactNode } from "react";
import {
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ExternalLinkIcon,
  PlugIcon,
  PlusIcon,
  RefreshCwIcon,
  SearchIcon,
  SearchXIcon,
  ShieldCheckIcon,
} from "../icons";
import { t } from "../lib/i18n";
import { Modal, Pill, Switch } from "./ui";
import { Bone, Chip, Empty, ErrorNote, Loading, Note, Row, Rows, Tile } from "./kinbot/finish";
import { BotsOn, Faces } from "./kinbot/ConnectorParts";
import { useExecutorBots } from "./kinbot/useExecutorBots";
import { connectingMeans } from "../lib/kinbot/toolAccess";
import { ProgramsNote } from "./kinbot/ProgramsNote";
import { SkillsDialog } from "./SkillsDialog";
import { watchProviderData } from "../lib/providerData";
import { parseSkills, type ProviderSkill } from "../lib/skillsApi";
import { openDialog, openSettings, useApp } from "../store"; // openSettings
import { AppIcon } from "./AppIcon";
import { appAction, appDoes, appLine, appTint, appTone, loginsNote } from "../lib/kinbot/connectApps"; // The app cards (delivery 8)
import {
  executorApi,
  executorConnectionConfirmed as confirmed,
  type CatalogEntry,
  type ExecutorAccount,
  type ExecutorApp,
  type ExecutorConnection,
  type ExecutorRequirement,
  type ExecutorStatus,
} from "../lib/executor";
import { ModalFooter } from "./kinbot/ModalFooter"; // The shared dialog footer
import { useServerOwnerOnly } from "../lib/kinbot/people/serverOwnerOnly";
import { foldIncludes } from "../../../shared/fold.mts";

type View =
  | { kind: "catalog"; entry: CatalogEntry }
  | { kind: "list" }
  | { kind: "app"; app: ExecutorApp }
  | { kind: "connection"; connection: ExecutorConnection; app: ExecutorApp | null; reconnect?: ExecutorAccount };
const statusLabel = (app: ExecutorApp) => t(`apps.status.${app.status}`);
const ACTIONS = {
  Manage: "apps.action.manage",
  Reconnect: "apps.action.reconnect",
  Connect: "apps.action.connect",
} as const;
const actionLabel = (app: ExecutorApp) => t(ACTIONS[appAction(app)]);
const ACRONYMS = new Set(["ai", "api", "crm", "erp", "hr", "it", "seo", "sql"]);
/** Executor's categories are lowercase slugs; the catalog displays them as titles. */
const categoryLabel = (name: string) =>
  name.replace(/\p{L}+/gu, (word) => (ACRONYMS.has(word) ? word.toUpperCase() : word[0].toUpperCase() + word.slice(1)));

/** An app's card glows in the app's own colour where a person knows it (Gmail's red), like its tile on the Connectors page. */
const glow = (name: string) => {
  const tint = appTint(name);
  return tint ? { "data-glow": "", style: { "--tint": tint } as CSSProperties } : {};
};

const message = (error: unknown) => (error instanceof Error ? error.message : t("apps.failed"));
const CATALOG_PAGE_SIZE = 30;

export function ConnectApps({
  onClose = () => openDialog(null),
  onBack,
  initialUrl,
  initialApp,
}: {
  onClose?: () => void;
  onBack?: () => void;
  initialUrl?: string;
  /** Opens straight on this app, by its id. */
  initialApp?: string;
} = {}) {
  // (custom roles) Somebody whose role manages the apps: no skills and no choice of bots, which are the server owner's.
  const role = useServerOwnerOnly();
  const bot = useApp((s) => (s.selected ? s.bots[s.selected] : null));
  const [skillsOpen, setSkillsOpen] = useState(false);
  const [skills, setSkills] = useState<ProviderSkill[]>([]);
  useEffect(() => {
    if (role) return;
    return watchProviderData(
      (value) => {
        try {
          setSkills(parseSkills(value, bot?.workspaceRoot ?? null));
        } catch {
          setSkills([]);
        }
      },
      () => setSkills([]),
      bot?.mainThreadId ?? null,
    );
  }, [bot?.workspaceRoot, bot?.mainThreadId, role]);
  const [status, setStatus] = useState<ExecutorStatus | null>(null);
  const [statusError, setStatusError] = useState("");
  const [statusPending, setStatusPending] = useState(true);
  const [view, setView] = useState<View>({ kind: "list" });
  const [query, setQuery] = useState("");
  const matchingSkills = skills.filter((skill) =>
    [skill.title, skill.name, skill.description].some((value) => foldIncludes(value, query)),
  );
  const [category, setCategory] = useState("");
  const [shelf, setShelf] = useState(false);
  const catalogScroll = useRef<HTMLDivElement>(null);
  const homeScroll = useRef(0);
  const detailScroll = useRef(0);
  const restoreScroll = useRef<number | null>(null);
  const [connectedOnly, setConnectedOnly] = useState(false);
  const [installedOnly, setInstalledOnly] = useState(false);
  const [visibleCount, setVisibleCount] = useState(CATALOG_PAGE_SIZE);
  const [catalog, setCatalog] = useState<CatalogEntry[] | null>(null);
  const [catalogError, setCatalogError] = useState("");
  const [catalogAttempt, setCatalogAttempt] = useState(0);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  /** The app a sign-in just connected: its card lights up once when the list comes back. */
  const [fresh, setFresh] = useState<string | null>(null);
  const executorBots = useExecutorBots(!role && Boolean(status?.hasToken));
  const alive = useRef(true),
    generation = useRef(0),
    operation = useRef<symbol | null>(null),
    statusRevision = useRef(0),
    readRevision = useRef(0),
    appRevision = useRef(0);
  const appUpdates = useRef(new Map<string, ExecutorApp>());
  const viewRef = useRef(view);
  viewRef.current = view;

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      generation.current++;
    };
  }, []);
  const navigate = (next: View) => {
    generation.current++;
    readRevision.current++;
    operation.current = null;
    setBusy(null);
    setError("");
    setView(next);
  };
  const refresh = async () => {
    const revision = ++statusRevision.current;
    const appsAtStart = appRevision.current;
    setStatusPending(true);
    try {
      const next = await executorApi.status();
      if (alive.current && statusRevision.current === revision) {
        setStatusError("");
        if (appsAtStart !== appRevision.current) {
          const merged = new Map(next.connections.map((app) => [app.id, app]));
          for (const app of appUpdates.current.values()) merged.set(app.id, app);
          setStatus({ ...next, connections: [...merged.values()] });
        } else {
          appUpdates.current.clear();
          setStatus(next);
        }
      }
    } catch (failure) {
      if (alive.current && statusRevision.current === revision) setStatusError(message(failure));
    } finally {
      if (alive.current && statusRevision.current === revision) setStatusPending(false);
    }
  };
  const publishApp = (app: ExecutorApp) => {
    appRevision.current++;
    appUpdates.current.set(app.id, app);
    setStatus((previous) =>
      previous
        ? {
            ...previous,
            connections: previous.connections.some((entry) => entry.id === app.id)
              ? previous.connections.map((entry) => (entry.id === app.id ? app : entry))
              : [...previous.connections, app],
          }
        : previous,
    );
  };
  async function perform<T>(label: string, task: () => Promise<T>, accept: (value: T) => void, reject?: () => void) {
    if (operation.current) return;
    const key = Symbol(),
      revision = generation.current;
    readRevision.current++;
    operation.current = key;
    setBusy(label);
    setError("");
    try {
      const value = await task();
      if (alive.current && revision === generation.current) accept(value);
      else reject?.();
    } catch (failure) {
      reject?.();
      if (alive.current && revision === generation.current) setError(message(failure));
    } finally {
      if (operation.current === key) {
        operation.current = null;
        if (alive.current) setBusy(null);
      }
    }
  }
  const showApp = (app: ExecutorApp) => {
    if (viewRef.current.kind === "list") detailScroll.current = catalogScroll.current?.scrollTop ?? 0;
    navigate({ kind: "app", app });
    void perform(
      "refresh",
      () => executorApi.app(app.id),
      (next) => {
        publishApp(next);
        setView({ kind: "app", app: next });
      },
    );
  };
  const loadLink = () => {
    if (initialApp)
      return void perform(
        "resolve",
        () => executorApi.app(initialApp),
        (app) => {
          publishApp(app);
          setView({ kind: "app", app });
        },
      );
    if (!initialUrl) return;
    void perform(
      "resolve",
      () => executorApi.resolve(initialUrl),
      (result) => {
        if (result.kind === "app") {
          publishApp(result.app);
          setView({ kind: "app", app: result.app });
        } else if (result.kind === "connection") {
          setView({ kind: "connection", connection: result.connection, app: null });
          const read = readRevision.current;
          void executorApi
            .app(result.connection.appId)
            .then((app) => {
              if (!alive.current || readRevision.current !== read) return;
              publishApp(app);
              setView((current) =>
                current.kind === "connection" && current.connection.id === result.connection.id
                  ? { ...current, app }
                  : current,
              );
            })
            .catch(() => {});
        } else setView({ kind: "list" });
      },
    );
  };
  useEffect(() => {
    void refresh();
  }, []);
  useEffect(() => {
    navigate({ kind: "list" });
    loadLink();
  }, [initialUrl, initialApp]);

  useEffect(() => {
    if (!status?.hasToken) return;
    const controller = new AbortController();
    setCatalog(null);
    setCatalogError("");
    executorApi
      .catalog("", controller.signal)
      .then((entries) => {
        if (!controller.signal.aborted) setCatalog(entries);
      })
      .catch((failure) => {
        if (!controller.signal.aborted) setCatalogError(message(failure));
      });
    return () => controller.abort();
  }, [status?.hasToken, catalogAttempt]);
  const categories = useMemo(
    () =>
      [...new Set((catalog ?? []).flatMap((entry) => (entry.category ? [entry.category] : [])))].sort((a, b) =>
        a.localeCompare(b),
      ),
    [catalog],
  );
  const matches = useMemo(() => {
    const search = query.trim();
    return (catalog ?? []).filter(
      (entry) =>
        (!category || category === "__all" || entry.category === category) &&
        (!search ||
          [entry.name, entry.id, entry.description, entry.category ?? ""].some((value) => foldIncludes(value, search))),
    );
  }, [catalog, query, category]);
  useEffect(() => setVisibleCount(CATALOG_PAGE_SIZE), [catalog, query, category]);

  const checkConnection = (current: Extract<View, { kind: "connection" }>) =>
    perform(
      "check",
      async () => {
        const connection = await executorApi.connection(current.connection);
        const app = await executorApi.app(connection.appId);
        return { connection, app };
      },
      ({ connection, app }) => {
        publishApp(app);
        setView({ ...current, connection, app });
      },
    );
  useEffect(() => {
    const check = () => {
      if (operation.current) return;
      const current = viewRef.current;
      if (
        current.kind === "connection" &&
        (current.connection.status === "pending" || current.connection.status === "completed")
      )
        void checkConnection(current);
      else if (current.kind === "app")
        void perform(
          "refresh",
          () => executorApi.app(current.app.id),
          (app) => {
            publishApp(app);
            setView({ kind: "app", app });
          },
        );
      else if (current.kind === "list") void refresh();
    };
    const visible = () => {
      if (document.visibilityState === "visible") check();
    };
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", visible);
    return () => {
      window.removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", visible);
    };
  }, []);

  const justConnected = view.kind === "connection" && confirmed(view.connection, view.app) ? view.app?.id : undefined;
  useEffect(() => {
    if (justConnected) setFresh(justConnected);
  }, [justConnected]);
  const connect = (app: ExecutorApp, requirement: ExecutorRequirement, account?: ExecutorAccount) => {
    if (operation.current) return;
    // Create only the direct sign-in popup in this user gesture, never a dashboard.
    const popup = window.open("about:blank", "_blank");
    if (popup) popup.opener = null;
    void perform(
      "connect",
      () => executorApi.connect(app.id, requirement, account),
      (connection) => {
        setView({ kind: "connection", connection, app, ...(account ? { reconnect: account } : {}) });
        if (connection.status === "pending") {
          if (popup) popup.location.href = connection.url;
        } else popup?.close();
      },
      () => popup?.close(),
    );
  };
  const back = () => {
    if (view.kind === "connection" && view.app) navigate({ kind: "app", app: view.app });
    else if (view.kind !== "list") {
      restoreScroll.current = detailScroll.current;
      navigate({ kind: "list" });
    } else if (shelf) {
      restoreScroll.current = homeScroll.current;
      setShelf(false);
      setCategory("");
      setConnectedOnly(false);
      setInstalledOnly(false);
    } else onBack?.();
  };
  useLayoutEffect(() => {
    if (view.kind === "list" && catalogScroll.current && restoreScroll.current !== null) {
      catalogScroll.current.scrollTop = restoreScroll.current;
      restoreScroll.current = null;
    }
  }, [view.kind, category, shelf]);
  const openShelf = (name: string) => {
    homeScroll.current = catalogScroll.current?.scrollTop ?? 0;
    restoreScroll.current = 0;
    setCategory(name);
    setShelf(true);
  };
  const retryList = () => {
    void refresh();
    setCatalogAttempt((attempt) => attempt + 1);
  };
  const retry = () => {
    if (view.kind === "app") showApp(view.app);
    else if (view.kind === "connection") void checkConnection(view);
    else if (initialUrl || initialApp) loadLink();
    else retryList();
  };
  const installed = (status?.connections ?? []).filter((app) => foldIncludes(app.name, query));
  const incompleteStatus =
    !!status?.error || !!status?.connections.some((app) => app.status === "unknown" || app.error);
  const connectedCount =
    !status?.hasToken || statusPending || statusError || incompleteStatus
      ? null
      : status.connections.filter((app) => appTone(app) === "connected").length;
  const installedFor = (entry: CatalogEntry) =>
    status?.connections.find((app) => app.id === entry.id || app.slug === entry.id) ??
    ((catalog ?? []).filter((item) => item.name.toLocaleLowerCase() === entry.name.toLocaleLowerCase()).length === 1
      ? status?.connections.find((app) => app.name.toLocaleLowerCase() === entry.name.toLocaleLowerCase())
      : undefined);
  const entryFor = (app: ExecutorApp) =>
    catalog?.find(
      (entry) =>
        entry.id === app.id || entry.id === app.slug || entry.name.toLocaleLowerCase() === app.name.toLocaleLowerCase(),
    );
  const addApp = (entry: CatalogEntry) =>
    void perform(
      `install:${entry.id}`,
      () => executorApi.install(entry),
      (app) => {
        publishApp(app);
        setView({ kind: "app", app });
      },
    );
  /** From the list there is no room to say what a new app takes from some bots, or gives them: then its page, which says it, comes first. */
  const addFromList = (entry: CatalogEntry) =>
    void connectingMeans([entry.id]).then(
      ({ bots, free }) => alive.current && (bots.length + free.length ? openEntry(entry) : addApp(entry)),
      () => alive.current && addApp(entry),
    );
  const openEntry = (entry: CatalogEntry) => {
    detailScroll.current = catalogScroll.current?.scrollTop ?? 0;
    navigate({ kind: "catalog", entry });
  };
  /** An app as a card. One that works is a whole button with the faces of the bots that use it; only one that needs the
   * person (to connect it, or to sign in again) carries a button of its own. */
  const appCard = (
    key: string,
    name: string,
    line: string,
    logo: ReactNode,
    app: ExecutorApp | undefined,
    entry?: CatalogEntry,
  ) => {
    const tone = app ? appTone(app) : "idle";
    const open = () => (app ? showApp(app) : entry && openEntry(entry));
    return (
      <div
        className="apps-row"
        key={key}
        data-tone={tone}
        data-fresh={app && fresh === app.id ? "" : undefined}
        {...glow(name)}
      >
        <button className="apps-row-main" onClick={open} aria-label={t("apps.open", { name })}>
          {logo}
          <span className="apps-row-copy">
            <span>{name}</span>
            <small>{line}</small>
          </span>
        </button>
        {tone === "connected" ? (
          <span className="apps-row-foot">
            {executorBots.label ? <BotsOn bots={executorBots.getting} label={executorBots.label} /> : <span />}
            <ChevronRightIcon size={17} aria-hidden="true" className="apps-row-chevron" />
          </span>
        ) : (
          <Pill
            variant="soft"
            disabled={busy !== null}
            loading={!app && entry ? busy === `install:${entry.id}` : false}
            onClick={() => (app ? showApp(app) : entry && addFromList(entry))}
            aria-label={app ? undefined : t("apps.connectNamed", { name })}
          >
            {app ? (
              actionLabel(app)
            ) : (
              <>
                <PlusIcon size={14} aria-hidden="true" /> {t("apps.action.connect")}
              </>
            )}
          </Pill>
        )}
      </div>
    );
  };
  const catalogRow = (entry: CatalogEntry) =>
    appCard(
      entry.id,
      entry.name,
      entry.description || entry.category || t("apps.integration"),
      <AppIcon name={entry.name} src={entry.icon} size={38} />,
      installedFor(entry),
      entry,
    );
  const installedRow = (app: ExecutorApp) => {
    const entry = entryFor(app);
    return appCard(
      app.id,
      app.name,
      appLine(app, entry?.description || statusLabel(app)),
      <AppIcon name={app.name} src={[app.icon, entry?.icon]} domain={app.domain} size={38} />,
      app,
      entry,
    );
  };
  const section = (name: string, entries: CatalogEntry[], all: () => void) =>
    entries.length > 0 && (
      <section className="apps-section" key={name}>
        <button className="apps-section-title" onClick={all}>
          {name}
          <ChevronRightIcon size={17} />
          <span>{t("apps.viewAll")}</span>
        </button>
        {entries.map(catalogRow)}
      </section>
    );
  const title =
    view.kind === "catalog" ? (
      view.entry.name
    ) : view.kind === "app" ? (
      view.app.name
    ) : view.kind === "connection" ? (
      (view.app?.name ?? t("apps.connectAccount"))
    ) : (
      <>
        {t("apps.title")}
        <span className="kin-apps-to">{bot ? ` ${t("apps.titleTo", { name: bot.name })}` : ""}</span>
      </>
    ); // "Connect apps to Atlas" on a desktop

  return (
    <>
      <Modal
        onClose={onClose}
        onBack={view.kind !== "list" || shelf || onBack ? back : undefined}
        /* Back is a chevron, never a second ×; a caller whose Back would only close passes no onBack */ backIcon={
          <ChevronLeftIcon size={20} />
        }
        title={view.kind === "list" ? title : <span className="sr-only">{title}</span>}
        className={`connect-apps-sheet w-[min(640px,calc(var(--screen-w)*0.96))] ${view.kind === "list" ? "h-[min(780px,calc(var(--screen-h)*0.9))]" : "connect-app-detail"}`}
        headerActions={
          view.kind === "list" && status?.hasToken ? (
            <Pill
              variant="soft"
              className="connected-count"
              disabled={connectedCount === null}
              onClick={() => {
                homeScroll.current = catalogScroll.current?.scrollTop ?? 0;
                restoreScroll.current = 0;
                setShelf(true);
                setInstalledOnly(false);
                setConnectedOnly(true);
              }}
              aria-pressed={connectedOnly}
            >
              {statusPending && connectedCount === null ? (
                <span className="shimmer-container inline-flex" aria-hidden="true">
                  <Bone width={72} height={9} radius={5} />
                </span>
              ) : connectedCount === null ? (
                t("apps.status.unknown")
              ) : (
                t("apps.connectedCount", { count: connectedCount })
              )}
            </Pill>
          ) : undefined
        }
      >
        {view.kind === "list" && (
          <p className="kin-modal-note kin-apps-note">{bot ? t("apps.lead", { name: bot.name }) : t("apps.leadAll")}</p>
        )}
        {/* The dialog's sentence */}
        {statusError && (
          <div className="apps-banner">
            <ErrorNote retry={t("apps.retry")} onRetry={retryList} busy={statusPending}>
              {t("apps.loadFailed", { error: statusError })}
            </ErrorNote>
          </div>
        )}
        {error && (
          <div className="apps-banner">
            <ErrorNote retry={t("apps.retry")} onRetry={retry} busy={busy !== null}>
              {error}
            </ErrorNote>
          </div>
        )}
        {!status && !statusError && (
          <Loading
            loading
            className="apps-loading"
            skeleton={initialUrl ? <DetailShape /> : <CatalogShape />}
            label={t("connectors.apps.loading")}
          >
            {null}
          </Loading>
        )}
        {status && (!status.configured || !status.hasToken) && (
          <div className="dialog-body grid flex-1 place-items-center px-5 py-10">
            <Empty
              art={
                <Tile size={56} tint="bot">
                  <PlugIcon size={26} />
                </Tile>
              }
              title={t("apps.setUp")}
              action={
                <Pill
                  className="max-md:h-11"
                  onClick={() => {
                    onClose();
                    openSettings("connectors");
                  }}
                >
                  {t("apps.openConnectors")}
                </Pill>
              }
            >
              {bot ? t("apps.setUpText", { name: bot.name }) : t("apps.setUpTextAll")}
            </Empty>
          </div>
        )}
        {/* No Executor yet: a way to set it up, not an empty list */}
        {status?.hasToken && view.kind === "list" && (
          <>
            {/* The search and the chips share one row on a desktop (foundations.css, .kin-apps-bar); a phone keeps them apart */}
            <div className="kin-apps-bar">
              <div className="apps-search kf-search">
                <SearchIcon size={16} aria-hidden="true" />
                <input
                  aria-label={t("apps.search")}
                  autoComplete="off"
                  autoCorrect="off"
                  spellCheck={false}
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder={
                    connectedOnly || installedOnly
                      ? t("apps.searchInstalled")
                      : t(role ? "roleConnectors.search" : "apps.searchAll")
                  }
                />
                {query && (
                  <button className="apps-search-clear" onClick={() => setQuery("")} aria-label={t("apps.clearSearch")}>
                    ×
                  </button>
                )}
              </div>
              {categories.length > 0 && (
                <ScrollStrip
                  outer={query.trim() ? "hidden" : undefined}
                  className="apps-filters"
                  role="tablist"
                  aria-label={t("apps.categories")}
                >
                  {["", ...categories].map((name) => (
                    <button
                      key={name}
                      role="tab"
                      aria-selected={!connectedOnly && category === name}
                      onClick={() => {
                        setCategory(name);
                        setConnectedOnly(false);
                        setInstalledOnly(false);
                        setShelf(false);
                        restoreScroll.current = 0;
                      }}
                    >
                      {!connectedOnly && category === name && (
                        <CheckIcon size={13} aria-hidden="true" className="apps-filter-check" />
                      )}
                      {name ? categoryLabel(name) : t("apps.all")}
                    </button>
                  ))}
                </ScrollStrip>
              )}
            </div>
            <div ref={catalogScroll} className="apps-catalog scroll-thin">
              {incompleteStatus && (
                <div className="apps-banner-in">
                  <Note
                    tone="warn"
                    action={
                      <Pill variant="soft" onClick={retryList} loading={statusPending}>
                        <RefreshCwIcon size={13} aria-hidden="true" /> {t("apps.retry")}
                      </Pill>
                    }
                  >
                    {t("apps.incomplete")}
                  </Note>
                </div>
              )}
              {catalogError && (
                <div className="apps-banner-in">
                  <ErrorNote retry={t("apps.retrySearch")} onRetry={retryList} busy={statusPending}>
                    {t("apps.searchFailed", { error: catalogError })}
                  </ErrorNote>
                </div>
              )}

              {connectedOnly || installedOnly ? (
                <section className="apps-section">
                  <h2 className="apps-section-title">{t("apps.installed")}</h2>
                  {installed.filter((app) => installedOnly || appTone(app) === "connected").map(installedRow)}
                  {connectedCount !== null &&
                    !installed.some((app) => installedOnly || appTone(app) === "connected") && (
                      <Empty
                        className="apps-empty"
                        art={
                          <Tile size={48}>
                            <PlugIcon size={22} />
                          </Tile>
                        }
                        title={query ? t("apps.noneMatch") : t("apps.noneYet")}
                      />
                    )}
                </section>
              ) : query.trim() || category ? (
                <section className="apps-section">
                  <h2 className="apps-section-title">
                    {category === "__all" ? t("apps.allApps") : category ? categoryLabel(category) : t("apps.results")}
                    {catalog && !catalogError && (
                      <span role="status">{t("apps.count", { count: matches.length })}</span>
                    )}
                  </h2>
                  {!catalog && !catalogError && (
                    <Loading loading className="apps-shape-in" skeleton={<CardsShape count={6} bare />}>
                      {null}
                    </Loading>
                  )}
                  {matches.slice(0, visibleCount).map(catalogRow)}
                  {catalog && !catalogError && !matches.length && !matchingSkills.length && (
                    <Empty
                      className="apps-empty"
                      art={
                        <Tile size={48}>
                          <SearchXIcon size={22} />
                        </Tile>
                      }
                      title={t("apps.noResults", { query: query.trim() })}
                      action={
                        query.trim() ? (
                          <Pill variant="soft" onClick={() => setQuery("")}>
                            {t("apps.clearSearch")}
                          </Pill>
                        ) : undefined
                      }
                    />
                  )}
                  {visibleCount < matches.length && (
                    <Pill variant="soft" onClick={() => setVisibleCount((count) => count + CATALOG_PAGE_SIZE)}>
                      {t("apps.more")}
                    </Pill>
                  )}
                </section>
              ) : (
                <>
                  {catalog?.length === 0 && (
                    <Empty
                      className="apps-empty"
                      art={
                        <Tile size={48}>
                          <PlugIcon size={22} />
                        </Tile>
                      }
                      title={t("apps.noneAvailable")}
                    />
                  )}
                  {installed.length > 0 && (
                    <section className="apps-section">
                      <button
                        className="apps-section-title"
                        onClick={() => {
                          homeScroll.current = catalogScroll.current?.scrollTop ?? 0;
                          restoreScroll.current = 0;
                          setShelf(true);
                          setConnectedOnly(false);
                          setInstalledOnly(true);
                        }}
                      >
                        {t("apps.yours")}
                        <ChevronRightIcon size={17} />
                        <span>{t("apps.viewAll")}</span>
                      </button>
                      {installed.slice(0, 4).map(installedRow)}
                    </section>
                  )}
                  {/* The catalog comes after what is yours: its shapes sit where it will be, so nothing above moves. */}
                  {!catalog && !catalogError && (
                    <Loading loading skeleton={<CardsShape count={3} />}>
                      {null}
                    </Loading>
                  )}
                  {section(t("apps.browse"), (catalog ?? []).slice(0, 4), () => openShelf("__all"))}
                  {categories.map((name) =>
                    section(
                      categoryLabel(name),
                      (catalog ?? []).filter((entry) => entry.category === name).slice(0, 3),
                      () => openShelf(name),
                    ),
                  )}
                </>
              )}
              {query.trim() && matchingSkills.length > 0 && (
                <section className="apps-section">
                  <button className="apps-section-title" onClick={() => setSkillsOpen(true)}>
                    {t("skills.noBot.title")}
                    <ChevronRightIcon size={17} />
                    <span>{t("apps.matches", { count: matchingSkills.length })}</span>
                  </button>
                  {matchingSkills.slice(0, 3).map((skill) => (
                    <button key={skill.key} className="apps-row-main apps-skill" onClick={() => setSkillsOpen(true)}>
                      <Tile size={36}>
                        <PlugIcon size={18} />
                      </Tile>
                      <span className="apps-row-copy">
                        <span>{skill.title}</span>
                        <small>
                          {skill.provider} · {skill.description}
                        </small>
                      </span>
                    </button>
                  ))}
                </section>
              )}
            </div>
            {/* The dialog's foot, desktop only */}
            <ModalFooter
              className="kin-apps-foot"
              note={
                <>
                  <span className="apps-foot-mark" aria-hidden="true">
                    <ShieldCheckIcon size={14} />
                  </span>
                  <span>
                    <strong>{loginsNote(status.backend)}.</strong> <span>{t("apps.loginsNever")}</span>
                  </span>
                </>
              }
            >
              <Pill variant="soft" onClick={onClose}>
                {t("tools.done")}
              </Pill>
            </ModalFooter>
          </>
        )}
        {status?.hasToken && view.kind === "catalog" && (
          <div className="apps-detail dialog-body scroll-thin">
            <AppHero
              name={view.entry.name}
              icon={view.entry.icon}
              description={view.entry.description}
              action={
                <Pill loading={busy !== null} onClick={() => addApp(view.entry)}>
                  <PlusIcon size={15} aria-hidden="true" /> {t("apps.action.connect")}
                </Pill>
              }
            />
            <ProgramsNote app={[view.entry.id]} className="apps-detail-note" />
            <p className="apps-detail-foot">
              <ShieldCheckIcon size={14} aria-hidden="true" />
              <span>
                {loginsNote(status.backend)}. {t("apps.loginsNever")}
              </span>
            </p>
          </div>
        )}
        {status?.hasToken && view.kind === "app" && (
          <div className="apps-detail apps-account-detail dialog-body scroll-thin">
            <AppHero
              name={view.app.name}
              icon={[view.app.icon, entryFor(view.app)?.icon]}
              domain={view.app.domain}
              description={appDoes(view.app.name, entryFor(view.app)?.description)}
              status={
                <Chip
                  dot
                  tone={
                    appTone(view.app) === "connected" ? "ok" : appTone(view.app) === "reconnect" ? "warn" : undefined
                  }
                >
                  {statusLabel(view.app)}
                </Chip>
              }
            />
            {view.app.error && (
              <Note tone="warn" className="apps-detail-note">
                {t("apps.accountsUnchecked")}
              </Note>
            )}
            {appTone(view.app) !== "connected" && <ProgramsNote app={[view.app.slug]} className="apps-detail-note" />}
            {executorBots.label && (
              <Rows className="apps-who">
                <Row
                  lead={
                    <span className="apps-who-faces">
                      <Faces bots={executorBots.getting} size={28} />
                    </span>
                  }
                  title={t("apps.page.who")}
                  detail={`${executorBots.label} · ${t("apps.page.whoNote")}`}
                  onClick={executorBots.choose}
                  aria-label={t("connectors.executor.chooseBots", { label: executorBots.label })}
                />
              </Rows>
            )}
            {view.app.status === "ready" && !view.app.requirements.length && (
              <Note tone="success" className="apps-detail-note">
                {t("apps.noAccountNeeded")}
              </Note>
            )}
            {view.app.requirements.map((requirement) => {
              const many = view.app.requirements.length > 1;
              const accounts = requirement.accounts;
              const link = (account: ExecutorAccount, on: boolean) =>
                void perform(
                  `link:${account.id}`,
                  () => executorApi.link(view.app.id, requirement, account, on),
                  (app) => {
                    publishApp(app);
                    setView({ kind: "app", app });
                  },
                );
              return (
                <section key={`${requirement.scope}:${requirement.id}`} className="apps-req">
                  <h3 className="apps-detail-head">
                    {many ? requirement.name : accounts.length > 1 ? t("apps.accounts") : t("apps.page.account")}
                  </h3>
                  <p className="apps-req-hint">
                    {requirement.scope === "user" ? t("apps.forYou") : t("apps.forEveryone")}
                    {accounts.length > 1 &&
                      ` · ${requirement.cardinality === "many" ? t("apps.chooseMany") : t("apps.chooseOne")}`}
                  </p>
                  <Rows className="apps-accounts">
                    {accounts.length === 0 && <p className="apps-req-none">{t("apps.noAccounts")}</p>}
                    {accounts.map((account) => {
                      const expired = account.signIn !== "saved";
                      return (
                        <Row
                          key={account.id}
                          data-linked={account.linked ? "" : undefined}
                          className="apps-account"
                          lead={
                            <span className="apps-account-face" style={glow(view.app.name).style}>
                              {account.name.trim().slice(0, 1).toUpperCase()}
                            </span>
                          }
                          title={<span className="apps-account-name">{account.name}</span>}
                          detail={
                            expired
                              ? t("connectors.status.needsSignIn")
                              : account.linked
                                ? t("apps.account.inUse")
                                : t("apps.account.notInUse")
                          }
                          detailTone={expired ? "warn" : undefined}
                          end={
                            expired ? (
                              <Pill
                                variant="soft"
                                disabled={busy !== null}
                                onClick={() => connect(view.app, requirement, account)}
                              >
                                {t("apps.action.reconnect")}
                              </Pill>
                            ) : (
                              <Switch
                                checked={account.linked}
                                onChange={(on) => link(account, on)}
                                label={t("apps.account.use", { name: account.name })}
                                busy={busy === `link:${account.id}`}
                                disabled={busy !== null}
                              />
                            )
                          }
                        />
                      );
                    })}
                    <Row
                      className="apps-account-add"
                      data-busy={busy === "connect" ? "" : undefined}
                      disabled={busy !== null}
                      lead={
                        <Tile size={38}>
                          <PlusIcon size={17} />
                        </Tile>
                      }
                      title={t("apps.newAccount")}
                      onClick={() => connect(view.app, requirement)}
                    />
                  </Rows>
                </section>
              );
            })}
            <p className="apps-detail-foot">
              <ShieldCheckIcon size={14} aria-hidden="true" />
              <span>
                {loginsNote(status.backend)}. {t("apps.loginsNever")}
              </span>
            </p>
          </div>
        )}
        {status?.hasToken && view.kind === "connection" && (
          <div className="apps-detail apps-flow dialog-body scroll-thin">
            {confirmed(view.connection, view.app) ? (
              <div role="status" className="apps-done kf-card" data-tone="success">
                <span className="apps-done-mark" aria-hidden="true">
                  <span className="apps-done-ring" />
                  {view.app ? (
                    <AppIcon name={view.app.name} src={view.app.icon} domain={view.app.domain} size={72} />
                  ) : (
                    <Tile size={72} tint="success">
                      <PlugIcon size={30} />
                    </Tile>
                  )}
                  <span className="apps-done-check">
                    <CheckIcon size={16} />
                  </span>
                </span>
                <h2 className="font-display">{t("signin.connected")}</h2>
                {view.app && <p>{t("apps.done.line", { name: view.app.name })}</p>}
              </div>
            ) : (
              <div
                className="apps-flow-card kf-card"
                data-tone={
                  view.connection.status === "expired" || view.connection.status === "cancelled" ? "warn" : undefined
                }
              >
                <Tile
                  size={44}
                  tint={view.connection.status === "expired" || view.connection.status === "cancelled" ? "warn" : "bot"}
                >
                  {view.app ? (
                    <AppIcon name={view.app.name} src={view.app.icon} domain={view.app.domain} />
                  ) : (
                    <PlugIcon size={20} />
                  )}
                </Tile>
                <div className="apps-flow-copy">
                  <h2>{t(`apps.flow.${view.connection.status}`)}</h2>
                  <p>
                    {view.connection.status === "pending"
                      ? t("apps.flow.pendingText")
                      : view.connection.status === "completed"
                        ? t("apps.flow.completedText")
                        : t("apps.flow.againText")}
                  </p>
                  {view.connection.error && (
                    <p role="status" className="apps-flow-attention">
                      {t("apps.flow.attention")}
                    </p>
                  )}
                  <div className="apps-flow-actions">
                    {view.connection.status === "pending" && (
                      <Pill onClick={() => window.open(view.connection.url, "_blank", "noopener,noreferrer")}>
                        {t("apps.flow.continue")} <ExternalLinkIcon size={13} aria-hidden="true" />
                      </Pill>
                    )}
                    <Pill
                      variant="soft"
                      onClick={() => void checkConnection(view)}
                      disabled={busy !== null && busy !== "check"}
                      loading={busy === "check"}
                    >
                      {t("tools.oauth.checkAgain")}
                    </Pill>
                    {(view.connection.status === "expired" || view.connection.status === "cancelled") && view.app && (
                      <Pill
                        disabled={busy !== null}
                        onClick={() => {
                          const requirement = view.app?.requirements.find(
                            (item) => item.id === view.connection.requirement && item.scope === view.connection.scope,
                          );
                          if (view.app && requirement) connect(view.app, requirement, view.reconnect);
                        }}
                      >
                        {t("sheet.startAgain")}
                      </Pill>
                    )}
                  </div>
                </div>
              </div>
            )}
            {view.app && (
              <Pill
                variant="ghost"
                className="apps-flow-back"
                onClick={() => {
                  if (view.app) showApp(view.app);
                }}
              >
                {t("apps.manageAccounts")}
                <ChevronRightIcon size={15} aria-hidden="true" />
              </Pill>
            )}
          </div>
        )}
      </Modal>
      {skillsOpen && <SkillsDialog initialQuery={query} onClose={() => setSkillsOpen(false)} />}
      {executorBots.dialog}
    </>
  );
}

/** The head of an app's page: its logo large, in a light of its own colour, its name, what it lets the bots do, its state. */
function AppHero({
  name,
  icon,
  domain,
  description,
  status,
  action,
}: {
  name: string;
  icon?: string | null | (string | null | undefined)[];
  domain?: string | null;
  description?: string;
  status?: ReactNode;
  /** The one thing to do with it, at the head's right. */
  action?: ReactNode;
}) {
  return (
    <div className="apps-hero kf-card" {...glow(name)} data-glow="">
      <span className="apps-hero-logo">
        <AppIcon name={name} src={icon} domain={domain} size={68} />
      </span>
      <span className="apps-hero-copy">
        <h2 className="font-display">{name}</h2>
        {description && <p>{description}</p>}
        {status && <span className="apps-hero-status">{status}</span>}
      </span>
      {action && <span className="apps-hero-action">{action}</span>}
    </div>
  );
}

/** Cards the size of the app cards, while the catalog comes. */
function CardsShape({ count, bare }: { count: number; bare?: boolean }) {
  return (
    <div className="apps-shape-section" aria-hidden="true">
      {!bare && (
        <span className="apps-shape-title">
          <Bone width={112} height={10} radius={5} />
        </span>
      )}
      {Array.from({ length: count }, (_, index) => (
        <div key={index} className="apps-shape-card">
          <span className="flex items-center gap-2.5">
            <Bone width={36} height={36} radius={10} />
            <span className="flex flex-1 flex-col gap-2">
              <Bone width={index % 2 ? 96 : 76} height={11} radius={5} />
              <Bone width="80%" height={9} radius={5} />
            </span>
          </span>
          <Bone width={96} height={32} radius={10} />
        </div>
      ))}
    </div>
  );
}

/** The whole list's shape while Executor answers: the search, the chips and the first cards. */
function CatalogShape() {
  return (
    <div className="apps-shape">
      <div className="apps-shape-bar">
        <Bone width={260} height={36} radius={11} />
        {[56, 84, 72, 64].map((width, index) => (
          <Bone key={index} width={width} height={30} radius={15} />
        ))}
      </div>
      <div className="apps-catalog">
        <CardsShape count={3} />
        <CardsShape count={3} />
      </div>
    </div>
  );
}

/** An app's page while it is found. */
function DetailShape() {
  return (
    <div className="apps-detail" aria-hidden="true">
      <div className="apps-hero kf-card">
        <Bone width={60} height={60} radius={16} />
        <span className="flex flex-1 flex-col gap-2.5">
          <Bone width={140} height={16} radius={7} />
          <Bone width="70%" height={10} radius={5} />
        </span>
      </div>
      <span className="apps-detail-head">
        <Bone width={72} height={10} radius={5} />
      </span>
      <div className="apps-req kf-card">
        <Bone width={120} height={11} radius={5} />
        <div className="mt-4 flex items-center gap-3">
          <Bone width={34} height={34} radius={10} />
          <Bone width={180} height={11} radius={5} />
        </div>
      </div>
    </div>
  );
}
