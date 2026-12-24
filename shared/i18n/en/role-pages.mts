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
  "rolePage.error.not-typed": "Only who typed this password sees it. Type a new one to change it.",
  "rolePage.error.site-needs-password": "To use this login on another site, type its password again.",
  "rolePage.error.read-needs-password": "To let the bots read it, type the password again.",
  "rolePage.error.empty-password": "Type the new password.",
  "rolePage.error.delete-not-yours": "Only who typed this login, an admin or the server owner deletes it.",
  "rolePage.error.give-not-yours": "Only who typed this login gives it to another bot.",

  // ---------- routines ----------
  "rolePage.error.room-read-only": "This routine answers in a room you only read.",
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
  "roleBots.apps": "Apps and tools",
  "roleBots.appsText": "What it reads, writes and asks about in each app.",
  "roleBots.noApps": "An admin or the server owner connects the apps.",
  "roleBots.danger": "Delete",
  "roleBots.delete": "Delete {bot}",
  "roleBots.deleteText": "Its chats, memory and routines go with it, the server owner's too.",

  // ---------- connectors ----------
  "roleConnectors.sub":
    "The apps this organization's bots use. Your sign-ins stay in the app: the bots never see a password.",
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
  "roleConnectors.noAccount": "Not signed in",
  "roleConnectors.noSignIn": "Works with no sign-in",
  "roleConnectors.unknown": "Didn't answer just now",
  "roleConnectors.open": "Open {app}",
  "roleConnectors.bots": "Who uses them",
  "roleConnectors.more":
    "{count, plural, one {And # more bot your role doesn't reach.} other {And # more bots your role doesn't reach.}}",
  "roleConnectors.noBots": "No bot you reach uses them.",

  // ---------- vault ----------
  "roleVault.sub": "The logins the bots you reach use. You see a password only if you typed it.",
  "roleVault.add": "Add login",
  "roleVault.emptyTitle": "No login yet",
  "roleVault.empty":
    "The bots you reach use no login yet. Add one and choose who uses it: they type it, and never see the password.",
  "roleVault.hidden":
    "{count, plural, one {There is # more item your role doesn't reach.} other {There are # more items your role doesn't reach.}}",
  "roleVault.who": "Who uses it",
  "roleVault.whoMine": "Only the bots you turn on here use this login.",
  "roleVault.whoOthers": "You can take it away from a bot. Only who typed it gives it back.",
  "roleVault.othersToo": "Bots your role doesn't reach use it too.",
  "roleVault.uses": "{bot} uses it",
  "roleVault.noBots": "No bot you reach uses it.",
  "roleVault.notTyped": "Someone else typed it, so it isn't shown to you.",
  "roleVault.newSite": "Someone else typed this password. To change the site, type a new one too.",
  "roleVault.askLocked": "The bot asks before each use. Only the server owner turns this off.",

  // ---------- organization ----------
  "rolePage.error.name-unavailable": "That name can't be used. Pick another one.",
  "roleOrg.sub": "How the organization looks, and what is allowed in the rooms and with the bots you reach.",
  "roleOrg.look": "Name and look",
  "roleOrg.rooms": "Rooms",
  "roleOrg.rooms.hint": "The name everyone in the room sees.",
  "roleOrg.room.name": "Name of the room {name}",
  "roleOrg.more":
    "{count, plural, one {There is # more room or bot your role doesn't reach.} other {There are # more rooms and bots your role doesn't reach.}}",
  "roleOrg.rulesNone": "Your role reaches no room or bot, so there is no switch to change here.",
} as const;
