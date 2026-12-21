// Where a switch of a role applies (board "47 · Cargos e registro · estados", "Escolher salas"): a chip with the choice in
// words, and under it "all", "only these" with a searchable list, or, for talking and approving, "the same as read".
import { useMemo, useRef, useState } from "react";
import { ChevronDownIcon, SearchIcon } from "../../../icons";
import { fmt, t } from "../../../lib/i18n";
import { fold } from "../../../lib/kinbot/chatSearch";
import type { Scope } from "../../../../../shared/permissions.mts";
import { Checkbox } from "../Checkbox";
import { Popup } from "../Popup";
import { Segmented } from "../Segmented";

export type ScopeItem = { id: string; name: string };

export function ScopePicker({
  kind,
  label,
  value,
  items,
  mayAll,
  same,
  fixed,
  disabled,
  onChange,
}: {
  kind: "rooms" | "bots";
  /** The switch it belongs to, for its name. */
  label: string;
  value: Scope;
  items: readonly ScopeItem[];
  /** "All" is offered: the one editing reaches all, and (talking, approving) so does reading. */
  mayAll: boolean;
  /**
   * "The same as read" (or, deleting bots, "the same as managed"): whether it is that now, how to choose it, and its words.
   * Absent for a switch that stays inside no other.
   */
  same?: { on: boolean; choose: () => void; label?: string };
  /** What a ready-made role's scope is, in words, when the list can't say it (the rooms given to each person). */
  fixed?: string;
  disabled?: boolean;
  onChange: (next: Scope) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const trigger = useRef<HTMLButtonElement>(null);
  const names = useMemo(() => new Map(items.map((item) => [item.id, item.name])), [items]);
  const only = "only" in value ? value.only : [];
  const chosen = only.map((id) => names.get(id)).filter((name): name is string => !!name);
  const words = fixed
    ? fixed
    : same?.on
      ? (same.label ?? t("roles.scope.same"))
      : "all" in value
        ? t(kind === "rooms" ? "roles.scope.rooms.all" : "roles.scope.bots.all")
        : only.length === 0
          ? t(kind === "rooms" ? "roles.scope.pickRooms" : "roles.scope.pickBots")
          : t("roles.scope.only", {
              names:
                chosen.length === only.length
                  ? fmt.list(chosen)
                  : t(kind === "rooms" ? "roles.rooms.count" : "roles.bots.count", { count: only.length }),
            });
  const needle = fold(query.trim()).text;
  const shown = needle ? items.filter((item) => fold(item.name).text.includes(needle)) : items;
  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="role-scope"
        data-missing={!fixed && !same?.on && "only" in value && value.only.length === 0 ? "" : undefined}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`${t("roles.scope.of", { perm: label })}: ${words}`}
        disabled={disabled}
        onClick={() => setOpen((was) => !was)}
      >
        <span>{words}</span>
        {!disabled && <ChevronDownIcon size={13} aria-hidden="true" />}
      </button>
      {open && (
        <Popup
          anchor={trigger}
          onClose={() => setOpen(false)}
          role="dialog"
          label={t("roles.scope.of", { perm: label })}
          className="role-scope-pop"
          want={360}
          autoFocus
        >
          <div className="role-scope-body">
            {same && (
              <button
                type="button"
                className="role-scope-same"
                aria-pressed={same.on}
                onClick={() => {
                  same.choose();
                  setOpen(false);
                }}
              >
                {same.label ?? t("roles.scope.same")}
              </button>
            )}
            {mayAll && (
              <Segmented
                label={t("roles.scope.of", { perm: label })}
                items={[
                  { id: "all", label: t(kind === "rooms" ? "roles.scope.rooms.all" : "roles.scope.bots.all") },
                  { id: "only", label: t(kind === "rooms" ? "roles.scope.rooms.only" : "roles.scope.bots.only") },
                ]}
                value={"all" in value ? "all" : "only"}
                onChange={(next) => onChange(next === "all" ? { all: true } : { only: [] })}
              />
            )}
            {"only" in value && (
              <>
                {items.length > 6 && (
                  <label className="people-search">
                    <SearchIcon size={14} aria-hidden="true" />
                    <input
                      type="search"
                      value={query}
                      aria-label={t("roles.scope.search")}
                      placeholder={t("roles.scope.search")}
                      onChange={(event) => setQuery(event.target.value)}
                    />
                  </label>
                )}
                {items.length === 0 ? (
                  <p className="people-quiet">{t("roles.scope.empty")}</p>
                ) : (
                  <ul className="role-scope-list scroll-thin">
                    {shown.map((item) => (
                      <li key={item.id}>
                        <label>
                          <Checkbox
                            checked={value.only.includes(item.id)}
                            onChange={(event) =>
                              onChange({
                                only: event.target.checked
                                  ? [...value.only, item.id]
                                  : value.only.filter((id) => id !== item.id),
                              })
                            }
                          />
                          <span>{item.name}</span>
                        </label>
                      </li>
                    ))}
                  </ul>
                )}
                <p className="people-quiet">{t(kind === "rooms" ? "roles.scope.newRooms" : "roles.scope.newBots")}</p>
              </>
            )}
          </div>
        </Popup>
      )}
    </>
  );
}
