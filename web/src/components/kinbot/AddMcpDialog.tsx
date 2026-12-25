// "Add an MCP server" (issue #82, part 2; `add-import`, `add-popular`, `add-paste-json` in docs/design/connectors): four ways in, one
// dialog. Import finds what other AI apps already hold, Popular is a short gallery, Paste JSON reads a README's snippet, and By hand
// is the editor that was always there. Each of the first three ends in the same check, in plain words, and the same choice of bots.
import { useState } from "react";
import { t } from "../../lib/i18n";
import type { BotsChoice, Target } from "../../lib/kinbot/connectorsAdd";
import { Modal } from "../ui";
import { ImportPanel } from "./AddImport";
import { PastePanel } from "./AddPaste";
import { PopularPanel } from "./AddPopular";
import { Segmented } from "./Segmented";

export type AddTab = "import" | "popular" | "paste" | "hand";
const tabs = () =>
  [
    { id: "import", label: t("connectors.add.tab.import") },
    { id: "popular", label: t("connectors.add.tab.popular") },
    { id: "paste", label: t("connectors.add.tab.paste") },
    { id: "hand", label: t("connectors.add.tab.hand") },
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
    <Modal
      onClose={onClose}
      title={t("connectors.add.title")}
      className="kin-cx-dialog w-[min(640px,calc(var(--screen-w)*0.96))]"
    >
      <div data-add-dialog className="dialog-body flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4 sm:p-5">
        <Segmented label={t("connectors.add.how")} items={tabs()} value={tab} onChange={pick} />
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
