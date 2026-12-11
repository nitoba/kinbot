/** Whether the person asked for less motion. Read when a movement starts, so a change of the setting is seen at once. */
export const reducedMotion = () =>
  typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
