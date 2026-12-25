// "The answer stopped here" (section 54). English, the source.
export const EN_CUT = {
  "cut.here": "The answer stopped here",
  "cut.restart": "Kinbot restarted {when}.",
  "cut.connection": "The connection to the AI dropped {when}.",
  "cut.you": "You stopped this answer",
  "cut.youText": "{bot} goes on from where it was, if you want.",
  "cut.long": "The answer got too long",
  "cut.longText": "It reached the longest size this model writes.",
  "cut.mailTo": "{bot} was sending an e-mail to {to}, and there is no way to know whether it went.",
  "cut.mail": "{bot} was sending an e-mail, and there is no way to know whether it went.",
  "cut.call": "{bot} was using {tool}, and there is no way to know whether it worked.",
  "cut.calls":
    "{bot} was using {tools}, and there is no way to know whether it worked. Going on won't do any of it again.",
  "cut.gap":
    "There may be something {bot} started and there is no way to know whether it worked. Going on won't do it again.",
  "cut.look": "Look in {app}",
  "cut.mailNot": "It didn't, send",
  "cut.mailWent": "It went, go on",
  "cut.not": "It didn't, do it",
  "cut.went": "It worked, go on",
  "cut.goOn": "Go on from here",
  "cut.goOnCareful": "Go on without repeating",
  "cut.going": "Going on…",
  "cut.leave": "Leave it",
  "cut.moved": "This answer already went on, or something came after it.",
  "cut.failed": "No answer yet. Try again: it won't go twice.",
  "cut.phoneLine": "stopped half way",
} as const;
