// fork: "Add an MCP server" (issue #82, part 2; `add-import`, `add-popular`, `add-paste-json` in docs/design/connectors): four ways in, one
// dialog. Import finds what other AI apps already hold, Popular is a short gallery, Paste JSON reads a README's snippet, and By hand
// is the editor that was always there. Each of the first three ends in the same check, in plain words, and the same choice of bots.
import { useState } from "react";
import type { BotsChoice, Target } from "../../lib/fork/connectorsAdd";
import { Modal } from "../ui";
import { ImportPanel } from "./AddImport";
import { PastePanel } from "./AddPaste";
import { PopularPanel } from "./AddPopular";
import { Segmented } from "./Segmented";

export type AddTab = "import" | "popular" | "paste" | "hand";
const TABS = [
  { id: "import", label: "Import" },
  { id: "popular", label: "Popular" },
  { id: "paste", label: "Paste JSON" },
  { id: "hand", label: "By hand" },
] as const;

export function AddMcpDialog({
  names,
  targets,
  environmentId,
  initial = "import",
  onClose,
  onAdded,
  onByHand,
}: {
  /** The servers that exist now. */
  names: readonly string[];
  targets: readonly Target[];
  environmentId?: string;
  initial?: AddTab;
  onClose: () => void;
  onAdded: (names: string[]) => void;
  /** The editor, for the way that has no shortcut. */
  onByHand: () => void;
}) {
  const [tab, setTab] = useState<AddTab>(initial === "hand" ? "import" : initial);
  const taken = new Set(names);
  const panel = { taken, targets, environmentId, onClose, onAdded };
  const pick = (next: AddTab) => (next === "hand" ? onByHand() : setTab(next));
  return (
    <Modal onClose={onClose} title="Add an MCP server" className="w-[min(640px,96vw)]">
      <div data-add-dialog className="dialog-body flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4 sm:p-5">
        <Segmented label="How to add it" items={TABS} value={tab} onChange={pick} />
        <div key={tab} className="kin-swap min-h-0">
          {tab === "import" && <ImportPanel {...panel} />}
          {tab === "popular" && <PopularPanel {...panel} />}
          {tab === "paste" && <PastePanel {...panel} />}
        </div>
      </div>
    </Modal>
  );
}

export type { BotsChoice };
