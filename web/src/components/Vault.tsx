import { ScrollStrip } from "./kinbot/ScrollStrip";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import clsx from "clsx";
import {
  ChevronDownIcon,
  CopyIcon,
  DownloadIcon,
  ExternalLinkIcon,
  EyeIcon,
  EyeOffIcon,
  FileUpIcon,
  KeyRoundIcon,
  SearchIcon,
  UserRoundIcon,
  XIcon,
} from "../icons";
import { ErrorNote, Note } from "./kinbot/finish";
import { IconButton, Modal, Pill, Spinner, Switch } from "./ui";
import { toast, useApp } from "../store";
import {
  addressLines,
  contactSummary,
  exportCsv,
  siteDomain,
  siteUrl,
  vaultApi,
  type ContactInput,
  type LoginInput,
  type VaultContact,
  type VaultItem,
  type VaultLogin,
} from "../lib/vault";
import { parseVaultCsv, type CsvImport } from "../lib/vaultCsv";
import { siteIconUrl } from "../lib/siteIcons";
import { useServerOwnerOnly } from "../lib/kinbot/people/serverOwnerOnly";
import { BotChoices } from "./kinbot/people/RoleVault";
import { TicketImg } from "./TicketImg";
import { fmt, t } from "../lib/i18n";
import { foldIncludes } from "../../../shared/fold.mts";

// Settings › Vault: tabs with counts, search, New item, a list of logins and
// contact info, and a dialog per item. Passwords are fetched only to reveal or copy them.

type Tab = "all" | "login" | "payment" | "contact";
type Sheet =
  | null
  | { kind: "view"; id: string }
  | { kind: "edit"; id: string }
  | { kind: "new"; type: "login" | "contact" }
  | { kind: "import" };

