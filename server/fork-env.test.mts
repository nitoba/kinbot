import assert from "node:assert/strict";
import test from "node:test";
import { parseEnv } from "./fork-env.mts";

test(".env values drop a trailing comment and their quotes, as install.sh reads them", () => {
  const env = parseEnv(
    [
      'T3_URL="http://127.0.0.1:3999"  # T3 on another port',
      "PORT=3781 # mine",
      "T3_TOKEN_FILE='/home/ana/tok/custom'",
      "HOST=127.0.0.1",
      "SECRET=abc#def",
      "# a comment line",
      "",
    ].join("\n"),
  );
  assert.equal(env.T3_URL, "http://127.0.0.1:3999");
  assert.equal(env.PORT, "3781");
  assert.equal(env.T3_TOKEN_FILE, "/home/ana/tok/custom");
  assert.equal(env.HOST, "127.0.0.1");
  assert.equal(env.SECRET, "abc#def", "a # inside a value, with no space before it, is part of the value");
});
