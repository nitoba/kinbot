// Settings › Vault (board "07 · Settings · Vault"): a search and Add item, the logins and the contact info as two
// lists, and a "Revealed" card for a password you asked to see. It does what Kinbot's `VaultPane` did: add a login or
// contact info, import from a CSV, search, open an item to view, edit, copy or remove it, and export to CSV. The item
// dialogs are Kinbot's (`components/Vault.tsx`), already in the modal system. Passwords come only when asked for.
import {
  CopyIcon,
  DownloadIcon,
  EyeIcon,
  FileUpIcon,
  KeyRoundIcon,
  MailIcon,
  MapPinIcon,
  PhoneIcon,
  PlusIcon,
  SearchIcon,
  UserRoundIcon,
  XIcon,
} from "../../icons";
import { useEffect, useMemo, useRef, useState, Fragment } from "react";
import {
  addressLines,
  contactSummary,
  exportCsv,
  vaultApi,
  type VaultContact,
  type VaultItem,
  type VaultLogin,
} from "../../lib/vault";
import { useServerOwnerOnly } from "../../lib/kinbot/people/serverOwnerOnly";
import { toast, useApp } from "../../store";
import { EditDialog, ImportDialog, ItemDialog, ItemIcon, copy } from "../Vault";
import { Pill } from "../ui";
import { Target } from "./SettingRows";
import { MenuPopup, MoreMenu, type MenuItem } from "./SettingsKit";
import {
  Badge,
  BoneRows,
  Card,
  Chip,
  Empty,
  ErrorNote,
  Inset,
  Loading,
  Row,
  Section,
  Tile,
  useListMotion,
  useRemembered,
} from "./finish";
import { t } from "../../lib/i18n";
import { Addresses } from "./Addresses";
import { foldIncludes } from "../../../../shared/fold.mts";
import { LoginBots } from "./people/RoleVault";
import { useVaultAsks, VaultAskChip, VaultAskPanel, VaultAskProblem, VaultAskToggle } from "./VaultAsk";

type Sheet =
  | null
  | { kind: "view"; id: string }
  | { kind: "edit"; id: string }
  | { kind: "new"; type: "login" | "contact" }
  | { kind: "import" };

/** How long a revealed password stays on the page before it hides itself. */
export const REVEAL_SECONDS = 30;

type Revealed = { id: string; title: string; password: string; until: number };

function contactIcon(item: VaultContact) {
  if (item.phone || item.phones?.length) return <PhoneIcon size={19} />;
  if (item.email || item.emails?.length) return <MailIcon size={19} />;
  if (addressLines(item).length) return <MapPinIcon size={19} />;
  return <UserRoundIcon size={19} />;
}

/** A small safe: its wheel turns, and its light is on. */
function VaultArt() {
  return (
    <span aria-hidden="true" className="kin-safe">
      <i />
      <span>
        <KeyRoundIcon size={18} />
      </span>
    </span>
  );
}

function AddMenu({ onPick }: { onPick: (sheet: Exclude<Sheet, null>) => void }) {
  // (custom roles) Somebody whose role has the Vault adds logins: contacts and importing are the server owner's.
  const role = useServerOwnerOnly();
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const items: MenuItem[] = [
    {
      icon: <KeyRoundIcon size={14} />,
      label: t("vault.login"),
      onSelect: () => onPick({ kind: "new", type: "login" }),
    },
    {
      icon: <UserRoundIcon size={14} />,
      label: t("vault.contact"),
      onSelect: () => onPick({ kind: "new", type: "contact" }),
    },
    {
      icon: <FileUpIcon size={14} />,
      label: t("vault.importCsv"),
      separated: true,
      onSelect: () => onPick({ kind: "import" }),
    },
  ];
  if (role)
    return (
      <Pill className="max-md:h-11" onClick={() => onPick({ kind: "new", type: "login" })}>
        <PlusIcon size={14} aria-hidden="true" /> {t("roleVault.add")}
      </Pill>
    );
  return (
    <>
      <Pill
        ref={anchor}
        aria-label={t("vault.addItem")}
        aria-haspopup="menu"
        aria-expanded={open}
        className="max-md:h-11"
        onClick={() => setOpen((value) => !value)}
      >
        <PlusIcon size={14} aria-hidden="true" /> {t("vault.addItem")}
      </Pill>
      {open && <MenuPopup anchor={anchor} label={t("vault.addItem")} items={items} onClose={() => setOpen(false)} />}
    </>
  );
}

