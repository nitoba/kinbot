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
import { Tile } from "./finish";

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
    <Tile size={34}>
      <Icon size={17} />
    </Tile>
  );
}
