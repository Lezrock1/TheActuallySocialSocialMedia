import { createRateLimiter, type RateLimitResult } from "./rateLimit.js";

// Many people share one IP address (campus, café, carrier-grade NAT), so a signed-in
// request counts against its own account on that connection. The address as a whole only
// has a much higher ceiling, and visitors without a session keep the strict per-IP limit.
export function createRequestBudget(options: { now?: () => number } = {}) {
  const { now } = options;
  const visitors = createRateLimiter({ windowMs: 60_000, max: 600, now });
  const accounts = createRateLimiter({ windowMs: 60_000, max: 600, now });
  const networks = createRateLimiter({ windowMs: 60_000, max: 6000, now });
  return {
    hit(ip: string, userId?: string): RateLimitResult {
      if (!userId) return visitors.hit(ip);
      const own = accounts.hit(`${userId}@${ip}`);
      return own.allowed ? networks.hit(ip) : own;
    },
  };
}
