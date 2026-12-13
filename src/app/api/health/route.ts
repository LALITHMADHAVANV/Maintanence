import { NextResponse } from 'next/server';
import { getMongoClient } from '@/lib/mongodb';
import { getCacheStats, buildCacheControlHeader } from '@/lib/infra/responseCache';
import { getAllCircuitSnapshots } from '@/lib/infra/circuitBreaker';
import { getServiceDiscoverySnapshot } from '@/lib/infra/serviceRegistry';

export const revalidate = 0;

export async function GET() {
  const startedAt = Date.now();
  let dbHealthy = false;
  let dbLatencyMs = 0;

  try {
    const client = await getMongoClient();
    await client.db('admin').command({ ping: 1 });
    dbHealthy = true;
    dbLatencyMs = Date.now() - startedAt;
  } catch {
    dbHealthy = false;
    dbLatencyMs = Date.now() - startedAt;
  }

  const circuitBreakers = getAllCircuitSnapshots();
  const hasOpenCircuit = circuitBreakers.some((breaker) => breaker.state === 'OPEN');

  return NextResponse.json(
    {
      status: dbHealthy && !hasOpenCircuit ? 'ok' : 'degraded',
      timestamp: new Date().toISOString(),
      mongodb: {
        healthy: dbHealthy,
        latencyMs: dbLatencyMs,
      },
      cache: getCacheStats(),
      circuitBreakers,
      services: getServiceDiscoverySnapshot(),
    },
    {
      status: dbHealthy ? 200 : 503,
      headers: {
        'Cache-Control': buildCacheControlHeader('no-store'),
      },
    }
  );
}
