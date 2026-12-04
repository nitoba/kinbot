// fork: the sync script picks Threebot's newest stable tag by version, not by text order.
import assert from "node:assert/strict";
import { test } from "node:test";
import { newestTag } from "./sync-upstream.mts";

test("newestTag orders by version and skips prereleases", () => {
  assert.equal(newestTag(["v0.1.9", "v0.1.29", "v0.1.10", "v0.2.0-rc.1"]), "v0.1.29");
  assert.equal(newestTag(["v1.0.0", "v0.9.99"]), "v1.0.0");
  assert.equal(newestTag([]), undefined);
});
