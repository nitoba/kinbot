// The theme gallery of Settings › Appearance (issue #118, board "14 · Themes · Gallery"): the ten presets, your own
// themes, "New theme", and Import and Export. A card is a button that wears the theme at once (the whole app cross-fades); its
// "…" menu duplicates, edits, exports and removes. Presets are never edited: "Edit" on one makes a copy first.
import { clsx } from "clsx";
import { CopyIcon, DownloadIcon, PencilIcon, PlusIcon, RefreshCwIcon, TrashIcon, UploadIcon } from "../../icons";
import { useEffect, useRef, useState } from "react";
import { PRESET_IDS, presetFace, type PresetId } from "../../../../shared/theme-presets.mts";
import { resolveFace, type KinbotTheme } from "../../../../shared/theme.mts";
import { duplicate } from "../../lib/kinbot/themeEditor";
import { presetAsTheme, presetCopy } from "../../lib/kinbot/themeFiles";
import { lookOf } from "../../lib/kinbot/themeLook";
import { removeTheme, restoreTheme, useThemes, type StoredTheme } from "../../lib/kinbot/themeStore";
import type { Settings } from "../../lib/types";
import { saveSettings, toast } from "../../store";
import { t } from "../../lib/i18n";
import { Pill } from "../ui";
import { SectionHead } from "./finish";
import { DrawnCheck } from "./OptionRow";
import { MoreMenu } from "./SettingsKit";
import { entryOf } from "./SettingRows";
import { ThemeThumb } from "./ThemeParts";

/** What a person must know before picking a preset: that it has no light face. */
const presetNote = (id: PresetId): string | undefined =>
  id === "amoled" || id === "graphite" ? t("theme.note.darkOnly") : undefined;

/** A preset's name in the current language (the name kept in a theme file stays what PRESET_LABELS says). */
const presetName = (id: PresetId): string => t(`theme.preset.${id}`);

export type GalleryActions = {
  onNew: () => void;
  onImport: () => void;
  onExport: (theme: KinbotTheme) => void;
  onEdit: (theme: KinbotTheme, isNew: boolean) => void;
  /** The id of the theme that was just saved, whose card flies in. */
  arrived?: string | null;
};

function ago(at: number): string {
  const minutes = Math.max(0, Math.round((Date.now() - at) / 60_000));
  if (minutes < 1) return t("theme.ago.now");
  if (minutes < 60) return t("theme.ago.minutes", { count: minutes });
  const hours = Math.round(minutes / 60);
  if (hours < 24) return t("theme.ago.hours", { count: hours });
  return t("theme.ago.days", { count: Math.round(hours / 24) });
}

