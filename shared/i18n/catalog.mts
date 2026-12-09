// Every catalog, and the key type that follows from English. Add a screen's words in its own en/<area>.mts and
// pt-BR/<area>.mts; the pt-BR file is typed by the English one, so a key without its Portuguese does not type-check.
import { EN_COMMON } from "./en/common.mts";
import { PT_COMMON } from "./pt-BR/common.mts";
import { EN_CONNECTORS } from "./en/connectors.mts";
import { PT_CONNECTORS } from "./pt-BR/connectors.mts";
import { EN_SKILLS } from "./en/skills.mts";
import { PT_SKILLS } from "./pt-BR/skills.mts";
import { EN_NEEDS } from "./en/needs.mts";
import { PT_NEEDS } from "./pt-BR/needs.mts";
import { EN_ONBOARDING } from "./en/onboarding.mts";
import { PT_ONBOARDING } from "./pt-BR/onboarding.mts";
import { EN_REQUESTS } from "./en/requests.mts";
import { PT_REQUESTS } from "./pt-BR/requests.mts";
import { EN_PUSH } from "./en/push.mts";
import { PT_PUSH } from "./pt-BR/push.mts";

export const EN = {
  ...EN_COMMON,
  ...EN_CONNECTORS,
  ...EN_NEEDS,
  ...EN_ONBOARDING,
  ...EN_PUSH,
  ...EN_REQUESTS,
  ...EN_SKILLS,
};
export type MessageKey = keyof typeof EN;
const PT: Record<MessageKey, string> = {
  ...PT_COMMON,
  ...PT_CONNECTORS,
  ...PT_NEEDS,
  ...PT_ONBOARDING,
  ...PT_PUSH,
  ...PT_REQUESTS,
  ...PT_SKILLS,
};

export const CATALOG: Record<"en" | "pt-BR", Record<MessageKey, string>> = { en: EN, "pt-BR": PT };
