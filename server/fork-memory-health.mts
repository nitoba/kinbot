// fork: the Health row for memory search (issue #112): whether it runs, which ai-memory, how big the store is. It only reads
// what the gateway's store already knows. When memory search can't run, the bots keep their Markdown memory, and the row says so.
import { formatBytes } from "../shared/fork-health.mts";
import type { HealthCheck } from "../shared/fork-health.mts";
import type { MemorySearchStatus } from "../shared/fork-memory.mts";

export const MEMORY_SEARCH_CHECK = "memory-search";

const base = { id: MEMORY_SEARCH_CHECK, group: "data", title: "Memory search" } as const;

export function memorySearchCheck(status: MemorySearchStatus): HealthCheck {
  switch (status.state) {
    case "ready": {
      const pages =
        status.pages === undefined
          ? ""
          : `${status.pages.toLocaleString("en-US")} ${status.pages === 1 ? "page" : "pages"}`;
      const size = status.bytes === undefined ? "" : formatBytes(status.bytes);
      const detail = [
        status.version ? `ai-memory ${status.version}` : "",
        pages,
        size ? `${size} on disk` : "",
        status.rss ? `${formatBytes(status.rss)} of memory in use` : "",
        status.imported ? "every bot's files copied" : "copying the bots' files",
        status.skippedLines ? `${status.skippedLines} lines left out of the copy` : "",
      ].filter(Boolean);
      return {
        ...base,
        state: "ok",
        message: status.imported
          ? `Bots can search what they remember${size ? ` · ${size}` : ""}.`
          : "Memory search is running and is copying your bots' memory files.",
        detail: detail.join(" · "),
      };
    }
    case "installing":
    case "starting":
      return { ...base, state: "optional", message: status.message };
    case "off":
      return { ...base, state: "optional", message: status.message };
    case "not-installed":
      return {
        ...base,
        state: "warn",
        message: status.message,
        guide: [
          "Connect this computer to the internet, then run: kinbot memory install",
          "Restart Kinbot (kinbot service restart). Nothing is lost meanwhile: the memory files are still what your bots read.",
        ],
        action: { id: "guide", label: "How to install it" },
      };
    default:
      return {
        ...base,
        state: "warn",
        message: status.message,
        action: { id: "recheck", label: "Check again" },
      };
  }
}
