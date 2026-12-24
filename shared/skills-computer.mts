// "From your computer" (DESIGN.md, section 51): the owner's own skills of Claude Code and Codex, to copy into a bot. What the page and
// the gateway share. No path of the owner's computer is ever in it: a skill is known by an id only the gateway can turn into a folder.
export type SkillApp = "claude" | "codex";

/** Why a skill can't be copied, or can't be checked whole. */
export type ComputerProblem =
  | "outside" // the folder is a link to somewhere that isn't one of the skill folders
  | "link" // something in it is a link, or not a plain file
  | "unreadable" // it can't be opened
  | "header" // what its header allows can't be told
  | "name" // no name can be made from its folder's
  | "huge" // past what is copied at all
  | "gone"; // it isn't there any more, or a file of it went while it was read

export type ComputerSkill = {
  id: string;
  name: string;
  description: string;
  apps: SkillApp[];
  /** Files in it, counted up to the most that is copied. */
  files: number;
  /** It brings programs, hooks, or tools its header allows without asking. */
  runs: boolean;
  /** Too many files to look through whole. */
  big: boolean;
  problem: ComputerProblem | null;
};
export type ComputerSkills = { skills: ComputerSkill[] };

export type ComputerRuns = {
  /** The first of them, by name; `programs`: how many there are. */
  scripts: string[];
  programs: number;
  /** Files that run a command as the agent opens them, before anything is asked: !`command`, or a ```! block. */
  inline: string[];
  hooks: boolean;
  allowedTools: string | null;
  network: boolean;
  /** Some of it wasn't read: these files (the first of them), and with `many` whatever comes after the first 400. */
  partial: boolean;
  unread: { files: string[]; many: boolean };
};

/** One skill read and set aside, as it will be copied. */
export type ReviewedSkill = {
  id: string;
  name: string;
  /** What is copied: the page sends it back with the yes. */
  hash: string;
  /** The name it gets in the bot. */
  as: string;
  files: { path: string; size: number }[];
  /** How many there are: `files` holds only the first ones. */
  count: number;
  runs: ComputerRuns;
  /** What the bot has under that name: the very same, or another one, from where, and the free name to keep both. */
  has: {
    same: boolean;
    origin: "store" | "hand" | "computer";
    /** It is an untouched copy of this very original: copying again brings it up to date. */
    update: boolean;
    both: string;
  } | null;
};
export type ComputerReview = {
  ready: ReviewedSkill[];
  failed: { id: string; name: string; problem: ComputerProblem }[];
  bot: { slug: string; name: string; codex: boolean; never: boolean; heard: boolean };
};

export type CopyOutcome = {
  copied: { hash: string; name: string }[];
  failed: { hash: string; name: string; problem: ComputerProblem | "never" | "taken" | "folder" }[];
};

/** A copy whose original is different now. */
export type OriginalChange = { name: string; copiedAt: string; state: "changed" | "gone" };
