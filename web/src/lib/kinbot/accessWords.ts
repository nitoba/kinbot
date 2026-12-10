// What an access level is called and what it means, in the current language. shared/access-level.mts keeps the English
// constants the gateway uses in its own messages; the page speaks through the catalog.
import type { AccessLevel } from "../../../../shared/access-level.mts";
import { t } from "../i18n.ts";

export const accessLabel = (level: AccessLevel): string => t(`access.level.${level}`);
export const accessDescription = (level: AccessLevel): string => t(`access.level.${level}.desc`);
/** The word on a segmented control ("Ask", "Review", "Full"): `accessLabel` is its accessible name. */
export const accessShort = (level: AccessLevel): string => t(`access.level.${level}.short`);
