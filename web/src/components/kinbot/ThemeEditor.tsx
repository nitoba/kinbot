// The theme editor inside Settings (issue #118, boards "14 · Themes · Editor"): a panel on the left with the name, the
// Simple, Advanced and Shape and type tabs and the Dark/Light switch, and a live preview of a piece of the app on the right.
// It never opens over the chat. Save is explicit (picking colours is trial and error) and stays off while any colour cannot be
// read; the preview follows the picker every frame. On a phone the preview is a strip at the top and the panel fills the rest.
import {
  ArrowLeftIcon,
  CheckIcon,
  ChevronRightIcon,
  DownloadIcon,
  PencilIcon,
  RotateCcwIcon,
  TriangleAlertIcon,
  XIcon,
} from "../../icons";
import { useEffect, useMemo, useRef, useState } from "react";
import { deriveRoles, checkRoles } from "../../../../shared/theme-derive.mts";
import type { FaceMode } from "../../../../shared/theme-presets.mts";
import type { RoleId } from "../../../../shared/theme-roles.mts";
import {
  MAX_NAME,
  resolveFace,
  saveBlockers,
  themeIdFromName,
  uniqueId,
  type KinbotTheme,
} from "../../../../shared/theme.mts";
import {
  addFace,
  contrastOfDraft,
  faceOf,
  isDirty,
  makeAllReadable,
  problems,
  resetFace,
  setSeed,
  type EditorTab,
} from "../../lib/kinbot/themeEditor";
import { reducedMotion } from "../../lib/kinbot/faceMotion";
import { saveTheme, useThemes } from "../../lib/kinbot/themeStore";
import { useNarrow } from "../../lib/kinbot/useNarrow";
import type { Settings } from "../../lib/types";
import { saveSettings, toast } from "../../store";
import { Pill } from "../ui";
import { Segmented } from "./Segmented";
import { ThemeAdvanced } from "./ThemeAdvanced";
import { ThemeColourPicker } from "./ThemeColourPicker";
import { ThemePreview, Swatches } from "./ThemeParts";
import { ShapeRows } from "./ThemeShape";
import { t as tr } from "../../lib/i18n";

const TABS = [
  {
    id: "simple",
    get label() {
      return tr("themeEditorUi.simple");
    },
  },
  {
    id: "advanced",
    get label() {
      return tr("words.advanced");
    },
  },
  {
    id: "shape",
    get label() {
      return tr("themeEditorUi.shape");
    },
  },
] as const;
const MODES = [
  {
    id: "dark",
    get label() {
      return tr("words.dark");
    },
  },
  {
    id: "light",
    get label() {
      return tr("words.light");
    },
  },
] as const;

const hexOf = (value: string) => value.toUpperCase();

/** Background and Accent: two colours, and the rest worked out from them. */
function Simple({
  theme,
  mode,
  setDraft,
}: {
  theme: KinbotTheme;
  mode: FaceMode;
  setDraft: (change: (theme: KinbotTheme) => KinbotTheme) => void;
}) {
  const [open, setOpen] = useState<"canvas" | "accent" | null>(null);
  const [note, setNote] = useState(false);
  const roles = resolveFace(theme, mode);
  const results = contrastOfDraft(theme, mode);
  const count = problems(results);
  const rows = [
    { id: "canvas", title: tr("themeRole.canvas"), hint: tr("themeEditorUi.canvasHint") },
    { id: "accent", title: tr("words.accent"), hint: tr("themeEditorUi.accentHint") },
  ] as const;
  const otherHas = (["dark", "light"] as const).filter((m) => theme.faces[m]);
  const otherProblems = otherHas.filter((m) => m !== mode && problems(contrastOfDraft(theme, m)).count > 0);
  return (
    <div className="kin-simple">
      {rows.map((row) => (
        <div key={row.id} className="kin-seed" data-open={open === row.id || undefined}>
          <button
            type="button"
            className="kin-seed-head"
            aria-expanded={open === row.id}
            onClick={() => setOpen(open === row.id ? null : row.id)}
          >
            <span className="kin-seed-swatch" style={{ background: roles[row.id] }} aria-hidden="true" />
            <span className="kin-seed-text">
              <b>{row.title}</b>
              <span>{row.hint}</span>
            </span>
            <code>{hexOf(roles[row.id]).slice(0, 9)}</code>
          </button>
          {open === row.id && (
            <ThemeColourPicker
              value={roles[row.id]}
              label={row.title}
              onChange={(value) => {
                let letGo = 0;
                setDraft((t) => {
                  const next = setSeed(t, mode, row.id, value);
                  letGo = next.letGo;
                  return next.theme;
                });
                if (letGo) setNote(true);
              }}
            />
          )}
        </div>
      ))}
      <h4 className="kin-simple-head">{tr("themeEditorUi.worked")}</h4>
      <Swatches roles={deriveRoles(roles.canvas, roles.accent, mode)} />
      {note && <p className="kin-simple-note">{tr("themeEditorUi.letGo")}</p>}
      {count.count === 0 ? (
        <div className="kin-ok" role="status">
          <CheckIcon size={14} aria-hidden="true" />
          {tr("themeEditor.readableIn", { mode: !otherProblems.length && otherHas.length > 1 ? "both" : mode })}
        </div>
      ) : (
        <div className="kin-ok" data-level={count.blocked ? "block" : "warn"} role="status">
          <TriangleAlertIcon size={14} aria-hidden="true" />
          <span className="flex-1">{tr("themeEditor.hard", { count: count.count })}</span>
          <button type="button" className="kin-gbtn" onClick={() => setDraft((t) => makeAllReadable(t, mode))}>
            {tr("words.makeReadable")}
          </button>
        </div>
      )}
      {otherProblems.length > 0 && (
        <p className="kin-simple-note">{tr("themeEditor.otherFace", { mode: otherProblems[0]! })}</p>
      )}
    </div>
  );
}

