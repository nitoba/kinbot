// English words of a routine's check (#296) and of a missed routine's reason and keeping the computer awake (#299). Its keys
// are the type of the pt-BR file.
export const EN_ROUTINE_GATE = {
  "gate.check.title": "Only call the AI when there's something new",
  "gate.check.by": "{bot} wrote this check",
  "gate.check.week":
    "Last week: {quiet} of {checked, plural, one {# day} other {# days}} had nothing new, without spending the plan.",
  "gate.check.none":
    "Ask {bot} in the chat to run this only when there's something new: it writes a small check that runs first, and a run with nothing new costs nothing.",
  "routines.next.nothingNew": "nothing new · plan not spent",

  "gate.run.nothingNew": "Nothing new",
  "gate.run.nothingNewNote": "Without spending the plan",
  "gate.run.nothingNewSaid": "Without spending the plan · {summary}",
  "gate.run.checkFailed": "The check failed",
  "gate.run.checkFailedNote": "Ran anyway, so nothing is lost",
  "gate.run.late": "Ran late",

  "gate.why.off": "The computer was off",
  "gate.why.offSpan": "The computer was off from {from} to {to}",
  "gate.why.asleep": "The computer was asleep",
  "gate.why.asleepSpan": "The computer was asleep from {from} to {to}",
  "gate.why.stopped": "Kinbot wasn't running",
  "gate.why.stoppedSpan": "Kinbot wasn't running from {from} to {to}",
  "gate.why.t3": "T3 Code wasn't running",
  "gate.why.t3Span": "T3 Code wasn't running from {from} to {to}",
  "gate.why.offline": "There was no internet",
  "gate.why.offlineSpan": "There was no internet from {from} to {to}",
  "gate.late.off": "The computer was off until {to}",
  "gate.late.asleep": "The computer was asleep until {to}",
  "gate.late.stopped": "Kinbot wasn't running until {to}",
  "gate.late.t3": "T3 Code wasn't running until {to}",
  "gate.late.offline": "Waited for the internet to come back",

  "gate.awake.title": "Keep the computer awake near routines",
  "gate.awake.detail": "Only in the 10 minutes before each routine. The screen can still turn off.",
  "gate.awake.refused": "The system didn't let Kinbot hold off sleep. Check the power settings.",

  "gate.inhibitWhy": "A routine runs soon",
  "gate.hour": "{h12} {ampm}",
  "gate.health.source": "Routines",
  "gate.health.title": "The computer usually sleeps at {hour}",
  "gate.health.message":
    "{count, plural, one {# routine was} other {# routines were}} missed this week. Turn on “Keep the computer awake” or change the time.",
  "gate.health.adjust": "Adjust",
  "gate.health.refusedTitle": "Couldn't keep the computer awake",
  "gate.health.refused":
    "The system refused to hold off sleep before a routine, so it may still be missed. Check the power settings, or turn the option off.",
};
