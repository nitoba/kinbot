// fork: a bot's "Always allow" and "Never allow" rules (issue #62), as a pure model shared by the gateway (which keeps
// them in <appDir>/approval-rules.json and answers T3's approvals with them) and the web app (which draws them).
//
// What T3 can and can't do, read from its bundled contracts (T3 0.1.x): a thread's runtime policy is a mode
// (`approval-required`, `auto`, `auto-accept-edits`, `full-access`) and, for a provider, an approval and a sandbox
// policy. There is no per-tool or per-command rule list, and in `full-access` T3 answers "yes" itself and never
// asks. So a rule is enforced by the gateway, which answers T3's own approval request with the person's rule:
// - "Never allow" declines the request. "Never" wins over every "Always allow" and over every level.
// - "Always allow" accepts a request that matches exactly its scope, and nothing else.
// - T3 asks nothing in Full access, so a bot with a "Never" rule runs at T3's `approval-required` mode instead
//   (`modeUnderRules`) and the gateway answers for the level: Full access accepts what no rule blocks.

export type RuleEffect = "allow" | "never";
export const RULE_EFFECTS = ["allow", "never"] as const;

/** What T3 calls a request that asks for approval (anything but a question or a sign-in refresh). */
export const APPROVAL_KINDS = ["command", "file-change", "file-read", "permission", "mcp-elicitation"] as const;
export type ApprovalKind = (typeof APPROVAL_KINDS)[number];

export type RuleScope =
  /** A command whose words start with `prefix` ("git status" matches `git status -s`, not `git statusx`). */
  | { type: "command"; prefix: string }
  /** A tool by the name T3 shows for it ("Run mcp_t3-code_launch"). */
  | { type: "tool"; name: string }
  /** A connected app (an MCP server or Executor app) by the name T3 shows for it. */
  | { type: "app"; name: string }
  /** Every request of one kind: all file changes, say. */
  | { type: "kind"; kind: ApprovalKind };

export type ApprovalRule = { id: string; effect: RuleEffect; scope: RuleScope; createdAt: string };

/** What a request says about itself, read from T3's `approval_request` turn item. */
export type RequestFacts = { kind: string; command: string | null; tool: string | null; app: string | null };

export const MAX_RULES = 200;
export const MAX_TEXT = 200;

const text = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : null);

/** The facts of an approval item. Only an `approval_request` has any; null for a question or anything else. */
export function factsOf(item: unknown): RequestFacts | null {
  if (!item || typeof item !== "object") return null;
  const entry = item as Record<string, unknown>;
  if (entry.type !== "approval_request") return null;
  const kind = text(entry.requestKind);
  if (!kind) return null;
  return {
    kind,
    command: kind === "command" ? text(entry.prompt) : null,
    tool: kind === "permission" ? (text(entry.title) ?? text(entry.prompt)) : null,
    app: text(entry.appName),
  };
}

/** One line that changes whenever what the request would do changes: the title is wording, not the action. */
export function fingerprint(facts: RequestFacts | null): string {
  return facts ? JSON.stringify([facts.kind, facts.command, facts.tool, facts.app]) : "";
}

// ---- commands ----

