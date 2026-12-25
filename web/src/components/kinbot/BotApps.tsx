// A bot's Apps and tools ("Acesso fino", section 48 of the design): each app with None, Read only, Read and write or Custom;
// in Custom, each tool with No, Ask first or Yes. What the gateway enforces is what is drawn here.
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type { AppLevel, AppView, ToolAccessView, ToolLevel, ToolView } from "../../../../shared/tool-access.mts";
import {
  ChevronDownIcon,
  ChevronLeftIcon,
  CircleAlertIcon,
  LockIcon,
  ShieldAlertIcon,
  SparklesIcon,
  UnplugIcon,
  ZapIcon,
} from "../../icons";
import { t } from "../../lib/i18n";
import type { MessageKey } from "../../../../shared/i18n/index.mts";
import {
  getToolAccess,
  onToolAccessChange,
  removeAlways,
  resetToolAccess,
  setAppLevel,
  setNoLimits,
  setToolLevel,
} from "../../lib/kinbot/toolAccess";
import {
  describeScope,
  loadApprovalRules,
  removeApprovalRule,
  rulesOf,
  useApprovalRules,
} from "../../lib/kinbot/approvalRules";
import { useMayOpenSection } from "../../lib/kinbot/people/personStore";
import { openSettings, toast, useApp } from "../../store";
import { amountText } from "./CallApprovalCard";
import { AppIcon } from "../AppIcon";
import { Modal, Pill } from "../ui";
import { ModalFooter } from "./ModalFooter";
import { NoLimitsCard, NoLimitsConfirm } from "./NoLimits";
import { BoneRows, Card, Chip, Empty, ErrorNote, Loading, Note } from "./finish";
import { Segmented } from "./SettingsKit";

const LEVELS: readonly AppLevel[] = ["none", "read", "write", "custom"];
const TOOL_LEVELS: readonly ToolLevel[] = ["no", "ask", "yes"];
const levelName = (level: AppLevel) => t(`tools.level.${level}` as MessageKey);

/** "Custom · 5 of 6 tools": what an app's row says under its name. */
function summaryOf(app: AppView, free: boolean): string {
  if (free && app.connected) return t("tools.free.now");
  if (!app.limitable) return t("tools.notHere");
  if (!app.connected) return t("tools.summary.disconnected");
  if (app.level === null) return t("tools.asBefore");
  if (app.level !== "custom") return t(`tools.summary.${app.level}` as MessageKey);
  const tools = app.tools ?? [];
  return t("tools.summary.custom", { on: tools.filter((tool) => tool.level !== "no").length, count: tools.length });
}

function ToolRow({
  app,
  tool,
  disabled,
  onSet,
}: {
  app: AppView;
  tool: ToolView;
  disabled: boolean;
  onSet: (tool: ToolView, level: ToolLevel) => void;
}) {
  return (
    <li className="kin-ta-tool" data-tool={`${app.id}/${tool.name}`} data-new={tool.isNew || undefined}>
      <div className="kin-ta-tool-copy">
        <span className="kin-ta-tool-title">
          {tool.title}
          {tool.marks.map((mark) => (
            <Chip key={mark} tone="warn" className="kin-ta-mark">
              {t(`tools.mark.${mark}` as MessageKey)}
            </Chip>
          ))}
          {tool.isNew && (
            <Chip tone="bot" className="kin-ta-mark">
              {t("tools.new")}
            </Chip>
          )}
        </span>
        {tool.description && tool.description !== tool.title && (
          <span className="kin-ta-tool-about">{tool.description}</span>
        )}
      </div>
      <Segmented
        label={t("tools.toolLabel", { tool: tool.title })}
        value={tool.level}
        options={TOOL_LEVELS.map((level) => [level, t(`tools.${level}` as MessageKey)] as const)}
        disabled={disabled}
        onChange={(level) => onSet(tool, level)}
      />
    </li>
  );
}

