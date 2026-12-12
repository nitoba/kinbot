// A connected app that refused for having been asked too much (#291): "Google paused Gmail for today" instead of
// `403 dailyLimitExceeded`. Only the errors of the apps listed here are recognised; anything else stays as the app wrote it.

export type AppQuota = {
  /** Who paused it ("Google") and what ("Gmail"). */
  vendor: string;
  app: string;
  /** It comes back tomorrow (a daily quota) rather than in a while (a rate limit). */
  daily: boolean;
  /** When it is back, epoch ms, when the error or the vendor's rule says so. */
  until: number | null;
};

/** Google's daily quotas start again at midnight Pacific time. */
const GOOGLE_RESET_ZONE = "America/Los_Angeles";

/** The next midnight in `timeZone` after `now`. */
export function nextMidnight(now: number, timeZone: string): number {
  const format = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  const got = format.formatToParts(now);
  const value = (type: string) => Number(got.find((part) => part.type === type)?.value ?? 0);
  const passed = ((value("hour") % 24) * 3600 + value("minute") * 60 + value("second")) * 1000;
  return now - passed + 86_400_000 - (now % 1000);
}

const GOOGLE_APPS: readonly (readonly [RegExp, string])[] = [
  [/gmail/iu, "Gmail"],
  [/calendar/iu, "Google Calendar"],
  [/drive/iu, "Google Drive"],
  [/sheets?|spreadsheet/iu, "Google Sheets"],
  [/docs?\b|document/iu, "Google Docs"],
  [/youtube/iu, "YouTube"],
];

type Rule = {
  vendor: string;
  /** The app, from the tool's name or the error, or the vendor's own product. */
  app: (where: string) => string | null;
  match: RegExp;
  daily?: RegExp;
  reset?: (now: number) => number;
};

const RULES: readonly Rule[] = [
  {
    vendor: "Google",
    app: (where) => GOOGLE_APPS.find(([pattern]) => pattern.test(where))?.[1] ?? null,
    match:
      /\b(?:rateLimitExceeded|userRateLimitExceeded|dailyLimitExceeded|quotaExceeded|RESOURCE_EXHAUSTED)\b|Quota exceeded for quota metric/u,
    daily: /dailyLimitExceeded|quotaExceeded|per day|daily/iu,
    reset: (now) => nextMidnight(now, GOOGLE_RESET_ZONE),
  },
  {
    vendor: "GitHub",
    app: () => "GitHub",
    match: /(?:API|secondary) rate limit exceeded/iu,
  },
  { vendor: "Slack", app: () => "Slack", match: /\bratelimited\b/u },
  { vendor: "Notion", app: () => "Notion", match: /\brate_limited\b/u },
  {
    vendor: "Microsoft",
    app: (where) => (/outlook|mail/iu.test(where) ? "Outlook" : /teams/iu.test(where) ? "Teams" : "Microsoft 365"),
    match: /\b(?:TooManyRequests|ApplicationThrottled|activityLimitReached)\b/u,
  },
];

/** A reset the error states itself: GitHub's `x-ratelimit-reset` (seconds), a `Retry-After` of seconds. */
function statedReset(text: string, now: number): number | null {
  const reset = /x-ratelimit-reset["':\s]+(\d{9,11})/iu.exec(text);
  if (reset) return Number(reset[1]) * 1000;
  const retry = /retry[- ]after["':\s]+(\d{1,6})\b/iu.exec(text);
  return retry ? now + Number(retry[1]) * 1000 : null;
}

/**
 * Whether `error`, from a call to the tool `where` names (an MCP server and tool, "gmail.send"), is a known app's quota. The
 * app comes from the tool's name first, then from the error.
 */
export function appQuotaOf(
  error: string | null | undefined,
  where: string | null | undefined,
  now: number,
): AppQuota | null {
  if (!error) return null;
  const rule = RULES.find((entry) => entry.match.test(error));
  if (!rule) return null;
  const app = rule.app(`${where ?? ""} ${error}`);
  if (!app) return null;
  const daily = !!rule.daily?.test(error);
  const until = statedReset(error, now) ?? (daily && rule.reset ? rule.reset(now) : null);
  return { vendor: rule.vendor, app, daily, until };
}
