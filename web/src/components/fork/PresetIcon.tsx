// fork: a glyph for each popular server in the add dialog (lucide, like the rest of the app): the gallery shows a tool, not a logo
// Kinbot would have to fetch from the tool's site.
import {
  BookOpen,
  Brain,
  Download,
  Folder,
  Globe,
  Hash,
  MessageSquare,
  Search,
  SquareKanban,
  GitPullRequest,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";

const ICONS: Record<string, LucideIcon> = {
  github: GitPullRequest,
  context7: BookOpen,
  playwright: Globe,
  filesystem: Folder,
  linear: SquareKanban,
  slack: MessageSquare,
  "brave-search": Search,
  memory: Brain,
  fetch: Download,
};

export function PresetIcon({ id }: { id: string }) {
  const Icon = ICONS[id] ?? Hash;
  return (
    <span aria-hidden="true" className="grid size-7 shrink-0 place-items-center rounded-lg bg-fill-2 text-text-subtle">
      <Icon size={15} />
    </span>
  );
}
