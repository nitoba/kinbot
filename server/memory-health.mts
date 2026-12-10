// The Health row for memory search (issue #112): whether it runs, which ai-memory, how big the store is. It only reads
// what the gateway's store already knows. When memory search can't run, the bots keep their Markdown memory, and the row says so.
import { formatBytes } from "../shared/health.mts";
import { ownerLocale, tr } from "./owner-language.mts";
import type { HealthCheck } from "../shared/health.mts";
import type { MemorySearchStatus } from "../shared/memory.mts";

export const MEMORY_SEARCH_CHECK = "memory-search";

const baseOf = () => ({ id: MEMORY_SEARCH_CHECK, group: "data", title: tr("healthPage.memorySearch") }) as const;

export function memorySearchCheck(status: MemorySearchStatus): HealthCheck {
  const base = baseOf();
  const bytes = (n: number) => formatBytes(n, ownerLocale());
  switch (status.state) {
    case "ready": {
      const pages =
        status.pages === undefined
          ? ""
          : tr("hd.msPages", { count: status.pages });
      const size = status.bytes === undefined ? "" : bytes(status.bytes);
      const detail = [
        status.version ? `ai-memory ${status.version}` : "",
        pages,
        size ? tr("hd.msOnDisk", { size }) : "",
        status.rss ? tr("hd.msMemory", { size: bytes(status.rss) }) : "",
        status.imported ? tr("hd.msImported") : tr("hd.msImporting"),
        status.skippedLines ? tr("hd.msSkipped", { count: status.skippedLines }) : "",
      ].filter(Boolean);
      return {
        ...base,
        state: "ok",
        message: status.imported
          ? tr("hd.msBase", { size: size ? ` · ${size}` : "" })
          : tr("hd.msCopying"),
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
          tr("hd.msInstall", { command: "kinbot memory install" }),
          tr("hd.msRestart", { command: "kinbot service restart" }),
        ],
        action: { id: "guide", label: tr("hd.msHow") },
      };
    default:
      return {
        ...base,
        state: "warn",
        message: status.message,
        action: { id: "recheck", label: tr("words.checkAgain") },
      };
  }
}
