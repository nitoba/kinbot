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
import { clsx } from "clsx";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  addressLines,
  contactSummary,
  exportCsv,
  vaultApi,
  type VaultContact,
  type VaultItem,
  type VaultLogin,
} from "../../lib/vault";
import { toast, useApp } from "../../store";
import { EditDialog, ImportDialog, ItemDialog, ItemIcon, copy } from "../Vault";
import { Pill } from "../ui";
import { Target } from "./SettingRows";
import {
  Group,
  IconTile,
  ListRow,
  MenuPopup,
  MoreMenu,
  Notice,
  Panel,
  RowsSkeleton,
  type MenuItem,
} from "./SettingsKit";
import { t } from "../../lib/i18n";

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
  if (item.phone || item.phones?.length) return <PhoneIcon size={17} />;
  if (item.email || item.emails?.length) return <MailIcon size={17} />;
  if (addressLines(item).length) return <MapPinIcon size={17} />;
  return <UserRoundIcon size={17} />;
}

function AddMenu({ onPick }: { onPick: (sheet: Exclude<Sheet, null>) => void }) {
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
  return (
    <>
      <Pill
        ref={anchor}
        aria-label={t("vault.addItem")}
        aria-haspopup="menu"
        aria-expanded={open}
        // i18n-ok: class names
        className="bg-bot! text-on-bot!"
        onClick={() => setOpen((value) => !value)}
      >
        <PlusIcon size={15} aria-hidden="true" /> {t("vault.addItem")}
      </Pill>
      {open && <MenuPopup anchor={anchor} label={t("vault.addItem")} items={items} onClose={() => setOpen(false)} />}
    </>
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
      <Panel>
        <div className="px-3.5 py-3">
          <div className="mb-2 flex items-center gap-2 text-[12.5px] font-semibold">
            <EyeIcon size={14} aria-hidden="true" className="text-text-subtle" />
            <span className="min-w-0 flex-1 truncate">{t("vault.revealedTitle", { title: revealed.title })}</span>
            <span className="font-normal text-text-subtle tabular-nums">{t("vault.hidesIn", { seconds: left })}</span>
            <button
              type="button"
              aria-label={t("vault.hide")}
              onClick={() => onHide(true)}
              className="grid size-6 place-items-center rounded-md text-text-subtle hover:bg-hover"
            >
              <XIcon size={13} aria-hidden="true" />
            </button>
          </div>
          <div className="flex items-center gap-2 rounded-lg bg-app px-3 py-1.5">
            <code className="min-w-0 flex-1 font-mono text-[13px] break-all">{revealed.password}</code>
            {/* i18n-ok: class names */}
            <Pill variant="soft" className="h-8! px-3!" onClick={() => copy(revealed.password, t("vault.password"))}>
              <CopyIcon size={13} aria-hidden="true" /> {t("vault.copy")}
            </Pill>
          </div>
        </div>
      </Panel>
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

export function VaultSection() {
  const items = useApp((state) => state.vault);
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
    const q = query.trim().toLowerCase();
    const sort = <T extends VaultItem>(list: T[]) =>
      list
        .filter(
          (item) =>
            !q ||
            [
              item.title,
              item.type === "login"
                ? `${(item.websites ?? [item.website]).join(" ")} ${item.username} ${item.hints}`
                : `${contactSummary(item)} ${item.label} ${addressLines(item).join(" ")}`,
            ]
              .join(" ")
              .toLowerCase()
              .includes(q),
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
  const found = matches.logins.length + matches.contacts.length;

  return (
    <Target id="vault.items">
      <div className="mb-6 flex items-center gap-2.5">
        <label className="flex h-9 min-w-0 flex-1 items-center gap-2 rounded-lg border border-line bg-fill-1 px-3 focus-within:border-line-strong">
          <SearchIcon size={14} aria-hidden="true" className="shrink-0 text-text-placeholder" />
          <input
            aria-label={t("vault.search")}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={items ? t("vault.searchCount", { count: total }) : t("vault.search")}
            className="min-w-0 flex-1 bg-transparent text-[13px] outline-none placeholder:text-text-placeholder"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery("")}
              className="text-text-subtle hover:text-fg"
              aria-label={t("vault.clearSearch")}
            >
              <XIcon size={13} aria-hidden="true" />
            </button>
          )}
        </label>
        <AddMenu onPick={setSheet} />
      </div>

      {error && (
        <Notice tone="danger" title={t("vault.loadFailed")}>
          <span role="alert">{error}</span>
          <div className="mt-2">
            <Pill variant="soft" onClick={() => void load()}>
              {t("vault.retry")}
            </Pill>
          </div>
        </Notice>
      )}
      {loading && (
        <Group title={t("vault.logins")}>
          <RowsSkeleton rows={3} label={t("vault.loading")} />
        </Group>
      )}
      {none && (
        <div
          role="status"
          className="flex flex-col items-center gap-2 rounded-[16px] border border-dashed border-line px-6 py-10 text-center text-[13px] text-text-subtle"
        >
          <IconTile>
            <KeyRoundIcon size={17} />
          </IconTile>
          {t("vault.empty")}
        </div>
      )}
      {items !== null && !none && found === 0 && (
        <p role="status" className="px-1 py-6 text-center text-[13px] text-text-subtle">
          {t("vault.noMatches")}
        </p>
      )}
      {matches.logins.length > 0 && (
        <Group title={t("vault.logins")}>
          <Panel>
            {matches.logins.map((item) => (
              <ListRow
                key={item.id}
                data-item={item.id}
                lead={<ItemIcon item={item} size={36} />}
                title={
                  <button
                    type="button"
                    onClick={() => setSheet({ kind: "view", id: item.id })}
                    className="min-w-0 truncate text-left hover:underline"
                  >
                    {item.title}
                  </button>
                }
                sub={item.username || item.domain || t("vault.noUsername")}
                end={
                  <>
                    {item.hasPassword && (
                      <button
                        type="button"
                        data-reveal
                        aria-label={t("vault.reveal", { title: item.title })}
                        onClick={() => void reveal(item)}
                        className="grid size-8 place-items-center rounded-lg text-text-subtle hover:bg-hover hover:text-fg"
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
                        ...(item.hasPassword
                          ? [{ label: t("vault.copyPassword"), onSelect: () => void copyPassword(item) }]
                          : []),
                      ]}
                    />
                  </>
                }
              />
            ))}
          </Panel>
        </Group>
      )}
      {matches.contacts.length > 0 && (
        <Group title={t("vault.contact")}>
          <Panel>
            {matches.contacts.map((item) => (
              <ListRow
                key={item.id}
                data-item={item.id}
                lead={<IconTile>{contactIcon(item)}</IconTile>}
                title={
                  <button
                    type="button"
                    onClick={() => setSheet({ kind: "view", id: item.id })}
                    className="min-w-0 truncate text-left hover:underline"
                  >
                    {item.title}
                  </button>
                }
                sub={contactSummary(item) || t("vault.contact")}
                end={
                  <>
                    {item.kind && (
                      <span className="rounded-md bg-fill-2 px-2 py-0.5 text-[11.5px] text-text-subtle capitalize">
                        {item.kind}
                      </span>
                    )}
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
          </Panel>
        </Group>
      )}
      {shownRevealed && <RevealedCard revealed={shownRevealed} onHide={hideRevealed} />}
      {items !== null && total > 0 && (
        <div className={clsx("flex flex-wrap items-center gap-x-4 gap-y-1 px-1 text-[12px] text-text-subtle")}>
          <button
            type="button"
            onClick={() => void exportCsv("login").catch(() => toast(t("vault.exportFailed")))}
            className="inline-flex items-center gap-1 underline-offset-2 hover:text-fg hover:underline"
          >
            <DownloadIcon size={12} aria-hidden="true" /> {t("vault.exportLogins")}
          </button>
          <button
            type="button"
            onClick={() => void exportCsv("contact").catch(() => toast(t("vault.exportFailed")))}
            className="inline-flex items-center gap-1 underline-offset-2 hover:text-fg hover:underline"
          >
            <DownloadIcon size={12} aria-hidden="true" /> {t("vault.exportContact")}
          </button>
          <span className="basis-full">{t("vault.exception")}</span>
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
