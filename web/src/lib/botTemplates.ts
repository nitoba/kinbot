// Starter Bot templates and portable .kinbot.json export/import (secrets excluded).
import type { Bot } from "./types";
import { t } from "./i18n.ts";

export type BotTemplate = {
  id: string;
  name: string;
  label: string;
  shape: string;
  color: string;
  does: string;
  doesNot: string;
  style: string;
};

export const BOT_TEMPLATES: BotTemplate[] = [
  {
    id: "reviewer",
    get name() {
      return t("templates.reviewer");
    },
    get label() {
      return t("templates.reviewerSub");
    },
    shape: "gem",
    color: "blue",
    get does() {
      return t("templates.reviewerDoes");
    },
    get doesNot() {
      return t("templates.reviewerNot");
    },
    get style() {
      return t("templates.reviewerStyle");
    },
  },
  {
    id: "triage",
    get name() {
      return t("templates.triage");
    },
    get label() {
      return t("templates.triageSub");
    },
    shape: "cloud",
    color: "teal",
    get does() {
      return t("templates.triageDoes");
    },
    get doesNot() {
      return t("templates.triageNot");
    },
    get style() {
      return t("templates.triageStyle");
    },
  },
  {
    id: "researcher",
    get name() {
      return t("templates.researcher");
    },
    get label() {
      return t("templates.researcherSub");
    },
    shape: "hex",
    color: "purple",
    get does() {
      return t("templates.researcherDoes");
    },
    get doesNot() {
      return t("templates.researcherNot");
    },
    get style() {
      return t("templates.researcherStyle");
    },
  },
  {
    id: "ops",
    get name() {
      return t("templates.ops");
    },
    get label() {
      return t("templates.opsSub");
    },
    shape: "star",
    color: "amber",
    get does() {
      return t("templates.opsDoes");
    },
    get doesNot() {
      return t("templates.opsNot");
    },
    get style() {
      return t("templates.opsStyle");
    },
  },
];

export type PortableBotBundle = {
  format: "kinbot-bot-v1";
  name: string;
  label: string;
  shape: string;
  color: string;
  does?: string;
  doesNot?: string;
  style?: string;
  instructions?: string;
};

export function exportBotBundle(bot: Bot, instructions = ""): PortableBotBundle {
  return {
    format: "kinbot-bot-v1",
    name: bot.name,
    label: bot.label ?? "",
    shape: bot.shape,
    color: bot.color,
    ...(instructions ? { instructions } : {}),
  };
}

export function parseBotBundle(raw: string): PortableBotBundle {
  const parsed = JSON.parse(raw) as Partial<PortableBotBundle>;
  if (
    !parsed ||
    typeof parsed !== "object" ||
    parsed.format !== "kinbot-bot-v1" ||
    typeof parsed.name !== "string" ||
    !parsed.name.trim()
  ) {
    throw new Error(t("templates.invalid"));
  }
  return {
    format: "kinbot-bot-v1",
    name: parsed.name.trim().slice(0, 80),
    label: typeof parsed.label === "string" ? parsed.label.slice(0, 140) : "",
    shape: typeof parsed.shape === "string" && parsed.shape ? parsed.shape : "ball",
    color: typeof parsed.color === "string" && parsed.color ? parsed.color : "teal",
    does: typeof parsed.does === "string" ? parsed.does : undefined,
    doesNot: typeof parsed.doesNot === "string" ? parsed.doesNot : undefined,
    style: typeof parsed.style === "string" ? parsed.style : undefined,
    instructions: typeof parsed.instructions === "string" ? parsed.instructions : undefined,
  };
}