export function VaultPane() {
  const items = useApp((s) => s.vault);
  const [tab, setTab] = useState<Tab>("all");
  const [query, setQuery] = useState("");
  const [menu, setMenu] = useState(false);
  const [sheet, setSheet] = useState<Sheet>(null);
  const [error, setError] = useState("");
  const [attempt, retry] = useState(0);
  const newItemMenu = useRef<HTMLDivElement>(null);
  const openFromMenu = (next: Exclude<Sheet, null>) => {
    // The clicked menu item disappears. Give the dialog a persistent return target.
    newItemMenu.current?.querySelector("button")?.focus({ preventScroll: true });
    setMenu(false);
    setSheet(next);
  };
  useEffect(() => {
    let active = true;
    setError("");
    vaultApi
      .list()
      .then((vault) => {
        if (active) useApp.setState({ vault });
      })
      .catch((error: unknown) => {
        if (active) setError(error instanceof Error ? error.message : t("vaultUi.loadFailed"));
      });
    return () => {
      active = false;
    };
  }, [attempt]);
  useEffect(() => {
    if (!menu) return;
    const closeMenu = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopImmediatePropagation();
      setMenu(false);
    };
    window.addEventListener("keydown", closeMenu, true);
    return () => window.removeEventListener("keydown", closeMenu, true);
  }, [menu]);

  const logins = (items ?? []).filter((i): i is VaultLogin => i.type === "login");
  const contacts = (items ?? []).filter((i): i is VaultContact => i.type === "contact");
  const shown = useMemo(() => {
    const q = query.trim();
    const pool =
      tab === "payment" ? [] : tab === "login" ? logins : tab === "contact" ? contacts : [...logins, ...contacts];
    return pool
      .filter((i) =>
        foldIncludes(
          [
            i.title,
            i.type === "login"
              ? `${(i.websites ?? [i.website]).join(" ")} ${i.username} ${i.hints}`
              : `${contactSummary(i)} ${i.label} ${addressLines(i).join(" ")}`,
          ].join(" "),
          q,
        ),
      )
      .sort((a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: "base" }));
  }, [items, tab, query]);

  const tabs: [Tab, string, number][] = [
    ["all", t("words.all"), logins.length + contacts.length],
    ["login", t("vaultUi.logins"), logins.length],
    ["payment", t("vaultUi.payments"), 0],
    ["contact", t("words.contactInfo"), contacts.length],
  ];

  return (
    <div className="vault-pane">
      <p className="vault-inline-description mb-4 text-[12.5px] text-muted">{t("vaultUi.intro")}</p>

      <ScrollStrip outer="vault-tabs -mx-1 mb-3" className="gap-1 px-1 pb-0.5">
        {tabs.map(([id, label, n]) => (
          <button
            key={id}
            onClick={() => setTab(id)}
            aria-pressed={tab === id}
            className={clsx(
              "flex h-8 shrink-0 items-center gap-1.5 rounded-full px-3 text-[13px]",
              tab === id ? "bg-active text-fg" : "text-muted hover:bg-hover hover:text-fg",
            )}
          >
            {label}
            <span className="text-[12px] text-faint">{n}</span>
          </button>
        ))}
      </ScrollStrip>

      <div className="vault-toolbar mb-3 flex items-center gap-2">
        <label className="flex h-9 min-w-0 flex-1 items-center gap-2 rounded-full border border-line bg-elevated px-3 focus-within:border-line-strong">
          <SearchIcon size={14} className="shrink-0 text-muted" />
          <input
            aria-label={t("vaultUi.search")}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("vaultUi.search")}
            className="min-w-0 flex-1 bg-transparent text-[13.5px] outline-none placeholder:text-faint"
          />
          {query && (
            <button
              onClick={() => setQuery("")}
              className="text-muted hover:text-fg"
              aria-label={t("words.clearSearch")}
            >
              <XIcon size={13} />
            </button>
          )}
        </label>
        <div ref={newItemMenu} className="vault-new-item relative shrink-0">
          <Pill
            onClick={() => setMenu((v) => !v)}
            aria-label={t("vaultUi.newItem")}
            aria-expanded={menu}
            className="h-9"
          >
            {t("vaultUi.newItem")} <ChevronDownIcon size={14} />
          </Pill>
          {menu && (
            <>
              <div className="fixed inset-0 z-40" onClick={() => setMenu(false)} />
              <div
                data-popover
                className="pop-in absolute top-10 right-0 z-50 w-[200px] rounded-xl border border-line bg-elevated p-1 shadow-[var(--shadow-pop)]"
              >
                <MenuButton
                  icon={<KeyRoundIcon size={14} />}
                  onClick={() => openFromMenu({ kind: "new", type: "login" })}
                >
                  {t("words.login")}
                </MenuButton>
                <MenuButton
                  icon={<UserRoundIcon size={14} />}
                  onClick={() => openFromMenu({ kind: "new", type: "contact" })}
                >
                  {t("words.contactInfo")}
                </MenuButton>
                <div className="my-1 h-px bg-line" />
                <MenuButton icon={<FileUpIcon size={14} />} onClick={() => openFromMenu({ kind: "import" })}>
                  {t("vaultUi.importCsv")}
                </MenuButton>
              </div>
            </>
          )}
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="mb-3 flex flex-wrap items-center gap-2 rounded-xl bg-danger/10 p-3.5 text-[13px] text-danger"
        >
          <span className="min-w-0 flex-1 break-words">{t("vaultUi.loadFailedError", { error })}</span>
          <Pill variant="soft" onClick={() => retry((n) => n + 1)}>
            {t("words.retry")}
          </Pill>
        </div>
      )}
      {tab === "payment" ? (
        <div role="status" className="vault-payments-boundary">
          <h3>{t("vaultUi.noPayments")}</h3>
          <p>{t("vaultUi.noPaymentsText")}</p>
        </div>
      ) : items === null && !error ? (
        <div className="grid h-32 place-items-center text-muted">
          <Spinner />
        </div>
      ) : items === null ? null : shown.length === 0 ? (
        <Empty icon={<KeyRoundIcon size={18} />}>{query ? t("words.noMatchesDot") : t("vaultUi.empty")}</Empty>
      ) : (
        <div className="vault-items settings-card overflow-hidden rounded-[18px]">
          {shown.map((i) => (
            <button
              key={i.id}
              onClick={() => setSheet({ kind: "view", id: i.id })}
              className="flex w-full items-center gap-3 px-5 py-3 text-left hover:bg-hover"
            >
              <ItemIcon item={i} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13.5px]">{i.title}</span>
                <span className="block truncate text-[12.5px] text-muted">
                  {i.type === "login"
                    ? i.username || i.domain || t("vaultUi.noUsername")
                    : contactSummary(i) || t("words.contactInfo")}
                </span>
              </span>
              {i.type === "contact" && i.kind && (
                <span className="shrink-0 rounded-full bg-active px-2 py-0.5 text-[11px] text-muted capitalize">
                  {i.kind}
                </span>
              )}
            </button>
          ))}
        </div>
      )}

      <div className="vault-boundary mt-4 text-[12px] leading-relaxed text-muted">{t("vaultUi.privacy")}</div>
      <div className="vault-exports mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[12px]">
        <button
          type="button"
          onClick={() => void exportCsv("login").catch(() => toast(t("vaultUi.exportFailed")))}
          className="inline-flex items-center gap-1 text-muted underline-offset-2 hover:text-fg hover:underline"
        >
          <DownloadIcon size={12} /> {t("vaultUi.exportLogins")}
        </button>
        <button
          type="button"
          onClick={() => void exportCsv("contact").catch(() => toast(t("vaultUi.exportFailed")))}
          className="inline-flex items-center gap-1 text-muted underline-offset-2 hover:text-fg hover:underline"
        >
          <DownloadIcon size={12} /> {t("vaultUi.exportContacts")}
        </button>
      </div>

      {sheet?.kind === "view" && (
        <ItemDialog
          id={sheet.id}
          onEdit={() => setSheet({ kind: "edit", id: sheet.id })}
          onClose={() => setSheet(null)}
        />
      )}
      {sheet?.kind === "edit" && (
        <EditDialog
          item={items?.find((i) => i.id === sheet.id) ?? null}
          onClose={() => setSheet({ kind: "view", id: sheet.id })}
        />
      )}
      {sheet?.kind === "new" && <EditDialog type={sheet.type} item={null} onClose={() => setSheet(null)} />}
      {sheet?.kind === "import" && <ImportDialog onClose={() => setSheet(null)} />}
    </div>
  );
}

