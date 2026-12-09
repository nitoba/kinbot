// English, the source of the Home page's words. Its keys are the type of every other catalog (shared/i18n/index.mts).
export const EN_HOME = {
  "home.title": "Home",
  "home.back": "Back",
  "home.greeting.morning": "Good morning",
  "home.greeting.afternoon": "Good afternoon",
  "home.greeting.evening": "Good evening",
  "home.greeting.named": "{greeting}, {name}",
  "home.summary.quiet": "All quiet. Nothing needs you and no bot is working.",
  "home.summary.both":
    "{working, plural, one {# bot is} other {# bots are}} working and {needs, plural, one {# thing needs} other {# things need}} you.",
  "home.summary.working": "{working, plural, one {# bot is} other {# bots are}} working and nothing needs you.",
  "home.summary.needs": "No bot is working and {needs, plural, one {# thing needs} other {# things need}} you.",
  "home.summary.firstTime": "Your bots will show up here.",
  "home.seeAll": "See all",
  "home.seeAllChats": "See all",
  "home.seeRoutines": "See routines",
  "home.botMap": "Bot map",
  "home.mapShort": "Map",

  // Needs you panel
  "home.needs.clearTitle": "All clear",
  "home.needs.clearText": "No bot needs you right now",
  "home.needs.answer": "Answer",
  "home.needs.view": "View",
  "home.needs.open": "Open {title}",
  "home.needs.more": "{count} more in Needs you",
  "home.needs.kind.signin": "Sign-ins waiting",
  "home.needs.kind.limit": "A spending limit",
  "home.needs.kind.health": "Space or memory is past a limit",
  "home.needs.kind.helper": "A helper bot was asked for",

  // Working now panel
  "home.working.title": "Working now",
  "home.working.clearTitle": "Everyone is resting",
  "home.working.clearText": "Ask for something in the message box",
  "home.working.generic": "Working",
  "home.working.open": "Open {bot}'s work: {task}",
  "home.finished.title": "Finished today",

  // Today (the routines' timeline)
  "home.today.title": "Today",
  "home.today.allRan": "Today · all ran",
  "home.today.now": "now",
  "home.today.done": "done",
  "home.today.failed": "failed",
  "home.today.later": "later",
  "home.today.in": "in {time}",
  "home.today.emptyTitle": "Nothing scheduled for today",
  "home.today.emptyText": "Routines are tasks a bot does on its own, at the time you choose.",
  "home.today.create": "New routine",
  "home.today.zone": "Times are in {zone}, the T3 server's time zone.",
  "home.today.status.done": "Ran",
  "home.today.status.failed": "Failed",
  "home.today.status.next": "Next",
  "home.today.status.later": "Later",

  // Continue where you left off
  "home.recent.title": "Pick up where you left off",
  "home.recent.empty": "No chats yet. Ask a bot above to start one.",

  // Account usage
  "home.usage.title": "Account usage",
  "home.usage.left": "{percent}% left",
  "home.usage.window.session": "5-hour",
  "home.usage.window.week": "Weekly",
  "home.usage.rowLabel": "{name} · {window}",
  "home.usage.renewsToday": "Renews today at {time}",
  "home.usage.renewsTomorrow": "Renews tomorrow at {time}",
  "home.usage.renewsDay": "Renews {day} at {time}",
  "home.usage.renewsSoon": "Renewing now",
  "home.usage.noReset": "No renewal time",
  "home.usage.noData": "No data",
  "home.usage.noDataText": "{name} isn't reporting its limits.",
  "home.usage.noDataSeen": "{name} stopped reporting its limits. Last seen: {percent}% used.",
  "home.usage.claudeNote": "Claude runs through T3 count about 1.6 to 1.7 times on the 5-hour meter.",
  "home.usage.manage": "Manage",
  "home.usage.none": "No account is connected.",
  "home.usage.failed": "Couldn't read your account usage from T3.",

  // Your bots
  "home.bots.title": "Your bots",
  "home.bots.new": "New bot",
  "home.bot.waitingApproval": "Wants your approval",
  "home.bot.waitingQuestion": "Waits on your answer",
  "home.bot.waitingStuck": "May be stuck",
  "home.bot.waitingMissed": "A run was missed",
  "home.bot.waitingFailed": "A run failed",
  "home.bot.working": "Working",
  "home.bot.workingOn": "Working · {task}",
  "home.bot.preparing": "Getting ready…",
  "home.bot.ready": "Ready",
  "home.bot.readyChats": "Ready · {count, plural, one {# chat} other {# chats}}",

  // Chats' lines
  "home.chat.approval": "Wants your approval",
  "home.chat.question": "Waits on your answer",
  "home.chat.failed": "Failed",
  "home.chat.running": "Working…",

  // The first time
  "home.first.title": "Meet your first bot",
  "home.first.text": "Give it a name, pick its face and start talking.",
  "home.first.create": "Create my bot",
  "home.first.note": "You can rename it, change its face and give it instructions after.",

  // The page's states
  "home.offline": "No connection to T3 Code. Home shows what it knew last; the answer buttons wait.",
  "home.time.yesterday": "Yesterday",
  "home.when.tomorrow": "tomorrow {time}",
  "home.when.day": "{day} {time}",
};
