// The small machine name shown next to a thread that runs on another machine, with its status dot.
import clsx from "clsx";
import { LaptopIcon, ServerIcon } from "../icons";
import { useApp } from "../store";
import type { Machine } from "../lib/types";
import { t } from "../lib/i18n";

export const MACHINE_STATUS: Record<Machine["status"], string> = {
  get online() {
    return t("words.online");
  },
  get asleep() {
    return t("badge.asleep");
  },
  get unreachable() {
    return t("badge.unreachable");
  },
  get expired() {
    return t("badge.linkExpired");
  },
};

export function machineDot(status: Machine["status"] | undefined) {
  return status === "online"
    ? "bg-success"
    : status === "asleep"
      ? "bg-attention"
      : status
        ? "bg-danger"
        : "bg-line-strong";
}

export function MachineBadge({
  environmentId,
  fallback,
  className,
}: {
  environmentId: string;
  fallback?: string;
  className?: string;
}) {
  const machine = useApp((s) => s.machines?.find((candidate) => candidate.environmentId === environmentId));
  const label = machine?.label ?? fallback ?? t("words.anotherMachine");
  const Icon = machine?.laptop ? LaptopIcon : ServerIcon;
  return (
    <span
      data-machine-badge={environmentId}
      title={`${label}${machine ? ` · ${MACHINE_STATUS[machine.status]}` : ""}`}
      className={clsx(
        "inline-flex max-w-32 min-w-0 shrink-0 items-center gap-1 rounded-full border border-line px-1.5 py-px text-[11px] leading-4 text-muted",
        className,
      )}
    >
      <Icon size={11} aria-hidden="true" className="shrink-0" />
      <span className="min-w-0 truncate">{label}</span>
      <span aria-hidden="true" className={clsx("size-1.5 shrink-0 rounded-full", machineDot(machine?.status))} />
    </span>
  );
}
