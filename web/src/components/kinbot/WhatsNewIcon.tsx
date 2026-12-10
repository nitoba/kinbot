// The icon a What's new row names (shared/whats-new.mts WHATS_NEW_ICONS): a closed list, drawn from the app's own set.
import {
  AudioLinesIcon,
  BellIcon,
  BookOpenIcon,
  BotIcon,
  FolderLockIcon,
  GiftIcon,
  GlobeIcon,
  HeartPulseIcon,
  ImageIcon,
  KeyRoundIcon,
  LanguagesIcon,
  LightbulbIcon,
  MicIcon,
  PaletteIcon,
  ShieldCheckIcon,
  SmartphoneIcon,
  SparklesIcon,
  WandSparklesIcon,
  WrenchIcon,
  ZapIcon,
} from "../../icons";
import type { WhatsNewIconName } from "../../../../shared/whats-new.mts";

const ICONS = {
  sparkles: SparklesIcon,
  languages: LanguagesIcon,
  "folder-lock": FolderLockIcon,
  "key-round": KeyRoundIcon,
  "audio-lines": AudioLinesIcon,
  bot: BotIcon,
  "shield-check": ShieldCheckIcon,
  zap: ZapIcon,
  bell: BellIcon,
  "wand-sparkles": WandSparklesIcon,
  gift: GiftIcon,
  mic: MicIcon,
  palette: PaletteIcon,
  smartphone: SmartphoneIcon,
  wrench: WrenchIcon,
  "heart-pulse": HeartPulseIcon,
  globe: GlobeIcon,
  "book-open": BookOpenIcon,
  lightbulb: LightbulbIcon,
  image: ImageIcon,
} satisfies Record<WhatsNewIconName, typeof SparklesIcon>;

export function WhatsNewIcon({ name, size = 18 }: { name: WhatsNewIconName; size?: number }) {
  const Icon = ICONS[name] ?? SparklesIcon;
  return <Icon size={size} aria-hidden="true" />;
}
