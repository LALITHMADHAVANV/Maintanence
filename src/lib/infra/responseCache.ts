export interface CacheStats {
  entries: number;
  hits: number;
  misses: number;
  hitRate: number;
}

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

const MAX_CACHE_ENTRIES = 1_000;

declare global {
  // eslint-disable-next-line no-var
  var _appResponseCache: Map<string, CacheEntry<unknown>> | undefined;
  // eslint-disable-next-line no-var
  var _appCacheMetrics: { hits: number; misses: number } | undefined;
}

const cacheStore: Map<string, CacheEntry<unknown>> = global._appResponseCache ?? new Map();
if (!global._appResponseCache) global._appResponseCache = cacheStore;

const cacheMetrics = global._appCacheMetrics ?? { hits: 0, misses: 0 };
if (!global._appCacheMetrics) global._appCacheMetrics = cacheMetrics;

function evictIfNeeded(now: number): void {
  for (const [key, entry] of cacheStore.entries()) {
    if (entry.expiresAt <= now) {
      cacheStore.delete(key);
    }
  }
  while (cacheStore.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = cacheStore.keys().next().value;
    if (!oldestKey) break;
    cacheStore.delete(oldestKey);
  }
}

export function getCachedValue<T>(key: string): T | undefined {
  const now = Date.now();
  const entry = cacheStore.get(key);
  if (!entry) {
    cacheMetrics.misses += 1;
    return undefined;
  }
  if (entry.expiresAt <= now) {
    cacheStore.delete(key);
    cacheMetrics.misses += 1;
    return undefined;
  }
  // Refresh insertion order for LRU behavior
  cacheStore.delete(key);
  cacheStore.set(key, entry);
  cacheMetrics.hits += 1;
  return entry.value as T;
}

export function setCachedValue<T>(key: string, value: T, ttlMs: number): T {
  const now = Date.now();
  evictIfNeeded(now);
  cacheStore.set(key, { value, expiresAt: now + Math.max(1_000, ttlMs) });
  return value;
}

export async function getOrSetCache<T>(key: string, ttlMs: number, loader: () => Promise<T>): Promise<T> {
  const cached = getCachedValue<T>(key);
  if (cached !== undefined) {
    return cached;
  }
  const value = await loader();
  return setCachedValue(key, value, ttlMs);
}

export function invalidateCachePrefix(prefix: string): number {
  let removed = 0;
  for (const key of cacheStore.keys()) {
    if (key.startsWith(prefix)) {
      cacheStore.delete(key);
      removed += 1;
    }
  }
  return removed;
}

export function getCacheStats(): CacheStats {
  const now = Date.now();
  for (const [key, entry] of cacheStore.entries()) {
    if (entry.expiresAt <= now) cacheStore.delete(key);
  }
  const total = cacheMetrics.hits + cacheMetrics.misses;
  return {
    entries: cacheStore.size,
    hits: cacheMetrics.hits,
    misses: cacheMetrics.misses,
    hitRate: total > 0 ? Math.round((cacheMetrics.hits / total) * 1000) / 10 : 0,
  };
}

export function buildCacheControlHeader(mode: 'no-store' | 'short-swr' | 'public-static', maxAgeSeconds = 15): string {
  if (mode === 'no-store') return 'no-store, no-cache, must-revalidate';
  if (mode === 'short-swr') {
    return `private, max-age=${maxAgeSeconds}, stale-while-revalidate=${maxAgeSeconds * 2}`;
  }
  return `public, max-age=${maxAgeSeconds}, stale-while-revalidate=${maxAgeSeconds * 4}`;
}
