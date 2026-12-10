// (#120) a skill's mark: the icon the design shows for the common ones, a puzzle piece for the rest. It wears the colour of
// its subject (a document is red, a spreadsheet green: `data-subject`, skills.css; #210). It tilts when its card is hovered
// and flies to the header when a card opens (skills.css).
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
  const key = iconKey(name);
  const Icon = ICONS[key];
  return (
    <span className={className ?? "kin-skill-mark"} data-subject={key} aria-hidden="true">
      <Icon size={size} />
    </span>
  );
}
