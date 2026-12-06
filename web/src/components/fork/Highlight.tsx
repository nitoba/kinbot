// fork: text with the words of a search lit up, the way the All chats page and ⌘K show a match (docs/design: amber
// `Mark`, 3 px radius). The matching is chatSearch's, so it ignores case and accents.
import { highlight } from "../../lib/fork/chatSearch";

export function Highlight({ text, query }: { text: string; query: string | null }) {
  if (!query) return <>{text}</>;
  return (
    <>
      {highlight(text, query).map((part, index) =>
        part.match ? (
          <mark key={index} className="kin-mark">
            {part.text}
          </mark>
        ) : (
          part.text
        ),
      )}
    </>
  );
}
