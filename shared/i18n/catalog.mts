// Every catalog, and the key type that follows from English. Add a screen's words in its own en/<area>.mts and
// pt-BR/<area>.mts; the pt-BR file is typed by the English one, so a key without its Portuguese does not type-check.
import { EN_COMMON } from "./en/common.mts";
import { EN_ALERTS } from "./en/alerts.mts";
import { PT_ALERTS } from "./pt-BR/alerts.mts";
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
import { EN_QUESTIONS } from "./en/questions.mts";
import { PT_QUESTIONS } from "./pt-BR/questions.mts";
import { EN_ROUTINE_END } from "./en/routine-end.mts";
import { PT_ROUTINE_END } from "./pt-BR/routine-end.mts";
import { EN_ROUTINE_MONTH } from "./en/routine-month.mts";
import { PT_ROUTINE_MONTH } from "./pt-BR/routine-month.mts";
import { EN_PAUSE } from "./en/pause.mts";
import { PT_PAUSE } from "./pt-BR/pause.mts";
import { EN_UNREAD_QUEUE } from "./en/unread-queue.mts";
import { PT_UNREAD_QUEUE } from "./pt-BR/unread-queue.mts";
import { EN_SPEND } from "./en/spend.mts";
import { PT_SPEND } from "./pt-BR/spend.mts";
import { EN_PLAN } from "./en/plan.mts";
import { PT_PLAN } from "./pt-BR/plan.mts";
import { EN_ROOM_WORK } from "./en/room-work.mts";
import { PT_ROOM_WORK } from "./pt-BR/room-work.mts";
import { EN_CUT } from "./en/cut.mts";
import { PT_CUT } from "./pt-BR/cut.mts";
import { EN_RESERVE } from "./en/reserve.mts";
import { PT_RESERVE } from "./pt-BR/reserve.mts";
import { EN_WORK } from "./en/work.mts";
import { PT_WORK } from "./pt-BR/work.mts";
import { EN_ROUTINES } from "./en/routines.mts";
import { PT_ROUTINES } from "./pt-BR/routines.mts";
import { EN_SETTINGS } from "./en/settings.mts";
import { PT_SETTINGS } from "./pt-BR/settings.mts";
import { EN_SETTINGS_ROWS } from "./en/settings-rows.mts";
import { PT_SETTINGS_ROWS } from "./pt-BR/settings-rows.mts";
import { EN_SETTINGS_BOTS } from "./en/settings-bots.mts";
import { PT_SETTINGS_BOTS } from "./pt-BR/settings-bots.mts";
import { EN_SETTINGS_SYSTEM } from "./en/settings-system.mts";
import { PT_SETTINGS_SYSTEM } from "./pt-BR/settings-system.mts";
import { EN_SIDEBAR } from "./en/sidebar.mts";
import { PT_SIDEBAR } from "./pt-BR/sidebar.mts";
import { EN_SETTINGS_YOU } from "./en/settings-you.mts";
import { PT_SETTINGS_YOU } from "./pt-BR/settings-you.mts";
import { EN_SETTINGS_ACCESS } from "./en/settings-access.mts";
import { PT_SETTINGS_ACCESS } from "./pt-BR/settings-access.mts";
import { EN_USAGE } from "./en/usage.mts";
import { PT_USAGE } from "./pt-BR/usage.mts";
import { EN_SETTINGS_PAGES } from "./en/settings-pages.mts";
import { PT_SETTINGS_PAGES } from "./pt-BR/settings-pages.mts";
import { EN_TOOLS } from "./en/tools.mts";
import { PT_TOOLS } from "./pt-BR/tools.mts";
import { EN_SIGNIN } from "./en/signin.mts";
import { PT_SIGNIN } from "./pt-BR/signin.mts";
import { EN_APPS } from "./en/apps.mts";
import { PT_APPS } from "./pt-BR/apps.mts";
import { EN_PUSH } from "./en/push.mts";
import { PT_PUSH } from "./pt-BR/push.mts";
import { EN_CHANNELS } from "./en/channels.mts";
import { PT_CHANNELS } from "./pt-BR/channels.mts";
import { EN_SETTINGS_CHANNELS } from "./en/settings-channels.mts";
import { PT_SETTINGS_CHANNELS } from "./pt-BR/settings-channels.mts";
import { EN_WHATS_NEW } from "./en/whats-new.mts";
import { PT_WHATS_NEW } from "./pt-BR/whats-new.mts";
import { EN_ACCOUNT } from "./en/account.mts";
import { EN_DICTATION } from "./en/dictation.mts";
import { PT_DICTATION } from "./pt-BR/dictation.mts";
import { EN_REPLY_VOICES } from "./en/reply-voices.mts";
import { PT_REPLY_VOICES } from "./pt-BR/reply-voices.mts";
import { PT_ACCOUNT } from "./pt-BR/account.mts";
import { EN_MEMORY } from "./en/memory.mts";
import { PT_MEMORY } from "./pt-BR/memory.mts";
import { EN_MEMORY_TWO } from "./en/memory-two.mts";
import { PT_MEMORY_TWO } from "./pt-BR/memory-two.mts";
import { EN_UI } from "./en/ui.mts";
import { EN_COMPUTER_SKILLS } from "./en/skills-computer.mts";
import { PT_COMPUTER_SKILLS } from "./pt-BR/skills-computer.mts";
import { EN_OFFERS } from "./en/skill-offers.mts";
import { PT_OFFERS } from "./pt-BR/skill-offers.mts";
import { EN_CHANGES } from "./en/self-changes.mts";
import { PT_CHANGES } from "./pt-BR/self-changes.mts";
import { PT_UI } from "./pt-BR/ui.mts";
import { EN_CHATS } from "./en/chats.mts";
import { EN_FINE_ACCESS } from "./en/fine-access.mts";
import { PT_FINE_ACCESS } from "./pt-BR/fine-access.mts";
import { EN_RECEIPT } from "./en/receipt.mts";
import { PT_RECEIPT } from "./pt-BR/receipt.mts";
import { PT_CHATS } from "./pt-BR/chats.mts";
import { EN_CONVERSATION } from "./en/conversation.mts";
import { PT_CONVERSATION } from "./pt-BR/conversation.mts";
import { EN_ROOMS } from "./en/rooms.mts";
import { PT_ROOMS } from "./pt-BR/rooms.mts";
import { EN_APP } from "./en/app.mts";
import { PT_APP } from "./pt-BR/app.mts";
import { EN_BOTS } from "./en/bots.mts";
import { PT_BOTS } from "./pt-BR/bots.mts";
import { EN_BROWSER } from "./en/browser.mts";
import { PT_BROWSER } from "./pt-BR/browser.mts";
import { EN_THEMES } from "./en/themes.mts";
import { PT_THEMES } from "./pt-BR/themes.mts";
import { EN_VAULT } from "./en/vault.mts";
import { PT_VAULT } from "./pt-BR/vault.mts";
import { EN_SYSTEM } from "./en/system.mts";
import { PT_SYSTEM } from "./pt-BR/system.mts";
import { EN_PROJECTS } from "./en/projects.mts";
import { PT_PROJECTS } from "./pt-BR/projects.mts";
import { EN_SETTINGS_MISC } from "./en/settings-misc.mts";
import { PT_SETTINGS_MISC } from "./pt-BR/settings-misc.mts";
import { EN_WORK_DONE } from "./en/work-done.mts";
import { PT_WORK_DONE } from "./pt-BR/work-done.mts";
import { EN_VIEWERS } from "./en/viewers.mts";
import { PT_VIEWERS } from "./pt-BR/viewers.mts";
import { EN_SERVER_ERRORS } from "./en/server-errors.mts";
import { PT_SERVER_ERRORS } from "./pt-BR/server-errors.mts";
import { EN_ORGANIZATIONS } from "./en/organizations.mts";
import { PT_ORGANIZATIONS } from "./pt-BR/organizations.mts";
import { EN_PEOPLE } from "./en/people.mts";
import { PT_PEOPLE } from "./pt-BR/people.mts";
import { EN_PRIVATE } from "./en/private.mts";
import { PT_PRIVATE } from "./pt-BR/private.mts";
import { EN_ROLE_PAGES } from "./en/role-pages.mts";
import { PT_ROLE_PAGES } from "./pt-BR/role-pages.mts";
import { EN_TEAM_USAGE } from "./en/team-usage.mts";
import { PT_TEAM_USAGE } from "./pt-BR/team-usage.mts";
import { EN_ORG_LOG } from "./en/org-log.mts";
import { PT_ORG_LOG } from "./pt-BR/org-log.mts";
import { EN_ORGANIZATION_DATA } from "./en/organization-data.mts";
import { PT_ORGANIZATION_DATA } from "./pt-BR/organization-data.mts";
import { EN_REST_ROUTINES } from "./en/rest-routines.mts";
import { PT_REST_ROUTINES } from "./pt-BR/rest-routines.mts";
import { EN_REST_TOOLS } from "./en/rest-tools.mts";
import { PT_REST_TOOLS } from "./pt-BR/rest-tools.mts";
import { EN_REST_ACCESS } from "./en/rest-access.mts";
import { PT_REST_ACCESS } from "./pt-BR/rest-access.mts";
import { EN_REST_FILES } from "./en/rest-files.mts";
import { PT_REST_FILES } from "./pt-BR/rest-files.mts";
import { EN_REST_STORE } from "./en/rest-store.mts";
import { PT_REST_STORE } from "./pt-BR/rest-store.mts";
import { EN_REST_VOICE } from "./en/rest-voice.mts";
import { PT_REST_VOICE } from "./pt-BR/rest-voice.mts";
import { EN_REST_DATA } from "./en/rest-data.mts";
import { PT_REST_DATA } from "./pt-BR/rest-data.mts";
import { EN_REST_MISC } from "./en/rest-misc.mts";
import { PT_REST_MISC } from "./pt-BR/rest-misc.mts";
import { EN_REST_SMALL } from "./en/rest-small.mts";
import { PT_REST_SMALL } from "./pt-BR/rest-small.mts";
import { EN_REST_CARDS } from "./en/rest-cards.mts";
import { PT_REST_CARDS } from "./pt-BR/rest-cards.mts";
import { EN_REST_MCP } from "./en/rest-mcp.mts";
import { PT_REST_MCP } from "./pt-BR/rest-mcp.mts";
import { EN_REST_FORMAT } from "./en/rest-format.mts";
import { PT_REST_FORMAT } from "./pt-BR/rest-format.mts";
import { EN_REST_WORDS } from "./en/rest-words.mts";
import { PT_REST_WORDS } from "./pt-BR/rest-words.mts";
import { EN_REST_HEALTH } from "./en/rest-health.mts";
import { PT_REST_HEALTH } from "./pt-BR/rest-health.mts";
import { EN_REST_HEALTH2 } from "./en/rest-health2.mts";
import { PT_REST_HEALTH2 } from "./pt-BR/rest-health2.mts";
import { EN_CHAT_PARTS } from "./en/chat-parts.mts";
import { PT_CHAT_PARTS } from "./pt-BR/chat-parts.mts";
import { EN_TO_READ } from "./en/to-read.mts";
import { PT_TO_READ } from "./pt-BR/to-read.mts";
import { EN_DASHBOARD } from "./en/dashboard.mts";
import { PT_DASHBOARD } from "./pt-BR/dashboard.mts";
import { EN_HOLD_LINKS_LOCATION } from "./en/hold-links-location.mts";
import { PT_HOLD_LINKS_LOCATION } from "./pt-BR/hold-links-location.mts";
import { EN_VOICE_NOTES } from "./en/voice-notes.mts";
import { PT_VOICE_NOTES } from "./pt-BR/voice-notes.mts";
import { EN_ROUTINE_GATE } from "./en/routine-gate.mts";
import { PT_ROUTINE_GATE } from "./pt-BR/routine-gate.mts";

