// The drawing a chat's row wears for what the chat is about (lib/kinbot/chatSheet.ts decides which).
import {
  ArchiveIcon,
  CakeIcon,
  CloudIcon,
  FileTextIcon,
  GiftIcon,
  GitPullRequestIcon,
  HammerIcon,
  HomeIcon,
  KeyRoundIcon,
  MessageSquareIcon,
  MonitorIcon,
  PackageIcon,
  PinIcon,
  ServerIcon,
  type IconComponent,
} from "../../icons";
import type { ChatIconKey } from "../../lib/kinbot/chatSheet";

export const CHAT_ICONS: Record<ChatIconKey, IconComponent> = {
  server: ServerIcon,
  monitor: MonitorIcon,
  cloud: CloudIcon,
  hammer: HammerIcon,
  gift: GiftIcon,
  key: KeyRoundIcon,
  git: GitPullRequestIcon,
  package: PackageIcon,
  file: FileTextIcon,
  cake: CakeIcon,
  home: HomeIcon,
  pin: PinIcon,
  archive: ArchiveIcon,
  chat: MessageSquareIcon,
};
