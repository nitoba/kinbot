// "What <bot> knows" (delivery 8, frame "07 · Modal · Instructions and memory"): what the dialog counts and says
// about the three files it edits (the owner's instructions, the bot's memory, the memory every bot shares).
import { tidyScheduleText, type TidyState } from "../memoryTidy";
import { t, fmt } from "../i18n.ts";

export type KnowledgeTab = "instructions" | "memory" | "shared";

export const KNOWLEDGE_TABS: { id: KnowledgeTab; label: string }[] = [
  {
    id: "instructions",
    get label() {
      return t("words.instructions");
    },
  },
  {
    id: "memory",
    get label() {
      return t("words.memory");
    },
  },
  {
    id: "shared",
    get label() {
      return t("knowledgeLib.shared");
    },
  },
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
export const wordsLabel = (text: string) => t("knowledge.words", { count: fmt.number(wordCount(text)) });

/** The memory footer's line: how the files are tidied, and on which model when it is a routine of its own. */
export function tidyNote(state: TidyState, model: string): string {
  const when = tidyScheduleText(state);
  return state === "off" || !model ? when : `${when} · ${model}`;
}

/** The last part of a file's path: the dialog's file list shows names, the header shows the whole path. */
export const fileName = (path: string) => path.split("/").at(-1) || path;
