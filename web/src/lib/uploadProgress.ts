// Fetch can't report how much of a request body has gone out, XMLHttpRequest can. Only an upload
// somebody is watching (a camera photo, a shared file) pays for it; every other upload stays a fetch.
import { keyHeaders } from "./pageKey.ts";
import { t } from "./i18n.ts";

/** POST `body` and report the fraction sent (0..1). Rejects with the status the way the fetch path does. */
export function postWithProgress(
  url: string,
  body: Blob,
  headers: Record<string, string>,
  onProgress: (fraction: number) => void,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open("POST", url);
    for (const [name, value] of Object.entries({ ...headers, ...keyHeaders(url) }))
      request.setRequestHeader(name, value);
    request.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) onProgress(Math.min(1, event.loaded / event.total));
    };
    request.onload = () => {
      if (request.status >= 200 && request.status < 300) {
        onProgress(1);
        resolve();
      } else reject(new Error(t("wd.uploadFailedCode", { status: request.status })));
    };
    request.onerror = () => reject(new Error(t("wd.uploadFailed")));
    request.onabort = () => reject(new Error(t("wd.uploadFailed")));
    request.send(body);
  });
}