function MenuButton({ icon, children, onClick }: { icon: ReactNode; children: ReactNode; onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      className="flex h-8 w-full items-center gap-2.5 rounded-lg px-2.5 text-left text-[13px] hover:bg-hover"
    >
      <span className="grid w-4 place-items-center text-muted">{icon}</span>
      {children}
    </button>
  );
}

function Empty({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-2 rounded-2xl border border-dashed border-line px-6 py-10 text-center text-[13px] text-muted">
      <span className="grid size-9 place-items-center rounded-full bg-card">{icon}</span>
      {children}
    </div>
  );
}

export function SiteIcon({ domain, size = 32 }: { domain: string; size?: number }) {
  const [broken, setBroken] = useState("");
  const logo = domain && broken !== domain;
  return (
    <span
      className={clsx(
        "grid shrink-0 place-items-center overflow-hidden rounded-lg text-muted ring-1 ring-line",
        logo ? "bg-white" : "bg-card-inner",
      )}
      style={{ width: size, height: size, fontSize: size * 0.42 }}
    >
      {logo ? (
        <TicketImg
          src={siteIconUrl(domain)}
          alt=""
          loading="lazy"
          className="object-contain"
          style={{ width: size * 0.68, height: size * 0.68 }}
          onBroken={() => setBroken(domain)}
        />
      ) : domain ? (
        domain[0].toUpperCase()
      ) : (
        <KeyRoundIcon size={size * 0.45} />
      )}
    </span>
  );
}

// ItemIcon, copy, ItemDialog, EditDialog and ImportDialog are exported for the Settings page (components/kinbot/SettingsVault.tsx)
export function ItemIcon({ item, size = 32 }: { item: VaultItem; size?: number }) {
  if (item.type === "login") return <SiteIcon domain={item.domain} size={size} />;
  return (
    <span
      className="grid shrink-0 place-items-center rounded-lg bg-card-inner text-muted ring-1 ring-line"
      style={{ width: size, height: size }}
    >
      <UserRoundIcon size={size * 0.5} />
    </span>
  );
}

// ---------- sheets ----------

/** A dialog above the Settings dialog. Escape closes only this one. */
function Sheet({
  title,
  icon,
  onClose,
  children,
  footer,
  headerActions,
  className,
}: {
  title: ReactNode;
  icon?: ReactNode;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  headerActions?: ReactNode;
  className?: string;
}) {
  return (
    <Modal
      onClose={onClose}
      onBack={onClose}
      headerActions={headerActions}
      className={clsx("vault-sheet w-[460px]", className)}
      title={
        <span className="flex min-w-0 items-center gap-3">
          <span className="vault-title-icon">{icon}</span>
          <span className="min-w-0 truncate">{title}</span>
        </span>
      }
    >
      <div className="dialog-body scroll-thin px-5 pt-1 pb-5">{children}</div>
      {footer && <div className="dialog-footer flex items-center gap-2">{footer}</div>}
    </Modal>
  );
}

/** The password manager a file came from, in the reader's language; the brands stay as they are. */
const formatName = (format: string) => {
  // i18n-ok: the names vaultCsv gives, matched here
  const ids: Record<string, string> = { "Bot contact info": "contacts", "Safari or Apple Passwords": "safari" };
  // i18n-ok: the name vaultCsv gives, matched here
  const id = format === "Chrome or Edge" ? "chrome" : ids[format];
  return id ? t("vaultUi.format", { format: id }) : format;
};

export function copy(text: string, what: string) {
  if (!navigator.clipboard) {
    toast(t("vaultUi.clipboard"));
    return;
  }
  navigator.clipboard.writeText(text).then(
    () => toast(t("vaultUi.copied", { what })),
    () => toast(t("words.couldntCopy")),
  );
}

/** (custom roles) Somebody whose role has the Vault wrote over this login: the server's owner may bring back what was there. */
function EarlierLogin({ item, onSettled }: { item: VaultLogin; onSettled: () => void }) {
  const [busy, setBusy] = useState<"back" | "keep" | null>(null);
  if (!item.earlier) return null;
  const settle = async (back: boolean) => {
    setBusy(back ? "back" : "keep");
    try {
      const saved = await vaultApi.settleEarlier(item.id, back);
      useApp.setState((s) => ({ vault: s.vault?.map((one) => (one.id === saved.id ? saved : one)) ?? null }));
      toast(t(back ? "vaultEarlier.isBack" : "vaultEarlier.kept"));
      onSettled();
    } catch (error) {
      toast(error instanceof Error ? error.message : t("vaultUi.revealFailed"));
    } finally {
      setBusy(null);
    }
  };
  return (
    <Note
      tone="warn"
      className="mb-3"
      data-testid="vault-earlier"
      title={t("vaultEarlier.title", {
        name: item.earlier.by || t("vaultEarlier.somebody"),
        date: fmt.date(Date.parse(item.earlier.at)),
      })}
    >
      {t("vaultEarlier.text")}
      <span className="mt-2 flex flex-wrap gap-2">
        <Pill
          className="max-md:h-11"
          loading={busy === "back"}
          disabled={busy !== null}
          onClick={() => void settle(true)}
        >
          {t("vaultEarlier.back")}
        </Pill>
        <Pill
          variant="soft"
          className="max-md:h-11"
          loading={busy === "keep"}
          disabled={busy !== null}
          onClick={() => void settle(false)}
        >
          {t("vaultEarlier.keep")}
        </Pill>
      </span>
    </Note>
  );
}

