// How many things the bot remembers about the user, for the chat column's footer. The gateway has no count of its
// own: a memory file is plain Markdown and a fact is a list item (`countFacts`), the same number the Knowledge dialog
// shows. null until the file is read, and when it can't be (offline): the footer then says nothing rather than guess.
import { useEffect, useState } from "react";
import { memoryApi } from "../memory";
import { countFacts } from "./knowledge";
import { t } from "../i18n.ts";

export const memoryFooter = (count: number) => t("memCount.line", { count });

export function useMemoryCount(slug: string): number | null {
  const [count, setCount] = useState<{ slug: string; value: number } | null>(null);
  useEffect(() => {
    let live = true;
    void memoryApi
      .get(slug)
      .then((files) => {
        if (live) setCount({ slug, value: countFacts(files.bot.text) + (files.own ?? 0) });
      })
      .catch(() => {
        if (live) setCount(null);
      });
    return () => {
      live = false;
    };
  }, [slug]);
  return count?.slug === slug ? count.value : null;
}
