// Poll interval decisions for the GitHub layer. Pure, so it is unit tested.

import type { GithubErrorKind, RateLimitInfo } from "../../shared/types.ts";

export const BASE_INTERVAL_MS = 30_000;
/** While a check is running or mergeability is being computed. */
export const FAST_INTERVAL_MS = 10_000;
export const MAX_INTERVAL_MS = 15 * 60_000;
/** Points of the hourly budget never spent by polling (left for gh, other tools, manual use). */
export const RESERVE_FRACTION = 0.2;

export type PollReason = "normal" | "fast" | "budget" | "rate-limited" | "error-backoff";

export interface PollPlanInput {
  now: number;
  /** Something is still changing on GitHub (running checks...). */
  pending: boolean;
  /** Last known rate limit, shared by every repo (one token). */
  rateLimit: RateLimitInfo | null;
  /** Repos polled with the same token. */
  repoCount: number;
  /** Failed polls in a row, 0 after a success. */
  consecutiveErrors: number;
  errorKind: GithubErrorKind | null;
  /** Unix ms before which GitHub asked us not to retry (rate limit reset, Retry-After). */
  retryAt?: number | null;
}

export interface PollPlan {
  delayMs: number;
  reason: PollReason;
}

export function nextPollDelay(i: PollPlanInput): PollPlan {
  const clamp = (ms: number) => Math.min(MAX_INTERVAL_MS, Math.max(1_000, Math.round(ms)));

  if (i.errorKind === "rate-limited") {
    const until = i.retryAt ?? i.rateLimit?.resetAt ?? null;
    const wait = until ? until - i.now + 5_000 : 60_000 * Math.max(1, i.consecutiveErrors);
    return { delayMs: clamp(Math.max(wait, BASE_INTERVAL_MS)), reason: "rate-limited" };
  }
  if (i.consecutiveErrors > 0) {
    // No token / not found will not fix itself quickly; network errors might.
    const start = i.errorKind === "network" ? BASE_INTERVAL_MS : 60_000;
    return { delayMs: clamp(start * 2 ** (i.consecutiveErrors - 1)), reason: "error-backoff" };
  }

  const desired = i.pending ? FAST_INTERVAL_MS : BASE_INTERVAL_MS;
  const rl = i.rateLimit;
  if (!rl || rl.resetAt <= i.now) return { delayMs: desired, reason: i.pending ? "fast" : "normal" };

  // Spread what is left of the budget (minus a reserve) over the time to reset.
  const spendable = rl.remaining - rl.limit * RESERVE_FRACTION;
  const untilReset = rl.resetAt - i.now;
  const perPoll = Math.max(1, rl.cost) * Math.max(1, i.repoCount);
  if (spendable < perPoll) return { delayMs: clamp(Math.max(untilReset + 5_000, BASE_INTERVAL_MS)), reason: "budget" };
  const minGap = untilReset / (spendable / perPoll);
  if (minGap > desired) return { delayMs: clamp(minGap), reason: "budget" };
  return { delayMs: desired, reason: i.pending ? "fast" : "normal" };
}
