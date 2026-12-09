// The theme gallery of Settings › Appearance (issue #118, board "14 · Themes · Gallery"): the ten presets, your own
// themes, "New theme", and Import and Export. A card is a button that wears the theme at once (the whole app cross-fades); its
// "…" menu duplicates, edits, exports and removes. Presets are never edited: "Edit" on one makes a copy first.
import { clsx } from "clsx";
import {
  CheckIcon,
  CopyIcon,
  DownloadIcon,
  PencilIcon,
  PlusIcon,
  RefreshCwIcon,
  TrashIcon,
  UploadIcon,
} from "../../icons";
import { useEffect, useRef, useState } from "react";
import { PRESET_IDS, PRESET_LABELS, presetFace, type PresetId } from "../../../../shared/theme-presets.mts";
import { resolveFace, type KinbotTheme } from "../../../../shared/theme.mts";
import { duplicate } from "../../lib/kinbot/themeEditor";
import { presetAsTheme, presetCopy } from "../../lib/kinbot/themeFiles";
import { lookOf } from "../../lib/kinbot/themeLook";
import { removeTheme, restoreTheme, useThemes, type StoredTheme } from "../../lib/kinbot/themeStore";
import type { Settings } from "../../lib/types";
import { saveSettings, toast } from "../../store";
import { MoreMenu } from "./SettingsKit";
import { ThemeThumb } from "./ThemeParts";

const PRESET_NOTE: Partial<Record<PresetId, string>> = {
  kinbot: "Preset · default",
  amoled: "Preset · dark only",
  graphite: "Preset · dark only",
  midnight: "Preset · light pairs",
};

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
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  return `${Math.round(hours / 24)} d ago`;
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
  note: string;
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
        className="kin-gcard text-left"
        data-picked={selected}
      >
        {thumb}
        <span className="kin-gcard-label">
          <span className="min-w-0 flex-1 truncate">{label}</span>
          {selected && (
            <span className="kin-gcard-check" aria-hidden="true">
              <CheckIcon size={13} />
            </span>
          )}
        </span>
        <span className="kin-gcard-note">{note}</span>
      </button>
      {menu && <span className="kin-gcard-menu">{menu}</span>}
    </div>
  );
}

/** Wears a preset or one of your own themes: both are kept on the gateway, so every device wears it. */
const wear = (palette: PresetId, themeId: string) =>
  saveSettings({ palette, themeId }).catch(() => toast("Couldn't change the theme. Try again."));

