// (#112) The Memory tab's search. It looks through what the bot remembers (its memory file, its work log and topic
// notes) and what every bot shares, and opens a result in place. Read-only: editing stays in the files below it. The gateway
// does the looking and the plumbing is invisible: words in, snippets out, nothing about how.
import { SearchIcon, XIcon } from "../../icons";
import { useEffect, useRef, useState } from "react";
import { MEMORY_QUERY_MAX, memoryPageLabel } from "../../../../shared/memory.mts";
import {
  memorySearchApi,
  unavailableNote,
  type MemoryHit,
  type MemoryHitScope,
  type MemorySearchResult,
  type MemorySearchScope,
  type MemorySearchStatus,
} from "../../lib/kinbot/memorySearch";
import type { Bot } from "../../lib/types";
import { Pill } from "../ui";
import { RichMarkdown } from "../RichMarkdown";
import { ShimmerText, Skeleton } from "./Shimmer";
import { t } from "../../lib/i18n";

const DEBOUNCE_MS = 250;

type Answer = { key: string; result?: MemorySearchResult; error?: string };

/** Keyed by the bot in the Memory tab: another bot is another search, so nothing is carried over. */
export function MemorySearch({ bot }: { bot: Pick<Bot, "slug" | "name"> }) {
  const [query, setQuery] = useState("");
  const [scope, setScope] = useState<MemorySearchScope>("all");
  const [status, setStatus] = useState<MemorySearchStatus | null>(null);
  const [answer, setAnswer] = useState<Answer | null>(null);
  const text = query.trim();
  const key = `${scope}\0${text}`;
  const slug = bot.slug;

  useEffect(() => {
    let live = true;
    memorySearchApi.status().then(
      (next) => live && setStatus(next),
      () => live && setStatus(null),
    );
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    if (!text) return;
    const asked = `${scope}\0${text}`;
    // A reply for a question that was changed meanwhile is dropped: the cleanup runs first.
    let live = true;
    const timer = setTimeout(() => {
      memorySearchApi.search(slug, text, scope).then(
        (result) => {
          if (!live) return;
          setAnswer({ key: asked, result });
          setStatus(result.status);
        },
        (cause) =>
          live && setAnswer({ key: asked, error: cause instanceof Error ? cause.message : t("memSearch.noAnswer") }),
      );
    }, DEBOUNCE_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [text, scope, slug]);

  // What is shown follows what is typed: an answer to an older question stays (dimmed) until the new one arrives.
  const searching = Boolean(text) && answer?.key !== key;
  const result = text ? (answer?.result ?? null) : null;
  const error = text ? (answer?.error ?? "") : "";
  const note = unavailableNote(result?.available === false ? result.status : status);
  const blocked = note !== null && !note.live;

  return (
    <section aria-label={t("memSearch.search")} className="kin-mem-search mb-5">
      <div className="mb-1.5 flex items-center gap-2 px-1">
        <h3 className="min-w-0 flex-1 text-[12.5px] text-muted">{t("memSearch.searchWhat", { name: bot.name })}</h3>
      </div>
      <label className="kin-mem-field flex h-10 items-center gap-2 rounded-xl border border-line bg-card px-3">
        <SearchIcon
          size={15}
          aria-hidden="true"
          className="kin-mem-glass shrink-0 text-text-placeholder"
          data-busy={searching || undefined}
        />
        <input
          type="search"
          aria-label={t("memSearch.searchOf", { name: bot.name })}
          placeholder={t("memSearch.example")}
          value={query}
          maxLength={MEMORY_QUERY_MAX}
          disabled={blocked}
          onChange={(event) => setQuery(event.target.value)}
          className="min-w-0 flex-1 bg-transparent text-[13.5px] outline-none placeholder:text-text-placeholder disabled:cursor-default [&::-webkit-search-cancel-button]:hidden"
        />
        {query && (
          <button
            type="button"
            aria-label={t("words.clearSearch")}
            className="kin-mem-clear -mr-1.5 kf-hit grid size-8 shrink-0 place-items-center rounded-full text-muted hover:bg-hover focus-visible:outline-2"
            onClick={() => setQuery("")}
          >
            <XIcon size={14} aria-hidden="true" />
          </button>
        )}
      </label>
      <div
        role="radiogroup"
        aria-label={t("memSearch.where")}
        className="mt-2 flex flex-wrap items-center gap-1.5 px-0.5"
      >
        {(
          [
            ["all", t("words.everything")],
            ["bot", bot.name],
            ["shared", t("words.shared")],
          ] as const
        ).map(([value, label]) => (
          <Pill
            key={value}
            role="radio"
            aria-checked={scope === value}
            variant={scope === value ? "primary" : "soft"}
            className="h-8 max-w-[10rem] truncate text-[12.5px]"
            disabled={blocked}
            onClick={() => setScope(value)}
          >
            {label}
          </Pill>
        ))}
      </div>

      <div className="mt-3" aria-live="polite">
        {note && (
          <p role="status" className="px-1 text-[12.5px] leading-relaxed text-muted">
            {note.live ? <ShimmerText>{note.text}</ShimmerText> : note.text}
          </p>
        )}
        {!note && !text && (
          <p className="px-1 text-[12.5px] leading-relaxed text-muted">{t("memSearch.looks", { name: bot.name })}</p>
        )}
        {error && (
          <p role="alert" className="px-1 text-[12.5px] text-danger">
            {t("memSearch.failed", { error })}
          </p>
        )}
        {!note && text && searching && !result && <SearchingRows />}
        {!note && text && result?.available && (
          <Results key={result.query} slug={slug} result={result} stale={searching} />
        )}
      </div>
    </section>
  );
}

function SearchingRows() {
  return (
    <div role="status" className="shimmer-container rounded-xl border border-line bg-card px-3.5 py-3">
      <ShimmerText className="text-[12.5px]">{t("words.searching")}</ShimmerText>
      <div className="mt-2.5 grid gap-2.5">
        <Skeleton width="38%" height={9} />
        <Skeleton width="92%" height={9} />
        <Skeleton width="66%" height={9} />
      </div>
    </div>
  );
}

function Results({ slug, result, stale }: { slug: string; result: MemorySearchResult; stale: boolean }) {
  if (!result.hits.length)
    return (
      <p role="status" className="kin-mem-hit px-1 text-[13px] text-muted">
        {t("memSearch.nothing", { query: result.query })}
      </p>
    );
  return (
    <div data-stale={stale || undefined} className="kin-mem-results">
      <p className="mb-1.5 px-1 text-[12px] text-muted">{t("memSearch.matches", { count: result.hits.length })}</p>
      <ul className="divide-y divide-line rounded-xl border border-line bg-card px-3.5">
        {result.hits.map((hit, index) => (
          <Hit key={`${hit.scope}:${hit.path}`} slug={slug} hit={hit} index={index} />
        ))}
      </ul>
    </div>
  );
}

function Hit({ slug, hit, index }: { slug: string; hit: MemoryHit; index: number }) {
  const [body, setBody] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const details = useRef<HTMLDetailsElement>(null);
  const load = async () => {
    setLoading(true);
    setError("");
    try {
      const page = await memorySearchApi.page(slug, hit.scope as MemoryHitScope, hit.path);
      // A reply that lands after the result was closed is dropped, so opening it again reads it fresh.
      if (details.current?.open) setBody(page.body);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("memSearch.openFailed"));
    } finally {
      setLoading(false);
    }
  };
  return (
    <li className="kin-mem-hit" style={{ ["--kin-line-delay" as string]: `${Math.min(index, 8) * 30}ms` }}>
      <details
        ref={details}
        className="kin-disclosure py-2 text-[13px]"
        onToggle={(event) => {
          if (!event.currentTarget.open) {
            // Closing drops what was read and what went wrong, so opening it again reads it fresh.
            setBody(null);
            setError("");
          } else if (body === null && !loading && !error) void load();
        }}
      >
        <summary className="min-h-11 break-words focus-visible:outline-2 focus-visible:outline-offset-2">
          <span className="flex min-w-0 flex-1 flex-col gap-0.5 py-1">
            <span className="text-[11.5px] text-muted">{memoryPageLabel(hit.scope, hit.path)}</span>
            <span className="line-clamp-2 text-[13.5px] leading-[20px]">
              {hit.snippet.map((part, at) =>
                part.hit ? (
                  <mark key={at} className="kin-mark">
                    {part.text}
                  </mark>
                ) : (
                  <span key={at}>{part.text}</span>
                ),
              )}
            </span>
          </span>
        </summary>
        {loading && (
          <p role="status" className="mt-2">
            <ShimmerText>{t("words.opening")}</ShimmerText>
          </p>
        )}
        {error && (
          <p role="alert" className="mt-2 text-danger">
            {t("memSearch.openFailedError", { error })}{" "}
            <button
              className="inline-flex min-h-11 items-center px-2 underline focus-visible:outline-2"
              onClick={() => void load()}
            >
              {t("words.retry")}
            </button>
          </p>
        )}
        {body !== null && (
          <div className="md mt-2 break-words text-[13.5px] leading-[21px]">
            <RichMarkdown>{body}</RichMarkdown>
          </div>
        )}
      </details>
    </li>
  );
}