export function ItemDialog({ id, onEdit, onClose }: { id: string; onEdit: () => void; onClose: () => void }) {
  const item = useApp((s) => s.vault?.find((i) => i.id === id));
  const [password, setPassword] = useState<string | null>(null);
  const [reveal, setReveal] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [busy, setBusy] = useState(false);
  // (custom roles) A password is shown to who typed it, and deleting it follows the role.
  const role = useServerOwnerOnly();
  if (!item) return null;
  const shows = item.type === "login" && item.hasPassword && (!role || item.mine === true);
  const deletes = !role || (item.type === "login" && item.mayDelete === true);

  const fetchPassword = async () => {
    if (password !== null) return password;
    const full = await vaultApi.reveal(id);
    setPassword(full.password ?? "");
    return full.password ?? "";
  };
  const remove = async () => {
    if (!confirmRemove) return setConfirmRemove(true);
    setBusy(true);
    try {
      await vaultApi.remove(id);
      useApp.setState((s) => ({ vault: s.vault?.filter((item) => item.id !== id) ?? null }));
      toast(t("vaultUi.removed"));
      onClose();
    } catch (e: any) {
      toast(e.message);
      setBusy(false);
    }
  };

  return (
    <Sheet
      title={item.title}
      icon={<ItemIcon item={item} size={30} />}
      onClose={onClose}
      footer={
        <>
          {deletes && (
            <Pill
              variant={confirmRemove ? "danger" : "ghost"}
              onClick={remove}
              disabled={busy}
              className={confirmRemove ? "" : "!text-danger"}
            >
              {confirmRemove ? t("vaultUi.removeForGood") : t("words.remove")}
            </Pill>
          )}
          <span className="flex-1" />
          <Pill variant="soft" onClick={onEdit}>
            {t("words.edit")}
          </Pill>
          <Pill onClick={onClose}>{t("words.done")}</Pill>
        </>
      }
    >
      {item.type === "login" && (
        <EarlierLogin
          item={item}
          onSettled={() => {
            setPassword(null);
            setReveal(false);
          }}
        />
      )}
      {item.type === "login" ? (
        <div className="kin-detail settings-card">
          <ViewRow label={t("words.website")}>
            {siteUrl(item.website) ? (
              <a
                href={siteUrl(item.website)!}
                target="_blank"
                rel="noreferrer noopener"
                className="inline-flex max-w-full min-w-0 items-center gap-1 hover:underline max-md:-my-3 max-md:min-h-11"
              >
                <span className="truncate">{item.website}</span>{" "}
                <ExternalLinkIcon size={12} className="shrink-0 text-muted" />
              </a>
            ) : (
              <span className="text-muted">{item.website || t("words.none")}</span>
            )}
          </ViewRow>
          {(item.websites ?? []).slice(1).map((website) => (
            <ViewRow key={website} label={t("words.website")}>
              {siteUrl(website) ? (
                <a href={siteUrl(website) ?? undefined} target="_blank" rel="noreferrer" className="underline">
                  {website}
                </a>
              ) : (
                website
              )}
            </ViewRow>
          ))}
          <ViewRow
            label={t("words.username")}
            action={item.username ? <CopyButton onClick={() => copy(item.username!, t("words.username"))} /> : null}
          >
            {item.username || <span className="text-muted">{t("words.none")}</span>}
          </ViewRow>
          <ViewRow
            label={t("words.password")}
            action={
              shows ? (
                <>
                  <IconButton
                    className="size-7 max-md:size-11"
                    aria-label={reveal ? t("words.hidePassword") : t("words.showPassword")}
                    onClick={async () => {
                      try {
                        if (!reveal) await fetchPassword();
                        setReveal(!reveal);
                      } catch (error) {
                        toast(error instanceof Error ? error.message : t("vaultUi.revealFailed"));
                      }
                    }}
                  >
                    {reveal ? <EyeOffIcon size={14} /> : <EyeIcon size={14} />}
                  </IconButton>
                  <CopyButton
                    onClick={() =>
                      fetchPassword().then(
                        (p) => copy(p, t("words.password")),
                        (e) => toast(e.message),
                      )
                    }
                  />
                </>
              ) : null
            }
          >
            {!item.hasPassword ? (
              <span className="text-muted">{t("words.none")}</span>
            ) : reveal && password !== null ? (
              <span className="font-mono text-[13px] break-all">{password}</span>
            ) : (
              <>
                <span className="tracking-[0.2em] text-muted">••••••••••</span>
                {!shows && <span className="block text-[12.5px] text-muted">{t("roleVault.notTyped")}</span>}
              </>
            )}
          </ViewRow>
          <ViewRow label={t("words.hints")}>
            {item.hints || <span className="text-muted">{t("vaultUi.tellWhen")}</span>}
          </ViewRow>
          {item.botCanRead && <ViewRow label={t("words.bots")}>{t("vaultUi.canRead")}</ViewRow>}
        </div>
      ) : (
        <div className="kin-detail settings-card">
          {item.label && <ViewRow label={t("words.label")}>{item.label}</ViewRow>}
          <ViewRow label={t("words.name")}>
            {item.name || <span className="text-muted">{t("words.none")}</span>}
          </ViewRow>
          <ViewRow
            label={t("words.email")}
            action={item.email ? <CopyButton onClick={() => copy(item.email!, t("words.email"))} /> : null}
          >
            {item.email || <span className="text-muted">{t("words.none")}</span>}
          </ViewRow>
          <ViewRow
            label={t("words.telephone")}
            action={item.phone ? <CopyButton onClick={() => copy(item.phone!, t("words.telephone"))} /> : null}
          >
            {item.phone || <span className="text-muted">{t("words.none")}</span>}
          </ViewRow>
          {(item.emails ?? []).slice(1).map((email, index) => (
            <ViewRow
              key={email}
              label={t("vaultUi.emailN", { n: index + 2 })}
              action={<CopyButton onClick={() => copy(email, t("words.email"))} />}
            >
              {email}
            </ViewRow>
          ))}
          {(item.phones ?? []).slice(1).map((phone, index) => (
            <ViewRow
              key={phone}
              label={t("vaultUi.phoneN", { n: index + 2 })}
              action={<CopyButton onClick={() => copy(phone, t("words.telephone"))} />}
            >
              {phone}
            </ViewRow>
          ))}
          <ViewRow label={t("words.address")}>
            {addressLines(item).length ? (
              addressLines(item).map((l) => <div key={l}>{l}</div>)
            ) : (
              <span className="text-muted">{t("words.none")}</span>
            )}
          </ViewRow>
          <ViewRow label={t("words.type")}>
            <span>{t(`vault.kind.${item.kind ?? "home"}`)}</span>
          </ViewRow>
          {item.hints && <ViewRow label={t("words.hints")}>{item.hints}</ViewRow>}
        </div>
      )}
      {item.type === "login" && item.domain && !item.botCanRead && (
        <div className="mt-3 text-[12.5px] text-muted">{t("vaultUi.fillsOn", { domain: item.domain })}</div>
      )}
    </Sheet>
  );
}

