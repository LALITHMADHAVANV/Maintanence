export interface RateLimitPolicy {
  name: string;
  limit: number;
  windowMs: number;
}

export interface RateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  resetAt: number;
  retryAfterSeconds: number;
  policy: string;
}

interface BucketEntry {
  timestamps: number[];
  expiresAt: number;
}

const MAX_TRACKED_KEYS = 10_000;

declare global {
  // eslint-disable-next-line no-var
  var _rateLimitBuckets: Map<string, BucketEntry> | undefined;
}

const buckets: Map<string, BucketEntry> = global._rateLimitBuckets ?? new Map();
if (!global._rateLimitBuckets) {
  global._rateLimitBuckets = buckets;
}

export const RATE_LIMIT_POLICIES: Array<{ prefix: string; policy: RateLimitPolicy }> = [
  { prefix: '/api/auth/login', policy: { name: 'auth-login', limit: 15, windowMs: 60_000 } },
  { prefix: '/api/auth/set-password', policy: { name: 'auth-password', limit: 10, windowMs: 60_000 } },
  { prefix: '/api/public/', policy: { name: 'public-floor', limit: 60, windowMs: 60_000 } },
  { prefix: '/api/', policy: { name: 'api-default', limit: 180, windowMs: 60_000 } },
];

export function resolveRateLimitPolicy(pathname: string): RateLimitPolicy | null {
  for (const entry of RATE_LIMIT_POLICIES) {
    if (pathname.startsWith(entry.prefix)) {
      return entry.policy;
    }
  }
  return null;
}

function pruneExpired(now: number): void {
  if (buckets.size < MAX_TRACKED_KEYS) return;
  for (const [key, entry] of buckets.entries()) {
    if (entry.expiresAt <= now) {
      buckets.delete(key);
    }
  }
  // If still over cap, evict oldest entries
  while (buckets.size >= MAX_TRACKED_KEYS) {
    const oldestKey = buckets.keys().next().value;
    if (!oldestKey) break;
    buckets.delete(oldestKey);
  }
}

export function checkRateLimit(clientKey: string, policy: RateLimitPolicy, now = Date.now()): RateLimitResult {
  pruneExpired(now);
  const bucketKey = `${policy.name}:${clientKey}`;
  const windowStart = now - policy.windowMs;

  const existing = buckets.get(bucketKey);
  const activeTimestamps = existing ? existing.timestamps.filter((ts) => ts > windowStart) : [];
  const allowed = activeTimestamps.length < policy.limit;

  if (allowed) {
    activeTimestamps.push(now);
  }

  const oldestTs = activeTimestamps[0] ?? now;
  const resetAt = oldestTs + policy.windowMs;
  buckets.set(bucketKey, { timestamps: activeTimestamps, expiresAt: now + policy.windowMs });

  return {
    allowed,
    limit: policy.limit,
    remaining: Math.max(0, policy.limit - activeTimestamps.length),
    resetAt,
    retryAfterSeconds: Math.max(1, Math.ceil((resetAt - now) / 1000)),
    policy: policy.name,
  };
}

export function rateLimitHeaders(result: RateLimitResult): Record<string, string> {
  const headers: Record<string, string> = {
    'X-RateLimit-Limit': String(result.limit),
    'X-RateLimit-Remaining': String(result.remaining),
    'X-RateLimit-Reset': String(Math.ceil(result.resetAt / 1000)),
    'X-RateLimit-Policy': result.policy,
  };
  if (!result.allowed) {
    headers['Retry-After'] = String(result.retryAfterSeconds);
  }
  return headers;
}
