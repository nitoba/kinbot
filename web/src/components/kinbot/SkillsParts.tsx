// (#120) The small pieces the skills screens share: the search field, the footer note, and a note box.
import { clsx } from "clsx";
import { SearchIcon } from "../../icons";
import type { ReactNode } from "react";

export function SearchField({
  label,
  placeholder,
  value,
  onChange,
}: {
  label: string;
  placeholder: string;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <label className="kin-skill-search">
      <SearchIcon size={15} aria-hidden="true" />
      <input
        aria-label={label}
        placeholder={placeholder}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </label>
  );
}

/** A coloured line of words with an icon: amber for "it brings scripts", red for "this one is stronger". It slides down when it arrives. */
export function Note({
  tone,
  icon,
  children,
  className,
}: {
  tone: "warn" | "danger" | "info";
  icon: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <p className={clsx("kin-skill-note", `is-${tone}`, className)} role={tone === "info" ? "note" : "alert"}>
      <span className="kin-skill-note-icon" aria-hidden="true">
        {icon}
      </span>
      <span>{children}</span>
    </p>
  );
}
