// The sidebar's way to the Home page, the first item of the navigation.
import { HomeIcon } from "../../icons";
import { openHome } from "../../store";
import { NavRow } from "./NavRow";

export function HomeRow({ large, compact, current }: { large?: boolean; compact?: boolean; current: boolean }) {
  return <NavRow icon={HomeIcon} label="Home" large={large} compact={compact} current={current} onClick={openHome} />;
}
