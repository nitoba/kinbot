// The face of each popular server in the add dialog: a brand's own logo (fetched by the gateway, like every app's, with its
// initial until it comes), or Kinbot's glyph on a tile in the tool's colour for the ones that are no brand.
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
import { PRESET_LOOK } from "../../lib/kinbot/connectApps";
import { AppIcon } from "../AppIcon";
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

export function PresetIcon({ id, name }: { id: string; name: string }) {
  const Icon = ICONS[id] ?? HashIcon;
  const look = PRESET_LOOK[id];
  if (look?.domain) return <AppIcon name={name} domain={look.domain} size={36} fallback={<Icon size={17} />} />;
  return (
    <Tile size={36} tint={look?.tint}>
      <Icon size={18} />
    </Tile>
  );
}
