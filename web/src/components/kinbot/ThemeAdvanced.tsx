// The Advanced tab of the theme editor (issue #118, board "14 · Themes · Editor · Advanced"): every colour role with the
// reading contrast it makes. A colour that reads at 4.5:1 or more is "AA"; one that reads badly is amber with "Make it
// readable"; one that cannot be saved is red with "Fix", and Save stays off until it reads. The badge flips when its state
// changes, a row that turns red shakes 2 px, and "Fix" slides the colour to the nearest readable one.
import { groupLabel, roleHint, roleLabel } from "../../lib/kinbot/themeWords";
import { CheckIcon, CircleXIcon, RotateCcwIcon, SearchIcon, TriangleAlertIcon } from "../../icons";
import { useEffect, useMemo, useRef, useState } from "react";
import { parseColor, toHex } from "../../../../shared/theme-color.mts";
import { checkRoles, fixRole } from "../../../../shared/theme-derive.mts";
import { ROLE_GROUPS, ROLES, type RoleId } from "../../../../shared/theme-roles.mts";
import { resolveFace, type KinbotTheme } from "../../../../shared/theme.mts";
import type { FaceMode } from "../../../../shared/theme-presets.mts";
import { badgeFor, isChanged, problems, resetRole, setRole, type RowBadge } from "../../lib/kinbot/themeEditor";
import { slideColour, useBurst, useShake } from "../../lib/kinbot/themeMotion";
import { ThemeColourPicker } from "./ThemeColourPicker";
import { t as tr } from "../../lib/i18n";
import { foldIncludes } from "../../../../shared/fold.mts";

