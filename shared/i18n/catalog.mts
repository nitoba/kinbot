// Every catalog, and the key type that follows from English. Add a screen's words in its own en/<area>.mts and
// pt-BR/<area>.mts; the pt-BR file is typed by the English one, so a key without its Portuguese does not type-check.
import { EN_COMMON } from "./en/common.mts";
import { PT_COMMON } from "./pt-BR/common.mts";
import { EN_CHAT } from "./en/chat.mts";
import { PT_CHAT } from "./pt-BR/chat.mts";
import { EN_CONNECTORS } from "./en/connectors.mts";
import { PT_CONNECTORS } from "./pt-BR/connectors.mts";
import { EN_SKILLS } from "./en/skills.mts";
import { PT_SKILLS } from "./pt-BR/skills.mts";
import { EN_HOME } from "./en/home.mts";
import { PT_HOME } from "./pt-BR/home.mts";
import { EN_HELPERS } from "./en/helpers.mts";
import { PT_HELPERS } from "./pt-BR/helpers.mts";
import { EN_HELPER_PANEL } from "./en/helperPanel.mts";
import { PT_HELPER_PANEL } from "./pt-BR/helperPanel.mts";
import { EN_NEEDS } from "./en/needs.mts";
import { PT_NEEDS } from "./pt-BR/needs.mts";
import { EN_ONBOARDING } from "./en/onboarding.mts";
import { PT_ONBOARDING } from "./pt-BR/onboarding.mts";
import { EN_REQUESTS } from "./en/requests.mts";
import { PT_REQUESTS } from "./pt-BR/requests.mts";
import { EN_SPEND } from "./en/spend.mts";
import { PT_SPEND } from "./pt-BR/spend.mts";
import { EN_WORK } from "./en/work.mts";
import { PT_WORK } from "./pt-BR/work.mts";
import { EN_ROUTINES } from "./en/routines.mts";
import { PT_ROUTINES } from "./pt-BR/routines.mts";
import { EN_SETTINGS } from "./en/settings.mts";
import { PT_SETTINGS } from "./pt-BR/settings.mts";
import { EN_TOOLS } from "./en/tools.mts";
import { PT_TOOLS } from "./pt-BR/tools.mts";
import { EN_SIGNIN } from "./en/signin.mts";
import { PT_SIGNIN } from "./pt-BR/signin.mts";
import { EN_APPS } from "./en/apps.mts";
import { PT_APPS } from "./pt-BR/apps.mts";
import { EN_PUSH } from "./en/push.mts";
import { PT_PUSH } from "./pt-BR/push.mts";

export const EN = {
  ...EN_COMMON,
  ...EN_CHAT,
  ...EN_CONNECTORS,
  ...EN_HELPERS,
  ...EN_HELPER_PANEL,
  ...EN_HOME,
  ...EN_NEEDS,
  ...EN_ONBOARDING,
  ...EN_PUSH,
  ...EN_REQUESTS,
  ...EN_ROUTINES,
  ...EN_SPEND,
  ...EN_WORK,
  ...EN_SKILLS,
  ...EN_APPS,
  ...EN_SIGNIN,
  ...EN_TOOLS,
  ...EN_SETTINGS,
};
export type MessageKey = keyof typeof EN;
const PT: Record<MessageKey, string> = {
  ...PT_COMMON,
  ...PT_CHAT,
  ...PT_CONNECTORS,
  ...PT_HELPERS,
  ...PT_HELPER_PANEL,
  ...PT_HOME,
  ...PT_NEEDS,
  ...PT_ONBOARDING,
  ...PT_PUSH,
  ...PT_REQUESTS,
  ...PT_ROUTINES,
  ...PT_SPEND,
  ...PT_WORK,
  ...PT_SKILLS,
  ...PT_APPS,
  ...PT_SIGNIN,
  ...PT_TOOLS,
  ...PT_SETTINGS,
};

export const CATALOG: Record<"en" | "pt-BR", Record<MessageKey, string>> = { en: EN, "pt-BR": PT };
