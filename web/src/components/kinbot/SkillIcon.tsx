// (#120) a skill's mark: the icon the design shows for the common ones, a puzzle piece for the rest. It tilts when
// its card is hovered and flies to the header when a card opens (skills.css).
import {
  CodeIcon,
  FileTextIcon,
  GlobeIcon,
  LightbulbIcon,
  MailIcon,
  PaletteIcon,
  PenLineIcon,
  PuzzleIcon,
  Table2Icon,
  WalletIcon,
} from "../../icons";
import { iconKey } from "../../lib/kinbot/skillsStore";

const ICONS = {
  file: FileTextIcon,
  table: Table2Icon,
  palette: PaletteIcon,
  mail: MailIcon,
  bulb: LightbulbIcon,
  money: WalletIcon,
  code: CodeIcon,
  globe: GlobeIcon,
  pen: PenLineIcon,
  puzzle: PuzzleIcon,
};

export function SkillIcon({ name, size = 18, className }: { name: string; size?: number; className?: string }) {
  const Icon = ICONS[iconKey(name)];
  return (
    <span className={className ?? "kin-skill-mark"} aria-hidden="true">
      <Icon size={size} />
    </span>
  );
}
