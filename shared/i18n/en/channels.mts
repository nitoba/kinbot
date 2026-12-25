// English, the source of what Kinbot says in a chat app (#74, server/channels.mts). Markdown: the channel converts it.
export const EN_CHANNELS = {
  "channels.hello": "Hi! You're talking to **{bot}**. Write as you would in Kinbot. /bots shows the others.",
  "channels.paired":
    "Paired. This account is now the only one Kinbot answers here. You're talking to **{bot}**; /bots shows the others.",
  "channels.help":
    "Write to **{bot}** as you would in Kinbot; voice notes, photos and files go too.\n\n/bots: who you can talk to\n/use name: talk to another bot\nReply to a bot's message to continue with that bot.",
  "channels.noBots": "No bot can take messages yet. Open Kinbot to make one.",
  "channels.botsList": "Who do you want to talk to? Now: **{bot}**.",
  "channels.useHow": "Write /use and the bot's name, like /use Atlas. /bots lists them.",
  "channels.useUnknown": "No bot is called “{name}”. /bots lists them.",
  "channels.using": "You're talking to **{bot}** now. Your messages go to its conversation in Kinbot.",
  "channels.voiceHeard": "🎤 “{words}”",
  "channels.voiceNoFfmpeg":
    "Kinbot needs ffmpeg on this computer to read voice notes. Install it, then send the voice note again.",
  "channels.voiceUnreadable": "the recording couldn't be read.",
  "channels.voice.busy": "Kinbot's engine is busy with another recording. Send it again in a moment.",
  "channels.voice.noModel": "Kinbot's engine has no speech model ready. Pick one in Kinbot, Settings › Voice.",
  "channels.voice.oldT3": "this T3 Code can't write down speech yet. Update it, then try again.",
  "channels.voice.http": "Kinbot's engine answered {status}.",
  "channels.voice.noText": "Kinbot's engine gave no transcript.",
  "channels.fileTooBig": "“{name}” is too big to pass on (20 MB at most). Send it in Kinbot instead.",
  "channels.fileFailed": "The messaging app couldn't hand over “{name}”, so it didn't go. Send it in Kinbot instead.",
  "channels.voiceEmpty": "I couldn't hear any words in that voice note.",
  "channels.voiceFailed": "I couldn't write down that voice note: {reason}",
  "channels.late": "You sent this at {at} while Kinbot was away. **{bot}** has it now.",
  "channels.held":
    "Kinbot can't reach its engine right now. Your message is kept and goes to **{bot}** as soon as it's back.",
  "channels.gaveUp":
    "Your message couldn't reach **{bot}** for a day, so Kinbot stopped trying. Send it again when Kinbot is back.",
  "channels.planWaitUntil": "**{bot}** is out of AI plan for now. Your message is kept and goes by itself {time}.",
  "channels.planWait":
    "**{bot}** is out of AI plan for now. Your message is kept and goes by itself when the plan is back.",
  "channels.slow": "**{bot}** is still working on this. The answer comes here when it's ready.",
  "channels.tooLong": "**{bot}** didn't finish within a day.",
  "channels.runFailed": "**{bot}**'s run failed.",
  "channels.noReply": "**{bot}** finished without a reply.",
  "channels.wantsApproval": "{bot}: {what}",
  "channels.wantsSecret": "{bot} needs a password or a key",
  "channels.wantsAnswer": "{bot} has a question for you",
  "channels.inKinbotSensitive":
    "Only reading a file or a simple command that just looks is approved here. This one is answered in Kinbot.",
  "channels.inKinbotSecret": "Passwords and Vault values are never typed in a chat app.",
  "channels.inKinbotQuestion": "Answer it in Kinbot.",
  "channels.approve": "Approve",
  "channels.notNow": "Not now",
  "channels.approved": "Approved. **{bot}** goes on.",
  "channels.declined": "Not now. **{bot}** was told.",
  "channels.buttonUsed": "Already answered",
  "channels.answerGone": "That request was answered or changed meanwhile.",
  "channels.answerFailed": "The answer didn't reach Kinbot's engine.",
  "channels.openLink": "Open it in Kinbot (the link works once): {link}",
  "channels.quiet.title":
    "{count, plural, one {# thing waited for you in the quiet hours} other {# things waited for you in the quiet hours}}",
  "channels.quiet.more": "…and {count} more",
  "channels.openHere":
    "Open Kinbot on your computer to see it: it has no address from outside yet (Settings › Remote access).",
  "channels.moreInKinbot": "{bot} showed more than this chat can.",
  "channels.unshown.diagram": "A diagram: open it in Kinbot",
  "channels.unshown.chart": "A chart: open it in Kinbot",
  "channels.unshown.table": "A table: open it in Kinbot",
  "channels.unshown.image": "An image",
  "channels.unshown.card": "A card: open it in Kinbot",
  "channels.cmd.bots": "Who you can talk to",
  "channels.cmd.use": "Talk to another bot: /use name",
  "channels.cmd.help": "How this works",
  "channels.test": "👋 A test from Kinbot. It works: write here and **{bot}** answers.",
  "channels.voiceOff":
    "Voice notes aren't turned into text (Kinbot, Settings › Channels), so the recording went to **{bot}** as a file.",
  "channels.wa.offline": "WhatsApp can't be reached right now. Kinbot keeps trying; nothing you send is lost.",
  "channels.wa.dropped.logged-out":
    "WhatsApp ended this link (it was removed on the phone, or the phone was offline for 14 days). Connect again.",
  "channels.wa.dropped.refused": "WhatsApp refused this number. Kinbot stopped trying; check the number on the phone.",
  "channels.wa.dropped.replaced": "Another copy of Kinbot or another program took over this link. Connect again here.",
  "channels.wa.dropped.expired": "The QR ran out before it was scanned. Make a new one.",
  "channels.wa.dropped.bad-session": "WhatsApp can't use this link's saved session any more. Connect again.",
  "channels.wa.nearCap":
    "Kinbot sent {count} messages on WhatsApp today. To keep your number safe it stops at {cap} and goes on tomorrow; Kinbot itself keeps answering.",
} as const;