function ViewRow({ label, children, action }: { label: string; children: ReactNode; action?: ReactNode }) {
  return (
    <div className="kin-detail-row flex min-h-[58px] items-center gap-3 px-4 py-2.5">
      <div className="min-w-0 flex-1">
        <div className="text-[12px] leading-4 text-muted">{label}</div>
        <div className="mt-0.5 min-w-0 text-[14px] leading-5 break-words">{children}</div>
      </div>
      {action && <div className="flex shrink-0 items-center gap-0.5 self-center">{action}</div>}
    </div>
  );
}

function CopyButton({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" className="kf-icon-btn" onClick={onClick} aria-label={t("words.copy")}>
      <CopyIcon size={16} aria-hidden="true" />
    </button>
  );
}

// ---------- forms ----------

export function Field({
  area,
  label,
  desktopLabel,
  children,
  hint,
}: {
  /** Its place in the form's grid (index.css, `.vault-field-*`). */
  area?: string;
  label: string;
  desktopLabel?: string;
  children: ReactNode;
  hint?: ReactNode;
}) {
  return (
    <label className={clsx("vault-field", area && `vault-field-${area}`)}>
      <span className="mb-1.5 block text-[13px] font-medium">
        <span className={desktopLabel ? "vault-mobile-label" : undefined}>{label}</span>
        {desktopLabel && <span className="vault-desktop-label">{desktopLabel}</span>}
      </span>
      {children}
      {hint && <span className="mt-1 block text-[11.5px] text-muted">{hint}</span>}
    </label>
  );
}

export const inputClass = "settings-input w-full placeholder:text-faint";

export function PasswordInput({
  value,
  onChange,
  placeholder,
  autoFocus,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  autoFocus?: boolean;
}) {
  const [show, setShow] = useState(false);
  return (
    <div className="relative">
      <input
        type={show ? "text" : "password"}
        autoComplete="new-password"
        autoFocus={autoFocus}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        className={clsx(inputClass, "pr-9")}
      />
      <button
        type="button"
        onClick={() => setShow(!show)}
        className="absolute top-1/2 right-1.5 grid size-6 -translate-y-1/2 place-items-center rounded-md text-muted hover:text-fg"
        aria-label={show ? t("words.hidePassword") : t("words.showPassword")}
      >
        {show ? <EyeOffIcon size={14} /> : <EyeIcon size={14} />}
      </button>
    </div>
  );
}

type RepeatedField = "website" | "phone" | "email";
function repeated(values: string[] | undefined, primary: string | undefined): string[] {
  return values?.length ? values : [primary ?? ""];
}

