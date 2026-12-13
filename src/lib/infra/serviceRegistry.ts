export type LoadBalanceStrategy = 'round-robin' | 'least-latency';

export interface ServiceInstance {
  id: string;
  url: string;
  healthy: boolean;
  avgLatencyMs: number;
  lastCheckedAt: string;
  errorCount: number;
}

interface RegisteredService {
  name: string;
  instances: ServiceInstance[];
  rrCursor: number;
}

declare global {
  // eslint-disable-next-line no-var
  var _serviceRegistry: Map<string, RegisteredService> | undefined;
}

const services: Map<string, RegisteredService> = global._serviceRegistry ?? new Map();
if (!global._serviceRegistry) {
  global._serviceRegistry = services;
}

function parseEndpoints(envValue: string | undefined, fallbackUrls: string[]): string[] {
  const raw = envValue?.split(',').map((item) => item.trim()).filter(Boolean) ?? [];
  return raw.length > 0 ? raw : fallbackUrls;
}

function ensureDefaultServices(): void {
  if (services.size > 0) return;

  registerService('fcm-push', parseEndpoints(process.env.FCM_ENDPOINTS, ['https://fcm.googleapis.com']));
  registerService('firebase-oauth', parseEndpoints(process.env.FIREBASE_OAUTH_ENDPOINTS, ['https://oauth2.googleapis.com']));
  registerService('telegram-bot', parseEndpoints(process.env.TELEGRAM_API_ENDPOINTS, ['https://api.telegram.org']));
  registerService(
    'app-upstream',
    parseEndpoints(
      process.env.APP_UPSTREAM_URLS,
      [process.env.CAPACITOR_SERVER_URL?.trim() || 'https://maintanence-zeta.vercel.app']
    )
  );
}

export function registerService(name: string, urls: string[]): void {
  const now = new Date().toISOString();
  const instances: ServiceInstance[] = urls.map((url, idx) => ({
    id: `${name}-${idx + 1}`,
    url: url.replace(/\/+$/, ''),
    healthy: true,
    avgLatencyMs: 0,
    lastCheckedAt: now,
    errorCount: 0,
  }));
  services.set(name, { name, instances, rrCursor: 0 });
}

export function selectServiceEndpoint(
  name: string,
  strategy: LoadBalanceStrategy = 'round-robin'
): ServiceInstance | null {
  ensureDefaultServices();
  const entry = services.get(name);
  if (!entry || entry.instances.length === 0) return null;

  const healthyPool = entry.instances.filter((inst) => inst.healthy);
  const pool = healthyPool.length > 0 ? healthyPool : entry.instances;

  if (strategy === 'least-latency') {
    return [...pool].sort((a, b) => a.avgLatencyMs - b.avgLatencyMs)[0];
  }

  const chosen = pool[entry.rrCursor % pool.length];
  entry.rrCursor = (entry.rrCursor + 1) % pool.length;
  return chosen;
}

export function reportServiceHealth(name: string, instanceUrl: string, ok: boolean, latencyMs?: number): void {
  ensureDefaultServices();
  const entry = services.get(name);
  if (!entry) return;
  const cleanUrl = instanceUrl.replace(/\/+$/, '');
  const target = entry.instances.find((inst) => inst.url === cleanUrl);
  if (!target) return;

  target.lastCheckedAt = new Date().toISOString();
  if (typeof latencyMs === 'number' && Number.isFinite(latencyMs)) {
    target.avgLatencyMs = target.avgLatencyMs === 0 ? Math.round(latencyMs) : Math.round(target.avgLatencyMs * 0.7 + latencyMs * 0.3);
  }

  if (ok) {
    target.healthy = true;
    target.errorCount = 0;
  } else {
    target.errorCount += 1;
    if (target.errorCount >= 3) {
      target.healthy = false;
    }
  }
}

export function getServiceDiscoverySnapshot(): Array<{ name: string; instances: ServiceInstance[] }> {
  ensureDefaultServices();
  return Array.from(services.values()).map((svc) => ({
    name: svc.name,
    instances: svc.instances.map((inst) => ({ ...inst })),
  }));
}
