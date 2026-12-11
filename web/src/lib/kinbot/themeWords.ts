// The words of a theme's colours and of a refused theme file, in the reader's language. shared/theme*.mts keeps them in
// English (a theme file and the gateway read it there); the page looks them up by the role's id and the error's code.
import type { MessageKey } from "../../../../shared/i18n/index.mts";
import type { ThemeError } from "../../../../shared/theme.mts";
import { ROLES } from "../../../../shared/theme-roles.mts";
import { getLocale, t } from "../i18n.ts";

export const roleLabel = (id: string) => t(`themeRole.${id}` as MessageKey);
export const roleHint = (id: string) => t(`themeHint.${id}` as MessageKey);
export const groupLabel = (group: string) => t(`themeGroup.${group}` as MessageKey);

/** English keeps the file's own sentence, which names the colour or the size; another language says why by the code. */
export function themeErrorText(error: ThemeError): { title: string; detail: string } {
  if (getLocale() === "en") return { title: error.title, detail: error.detail };
  return {
    title: t(`themeError.${error.code}` as MessageKey),
    detail: t("themeError.detail", { code: error.code }),
  };
}

/** The import report names the colours it changed by their English label; this says them in the reader's language. */
export function reportedLabel(label: string): string {
  const role = ROLES.find((r) => r.label === label);
  return role ? roleLabel(role.id) : label;
}
