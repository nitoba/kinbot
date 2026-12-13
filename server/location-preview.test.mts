// (#303) A location answer's coordinates go with that message only: the chat list's preview, which the gateway caches and the
// page keeps in localStorage, says what happened and never where.
import assert from "node:assert/strict";
import { test } from "node:test";
import { locationAnswerMessageId } from "../shared/location-answer.mts";
import { latestPreview, type TurnItem } from "./thread-meta.mts";

const answer = (choice: "precise" | "approximate" | "no", text: string): TurnItem => ({
  ordinal: 1,
  type: "user_message",
  startedAt: "2026-12-13T10:00:00.000Z",
  messageId: locationAnswerMessageId("item-3", choice),
  text,
  createdBy: "user",
  creationSource: "web",
});

test("the preview of a location answer carries no coordinates", () => {
  const sent = latestPreview({
    turnItems: [answer("precise", "My location, for this request only (don't save it): -22.95123, -43.18457.")],
  });
  assert.equal(sent?.text, "Location sent");
  assert.doesNotMatch(JSON.stringify(sent), /-22\.9|-43\.1/);
  const no = latestPreview({ turnItems: [answer("no", "I'd rather not share my location.")] });
  assert.equal(no?.text, "You chose not to send it");
});
