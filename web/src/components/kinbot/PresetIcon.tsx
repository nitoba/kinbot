// a glyph for each popular server in the add dialog (Kinbot's own icons, like the rest of the app): the gallery shows a tool, not a logo
// Kinbot would have to fetch from the tool's site.
import {
  BookOpenIcon,
  BrainIcon,
  BrandGithubIcon,
  DownloadIcon,
  FolderIcon,
  FolderKanbanIcon,
  GlobeIcon,
  HashIcon,
  MessageSquareIcon,
  SearchIcon,
  type IconComponent,
} from "../../icons";

const ICONS: Record<string, IconComponent> = {
  github: BrandGithubIcon,
  context7: BookOpenIcon,
  playwright: GlobeIcon,
  filesystem: FolderIcon,
  linear: FolderKanbanIcon,
  slack: MessageSquareIcon,
  "brave-search": SearchIcon,
  memory: BrainIcon,
  fetch: DownloadIcon,
};

export function PresetIcon({ id }: { id: string }) {
  const Icon = ICONS[id] ?? HashIcon;
  return (
    <span aria-hidden="true" className="grid size-7 shrink-0 place-items-center rounded-lg bg-fill-2 text-text-subtle">
      <Icon size={15} />
    </span>
  );
}