function Tools({
  app,
  disabled,
  onSet,
}: {
  app: AppView;
  disabled: boolean;
  onSet: (tool: ToolView, level: ToolLevel) => void;
}) {
  if (!app.tools) return <p className="kin-ta-quiet">{t("tools.unlisted")}</p>;
  if (!app.tools.length) return <p className="kin-ta-quiet">{t("tools.noTools")}</p>;
  const groups = [
    ["read", t("tools.group.read")],
    ["write", t("tools.group.write")],
  ] as const;
  return (
    <>
      {groups.map(([kind, label]) => {
        const tools = app.tools!.filter((tool) => tool.kind === kind);
        if (!tools.length) return null;
        return (
          <section key={kind} className="kin-ta-group" aria-label={label}>
            <h3>{label}</h3>
            <ul>
              {tools.map((tool) => (
                <ToolRow key={tool.name} app={app} tool={tool} disabled={disabled} onSet={onSet} />
              ))}
            </ul>
          </section>
        );
      })}
    </>
  );
}

function AppCard({
  app,
  free,
  open,
  busy,
  onOpen,
  onLevel,
  onTool,
  onRemoveAlways,
}: {
  app: AppView;
  /** "No limits" is on: what is drawn here is kept, not in force, and can't be changed meanwhile. */
  free: boolean;
  open: boolean;
  busy: boolean;
  onOpen: (open: boolean) => void;
  onLevel: (level: AppLevel | null) => void;
  onTool: (tool: ToolView, level: ToolLevel) => void;
  onRemoveAlways: (id: string) => void;
}) {
  const bodyId = `tools-of-${app.id.replace(/[^\w-]/g, "-")}`;
  return (
    <section
      className="kin-ta-app"
      data-app={app.id}
      data-open={open || undefined}
      data-parked={free || undefined}
      aria-label={app.name}
    >
      <div className="kin-ta-head">
        <AppIcon name={app.name} src={app.icon} domain={app.domain} size={44} />
        <div className="kin-ta-name">
          <h2>{app.name}</h2>
          <p>{summaryOf(app, free)}</p>
        </div>
        {app.limitable && (
          <>
            <div className="kin-ta-levels">
              <Segmented
                label={t("tools.level.label", { app: app.name })}
                value={(app.level ?? "") as AppLevel}
                options={LEVELS.map((level) => [level, levelName(level)] as const)}
                disabled={busy || free}
                onChange={(level) => {
                  onLevel(level);
                  if (level === "custom") onOpen(true);
                }}
              />
            </div>
            <button
              type="button"
              className="kf-icon-btn kin-ta-chevron"
              aria-expanded={open}
              aria-controls={bodyId}
              aria-label={t(open ? "tools.collapse" : "tools.expand", { app: app.name })}
              onClick={() => onOpen(!open)}
            >
              <ChevronDownIcon size={18} aria-hidden="true" />
            </button>
          </>
        )}
      </div>
      {!app.limitable && <p className="kin-ta-quiet">{t("tools.notHereText")}</p>}
      {app.always.length > 0 && (
        <section className="kin-ta-always" aria-label={t("tools.always.title")}>
          <h3>{t("tools.always.title")}</h3>
          <ul>
            {app.always.map((rule) => {
              const recipient = rule.others
                ? t("call.andMore", { recipient: rule.recipient, count: rule.others })
                : rule.recipient;
              return (
                <li key={rule.id} data-rule={rule.id}>
                  <span>
                    <b>{rule.toolTitle}</b>
                    <i>
                      {rule.max
                        ? t("tools.always.upTo", {
                            recipient,
                            amount: amountText(rule.max.amount, rule.max.currency, true),
                          })
                        : recipient}
                    </i>
                  </span>
                  <Pill
                    variant="ghost"
                    disabled={busy || free}
                    aria-label={t("tools.always.removeLabel", { tool: rule.toolTitle, recipient })}
                    onClick={() => onRemoveAlways(rule.id)}
                  >
                    {t("tools.always.remove")}
                  </Pill>
                </li>
              );
            })}
          </ul>
        </section>
      )}
      {app.limitable && open && (
        <div id={bodyId} className="kin-ta-body kin-swap">
          {app.id.startsWith("mcp:") && <p className="kin-ta-quiet">{t("tools.serverWhere")}</p>}
          <Tools app={app} disabled={busy || free} onSet={onTool} />
          {!free && app.wasHere && app.level !== null && (
            <div className="kin-ta-restore">
              <Pill variant="ghost" disabled={busy} onClick={() => onLevel(null)}>
                {t("tools.restore")}
              </Pill>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

/** A state that needs a word and, maybe, one way out. */
function State({
  icon,
  tone,
  title,
  children,
  action,
}: {
  icon: ReactNode;
  tone?: "warn" | "danger";
  title: string;
  children: ReactNode;
  action?: ReactNode;
}) {
  return (
    <Card tone={tone} pad className="kin-ta-state" role={tone === "danger" ? "alert" : "status"}>
      <span aria-hidden="true" className="kin-ta-state-icon">
        {icon}
      </span>
      <h2>{title}</h2>
      <p>{children}</p>
      {action}
    </Card>
  );
}

/**
 * The "Always allow" rules from before this page (#62): they keep working, and are shown as what they are: with no limit of
 * recipient or amount.
 */
function OldRules({ slug }: { slug: string }) {
  const rules = useApprovalRules((state) => rulesOf(state, slug)).filter((rule) => rule.effect === "allow");
  useEffect(() => void loadApprovalRules(slug), [slug]);
  if (!rules.length) return null;
  return (
    <section className="kin-ta-app kin-ta-old" aria-label={t("tools.oldRules.title")}>
      <div className="kin-ta-head">
        <div className="kin-ta-name">
          <h2>{t("tools.oldRules.title")}</h2>
          <p>{t("tools.oldRules.text")}</p>
        </div>
      </div>
      <section className="kin-ta-always">
        <ul>
          {rules.map((rule) => (
            <li key={rule.id}>
              <span>
                <b>{describeScope(rule.scope)}</b>
              </span>
              <Pill
                variant="ghost"
                aria-label={`${t("tools.always.remove")}: ${describeScope(rule.scope)}`}
                onClick={() => removeApprovalRule(slug, rule.id).catch(() => toast(t("tools.saveFailed")))}
              >
                {t("tools.always.remove")}
              </Pill>
            </li>
          ))}
        </ul>
      </section>
    </section>
  );
}

export function BotAppsPage({
  slug,
  onBack,
}: {
  slug: string;
  /** Where the way back leads; without it, to the bots. */ onBack?: () => void;
}) {
  const bot = useApp((state) => state.bots[slug]);
  const mayConnect = useMayOpenSection("connectors");
  const [view, setView] = useState<ToolAccessView | null>(null);
  const [error, setError] = useState<{ locked: boolean } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [confirm, setConfirm] = useState(false);
  /** The first limit of a bot, said before it is made: what it takes with it can't be seen from the button. */
  const [firstLimit, setFirstLimit] = useState<{ app: AppView; change: () => Promise<ToolAccessView> } | null>(null);
  const [askFree, setAskFree] = useState(false);
  const latest = useRef(0);
  const load = useCallback(() => {
    const at = ++latest.current;
    getToolAccess(slug).then(
      (next) => {
        if (at !== latest.current) return;
        setError(null);
        setView(next);
      },
      (cause: unknown) => at === latest.current && setError({ locked: (cause as { status?: number }).status === 403 }),
    );
  }, [slug]);
  useEffect(() => {
    load();
    const off = onToolAccessChange((changed) => (changed === null || changed === slug) && load());
    window.addEventListener("focus", load);
    return () => {
      off();
      window.removeEventListener("focus", load);
    };
  }, [load, slug]);

  const save = (
    what: string,
    change: () => Promise<ToolAccessView>,
    said = (_next: ToolAccessView) => t("tools.saved"),
  ) => {
    setBusy(what);
    const at = ++latest.current;
    change()
      .then((next) => {
        if (at === latest.current) setView(next);
        toast(said(next));
      })
      .catch((cause: unknown) => {
        toast(cause instanceof Error && cause.message ? cause.message : t("tools.saveFailed"));
        load();
      })
      .finally(() => setBusy(null));
  };

  /** A level or a tool of an app: with no limit on the bot yet, it is asked first. */
  const limit = (app: AppView, change: () => Promise<ToolAccessView>, loosens = false) => {
    if (view?.limited || loosens || app.id.startsWith("mcp:")) save(app.id, change);
    else setFirstLimit({ app, change });
  };

  const free = Boolean(view?.noLimits);
  const parked = (app: AppView) => free && !app.id.startsWith("mcp:");
  const isOpen = (app: AppView) => open[app.id] ?? (app.level === "custom" && app.connected && !parked(app));
  const decide = (app: AppView) => {
    setOpen((now) => ({ ...now, [app.id]: true }));
    const first = app.tools?.find((tool) => tool.isNew);
    requestAnimationFrame(() => {
      const row = document.querySelector<HTMLElement>(`[data-tool="${CSS.escape(`${app.id}/${first?.name ?? ""}`)}"]`);
      row?.scrollIntoView?.({ block: "center" });
      row?.querySelector<HTMLElement>('[role="radio"]')?.focus({ preventScroll: true });
    });
  };

  const apps = view?.apps.filter((app) => !app.id.startsWith("mcp:")) ?? [];
  const servers = view?.apps.filter((app) => app.id.startsWith("mcp:")) ?? [];
  const card = (app: AppView) => (
    <AppCard
      key={app.id}
      app={app}
      free={parked(app)}
      open={isOpen(app)}
      busy={busy === app.id}
      onOpen={(next) => setOpen((now) => ({ ...now, [app.id]: next }))}
      onLevel={(level) => limit(app, () => setAppLevel(slug, app.id, level), level === null)}
      onTool={(tool, level) => limit(app, () => setToolLevel(slug, app.id, tool.name, level))}
      onRemoveAlways={(id) => save(app.id, () => removeAlways(slug, id))}
    />
  );

  let body: ReactNode;
  if (error?.locked)
    body = (
      <State icon={<LockIcon size={20} />} title={t("tools.locked.title")}>
        {t("tools.locked.text")}
      </State>
    );
  else if (error && !view) body = <ErrorNote onRetry={load}>{t("tools.error")}</ErrorNote>;
  else if (!view) body = null;
  else if (view.unreadable)
    body = (
      <State
        tone="danger"
        icon={<ShieldAlertIcon size={20} />}
        title={t(view.missing ? "tools.missing.title" : "tools.unreadable.title")}
        action={
          view.tightenOnly ? undefined : confirm ? (
            <>
              <p>{t(view.missing ? "tools.missing.confirm" : "tools.unreadable.confirm")}</p>
              <Pill
                variant="danger"
                onClick={() =>
                  resetToolAccess()
                    .then(() => {
                      setConfirm(false);
                      load();
                    })
                    .catch(() => toast(t("tools.saveFailed")))
                }
              >
                {t("tools.unreadable.reset")}
              </Pill>
            </>
          ) : (
            <Pill variant="soft" onClick={() => setConfirm(true)}>
              {t("tools.unreadable.reset")}
            </Pill>
          )
        }
      >
        {t(view.missing ? "tools.missing.text" : "tools.unreadable.text")}
      </State>
    );
  else
    body = (
      <>
        {view.tightenOnly && (
          <Note tone="info" icon={<LockIcon size={16} />}>
            {t("tools.tightenOnly")}
          </Note>
        )}
        {(view.executor !== "off" || free) && (!view.tightenOnly || free) && (
          <NoLimitsCard
            name={bot?.name ?? slug}
            on={view.noLimits ?? null}
            mayTurnOn={!view.tightenOnly}
            busy={busy === "no-limits"}
            onChange={(on) =>
              on
                ? setAskFree(true)
                : save(
                    "no-limits",
                    () => setNoLimits(slug, false),
                    (next) =>
                      // A bot of before with no level picked has no limits to go back to.
                      t(next.limited ? "tools.free.nowOff" : "tools.free.nowBack", { bot: bot?.name ?? slug }),
                  )
            }
          />
        )}
        {!free && apps.some((app) => app.level === null && app.wasHere) && (
          <Note tone="info">{t(view.tightenOnly ? "roleBots.apps.asBefore" : "tools.asBeforeNote")}</Note>
        )}
        {apps
          .filter((app) => !app.connected)
          .map((app) => (
            <State
              key={app.id}
              tone="danger"
              icon={<UnplugIcon size={20} />}
              title={t("tools.disconnected", { app: app.name })}
              action={
                mayConnect && (
                  <Pill variant="primary" onClick={() => openSettings("connectors")}>
                    {t("tools.reconnect")}
                  </Pill>
                )
              }
            >
              {t("tools.disconnectedText")}
            </State>
          ))}
        {view.apps
          .filter((app) => app.limitable && !parked(app) && app.tools?.some((tool) => tool.isNew))
          .map((app) => {
            const fresh = app.tools!.filter((tool) => tool.isNew);
            return (
              <State
                key={app.id}
                icon={<SparklesIcon size={20} />}
                title={
                  fresh.length === 1
                    ? t("tools.newTitle", { app: app.name, tool: fresh[0]!.title })
                    : t("tools.newTitleMany", { app: app.name, count: fresh.length })
                }
                action={
                  <Pill variant="soft" onClick={() => decide(app)}>
                    {t("tools.decide")}
                  </Pill>
                }
              >
                {t("tools.newText")}
              </State>
            );
          })}
        {view.executor === "unreachable" && (
          <ErrorNote onRetry={load} retry={t("tools.retry")}>
            {t(view.tightenOnly ? "roleBots.apps.unreachable" : "tools.unreachable")}
          </ErrorNote>
        )}
        {view.executor === "off" && (
          <Note tone="info" title={t("tools.off.title")}>
            {t(view.tightenOnly ? "roleBots.apps.off" : "tools.off.text")}
          </Note>
        )}
        {view.executor === "ok" && !apps.length && (
          <Card>
            <Empty
              title={t("tools.empty.title")}
              action={
                mayConnect && (
                  <Pill variant="primary" onClick={() => openSettings("connectors")}>
                    {t("tools.empty.action")}
                  </Pill>
                )
              }
            >
              {t(mayConnect ? "tools.empty.text" : "roleBots.noApps")}
            </Empty>
          </Card>
        )}
        {free && apps.some((app) => app.level !== null) && (
          <p className="kin-ta-parked kin-swap">
            <ZapIcon size={14} aria-hidden="true" /> {t("tools.free.parked")}
          </p>
        )}
        {apps.length > 0 && <div className="kin-ta-apps">{apps.map(card)}</div>}
        {view.limited && apps.length > 0 && (
          <p className="kin-ta-quiet kin-ta-programs">
            <CircleAlertIcon size={14} aria-hidden="true" />{" "}
            {t(view.tightenOnly ? "roleBots.apps.programs" : "tools.programsOff")}
          </p>
        )}
        <OldRules slug={slug} />
        {servers.length > 0 && (
          <>
            <h2 className="kin-ta-section">{t("tools.servers")}</h2>
            {free && <p className="kin-ta-quiet">{t("tools.free.servers")}</p>}
            <div className="kin-ta-apps">{servers.map(card)}</div>
          </>
        )}
      </>
    );

  return (
    <div className="kin-ta" data-kin-trusted="">
      <nav aria-label={t("tools.breadcrumb")} className="kin-ta-crumbs">
        <button type="button" onClick={onBack ?? (() => openSettings("bots"))}>
          <ChevronLeftIcon size={15} aria-hidden="true" />
          {onBack ? (bot?.name ?? slug) : t("tools.bots")}
        </button>
        <span aria-hidden="true">›</span>
        <span>{onBack ? t("tools.title") : (bot?.name ?? slug)}</span>
      </nav>
      <h1 className="kin-ta-title">{t("tools.title")}</h1>
      <p className="kin-ta-sub">{t("tools.sub")}</p>
      <Loading loading={!view && !error} skeleton={<BoneRows rows={4} />} label={t("tools.loading")}>
        <div className="kin-ta-content">{body}</div>
      </Loading>
      {askFree && view && !free && (
        <NoLimitsConfirm
          slug={slug}
          name={bot?.name ?? slug}
          hears={view.hears}
          servers={servers.some((app) => app.limitable)}
          onClose={() => setAskFree(false)}
          onConfirm={() => {
            setAskFree(false);
            save(
              "no-limits",
              () => setNoLimits(slug, true),
              () => t("tools.free.nowOn", { bot: bot?.name ?? slug }),
            );
          }}
        />
      )}
      {firstLimit && (
        <Modal
          title={t("tools.first.title", { bot: bot?.name ?? slug })}
          label={t("tools.first.title", { bot: bot?.name ?? slug })}
          onClose={() => setFirstLimit(null)}
          className="w-[min(460px,calc(var(--screen-w)*0.94))]"
        >
          <p className="p-5 text-[13.5px] leading-6 text-muted" data-first-limit="">
            {t("tools.first.text", { app: firstLimit.app.name })}
          </p>
          <ModalFooter>
            <Pill variant="soft" onClick={() => setFirstLimit(null)}>
              {t("words.cancel")}
            </Pill>
            <Pill
              onClick={() => {
                setFirstLimit(null);
                save(firstLimit.app.id, firstLimit.change);
              }}
            >
              {t("tools.first.confirm")}
            </Pill>
          </ModalFooter>
        </Modal>
      )}
    </div>
  );
}
