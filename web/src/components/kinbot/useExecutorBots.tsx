// Which bots get Executor's apps: the gateway keeps the ones that don't (a bot made later gets them). Executor can't narrow
// one app to some bots with a personal token, so the choice is for Executor as a whole: the Connectors page and an app's
// page in the Connect apps dialog show the same faces and open the same choice.
import { useCallback, useEffect, useMemo, useState } from "react";
import { t } from "../../lib/i18n";
import { botsLabel } from "../../lib/kinbot/connectors";
import {
  connectorBotsApi,
  executorBots,
  executorExcept,
  type BotsChoice,
  type ConnectorBots,
} from "../../lib/kinbot/connectorsAdd";
import { toast, useApp } from "../../store";
import { ChooseBotsDialog } from "./BotChoice";

export function useExecutorBots(active: boolean) {
  const bots = useApp((state) => state.bots);
  const visible = useMemo(() => Object.values(bots).filter((bot) => !bot.hidden), [bots]);
  const [except, setExcept] = useState<string[]>([]);
  // The gateway can't read its own list (the file isn't a private file of yours): no bot gets Executor until a choice is saved.
  const [denied, setDenied] = useState(false);
  const [choosing, setChoosing] = useState(false);
  // Until the gateway says which bots don't get it, nothing guesses, and nothing can be saved over it.
  const [known, setKnown] = useState(false);
  const show = useCallback((value: ConnectorBots) => {
    setExcept(value.executor.except);
    setDenied(value.denied);
    setKnown(true);
  }, []);
  useEffect(() => {
    if (!active) return;
    const request = new AbortController();
    connectorBotsApi.get(request.signal).then(show, () => {});
    return () => request.abort();
  }, [active, show]);
  const getting = useMemo(() => (denied ? [] : executorBots(visible, except)), [visible, except, denied]);
  const label = known ? botsLabel(getting, visible.length) : "";
  const targets = useMemo(() => visible.map((bot) => ({ bot, projectId: bot.slug })), [visible]);
  /** Opens the choice on what the gateway holds now, never on what was read a while ago. */
  const choose = () =>
    void connectorBotsApi.get().then(
      (value) => {
        show(value);
        setChoosing(true);
      },
      () => toast(t("connectors.choice.failed.text")),
    );
  const save = async (choice: BotsChoice) => {
    const shown = visible.map((bot) => bot.slug);
    const unshown = Object.values(bots).flatMap((bot) => (bot.hidden ? [bot.slug] : []));
    const next = await connectorBotsApi.setExecutorExcept(executorExcept(choice, shown, { except, denied, unshown }));
    setExcept(next.executor.except);
    setDenied(false);
  };
  const dialog = choosing ? (
    <ChooseBotsDialog
      title={t("connectors.executor.chooseTitle")}
      targets={targets}
      initial={
        getting.length === visible.length ? { mode: "all" } : { mode: "some", slugs: getting.map((bot) => bot.slug) }
      }
      note={t("connectors.executor.chooseNote")}
      newBots={false}
      onSave={save}
      onClose={() => setChoosing(false)}
    />
  ) : null;
  return { getting, label, known, denied, choose, dialog };
}