const shown = (value: string) => {
  const c = parseColor(value);
  return c ? toHex(c).toUpperCase().replace(/^#/, "#") : value;
};

function Badge({ badge }: { badge: RowBadge }) {
  const Icon = badge.level === "ok" ? CheckIcon : badge.level === "warn" ? TriangleAlertIcon : CircleXIcon;
  const burst = useBurst(badge.level);
  // `key` restarts the flip each time the state changes: OK to warning to blocked and back.
  return (
    <span key={badge.level} className="kin-badge" data-level={badge.level} data-burst={burst || undefined}>
      <Icon size={12} aria-hidden="true" /> {badge.text}
    </span>
  );
}

function Row({
  theme,
  mode,
  id,
  open,
  onOpen,
  onChange,
  onReset,
  badge,
  setDraft,
}: {
  theme: KinbotTheme;
  mode: FaceMode;
  id: RoleId;
  open: boolean;
  onOpen: () => void;
  onChange: (value: string) => void;
  onReset: () => void;
  badge: RowBadge | null;
  setDraft: (change: (theme: KinbotTheme) => KinbotTheme) => void;
}) {
  const role = ROLES.find((r) => r.id === id)!;
  const value = resolveFace(theme, mode)[id];
  const changed = isChanged(theme, mode, id);
  const shake = useShake(badge?.level ?? "ok");
  const slide = useRef<() => void>(() => {});
  useEffect(() => () => slide.current(), []);

  // "Make it readable" and "Fix" slide each colour that does not read to the nearest one that does.
  const fix = (targets: readonly RoleId[]) => {
    slide.current();
    const before = resolveFace(theme, mode);
    for (const target of targets) {
      const from = before[target];
      const next = fixTarget(theme, mode, target);
      if (next) slide.current = slideColour(from, next, (colour) => setDraft((t) => setRole(t, mode, target, colour)));
    }
  };

  return (
    <div
      className="kin-role"
      data-open={open || undefined}
      data-level={badge?.level}
      data-shake={shake || undefined}
      data-role={id}
    >
      <div className="kin-role-head">
        <button type="button" className="kin-role-main" aria-expanded={open} onClick={onOpen}>
          <span className="kin-role-swatch" style={{ background: value }} aria-hidden="true" />
          <span className="kin-role-text">
            <span className="kin-role-label">
              {roleLabel(role.id)}
              {changed && (
                <i className="kin-role-dot" title={tr("themeAdv.changedPreset")} aria-label={tr("themeAdv.changed")} />
              )}
            </span>
            <span className="kin-role-hint">{roleHint(role.id)}</span>
          </span>
        </button>
        {badge && <Badge badge={badge} />}
        {badge?.level === "block" && (
          <button type="button" className="kin-fixbtn" onClick={() => fix(badge.fixes)}>
            {tr("words.fix")}
          </button>
        )}
        <code className="kin-role-value">{shown(value)}</code>
      </div>
      {open && (
        <div className="kin-role-body">
          <ThemeColourPicker value={value} label={roleLabel(role.id)} onChange={onChange} />
          {changed && (
            <button type="button" className="kin-role-reset" onClick={onReset}>
              <RotateCcwIcon size={12} aria-hidden="true" /> {tr("themeAdv.backPreset")}
            </button>
          )}
          {badge && badge.level === "warn" && (
            <div className="kin-role-warn" role="status">
              <span>{badge.reason}</span>
              <button type="button" className="kin-gbtn" onClick={() => fix(badge.fixes)}>
                {tr("words.makeReadable")}
              </button>
            </div>
          )}
          {badge && badge.level === "block" && (
            <div className="kin-role-warn" data-level="block" role="status">
              <span>{badge.reason}</span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

const fixTarget = (theme: KinbotTheme, mode: FaceMode, role: RoleId) => fixRole(resolveFace(theme, mode), role);

export function ThemeAdvanced({
  theme,
  mode,
  setDraft,
  open,
  setOpen,
}: {
  theme: KinbotTheme;
  mode: FaceMode;
  setDraft: (change: (theme: KinbotTheme) => KinbotTheme) => void;
  open: RoleId | null;
  setOpen: (role: RoleId | null) => void;
}) {
  const [filter, setFilter] = useState("");
  const results = useMemo(() => checkRoles(resolveFace(theme, mode)), [theme, mode]);
  const count = problems(results);
  const query = filter.trim();
  const list = ROLES.filter((r) => foldIncludes(`${roleLabel(r.id)} ${roleHint(r.id)} ${groupLabel(r.group)}`, query));
  const top = useRef<HTMLDivElement>(null);

  // A part of the preview that was clicked scrolls its row into view.
  useEffect(() => {
    if (open)
      top.current?.querySelector(`[data-role="${open}"]`)?.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
  }, [open]);

  return (
    <div ref={top} className="kin-adv">
      <div className="kin-adv-bar">
        <label className="kin-adv-find">
          <SearchIcon size={14} aria-hidden="true" />
          <input
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
            placeholder={tr("themeAdv.find")}
            aria-label={tr("themeAdv.find")}
          />
        </label>
        {count.count > 0 && (
          <span className="kin-badge" data-level={count.blocked ? "block" : "warn"} role="status">
            <TriangleAlertIcon size={12} aria-hidden="true" /> {tr("themeAdv.toFix", { count: count.count })}
          </span>
        )}
      </div>
      {ROLE_GROUPS.map((group) => {
        const rows = list.filter((r) => r.group === group);
        if (!rows.length) return null;
        return (
          <section key={group} className="kin-adv-group" aria-label={groupLabel(group)}>
            <h4>{groupLabel(group)}</h4>
            {rows.map((r) => (
              <Row
                key={r.id}
                theme={theme}
                mode={mode}
                id={r.id}
                open={open === r.id}
                onOpen={() => setOpen(open === r.id ? null : r.id)}
                onChange={(value) => setDraft((t) => setRole(t, mode, r.id, value))}
                onReset={() => setDraft((t) => resetRole(t, mode, r.id))}
                badge={badgeFor(results, r.id)}
                setDraft={setDraft}
              />
            ))}
          </section>
        );
      })}
      {!list.length && <p className="kin-adv-empty">{tr("themeAdv.noMatch", { query: filter.trim() })}</p>}
    </div>
  );
}
