// (#300) Connecting the app a bot asked for, from its card in the chat, with Executor's own steps (the same ones the Connect
// apps dialog takes): find the app among the person's, or add it from the catalog; start its sign-in in a window opened in
// the tap itself; then watch until Executor says it's connected. An app with more than one thing to sign in to, or no
// Executor yet, goes to the Connect apps dialog instead, and the card still notices when the app is connected there.
// The safe default is Kinbot's: a bot asks before anything an app does that sends or changes (its approval, "ask").
import { sameApp } from "../../../../shared/app-connect.mts";
import { executorApi, executorConnectionConfirmed, type ExecutorApp, type ExecutorConnection } from "../executor";
import { connectorBotsApi } from "./connectorsAdd";

export type ConnectStart =
  | { kind: "connected"; app: ExecutorApp }
  | { kind: "window"; app: ExecutorApp; connection: ExecutorConnection }
  /** Executor isn't set up, the app isn't in its catalog, or it needs choices: the dialog does it. */
  | { kind: "dialog" };

const works = (app: ExecutorApp) => app.status === "connected" || app.status === "ready";

export async function startConnect(name: string): Promise<ConnectStart> {
  const status = await executorApi.status();
  if (!status.configured || !status.hasToken) return { kind: "dialog" };
  let app = status.connections.find((candidate) => sameApp(name, candidate.name, candidate.slug));
  if (app && works(app)) return { kind: "connected", app };
  if (!app) {
    const entry = (await executorApi.catalog(name)).find((candidate) => sameApp(name, candidate.name, candidate.id));
    if (!entry) return { kind: "dialog" };
    app = await executorApi.install(entry);
    if (works(app)) return { kind: "connected", app };
  }
  const open = app.requirements.filter(
    (requirement) => !requirement.accounts.some((account) => account.linked && account.signIn === "saved"),
  );
  if (open.length !== 1) return { kind: "dialog" };
  const connection = await executorApi.connect(app.id, open[0]!);
  return { kind: "window", app, connection };
}

/** Whether the sign-in started from the card finished; "failed" when Executor ended it without the app connected. */
export async function checkConnection(connection: ExecutorConnection): Promise<"waiting" | "connected" | "failed"> {
  const next = await executorApi.connection(connection);
  if (next.status === "pending") return "waiting";
  const app = await executorApi.app(next.appId);
  return executorConnectionConfirmed(next, app) || works(app) ? "connected" : "failed";
}

/** Whether the app is connected now, wherever that was done (the dialog, Settings, another device). */
export async function appConnected(name: string): Promise<boolean> {
  const status = await executorApi.status();
  return status.connections.some((app) => sameApp(name, app.name, app.slug) && works(app));
}

/**
 * The person connected an app in this bot's chat, for this request: if the bot was left out of Executor's apps, it gets them
 * now (that tap is the person's yes). When the gateway can't read its list, nothing is changed.
 */
export async function letBotUseApps(slug: string): Promise<void> {
  const choice = await connectorBotsApi.get();
  if (choice.denied || !choice.executor.except.includes(slug)) return;
  await connectorBotsApi.setExecutorExcept(choice.executor.except.filter((other) => other !== slug));
}