function RepeatedFields({
  kind,
  values,
  onChange,
}: {
  kind: RepeatedField;
  values: string[];
  onChange: (values: string[]) => void;
}) {
  const label = kind === "website" ? t("words.website") : kind === "phone" ? t("words.telephone") : t("words.email");
  return (
    <div className={`vault-repeated-fields vault-repeated-${kind}`} data-removable={values.length > 1 ? "" : undefined}>
      {values.map((value, index) => (
        <div key={index} className="vault-repeated-row">
          <Field
            label={
              index === 0 || kind === "website"
                ? label
                : kind === "phone"
                  ? t("vaultUi.phoneN", { n: index + 1 })
                  : t("vaultUi.emailN", { n: index + 1 })
            }
          >
            <input
              value={value}
              onChange={(event) => onChange(values.map((entry, at) => (at === index ? event.target.value : entry)))}
              type={kind === "phone" ? "tel" : kind === "email" ? "email" : "text"}
              inputMode={kind === "website" ? "url" : undefined}
              autoComplete={kind === "phone" ? "tel" : kind === "email" ? "email" : "off"}
              placeholder={
                kind === "website" ? "https://example.com" : kind === "phone" ? "(555) 555-5555" : "name@example.com"
              }
              className={inputClass}
            />
          </Field>
          {(index > 0 || (kind === "website" && values.length > 1)) && (
            <div className="vault-repeated-actions">
              {index > 0 && kind !== "website" && (
                <button type="button" onClick={() => onChange([value, ...values.filter((_, at) => at !== index)])}>
                  {t("vaultUi.makePrimary")}
                </button>
              )}
              <button
                type="button"
                className={kind === "website" ? "text-muted" : "text-danger"}
                onClick={() => onChange(values.filter((_, at) => at !== index))}
              >
                {t("words.remove")}
              </button>
            </div>
          )}
        </div>
      ))}
      <button
        type="button"
        className="vault-add-field"
        disabled={values.length >= 20}
        onClick={() => onChange([...values, ""])}
      >
        {kind === "website"
          ? t("vaultUi.addWebsite")
          : kind === "phone"
            ? t("vaultUi.addPhone")
            : t("vaultUi.addEmail")}
      </button>
    </div>
  );
}

export function ContactFields({
  value,
  onChange,
  compact,
}: {
  value: ContactInput;
  onChange: (v: ContactInput) => void;
  compact?: boolean;
}) {
  const f = (k: Exclude<keyof ContactInput, "emails" | "phones">) => ({
    value: value[k] ?? "",
    onChange: (e: React.ChangeEvent<HTMLInputElement>) => onChange({ ...value, [k]: e.target.value }),
  });
  return (
    <div className="vault-contact-fields space-y-2.5">
      <div className="vault-contact-group">
        {!compact && (
          <Field area="label" label={t("words.label")}>
            <input {...f("label")} placeholder={t("vaultUi.homeExample")} className={inputClass} />
          </Field>
        )}
        <Field area="full-name" label={t("vaultUi.fullName")}>
          <input {...f("name")} autoComplete="name" placeholder={t("words.optional")} className={inputClass} />
        </Field>
        <RepeatedFields
          kind="phone"
          values={repeated(value.phones, value.phone)}
          onChange={(phones) => onChange({ ...value, phones, phone: phones[0] ?? "" })}
        />
        <RepeatedFields
          kind="email"
          values={repeated(value.emails, value.email)}
          onChange={(emails) => onChange({ ...value, emails, email: emails[0] ?? "" })}
        />
      </div>
      <p className="vault-contact-caption">{t("vaultUi.contactNeeds")}</p>
      <div className="vault-address-title">{t("words.address")}</div>
      <div className="vault-contact-group">
        <Field area="country" label={t("vaultUi.country")}>
          <input
            {...f("country")}
            placeholder={t("vaultUi.countryExample")}
            autoComplete="country"
            className={inputClass}
          />
        </Field>
        <Field area="street" label={t("vaultUi.street")} desktopLabel={t("words.address")}>
          <input
            {...f("street")}
            autoComplete="address-line1"
            placeholder={t("vaultUi.streetAddress")}
            className={inputClass}
          />
        </Field>
        <Field area="apt-or-unit" label={t("vaultUi.apt")} desktopLabel={t("vaultUi.line2")}>
          <input {...f("apt")} autoComplete="address-line2" placeholder={t("words.optional")} className={inputClass} />
        </Field>
        <Field area="city" label={t("vaultUi.city")}>
          <input {...f("city")} placeholder={t("vaultUi.city")} autoComplete="address-level2" className={inputClass} />
        </Field>
        <Field area="state" label={t("vaultUi.state")} desktopLabel={t("vaultUi.stateRegion")}>
          <input
            {...f("state")}
            placeholder={t("vaultUi.state")}
            autoComplete="address-level1"
            className={inputClass}
          />
        </Field>
        <Field area="zip-code" label={t("vaultUi.zip")} desktopLabel={t("vaultUi.zipPostal")}>
          <input {...f("zip")} placeholder={t("vaultUi.zip")} autoComplete="postal-code" className={inputClass} />
        </Field>
      </div>
      <div className="kf-seg kin-kind-seg">
        {(["home", "work", "other"] satisfies NonNullable<ContactInput["kind"]>[]).map((kind) => (
          <button
            key={kind}
            type="button"
            onClick={() => onChange({ ...value, kind })}
            aria-pressed={(value.kind ?? "home") === kind}
            className="kf-seg-item"
          >
            {t(`vault.kind.${kind}`)}
          </button>
        ))}
      </div>
    </div>
  );
}

