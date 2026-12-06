// fork: "What <bot> knows" (delivery 8, frame "07 · Modal · Instructions and memory"): what the dialog counts and says
// about the three files it edits (the owner's instructions, the bot's memory, the memory every bot shares).
import { tidyScheduleText, type TidyState } from "../memoryTidy";

export type KnowledgeTab = "instructions" | "memory" | "shared";

export const KNOWLEDGE_TABS: { id: KnowledgeTab; label: string }[] = [
  { id: "instructions", label: "Instructions" },
  { id: "memory", label: "Memory" },
  { id: "shared", label: "Shared by all bots" },
];

/** A fact is a list item of a memory file: `- …`, `* …`, `+ …` or `1. …`. */
export function countFacts(text: string): number {
  return text.split("\n").filter((line) => /^\s*(?:[-*+]|\d+[.)])\s+\S/u.test(line)).length;
}

export const factsLabel = (count: number) => `${count} ${count === 1 ? "fact" : "facts"}`;

const wordCount = (text: string) => {
  const trimmed = text.trim();
  return trimmed ? trimmed.split(/\s+/u).length : 0;
};
export const wordsLabel = (text: string) => `${wordCount(text).toLocaleString()} words`;

/** The memory footer's line: how the files are tidied, and on which model when it is a routine of its own. */
export function tidyNote(state: TidyState, model: string): string {
  const when = tidyScheduleText(state);
  return state === "off" || !model ? when : `${when} · ${model}`;
}

/** The last part of a file's path: the dialog's file list shows names, the header shows the whole path. */
export const fileName = (path: string) => path.split("/").at(-1) || path;
