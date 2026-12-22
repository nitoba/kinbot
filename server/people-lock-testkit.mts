import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { IsolationPlan } from "./isolation.mts";
import { EVERY } from "./people-lock.mts";

/** Whose conversations the wrapper finds on the gateway's list: these, or every one, as where nobody but the owner has an account. */
export function ownersConversations(plan: IsolationPlan, ids: readonly string[] = [EVERY]) {
  mkdirSync(path.dirname(plan.ownerConversations), { recursive: true });
  writeFileSync(plan.ownerConversations, ids.map((id) => `${id}\n`).join(""));
}