export function EditDialog({
  item,
  type,
  onClose,
}: {
  item: VaultItem | null;
  type?: "login" | "contact";
  onClose: () => void;
}) {
  const kind = item?.type ?? type ?? "login";
  const [login, setLogin] = useState<LoginInput>(() =>
    item?.type === "login"
      ? {
          title: item.title,
          website: item.website ?? "",
          websites: item.websites,
          username: item.username ?? "",
          hints: item.hints ?? "",
          botCanRead: item.botCanRead === true,
        }
      : { website: "", username: "", password: "", hints: "", botCanRead: false },
  );
  const [password, setPassword] = useState("");
  const [contact, setContact] = useState<ContactInput>(() => {
    if (item?.type !== "contact") return { kind: "home" };
    const { id: _i, type: _t, createdAt: _c, updatedAt: _u, title: _ti, ...rest } = item;
    return rest;
  });
  const [busy, setBusy] = useState(false);
  // (custom roles) The bots in reach that use a new login.
  const role = useServerOwnerOnly();
  const [bots, setBots] = useState<readonly string[]>([]);
  const websites = repeated(login.websites, login.website);
  const domain = siteDomain(websites.find((value) => value.trim()));
  const wasDomainTitle = item?.type === "login" && (item.title === item.domain || !item.title);

  const canSave =
    kind === "login"
      ? Boolean(domain || login.title?.trim())
      : Boolean(
          repeated(contact.emails, contact.email).some((value) => value.trim()) ||
          repeated(contact.phones, contact.phone).some((value) => value.trim()) ||
          contact.street?.trim(),
        );
  const save = async () => {
    if (!canSave || busy) return;
    setBusy(true);
    try {
      let saved: VaultItem;
      if (kind === "login") {
        const title = !login.title?.trim() || wasDomainTitle ? domain || login.title : login.title;
        const body: LoginInput = { ...login, title };
        if (!item || password) body.password = password;
        saved = item ? await vaultApi.update(item.id, body) : await vaultApi.create({ type: "login", ...body }, bots);
      } else {
        const title = contact.label || contact.name || contact.email || t("words.contactInfo");
        saved = item
          ? await vaultApi.update(item.id, { ...contact, title })
          : await vaultApi.create({ type: "contact", ...contact, title });
      }
      useApp.setState((s) => ({ vault: [...(s.vault ?? []).filter((entry) => entry.id !== saved.id), saved] }));
      toast(item ? t("words.savedShort") : t("vaultUi.saved"));
      onClose();
    } catch (e: any) {
      toast(e.message);
      setBusy(false);
    }
  };

  return (
    <Sheet
      title={
        item
          ? t("vaultUi.editNamed", { title: item.title })
          : kind === "login"
            ? t("vaultUi.newLogin")
            : t("vaultUi.newContact")
      }
      className={clsx("vault-edit-sheet", kind === "login" ? "vault-login-sheet" : "vault-contact-sheet")}
      headerActions={
        kind === "login" ? (
          <Pill className="vault-header-save" variant="soft" onClick={save} disabled={!canSave || busy}>
            {busy ? <Spinner /> : t("words.save")}
          </Pill>
        ) : undefined
      }
      icon={
        kind === "login" ? <SiteIcon domain={domain} size={30} /> : <UserRoundIcon size={18} className="text-muted" />
      }
      onClose={onClose}
      footer={
        <>
          <span className="flex-1" />
          <Pill className="vault-cancel-edit" variant="soft" onClick={onClose}>
            {t("words.cancel")}
          </Pill>
          <Pill onClick={save} disabled={!canSave || busy}>
            {busy && <Spinner />} {kind === "login" ? t("vaultUi.saveLogin") : t("vaultUi.saveContact")}
          </Pill>
        </>
      }
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        <fieldset disabled={busy} className="min-w-0 space-y-2.5">
          {kind === "login" ? (
            <>
              <Field area="name" label={t("words.name")}>
                <input
                  value={login.title ?? ""}
                  onChange={(e) => setLogin({ ...login, title: e.target.value })}
                  className={inputClass}
                />
              </Field>
              <RepeatedFields
                kind="website"
                values={websites}
                onChange={(websites) => setLogin({ ...login, websites, website: websites[0] ?? "" })}
              />
              <div className="vault-credentials">
                <Field label={t("vaultUi.userOrEmail")}>
                  <input
                    value={login.username ?? ""}
                    onChange={(e) => setLogin({ ...login, username: e.target.value })}
                    autoComplete="off"
                    className={inputClass}
                  />
                </Field>
                <Field label={t("words.password")}>
                  <PasswordInput
                    value={password}
                    onChange={setPassword}
                    placeholder={item?.type === "login" && item.hasPassword ? t("vaultUi.unchanged") : ""}
                  />
                </Field>
              </div>
              {role && item?.type === "login" && item.mine !== true && (
                <p className="vault-hints-helper">{t("roleVault.newSite")}</p>
              )}
              <Field area="hints" label={t("words.hints")}>
                <textarea
                  value={login.hints ?? ""}
                  onChange={(e) => setLogin({ ...login, hints: e.target.value })}
                  rows={2}
                  className={clsx(inputClass, "h-auto resize-none py-2")}
                />
              </Field>
              <p className="vault-hints-helper">{t("vaultUi.tellWhen")}</p>
              <div className="kf-inset flex items-center gap-4">
                <span className="min-w-0 flex-1">
                  <span className="block text-[14px] leading-5 font-medium">{t("vaultUi.apiToken")}</span>
                  <span className="block text-[12.5px] leading-[18px] text-muted">{t("vaultUi.apiTokenText")}</span>
                </span>
                <Switch
                  checked={login.botCanRead === true}
                  onChange={(v) => setLogin({ ...login, botCanRead: v })}
                  label={t("vaultUi.apiToken")}
                />
              </div>
              {role && !item && (
                <div className="kf-inset">
                  <span className="block text-[14px] leading-5 font-medium">{t("roleVault.who")}</span>
                  <span className="mb-1 block text-[12.5px] leading-[18px] text-muted">{t("roleVault.whoMine")}</span>
                  <BotChoices
                    value={bots}
                    onChange={(bot, on) =>
                      setBots((now) => (on ? [...now, bot.slug] : now.filter((slug) => slug !== bot.slug)))
                    }
                  />
                </div>
              )}
            </>
          ) : (
            <>
              <ContactFields value={contact} onChange={setContact} />
              <Field area="hints" label={t("words.hints")}>
                <textarea
                  value={contact.hints ?? ""}
                  onChange={(e) => setContact({ ...contact, hints: e.target.value })}
                  rows={2}
                  className={clsx(inputClass, "h-auto resize-none py-2")}
                />
              </Field>
              <p className="vault-hints-helper">{t("vaultUi.tellWhen")}</p>
            </>
          )}
          <button type="submit" hidden />
        </fieldset>
      </form>
    </Sheet>
  );
}

