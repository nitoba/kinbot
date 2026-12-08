// fork: the gateway tells every open page when a routine's runs changed (a run finished, a missed one was found), so
// the health dots and Needs you follow without a reload (#58).
import assert from "node:assert/strict";
import { test } from "node:test";
import { startGatewayEvents, stopGatewayEvents } from "../src/store/events.ts";

class FakeSource {
  static last: FakeSource | null = null;
  listeners = new Map<string, (event: unknown) => void>();
  onerror: (() => void) | null = null;
  url: string;
  constructor(url: string) {
    this.url = url;
    FakeSource.last = this;
  }
  addEventListener(name: string, listener: (event: unknown) => void) {
    this.listeners.set(name, listener);
  }
  close() {}
  emit(name: string, data: unknown = {}) {
    this.listeners.get(name)?.({ data: JSON.stringify(data) });
  }
}

test("a routine-health event reaches the page's handler, and only that handler", () => {
  const seen: string[] = [];
  (globalThis as { EventSource?: unknown }).EventSource = FakeSource;
  startGatewayEvents({
    onBots: () => seen.push("bots"),
    onRooms: () => seen.push("rooms"),
    onMachines: () => seen.push("machines"),
    onMcp: () => seen.push("mcp"),
    onReconnect: () => seen.push("reconnect"),
    onRoutineHealth: () => seen.push("routine-health"),
  });
  const source = FakeSource.last!;
  assert.equal(source.url, "/api/events");
  assert.ok(source.listeners.has("routine-health"), "the page listens for it");
  source.emit("routine-health");
  assert.deepEqual(seen, ["routine-health"]);
  stopGatewayEvents();
  delete (globalThis as { EventSource?: unknown }).EventSource;
});

test("a page that doesn't handle it ignores it", () => {
  (globalThis as { EventSource?: unknown }).EventSource = FakeSource;
  startGatewayEvents({ onBots() {}, onRooms() {}, onMachines() {}, onMcp() {}, onReconnect() {} });
  assert.doesNotThrow(() => FakeSource.last!.emit("routine-health"));
  stopGatewayEvents();
  delete (globalThis as { EventSource?: unknown }).EventSource;
});