function useIsDark(settings: Settings): boolean {
  const [system, setSystem] = useState(() => window.matchMedia?.("(prefers-color-scheme: dark)").matches === true);
  useEffect(() => {
    const mq = window.matchMedia?.("(prefers-color-scheme: dark)");
    if (!mq) return;
    const on = () => setSystem(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return lookOf(settings, [], system).dark;
}

function Card({
  label,
  note,
  thumb,
  selected,
  onPick,
  menu,
  arrived,
  small,
}: {
  label: string;
  note?: string;
  thumb: React.ReactNode;
  selected: boolean;
  onPick: () => void;
  menu?: React.ReactNode;
  arrived?: boolean;
  small?: boolean;
}) {
  return (
    <div className={clsx("kin-theme-card-wrap", small && "is-small")} data-arrived={arrived || undefined}>
      <button
        type="button"
        role="radio"
        aria-checked={selected}
        onClick={onPick}
        className="kin-gcard"
        data-picked={selected}
      >
        {thumb}
        <span className="kin-gcard-foot">
          <span className="min-w-[min(60px,100%)] flex-1">
            <span className="kin-gcard-label">{label}</span>
            {note && <span className="kin-gcard-note">{note}</span>}
          </span>
          {selected && (
            <span className="kin-gcard-check" aria-hidden="true">
              <DrawnCheck size={16} />
            </span>
          )}
        </span>
      </button>
      {menu && <span className="kin-gcard-menu">{menu}</span>}
    </div>
  );
}

/** Wears a preset or one of your own themes: both are kept on the gateway, so every device wears it. */
const wear = (palette: PresetId, themeId: string) =>
  saveSettings({ palette, themeId }).catch(() => toast(t("theme.wearFailed")));

export function ThemeGallery({ settings, actions }: { settings: Settings; actions: GalleryActions }) {
  const items = useThemes((s) => s.items);
  const loaded = useThemes((s) => s.loaded);
  const dark = useIsDark(settings);
  const mode = dark ? "dark" : "light";
  const [removed, setRemoved] = useState<StoredTheme | null>(null);
  const timer = useRef(0);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const active = settings.themeId && items.some((item) => item.theme.id === settings.themeId) ? settings.themeId : "";
  const taken = (id: string) =>
    items.some((item) => item.theme.id === id) || (PRESET_IDS as readonly string[]).includes(id);

  const presetMenu = (id: PresetId) => (
    <MoreMenu
      label={t("theme.menu.actions", { name: presetName(id) })}
      items={[
        {
          label: t("theme.menu.editCopy"),
          icon: <PencilIcon size={14} />,
          onSelect: () => actions.onEdit(duplicate(presetCopy(id), taken), true),
        },
        {
          label: t("theme.menu.export"),
          icon: <DownloadIcon size={14} />,
          onSelect: () => actions.onExport(presetAsTheme(id)),
        },
      ]}
    />
  );

  const ownMenu = (entry: StoredTheme) => (
    <MoreMenu
      label={t("theme.menu.actions", { name: entry.theme.name })}
      items={[
        {
          label: t("theme.menu.edit"),
          icon: <PencilIcon size={14} />,
          onSelect: () => actions.onEdit(entry.theme, false),
        },
        {
          label: t("theme.menu.duplicate"),
          icon: <CopyIcon size={14} />,
          onSelect: () => actions.onEdit(duplicate(entry.theme, taken), true),
        },
        {
          label: t("theme.menu.export"),
          icon: <DownloadIcon size={14} />,
          onSelect: () => actions.onExport(entry.theme),
        },
        {
          label: t("theme.menu.remove"),
          icon: <TrashIcon size={14} />,
          danger: true,
          separated: true,
          onSelect: () => void remove(entry),
        },
      ]}
    />
  );

  async function remove(entry: StoredTheme) {
    try {
      await removeTheme(entry.theme.id);
    } catch {
      toast(t("theme.removeFailed"));
      return;
    }
    setRemoved(entry);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setRemoved(null), 8000);
  }

  return (
    <section aria-label={entryOf("appearance.themes").label} data-setting="appearance.themes" className="kf-section">
      <SectionHead
        title={t("theme.colours")}
        hint={t("theme.colours.hint")}
        action={
          <div className="flex gap-2">
            <Pill
              variant="soft"
              className="max-md:size-11 max-md:px-0"
              onClick={actions.onImport}
              aria-label={t("theme.import.aria")}
            >
              <UploadIcon size={15} aria-hidden="true" /> <span className="max-md:hidden">{t("theme.import")}</span>
            </Pill>
            <Pill
              variant="soft"
              className="max-md:hidden"
              onClick={() =>
                actions.onExport(
                  active
                    ? (items.find((item) => item.theme.id === active)?.theme ?? presetAsTheme(settings.palette))
                    : presetAsTheme(settings.palette),
                )
              }
            >
              <DownloadIcon size={15} aria-hidden="true" /> {t("theme.menu.export")}
            </Pill>
            <Pill
              variant="tonal"
              className="max-md:size-11 max-md:px-0"
              onClick={actions.onNew}
              aria-label={t("theme.new")}
            >
              <PlusIcon size={14} aria-hidden="true" /> <span className="max-md:hidden">{t("theme.new")}</span>
            </Pill>
          </div>
        }
      />
      <div>
        <div role="radiogroup" aria-label={t("theme.themes")}>
          <h4 className="sr-only">{t("theme.presets")}</h4>
          <div className="kin-gallery-grid">
            {PRESET_IDS.map((id) => (
              <Card
                key={id}
                label={presetName(id)}
                note={presetNote(id)}
                thumb={<ThemeThumb roles={presetFace(id, mode).roles} />}
                selected={!active && settings.palette === id}
                onPick={() => void wear(id, "")}
                menu={presetMenu(id)}
              />
            ))}
          </div>
          <h4 className="kin-gallery-head">{t("theme.yours")}</h4>
          <div className="kin-gallery-grid kin-gallery-yours">
            {!loaded && <span className="kin-thumb-skel shimmer shimmer-bg" aria-hidden="true" />}
            {items.map((entry) => (
              <Card
                key={entry.theme.id}
                label={entry.theme.name}
                note={t("theme.note.yours", {
                  kind:
                    entry.theme.faces.light && entry.theme.faces.dark
                      ? t("theme.kind.both")
                      : entry.theme.faces.light
                        ? t("theme.kind.light")
                        : t("theme.kind.dark"),
                  when: ago(entry.updatedAt),
                })}
                thumb={<ThemeThumb roles={resolveFace(entry.theme, mode)} />}
                selected={active === entry.theme.id}
                arrived={actions.arrived === entry.theme.id}
                onPick={() => void wear(entry.theme.base, entry.theme.id)}
                menu={ownMenu(entry)}
              />
            ))}
            <button type="button" className="kin-gnew" onClick={actions.onNew}>
              <PlusIcon size={18} aria-hidden="true" />
              {t("theme.new")}
            </button>
          </div>
        </div>
        {removed && (
          <div role="status" className="kin-swap kin-undo">
            <span className="min-w-0 flex-1 truncate">{t("theme.removed", { name: removed.theme.name })}</span>
            <button
              type="button"
              onClick={() => {
                const back = removed;
                setRemoved(null);
                void restoreTheme(back).catch(() => toast(t("theme.restoreFailed")));
              }}
            >
              {t("theme.undo")}
            </button>
          </div>
        )}
        <p className="kin-gallery-sync">
          <RefreshCwIcon size={12} aria-hidden="true" /> {t("theme.synced")}
        </p>
      </div>
    </section>
  );
}