/** The time left, as a ring that empties. */
function Countdown({ left }: { left: number }) {
  return (
    <span aria-hidden="true" className="kin-countdown">
      <svg viewBox="0 0 38 38" width={38} height={38}>
        <circle cx="19" cy="19" r="17" />
        <circle cx="19" cy="19" r="17" pathLength={1} style={{ strokeDashoffset: 1 - left / REVEAL_SECONDS }} />
      </svg>
      <EyeIcon size={19} />
    </span>
  );
}

/** A password you asked to see: shown for a little while, with Copy, then hidden again. */
function RevealedCard({ revealed, onHide }: { revealed: Revealed; onHide: (byPerson: boolean) => void }) {
  const [left, setLeft] = useState(() => Math.max(0, Math.ceil((revealed.until - Date.now()) / 1000)));
  useEffect(() => {
    const tick = () => {
      const seconds = Math.ceil((revealed.until - Date.now()) / 1000);
      if (seconds <= 0) onHide(false);
      else setLeft(seconds);
    };
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [revealed, onHide]);
  const card = useRef<HTMLElement>(null);
  // Near the item it came from, not below the fold: it scrolls into view when it opens.
  useEffect(() => {
    card.current?.scrollIntoView?.({ block: "nearest" });
  }, []);
  return (
    <section ref={card} aria-label={t("vault.revealed")} className="mb-6">
      {/* Said once when it opens: the countdown below changes every second and isn't read out. */}
      <span role="status" aria-live="polite" className="sr-only">
        {t("vault.revealedSaid", { title: revealed.title, seconds: REVEAL_SECONDS })}
      </span>
      <Card tint="var(--bot)" selected className="kin-swap p-4">
        <div className="mb-3 flex items-center gap-3">
          <Countdown left={left} />
          <div className="min-w-0 flex-1">
            <div className="truncate text-[14px] font-medium">
              {t("vault.revealedTitle", { title: revealed.title })}
            </div>
            <div className="text-[12.5px] text-muted tabular-nums">{t("vault.hidesIn", { seconds: left })}</div>
          </div>
          <button type="button" aria-label={t("vault.hide")} onClick={() => onHide(true)} className="kf-icon-btn">
            <XIcon size={16} aria-hidden="true" />
          </button>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Inset className="flex min-h-[44px] flex-1 items-center">
            <code className="min-w-0 font-mono text-[14px] break-all select-all">{revealed.password}</code>
          </Inset>
          <Pill variant="tonal" className="h-[44px]" onClick={() => copy(revealed.password, t("vault.password"))}>
            <CopyIcon size={15} aria-hidden="true" /> {t("vault.copy")}
          </Pill>
        </div>
      </Card>
    </section>
  );
}

async function copyPassword(item: VaultLogin) {
  try {
    copy((await vaultApi.reveal(item.id)).password ?? "", t("vault.password"));
  } catch (cause) {
    toast(cause instanceof Error ? cause.message : t("vault.copyFailed"));
  }
}

const changedBy = ({ by }: { by: string }) => t("vaultEarlier.chip", { name: by || t("vaultEarlier.somebody") });

export function VaultSection() {
  const items = useApp((state) => state.vault);
  const role = useServerOwnerOnly();
  /** A password is shown to the server's owner, and to who typed it. */
  const shows = (item: VaultLogin) => item.hasPassword && (!role || item.mine === true);
  // ("Acesso fino") Which logins ask before each use, and the one whose panel is open.
  const asks = useVaultAsks();
  const [askOpen, setAskOpen] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [sheet, setSheet] = useState<Sheet>(null);
  const [error, setError] = useState("");
  const [revealed, setRevealed] = useState<Revealed | null>(null);
  // A password on the page goes with its item: once the item is gone from the list, so is the password.
  const gone = revealed !== null && items !== null && !items.some((item) => item.id === revealed.id);
  if (gone) setRevealed(null);
  const shownRevealed = gone ? null : revealed;
  const hideRevealed = (byPerson: boolean) => {
    const id = revealed?.id;
    setRevealed(null);
    // Hide held the focus and is gone: back to the eye that opened the card. A timeout leaves the focus where it is.
    if (byPerson)
      requestAnimationFrame(() =>
        document.querySelector<HTMLElement>(`[data-item="${id}"] [data-reveal]`)?.focus({ preventScroll: true }),
      );
  };

  const load = () =>
    vaultApi.list().then(
      (vault) => {
        useApp.setState({ vault });
        setError("");
      },
      (cause: unknown) => setError(cause instanceof Error ? cause.message : t("vault.loadFailed")),
    );
  useEffect(() => {
    let active = true;
    vaultApi
      .list()
      .then((vault) => {
        if (active) useApp.setState({ vault });
      })
      .catch((cause: unknown) => {
        if (active) setError(cause instanceof Error ? cause.message : t("vault.loadFailed"));
      });
    return () => {
      active = false;
    };
  }, []);

  const matches = useMemo(() => {
    const q = query.trim();
    const sort = <T extends VaultItem>(list: T[]) =>
      list
        .filter((item) =>
          foldIncludes(
            [
              item.title,
              item.type === "login"
                ? `${(item.websites ?? [item.website]).join(" ")} ${item.username} ${item.hints}`
                : `${contactSummary(item)} ${item.label} ${addressLines(item).join(" ")}`,
            ].join(" "),
            q,
          ),
        )
        .toSorted((a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: "base" }));
    const all = items ?? [];
    return {
      logins: sort(all.filter((item): item is VaultLogin => item.type === "login")),
      contacts: sort(all.filter((item): item is VaultContact => item.type === "contact")),
      total: all.length,
    };
  }, [items, query]);
  const total = matches.total;

  const reveal = async (item: VaultLogin) => {
    try {
      const full = await vaultApi.reveal(item.id);
      setRevealed({
        id: item.id,
        title: item.title,
        password: full.password ?? "",
        until: Date.now() + REVEAL_SECONDS * 1000,
      });
    } catch (cause) {
      toast(cause instanceof Error ? cause.message : t("vault.revealFailed"));
    }
  };
  const loading = items === null && !error;
  const none = items !== null && total === 0;
  const shape = useRemembered("vault.logins", items ? matches.logins.length : undefined, 3);
  const loginRows = useListMotion<HTMLDivElement>();
  const contactRows = useListMotion<HTMLDivElement>();
  const found = matches.logins.length + matches.contacts.length;

  return (
    <Target id="vault.items">
      {error && (
        <div className="mb-6">
          <ErrorNote title={t("vault.loadFailed")} onRetry={() => void load()} retry={t("vault.retry")}>
            {error}
          </ErrorNote>
        </div>
      )}
      {!(error && !items) && (
        <div className="mb-6 flex items-center gap-2.5">
          <label className="kf-search min-w-0 flex-1 max-md:h-11">
            <SearchIcon size={15} aria-hidden="true" />
            <input
              aria-label={t("vault.search")}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={items ? t("vault.searchCount", { count: total }) : t("vault.search")}
              className="text-[13.5px]"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery("")}
                className="grid size-6 place-items-center rounded-md text-muted hover:bg-hover hover:text-fg"
                aria-label={t("vault.clearSearch")}
              >
                <XIcon size={14} aria-hidden="true" />
              </button>
            )}
          </label>
          <AddMenu onPick={setSheet} />
        </div>
      )}
      {shownRevealed && <RevealedCard revealed={shownRevealed} onHide={hideRevealed} />}
      {loading && (
        <Section title={t("vault.logins")}>
          <Loading loading label={t("vault.loading")} skeleton={<BoneRows rows={shape} end={56} />}>
            {null}
          </Loading>
        </Section>
      )}
      {none && (
        <Card tint="var(--bot)" role="status">
          <Empty art={<VaultArt />} title={t(role ? "roleVault.emptyTitle" : "vault.emptyTitle")}>
            {t(role ? "roleVault.empty" : "vault.empty")}
          </Empty>
        </Card>
      )}
      {items !== null && !none && found === 0 && (
        <div role="status" className="kf-card">
          <Empty mood="curious" title={t("vault.noMatches")} />
        </div>
      )}
      <VaultAskProblem asks={asks} />
      {matches.logins.length > 0 && (
        <Section title={t("vault.logins")} badge={<Badge>{matches.logins.length}</Badge>}>
          <div ref={loginRows} className="kf-rows settings-card">
            {matches.logins.map((item) => (
              <Fragment key={item.id}>
                <Row
                  data-key={item.id}
                  data-item={item.id}
                  className="kin-open-row"
                  lead={<ItemIcon item={item} size={38} />}
                  title={
                    <button
                      type="button"
                      onClick={() => setSheet({ kind: "view", id: item.id })}
                      className="kin-open-row-go"
                    >
                      {item.title}
                    </button>
                  }
                  detail={
                    // One line: an address isn't broken in two on a phone.
                    <>
                      <span className="block truncate" title={item.username || item.domain}>
                        <Addresses text={item.username || item.domain || t("vault.noUsername")} />
                      </span>
                      {item.earlier && (
                        <span className="block truncate text-warn-text md:hidden">{t("vaultEarlier.short")}</span>
                      )}
                    </>
                  }
                  end={
                    <>
                      {item.earlier && (
                        <Chip tone="warn" className="max-md:hidden">
                          {changedBy(item.earlier)}
                        </Chip>
                      )}
                      {asks.asks(item.id) && <VaultAskChip />}
                      <VaultAskToggle
                        id={item.id}
                        title={item.title}
                        asks={asks.asks(item.id)}
                        open={askOpen === item.id}
                        onToggle={() => setAskOpen(askOpen === item.id ? null : item.id)}
                      />
                      {shows(item) && (
                        <button
                          type="button"
                          data-reveal
                          aria-label={t("vault.reveal", { title: item.title })}
                          onClick={() => void reveal(item)}
                          className="kf-icon-btn"
                        >
                          <EyeIcon size={16} aria-hidden="true" />
                        </button>
                      )}
                      <MoreMenu
                        label={t("vault.optionsOf", { title: item.title })}
                        items={[
                          { label: t("vault.open"), onSelect: () => setSheet({ kind: "view", id: item.id }) },
                          { label: t("vault.edit"), onSelect: () => setSheet({ kind: "edit", id: item.id }) },
                          ...(item.username
                            ? [
                                {
                                  label: t("vault.copyUsername"),
                                  onSelect: () => copy(item.username!, t("vault.username")),
                                },
                              ]
                            : []),
                          ...(shows(item)
                            ? [{ label: t("vault.copyPassword"), onSelect: () => void copyPassword(item) }]
                            : []),
                        ]}
                      />
                    </>
                  }
                />
                {askOpen === item.id && (
                  <>
                    <VaultAskPanel id={item.id} asks={asks} />
                    {role && <LoginBots item={item} />}
                  </>
                )}
              </Fragment>
            ))}
          </div>
        </Section>
      )}
      {matches.contacts.length > 0 && (
        <Section title={t("vault.contact")} badge={<Badge>{matches.contacts.length}</Badge>}>
          <div ref={contactRows} className="kf-rows settings-card">
            {matches.contacts.map((item) => (
              <Row
                key={item.id}
                data-key={item.id}
                data-item={item.id}
                className="kin-open-row"
                lead={<Tile>{contactIcon(item)}</Tile>}
                title={
                  <button
                    type="button"
                    onClick={() => setSheet({ kind: "view", id: item.id })}
                    className="kin-open-row-go"
                  >
                    {item.title}
                  </button>
                }
                detail={contactSummary(item) || t("vault.contact")}
                end={
                  <>
                    {item.kind && <Chip>{t(`vault.kind.${item.kind}`)}</Chip>}
                    <MoreMenu
                      label={t("vault.optionsOf", { title: item.title })}
                      items={[
                        { label: t("vault.open"), onSelect: () => setSheet({ kind: "view", id: item.id }) },
                        { label: t("vault.edit"), onSelect: () => setSheet({ kind: "edit", id: item.id }) },
                      ]}
                    />
                  </>
                }
              />
            ))}
          </div>
        </Section>
      )}
      {items !== null && total > 0 && !role && (
        <div>
          <div className="-ml-2 flex flex-wrap gap-1">
            <Pill
              variant="ghost"
              className="text-muted hover:text-fg max-md:h-11"
              onClick={() => void exportCsv("login").catch(() => toast(t("vault.exportFailed")))}
            >
              <DownloadIcon size={14} aria-hidden="true" /> {t("vault.exportLogins")}
            </Pill>
            <Pill
              variant="ghost"
              className="text-muted hover:text-fg max-md:h-11"
              onClick={() => void exportCsv("contact").catch(() => toast(t("vault.exportFailed")))}
            >
              <DownloadIcon size={14} aria-hidden="true" /> {t("vault.exportContact")}
            </Pill>
          </div>
          <p className="kf-section-note mt-1">{t("vault.exception")}</p>
        </div>
      )}

      {sheet?.kind === "view" && (
        <ItemDialog
          id={sheet.id}
          onEdit={() => setSheet({ kind: "edit", id: sheet.id })}
          onClose={() => setSheet(null)}
        />
      )}
      {sheet?.kind === "edit" && (
        <EditDialog
          item={items?.find((item) => item.id === sheet.id) ?? null}
          onClose={() => setSheet({ kind: "view", id: sheet.id })}
        />
      )}
      {sheet?.kind === "new" && <EditDialog type={sheet.type} item={null} onClose={() => setSheet(null)} />}
      {sheet?.kind === "import" && <ImportDialog onClose={() => setSheet(null)} />}
    </Target>
  );
}