export const EN = {
  ...EN_COMMON,
  ...EN_CHAT,
  ...EN_CONNECTORS,
  ...EN_HELPERS,
  ...EN_HELPER_PANEL,
  ...EN_HOME,
  ...EN_TO_READ,
  ...EN_DASHBOARD,
  ...EN_HOLD_LINKS_LOCATION,
  ...EN_VOICE_NOTES,
  ...EN_ROUTINE_GATE,
  ...EN_NEEDS,
  ...EN_ONBOARDING,
  ...EN_PUSH,
  ...EN_CHANNELS,
  ...EN_SETTINGS_CHANNELS,
  ...EN_REQUESTS,
  ...EN_QUESTIONS,
  ...EN_ROUTINES,
  ...EN_PAUSE,
  ...EN_ROUTINE_MONTH,
  ...EN_ROUTINE_END,
  ...EN_SPEND,
  ...EN_UNREAD_QUEUE,
  ...EN_PLAN,
  ...EN_RESERVE,
  ...EN_CUT,
  ...EN_ROOM_WORK,
  ...EN_WORK,
  ...EN_SKILLS,
  ...EN_APPS,
  ...EN_SIGNIN,
  ...EN_TOOLS,
  ...EN_SETTINGS,
  ...EN_SETTINGS_ROWS,
  ...EN_SETTINGS_PAGES,
  ...EN_USAGE,
  ...EN_SETTINGS_ACCESS,
  ...EN_SETTINGS_YOU,
  ...EN_SIDEBAR,
  ...EN_SETTINGS_SYSTEM,
  ...EN_SETTINGS_BOTS,
  ...EN_WHATS_NEW,
  ...EN_ACCOUNT,
  ...EN_MEMORY,
  ...EN_MEMORY_TWO,
  ...EN_UI,
  ...EN_CHANGES,
  ...EN_OFFERS,
  ...EN_COMPUTER_SKILLS,
  ...EN_CHATS,
  ...EN_FINE_ACCESS,
  ...EN_RECEIPT,
  ...EN_CONVERSATION,
  ...EN_ROOMS,
  ...EN_APP,
  ...EN_BOTS,
  ...EN_BROWSER,
  ...EN_THEMES,
  ...EN_VAULT,
  ...EN_SYSTEM,
  ...EN_PROJECTS,
  ...EN_SETTINGS_MISC,
  ...EN_WORK_DONE,
  ...EN_VIEWERS,
  ...EN_CHAT_PARTS,
  ...EN_REST_HEALTH2,
  ...EN_REST_HEALTH,
  ...EN_REST_WORDS,
  ...EN_REST_FORMAT,
  ...EN_REST_MCP,
  ...EN_REST_CARDS,
  ...EN_REST_SMALL,
  ...EN_REST_MISC,
  ...EN_REST_DATA,
  ...EN_REST_VOICE,
  ...EN_REST_STORE,
  ...EN_REST_FILES,
  ...EN_REST_ACCESS,
  ...EN_REST_TOOLS,
  ...EN_REST_ROUTINES,
  ...EN_SERVER_ERRORS,
  ...EN_ORGANIZATIONS,
  ...EN_PEOPLE,
  ...EN_PRIVATE,
  ...EN_ROLE_PAGES,
  ...EN_TEAM_USAGE,
  ...EN_ORG_LOG,
  ...EN_ORGANIZATION_DATA,
  ...EN_DICTATION,
  ...EN_REPLY_VOICES,
  ...EN_ALERTS,
};
export type MessageKey = keyof typeof EN;
const PT: Record<MessageKey, string> = {
  ...PT_COMMON,
  ...PT_CHAT,
  ...PT_CONNECTORS,
  ...PT_HELPERS,
  ...PT_HELPER_PANEL,
  ...PT_HOME,
  ...PT_TO_READ,
  ...PT_DASHBOARD,
  ...PT_HOLD_LINKS_LOCATION,
  ...PT_VOICE_NOTES,
  ...PT_ROUTINE_GATE,
  ...PT_NEEDS,
  ...PT_ONBOARDING,
  ...PT_PUSH,
  ...PT_CHANNELS,
  ...PT_SETTINGS_CHANNELS,
  ...PT_REQUESTS,
  ...PT_QUESTIONS,
  ...PT_ROUTINES,
  ...PT_PAUSE,
  ...PT_ROUTINE_MONTH,
  ...PT_ROUTINE_END,
  ...PT_SPEND,
  ...PT_UNREAD_QUEUE,
  ...PT_PLAN,
  ...PT_RESERVE,
  ...PT_CUT,
  ...PT_ROOM_WORK,
  ...PT_WORK,
  ...PT_SKILLS,
  ...PT_APPS,
  ...PT_SIGNIN,
  ...PT_TOOLS,
  ...PT_SETTINGS,
  ...PT_SETTINGS_ROWS,
  ...PT_SETTINGS_PAGES,
  ...PT_USAGE,
  ...PT_SETTINGS_ACCESS,
  ...PT_SETTINGS_YOU,
  ...PT_SIDEBAR,
  ...PT_SETTINGS_SYSTEM,
  ...PT_SETTINGS_BOTS,
  ...PT_WHATS_NEW,
  ...PT_ACCOUNT,
  ...PT_MEMORY,
  ...PT_MEMORY_TWO,
  ...PT_UI,
  ...PT_CHANGES,
  ...PT_OFFERS,
  ...PT_COMPUTER_SKILLS,
  ...PT_CHATS,
  ...PT_FINE_ACCESS,
  ...PT_RECEIPT,
  ...PT_CONVERSATION,
  ...PT_ROOMS,
  ...PT_APP,
  ...PT_BOTS,
  ...PT_BROWSER,
  ...PT_THEMES,
  ...PT_VAULT,
  ...PT_SYSTEM,
  ...PT_PROJECTS,
  ...PT_SETTINGS_MISC,
  ...PT_WORK_DONE,
  ...PT_VIEWERS,
  ...PT_CHAT_PARTS,
  ...PT_REST_HEALTH2,
  ...PT_REST_HEALTH,
  ...PT_REST_WORDS,
  ...PT_REST_FORMAT,
  ...PT_REST_MCP,
  ...PT_REST_CARDS,
  ...PT_REST_SMALL,
  ...PT_REST_MISC,
  ...PT_REST_DATA,
  ...PT_REST_VOICE,
  ...PT_REST_STORE,
  ...PT_REST_FILES,
  ...PT_REST_ACCESS,
  ...PT_REST_TOOLS,
  ...PT_REST_ROUTINES,
  ...PT_SERVER_ERRORS,
  ...PT_ORGANIZATIONS,
  ...PT_PEOPLE,
  ...PT_PRIVATE,
  ...PT_ROLE_PAGES,
  ...PT_TEAM_USAGE,
  ...PT_ORG_LOG,
  ...PT_ORGANIZATION_DATA,
  ...PT_DICTATION,
  ...PT_REPLY_VOICES,
  ...PT_ALERTS,
};

export const CATALOG: Record<"en" | "pt-BR", Record<MessageKey, string>> = { en: EN, "pt-BR": PT };
