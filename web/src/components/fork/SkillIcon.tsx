// fork (#120): a skill's mark: the icon the design shows for the common ones, a puzzle piece for the rest. It tilts when
// its card is hovered and flies to the header when a card opens (fork-skills.css).
import { Code2, FileText, Globe, Lightbulb, Mail, Palette, PenLine, Puzzle, Table2, Wallet } from "lucide-react";
import { iconKey } from "../../lib/fork/skillsStore";

const ICONS = {
  file: FileText,
  table: Table2,
  palette: Palette,
  mail: Mail,
  bulb: Lightbulb,
  money: Wallet,
  code: Code2,
  globe: Globe,
  pen: PenLine,
  puzzle: Puzzle,
};

export function SkillIcon({ name, size = 18, className }: { name: string; size?: number; className?: string }) {
  const Icon = ICONS[iconKey(name)];
  return (
    <span className={className ?? "kin-skill-mark"} aria-hidden="true">
      <Icon size={size} />
    </span>
  );
}
