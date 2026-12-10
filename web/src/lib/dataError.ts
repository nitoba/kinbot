import { t } from "./i18n";

/** An answer the page could not read: a plain sentence for the person, the technical name of what failed apart. */
export const dataError = (detail: string) => new Error(t("err.badData", { detail }));
