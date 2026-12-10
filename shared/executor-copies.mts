/** (#174) The old copies of Executor's token Kinbot found, for Settings › Connectors. Never the token itself. */
export type ExecutorCopies = {
  found: boolean;
  /** One of them is the token Kinbot uses now: revoking it alone would cut the bots off, so it is replaced first. */
  inUse: boolean;
  /** The bots whose Git history has one. */
  bots: string[];
  /** How many old worktrees have one. */
  worktrees: number;
  /** `.env` has one that isn't the token in use. */
  env: boolean;
};
