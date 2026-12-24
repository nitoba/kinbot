// (#120) The small pieces the skills screens share: the search field, the footer note, and a note box.
import { clsx } from "clsx";
import { SearchIcon } from "../../icons";
import type { CSSProperties, ReactNode } from "react";
import { t } from "../../lib/i18n";
import type { FileChange } from "../../lib/kinbot/skillsStore";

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

const MARK = { added: "+", removed: "−", changed: "~" } as const;

/** The files that differ between two copies of a skill, with their line counts. */
export function FileChanges({ files }: { files: readonly FileChange[] }) {
  return (
    <pre className="kin-skill-diff scroll-thin" aria-label={t("skills.update.filesLabel")}>
      {files.length === 0
        ? t("skills.update.nothing")
        : files.map((file, index) => (
            <span
              key={file.path}
              className="kin-skill-diff-line"
              style={{ "--n": Math.min(index, 12) } as CSSProperties}
              data-change={file.change}
            >
              {MARK[file.change]} {file.path}
              {"  "}
              {file.change === "added"
                ? t("skills.update.new")
                : file.change === "removed"
                  ? t("skills.update.removed")
                  : `+${file.added} -${file.removed}`}
            </span>
          ))}
    </pre>
  );
}