export function ImportDialog({ onClose }: { onClose: () => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [parsed, setParsed] = useState<(CsvImport & { fileName: string }) | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const logins = parsed?.items.filter((i) => i.type === "login").length ?? 0;
  const contacts = (parsed?.items.length ?? 0) - logins;

  const read = async (file: File) => {
    setError("");
    setParsed(null);
    if (file.size > 20 * 1024 * 1024) return setError(t("vaultUi.tooBig"));
    try {
      const result = parseVaultCsv(await file.text());
      if (!result.items.length) return setError(t("vaultUi.nothingFound"));
      setParsed({ ...result, fileName: file.name });
    } catch {
      setError(t("vaultUi.notCsv"));
    }
  };
  const doImport = async () => {
    if (!parsed) return;
    setBusy(true);
    try {
      const r = await vaultApi.import(parsed.items);
      try {
        useApp.setState({ vault: await vaultApi.list() });
      } catch {
        toast(t("vaultUi.refreshFailed"));
        onClose();
        return;
      }
      toast(t("vaultUi.imported", { count: r.added + r.updated, skipped: r.skipped }));
      onClose();
    } catch (e: any) {
      setError(e.message);
      setBusy(false);
    }
  };

  return (
    <Sheet
      title={t("vaultUi.importTitle")}
      icon={<FileUpIcon size={18} className="text-muted" />}
      onClose={onClose}
      footer={
        <>
          <span className="flex-1" />
          <Pill className="vault-cancel-edit" variant="soft" onClick={onClose}>
            {t("words.cancel")}
          </Pill>
          <Pill onClick={doImport} disabled={!parsed || busy}>
            {busy && <Spinner />} {t("vaultUi.importN", { count: parsed ? parsed.items.length : "" })}
          </Pill>
        </>
      }
    >
      <p className="text-[13.5px] leading-5 text-muted">{t("vaultUi.howExport")}</p>
      <p className="mt-2 text-[13.5px] leading-5 text-muted">{t("vaultUi.local")}</p>
      <input
        ref={input}
        type="file"
        accept=".csv,text/csv"
        hidden
        onChange={(e) => e.target.files?.[0] && read(e.target.files[0])}
      />
      <Pill variant="soft" className="mt-4" onClick={() => input.current?.click()}>
        <FileUpIcon size={14} /> {t("vaultUi.chooseCsv")}
      </Pill>
      {parsed && (
        <div className="kf-inset mt-4 text-[13px]">
          <div className="truncate font-medium">{parsed.fileName}</div>
          <div className="mt-0.5 text-muted">
            {t("vaultUi.fileSummary", { format: formatName(parsed.format), logins, contacts, skipped: parsed.skipped })}
          </div>
          <div className="mt-2 text-[12px] text-muted">{t("vaultUi.updates")}</div>
        </div>
      )}
      {error && (
        <div className="mt-3">
          <ErrorNote>{error}</ErrorNote>
        </div>
      )}
      <p className="mt-4 text-[12.5px] leading-[18px] text-muted">{t("vaultUi.deleteFile")}</p>
    </Sheet>
  );
}