/** The parts of a shell line that run on their own: `a && b | c; d` is four commands, and `$(x)` or `` `x` `` runs too. */
export function commandParts(command: string): string[] {
  return command
    .split(/&&|\|\||[;|&\n\r`()]|\$\{?|\{|\}/u)
    .map((part) => part.trim())
    .filter(Boolean);
}

/** A line that is one plain command: nothing chains, pipes, redirects or substitutes another one. */
export function isSimpleCommand(command: string): boolean {
  return !/[;|&<>`$(){}\n\r\\]/u.test(command);
}

const words = (command: string) => command.trim().split(/\s+/u).filter(Boolean);

/** Whether `command` starts with the words of `prefix`, word by word. */
function startsWithWords(command: string, prefix: string): boolean {
  const have = words(command);
  const want = words(prefix);
  return want.length > 0 && want.length <= have.length && want.every((word, index) => have[index] === word);
}

/**
 * Whether a rule's scope covers a request. "Never" looks at every part of a chained line, so `cd x && rm -rf y` is caught
 * by `rm -rf`. "Always allow" covers only one plain command: `git status; rm -rf /` is not `git status`.
 */
export function covers(effect: RuleEffect, scope: RuleScope, facts: RequestFacts): boolean {
  switch (scope.type) {
    case "kind":
      return facts.kind === scope.kind;
    case "app":
      return facts.app !== null && facts.app.toLowerCase() === scope.name.toLowerCase();
    case "tool":
      return facts.tool !== null && facts.tool.toLowerCase() === scope.name.toLowerCase();
    case "command": {
      if (facts.kind !== "command" || !facts.command) return false;
      if (effect === "allow") return isSimpleCommand(facts.command) && startsWithWords(facts.command, scope.prefix);
      return (
        startsWithWords(facts.command, scope.prefix) ||
        commandParts(facts.command).some((part) => startsWithWords(part, scope.prefix))
      );
    }
  }
}

export type RuleDecision =
  | { decision: "decline"; effect: "never"; rule: ApprovalRule }
  | { decision: "accept"; effect: "allow"; rule: ApprovalRule };

/** What the rules say about a request: a "Never" first, else an "Always allow", else nothing (null). */
export function decide(rules: readonly ApprovalRule[], facts: RequestFacts | null): RuleDecision | null {
  if (!facts) return null;
  const never = rules.find((rule) => rule.effect === "never" && covers("never", rule.scope, facts));
  if (never) return { decision: "decline", effect: "never", rule: never };
  const allow = rules.find((rule) => rule.effect === "allow" && covers("allow", rule.scope, facts));
  return allow ? { decision: "accept", effect: "allow", rule: allow } : null;
}

// ---- the words ----

const KIND_WORDS: Record<ApprovalKind, string> = {
  command: "every command",
  "file-change": "every file change",
  "file-read": "every file read",
  permission: "every tool",
  "mcp-elicitation": "every connected app",
};

/** What a scope covers, in plain words: "commands that start with `git status`", "the Gmail app". */
export function describeScope(scope: RuleScope): string {
  switch (scope.type) {
    case "command":
      return `commands that start with \`${scope.prefix}\``;
    case "tool":
      return `the tool ${scope.name}`;
    case "app":
      return `the ${scope.name} app`;
    case "kind":
      return KIND_WORDS[scope.kind];
  }
}

/** The scope a rule made from this request starts with: as narrow as the request lets it be. */
export function suggestScope(facts: RequestFacts | null): RuleScope | null {
  if (!facts) return null;
  if (facts.app) return { type: "app", name: facts.app };
  if (facts.kind === "command" && facts.command) {
    const [first, second] = words(commandParts(facts.command)[0] ?? "");
    if (!first) return null;
    // `git status` rather than `git`: a second word that is a plain word (not a flag, a path or a value) names the action.
    const plainSecond = second && /^[a-z][a-z0-9:_-]*$/u.test(second) ? second : null;
    return { type: "command", prefix: plainSecond ? `${first} ${plainSecond}` : first };
  }
  if (facts.kind === "permission" && facts.tool) return { type: "tool", name: facts.tool };
  return (APPROVAL_KINDS as readonly string[]).includes(facts.kind)
    ? { type: "kind", kind: facts.kind as ApprovalKind }
    : null;
}

// ---- parsing ----

const clean = (value: unknown) => {
  const found = text(value);
  return found && found.length <= MAX_TEXT && !/[\n\r]/u.test(found) ? found.replace(/\s+/gu, " ") : null;
};

export function parseScope(input: unknown): RuleScope | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const scope = input as Record<string, unknown>;
  switch (scope.type) {
    case "command": {
      const prefix = clean(scope.prefix);
      return prefix ? { type: "command", prefix } : null;
    }
    case "tool": {
      const name = clean(scope.name);
      return name ? { type: "tool", name } : null;
    }
    case "app": {
      const name = clean(scope.name);
      return name ? { type: "app", name } : null;
    }
    case "kind":
      return typeof scope.kind === "string" && (APPROVAL_KINDS as readonly string[]).includes(scope.kind)
        ? { type: "kind", kind: scope.kind as ApprovalKind }
        : null;
    default:
      return null;
  }
}

export const sameScope = (a: RuleScope, b: RuleScope) => JSON.stringify(a) === JSON.stringify(b);

export function parseEffect(value: unknown): RuleEffect | null {
  return value === "allow" || value === "never" ? value : null;
}

/** A stored rule, or null when it is not exactly a rule: a damaged entry is dropped, never guessed at. */
export function parseRule(input: unknown): ApprovalRule | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const { id, effect, scope, createdAt } = input as Record<string, unknown>;
  const parsedEffect = parseEffect(effect);
  const parsedScope = parseScope(scope);
  if (typeof id !== "string" || !id || id.length > 80 || !parsedEffect || !parsedScope) return null;
  if (typeof createdAt !== "string" || Number.isNaN(Date.parse(createdAt))) return null;
  return { id, effect: parsedEffect, scope: parsedScope, createdAt };
}

export function parseRules(input: unknown): ApprovalRule[] {
  if (!Array.isArray(input)) return [];
  const seen = new Set<string>();
  const rules: ApprovalRule[] = [];
  for (const entry of input) {
    const rule = parseRule(entry);
    if (!rule || seen.has(rule.id)) continue;
    seen.add(rule.id);
    rules.push(rule);
  }
  return rules.slice(0, MAX_RULES);
}

// ---- what a rule does to a bot's mode ----

export const hasNever = (rules: readonly ApprovalRule[] | null | undefined) =>
  !!rules?.some((rule) => rule.effect === "never");

/**
 * The T3 runtime mode a bot runs at. A "Never" rule can only be enforced on what T3 asks about, and T3 asks nothing in
 * Full access (and little in Auto-review, where its reviewer lets safe actions through unseen), so a bot with one runs at
 * `approval-required`: T3 asks, and the gateway answers by the rules and the bot's level. Without a "Never" rule the
 * level's own mode stands.
 */
export function modeUnderRules(mode: string, rules: readonly ApprovalRule[] | null | undefined): string {
  return hasNever(rules) && (mode === "full-access" || mode === "auto" || mode === "auto-accept-edits")
    ? "approval-required"
    : mode;
}

/** What a request no rule covers gets while a bot runs under "Never" rules: Full access says yes, the other levels ask the person. */
export function unmatchedAnswer(level: string, rules: readonly ApprovalRule[]): "accept" | null {
  return level === "full-access" && hasNever(rules) ? "accept" : null;
}
