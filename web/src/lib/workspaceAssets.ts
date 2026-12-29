import { assetUrl } from "../store";
import { workspaceEnvironment } from "./workspaceTransport";
import type { LibraryResource } from "./workspaceLinks";
import { workspaceFileKind } from "./workspaceLinks";
import { fetchFolderFiles } from "./rooms";
import { t } from "./i18n";
import { withTicket } from "./pageKey";

// Package 1 adds the optional scope argument. A one-argument local signer remains
// compatible; workspaceEnvironment rejects remote keys without scoped transport.
const signAsset: (resource: Record<string, unknown>, environmentId?: string) => Promise<string> = assetUrl;
export function workspaceAssetUrl(resource: LibraryResource, scopeThreadId: string | null = null): Promise<string> {
  if (resource._tag === "room-file")
    return fetchFolderFiles(resource.roomId, [resource.path]).then(([file]) => {
      if (!file) throw new Error(t("roomFile.gone"));
      return withTicket(file.url)!;
    });
  const owner = resource._tag === "workspace-file" ? resource.threadId : scopeThreadId;
  if (resource._tag === "workspace-file") {
    const kind = workspaceFileKind(resource.path);
    // T3 workspace-file grants cover browser documents and images, not text or
    // audio/video. media-file resolves relative paths in the owning thread.
    // Download disposition permits arbitrary files; fetch can still read text.
    // Only it takes a whole path, of a picture or a video outside the conversation's folder.
    if (["text", "file", "sheet", "doc", "audio", "video"].includes(kind) || resource.path.startsWith("/")) {
      return signAsset(
        {
          ...resource,
          _tag: "media-file",
          ...(["text", "file", "sheet", "doc"].includes(kind) ? { disposition: "attachment" } : {}),
        },
        workspaceEnvironment(owner),
      );
    }
  }
  return signAsset(resource, workspaceEnvironment(owner));
}
