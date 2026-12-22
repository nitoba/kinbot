// Helpers the fixture tests share (scripts/fixture.test.mts, fixture-2, fixture-3: one suite split so no file nears the runner's
// per-file limit).
import assert from "node:assert/strict";
import path from "node:path";
import { ruleAbsolute } from "../server/isolation.mts";
import type { T3Client } from "../server/t3rpc.mts";

// Projections, inspection bodies, bundles and RPC results are untyped JSON from the fixture
// servers and the real gateway; the assertions below check their shape.
export type Json = any;

// (#116) a bot's Edit rules keep the Write and Edit tools out of its own and the other bots' `.git` (the gateway runs git there).
// (#101) And the Read tool out of the bots' tool config and history, which hold their bearers.
export const gitDenied = (root: string, slug: string) => [
  `Edit(${ruleAbsolute(path.join(root, "bots", slug, ".git"))}/**)`,
  `Edit(${ruleAbsolute(path.join(root, "bots"))}/*/.git/**)`,
  ...[".mcp.json", ".codex/config.toml", ".pi/mcp.json"].map(
    (name) => `Read(${ruleAbsolute(path.join(root, "bots"))}/*/${name})`,
  ),
  `Read(${ruleAbsolute(path.join(root, "bots"))}/*/.git/**)`,
  // (#116) And a T3 worktree's `.git`, which a bot could rewrite to claim another worktree.
  `Edit(${ruleAbsolute(path.join(root, "home", ".t3", "worktrees"))}/**/.git)`,
  `Edit(${ruleAbsolute(path.join(root, "home", ".t3", "worktrees"))}/**/.git/**)`,
];

export const bounded = <T,>(promise: Promise<T>) =>
  new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Fixture test RPC timed out")), 5000);
    promise.then(resolve, reject).finally(() => clearTimeout(timer));
  });

export function watchThread(rpc: T3Client, threadId: string) {
  let latest: Json;
  const waiting = new Set<() => void>();
  const stream = rpc.stream("orchestration.subscribeThread", { threadId }, (event) => {
    assert.equal(event.kind, "snapshot");
    latest = event.projection;
    for (const check of waiting) check();
  });
  return {
    stream,
    wait(predicate: (projection: Json) => boolean = () => true) {
      return new Promise<Json>((resolve, reject) => {
        const timer = setTimeout(() => {
          waiting.delete(check);
          reject(new Error("Fixture snapshot timed out"));
        }, 5000);
        const check = () => {
          if (latest && predicate(latest)) {
            clearTimeout(timer);
            waiting.delete(check);
            resolve(latest);
          }
        };
        waiting.add(check);
        check();
      });
    },
  };
}
