// (#204) The words around a card's answer, in the person's language.
import { t } from "../i18n.ts";
import type { UiWords } from "../../../../shared/ui-answer.mts";

export const uiWords = (): UiWords => ({ yes: t("ui.yes"), no: t("ui.no") });
