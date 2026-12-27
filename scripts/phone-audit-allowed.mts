// What phone-audit.mts may find and let be, each with its reason. Empty is the aim: fix the piece, don't add a line.
export const ALLOWED: { kind: string; what: RegExp; text?: RegExp; why: string }[] = [
  {
    kind: "touch",
    what: /div\.kin-composer-status > button\.kin-stop/,
    why: "Stop is in the bar over the composer, 41 px of it in sight: the writing starts right under.",
  },
  {
    kind: "touch",
    what: /div\.kin-cmp-(tools|tray)|span\.kin-vrec-mic|div\.relative\.shrink-0 > button\.kf-hit\.grid\.size-8/,
    why: "Up to five tools share the composer's line: 38 px wide and 44 tall, each beside the next with nothing between them.",
  },
  {
    kind: "touch",
    what: /a\.kin-hc-open|button\.kin-day/,
    why: "The helper's whole card answers for its title; seven days share a phone's width, each beside the next.",
  },
  {
    kind: "touch",
    what: /button\.max-w-full\.cursor-pointer/,
    why: "A message's hour, which a tap turns into the whole date: the words it stands between have their own taps.",
  },
  {
    kind: "short",
    what: /span\.flex\.min-w-0\.items-center\.gap-1 > span\.(kin-phone-bot|truncate)/,
    why: "A chat's title and its bot, in the head: the face beside them opens the details, which say both whole.",
  },
  {
    kind: "wrap",
    what: /button\.details-name/,
    why: "The bot's name as the page's title, which a tap renames: a long one is read whole, in three lines.",
  },
  {
    kind: "sideways",
    what: /div\.dash-pages/,
    why: "The dashboard's tabs are swiped, one a screen; the tabs over them say which.",
  },
  {
    kind: "cut",
    what: /div\.kin-hc-text > span/,
    why: "What a helper writes, as it writes it: its last words are in sight and the first fade out.",
  },
  {
    kind: "narrow",
    what: /label\.dlg-bot > span\.dlg-bot-(name|note)/,
    why: "Bots to pick are tiles, two in a line: a name of forty letters takes as many lines as it needs, and is read whole.",
  },
];
