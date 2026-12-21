/** The model a new bot starts on when nobody chose one: in Settings, in the bot's own form, or as its project's default. */
export const DEFAULT_BOT_MODEL = {
  instanceId: "claudeAgent",
  model: "claude-opus-5-6",
  options: [{ id: "effort", value: "medium" }],
};
