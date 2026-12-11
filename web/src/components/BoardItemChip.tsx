import { useEffect, type ReactNode } from "react";
import {
  BoxIcon,
  CheckIcon,
  CircleDotIcon,
  FileTextIcon,
  FolderGit2Icon,
  FolderKanbanIcon,
  Link2Icon,
  ServerIcon,
} from "../icons";
import { openProjects } from "../store";
import { ensureBoard, useBoard, type Kind } from "../lib/projects";
import "./projects.css";
import { t } from "../lib/i18n";

export const KIND_ICON: Record<Kind, typeof BoxIcon> = {
  project: FolderKanbanIcon,
  task: CircleDotIcon,
  machine: ServerIcon,
  service: BoxIcon,
  repo: FolderGit2Icon,
  note: FileTextIcon,
  link: Link2Icon,
};

// ---------- item links in chat ----------

/** A Projects item link in a chat message: the item's title, opening it in the app. */
export function BoardItemChip({ id, children }: { id: string; children?: ReactNode }) {
  useEffect(() => ensureBoard(), []);
  const item = useBoard((s) => s.items[id]);
  const Icon = item ? KIND_ICON[item.kind] : FolderKanbanIcon;
  return (
    <button className="projects-chat-chip" onClick={() => openProjects(id)} title={t("boardChip.openIn")}>
      <Icon size={13} aria-hidden="true" />
      <span>{item?.title ?? children}</span>
      {item?.kind === "task" && item.status === "done" && <CheckIcon size={12} aria-label={t("boardChip.done")} />}
    </button>
  );
}