export function ThemeEditor({
  initial,
  saved,
  settings,
  onClose,
  onExport,
  onSaved,
}: {
  initial: KinbotTheme;
  /** What is on the gateway now; null for a theme that was never saved. */
  saved: KinbotTheme | null;
  settings: Settings;
  onClose: () => void;
  onExport: (theme: KinbotTheme) => void;
  onSaved: (theme: KinbotTheme) => void;
}) {
  const [draft, setDraftState] = useState(initial);
  const [tab, setTab] = useState<EditorTab>("simple");
  const [mode, setMode] = useState<FaceMode>(initial.appearance);
  const [open, setOpen] = useState<RoleId | null>(null);
  const [state, setState] = useState<"idle" | "saving" | "saved">("idle");
  const [leaving, setLeaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const setDraft = (change: (theme: KinbotTheme) => KinbotTheme) => setDraftState(change);

  const narrow = useNarrow();
  const taken = useThemes((s) => s.items);
  // A theme that was never saved takes its id from its name when it is saved or exported, so the file is named for it.
  const named = (theme: KinbotTheme): KinbotTheme =>
    saved
      ? theme
      : { ...theme, id: uniqueId(themeIdFromName(theme.name), (id) => taken.some((t) => t.theme.id === id)) };
  const dirty = isDirty(draft, saved);
  const blockers = useMemo(() => saveBlockers(draft), [draft]);
  const blocked = blockers.length > 0;
  const roles = resolveFace(draft, mode);
  const lacks = !draft.faces[mode];
  const modeProblems = (m: FaceMode) => !!draft.faces[m] && problems(checkRoles(resolveFace(draft, m))).count > 0;
  const mounted = useRef(true);
  useEffect(() => () => void (mounted.current = false), []);

  // Leaving with unsaved changes asks first; Escape asks too.
  const leave = () => (dirty && state !== "saved" ? setLeaving(true) : onClose());

  async function save() {
    if (blocked || state === "saving") return;
    setState("saving");
    setError(null);
    try {
      const ready = named(draft);
      const stored = await saveTheme(ready);
      // A theme that was new, or was the one in use, is worn from now on.
      if (!saved || settings.themeId === ready.id)
        await saveSettings({ palette: ready.base, themeId: ready.id }).catch(() => {});
      if (!mounted.current) return;
      setState("saved");
      toast(tr("themeEditorUi.saved", { name: draft.name }));
      // The check shows for a moment (360 ms), then the new card flies into Yours.
      window.setTimeout(() => mounted.current && onSaved(stored.theme), reducedMotion() ? 0 : 360);
    } catch (e) {
      setState("idle");
      setError((e as Error).message || tr("words.themeSaveFailed"));
    }
  }

  const label = blocked ? tr("themeEditorUi.fixToSave", { count: blockers.length }) : "";
  const nameField = (
    <label className="kin-name">
      <input
        value={draft.name}
        maxLength={MAX_NAME}
        aria-label={tr("themeEditorUi.name")}
        onChange={(event) => setDraft((t) => ({ ...t, name: event.target.value }))}
      />
      <PencilIcon size={13} aria-hidden="true" />
    </label>
  );
  const saveButton = (
    <Pill
      onClick={() => void save()}
      disabled={blocked || (!dirty && !!saved) || state !== "idle"}
      data-state={state}
      className="kin-save"
    >
      {state === "saved" ? (
        <>
          <CheckIcon size={14} aria-hidden="true" /> {tr("words.saved")}
        </>
      ) : state === "saving" ? (
        tr("words.saving")
      ) : (
        tr("themeEditorUi.saveTheme")
      )}
    </Pill>
  );

  return (
    <div className="kin-editor" data-tab={tab}>
      <div className="kin-editor-crumb">
        <button
          type="button"
          className="kin-gbtn kin-crumb-back"
          onClick={leave}
          aria-label={narrow ? tr("themeEditorUi.backAppearance") : undefined}
        >
          <ArrowLeftIcon size={14} aria-hidden="true" /> {!narrow && tr("words.appearance")}
        </button>
        {narrow ? (
          nameField
        ) : (
          <>
            <ChevronRightIcon size={13} aria-hidden="true" />
            <b>{tr("themeEditorUi.editTheme")}</b>
            <span className="flex-1" />
          </>
        )}
        {narrow && saveButton}
      </div>
      <div className="kin-editor-grid">
        <div className="kin-editor-panel" role="region" aria-label={tr("themeEditorUi.editor")}>
          {!narrow && (
            <div className="kin-editor-name">
              {nameField}
              <button type="button" className="kin-x" aria-label={tr("themeEditorUi.closeEditor")} onClick={leave}>
                <XIcon size={16} aria-hidden="true" />
              </button>
            </div>
          )}
          <div className="kin-editor-tabs">
            <Segmented items={TABS} value={tab} onChange={setTab} label={tr("themeEditorUi.sections")} />
          </div>
          {tab !== "shape" && (
            <div className="kin-editor-mode">
              <span>{tr("themeEditorUi.editing")}</span>
              <Segmented
                items={MODES.map((m) => ({ ...m, label: modeProblems(m.id) ? `${m.label} •` : m.label }))}
                value={mode}
                onChange={setMode}
                label={tr("themeEditorUi.face")}
              />
            </div>
          )}
          <div className="kin-editor-body scroll-thin" key={tab}>
            {tab !== "shape" && lacks && (
              <p className="kin-simple-note">
                {tr("themeEditor.noFace", { mode })}{" "}
                <button type="button" className="kin-link" onClick={() => setDraft((t) => addFace(t, mode))}>
                  {tr("themeEditor.addFace", { mode })}
                </button>
              </p>
            )}
            {tab === "simple" && <Simple theme={draft} mode={mode} setDraft={setDraft} />}
            {tab === "advanced" && (
              <ThemeAdvanced theme={draft} mode={mode} setDraft={setDraft} open={open} setOpen={setOpen} />
            )}
            {tab === "shape" && (
              <div className="kin-shape">
                <p className="kin-simple-note">{tr("themeEditorUi.kept")}</p>
                <div className="settings-card overflow-hidden rounded-[14px]">
                  <ShapeRows settings={settings} />
                </div>
              </div>
            )}
            {error && (
              <p role="alert" className="kin-simple-note text-danger-text">
                {error}
              </p>
            )}
          </div>
          <div className="kin-editor-foot">
            <button
              type="button"
              className="kin-gbtn"
              aria-label={tr("themeEditorUi.resetAll")}
              title={tr("themeEditorUi.resetHint")}
              disabled={!faceOf(draft, mode).roles || Object.keys(faceOf(draft, mode).roles).length === 0}
              onClick={() => setDraft((t) => resetFace(t, mode))}
            >
              <RotateCcwIcon size={14} aria-hidden="true" /> <span className="kin-foot-label">{tr("words.reset")}</span>
            </button>
            <button
              type="button"
              className="kin-gbtn"
              aria-label={tr("words.export")}
              onClick={() => onExport(named(draft))}
            >
              <DownloadIcon size={14} aria-hidden="true" /> <span className="kin-foot-label">{tr("words.export")}</span>
            </button>
            <span className="flex-1" />
            {label && (
              <span className="kin-fixhint" role="status">
                {label}
              </span>
            )}
            {!narrow && saveButton}
          </div>
          {leaving && (
            <div className="kin-leave" role="alertdialog" aria-label={tr("knowledge.discardAsk")}>
              <span>{tr("themeEditorUi.discard", { name: draft.name })}</span>
              <button type="button" className="kin-gbtn" onClick={() => setLeaving(false)}>
                {tr("knowledge.keepEditing")}
              </button>
              <button type="button" className="kin-gbtn" data-danger onClick={onClose}>
                {tr("words.discard")}
              </button>
            </div>
          )}
        </div>
        <div className="kin-editor-stage">
          <ThemePreview
            roles={roles}
            name={draft.name}
            mode={mode}
            onPick={(role) => {
              setTab("advanced");
              setOpen(role);
            }}
          />
        </div>
      </div>
    </div>
  );
}
