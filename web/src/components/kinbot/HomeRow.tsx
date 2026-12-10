// The sidebar's way to the Home page, the first item of the navigation.
import { HomeIcon } from "../../icons";
import { openHome } from "../../store";
import { NavRow } from "./NavRow";
import { t } from "../../lib/i18n";

export function HomeRow({ large, compact, current }: { large?: boolean; compact?: boolean; current: boolean }) {
  return (
    <NavRow
      icon={HomeIcon}
      label={t("sidebar.home")}
      large={large}
      compact={compact}
      current={current}
      onClick={openHome}
    />
  );
}
