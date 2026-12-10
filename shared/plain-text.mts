// Text from outside (a skill's description, an app's or a tool's name) as it may be drawn: without the characters that hide or
// reorder what a person reads (control and bidirectional ones). The same list memory.mts refuses in a memory.
// oxlint-disable-next-line no-control-regex -- the control characters are what it looks for
const HIDDEN = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f؜‎‏‪-‮⁦-⁩]/gu;
const HAS_HIDDEN = new RegExp(HIDDEN.source, "u");

export const hasHiddenCharacters = (text: string): boolean => HAS_HIDDEN.test(text);
export const plainText = (text: string): string => text.replace(HIDDEN, "");
