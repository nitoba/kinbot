import type React from "react";
import clsx from "clsx";
import { Select as ListSelect } from "./kinbot/Select"; // The app's list, not the browser's <select>

export function Group({ title, children }: { title?: string; children: React.ReactNode }) {
  return (
    <div className="settings-group mb-6">
      {title && <div className="mb-2 pl-3.5 text-[13px] text-muted">{title}</div>}
      <div className="settings-card overflow-hidden rounded-[18px]">{children}</div>
    </div>
  );
}

export function Row({
  title,
  desc,
  children,
}: {
  title: React.ReactNode;
  desc?: React.ReactNode;
  children?: React.ReactNode;
}) {
  return (
    <div className="settings-row flex items-center gap-4 border-b border-line px-4 py-3.5 last:border-0">
      <div className="min-w-0 flex-1">
        <div className="text-[13.5px]">{title}</div>
        {desc && <div className="mt-0.5 text-[12.5px] text-muted">{desc}</div>}
      </div>
      {children}
    </div>
  );
}

export function Select<T extends string>({
  label,
  value,
  onChange,
  options,
  className,
}: {
  label: string;
  value: T;
  onChange: (v: T) => void;
  options: readonly (readonly [T, string])[];
  className?: string;
}) {
  return (
    <span className={clsx("relative inline-flex max-w-full shrink-0", className)}>
      {/* The app's list, not the browser's <select> */}
      <ListSelect
        aria-label={label}
        value={value}
        onChange={onChange}
        options={options.map(([v, l]) => ({ value: v, label: l }))}
        className="settings-select"
      />
    </span>
  );
}
