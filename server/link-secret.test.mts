// (#302) Which links are skipped for carrying a secret (shared/link-secret.mts): previews are fetched without a click, so the
// gateway never opens a sign-in, reset, signed or token link a reply names.
import assert from "node:assert/strict";
import { test } from "node:test";
import { LINK_QUERY_MAX, looksSecret } from "../shared/link-secret.mts";

test("a query or fragment whose names or values look like credentials is a secret", () => {
  for (const link of [
    "https://example.com/reset?token=abc",
    "https://example.com/cb?access_token=x",
    "https://example.com/cb?code=4/0AX4",
    "https://example.com/?api_key=1",
    "https://example.com/?apiKey=1",
    "https://example.com/?sig=1&se=2",
    "https://bucket.s3.amazonaws.com/f?X-Amz-Credential=a&X-Amz-Signature=b",
    "https://example.com/?password=hunter2",
    "https://example.com/?sessionid=1",
    "https://example.com/?u=ghp_aB3dE5fG7hJ9kL1mN3pQ5rS7tU9vW1xY3z5A",
    "https://example.com/?k=sk-proj-abc",
    "https://example.com/?t=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig",
    "https://example.com/?id=9f8a7b6c5d4e3f2a1b0c9d8e7f6a5b4c",
    "https://example.com/?9f8a7b6c5d4e3f2a1b0c9d8e7f6a5b4c",
    "https://example.com/#access_token=abc&token_type=bearer",
    `https://example.com/?q=${"a".repeat(LINK_QUERY_MAX + 1)}`,
    `https://example.com/#${"a".repeat(LINK_QUERY_MAX + 1)}`,
  ])
    assert.equal(looksSecret(link), true, link);
});

test("an ordinary link is not", () => {
  for (const link of [
    "https://example.com/",
    "https://example.com/a/b?page=2&sort=new",
    "https://www.google.com/maps/search/?api=1&query=farmacia+botafogo",
    "https://example.com/post#comments",
    "https://example.com/?q=pousada+em+paraty+com+cafe+da+manha",
    "https://pt.wikipedia.org/wiki/Paraty",
    `https://example.com/?q=${"a".repeat(LINK_QUERY_MAX - 2)}`,
    "not a url",
  ])
    assert.equal(looksSecret(link), false, link);
});
