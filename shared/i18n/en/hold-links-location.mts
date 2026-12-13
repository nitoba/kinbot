// English words of the second wave's hold to approve (#301), link previews (#302) and location request (#303). Its keys are
// the type of the pt-BR file.
export const EN_HOLD_LINKS_LOCATION = {
  "hold.label": "Hold to approve",
  "hold.holding": "Hold…",
  "hold.done": "Approved",
  "hold.tooShort": "Hold until it fills",

  "linkPreview.noPreview": "no preview",
  "linkPreview.list": "Links in this reply",
  "linkPreview.call": "Call {number}",
  "settings.row.appearance.link-previews": "Link previews",
  "settings.row.appearance.link-previews.help":
    "Kinbot opens the link to show its title and picture. Addresses on your home network are never opened.",
  "settings.appearance.chat": "In the chat",

  "location.title": "{bot} wants to know where you are",
  "location.sub": "For this question only. Kinbot doesn't keep it.",
  "location.precise": "Precise",
  "location.approximate": "Approximate",
  "location.no": "No",
  "location.asked": "Asked where you are",
  "location.locating": "Finding you…",
  "location.sending": "Sending…",
  "location.blocked.title": "The browser blocked location",
  "location.blocked.text": "Allow it in the padlock beside the address, or write the neighbourhood.",
  "location.unavailable.title": "This address can't share a location",
  "location.unavailable.text":
    "The browser shares it only over https. Open Kinbot by its secure address, or write the neighbourhood.",
  "location.timeout.title": "Couldn't find where you are",
  "location.timeout.text": "Try again, or write the neighbourhood.",
  "location.offline": "Not sent. Check the connection and try again.",
  "location.sent.title": "Location sent",
  "location.sent.approximate": "Approximate: {coords} · for this message only",
  "location.sent.precise": "Precise: {coords} · for this message only",
  "location.declined.title": "You chose not to send it",
  "location.declined.text": "{bot} will ask for the neighbourhood if it needs one.",
  "location.closed.title": "Location request closed",
  "location.closed.text": "The conversation moved on.",
  "location.msg.precise": "My location, for this request only (don't save it): {coords}{accuracy}.",
  "location.msg.accuracy": " (accurate to about {n} m)",
  "location.msg.approximate":
    "My approximate location (about 1 km), for this request only (don't save it): {coords}.",
  "location.msg.no": "I'd rather not share my location.",
} as const;
