// The files of the conversation a message is in: what a link or a picture in it names, and the address to show it by.
import { createContext, useContext, useEffect, useState } from "react";
import { fetchFolderFiles } from "./rooms";
import { workspaceAssetUrl } from "./workspaceAssets";
import type { LibraryResource } from "./workspaceLinks";

export const WorkspaceFileContext = createContext<{
  workspaceRoot: string;
  threadId: string | null;
  fromPath?: string;
  openFile: (path: string) => void;
  /** The room whose bots work in a project folder together: a file they name may be there and not in the bot's own. */
  folderOf?: string;
} | null>(null);

/** The file a path stands for in this conversation: null while the room's folder is asked, and for no path. */
export function useWorkspaceFile(path: string | null | undefined): LibraryResource | null {
  const workspace = useContext(WorkspaceFileContext);
  const threadId = workspace?.threadId ?? null;
  const folderOf = workspace?.folderOf;
  const [found, setFound] = useState<{ asked: string; path: string | null } | null>(null);
  const asked = folderOf && path ? `${folderOf}:${path}` : null;
  useEffect(() => {
    if (!asked || !folderOf || !path) return;
    let live = true;
    const say = (there: string | null) => live && setFound({ asked, path: there });
    fetchFolderFiles(folderOf, [path]).then(
      (files) => say(files[0]?.path ?? null),
      () => say(null),
    );
    return () => {
      live = false;
    };
  }, [asked, folderOf, path]);
  if (!path) return null;
  if (asked && found?.asked !== asked) return null;
  if (folderOf && found?.path) return { _tag: "room-file", roomId: folderOf, path: found.path };
  return threadId ? { _tag: "workspace-file", threadId, path } : null;
}

/** The signed address of a file of the conversation, for playing it and asking its size. */
export function useFileAddress(path: string | null | undefined) {
  const resource = useWorkspaceFile(path);
  const [attempt, setAttempt] = useState(0);
  /** The file and the try: an answer to another one is none. */
  const asked = resource && JSON.stringify([attempt, resource]);
  const [state, setState] = useState<{ asked: string; url: string | null } | null>(null);
  useEffect(() => {
    if (!asked) return;
    let live = true;
    const [, file] = JSON.parse(asked) as [number, LibraryResource];
    const answer = (url: string | null) => live && setState({ asked, url });
    Promise.resolve()
      .then(() => workspaceAssetUrl(file))
      .then(answer, () => answer(null));
    return () => {
      live = false;
    };
  }, [asked]);
  const mine = state?.asked === asked ? state : null;
  return {
    url: mine?.url ?? null,
    /** Nobody gives an address for it: it is gone, or was never there. */
    failed: !!mine && !mine.url,
    fail: () => asked && setState({ asked, url: null }),
    retry: () => setAttempt((count) => count + 1),
  };
}
