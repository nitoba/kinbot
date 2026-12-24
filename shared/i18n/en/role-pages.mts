// English, the source of the words of the pages a custom role opens in a person's app (docs/internals.md, "The pages a role opens"):
// what differs from the owner's page of the same name, a right taken away while a page is open, and the refusals.
export const EN_ROLE_PAGES = {
  // ---------- a right taken away ----------
  "rolePage.gone.title": "Your role no longer has this",
  "rolePage.gone.text":
    "Someone changed your role in {org} while this page was open. What you hadn't saved wasn't kept.",
  "rolePage.gone.home": "Go to Home",
  "rolePage.loadFailed.title": "Couldn't load this page",
  "rolePage.loadFailed.text": "Kinbot didn't answer. Nothing was changed.",
  "rolePage.tryAgain": "Try again",

  // ---------- refusals ----------
  "rolePage.error.other": "Kinbot couldn't do that just now. Try again.",
  "rolePage.error.not-found": "It isn't here any more, or your role no longer reaches it.",
  "rolePage.error.not-shareable": "This bot can't work for people yet. Talk to an admin.",
  "rolePage.error.spend-limit": "You've reached this month's limit. An admin can raise it.",

  // ---------- routines ----------
  "rolePage.error.room-read-only": "This routine answers in a room you only read.",
  "rolePage.error.hidden-secret":
    "This text has a password you can't see. Take its mark out, or leave the text as it is.",
  "rolePage.error.plain-name":
    "A name takes letters, numbers and simple punctuation, with no quotes, brackets or colons.",
  "rolePage.error.bad-label": "Say what it does in up to 100 characters.",
  "rolePage.error.asks-less": "The server owner set how much this bot asks. You can only make it ask more.",
  "rolePage.error.owners": "The server owner made this routine. Only they delete it.",
  "rolePage.error.owner-paused": "The server owner paused this routine. Only they turn it on again.",
  "rolePage.error.limit": "A spending limit of the bot's is holding this routine.",
  "rolePage.error.paused": "This routine is paused: the person it runs for lost their access.",
  "rolePage.error.too-often": "A routine runs every 15 minutes at most.",
  "rolePage.error.bad-schedule": "Pick when it runs.",
  "rolePage.error.bad-title": "Give it a name of up to 120 characters.",
  "rolePage.error.bad-prompt": "Write instructions of up to 8,000 characters.",
  "roleRoutines.hidden":
    "{count, plural, one {There is # more routine your role doesn't reach.} other {There are # more routines your role doesn't reach.}}",
  "roleRoutines.first.title": "Let a bot take care of it",
  "roleRoutines.first.body":
    "Routines run on their own, every day or every week, with what you may do. You read each answer in the routine's history.",
  "roleRoutines.first.noBots": "No bot you reach can work for people yet. Talk to an admin.",
  "roleRoutines.where.history": "In this routine's history",
  "roleRoutines.where.historyHint": "Open History to read what the bot answered each time.",
  "roleRoutines.where.room": "In the room {room}",
  "roleRoutines.runsForYou": "runs with what you may do",
  "roleRoutines.readOnly.title": "You can only look at this one",
  "roleRoutines.readOnly.body": "It answers in {room}, a room you read but don't write in.",
  "roleRoutines.owners.title": "The server owner's routine",
  "roleRoutines.owners.body": "Change what it does and it becomes yours: it then runs with what you may do.",
  "roleRoutines.owners.paused": "Paused by the server owner",
  "roleRoutines.owners.pausedBody": "Only they turn it on again. Change what it does and it becomes yours.",
  "roleRoutines.others.body": "It runs with what {name} may do. Change what it does and it becomes yours.",
  "roleRoutines.placeholder": "List the invoices that are due this week, the most urgent first.",
  "roleRoutines.clock.zone": "In {zone}, Kinbot's time zone.",
  "roleRoutines.clock.server": "On Kinbot's clock, which keeps its own daylight saving.",
  "roleRoutines.zoneHint": "Times are in {zone}, Kinbot's time zone.",
  "roleRoutines.answer": "What it answered",
  "roleRoutines.noAnswer": "Its answer isn't kept here.",

  // ---------- bots ----------
  "roleBots.sub": "The bots your role manages: how they look, when they ask and which apps they use.",
  "roleBots.hidden":
    "{count, plural, one {There is # more bot your role doesn't manage.} other {There are # more bots your role doesn't manage.}}",
  "roleBots.empty.title": "No bot to manage right now",
  "roleBots.empty.text": "The bots your role managed are gone. Talk to an admin if you need others.",
  "roleBots.loading": "Reading the bots",
  "roleBots.open": "Open {bot}",
  "roleBots.gone": "This bot isn't here any more, or your role no longer manages it.",
  "roleBots.back": "Bots",
  "roleBots.noRooms": "In no room you read",
  "roleBots.look": "Who it is",
  "roleBots.name": "Name",
  "roleBots.label": "What it does",
  "roleBots.save": "Save",
  "roleBots.saved": "{bot} saved",
  "roleBots.level": "When it asks",
  "roleBots.levelHint": "You can make it ask more. Only the server owner gives full access.",
  "roleBots.apps.asBefore":
    "Apps this bot already had keep working as they did until you pick a level. A new app starts at “Read and write”, asking before anything that sends, pays or deletes.",
  "roleBots.apps.programs": "With a limit on, this bot uses one tool at a time, and each one goes by its level.",
  "roleBots.apps.off": "The server owner turns apps on for a bot.",
  "roleBots.apps.unreachable": "The apps didn't answer. The levels stay as they are.",
  "roleBots.apps": "Apps and tools",
  "roleBots.appsText": "What it reads, writes and asks about in each app.",
  "roleBots.noApps": "An admin or the server owner connects the apps.",
  "roleBots.danger": "Delete",
  "roleBots.delete": "Delete {bot}",
  "roleBots.deleteOwners": "What the server owner has with it goes too.",
  "roleBots.deleteText": "Its chats, memory and routines go with it, the server owner's too.",

  // ---------- connectors ----------
  "roleConnectors.sub": "The apps this organization's bots use. The bots never see a password.",
  "roleConnectors.loading": "Reading the apps",
  "roleConnectors.shared.title": "These apps are the server owner's",
  "roleConnectors.shared.text":
    "This organization's bots use the server owner's own apps, so only they change them. They can give the organization its own.",
  "roleConnectors.off.title": "Nothing to connect apps with yet",
  "roleConnectors.off.text": "The server owner sets that up for the organization. Then you connect the apps here.",
  "roleConnectors.silent.title": "The apps didn't answer",
  "roleConnectors.silent.text": "Nothing was changed. Try again in a moment.",
  "roleConnectors.empty.title": "No app connected yet",
  "roleConnectors.empty.text":
    "Connect the first one: you sign in to it, and the bots ask before they send, pay or delete.",
  "roleConnectors.connect": "Connect an app",
  "roleConnectors.apps": "Apps",
  "roleConnectors.again": "Sign in again",
  "roleConnectors.signIn": "Sign-in missing",
  "roleConnectors.loginsThere": "The sign-ins stay with Kinbot's server",
  "roleConnectors.search": "Search apps",
  "roleConnectors.noAccount": "No account yet",
  "roleConnectors.noSignIn": "Works with no sign-in",
  "roleConnectors.unknown": "Didn't answer just now",
  "roleConnectors.open": "Open {app}",
  "roleConnectors.bots": "Who uses them",
  "roleConnectors.more":
    "{count, plural, one {And # more bot your role doesn't reach.} other {And # more bots your role doesn't reach.}}",
  "roleConnectors.noBots": "No bot you reach uses them.",
} as const;
