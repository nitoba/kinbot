// fork: the sidebar's way to the Bot map (the rail has it too: the guide's last item of the navigation).
import { Network } from "lucide-react";
import { openBotMap } from "../../store";
import { NavRow } from "./NavRow";

export function BotMapRow({ large, compact, current }: { large?: boolean; compact?: boolean; current: boolean }) {
  return (
    <NavRow icon={Network} label="Bot map" large={large} compact={compact} current={current} onClick={openBotMap} />
  );
}
