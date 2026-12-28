// English, the source of what Settings says about each of its sections and rows: the line under a section's name, and each row's
// label and helper. `web/src/lib/kinbot/settingsModel.ts` draws the page from these, and search reads the same words the
// page shows. Its keys are the type of the Portuguese file.
export const EN_SETTINGS_ROWS = {
  // The line under a section's name.
  "settings.sub.general": "Who you are and how the app talks to you.",
  "settings.sub.appearance": "Changes show right away. Theme and colours sync across your devices.",
  "settings.sub.notifications": "Push to your devices when a bot needs you or finishes something you asked.",
  "settings.sub.voice": "Talk to your bots and hear them answer.",
  "settings.sub.bots": "Sections group bots in the sidebar and the bot map. Drag to reorder.",
  "settings.sub.permissions": "What each bot can do without asking first.",
  "settings.sub.models": "Defaults for new bots and chats. Each bot and routine can pick its own.",
  "settings.sub.room-router":
    "Optional. In a room, when nobody is @mentioned, a small decision model picks which bot answers. Without it, the room's lead answers, as today.",
  "settings.sub.vault":
    "Logins and contact info your bots can use. Encrypted on this machine; bots never see a password, only use it.",
  "settings.sub.machines": "Computers linked to this Kinbot. Coding work runs where you choose.",
  "settings.sub.remote-access": "Open Kinbot on your phone and other computers. Pick one way in; you can turn on more.",
  "settings.sub.computer": "A remote desktop bots can see and control, for apps that have no API.",
  "settings.sub.updates":
    "Kinbot checks for new versions every day. Installing restarts the service and rolls back if it doesn't start.",
  "settings.sub.usage-stats": "Anonymous stats help the Kinbot project. Off unless you turn them on.",
  "settings.sub.beta": "Experimental features. They may change or go away.",

  // General
  "settings.row.general.name": "Your name",
  "settings.row.general.name.help": "Your Bots use it when they talk to you.",
  "settings.row.general.timezone": "Time zone",
  "settings.row.general.timezone.help": "From this computer. Routines follow the Kinbot server's.",
  "settings.row.general.voice-language": "Voice language",
  "settings.row.general.voice-language.help": "For voice calls, only on this device.",
  "settings.row.general.cloud-transcription": "Cloud transcription",
  "settings.row.general.cloud-transcription.help": "Beta. The audio goes to the provider you pick.",
  "settings.row.general.cloud-key": "API key",
  "settings.row.general.cloud-key.help": "Saved and encrypted on the gateway. Paste a new one to replace it.",
  "settings.row.general.cloud-model": "Transcription model",
  "settings.row.general.cloud-model.help": "Which model the provider uses to write your words.",
  "settings.row.general.setup-guide": "Setup guide",
  "settings.row.general.setup-guide.help": "Walk through the first steps again. What's done stays done.",
  "settings.row.general.sign-out": "Sign out",
  "settings.row.general.sign-out.help": "Leave this device. Your Bots keep running.",

  // Appearance
  "settings.row.appearance.theme": "Theme",
  "settings.row.appearance.theme.help": "Follow your system, or pick light or dark.",
  "settings.row.appearance.themes": "Themes",
  "settings.row.appearance.themes.help":
    "Pick a preset, make your own, or bring one in from T3 Code. Import, export and new theme.",
  "settings.row.appearance.size": "Text size",
  "settings.row.appearance.size.help": "Applies to the whole app, on this device.",
  "settings.row.appearance.corners": "Corners",
  "settings.row.appearance.corners.help": "How round buttons, cards and fields are: sharp, soft or round.",
  "settings.row.appearance.sides": "Message sides",
  "settings.row.appearance.sides.help":
    "Yours on the right and the bots' on the left, or everyone's on one side. In chats, rooms and topics.",
  "settings.row.appearance.font": "Font",
  "settings.row.appearance.font.help": "The app's text: Geist, Inter or the system's. Code stays monospace.",
  "settings.row.appearance.accent": "Accent",
  "settings.row.appearance.accent.help": "Use each bot's colour for its buttons, or keep everything neutral.",
  "settings.row.appearance.width": "Chat width",
  "settings.row.appearance.width.help":
    "In chats, rooms and topics on a computer. A phone always uses its whole screen.",
  "settings.row.appearance.sidebar": "Sidebar",
  "settings.row.appearance.sidebar.help":
    "Collapsed shows faces only; expanded shows names and live status. ⌘B toggles. Only on this device.",
  "settings.row.appearance.sidebar-all": "Show everything in the sidebar",
  "settings.row.appearance.sidebar-all.help": "For people who'd rather see every item from the start.",
  "settings.row.appearance.fullscreen": "Full screen",
  "settings.row.appearance.fullscreen.help": "Hide the status bar on mobile. Comes back after a tap.",

  // Notifications
  "settings.row.notifications.device": "Push on this device",
  "settings.row.notifications.device.help":
    "Approvals, questions, failed routines and finished work reach you even with the tab closed.",

  // Voice
  "settings.row.voice.hold": "Hold to talk",
  "settings.row.voice.hold.help": "Records while you hold the microphone. Let go to send, slide to the side to cancel.",
  "settings.row.voice.hands-free": "Hands-free",
  "settings.row.voice.hands-free.help": "Tap once to start and again to stop. Good for talking longer.",
  "settings.row.voice.mic": "Microphone",
  "settings.row.voice.mic.help": "Kinbot remembers it on this device.",
  "settings.row.voice.send-as": "Send as",
  "settings.row.voice.send-as.help": "Audio with the text under it, like WhatsApp, or only the text.",
  "settings.row.voice.language": "Language",
  "settings.row.voice.language.help": "How the microphone listens.",
  "settings.row.voice.try": "Try it",
  "settings.row.voice.try.help": "Say something with English words in it.",
  "settings.row.voice.voice": "Voice",
  "settings.row.voice.voice.help": "From this device. Other devices pick their own.",
  "settings.row.voice.speed": "Speed",
  "settings.row.voice.speed.help": "How fast replies are read.",
  "settings.row.voice.read-aloud": "Read new replies aloud",
  "settings.row.voice.read-aloud.help": "Only while the chat is open and the phone isn't on silent.",
  "settings.row.voice.preview": "Preview",
  "settings.row.voice.preview.help": "Hear the voice and the speed you picked.",
  "settings.row.voice.local": "On this computer",
  "settings.row.voice.local.help":
    "Your voice doesn't leave it: a speech model kept on this computer writes what you say. Download, choose and delete models.",
  "settings.row.voice.browser": "Browser",
  "settings.row.voice.browser.help": "The browser's own recognition. It may use the internet.",
  "settings.row.voice.service": "External service",
  "settings.row.voice.service.help":
    "With your own key: an OpenAI-compatible service. Your audio goes to it. Address, key and model; Test & save checks them first.",

  // Bots
  "settings.row.bots.new": "New bot",
  "settings.row.bots.new.help": "Start a bot with its own face, name and model.",
  "settings.row.bots.adopt": "From a project",
  "settings.row.bots.adopt.help":
    "Pick one of this computer's projects. The Bot works in its folder, and git never sees its files.",
  "settings.row.bots.section": "New section",
  "settings.row.bots.section.help": "Add an empty section to put bots in. Drag a bot into it, or use its “…”.",
  "settings.row.bots.list": "Your Bots",
  "settings.row.bots.list.help":
    "Each bot, its folder and the section it is in. A bot made from a project can turn back into a plain project.",
  "settings.row.bots.import": "Import Bot…",
  "settings.row.bots.import.help":
    "Create a Bot from a ZIP exported from another Kinbot. You review its instructions, memory, skills and routines before anything is written.",
  "settings.row.bots.spending": "Spending limits",
  "settings.row.bots.spending.help":
    "Cap what each bot may spend in a month. It warns and pauses where you chose in Usage and limits (80% and 100% to start), and you can continue anyway.",
  "settings.row.bots.skills": "Skills",
  "settings.row.bots.skills.help": "What your Bots know how to do, and the ones you add.",

  // Permissions
  "settings.row.permissions.default": "Approvals",
  "settings.row.permissions.default.help":
    "The default for new bots and for bots without their own level: provider approval checks before actions run.",
  "settings.row.permissions.per-bot": "Access per bot",
  "settings.row.permissions.per-bot.help": "Ask first, Auto-review or Full access, one bot at a time.",
  "settings.row.permissions.bot-rules": "Rules per bot",
  "settings.row.permissions.bot-rules.help":
    "Always allow and Never allow rules for each bot. Kinbot enforces them, Full access included.",
  "settings.row.permissions.always-ask": "Always ask",
  "settings.row.permissions.always-ask.help":
    "Bots are told to stop and ask when an action matches, even with full access.",
  "settings.row.permissions.allow": "Allow without asking",
  "settings.row.permissions.allow.help": "Bots are told they can go on without asking when an action matches.",
  "settings.row.permissions.chat-permissions": "Chats can give permissions",
  "settings.row.permissions.chat-permissions.help":
    "Threads your Bots and other chats start or message act on those requests as if you'd typed them, without asking you to confirm again.",
  "settings.row.permissions.isolation": "Isolate bots from Kinbot's secrets",
  "settings.row.permissions.isolation.help":
    "Linux and macOS, and needs a Kinbot password. Makes Kinbot's vault key and tokens harder for a bot to reach: Claude Code runs in a sandbox that hides them and keeps the files a bot could use to undo it read-only. While it's on, bots use the engine's tools only on their own conversations (a message to another bot's chat still goes through) and can't reach other machines, routines only post in the bot's own chat, new bots start on Claude, your config folders (~/.config, ~/.local/bin) are read-only for bots, and a bot's shell commands can only write inside their own folder (on Linux they also can't reach servers on this computer, localhost). Kinbot asks for your password on this computer too, and common browsers' profile folders, and other apps' saved cookies, are hidden from bots. So are your GPG keys and AWS sign-in, so a bot can't sign Git commits with GPG; your SSH keys stay readable on Linux and are hidden on a Mac. In a project a bot was made from, your own sessions outside Kinbot can't use your GPG keys or AWS sign-in either. The internet stays on. It lowers the risk, it doesn't remove it: bots on Codex aren't isolated and can read what Claude bots leave in the bots folder, and every bot can still use the signed-in browser and your connected apps. Turning it off puts each bot's Claude settings back as they were.",
  "settings.row.permissions.isolation.tag": "Experimental",
  "settings.row.permissions.isolation.caution":
    "It lowers the risk of a bot reading Kinbot's secrets but doesn't remove it: a bot still runs as your user.",

  // Models
  "settings.row.models.default": "Default model",
  "settings.row.models.default.help": "For new Bots and chats.",
  "settings.row.models.backup": "Backup model",
  "settings.row.models.backup.help": "When the default is out of usage, in new chats.",
  "settings.row.models.avatar": "Avatar drawing model",
  "settings.row.models.avatar.help": "Draws the avatars you describe in the avatar editor.",
  "settings.row.models.providers": "Providers",
  "settings.row.models.providers.help": "Sign in to a provider, or install it, so your bots can use it.",
  "settings.row.models.usage": "Plan usage",
  "settings.row.models.usage.help": "How much of each provider's plan your Bots have used.",

  // Room router
  "settings.row.room-router.model": "Decision model",
  "settings.row.room-router.model.help":
    "A small model that reads the room's last few messages and picks one bot, or nobody. Bots never see its key.",
  "settings.row.room-router.limit": "Daily limit",
  "settings.row.room-router.limit.help": "After it, the lead answers until tomorrow.",

  // Vault, machines, remote access, computer
  "settings.row.vault.items": "Vault items",
  "settings.row.vault.items.help":
    "Search, add, import from a CSV, reveal, copy and export your passwords, logins and contact info.",
  "settings.row.machines.linked": "Linked computers",
  "settings.row.machines.linked.help":
    "The linked computers and those Tailscale finds, and failover between Kinbot nodes.",
  "settings.row.machines.work": "Where work runs",
  "settings.row.machines.work.help":
    "Where coding work starts (repos, builds, tests), and where it goes while that computer is away. Each Bot can choose differently in its details.",
  "settings.row.remote.ways": "Ways in",
  "settings.row.remote.ways.help":
    "Tailscale, a Cloudflare link or your own domain, with its address, QR code and the password for a public link.",
  "settings.row.computer.info": "Bot's computer",
  "settings.row.computer.info.help":
    "All your Bots share this computer: its files, browser and sign-ins. Its connection, the Bots folder and the agent runtime.",
  "settings.row.computer.desktop": "Remote desktop address",
  "settings.row.computer.desktop.help":
    "Show a desktop your Bots share, such as noVNC on a virtual screen, in the Computer view instead of Kinbot's browser.",
  "settings.row.computer.desktop-how": "How Bots drive it",
  "settings.row.computer.desktop-how.help":
    "A note for every Bot's instructions, such as Chrome over CDP at a local address, or xdotool with a display.",
  "settings.row.computer.connectors": "MCP servers moved to Connectors",
  "settings.row.computer.connectors.help":
    "The tools your Bots use, and their sign-ins, are in Settings › Connectors now, with your connected apps.",
  "settings.row.computer.connect-apps": "Connect apps",
  "settings.row.computer.connect-apps.help": "Search plugins and connect the apps your Bots can use.",

  // System
  "settings.row.updates.version": "Version",
  "settings.row.updates.version.help": "The version you run, what a newer one adds, and Install and restart.",
  "settings.row.updates.auto": "Install automatically",
  "settings.row.updates.auto.help":
    "Installs new releases when no Bot is working or waiting on you, and restarts Kinbot.",
  "settings.row.updates.t3": "Kinbot's engine",
  "settings.row.updates.t3.help": "What your bots run on.",
  "settings.row.usage-stats.share": "Share anonymous usage stats",
  "settings.row.usage-stats.share.help": "Once a day. No messages, names, files or logins, ever.",
  "settings.row.beta.projects": "Projects board",
  "settings.row.beta.projects.help":
    "A live board of your projects, to-dos, machines and what runs where, kept up to date by you and your Bots.",
  "settings.row.beta.roomFolder": "A project folder for a room",
  "settings.row.beta.roomFolder.help":
    "The bots of a room work together on one folder of this computer. You choose it in the room's settings, and they can change its files.",
  "settings.row.beta.settleBotThreads": "Settle Bot threads in T3 Code",
  "settings.row.beta.settleBotThreads.help":
    "Keeps T3 Code's sidebar for your own threads. Bot threads, their helpers and their routines are settled once they go quiet; a new message wakes one as usual.",
  "settings.row.beta.profiles": "User profiles",
  "settings.row.beta.profiles.help":
    "Separate profiles on this computer, each with its own Bots, rooms, settings and Vault. Profiles open only on this device.",
} as const;