export function ThemeGallery({ settings, actions }: { settings: Settings; actions: GalleryActions }) {
  const items = useThemes((s) => s.items);
  const loaded = useThemes((s) => s.loaded);
  const dark = useIsDark(settings);
  const mode = dark ? "dark" : "light";
  const [removed, setRemoved] = useState<StoredTheme | null>(null);
  const timer = useRef(0);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const active = settings.themeId && items.some((t) => t.theme.id === settings.themeId) ? settings.themeId : "";
  const taken = (id: string) => items.some((t) => t.theme.id === id) || (PRESET_IDS as readonly string[]).includes(id);

  const presetMenu = (id: PresetId) => (
    <MoreMenu
      label={`${PRESET_LABELS[id]} actions`}
      items={[
        {
          label: "Edit a copy",
          icon: <PencilIcon size={14} />,
          onSelect: () => actions.onEdit(duplicate(presetCopy(id, PRESET_LABELS[id]), taken), true),
        },
        { label: "Export", icon: <DownloadIcon size={14} />, onSelect: () => actions.onExport(presetAsTheme(id)) },
      ]}
    />
  );

  const ownMenu = (entry: StoredTheme) => (
    <MoreMenu
      label={`${entry.theme.name} actions`}
      items={[
        { label: "Edit", icon: <PencilIcon size={14} />, onSelect: () => actions.onEdit(entry.theme, false) },
        {
          label: "Duplicate",
          icon: <CopyIcon size={14} />,
          onSelect: () => actions.onEdit(duplicate(entry.theme, taken), true),
        },
        { label: "Export", icon: <DownloadIcon size={14} />, onSelect: () => actions.onExport(entry.theme) },
        {
          label: "Remove",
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
      toast("Couldn't remove the theme. Try again.");
      return;
    }
    setRemoved(entry);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setRemoved(null), 8000);
  }

  return (
    <section aria-label="Themes" data-setting="appearance.themes" className="mb-7">
      <div className="mb-2 flex flex-wrap items-center gap-2 pl-1">
        <h3 className="min-w-0 flex-1 text-[14px] leading-5 font-medium">Themes</h3>
        <button type="button" className="kin-gbtn" onClick={actions.onImport} aria-label="Import a theme">
          <UploadIcon size={14} aria-hidden="true" /> <span className="max-md:hidden">Import</span>
        </button>
        <button
          type="button"
          className="kin-gbtn kin-desktop-only"
          onClick={() =>
            actions.onExport(
              active
                ? (items.find((t) => t.theme.id === active)?.theme ?? presetAsTheme(settings.palette))
                : presetAsTheme(settings.palette),
            )
          }
        >
          <DownloadIcon size={14} aria-hidden="true" /> Export
        </button>
        <button type="button" className="kin-gbtn" data-primary onClick={actions.onNew} aria-label="New theme">
          <PlusIcon size={14} aria-hidden="true" /> <span className="max-md:hidden">New theme</span>
        </button>
      </div>
      <p className="mb-2 pl-1 text-[12.5px] text-text-subtle max-md:hidden">
        Pick a preset, make your own, or bring one in from T3 Code. Bots keep their own colour.
      </p>
      <div className="settings-card rounded-[16px] p-3.5">
        <div role="radiogroup" aria-label="Themes">
          <h4 className="kin-gallery-head">Presets</h4>
          <div className="kin-gallery-grid">
            {PRESET_IDS.map((id) => (
              <Card
                key={id}
                label={PRESET_LABELS[id]}
                note={PRESET_NOTE[id] ?? "Preset"}
                thumb={<ThemeThumb roles={presetFace(id, mode).roles} />}
                selected={!active && settings.palette === id}
                onPick={() => void wear(id, "")}
                menu={presetMenu(id)}
              />
            ))}
          </div>
          <h4 className="kin-gallery-head">Yours</h4>
          <div className="kin-gallery-grid kin-gallery-yours">
            {!loaded && <span className="kin-thumb-skel shimmer shimmer-bg" aria-hidden="true" />}
            {items.map((entry) => (
              <Card
                key={entry.theme.id}
                label={entry.theme.name}
                note={`Yours${entry.theme.faces.light && entry.theme.faces.dark ? " · dark and light" : entry.theme.faces.light ? " · light" : " · dark"} · edited ${ago(entry.updatedAt)}`}
                thumb={<ThemeThumb roles={resolveFace(entry.theme, mode)} />}
                selected={active === entry.theme.id}
                arrived={actions.arrived === entry.theme.id}
                onPick={() => void wear(entry.theme.base, entry.theme.id)}
                menu={ownMenu(entry)}
              />
            ))}
            <button type="button" className="kin-gnew" onClick={actions.onNew}>
              <PlusIcon size={18} aria-hidden="true" />
              New theme
            </button>
          </div>
        </div>
        {removed && (
          <div role="status" className="kin-swap kin-undo">
            <span className="min-w-0 flex-1 truncate">Removed “{removed.theme.name}”.</span>
            <button
              type="button"
              onClick={() => {
                const back = removed;
                setRemoved(null);
                void restoreTheme(back).catch(() => toast("Couldn't bring it back."));
              }}
            >
              Undo
            </button>
          </div>
        )}
        <p className="kin-gallery-sync">
          <RefreshCwIcon size={12} aria-hidden="true" /> Your themes are kept on this Kinbot and show up on every
          device.
        </p>
      </div>
    </section>
  );
}
