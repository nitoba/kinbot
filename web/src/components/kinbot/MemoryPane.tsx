// Details › Memory (issue #66): the same view as the page, in the panel's width, with a way to open the page, and the files, topic
// notes, search and cleanup this tab always had, one disclosure down.
import { ChevronDownIcon, Maximize2Icon } from "../../icons";
import { useState } from "react";
import type { Bot } from "../../lib/types";
import { openMemory, setDetailsOpen } from "../../store";
import { MemoryTab } from "../Memory";
import { Pill } from "../ui";
import { MemoryView } from "./MemoryView";
import { t } from "../../lib/i18n";

export function MemoryPane({ bot }: { bot: Bot }) {
  const [files, setFiles] = useState(false);
  return (
    <div className="kin-mr-pane">
      <MemoryView bot={bot} />
      <div className="mt-4 flex flex-wrap items-center gap-2">
        <Pill
          variant="soft"
          className="h-9 gap-1.5 px-3.5 text-[13px]"
          onClick={() => {
            setDetailsOpen(false);
            openMemory(bot.slug);
          }}
        >
          <Maximize2Icon size={13} aria-hidden="true" /> {t("memPane.openFull")}
        </Pill>
        <button
          type="button"
          aria-expanded={files}
          onClick={() => setFiles((value) => !value)}
          className="inline-flex min-h-10 items-center gap-1 px-2 text-[13px] text-muted hover:text-fg"
        >
          {t("memPane.filesNotes")}{" "}
          <ChevronDownIcon size={14} aria-hidden="true" className={files ? "rotate-180" : undefined} />
        </button>
      </div>
      {files && (
        <div className="mt-3">
          <MemoryTab bot={bot} />
        </div>
      )}
    </div>
  );
}
